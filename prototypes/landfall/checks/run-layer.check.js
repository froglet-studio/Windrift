#!/usr/bin/env node
'use strict';
/**
 * Landfall check: the Tumult run layer, driven from the engine bundle alone, with no board play.
 *
 *   node prototypes/landfall/checks/run-layer.check.js        one line per check; exit 0 when all pass
 *   node prototypes/landfall/checks/run-layer.check.js -v     also print each run's final numbers
 *
 * It loads ONLY game/tumult-engine.js and plays whole expeditions the way the tabletop UI drives them
 * (src/ui/core.js, after.js, vehicles.js, welcome.js, mission.js `missionDone`), but every mission's outcome
 * is FAKED: the fields the run layer reads back are set by hand on the mission object and it is handed to
 * T.missionRewards and T.applyMissionResult. That is exactly what a real-time mission has to do.
 *
 * Runs (fixed seeds):
 *   solo   one pre-made pilot, one player, Full route, Steady wind
 *   pair   the "Play now" pair (Rosh and Nedira), two players, Full route
 *   trio   three pilots at three seats (one of them drafted from packs), Full route, Gale
 *   wipe   a pair on a Short route that wins once and is then wiped
 *   heart  a solo Short route won up to the Heart, lost there with the Lifeline unspent
 * Each of the first three visits a haven, an event and the Crossing's garage, takes one trait and skips one,
 * spends Upgrade Points, loses one mission on the clock (the Lifeline), wins the Heart and reaches the summary.
 * The run is written out and read back (T.serializeRun / T.deserializeRun) after every step, and play carries
 * on from the copy that was read back.
 *
 * Math.random and Date.now are made to throw while the runs play: the run layer must need neither.
 */
const path = require('path');
const T = require(path.join(__dirname, '..', 'game', 'tumult-engine.js'));

const VERBOSE = process.argv.includes('-v');
let failed = 0;
let asserts = 0;
let checks = 0;

class Halt extends Error {}
function must(cond, msg) {
  asserts++;
  if (!cond) throw new Halt(msg);
}
const J = (x) => JSON.stringify(x);
function eq(got, want, what) {
  must(J(got) === J(want), `${what}: want ${J(want)}, got ${J(got)}`);
}
/** One line per check. `fn` returns a short note, or throws. A failed check that a run cannot go on from rethrows. */
function check(name, fn, quiet) {
  checks++;
  try {
    const note = fn();
    if (!quiet) console.log(`ok   ${name}${note ? ' :: ' + note : ''}`);
    return true;
  } catch (e) {
    failed++;
    console.log(`FAIL ${name} :: ${e instanceof Halt ? e.message : e.stack}`);
    return false;
  }
}

/* ───────────────────────── helpers: what the UI does around the engine ───────────────────────── */

/** Write the run out and read it back, as a page reload would; the copy must write out the same. */
function reload(run) {
  const json = T.serializeRun(run);
  const back = T.deserializeRun(json);
  must(T.serializeRun(back) === json, 'a run read back from its save writes out differently');
  if (back.mission) must(back.mission.heroes === back.heroes, 'a loaded mission does not play the run’s own heroes');
  return back;
}
/** U.exec on one screen that holds every seat (src/ui/party.js): the command goes through T.execCommand. */
const exec = (run, cmd) => T.execCommand(run, cmd, null);
const sum = (a) => a.reduce((x, y) => x + y, 0);
const isMission = (type) => !!T.MISSIONS[type];

/** Every way from a stop to the end of the route. */
function waysFrom(run, id) {
  const n = run.map.all[id];
  if (!n.next.length) return [[id]];
  return n.next.flatMap((x) => waysFrom(run, x).map((p) => [id].concat(p)));
}
/**
 * Which of the open stops to take: the one whose best way on visits what this run has not done yet (an event,
 * a haven, the Crossing), then mission kinds no run has played yet, then the most missions.
 */
function pickStop(run, S) {
  let best = null;
  let bestScore = -1;
  for (const id of run.available)
    for (const way of waysFrom(run, id)) {
      const types = way.map((i) => run.map.all[i].type);
      let s = 0;
      if (!S.did.event && types.includes('event')) s += 100;
      if (!S.did.haven && types.includes('haven')) s += 100;
      if (!S.did.garage && types.includes('crossing')) s += 100;
      for (const t of new Set(types)) if (isMission(t) && !S.covered.has(t)) s += 3;
      s += types.filter(isMission).length;
      if (s > bestScore) {
        bestScore = s;
        best = id;
      }
    }
  return best;
}

/** Train, as the route, the haven and the reward screen offer it: one point by hand, the rest as Auto does. */
function train(run, S) {
  run.heroes.forEach((h, i) => {
    if (h.upUnspent <= 0) return;
    const before = h.upUnspent;
    let spent = false;
    for (const cid of h.cards) {
      for (const which of ['E', 'P']) {
        const was = (h.up[cid] || [0, 0]).slice();
        const r = exec(run, { op: 'adjustUp', hero: i, card: cid, which, delta: 1 });
        if (r.ok) {
          must(h.upUnspent === before - 1, 'a point spent did not leave upUnspent');
          must(h.up[cid][which === 'E' ? 1 : 0] === was[which === 'E' ? 1 : 0] + 1, 'a point spent is not on its card');
          spent = true;
          break;
        }
        must(r.why === 'cap' || r.why === 'no UP', `adjustUp refused for an unknown reason: ${r.why}`);
      }
      if (spent) break;
    }
    exec(run, { op: 'autoUp', hero: i });
    must(h.upUnspent <= before, 'training gave points back');
    S.upSpent += before - h.upUnspent;
    for (const cid of h.cards) {
      must(h.up[cid][0] <= T.RULES.P_CAP && h.up[cid][1] <= T.RULES.E_CAP, `${cid} is past its caps`);
      if (T.CARD[cid].gear) eq(h.up[cid], [0, 0], 'a gear card was trained');
    }
  });
}

/* ───────────────────────── faking a mission's outcome ───────────────────────── */
/**
 * Set on the mission exactly what the run layer reads back (docs/engine-run-api.md, "What the run layer
 * reads back"): m.won, m.round, m.stats.kills, m.bonus[].achieved, m.purses, m.secondWindUsed, and on the run's
 * own heroes (m.heroes is run.heroes) hp and downed. m.over, m.lost and m.phase are set too, as T.checkEnd
 * leaves them, though the run layer does not read them.
 */
function fake(run, how, n) {
  const m = run.mission;
  m.round = 3 + n;
  m.stats.kills = Math.min(9, m.enemies.length + n);
  m.over = true;
  m.phase = 'over';
  if (how === 'win') {
    m.won = true;
    // the first bonus goal always, the second on every other mission
    m.bonus.forEach((b, i) => (b.achieved = i === 0 || n % 2 === 1));
    m.heroes.forEach((h, i) => {
      h.hp = Math.max(1, h.maxHp - 4 - 5 * i - n);
      h.downed = false;
    });
    // one close call a run: with company, the last pilot ends the second mission down; alone, nearly so
    if (n === 2) {
      const last = m.heroes[m.heroes.length - 1];
      if (m.heroes.length > 1) {
        last.downed = true;
        last.hp = 0;
      } else last.hp = 3;
    }
  } else {
    m.lost = true;
    m.bonus.forEach((b) => (b.achieved = false));
    if (how === 'clock') {
      if (m.clock) m.clock.value = 0;
      m.heroes.forEach((h, i) => {
        h.hp = 9 + i;
        h.downed = false;
      });
    } else {
      m.heroes.forEach((h) => {
        h.hp = 0;
        h.downed = true;
      });
    }
  }
}

/* ───────────────────────── one stop of each kind ───────────────────────── */

function playMission(run, S, id) {
  const cfg = S.cfg;
  let node = run.map.all[id];
  const pv = T.previewStop(run, id);
  const type = pv.type; // an elite the run owes stands in for the stop's own mission (run.nextElite)
  const trail = ['map'];
  const owedElite = run.nextElite && type === 'elite' && node.type !== 'elite';

  // the spec before anyone chooses the stop: building it changes nothing in the run
  const snap = T.serializeRun(run);
  const pre = T.missionSpec(run, type, node.tier, null, id);
  must(T.serializeRun(run) === snap, 'T.missionSpec changed the run');
  eq(pre.seed, T.missionSeed(run, type, node.tier, id), 'the spec’s seed');
  eq(pre.spec.title, pv.title, 'preview title');
  eq(pre.spec.objective.kind, pv.goal, 'preview goal');

  const r = T.chooseNode(run, id);
  eq(r, { ok: true, type }, 'T.chooseNode');
  eq([run.nodeId, run.map.current], [id, id], 'the run stands on the chosen stop');
  let picks = null;
  if (T.MISSIONS[type].big) {
    // the Crossing: the garage first, where each player picks a vehicle, then the host sets out
    must(run.phase === 'garage', `phase after choosing a Crossing: ${run.phase}`);
    trail.push(run.phase);
    eq(run.garage, { type, tier: node.tier, picks: run.heroes.map(() => null) }, 'run.garage');
    must(run.mission === null, 'a mission launched before the garage');
    run = reload(run);
    node = run.map.all[id];
    const pageId = T.garagePage(run);
    must(T.PAGE_BY[pageId] && T.PAGE_BY[pageId].big, 'the garage’s page is not a big page');
    const suggested = T.vehiclePicks(run, pageId);
    eq(suggested.length, run.heroes.length, 'a suggested vehicle for every pilot');
    eq(exec(run, { op: 'pickVehicle', hero: 0, vehicle: 'no-such' }).ok, false, 'a vehicle that does not exist');
    // every pilot but the last picks one (not the one suggested); the last leaves it to the page's suggestion
    picks = suggested.slice();
    run.heroes.forEach((h, i) => {
      if (i === run.heroes.length - 1 && i > 0) return;
      const mine = T.VEHICLES.map((v) => v.id).find((v) => v !== suggested[i]);
      eq(exec(run, { op: 'pickVehicle', hero: i, vehicle: mine }).ok, true, 'pickVehicle');
      picks[i] = mine;
    });
    must(run.phase === 'garage', 'picking a vehicle left the garage');
    run = reload(run);
    node = run.map.all[id];
    // a game that wants the spec in hand builds it now, while run.garage still holds the picks
    const withPicks = T.missionSpec(run, type, node.tier);
    eq(withPicks.spec.vehicles, picks, 'spec.vehicles are the picks');
    const twin = T.deserializeRun(T.serializeRun(run));
    eq(exec(run, { op: 'setOut' }), { ok: true, ctx: undefined }, 'setOut');
    must(run.garage === undefined, 'run.garage outlived the garage');
    launchByHand(twin, type, node.tier);
    delete twin.garage;
    must(T.serializeRun(twin) === T.serializeRun(run), 'a mission launched by hand differs from T.leaveGarage’s');
    S.did.garage = true;
  } else {
    // any other mission launches at once; the same launch, done by hand from the spec, gives the same run
    const twin = T.deserializeRun(snap);
    twin.nodeId = twin.map.current = id;
    if (owedElite) {
      twin.map.all[id].type = 'elite';
      twin.nextElite = false;
    }
    launchByHand(twin, type, node.tier);
    must(T.serializeRun(twin) === T.serializeRun(run), 'a mission launched by hand differs from T.chooseNode’s');
  }
  must(run.phase === 'mission', `phase after launching: ${run.phase}`);
  trail.push(run.phase);
  if (owedElite) must(node.type === 'elite' && run.nextElite === false, 'the elite the run owed did not stand in');

  // the mission is what the spec said
  let m = run.mission;
  must(m && m.heroes === run.heroes, 'the mission does not play the run’s own heroes');
  eq([m.archetype, m.tier, m.title, m.isBoss], [type, node.tier, pre.spec.title, type === 'boss'], 'mission identity');
  eq(m.seed, pre.seed, 'mission seed');
  eq(m.objective, pre.spec.objective, 'mission objective');
  eq(m.clock, pre.spec.clock ? pre.spec.clock : null, 'mission clock');
  eq(m.bonus.map((b) => [b.id, b.achieved]), pre.spec.bonus.map((b) => [b.id, null]), 'bonus goals start unknown');
  eq([m.round, m.phase, m.over, m.won, m.lost], [1, 'hero', false, false, false], 'a mission starts in round 1');
  eq(m.purses, run.purses, 'the mission holds a copy of the purses');
  must(m.purses !== run.purses, 'the mission shares the run’s purse array');
  eq(m.owner, run.party.owner, 'who pays for whom');
  eq([m.page, m.place.g], [node.page, node.g], 'the stop’s page and gravity');
  must(m.enemies.length >= pre.spec.enemies.length, 'fewer foes than the spec placed');
  if (picks) eq((m.vehicles || []).map((v) => v.type), picks, 'the vehicles on the board are the picks');
  // squad scaling, as the spec shows it (docs/reference/SCALING.md)
  const sc = T.scaleFor(run, { tier: node.tier, row: node.row });
  const B = T.SCALING.boss;
  const hp = type === 'boss' ? sc.hp + Math.round(100 * (sc.over * B.hp - sc.under * B.under)) : sc.hp;
  eq(pre.spec.foeHp, hp === 100 ? undefined : hp, 'spec.foeHp');
  eq(m.foeHp, pre.spec.foeHp, 'm.foeHp');
  must(pre.spec.starts.length >= Math.min(2, run.heroes.length), 'too few starting spaces');
  if (run.heroes.length > 2) must(pre.spec.starts.length >= run.heroes.length, 'a pilot has no starting space');
  if (type === 'boss') {
    const heart = m.enemies.find((e) => e.boss);
    eq(heart.name, T.expeditionOf(run).threatDef.foe, 'the Heart is named by the threat');
    const base = Math.round((T.foeHp(T.ENEMIES.heart.hp[node.tier - 1]) * (m.foeHp || 100)) / 100);
    eq(heart.maxHp, base + run.bossBonusHp, 'the Heart’s vitality (with the Envoy’s bonus)');
  }
  if (!S.sizeNote) S.sizeNote = `foeHp ${pre.spec.foeHp || 100}%, need ${pre.spec.objective.need}`;

  // a mission saved in its first round loads back
  run = reload(run);
  m = run.mission;
  node = run.map.all[id];

  // ── the outcome, faked ──
  S.missions++;
  const n = S.missions;
  let how = 'win';
  if (cfg.wipeMission === n) how = 'wipe';
  else if (type === 'boss') how = cfg.loseBoss ? 'clock' : 'win';
  else if (!S.lifelineSpent && n >= cfg.loseMission && m.clock) how = 'clock';

  // once the Lifeline is spent, a second loss ends the expedition: tried on a copy, then thrown away
  if (how === 'win' && type !== 'boss' && S.lifelineSpent && !S.secondLossSeen) {
    const alt = T.deserializeRun(T.serializeRun(run));
    fake(alt, 'clock', n);
    T.missionRewards(alt, alt.mission);
    T.applyMissionResult(alt);
    eq([alt.phase, alt.over, alt.won, alt.lifeline], ['summary', true, false, 0], 'a second loss ends the expedition');
    must(!alt.stats.wiped, 'a clock loss was counted as a wipe');
    S.secondLossSeen = true;
  }

  const before = {
    purses: run.purses.slice(),
    up: run.heroes.map((h) => h.upUnspent),
    stats: Object.assign({}, run.stats),
    history: run.history.length,
    lifeline: run.lifeline,
    loot: run.rngs.loot,
  };
  fake(run, how, n);
  const hpAfterFight = run.heroes.map((h) => [h.hp, h.downed]);
  const bonusHit = m.bonus.filter((b) => b.achieved).length;

  // the UI's `missionDone`: rewards first (always, lost or won), then the result
  const rw = T.missionRewards(run, m);
  must(rw === run.lastReward, 'T.missionRewards does not return run.lastReward');
  must(run.phase === 'mission' && run.mission === m, 'T.missionRewards moved the run');
  const elite = type === 'elite';
  eq(rw.up, 2 + bonusHit + (elite ? 1 : 0), 'reward: upgrade points');
  eq(rw.crystals, 4 + node.tier + 2 * bonusHit + (elite ? 4 : 0) + (type === 'boss' ? 10 : 0), 'reward: crystals');
  eq(rw.purse, T.splitCrystals(rw.crystals, run.purses.length), 'reward: the crystals shared out');
  eq([rw.title, rw.won, rw.rounds, rw.kills], [m.title, m.won, m.round, m.stats.kills], 'reward: what it remembers');
  eq(rw.offers.length, run.heroes.length, 'reward: an offer for every pilot');
  rw.offers.forEach((offer, i) => {
    must(offer.length <= 3, 'an offer of more than three traits');
    for (const cid of offer) {
      const h = run.heroes[i];
      must(T.canAddCard(h, cid).ok || T.swapDrops(h, cid).length > 0, `${cid} offered to a pilot who cannot take it`);
    }
  });
  eq(rw.boons, null, 'reward: boons are retired');

  T.applyMissionResult(run);
  must(run.mission === null, 'the run still holds its mission');
  eq(run.history.length, before.history + 1, 'history grew by one');
  const last = run.history[run.history.length - 1];
  eq([last.title, last.archetype, last.won, last.rounds, last.kills], [m.title, type, how === 'win', m.round, m.stats.kills], 'history entry');
  must(typeof last.foe === 'string' && Array.isArray(last.notes), 'history entry lacks a foe or notes');
  eq(
    [run.stats.missions, run.stats.kills, run.stats.rounds],
    [before.stats.missions + 1, before.stats.kills + m.stats.kills, before.stats.rounds + m.round],
    'run.stats',
  );

  let note;
  if (how === 'win') {
    must(run.phase === 'reward', `phase after a win: ${run.phase}`);
    trail.push(run.phase);
    eq(run.purses, before.purses.map((p, s) => p + rw.purse[s]), 'purses after a win');
    eq(run.heroes.map((h) => h.upUnspent), before.up.map((u) => u + rw.up), 'upgrade points after a win');
    // everyone leaves standing: the downed get up at a quarter, then all bind wounds for a quarter more
    run.heroes.forEach((h, i) => {
      const [hp, downed] = hpAfterFight[i];
      const up = downed ? Math.max(4, Math.floor(h.maxHp * 0.25)) : hp;
      eq([h.hp, h.downed], [Math.min(h.maxHp, up + Math.ceil(h.maxHp * 0.25)), false], `${h.name}’s vitality after a win`);
      eq([h.states, h.temp], [{}, []], 'states and minted dice cleared');
    });
    eq([run.won, run.over], [type === 'boss', false], 'run.won / run.over after a win');
    eq(run.lifeline, before.lifeline, 'a win spent the Lifeline');
    run = reload(run);

    // the reward screen: each pilot takes a trait or passes (2 ◇); "Onward" waits for all of them
    const taken = [];
    const lr = run.lastReward;
    run.heroes.forEach((h, i) => {
      if (lr.picked[i]) return; // nothing it could take was on offer
      const take = (S.rewards + i) % 2 === 0;
      if (take) {
        const cid = lr.offers[i][0];
        eq(exec(run, { op: 'takeCard', hero: i, card: 'hum_no_such_card' }).ok, false, 'a trait not on offer');
        const swap = T.isSwapOffer(run, i, cid);
        const drop = swap ? T.swapDrops(h, cid)[0] : undefined;
        const res = exec(run, { op: 'takeCard', hero: i, card: cid, drop });
        must(res.ok, `takeCard refused: ${res.why}`);
        must(T.holds(h, cid) && lr.picked[i], 'the trait taken is not held');
        if (swap && drop) must(h.reserve.includes(drop) && h.cards.includes(cid), 'the exchange did not swap');
        eq(h.up[cid], [0, 0], 'a new trait starts unupgraded');
        eq(exec(run, { op: 'takeCard', hero: i, card: lr.offers[i][1] || cid }).ok, false, 'a second trait from one offer');
        must(h.cards.length <= T.RULES.MAX_CARDS, 'a kit past nine');
        S.took++;
        taken.push(`${h.name} +${cid}${swap ? ' (swap)' : ''}`);
      } else {
        const seat = T.purseSeat(run, i);
        const had = run.purses[seat];
        eq(exec(run, { op: 'skipCard', hero: i }).ok, true, 'skipCard');
        eq(run.purses[seat], had + 2, 'passing pays 2 crystals');
        eq(exec(run, { op: 'skipCard', hero: i }).ok, false, 'passing twice');
        S.skipped++;
        taken.push(`${h.name} passed`);
      }
    });
    must(T.rewardSettled(run.lastReward), 'the reward is not settled');
    S.rewards++;
    train(run, S); // the reward screen offers Train too
    note = `won r${m.round}, bonus ${bonusHit}/${m.bonus.length}, +${rw.up} UP, +${rw.crystals} ◇; ${taken.join(', ') || 'no offer'}`;
  } else if (how === 'clock' && type !== 'boss' && before.lifeline > 0) {
    must(run.phase === 'reward', `phase after a Lifeline loss: ${run.phase}`);
    trail.push(run.phase);
    eq([run.lifeline, run.stats.lifelineUsed, run.over], [0, true, false], 'the Lifeline is spent, the run goes on');
    eq(run.purses, before.purses, 'a lost mission paid crystals');
    eq(run.heroes.map((h) => h.upUnspent), before.up, 'a lost mission gave upgrade points');
    run.heroes.forEach((h) => eq([h.hp, h.downed], [Math.max(6, Math.floor(h.maxHp * 0.5)), false], 'Lifeline vitality'));
    const lr = run.lastReward;
    eq([lr.lifeline, lr.up, lr.crystals, sum(lr.purse)], [true, 0, 0, 0], 'the Lifeline’s reward is empty');
    eq(lr.offers, run.heroes.map(() => []), 'the Lifeline offers no traits');
    must(T.rewardSettled(lr), 'the Lifeline’s reward is not settled');
    must(run.rngs.loot !== before.loot, 'expected T.missionRewards to draw the offer it then threw away');
    S.lifelineSpent = true;
    note = `LOST on the clock r${m.round}: Lifeline spent, squad at ${run.heroes[0].hp}/${run.heroes[0].maxHp}, no rewards`;
  } else {
    // a wipe, a lost Heart, or a loss with no Lifeline left: the expedition is over
    must(run.phase === 'summary', `phase after a final loss: ${run.phase}`);
    trail.push(run.phase);
    eq([run.over, run.won], [true, false], 'run.over / run.won after a final loss');
    eq(!!run.stats.wiped, how === 'wipe', 'run.stats.wiped');
    eq(run.lifeline, before.lifeline, 'a final loss touched the Lifeline');
    eq(run.purses, before.purses, 'a final loss paid crystals');
    run = reload(run);
    S.ended = how === 'wipe' ? 'wiped' : 'lost at the Heart';
    S.played.push(type);
    const what = how === 'wipe' ? 'WIPED' : 'LOST at the Heart';
    return { run, note: `${type} t${node.tier}: ${trail.join(' > ')}; ${what} r${m.round}` };
  }

  run = reload(run);
  must(run.phase === 'reward', 'a reward did not load back as a reward');
  const log = run.story.log.length;
  T.finishNode(run); // "Onward"
  must(run.map.all[id].done, 'the stop is not marked done');
  if (type === 'boss') {
    eq([run.phase, run.over, run.won], ['summary', true, true], 'after the Heart');
    S.ended = 'won';
  } else {
    must(run.phase === 'map', `phase after Onward: ${run.phase}`);
    eq(run.available, run.map.all[id].next, 'the next stops are the finished one’s `next`');
    eq(run.story.log.length, log + 1, 'a passage was written');
    eq(T.currentPassage(run).kind !== undefined, true, 'the passage has a kind');
  }
  trail.push(run.phase);
  S.covered.add(type);
  S.played.push(type);
  run = reload(run);
  const size = `foes ${m.foeHp || 100}%${m.foeLv ? ` lv${m.foeLv > 0 ? '+' : ''}${m.foeLv}` : ''}`;
  return { run, note: `${type} t${node.tier} "${m.title}" on ${m.page} (${size}): ${trail.join(' > ')}; ${note}` };
}

/** What T.launchMission does, step by step, for a game that wants the spec in its own hands. */
function launchByHand(run, type, tier) {
  T.settlePurses(run);
  const { spec, seed } = T.missionSpec(run, type, tier);
  run.launched++;
  run.mission = T.startMission(run, spec, type, tier, seed);
  const ex = T.expeditionOf(run);
  if (type === 'boss' && ex) run.mission.enemies.filter((e) => e.type === 'heart').forEach((e) => (e.name = ex.threatDef.foe));
  run.phase = 'mission';
  return spec;
}

function playHaven(run, S, id) {
  eq(T.chooseNode(run, id), { ok: true, type: 'haven' }, 'T.chooseNode');
  must(run.phase === 'haven' && run.mission === null, `phase at a haven: ${run.phase}`);
  let hv = run.haven;
  eq([hv.cons, hv.healed, hv.bought], [[], false, []], 'a fresh haven');
  must(hv.gear.length <= 3 && hv.gear.every((g) => T.GEAR_BY[g]), 'the haven’s stalls');
  const owned = run.heroes.flatMap((h) => h.gear.map((g) => g.id));
  must(!hv.gear.some((g) => owned.includes(g)), 'a piece the squad owns is on offer');
  run = reload(run);
  hv = run.haven;
  const did = [];

  // rest: half of what is missing for nothing, or all of it for 3 crystals from the fullest purse
  const full = S.cfg.fullRest && T.totalCrystals(run) >= 3 + 11;
  if (!full && T.totalCrystals(run) < 3) eq(T.havenRest(run, true), { ok: false, why: 'need 3 ◇' }, 'a repair unpaid');
  const want = run.heroes.map((h) => (full ? h.maxHp : Math.min(h.maxHp, h.hp + Math.ceil((h.maxHp - h.hp) / 2))));
  const had = T.totalCrystals(run);
  eq(T.havenRest(run, full), { ok: true }, 'T.havenRest');
  eq(run.heroes.map((h) => h.hp), want, 'vitality after resting');
  eq([hv.healed, T.totalCrystals(run)], [true, had - (full ? 3 : 0)], 'the rest and its price');
  did.push(full ? 'repaired (3 ◇)' : 'rested');

  // one piece of gear, for the first pilot whose purse reaches it
  let bought = null;
  for (let i = 0; i < run.heroes.length && !bought; i++)
    for (const gid of hv.gear) {
      const h = run.heroes[i];
      const g = T.GEAR_BY[gid];
      if (T.crystalsFor(run, i) < g.price || h.gear.length >= T.RULES.GEAR_SLOTS) continue;
      const seat = T.purseSeat(run, i);
      const purse = run.purses[seat];
      const res = exec(run, { op: 'buyGear', hero: i, gear: gid });
      must(res.ok, `buyGear refused: ${res.why}`);
      eq(run.purses[seat], purse - g.price, 'the price of gear');
      must(h.gear.some((x) => x.id === gid), 'the gear bought is not worn');
      if (g.card) must(T.holds(h, g.card), 'the gear’s card did not join the pilot');
      must(!hv.gear.includes(gid) && hv.bought.includes(gid), 'the stall still shows what was bought');
      bought = `${h.name} bought ${g.name} (${g.price} ◇)`;
      S.gear++;
      break;
    }
  if (!bought) {
    const g = T.GEAR_BY[hv.gear[0]];
    const poorest = run.heroes.findIndex((h, i) => T.crystalsFor(run, i) < g.price);
    if (poorest >= 0) eq(exec(run, { op: 'buyGear', hero: poorest, gear: g.id }).why, 'not enough ◇', 'gear unpaid');
  }
  did.push(bought || 'no gear within reach');

  // the stray, for the last pilot who can pay for it
  if (hv.pet) {
    must(/^pet~/.test(hv.pet.card) && hv.pet.species.length === 3 && !hv.pet.species.includes('human'), 'the stray');
    let adopted = null;
    for (let i = run.heroes.length - 1; i >= 0 && !adopted; i--) {
      const h = run.heroes[i];
      if (T.crystalsFor(run, i) < T.PET.PRICE || (h.pets || []).length >= T.PET.MAX) continue;
      const seat = T.purseSeat(run, i);
      const purse = run.purses[seat];
      const rec = hv.pet;
      const res = exec(run, { op: 'adoptPet', hero: i });
      must(res.ok, `adoptPet refused: ${res.why}`);
      eq(run.purses[seat], purse - T.PET.PRICE, 'the price of a pet');
      must(h.pets.some((p) => p.id === rec.id) && T.holds(h, rec.card) && hv.pet === null, 'the pet did not come along');
      adopted = `${h.name} adopted ${rec.name}`;
      S.pets++;
    }
    did.push(adopted || 'a stray nobody could pay for');
  } else did.push('no stray');

  train(run, S);
  run = reload(run);
  must(run.phase === 'haven', 'a haven did not load back as a haven');
  T.finishNode(run); // "Leave"
  must(run.phase === 'map' && run.map.all[id].done, `phase after leaving the haven: ${run.phase}`);
  eq(T.currentPassage(run).kind === 'haven' || ['leg', 'finale'].includes(T.currentPassage(run).kind), true, 'the haven’s passage');
  S.did.haven = true;
  run = reload(run);
  return { run, note: `haven: map > haven > map; ${did.join('; ')}` };
}

function playEvent(run, S, id) {
  const seen = run.seenEvents.slice();
  eq(T.chooseNode(run, id), { ok: true, type: 'event' }, 'T.chooseNode');
  must(run.phase === 'event' && run.mission === null, `phase at an event: ${run.phase}`);
  let ev = run.event;
  eq([ev.resolved, ev.result, ev.followup], [false, null, null], 'a fresh event');
  must(T.EVENTS.includes(ev.def) && !seen.includes(ev.def.id), 'an event this run has already met');
  eq(run.seenEvents, seen.concat(ev.def.id), 'run.seenEvents');
  run = reload(run);
  ev = run.event;
  const def = ev.def;
  eq(def, T.EVENTS.find((e) => e.id === def.id), 'the event read back is the event');

  // an option the squad can pay for; a different one each time, across the runs
  const can = (o) => !(o.cost && o.cost.crystals) || T.totalCrystals(run) >= o.cost.crystals;
  const cannot = def.options.findIndex((o) => !can(o));
  if (cannot >= 0) {
    eq(T.resolveEvent(run, cannot, 0), { ok: false, why: 'not enough ◇' }, 'an option unpaid');
    must(!ev.resolved, 'an option unpaid resolved the event');
  }
  let idx = S.cfg.eventOption % def.options.length;
  if (!can(def.options[idx])) idx = def.options.findIndex(can);
  const opt = def.options[idx];
  const fx = opt.fx || {};
  const had = { crystals: T.totalCrystals(run), up: run.heroes.map((h) => h.upUnspent), hp0: run.heroes[0].hp };
  const res = T.resolveEvent(run, idx, 0); // the UI always names pilot 0 as "one pilot"
  must(res.ok, `resolveEvent refused: ${res.why}`);
  must(run.phase === 'event' && ev.resolved && ev.result === opt.result, 'the event is not resolved in place');
  const cost = (opt.cost && opt.cost.crystals) || 0;
  if (!fx.audit) eq(T.totalCrystals(run), had.crystals - cost + (fx.crystals || 0), 'the event’s crystals');
  if (fx.up) eq(run.heroes.map((h) => h.upUnspent), had.up.map((u) => u + fx.up), 'the event’s upgrade points');
  if (fx.damageOne) eq(run.heroes[0].hp, Math.max(1, had.hp0 - fx.damageOne), 'the event’s damage');
  if (fx.nextElite) must(run.nextElite === true, 'run.nextElite');
  if (fx.skipNext) must(run.skipNext === true, 'run.skipNext');
  let after = '';
  const f = ev.followup;
  if (f && f.kind === 'cardPick') {
    // one pilot takes one of three traits, or nobody does
    let took = null;
    for (const cid of f.offer) {
      const i = run.heroes.findIndex((h) => T.canAddCard(h, cid).ok);
      if (i < 0) continue;
      must(exec(run, { op: 'evTakeCard', hero: i, card: cid }).ok && f.done === true, 'evTakeCard');
      took = `${run.heroes[i].name} +${cid}`;
      break;
    }
    if (!took) f.done = true; // "Take nothing" (the UI sets it)
    after = `, ${took || 'took nothing'}`;
  } else if (f && f.kind === 'tradeCard') {
    const h = run.heroes[f.heroIdx];
    const drop = h.cards.find((c) => !T.isKinless(c));
    const gained = T.tradeCard(run, f.heroIdx, drop);
    Object.assign(f, { done: true, dropped: drop, gained }); // the UI keeps what happened on the follow-up
    if (gained) must(h.cards.includes(gained) && h.reserve.includes(drop), 'the trade did not swap');
    after = `, ${h.name} ${drop} -> ${gained}`;
  } else if (f && f.kind === 'respec') {
    must(run.heroes[0].upUnspent >= 6, 'a respec gave no points back');
    after = `, ${f.hero} respecced`;
  }
  train(run, S);
  run = reload(run);
  must(run.phase === 'event' && run.event.resolved, 'an event did not load back as resolved');
  const skipping = run.skipNext;
  const nextRow = run.map.all[id].next;
  T.finishNode(run); // "Onward"
  must(run.phase === 'map' && run.map.all[id].done, `phase after the event: ${run.phase}`);
  if (skipping) {
    eq(run.skipNext, false, 'run.skipNext is spent');
    const beyond = [...new Set(nextRow.flatMap((x) => run.map.all[x].next))];
    if (beyond.length) eq(run.available.slice().sort(), beyond.sort(), 'the shortcut lands two rows on');
  } else eq(run.available, nextRow, 'the next stops');
  S.did.event = true;
  S.events.push(def.id);
  run = reload(run);
  return { run, note: `event ${def.id}: map > event > map; "${opt.label}"${after}` };
}

/* ───────────────────────── a whole run ───────────────────────── */

/** The squad, made as the UI makes it; returns the run on its route (phase 'map'). */
function setOut(cfg) {
  // U.startDraft (src/ui/core.js)
  let run = T.newRun(cfg.seed);
  must(run.phase === 'draft', 'a new run is not in its draft');
  run.tide = cfg.tide || 'rising';
  run.party = T.newParty(cfg.players);
  if (cfg.rounds) run.party.rounds = cfg.rounds;
  eq(T.setLength(run, cfg.length || 'full'), true, 'T.setLength before the route opens');
  eq(run.party.owner.length, cfg.pilots.length, 'one pilot a player');
  const NAMES = 10; // the UI draws the draft's default name from the 'squad' stream (src/ui/core.js NAMES)
  T.runStream(run, 'squad').int(NAMES);
  must(!T.squadReady(run), 'an empty squad is ready');
  eq(T.chooseNode(run, 0).ok, false, 'a stop chosen before the route exists');
  cfg.pilots.forEach((p, i) => {
    let h;
    if (p.prebuilt) {
      const pb = T.PREBUILTS.find((x) => x.id === p.prebuilt);
      h = T.heroFromPrebuilt(run, pb);
      eq(h.upUnspent, 0, 'a pre-made pilot has spent its six points');
    } else {
      // the draft: two clades, six picks from packs of four, then the six points
      h = T.newDraftHero(run, p.name, 'the drafted', p.species);
      eq([h.species, h.cards, h.upUnspent], [['human'].concat(p.species), [], T.RULES.START_UP], 'a drafted pilot');
      while (h.cards.length < T.RULES.START_CARDS) {
        const pack = T.draftPack(run, h, 4);
        must(pack.length > 0 && pack.every((c) => T.canAddCard(h, c).ok), 'a pack with a card it cannot take');
        must(T.addCard(h, pack[h.cards.length % pack.length]).ok, 'a pick refused');
      }
      T.awaken(h); // the last pick wakes two cards
      eq(T.awakenedCount(h), T.RULES.START_AWAKE, 'cards awake after the draft');
      const cid = h.cards.find((c) => T.heroP(h, c) === 0);
      eq(T.adjustUp(h, cid, 'P', 1), { ok: true }, 'a point spent in the draft');
      T.autoAllocate(h); // "Auto"
      eq(h.upUnspent, 0, 'points left after Auto');
      // the UI keeps a made pilot's recipe (T.keepMade, localStorage); the recipe is what matters here
      const rec = T.validMade(T.madeFrom(h, ''));
      must(rec && rec.cards.length === 6, 'a drafted pilot’s recipe is not valid');
      h.madeId = rec.id;
    }
    T.awaken(h); // `confirmHero`
    must(T.awakenedCount(h) >= T.RULES.START_AWAKE, 'a pilot sets out with fewer than two cards awake');
    eq(sum(Object.values(h.up).map((u) => u[0] + u[1])) + h.upUnspent, T.RULES.START_UP, 'six points in all');
    if (cfg.online) {
      // players on screens of their own: each seat's pilot arrives as a command
      eq(T.execCommand(run, { op: 'addHero', hero: i, pilot: h }, [i]).ok, true, 'addHero');
      eq(T.execCommand(run, { op: 'addHero', hero: i, pilot: h }, [i]).ok, false, 'a second pilot for one seat');
    } else run.heroes.push(h);
    if (i < cfg.pilots.length - 1 && !cfg.playNow) T.runStream(run, 'squad').int(NAMES); // the next draft's default name
    run = T.deserializeRun(T.serializeRun(run)); // a draft can be left and resumed (U.resumeDraft)
    must(run.phase === 'draft', 'the draft did not load back as a draft');
  });
  must(T.squadReady(run), 'the squad is not ready');
  eq(run.crystals, 6, 'six crystals while drafting');
  T.startMap(run);
  eq(T.setLength(run, 'short'), false, 'T.setLength after the route opens');
  return run;
}

function playRun(cfg, opts) {
  opts = opts || {};
  const quiet = !!opts.quiet;
  const S = {
    cfg,
    covered: opts.covered || new Set(),
    did: { event: false, haven: false, garage: false },
    missions: 0,
    rewards: 0,
    took: 0,
    skipped: 0,
    upSpent: 0,
    gear: 0,
    pets: 0,
    events: [],
    played: [],
    lifelineSpent: false,
    secondLossSeen: false,
    ended: null,
    sizeNote: null,
  };
  const tag = cfg.name;
  let run = null;
  const step = (name, fn) => {
    if (!check(`${tag}: ${name}`, fn, quiet)) throw new Halt('stopped');
  };

  step('set out', () => {
    run = setOut(cfg);
    eq(run.phase, 'map', 'phase after T.startMap');
    eq([run.crystals, run.purses], [undefined, T.splitCrystals(6, cfg.players)], 'the purses');
    const rows = cfg.length === 'short' ? 5 : 7;
    eq([run.map.rows.length, Object.keys(run.map.all).length], [rows, rows === 7 ? 19 : 13], 'the route’s size');
    eq(run.available, run.map.rows[0], 'the three openers are open');
    eq([run.nodeId, run.map.current], [null, null], 'nowhere yet');
    // the expedition: a patron, a threat, three legs on three grounds, the last the threat's own
    const ex = T.expeditionOf(run);
    must(ex && ex.patronDef && ex.threatDef && ex.legs.length === 3, 'no expedition');
    eq(ex.legs.map((l) => l.ground).sort(), ['air', 'land', 'sea'], 'the three grounds');
    eq(ex.legs[2].ground, ex.threatDef.ground, 'the last leg is the threat’s ground');
    eq(run.map.actNames, ex.legs.map((l) => l.name), 'the legs name the route’s acts');
    eq([run.story.threat, T.threatName(run), T.threatTitle(run)], [ex.threatDef.name, ex.threatDef.name, ex.threatDef.name.replace(/^the /, 'The ')], 'the threat’s name');
    eq(run.story.log.length, 1, 'the first passage');
    eq([run.story.log[0].kind, run.story.log[0].title], ['start', 'Setting out'], 'the first passage');
    must(run.story.log[0].lines.some((l) => l.src === ex.patron), 'the patron’s brief is not in the first passage');
    // every stop on a board has a page of its leg's ground and a gravity of its lane
    Object.values(run.map.all).forEach((n) => {
      if (n.type === 'haven' || n.type === 'event') return eq([n.page, n.g], [null, undefined], 'a haven or event has no page');
      const page = T.PAGE_BY[n.page];
      must(page && typeof n.g === 'number', `stop ${n.id} has no page or gravity`);
      eq(!!page.big, !!T.MISSIONS[n.type].big, 'big pages are for big missions');
      if (!page.big) eq(page.ground, T.groundAt(run, n.row), `stop ${n.id}'s ground`);
      const lane = T.laneOf(n.col, run.map.rows[n.row].length);
      must(T.fitsLane(n.g, lane), `stop ${n.id}'s gravity ${n.g} is outside lane ${lane}`);
    });
    run = reload(run);
    const sc = T.scaleFor(run, { tier: 1, row: 0 });
    return `${run.heroes.map((h) => h.name).join(', ')}; ${ex.patronDef.title}, ${ex.threatDef.name}; legs ${ex.legs.map((l) => l.ground).join('/')}; power ${sc.power}: foes ${sc.hp}%, need ${sc.need >= 0 ? '+' : ''}${sc.need}`;
  });

  let stop = 0;
  while (run.phase === 'map' && stop < 12) {
    stop++;
    must(run.available.length > 0, 'nowhere to go');
    // the route shows every open stop as it will be played (T.previewStop); Train is open between stops
    for (const id of run.available) {
      const pv = T.previewStop(run, id);
      const n = run.map.all[id];
      must(pv.tier === n.tier && (pv.type === n.type || (run.nextElite && pv.type === 'elite')), 'a preview of another stop');
    }
    train(run, S);
    const id = pickStop(run, S);
    const node = run.map.all[id];
    const type = T.previewStop(run, id).type;
    step(`stop ${stop} (row ${node.row})`, () => {
      const out = type === 'haven' ? playHaven(run, S, id) : type === 'event' ? playEvent(run, S, id) : playMission(run, S, id);
      run = out.run;
      return out.note;
    });
  }

  step('the end', () => {
    eq([run.phase, run.over, run.mission], ['summary', true, null], 'the expedition is over');
    eq(S.ended, cfg.ends, 'how it ended');
    eq(run.won, cfg.ends === 'won', 'run.won');
    eq(run.history.length, S.missions, 'one history entry a mission');
    eq(run.stats.missions, S.missions, 'run.stats.missions');
    eq(run.stats.kills, sum(run.history.map((h) => h.kills)), 'run.stats.kills');
    eq(run.stats.rounds, sum(run.history.map((h) => h.rounds)), 'run.stats.rounds');
    eq(run.launched, S.missions, 'run.launched');
    must(run.purses.every((p) => Number.isInteger(p) && p >= 0), 'a purse below zero');
    if (cfg.ends === 'won') {
      // everything this run was asked to do on the way
      eq([S.did.event, S.did.haven, S.did.garage], [true, true, true], 'an event, a haven and the garage were visited');
      eq([S.lifelineSpent, run.lifeline, run.stats.lifelineUsed], [true, 0, true], 'the Lifeline was used once');
      must(S.secondLossSeen, 'the second-loss branch was never tried');
      must(S.took >= 1 && S.skipped >= 1, `traits taken ${S.took}, passed ${S.skipped}`);
      must(S.upSpent > 0, 'no upgrade point was spent');
      must(S.gear >= 1 && S.pets >= 1, `gear bought ${S.gear}, pets adopted ${S.pets}`);
      eq(run.map.all[run.nodeId].type, 'boss', 'the last stop is the Heart');
      eq(run.history[run.history.length - 1].archetype, 'boss', 'the last mission is the Heart');
    }
    // what the UI does at the summary (finishRunMeta): a made pilot's growth goes home; the meta counters move
    for (const h of run.heroes)
      if (h.madeId) {
        const home = T.validMade(T.progressRecord(h, { id: h.madeId, runs: 0, at: '' }, ''));
        must(home && home.runs === 1 && home.id === h.madeId, 'a made pilot’s growth does not go home as a valid recipe');
      }
    const row = run.map.all[run.nodeId].row + 1;
    must(row >= 1 && row <= run.map.rows.length, 'the row reached');
    return `${S.ended} after ${S.missions} missions (${S.played.join(', ')}), row ${row}/${run.map.rows.length}; kills ${run.stats.kills}, rounds ${run.stats.rounds}; purses ${J(run.purses)}; took ${S.took}, passed ${S.skipped}, UP spent ${S.upSpent}, gear ${S.gear}, pets ${S.pets}; events ${S.events.join(', ') || 'none'}`;
  });
  if (VERBOSE && !quiet) console.log(`     ${tag}: levels ${run.heroes.map((h) => `${h.name} L${T.pilotLevel(h)} kit ${h.cards.length}+${h.reserve.length}`).join(', ')}; first mission: ${S.sizeNote}`);
  return { run, S, json: T.serializeRun(run) };
}

/* ───────────────────────── the mission fields the run layer reads ───────────────────────── */

/** Wrap a mission so every field read from it is written down. */
function recording(obj, at, seen) {
  if (obj === null || typeof obj !== 'object') return obj;
  return new Proxy(obj, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r);
      if (typeof k === 'symbol' || typeof v === 'function') return v;
      if (Array.isArray(t) && k === 'length') return v;
      const p = Array.isArray(t) ? at + '[]' : at ? at + '.' + k : k;
      seen.add(p);
      return recording(v, p, seen);
    },
    ownKeys(t) {
      seen.add(at + '.*');
      return Reflect.ownKeys(t);
    },
    set() {
      throw new Halt(`the run layer wrote to the mission at ${at}`);
    },
  });
}
// The documented list (docs/engine-run-api.md). Containers are listed with their leaves.
const READ_BY_REWARDS = ['archetype', 'bonus', 'bonus[]', 'bonus[].*', 'bonus[].achieved', 'isBoss', 'round', 'stats', 'stats.kills', 'tier', 'title', 'won'];
const READ_BY_RESULT = ['archetype', 'enemies', 'enemies[]', 'enemies[].boss', 'enemies[].elite', 'enemies[].name', 'isBoss', 'log', 'log[]', 'log[].who', 'log[].r', 'log[].hero', 'log[].text', 'purses', 'purses[]', 'round', 'secondWindUsed', 'stats', 'stats.kills', 'title', 'won'];
const READ_ON_A_LOSS = ['heroes', 'heroes[]', 'heroes[].downed'];

function pairOnTheRoad(seed) {
  const run = T.newRun(seed);
  run.party = T.newParty(2);
  ['cavitt', 'ossa'].forEach((id) => {
    const h = T.heroFromPrebuilt(run, T.PREBUILTS.find((p) => p.id === id));
    T.awaken(h);
    run.heroes.push(h);
  });
  T.startMap(run);
  return run;
}

function fieldChecks() {
  check('fields: the run layer reads exactly the documented mission fields, and writes none', () => {
    const lists = {};
    for (const how of ['win', 'clock', 'wipe']) {
      const run = pairOnTheRoad(77);
      T.chooseNode(run, run.available[0]);
      T.addNote(run.mission, 0, 'a line of story');
      fake(run, how, 1);
      const m = run.mission;
      const a = new Set();
      const b = new Set();
      T.missionRewards(run, recording(m, '', a));
      // bonus fields other than `achieved` are read only because each goal is copied whole
      const leaves = [...a].filter((p) => !/^bonus\[\]\.(?!achieved$|\*$)/.test(p));
      eq(leaves.sort(), READ_BY_REWARDS.slice().sort(), `T.missionRewards reads (${how})`);
      run.mission = recording(m, '', b);
      T.applyMissionResult(run);
      const want = READ_BY_RESULT.concat(how === 'win' ? [] : READ_ON_A_LOSS);
      eq([...b].sort(), want.slice().sort(), `T.applyMissionResult reads (${how})`);
      lists[how] = run.phase;
    }
    eq(lists, { win: 'reward', clock: 'reward', wipe: 'summary' }, 'where each outcome leaves the run');
    return `${READ_BY_REWARDS.length} + ${READ_BY_RESULT.length} + ${READ_ON_A_LOSS.length} paths`;
  });

  check('fields: a mission object made by hand, holding only those fields, is enough', () => {
    const run = pairOnTheRoad(78);
    const id = run.available[0];
    const node = run.map.all[id];
    // what T.chooseNode does for a mission stop, without T.startMission
    run.nodeId = run.map.current = id;
    T.settlePurses(run);
    const { spec } = T.missionSpec(run, node.type, node.tier);
    run.launched++;
    run.mission = {
      archetype: node.type,
      tier: node.tier,
      title: spec.title,
      isBoss: !!spec.isBoss,
      won: true,
      round: 7,
      stats: { kills: 4 },
      bonus: spec.bonus.map((b, i) => Object.assign({}, b, { achieved: i === 0 })),
      purses: run.purses.slice(),
      secondWindUsed: false,
      enemies: spec.enemies.map((e) => ({ name: T.ENEMIES[e.type].name, boss: false, elite: false })),
      log: [{ r: 3, who: 'note', hero: 1, text: 'held the ridge' }],
      heroes: run.heroes,
    };
    run.phase = 'mission';
    run.heroes[0].hp = 5;
    const back = T.deserializeRun(T.serializeRun(run)); // such a mission saves and loads
    must(back.mission.heroes === back.heroes && back.mission.title === spec.title, 'a hand-made mission did not load back');
    const rw = T.missionRewards(back, back.mission);
    T.applyMissionResult(back);
    eq([back.phase, back.mission, rw.up, rw.crystals], ['reward', null, 3, 4 + node.tier + 2], 'the result of a hand-made mission');
    eq(back.history[0].notes, [{ r: 3, hero: 1, text: 'held the ridge' }], 'the players’ lines reach the chronicle');
    eq(back.heroes[0].hp, 12, 'wounds bound');
    back.heroes.forEach((h, i) => exec(back, { op: 'skipCard', hero: i }));
    T.finishNode(back);
    eq(back.phase, 'map', 'phase after Onward');
    must(T.currentPassage(back).lines.some((l) => l.own && l.text === 'held the ridge'), 'the line is not in the passage');
    return `${Object.keys(run.mission).length} fields`;
  });

  check('fields: T.applyMissionResult needs T.missionRewards called first, every time', () => {
    const run = pairOnTheRoad(79);
    T.chooseNode(run, run.available[0]);
    fake(run, 'win', 1);
    let threw = false;
    try {
      T.applyMissionResult(run);
    } catch (e) {
      threw = true;
    }
    must(threw, 'T.applyMissionResult worked with no reward made (run.lastReward null)');
    // and with the reward of the mission before still on the run, that one is paid again
    const two = pairOnTheRoad(79);
    T.chooseNode(two, two.available[0]);
    fake(two, 'win', 1);
    T.missionRewards(two, two.mission);
    T.applyMissionResult(two);
    const first = two.lastReward.purse.slice();
    two.heroes.forEach((h, i) => exec(two, { op: 'skipCard', hero: i }));
    T.finishNode(two);
    T.chooseNode(two, two.available.find((id) => isMission(two.map.all[id].type)));
    const purses = two.purses.slice();
    fake(two, 'win', 1);
    two.mission.bonus.forEach((b) => (b.achieved = false));
    T.applyMissionResult(two); // no T.missionRewards
    eq(two.purses, purses.map((p, s) => p + first[s]), 'a stale reward is paid out again');
    return 'it throws on a null run.lastReward, and pays a stale one out again';
  });
}


/* ───────────────────────── every event, every option ───────────────────────── */
/**
 * The three runs meet three events of twelve. Here every option of every event is taken once, on a pair with
 * crystals to spend standing at an event stop. Only how the event got there is made by hand (run.event is what
 * T.chooseNode sets); T.resolveEvent, the follow-ups and T.finishNode are the real ones.
 */
function eventChecks() {
  check('events: every option of all the events resolves, follows up and returns to the route', () => {
    let n = 0;
    const kinds = new Set();
    for (const def of T.EVENTS)
      def.options.forEach((opt, idx) => {
        const run = pairOnTheRoad(90);
        const id = run.available[0];
        run.nodeId = run.map.current = id;
        run.purses = [9, 8];
        run.heroes[0].hp = 10;
        run.heroes[1].hp = 20;
        run.phase = 'event';
        run.event = { def, resolved: false, result: null, followup: null };
        const fx = opt.fx || {};
        const had = { crystals: 17, up: run.heroes.map((h) => h.upUnspent), hp: run.heroes.map((h) => h.hp) };
        const what = `${def.id}[${idx}]`;
        const res = T.resolveEvent(run, idx, 0);
        eq([res.ok, res.result, run.phase], [true, opt.result, 'event'], what);
        eq([run.event.resolved, run.event.result], [true, opt.result], `${what} resolved`);
        const cost = (opt.cost && opt.cost.crystals) || 0;
        if (fx.audit) eq(run.purses, [5, 4], `${what}: ten or more crystals are halved, purse by purse`);
        else eq(T.totalCrystals(run), had.crystals - cost + (fx.crystals || 0), `${what} crystals`);
        // (a respec hands pilot 0 its spent points back: it is checked with the follow-up below)
        const from = fx.respec ? 1 : 0;
        eq(run.heroes.map((h) => h.upUnspent).slice(from), had.up.map((u) => u + (fx.up || 0)).slice(from), `${what} upgrade points`);
        const heal = (hp) => (fx.healAll === 'full' ? 26 : fx.healAll === 'half' ? hp + Math.ceil((26 - hp) / 2) : typeof fx.healAll === 'number' ? Math.min(26, hp + fx.healAll) : hp);
        eq(run.heroes.map((h) => h.hp), [Math.max(1, heal(had.hp[0]) - (fx.damageOne || 0)), heal(had.hp[1])], `${what} vitality`);
        eq([run.nextElite, run.skipNext, run.bossBonusHp], [!!fx.nextElite, !!fx.skipNext, fx.bossBonusHp || 0], `${what} flags`);
        const f = run.event.followup;
        eq(f ? f.kind : null, fx.respec ? 'respec' : fx.cardPick ? 'cardPick' : fx.tradeCard ? 'tradeCard' : null, `${what} follow-up`);
        if (f) kinds.add(f.kind);
        if (f && f.kind === 'respec') {
          eq([f.hero, run.heroes[0].upUnspent], [run.heroes[0].name, 6], `${what}: every point comes back`);
          exec(run, { op: 'autoUp', hero: 0 });
          eq(run.heroes[0].upUnspent, 0, `${what}: and is spent again`);
        } else if (f && f.kind === 'cardPick') {
          eq(f.offer.length, 3, `${what}: three traits`);
          const i = run.heroes.findIndex((h) => T.canAddCard(h, f.offer[0]).ok);
          must(i >= 0 && exec(run, { op: 'evTakeCard', hero: i, card: f.offer[0] }).ok && f.done, `${what}: a trait taken`);
          eq(run.heroes[i].cards.length, 7, `${what}: the kit grew`);
        } else if (f && f.kind === 'tradeCard') {
          eq(f.heroIdx, 0, `${what}: the pilot named sheds the trait`);
          const h = run.heroes[0];
          const drop = h.cards[0];
          const gained = T.tradeCard(run, 0, drop);
          must(gained && h.cards[0] === gained && h.reserve.includes(drop) && h.cards.length === 6, `${what}: the trade`);
          eq(T.CARD[gained].clades.some((sp) => T.CARD[drop].clades.includes(sp)), true, `${what}: the same bloodline`);
          eq(h.up[drop].length, 2, `${what}: the trait shed keeps its points`);
        }
        const next = run.map.all[id].next.slice();
        T.finishNode(run);
        eq([run.phase, run.map.all[id].done, run.skipNext], ['map', true, false], `${what} back on the route`);
        if (fx.skipNext) {
          eq(run.available.slice().sort(), [...new Set(next.flatMap((x) => run.map.all[x].next))].sort(), `${what}: the shortcut`);
          must(next.every((x) => run.map.all[x].done), `${what}: the row skipped is marked done`);
        } else eq(run.available, next, `${what} next stops`);
        if (fx.nextElite) {
          // the next stop that can hold one becomes an Elite, and says so before it is chosen
          const stand = run.available.find((x) => ['swarm', 'vault', 'hidden', 'cascade', 'salvage', 'survey'].includes(run.map.all[x].type));
          must(stand != null, `${what}: no stop for the elite to stand in`);
          eq(T.previewStop(run, stand).type, 'elite', `${what}: the preview shows the elite`);
          eq(T.chooseNode(run, stand), { ok: true, type: 'elite' }, `${what}: the elite stands in`);
          eq([run.map.all[stand].type, run.nextElite, run.mission.archetype], ['elite', false, 'elite'], `${what}: the stop is an Elite now`);
          must(run.mission.enemies.some((e) => e.elite) && run.mission.eliteKind, `${what}: no elite on the board`);
        }
        if (fx.bossBonusHp) {
          // the Heart keeps the bonus until the finale, however far off
          const boss = Object.values(run.map.all).find((x) => x.type === 'boss');
          run.available = [boss.id];
          T.chooseNode(run, boss.id);
          const heart = run.mission.enemies.find((e) => e.boss);
          eq(heart.maxHp, T.foeHp(T.ENEMIES.heart.hp[2]) + fx.bossBonusHp, `${what}: the Heart’s vitality`);
        }
        n++;
      });
    // "one pilot" is the pilot the caller names; with none named, the 'event' stream names one
    const run = pairOnTheRoad(91);
    run.nodeId = run.map.current = run.available[0];
    run.phase = 'event';
    run.event = { def: T.EVENTS.find((e) => e.id === 'storm'), resolved: false, result: null, followup: null };
    T.resolveEvent(run, 0);
    eq(run.heroes.map((h) => h.hp).sort(), [22, 26], 'with no pilot named, one of them is hurt');
    return `${T.EVENTS.length} events, ${n} options; follow-ups ${[...kinds].sort().join(', ')}`;
  });
}

/* ───────────────────────── the kit between missions; the docs' driver ───────────────────────── */

function kitChecks(finished) {
  check('kit: a reserve trait is swapped into the kit, and worn gear is sold for half', () => {
    const src = finished.find((r) => r.heroes.some((h) => h.reserve.length && h.gear.length));
    must(src, 'no finished run has a pilot with a reserve trait and gear');
    const run = T.deserializeRun(T.serializeRun(src));
    const i = run.heroes.findIndex((h) => h.reserve.length && h.gear.length);
    const h = run.heroes[i];
    const inId = h.reserve[0];
    const outs = T.loadOuts(h, inId);
    must(outs.length > 0, 'nothing in the kit can make room');
    const points = h.up[outs[0]].slice();
    eq(exec(run, { op: 'loadCard', hero: i, card: inId, out: outs[0] }).ok, true, 'loadCard');
    must(h.cards.includes(inId) && h.reserve.includes(outs[0]) && h.cards.length <= T.RULES.MAX_CARDS, 'the kit after the swap');
    eq(h.up[outs[0]], points, 'the trait left behind keeps its points');
    const g = T.GEAR_BY[h.gear[0].id];
    const seat = T.purseSeat(run, i);
    const purse = run.purses[seat];
    eq(exec(run, { op: 'sellGear', hero: i, gi: 0 }).ok, true, 'sellGear');
    eq(run.purses[seat], purse + Math.floor(g.price / 2), 'gear sells for half');
    must(!h.gear.some((x) => x.id === g.id) && !(g.card && T.holds(h, g.card)), 'the gear sold is still worn, or its card held');
    // the kit is set while a mission lasts
    const live = pairOnTheRoad(92);
    T.chooseNode(live, live.available[0]);
    eq(T.changeLoadout(live, 0, 'x', null), { ok: false, why: 'the kit is set for this mission' }, 'a swap in a mission');
    return `${h.name}: ${inId} in for ${outs[0]}; ${g.name} sold for ${Math.floor(g.price / 2)} ◇`;
  });
}

/** The driver listing in docs/engine-run-api.md is run as it is printed there, so the document cannot go stale. */
function driverCheck() {
  check('docs: the driver listing in docs/engine-run-api.md plays a run to its summary', () => {
    const fs = require('fs');
    const file = path.join(__dirname, '..', 'docs', 'engine-run-api.md');
    if (!fs.existsSync(file)) return 'skipped: the document is not written yet';
    const found = /```js\n(\/\/ DRIVER[\s\S]*?)```/.exec(fs.readFileSync(file, 'utf8'));
    must(found, 'no ```js block starting "// DRIVER" in the document');
    const lines = found[1].trim().split('\n').length;
    const { startRun, step, endMission } = new Function('T', found[1] + '\nreturn { startRun, step, endMission };')(T);
    let run = startRun(61, [T.PREBUILTS[3], T.PREBUILTS[4]], { players: 2 });
    eq(run.phase, 'map', 'the driver’s run starts on the route');
    let missions = 0;
    const seen = new Set();
    const ui = {
      // a kind of stop not visited yet first, so every branch of the listing runs
      stop: (stops) => (stops.find((s) => ['haven', 'event', 'crossing'].includes(s.node.type) && !seen.has(s.node.type)) || stops[0]).id,
      vehicles: (r) => r.heroes.map((h, i) => (i ? null : 'runner')),
      trait: (r, i, offer) => (i ? null : offer[0]),
      drop: (r, i, card, drops) => drops[0],
      train: (r) => r.heroes.forEach((h) => T.autoAllocate(h)),
      haven: (r) => T.havenRest(r, false),
      option: (r, def) => def.options.findIndex((o) => !(o.cost && o.cost.crystals) || T.totalCrystals(r) >= o.cost.crystals),
      followup: (r, f) => {
        if (f.kind === 'tradeCard') T.tradeCard(r, f.heroIdx, r.heroes[f.heroIdx].cards[0]);
      },
    };
    for (let guard = 0; guard < 40 && run.phase !== 'summary'; guard++) {
      seen.add(run.phase);
      if (run.nodeId != null) seen.add(run.map.all[run.nodeId].type);
      if (run.phase === 'mission') {
        missions++;
        const bonus = {};
        run.mission.bonus.forEach((b) => (bonus[b.id] = true));
        run.heroes.forEach((h) => (h.hp = 17));
        endMission(run, { won: true, beats: 6, kills: 3, bonus });
      } else step(run, ui);
      run = T.deserializeRun(T.serializeRun(run));
    }
    eq([run.phase, run.won, run.over, run.stats.missions], ['summary', true, true, missions], 'the driver’s run');
    for (const ph of ['map', 'garage', 'mission', 'reward', 'haven', 'event'])
      must(seen.has(ph), `the driver’s run never reached phase ${ph}`);
    must(lines <= 75, `the listing has grown to ${lines} lines`);
    return `${lines} lines; won after ${missions} missions, through a garage, a haven and an event`;
  });
}

function saveChecks(run) {
  check('saves: T.saveRun / T.loadRun / T.clearSave use localStorage["tumult_v2_run"] and fail soft without it', () => {
    const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const store = new Map();
    const stub = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => void store.set(k, String(v)),
      removeItem: (k) => void store.delete(k),
    };
    try {
      Object.defineProperty(globalThis, 'localStorage', { value: stub, configurable: true, writable: true });
      eq(T.loadRun(), null, 'T.loadRun with nothing saved');
      eq(T.saveRun(run), true, 'T.saveRun');
      eq([...store.keys()], ['tumult_v2_run'], 'the key written');
      eq(T.serializeRun(T.loadRun()), T.serializeRun(run), 'T.loadRun gives the run back');
      T.clearSave();
      eq(store.size, 0, 'T.clearSave');
      eq(T.loadMeta(), { runs: 0, wins: 0, bestRow: 0, bestKills: 0 }, 'T.loadMeta with nothing saved');
      // without storage every one of them fails soft
      Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true, writable: true });
      eq([T.saveRun(run), T.loadRun()], [false, null], 'no storage');
      T.clearSave();
    } finally {
      if (had) Object.defineProperty(globalThis, 'localStorage', had);
      else delete globalThis.localStorage;
    }
    let newer = false;
    try {
      T.deserializeRun(J({ v: T.SAVE_VERSION + 1 }));
    } catch (e) {
      newer = /newer version/.test(e.message);
    }
    must(newer, 'a save from a newer version was accepted');
    return `save version ${T.SAVE_VERSION}, ${T.serializeRun(run).length} bytes at the summary`;
  });
}

/* ───────────────────────── main ───────────────────────── */

const RUNS = [
  { name: 'solo', seed: 11, players: 1, pilots: [{ prebuilt: 'cavitt' }], loseMission: 2, eventOption: 0, ends: 'won' },
  { name: 'pair', seed: 21, players: 2, playNow: true, rounds: 'live', pilots: [{ prebuilt: 'cavitt' }, { prebuilt: 'ossa' }], loseMission: 2, eventOption: 1, fullRest: true, ends: 'won' },
  { name: 'trio', seed: 37, players: 3, online: true, tide: 'flood', pilots: [{ prebuilt: 'marish' }, { name: 'Wren', species: ['otter', 'owl'] }, { prebuilt: 'kess' }], loseMission: 1, eventOption: 2, ends: 'won' },
  { name: 'wipe', seed: 41, players: 2, length: 'short', pilots: [{ prebuilt: 'veil' }, { prebuilt: 'mycel' }], loseMission: 99, wipeMission: 2, eventOption: 0, ends: 'wiped' },
  { name: 'heart', seed: 53, players: 1, length: 'short', pilots: [{ prebuilt: 'ossa' }], loseMission: 99, loseBoss: true, eventOption: 0, ends: 'lost at the Heart' },
];

function main() {
  const realRandom = Math.random;
  const realNow = Date.now;
  Math.random = () => {
    throw new Halt('Math.random was called');
  };
  Date.now = () => {
    throw new Halt('Date.now was called');
  };
  const covered = new Set();
  const finished = [];
  let lastWon = null;
  try {
    check('bundle: one require defines T with the run layer', () => {
      must(global.T === T, 'require did not return global.T');
      for (const f of ['newRun', 'startMap', 'chooseNode', 'missionSpec', 'startMission', 'missionRewards', 'applyMissionResult', 'finishNode', 'serializeRun', 'deserializeRun'])
        must(typeof T[f] === 'function', `T.${f} is missing`);
      return `${Object.keys(T).length} names on T, save version ${T.SAVE_VERSION}`;
    });
    for (const cfg of RUNS) {
      const at = new Set(covered);
      try {
        const first = playRun(cfg, { covered });
        finished.push(first.run);
        if (cfg.ends === 'won') lastWon = first.run;
        // the same seed and the same choices are the same run, to the byte
        check(`${cfg.name}: played again from its seed, it is the same run to the byte`, () => {
          const again = playRun(cfg, { covered: at, quiet: true });
          must(again.json === first.json, 'the second playing differs from the first');
          return `${first.json.length} bytes`;
        });
      } catch (e) {
        if (!(e instanceof Halt)) throw e;
        checks++;
        failed++;
        console.log(`FAIL ${cfg.name}: the run could not go on :: ${e.message}`);
      }
    }
    check('coverage: the runs together played every mission archetype', () => {
      const all = Object.keys(T.MISSIONS).sort();
      eq([...covered].sort(), all, 'archetypes played');
      return all.join(', ');
    });
    fieldChecks();
    eventChecks();
    kitChecks(finished);
    driverCheck();
    if (lastWon) saveChecks(lastWon);
  } finally {
    Math.random = realRandom;
    Date.now = realNow;
  }
  console.log(`${failed ? 'FAILED' : 'passed'}: ${checks - failed}/${checks} checks, ${asserts} assertions`);
  process.exit(failed ? 1 : 0);
}

main();
