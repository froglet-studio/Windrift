#!/usr/bin/env node
'use strict';
/**
 * Landfall check: LF.Run, the driver around the real run layer (game/lf-run.js).
 *
 *   node prototypes/landfall/checks/run.check.js        one line per check; exit 0 when all pass
 *   node prototypes/landfall/checks/run.check.js -v     also print each run's stops
 *
 * Every run here is played through LF.Run alone, the way the screens play it; only the mission itself is
 * faked (LF.Run.fake sets the fields the run layer reads back). The run is written out and read back after
 * every step, and a second copy of each run is played without saving at all: the two must end the same.
 *
 *   solo    one pilot, Short route, Steady wind
 *   pair    "Play now" (Rosh and Nedira), Full route, Steady wind
 *   trio    three pilots, Full route, Gale
 *   wipe    a pair that wins once and is then wiped
 *   heart   a solo Short route won up to the Heart and lost there with the Lifeline unspent
 *   line    the Lifeline: one loss with someone standing is carried, the second ends the expedition
 *
 * Math.random and Date.now throw while anything is played: the driver must need neither.
 */
const path = require('path');
const load = require(path.join(__dirname, 'load.js'));

let loaded;
let loadNote = '';
try {
  loaded = load();
} catch (err) {
  // a sibling sim file that is half written must not hide what this check is about
  loadNote = 'the whole sim did not load (' + String(err.message).split('\n')[0] + '): checked with lf-run.js alone';
  loaded = load({ only: ['lf-run.js'] });
}
const { T, LF } = loaded;
const R = LF.Run;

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
const eq = (got, want, what) => must(J(got) === J(want), `${what}: want ${J(want)}, got ${J(got)}`);
function check(name, fn) {
  checks++;
  try {
    const note = fn();
    console.log(`ok   ${name}${note ? ' :: ' + note : ''}`);
    return true;
  } catch (e) {
    failed++;
    console.log(`FAIL ${name} :: ${e instanceof Halt ? e.message : e.stack}`);
    return false;
  }
}

/* no clock and no dice of the platform's while the driver runs */
const realRandom = Math.random;
const realNow = Date.now;
function sealed(fn) {
  Math.random = () => {
    throw new Error('Math.random was called');
  };
  Date.now = () => {
    throw new Error('Date.now was called');
  };
  try {
    return fn();
  } finally {
    Math.random = realRandom;
    Date.now = realNow;
  }
}

/* ───────────────────────── helpers ───────────────────────── */
/** Write the run out and read it back, as a page reload would; the copy must write out the same. */
function reload(run) {
  const json = R.serialize(run);
  const back = R.deserialize(json);
  must(R.serialize(back) === json, 'a run read back from its save writes out differently');
  if (back.mission) must(back.mission.heroes === back.heroes, 'a loaded mission does not play the run’s own pilots');
  return back;
}
/** Every string in a view, with the path it was found at. */
function strings(x, at, out) {
  out = out || [];
  if (typeof x === 'string') out.push([at, x]);
  else if (Array.isArray(x)) x.forEach((y, i) => strings(y, at + '[' + i + ']', out));
  else if (x && typeof x === 'object') Object.keys(x).forEach((k) => strings(x[k], at + '.' + k, out));
  return out;
}
/* words of the turn game that must not reach a player */
const TURN_WORDS = /\b(rounds?|hero(?:es)?|bloodlines?|species|nodes?|hp|HP|UP)\b|◇/;
function clean(view, what) {
  strings(view, what).forEach(([at, s]) => /\.(n|name|title)$/.test(at) || must(!TURN_WORDS.test(s), `${at} still speaks the turn game: "${s}"`));
}
/**
 * Is a run driven by LF.Run the run the engine's own calls leave? Landfall's one key on the run (run.lf: the
 * briefing, the path walked, the seat flown) is its own, so the engine's copy is given the same before the
 * two are compared byte for byte.
 */
function sameAsEngine(twin, run) {
  twin.lf = JSON.parse(J(run.lf));
  if (!run.mission || !twin.mission || R.launchedWith !== 'LF.newMission') return R.serialize(twin) === R.serialize(run);
  // a mission begun by LF.newMission stands on the land: the run around it, and what the mission is, must still
  // be the engine's (the squad are the run's own pilots, so where they stand on the land is left out)
  const bare = (x) => {
    const o = JSON.parse(R.serialize(x));
    o.heroes.forEach((h) => delete h.lf);
    const m = o.mission;
    o.mission = [m.archetype, m.tier, m.seed, m.round, m.enemies.map((e) => [e.type, e.hp, e.maxHp, e.pos]), (m.vehicles || []).map((v) => [v.type, v.owner]), m.bonus.map((b) => b.id), m.clock && m.clock.value - ((m.lf && m.lf.clockPlus) || 0)];
    return J(o);
  };
  return bare(twin) === bare(run);
}
/** Every way from a stop to the end of the route, as lists of stop kinds. */
function waysFrom(mp, id) {
  const all = {};
  mp.rows.forEach((row) => row.forEach((n) => (all[n.id] = n)));
  const walk = (i) => (all[i].next.length ? all[i].next.flatMap((x) => walk(x).map((p) => [all[i].type].concat(p))) : [[all[i].type]]);
  return walk(id);
}
/** The open stop whose best way on visits the most kinds this run has not seen yet. */
function pickStop(run, want) {
  const mp = R.map(run);
  let best = null;
  let bestScore = -1;
  mp.open.forEach((id) => {
    const score = Math.max(...waysFrom(mp, id).map((p) => want.filter((k) => p.includes(k)).length));
    if (score > bestScore) {
      best = id;
      bestScore = score;
    }
  });
  return best;
}

/**
 * Play a run to its summary through LF.Run. `plan(n, briefing)` names the n-th mission's result:
 * 'won-all' | 'won-none' | 'lost-clock' | 'wiped'. `save` reloads the run after every step.
 * Returns { run, log, seen }.
 */
function play(opts, plan, save) {
  let run = R.start(opts);
  const step = () => {
    if (save) run = reload(run);
  };
  const log = [];
  const seen = { kinds: {}, took: 0, skipped: 0, trained: 0, swapped: 0, bought: 0, sold: 0, rested: 0, events: [], vehicles: null, lifeline: 0, elite: 0 };
  const want = ['crossing', 'haven', 'event'];
  let missions = 0;
  let guard = 0;
  step();
  must(R.phase(run) === 'map', 'a new run does not open on the route');
  const size = run.heroes.length;
  clean(R.expedition(run), 'expedition');

  const train = () => {
    R.squad(run).forEach((p) => {
      let left = p.up;
      for (const c of p.cards) {
        while (left > 0 && c.kind === 'trait') {
          // awaken first, then P and E in turn
          const which = !c.awake || c.e < c.p ? 'E' : 'P';
          const r = R.upgrade(run, p.i, c.id, which);
          if (!r.ok) {
            const other = R.upgrade(run, p.i, c.id, which === 'E' ? 'P' : 'E');
            if (!other.ok) break;
          }
          left--;
          seen.trained++;
          const now = R.pilot(run, p.i).cards.find((x) => x.id === c.id);
          c.p = now.p;
          c.e = now.e;
          c.awake = now.awake;
        }
      }
      must(R.pilot(run, p.i).up === left, `${p.name}: points do not add up after training`);
    });
  };

  while (R.phase(run) !== 'summary') {
    must(guard++ < 200, 'the run does not end');
    const ph = R.phase(run);
    if (ph === 'map') {
      const open = R.choices(run);
      must(open.length > 0, 'the route has no open stop');
      open.forEach((c) => clean(c.preview, 'preview'));
      must(!R.choose(run, 9999).ok, 'a stop that is not open was chosen');
      const id = pickStop(run, want.filter((k) => !seen.kinds[k]));
      const pv = R.preview(run, id);
      const before = R.serialize(run);
      // the same stop through the engine's own T.chooseNode, on a copy: the driver must leave the same run
      const twin = R.deserialize(before);
      const r = R.choose(run, id);
      must(r.ok, 'the stop was refused: ' + r.why);
      eq(r.type, pv.type, 'the stop is what its preview said');
      seen.kinds[r.type] = (seen.kinds[r.type] || 0) + 1;
      log.push(r.type);
      if (R.phase(run) === 'haven' || R.phase(run) === 'event' || R.phase(run) === 'garage') {
        T.chooseNode(twin, id);
        must(sameAsEngine(twin, run), 'choosing a ' + r.type + ' differs from T.chooseNode');
      } else {
        must(R.phase(run) === 'briefing', 'a mission stop does not wait at its briefing');
        play.twin = twin;
        play.twinId = id;
      }
      step();
    } else if (ph === 'garage') {
      const g = R.garage(run);
      clean(g, 'garage');
      eq(g.pilots.length, size, 'one vehicle a pilot');
      must(g.vehicles.length === 5, 'the garage does not show five vehicles');
      // pick against the suggestions, so a pick that is lost shows
      const picks = g.pilots.map((p, i) => (i === 0 ? (p.suggested === 'wing' ? 'runner' : 'wing') : p.suggested === 'crawler' ? 'skiff' : 'crawler'));
      must(!R.pickVehicle(run, 0, 'submarine').ok, 'a vehicle that does not exist was picked');
      // every seat but the last is picked; the last is left to the page's suggestion
      picks.forEach((v, i) => i < size - 1 || size === 1 ? must(R.pickVehicle(run, i, v).ok, 'pick refused') : (picks[i] = g.pilots[i].suggested));
      step();
      must(R.setOut(run).ok, 'set out refused');
      must(R.phase(run) === 'briefing', 'the garage does not lead to the briefing');
      eq(R.briefing(run).vehicles.map((v) => v.id), picks, 'the briefing lists the picks');
      step();
      must(R.backToGarage(run).ok && R.phase(run) === 'garage', 'cannot go back to the garage');
      must(R.setOut(run).ok, 'set out refused the second time');
      seen.vehicles = picks;
      play.twin = null;
      step();
    } else if (ph === 'briefing') {
      const b = R.briefing(run);
      clean(b, 'briefing');
      must(b.title && b.objective && b.place && b.place.name, 'the briefing lacks a title, an objective or a place');
      must(b.foes.length > 0 && b.foes.every((f) => f.n > 0 && f.hp > 0 && f.name), 'the briefing has no foes');
      eq(b.bonus.length, 2, 'two bonus goals');
      must(b.tier >= 1 && b.tier <= 3, 'tier out of range');
      if (b.type === 'elite') seen.elite++;
      const m = R.beginMission(run, { beatS: 6 });
      must(R.phase(run) === 'mission' && run.mission === m, 'the mission did not begin');
      must(R.beginMission(run) === m, 'beginning twice makes a second mission');
      eq(m.archetype, b.type, 'the mission is the one briefed');
      if (b.vehicles) {
        eq(
          m.vehicles.filter((v) => v.owner != null).map((v) => v.type),
          seen.vehicles,
          'the garage picks are the mission’s vehicles',
        );
        eq(R.briefing(run).vehicles.map((v) => v.id), seen.vehicles, 'the briefing still lists them once begun');
      }
      if (play.twin) {
        // the engine's own launch of the same stop, on the copy taken before it was chosen
        T.chooseNode(play.twin, play.twinId);
        must(sameAsEngine(play.twin, run), 'choose + beginMission differs from T.chooseNode’s own launch');
      }
      play.twin = null;
      must(!R.finish(run).ok, 'a mission in play could be walked away from');
      must(!R.upgrade(run, 0, m.heroes[0].cards[0], 'P').ok, 'points were spent during a mission');
      step();
    } else if (ph === 'mission') {
      const b = R.briefing(run);
      clean(b, 'briefing in play');
      const kind = plan(missions++, b, run);
      const hpBefore = run.heroes.map((h) => h.hp);
      R.fake(run, kind);
      const m = run.mission;
      const next = R.endMission(run, m);
      must(run.mission === null, 'the mission is still attached');
      must(R.endMission(run, m) === next, 'ending a mission twice changed the run');
      log[log.length - 1] += ':' + kind;
      if (kind === 'wiped') must(next === 'summary' && R.summary(run).wiped, 'a wipe did not end the expedition');
      else if (kind === 'lost-clock') {
        if (b.boss) must(next === 'summary', 'a lost Heart did not end the expedition');
        else if (next === 'reward') {
          const rw = R.reward(run);
          must(rw.lifeline && !rw.won && rw.up === 0 && rw.crystals === 0 && rw.settled, 'the Lifeline reward is not empty');
          must(rw.lifelinesLeft === 0, 'the Lifeline was not spent');
          must(run.heroes.every((h) => !h.downed && h.hp >= 6), 'the Lifeline did not stand the squad up');
          seen.lifeline++;
        } else must(next === 'summary' && seen.lifeline === 1, 'a loss with no Lifeline left did not end the expedition');
      } else {
        must(next === 'reward', 'a win did not lead to the reward');
        const rw = R.reward(run);
        must(rw.won && !rw.lifeline, 'a win reads as a loss');
        const met = rw.bonus.filter((x) => x.achieved).length;
        const both = rw.bonus.find((x) => x.id === 'both');
        if (kind === 'won-all') eq(met, rw.bonus.length, 'every bonus goal met');
        else eq(met, both ? 1 : 0, 'no bonus goal met (but the Heart’s "every pilot standing", which is decided here)');
        if (both) must(both.achieved, `the Heart’s "every pilot standing" is false for a squad of ${size} that all stand`);
        eq(rw.up, 2 + met + (b.elite ? 1 : 0), 'upgrade points paid');
        eq(rw.crystals, 4 + b.tier + 2 * met + (b.elite ? 4 : 0) + (b.boss ? 10 : 0), 'omnicrystals paid');
        must(run.heroes.every((h, i) => h.hp >= hpBefore[i]), 'a won mission cost vitality by itself');
      }
      step();
    } else if (ph === 'reward') {
      const rw = R.reward(run);
      clean(rw, 'reward');
      if (!rw.settled) must(!R.finish(run).ok, 'the reward could be left unsettled');
      rw.pilots.forEach((p) => {
        if (p.picked) return;
        must(p.offers.length > 0 && p.offers.every((c) => c.faces.length === 2), 'an offer without two faces');
        const before = R.crystals(run);
        // take the first trait every other time, pass on the rest
        if ((seen.took + seen.skipped) % 2 === 0) {
          const c = p.offers[0];
          const r = R.takeTrait(run, p.i, c.id, c.drops[0]);
          must(r.ok, 'the trait was refused: ' + r.why);
          const now = R.pilot(run, p.i);
          must(now.cards.some((x) => x.id === c.id) || now.reserve.some((x) => x.id === c.id), 'the trait taken is not held');
          must(!R.takeTrait(run, p.i, p.offers[p.offers.length - 1].id).ok, 'a second trait was taken');
          seen.took++;
        } else {
          must(R.skipTrait(run, p.i).ok, 'passing was refused');
          eq(R.crystals(run), before + 2, 'passing pays 2 omnicrystals');
          must(!R.skipTrait(run, p.i).ok, 'passing paid twice');
          seen.skipped++;
        }
      });
      must(R.reward(run).settled, 'the reward is not settled');
      train();
      // a reserve trait flies when another can stay behind for it
      R.squad(run).forEach((p) => {
        const res = p.reserve[0];
        if (!res) return;
        const outs = R.swapOuts(run, p.i, res.id);
        if (!outs.length) return;
        must(R.swapIn(run, p.i, res.id, outs[0]).ok, 'a reserve swap was refused');
        const now = R.pilot(run, p.i);
        must(now.cards.some((x) => x.id === res.id) && now.reserve.some((x) => x.id === outs[0]), 'the swap did not happen');
        seen.swapped++;
      });
      step();
      const f = R.finish(run);
      must(f.ok, 'could not leave the reward: ' + f.why);
      step();
    } else if (ph === 'haven') {
      const hv = R.haven(run);
      clean(hv, 'haven');
      must(!('pet' in hv), 'the haven offers a pet');
      const hp = run.heroes.map((h) => h.hp);
      eq(hv.hurt, run.heroes.some((h) => h.hp < h.maxHp), 'the haven knows whether anyone is hurt');
      if (hv.hurt) {
        must(R.rest(run).ok, 'the rest was refused');
        must(run.heroes.every((h, i) => h.hp === Math.min(h.maxHp, hp[i] + Math.ceil((h.maxHp - hp[i]) / 2))), 'the rest healed the wrong amount');
        must(!R.rest(run).ok, 'the squad rested twice');
        seen.rested++;
      } else {
        // nobody is hurt: neither the free rest nor the paid repair is spent on nothing
        const purse = R.crystals(run);
        must(!R.rest(run).ok && !R.haven(run).rested, 'a squad at full vitality used up its rest');
        must(!R.repair(run).ok && R.crystals(run) === purse, 'a squad at full vitality paid for a repair');
      }
      const item = hv.gear.find((x) => x.price <= R.crystals(run));
      if (item) {
        const before = R.crystals(run);
        const who = R.squad(run).find((p) => p.gear.length < p.gearSlots);
        if (who) {
          must(R.buyGear(run, who.i, item.id).ok, 'the gear was refused');
          eq(R.crystals(run), before - item.price, 'the price was paid');
          must(R.pilot(run, who.i).gear.some((x) => x.id === item.id), 'the gear bought is not carried');
          must(!R.buyGear(run, who.i, item.id).ok, 'the same gear was sold twice');
          seen.bought++;
        }
      }
      must(!R.buyGear(run, 0, 'no-such-gear').ok, 'gear that is not for sale was bought');
      train();
      step();
      must(R.finish(run).ok, 'could not leave the haven');
      step();
    } else if (ph === 'event') {
      const ev = R.event(run);
      clean(ev, 'event');
      must(!R.finish(run).ok, 'an event was left before its choice');
      const hp = run.heroes.map((h) => h.hp);
      // the first option that can be paid, turning through the options from one event to the next
      const order = ev.options.map((o, i) => (i + seen.events.length) % ev.options.length);
      const pick = order.find((i) => ev.options[i].can);
      must(pick != null, 'no option of the event can be taken');
      const poor = ev.options.find((o) => !o.can);
      if (poor) must(!R.resolveEvent(run, poor.i).ok, 'an option was taken without the omnicrystals for it');
      must(R.resolveEvent(run, pick).ok, 'the option was refused');
      must(!R.resolveEvent(run, pick).ok, 'the event was resolved twice');
      const after = R.event(run);
      clean(after, 'event result');
      must(after.resolved && after.result, 'the event has no result');
      // what happened to "one pilot" happened to the pilot flown
      run.heroes.forEach((h, i) => i === R.flown(run) || h.hp >= hp[i] || must(false, 'an event hurt a pilot the player does not fly'));
      const fu = after.followup;
      if (fu && fu.kind === 'cardPick') {
        const o = fu.offer.find((x) => x.takers.length);
        if (o) must(R.eventTake(run, o.takers[0].i, o.card.id).ok, 'the offered trait was refused');
        else must(R.eventPass(run).ok, 'could not pass on the offer');
      } else if (fu && fu.kind === 'tradeCard') {
        must(!R.finish(run).ok, 'a trade was left open');
        const r = R.eventTrade(run, fu.cards[0].id);
        if (!r.ok) must(R.eventPass(run).ok, 'could not pass on the trade');
        else must(R.pilot(run, fu.pilot.i).cards.some((c) => c.id === r.gained), 'the trade’s trait is not in the kit');
      } else if (fu && fu.kind === 'respec') train();
      must(R.event(run).canLeave, 'the event cannot be left');
      seen.events.push(ev.id + ':' + pick);
      step();
      must(R.finish(run).ok, 'could not leave the event');
      step();
    } else must(false, 'unknown phase ' + ph);
  }
  step();
  const sm = R.summary(run);
  clean(sm, 'summary');
  must(sm.over, 'the summary says the expedition is not over');
  eq(sm.stops.filter((s) => s.mission).length, run.history.length, 'one line a mission played');
  eq(sm.missions, missions, 'missions counted');
  return { run, log, seen, summary: sm, missions };
}
/** The same run with and without a save at every step must end as the same bytes. */
function twice(opts, plan) {
  const a = sealed(() => play(opts, plan, true));
  const b = sealed(() => play(opts, plan, false));
  must(R.serialize(a.run) === R.serialize(b.run), 'a run saved and reloaded at every step ends differently from one never saved');
  if (VERBOSE) console.log('     ' + a.log.join(' > '));
  return a;
}
const note = (r) =>
  `${r.log.length} stops, ${r.missions} missions, traits ${r.seen.took} taken ${r.seen.skipped} passed, ${r.seen.trained} points, ` +
  `${r.seen.bought} gear, events [${r.seen.events.join(' ')}], crossing ${r.seen.vehicles ? r.seen.vehicles.join('+') : 'none'}, ` +
  `${r.summary.kills} kills, ${r.summary.crystals} crystals`;

/* ───────────────────────── the checks ───────────────────────── */
if (loadNote) console.log('note ' + loadNote);
console.log(`note missions begin with ${typeof LF.newMission === 'function' ? 'LF.newMission (lf-core.js)' : 'T.startMission (lf-core.js is not written yet)'}`);

check('LF.Run is there, and names every archetype', () => {
  must(R && typeof R.start === 'function', 'no LF.Run');
  eq(R.ARCHETYPES.slice().sort(), Object.keys(T.MISSIONS).sort(), 'the archetypes are the engine’s');
  const pre = R.prebuilts();
  eq(pre.length, 6, 'six pre-made pilots');
  pre.forEach((p) => {
    must(p.cards.length === 6 && p.cards.every((c) => c.faces.length === 2 && c.faces.every((f) => f.txt && f.cd >= 1)), p.name + ': a card lacks a readable face');
    must(p.cards.filter((c) => c.awake).length >= 2, p.name + ': fewer than two cards awake');
    eq(p.dice.total, 15, p.name + ': fifteen dice');
    eq(p.dice.kinds.reduce((s, k) => s + k.n, 0), 15, p.name + ': the dice kinds add up');
    clean(p, 'prebuilt ' + p.name);
  });
  return pre.map((p) => `${p.name} ${p.dice.elements.join('')}`).join(', ');
});

check('solo: Short route, Steady wind, to a won summary', () => {
  const r = twice({ squad: ['veil'], seed: 7, route: 'short', tide: 'rising' }, (n) => (n === 1 ? 'lost-clock' : n % 2 ? 'won-none' : 'won-all'));
  must(r.summary.won && r.summary.lifelineUsed, 'not won, or the Lifeline was not used');
  eq(r.run.map.rows.length, 5, 'a Short route has five rows');
  eq(r.run.purses.length, 1, 'one purse');
  must(r.seen.kinds.crossing, 'the run never took the Crossing');
  return note(r);
});
check('pair: Play now, Full route, Steady wind, to a won summary', () => {
  const r = twice({ squad: 'playnow', seed: 11 }, (n) => (n === 2 ? 'lost-clock' : n % 2 ? 'won-all' : 'won-none'));
  must(r.summary.won, 'not won');
  eq(r.run.heroes.map((h) => h.name), ['Rosh', 'Nedira'], 'Play now is the engine’s pair');
  eq(r.run.map.rows.length, 7, 'a Full route has seven rows');
  eq([r.run.tide, r.run.length], ['rising', 'full'], 'the default is the full route in a Steady wind');
  must(r.seen.kinds.crossing && r.seen.kinds.haven && r.seen.kinds.event, 'the run missed the Crossing, a haven or an event: ' + J(r.seen.kinds));
  must(r.seen.took > 0 && r.seen.skipped > 0 && r.seen.trained > 0, 'no trait taken, none passed, or no point spent');
  return note(r);
});
check('trio: Full route, Gale, to a won summary', () => {
  const r = twice({ squad: ['marish', 'mycel', 'kess'], seed: 24, route: 'full', tide: 'flood' }, (n) => (n === 3 ? 'lost-clock' : 'won-all'));
  must(r.summary.won, 'not won');
  eq(r.run.tide, 'flood', 'the Gale');
  eq(r.run.heroes.length, 3, 'three pilots');
  eq(r.run.party.owner, [0, 0, 0], 'one player flies all three');
  must(r.seen.kinds.crossing && r.seen.kinds.haven && r.seen.kinds.event, 'the run missed the Crossing, a haven or an event: ' + J(r.seen.kinds));
  return note(r);
});
check('a wipe ends the expedition', () => {
  const r = twice({ squad: 'playnow', seed: 5, route: 'short' }, (n) => (n === 0 ? 'won-all' : 'wiped'));
  must(!r.summary.won && r.summary.wiped && r.missions === 2, 'not a wipe on the second mission');
  eq(r.run.lifeline, 1, 'a wipe does not spend the Lifeline');
  must(r.summary.stops[r.summary.stops.length - 1].won === false, 'the last stop does not read as lost');
  return note(r);
});
check('a loss at the Heart ends the expedition, Lifeline or not', () => {
  const r = twice({ squad: ['ossa'], seed: 9, route: 'short' }, (n, b) => (b.boss ? 'lost-clock' : 'won-all'));
  must(!r.summary.won && !r.summary.wiped, 'won, or a wipe');
  eq(r.run.lifeline, 1, 'the Lifeline is unspent');
  eq(r.log[r.log.length - 1], 'boss:lost-clock', 'the last stop is the Heart');
  return note(r);
});
check('the Lifeline carries one loss, and the second ends the expedition', () => {
  const r = twice({ squad: ['cavitt', 'veil'], seed: 31 }, (n) => (n === 0 || n === 2 ? 'lost-clock' : 'won-none'));
  must(!r.summary.won && r.summary.lifelineUsed && !r.summary.wiped, 'the run did not end on its second loss');
  eq(r.missions, 3, 'three missions played');
  eq(r.seen.lifeline, 1, 'one Lifeline reward');
  return note(r);
});
check('the Heart’s "every pilot standing" follows the squad, whatever its size', () => {
  const out = [];
  [['cavitt'], ['cavitt', 'ossa'], ['cavitt', 'ossa', 'veil']].forEach((sq) => {
    [true, false].forEach((allUp) => {
      const s = sealed(() => R.skirmish('boss', 3, sq, 4));
      const m = R.beginMission(s.run);
      R.fake(s.run, 'won-all');
      m.bonus.forEach((b) => b.id === 'both' && (b.achieved = sq.length === 2)); // what the engine's own check would say
      if (!allUp) {
        m.heroes[0].hp = 0;
        m.heroes[0].downed = true;
      }
      R.endMission(s.run, m);
      const both = s.run.lastReward.bonus.find((b) => b.id === 'both');
      eq(both.achieved, allUp, `squad of ${sq.length}, ${allUp ? 'all standing' : 'one down'}`);
      out.push(sq.length + (allUp ? ':yes' : ':no'));
    });
  });
  return out.join(' ');
});

check('every map holds a Crossing the route can reach (60 seeds, both routes)', () => {
  let made = 0;
  sealed(() => {
    for (let seed = 1; seed <= 60; seed++) {
      ['full', 'short'].forEach((route) => {
        const run = R.start({ squad: seed % 3 === 0 ? ['kess'] : seed % 3 === 1 ? 'playnow' : ['veil', 'mycel', 'marish'], seed, route });
        const mp = R.map(run);
        const nodes = mp.rows.flat();
        const cross = nodes.filter((n) => n.type === 'crossing' && n.reachable);
        must(cross.length >= 1, `seed ${seed} ${route}: no reachable Crossing`);
        must(mp.open.some((id) => waysFrom(mp, id).some((p) => p.includes('crossing'))), `seed ${seed} ${route}: no way to the Crossing from the first row`);
        if (run.lf.madeCrossing != null) made++;
        // its briefing is a real big-map mission with a vehicle a pilot
        const pv = R.preview(run, cross[0].id);
        must(pv.place.big && pv.vehicles && pv.vehicles.length === run.heroes.length, `seed ${seed} ${route}: the Crossing is not a big-map mission`);
      });
    }
  });
  return `${made} of 120 maps needed one made`;
});
check('a map generated without a Crossing is given one, the same one every time', () => {
  const ids = [];
  for (let k = 0; k < 2; k++) {
    const run = R.start({ squad: 'playnow', seed: 77 });
    Object.values(run.map.all).forEach((n) => n.type === 'crossing' && (n.type = 'survey'));
    must(!R.map(run).rows.flat().some((n) => n.type === 'crossing'), 'the Crossing is still there');
    const id = R.ensureCrossing(run);
    must(id != null, 'no stop was turned into a Crossing');
    const n = run.map.all[id];
    must(n.row >= 1 && n.row <= run.map.rows.length - 2, 'the Crossing made is not in the middle rows');
    eq(R.ensureCrossing(run), null, 'a second Crossing was made');
    const pv = R.preview(run, id);
    must(pv.type === 'crossing' && pv.place.big && pv.vehicles.length === 2, 'the Crossing made is not playable');
    ids.push(id);
  }
  eq(ids[0], ids[1], 'the same stop both times');
  return 'stop ' + ids[0];
});

check('garage picks reach the mission’s vehicles (every vehicle, squads of 1 to 3)', () => {
  let n = 0;
  sealed(() => {
    const all = R.vehicles().map((v) => v.id);
    eq(all, ['skiff', 'wing', 'crawler', 'diver', 'runner'], 'the five vehicles');
    [['cavitt'], ['cavitt', 'ossa'], ['cavitt', 'ossa', 'veil']].forEach((sq, si) => {
      all.forEach((v, vi) => {
        const picks = sq.map((x, i) => all[(vi + i * 2) % all.length]);
        const s = R.skirmish('crossing', 2, sq, 40 + si, { vehicles: picks });
        eq(s.spec.vehicles, picks, 'the spec carries the picks');
        const back = reload(s.run);
        eq(R.briefing(back).vehicles.map((x) => x.id), picks, 'the briefing lists them after a reload');
        const m = R.beginMission(back);
        // the engine leaves out a vehicle that has nowhere to stand on this page (a Diver with no water)
        const page = R.briefing(back).place.page;
        const ground = new Set(Object.values(s.spec.board.nodes).map((nd) => nd.terrain || 'open'));
        const fits = picks.map((id) => T.VEHICLE_BY[id].ground.some((k) => ground.has(k)));
        eq(m.vehicles.map((x) => [x.owner, x.type]), picks.map((id, i) => [i, id]).filter((x, i) => fits[i]), 'the mission has them (' + page + ')');
        must(!back.garage, 'the garage is still open once the mission began');
        n++;
      });
      // a skirmish's garage can be opened again from its briefing, and a pick made there reaches the mission
      const s2 = R.skirmish('crossing', 2, sq, 60 + si);
      must(R.briefing(s2.run).canGarage, 'a Crossing skirmish offers no way back to its garage');
      eq(R.backToGarage(s2.run).ok, true, 'back to the garage');
      eq(R.phase(s2.run), 'garage', 'the phase in a skirmish garage');
      eq(R.pickVehicle(s2.run, 0, 'wing').ok, true, 'a pick in a skirmish garage');
      eq(R.pickVehicle(s2.run, 0, 'raft').ok, false, 'a vehicle that does not exist');
      eq(R.setOut(s2.run).phase, 'briefing', 'set out');
      eq(R.pickVehicle(s2.run, 0, 'skiff').ok, false, 'a pick after setting out');
      eq(R.briefing(s2.run).vehicles[0].id, 'wing', 'the briefing shows the pick');
      const m2 = R.beginMission(reload(s2.run));
      eq(m2.vehicles[0].type, 'wing', 'the mission has the pick');
    });
  });
  return n + ' garages';
});

check('skirmish: a valid spec and a started mission for nine archetypes x three tiers x squads of 1, 2 and 3', () => {
  let n = 0;
  const hp = {};
  sealed(() => {
    R.ARCHETYPES.forEach((a) => {
      [1, 2, 3].forEach((tier) => {
        [['kess'], ['cavitt', 'ossa'], ['marish', 'veil', 'mycel']].forEach((sq) => {
          const s = R.skirmish(a, tier, sq, 100 + tier);
          const sp = s.spec;
          const what = `${a} t${tier} x${sq.length}`;
          must(sp.board && Object.keys(sp.board.nodes).length >= 12, what + ': no board');
          must(sp.starts.length >= sq.length && sp.starts.every((id) => sp.board.nodes[id]), what + ': not a start for every pilot');
          must(sp.enemies.length >= 1 && sp.enemies.every((e) => T.ENEMIES[e.type] && sp.board.nodes[e.node]), what + ': foes are not on the board');
          must(sp.objective && sp.objective.kind && sp.objective.text, what + ': no objective');
          eq((sp.bonus || []).length, 2, what + ': two bonus goals');
          must(sp.place && sp.page && sp.title, what + ': no place or title');
          if (a === 'crossing') eq(sp.vehicles.length, sq.length, what + ': a vehicle a pilot');
          // scaled for the squad: a lone pilot meets weaker foes, a trio tougher ones
          const scale = sp.foeHp || 100;
          if (sq.length === 1) must(scale < 100, what + ': a lone pilot is not scaled down');
          if (sq.length === 3) must(scale > 100, what + ': a trio is not scaled up');
          hp[sq.length] = scale;
          const b = R.briefing(s.run);
          clean(b, what);
          eq([b.type, b.tier], [a, tier], what + ': the briefing');
          const run = reload(s.run);
          must(R.phase(run) === 'briefing' && R.mode(run) === 'skirmish', what + ': not at its briefing');
          const m = R.beginMission(run);
          must(m && m.round === 1 && m.heroes === run.heroes && m.heroes.length === sq.length, what + ': the mission did not start');
          eq(m.enemies.length, sp.enemies.length, what + ': foes spawned');
          must(m.purses.length === 1 && m.heroes.every((h) => h.hp > 0 && h.held.length >= 4), what + ': pilots are not ready');
          if (a === 'boss') must(/^Heart of /.test(m.enemies.find((e) => e.type === 'heart').name), what + ': the Heart is not named by the threat');
          R.fake(run, (n + tier) % 3 ? 'won-all' : 'lost-clock');
          eq(R.endMission(run, m), 'summary', what + ': a skirmish ends at the summary');
          const sm = R.summary(run);
          clean(sm, what + ' summary');
          must(sm.mode === 'skirmish' && sm.stops.length === 1 && sm.won === m.won, what + ': the summary is wrong');
          n++;
        });
      });
    });
  });
  return `${n} missions; foe vitality ${hp[1]}% / ${hp[2]}% / ${hp[3]}% for 1 / 2 / 3 pilots at the last one`;
});

check('the Proving Ground: a free big-page spec with three training foes and five parked vehicles', () => {
  const p = sealed(() => R.proving(['cavitt', 'veil'], 3));
  const sp = p.spec;
  eq(sp.objective.kind, 'free', 'objective');
  must(sp.proving === true && sp.clock === null && sp.spawns.length === 0 && sp.bonus.length === 0, 'it has a clock, spawns or bonus goals');
  eq(sp.park, ['skiff', 'wing', 'crawler', 'diver', 'runner'], 'park');
  eq(sp.enemies.map((e) => e.type), ['biter', 'stinger', 'brute'], 'training foes');
  const page = T.PAGE_BY[sp.page];
  must(page.big && page.ground === 'sea', 'not the big sea page');
  eq([sp.board.cols, sp.board.rows], [8, 4], 'an 8 x 4 board');
  const terr = (id) => sp.board.nodes[id].terrain || 'open';
  must(Object.keys(sp.board.nodes).some((id) => terr(id) === 'water'), 'the page has no water');
  sp.park.forEach((v, i) => {
    const at = sp.parkAt[i];
    must(at != null && T.VEHICLE_BY[v].ground.includes(terr(at)), `the ${v} is parked where it cannot stand`);
    const cell = Object.keys(sp.board.at).find((k) => sp.board.at[k] === at);
    must(+cell.split(',')[0] <= 2, `the ${v} is parked far from the start`);
  });
  eq(new Set(sp.starts.concat(sp.parkAt, sp.enemies.map((e) => e.node))).size, sp.starts.length + 5 + 3, 'two things share a space');
  must(sp.starts.every((id) => T.TERRAIN[terr(id)].foot), 'a pilot starts in the water');
  eq(J(R.provingSpec(reload(p.run))), J(sp), 'the spec is the same after a reload');
  // does the engine take it as it is?
  const run = reload(p.run);
  const m = sealed(() => R.beginMission(run));
  must(m.archetype === 'proving' && m.round === 1 && m.enemies.length === 3 && m.clock === null, 'the mission did not start');
  must(m.enemies.every((e) => e.tier === 1), 'the training foes are not tier 1');
  const engine = R.launchedWith === 'T.startMission';
  eq(R.endMission(run, m), 'summary', 'leaving the Proving Ground');
  must(run.history.length === 0 && run.lastReward === null, 'the Proving Ground paid a reward');
  return engine
    ? 'T.startMission accepts the spec as it is, but it reads none of `proving`, `park`, `parkAt` and knows no objective kind "free": ' +
        'LF.newMission must park the five vehicles itself (spec.park[i] on node spec.parkAt[i], no owner, m.vehicles is absent here), ' +
        'give objective.kind "free" an LF.objective that never ends the mission, and keep spec.proving on m.lf'
    : 'begun with LF.newMission';
});

check('no "round" is left in any briefing, objective, bonus or event string (40 seeds)', () => {
  let n = 0;
  const bad = [];
  const look = (view, what) =>
    strings(view, what).forEach(([at, s]) => {
      n++;
      // a card's, a face's or a place's own name is a name ("Garden Rounds"): it is not reworded
      if (/\.(n|name|title)$/.test(at)) return;
      if (/\brounds?\b/i.test(s) || /\bhero(es)?\b/i.test(s)) bad.push(at + ': ' + s);
    });
  const events = {};
  sealed(() => {
    for (let seed = 1; seed <= 40; seed++) {
      const squad = [['cavitt'], 'playnow', ['marish', 'veil', 'kess']][seed % 3];
      let run = R.start({ squad, seed, route: seed % 2 ? 'full' : 'short', tide: seed % 4 === 0 ? 'flood' : 'rising' });
      look(R.expedition(run), `seed ${seed} expedition`);
      // every stop of the map, chosen or not
      R.map(run)
        .rows.flat()
        .forEach((nd) => look(R.preview(run, nd.id), `seed ${seed} stop ${nd.id}`));
      // and one way down it, taking events where there are any
      let guard = 0;
      while (R.phase(run) !== 'summary' && guard++ < 80) {
        const ph = R.phase(run);
        if (ph === 'map') R.choose(run, pickStop(run, ['event', 'haven', 'crossing']));
        else if (ph === 'garage') (look(R.garage(run), `seed ${seed} garage`), R.setOut(run));
        else if (ph === 'briefing') (look(R.briefing(run), `seed ${seed} briefing`), R.beginMission(run));
        else if (ph === 'mission') (R.fake(run, 'won-all'), R.endMission(run));
        else if (ph === 'reward') {
          look(R.reward(run), `seed ${seed} reward`);
          run.heroes.forEach((h, i) => R.skipTrait(run, i));
          R.finish(run);
        } else if (ph === 'haven') (look(R.haven(run), `seed ${seed} haven`), R.finish(run));
        else if (ph === 'event') {
          const ev = R.event(run);
          look(ev, `seed ${seed} event`);
          const opt = ev.options[(events[ev.id] || 0) % ev.options.length];
          events[ev.id] = (events[ev.id] || 0) + 1;
          R.resolveEvent(run, opt.can ? opt.i : ev.options.find((o) => o.can).i);
          look(R.event(run), `seed ${seed} event result`);
          R.eventPass(run);
          R.finish(run);
        }
        look(R.expedition(run).passage, `seed ${seed} passage`);
      }
      must(R.phase(run) === 'summary', `seed ${seed}: the run did not end`);
      look(R.summary(run), `seed ${seed} summary`);
    }
    // every event and every option, for squads of one, two and three, whether a run met it or not
    [1, 2, 3].forEach((k) => T.EVENTS.forEach((ev) => look({ t: R.text(ev.text, k), o: ev.options.map((o) => [R.text(o.label, k), R.text(o.result, k)]) }, `event ${ev.id} x${k}`)));
    // and every weather, gravity, wind and vehicle line
    look([Object.values(T.WEATHER).map((w) => R.text(w.text)), T.GRAVITY.map((b) => R.text(b.text)), Object.values(T.TIDES).map((t) => R.text(t.txt)), R.vehicles()], 'rules text');
  });
  must(!bad.length, bad.length + ' strings, the first: ' + bad[0]);
  must(Object.keys(events).length >= 10, 'only ' + Object.keys(events).length + ' of the 12 events were met');
  return `${n} strings, ${Object.keys(events).length} of ${T.EVENTS.length} events met in play`;
});
check('LF.Run.text: beats, pilots, and lines phrased for the squad that flies', () => {
  const t = R.text;
  eq(t('Hold the beacon 7 rounds (a hero on or adjacent at round end)'), 'Hold the beacon 7 beats (a pilot on or adjacent at beat end)', 'objective');
  eq(t('Rounds left'), 'Beats left', 'clock');
  eq(t('At the end of every round the wind moves every unit 1 space downwind'), 'At the end of every beat the wind moves every unit 1 space downwind', 'spaces are kept');
  eq(t('A ring of glass floats round a lagoon, and a foe can be walked round, or you go round by the floor.'), 'A ring of glass floats around a lagoon, and a foe can be walked around, or you go around by the floor.', 'round as around');
  eq(t('A round threshing floor on a hilltop'), 'A circular threshing floor on a hilltop', 'round as a shape');
  eq(t('LOG OPEN. Two pilots registered.', 1), 'LOG OPEN. One pilot registered.', 'solo');
  eq(t('LOG OPEN. Two pilots registered.', 3), 'LOG OPEN. Three pilots registered.', 'trio');
  eq(t('LOG OPEN. Squad of two.', 3), 'LOG OPEN. Squad of three.', 'squad of');
  eq(t('Both pilots standing.', 1), 'Pilot standing.', 'solo standing');
  eq(t('Both pilots standing.', 2), 'Both pilots standing.', 'pair standing');
  eq(t('Both pilots standing.', 3), 'All three pilots standing.', 'trio standing');
  eq(t('One hero staggers (−5), both come away sharper (+2 UP each).', 1), 'Your pilot staggers (−5) and comes away sharper (+2 upgrade points).', 'solo event');
  eq(t('Request repair (4 ◇)'), 'Request repair (4 omnicrystals)', 'the crystal shorthand is spelled out');
  eq(t('Pay 1 ◇ for 1 UP'), 'Pay 1 omnicrystal for 1 upgrade point', 'one of each');
  eq(t('Two pilots can split up, and foes here are a cost.', 1), 'Foes here are a cost.', 'solo survey');
  eq(t('Shield 2 until your next turn.'), 'Shield 2 until the next beat.', 'a turn is a beat');
  eq(t('The Heart offers eight crystals if you turn the expedition around.'), 'The Heart offers eight crystals if you turn the expedition around.', 'other turns are left alone');
  eq(t('a trait from the same bloodline'), 'a trait from the same clade', 'clade');
  eq(t('Push an adjacent foe 1 node.'), 'Push an adjacent foe 1 space.', 'space');
  eq(t(null), '', 'nothing');
  return '18 lines';
});


/* ───────────────────────── the reviewer's checks ───────────────────────── */
/** Walk a run on with the plainest choices until `stop(run)` is true or it ends. */
function walk(run, stop, result) {
  let guard = 0;
  while (R.phase(run) !== 'summary' && !stop(run) && guard++ < 120) {
    const ph = R.phase(run);
    if (ph === 'map') R.choose(run, typeof stop.pick === 'function' ? stop.pick(run) : run.available[0]);
    else if (ph === 'garage') R.setOut(run);
    else if (ph === 'briefing') R.beginMission(run);
    else if (ph === 'mission') (R.fake(run, result || 'won-all'), R.endMission(run, run.mission));
    else if (ph === 'reward') (run.heroes.forEach((h, i) => R.skipTrait(run, i)), R.finish(run));
    else if (ph === 'haven') R.finish(run);
    else if (ph === 'event') {
      const ev = R.event(run);
      R.resolveEvent(run, ev.options[ev.options.length - 1].i); // the last option of every event is free
      if (!R.event(run).canLeave) R.eventPass(run);
      R.finish(run);
    }
  }
  return run;
}
check('an Elite the run owes rewrites the stop exactly as T.chooseNode does (30 seeds, every opening stop)', () => {
  let n = 0;
  sealed(() => {
    for (let seed = 1; seed <= 30; seed++) {
      const run = R.start({ squad: 'playnow', seed });
      run.nextElite = true;
      const base = R.serialize(run);
      run.available.forEach((id) => {
        const a = R.deserialize(base);
        const b = R.deserialize(base);
        const pv = R.preview(a, id);
        eq([pv.type, pv.becameElite, R.map(a).rows.flat().find((x) => x.id === id).type], ['elite', true, 'elite'], 'the preview and the map show the Elite before it is chosen');
        eq(R.choose(a, id).type, 'elite', 'the stop chosen is an Elite');
        must(a.map.all[id].type === 'elite' && a.nextElite === false, 'the stop was not rewritten, or the Elite is still owed');
        const back = reload(a);
        eq([R.phase(back), R.briefing(back).type], ['briefing', 'elite'], 'the briefing after a reload');
        R.beginMission(back);
        T.chooseNode(b, id);
        must(sameAsEngine(b, back), `seed ${seed} stop ${id}: the Elite launched differs from the engine’s`);
        n++;
      });
      // the Crossing is not one of the stops an Elite stands in for: the flag waits
      const c = R.deserialize(base);
      const cross = Object.values(c.map.all).find((x) => x.type === 'crossing');
      c.available = [cross.id];
      eq(R.choose(c, cross.id).type, 'crossing', 'a Crossing stays a Crossing');
      must(c.nextElite === true, 'the Crossing used up the Elite');
    }
  });
  return n + ' stops';
});
check('a loss moves the loot stream, and the run is the engine’s own after it (wipe, clock, hp 0 without the flag)', () => {
  sealed(() => {
    for (let seed = 1; seed <= 12; seed++) {
      const run = R.start({ squad: seed % 2 ? 'playnow' : ['cavitt', 'ossa', 'veil'], seed });
      const id = run.available[seed % 3];
      const twin = R.deserialize(R.serialize(run));
      R.choose(run, id);
      R.beginMission(run);
      T.chooseNode(twin, id);
      const loot = run.rngs.loot;
      const kind = seed % 3 === 0 ? 'wiped' : 'lost-clock';
      [run, twin].forEach((x) => R.fake(x, kind));
      const next = R.endMission(run, run.mission);
      const m = twin.mission;
      Object.assign(m, { lost: true, over: true, phase: 'over' });
      m.bonus.forEach((b) => (b.achieved = false));
      T.missionRewards(twin, m);
      T.applyMissionResult(twin);
      must(sameAsEngine(twin, run), `seed ${seed}: a ${kind} through LF.Run differs from the engine’s`);
      must(run.rngs.loot !== loot, 'a loss did not draw its trait offers');
      eq(next, kind === 'wiped' ? 'summary' : 'reward', kind);
      eq(run.lifeline, kind === 'wiped' ? 1 : 0, 'the Lifeline after a ' + kind);
    }
    // a pilot at 0 with `downed` not set is down: three of those are a wipe, one of three is a Lifeline loss
    [3, 1].forEach((down) => {
      const run = R.start({ squad: ['cavitt', 'ossa', 'veil'], seed: 5 });
      R.choose(run, run.available[0]);
      const m = R.beginMission(run);
      m.won = false;
      m.heroes.slice(0, down).forEach((h) => ((h.hp = 0), (h.downed = false)));
      eq(R.endMission(run, m), down === 3 ? 'summary' : 'reward', down + ' of three at 0');
      eq([!!run.stats.wiped, run.lifeline], down === 3 ? [true, 1] : [false, 0], 'wipe and Lifeline');
      if (down === 1) eq(run.heroes.map((h) => [h.hp, h.downed]), run.heroes.map((h) => [Math.max(6, Math.floor(h.maxHp / 2)), false]), 'the Lifeline stands everyone up at half');
    });
  });
  return '12 losses compared';
});
check('a shortcut’s jumped row is neither a line of the summary nor a done stop on the map', () => {
  let n = 0;
  sealed(() => {
    for (let seed = 1; seed <= 12; seed++) {
      let run = R.start({ squad: 'playnow', seed, route: seed % 2 ? 'full' : 'short' });
      walk(run, (r) => R.phase(r) === 'reward');
      run.heroes.forEach((h, i) => R.skipTrait(run, i));
      run.skipNext = true; // the Stranded Guide's shortcut
      const jumped = run.map.all[run.nodeId].next.slice();
      R.finish(run);
      run = reload(run);
      const mp = R.map(run);
      jumped.forEach((id) => {
        const v = mp.rows.flat().find((x) => x.id === id);
        must(run.map.all[id].done && !v.done && v.skipped && !v.open, 'a jumped stop reads as played');
      });
      must(run.available.every((id) => run.map.all[id].row === run.map.all[jumped[0]].row + 1), 'the squad did not land two rows on');
      walk(run, () => false, 'won-none');
      const sm = R.summary(run);
      const played = sm.stops.filter((x) => x.mission);
      eq(played.map((x) => [x.type, x.title]), run.history.map((h) => [h.archetype, h.title]), `seed ${seed}: each mission line is its own stop`);
      eq(sm.stops.length, run.map.rows.length - 1, 'one line a row walked, none for the row jumped');
      must(new Set(sm.stops.map((x) => x.row)).size === sm.stops.length, 'two lines for one row');
      n++;
    }
  });
  return n + ' runs';
});
check('the driver refuses what the engine would let through', () => {
  sealed(() => {
    const run = R.start({ squad: 'playnow', seed: 3 });
    const h = run.heroes[0];
    h.upUnspent = 3;
    const stranger = T.CARDS.find((c) => !T.holds(h, c.id)).id;
    const before = J(h.up);
    must(!R.upgrade(run, 0, stranger, 'P').ok && !R.upgrade(run, 0, 'no-such-card', 'E').ok, 'a point was put on a card the pilot does not hold');
    must(!R.upgrade(run, 5, h.cards[0], 'P').ok && !R.upgrade(run, -1, h.cards[0], 'P').ok, 'a point was spent for a pilot who is not there');
    eq([J(h.up), h.upUnspent], [before, 3], 'nothing was spent');
    must(R.upgrade(run, 0, h.cards[0], 'P').ok && h.upUnspent === 2, 'a real point was refused');
    must(!R.setFlown(run, 2) && R.setFlown(run, 1) && R.flown(run) === 1, 'the seat flown');
    // the reward
    walk(run, (r) => R.phase(r) === 'reward');
    const purse = R.crystals(run);
    must(!R.skipTrait(run, 7).ok && !R.takeTrait(run, 7, 'x').ok && R.crystals(run) === purse, 'a pilot who is not there passed on an offer for 2 omnicrystals');
    eq(run.lastReward.picked.length, 2, 'the reward grew a seat');
    must(!R.finish(run).ok, 'the reward was left unsettled');
    // the haven
    const atHaven = (r) => R.phase(r) === 'haven';
    const towardHaven = (from, r) => r.map.all[from].type === 'haven' || r.map.all[from].next.some((x) => towardHaven(x, r));
    atHaven.pick = (r) => r.available.find((x) => towardHaven(x, r));
    const hv = walk(R.start({ squad: 'playnow', seed: 3 }), atHaven);
    eq(R.phase(hv), 'haven', 'seed 3 reaches a haven');
    hv.heroes.forEach((x) => (x.hp = x.maxHp));
    hv.purses = [40];
    must(!R.repair(hv).ok && !R.rest(hv).ok && R.crystals(hv) === 40 && !hv.haven.healed, 'a squad at full vitality paid for a repair or used its rest');
    hv.heroes[1].hp = 5;
    must(R.repair(hv).ok && R.crystals(hv) === 37 && hv.heroes[1].hp === hv.heroes[1].maxHp, 'the repair');
    const shelf = R.haven(hv).gear.map((x) => x.id);
    must(!R.buyGear(hv, 4, shelf[0]).ok, 'gear was bought for a pilot who is not there');
    hv.purses = [0];
    const poor = R.buyGear(hv, 0, shelf[0]);
    must(!poor.ok && /omnicrystals/.test(poor.why) && hv.heroes[0].gear.length === 0, 'gear was bought with an empty purse');
    hv.purses = [40];
    must(R.buyGear(hv, 0, shelf[0]).ok && R.buyGear(hv, 0, shelf[1]).ok, 'two pieces of gear');
    const third = R.buyGear(hv, 0, shelf[2]);
    must(!third.ok && /2 pieces/.test(third.why), 'a third piece of gear was carried');
    const back = reload(hv);
    eq([R.phase(back), R.haven(back).gear.length, R.pilot(back, 0).gear.length], ['haven', 1, 2], 'the haven after a reload');
    must(!R.sellGear(back, 0, 5).ok && !R.sellGear(back, 9, 0).ok && R.sellGear(back, 0, 0).ok, 'selling gear');
    // an event's offer cannot be handed to nobody
    const ev = R.start({ squad: 'playnow', seed: 3 });
    ev.map.all[ev.available[0]].type = 'event';
    R.choose(ev, ev.available[0]);
    ev.event.def = T.EVENTS.find((e) => e.id === 'bloom');
    must(R.resolveEvent(ev, 1).ok, 'the bloom');
    const offer = R.event(ev).followup.offer;
    must(!R.eventTake(ev, 9, offer[0].card.id).ok && !R.finish(ev).ok, 'a trait was given to a pilot who is not there, or the offer was left open');
    must(!R.finish(R.start({ squad: 'playnow', seed: 3 })).ok, 'the route was "left"');
  });
  return 'points, offers, the haven, events';
});
check('every option of every event, for squads of 1 and 3 and either seat: what it costs one pilot costs the pilot flown, by name', () => {
  let n = 0;
  sealed(() => {
    [['cavitt'], ['cavitt', 'ossa', 'veil']].forEach((squad) => {
      T.EVENTS.forEach((def) => {
        def.options.forEach((o, oi) => {
          [0, squad.length - 1].forEach((seat) => {
            let run = R.start({ squad, seed: 9 });
            run.map.all[run.available[0]].type = 'event';
            R.choose(run, run.available[0]);
            run.event.def = def;
            run.purses = [20];
            run.heroes.forEach((h) => (h.hp = 20));
            R.setFlown(run, seat);
            clean(R.event(run), 'event ' + def.id);
            must(R.resolveEvent(run, oi).ok, def.id + ': the option was refused');
            run = reload(run); // a reload between the choice and its follow-up
            const v = R.event(run);
            clean(v, 'event result ' + def.id);
            const fx = o.fx || {};
            const one = !!(fx.damageOne || fx.respec || fx.tradeCard);
            if (fx.damageOne) eq(run.heroes.map((h) => h.hp < 20), run.heroes.map((h, i) => i === seat), def.id + ': who was hurt');
            if (one) must(v.result.includes(run.heroes[seat].name) && !/\b(one|your) pilot\b/i.test(v.result), `${def.id}: the result does not name the pilot: ${v.result}`);
            const fu = v.followup;
            if (fu && fu.kind === 'tradeCard') eq(fu.pilot.i, seat, def.id + ': who trades');
            if (fu && fu.kind === 'respec') must(run.heroes[seat].upUnspent >= 6 && run.heroes.every((h, i) => i === seat || h.upUnspent === 0), def.id + ': whose points came back');
            if (fu && !fu.done) {
              must(!R.finish(run).ok, def.id + ': left with the follow-up open');
              if (fu.kind === 'cardPick') {
                const take = fu.offer.find((x) => x.takers.length);
                must(take ? R.eventTake(run, take.takers[0].i, take.card.id).ok : R.eventPass(run).ok, def.id + ': the offer');
              } else if (!R.eventTrade(run, fu.cards[0].id).ok) R.eventPass(run);
              run = reload(run);
            }
            must(R.event(run).canLeave && R.finish(run).ok && R.phase(run) === 'map', def.id + ': the event cannot be left');
            n++;
          });
        });
      });
    });
  });
  return n + ' choices';
});
check('a Crossing that had to be made is played: garage, picks kept across reloads, a big-map mission (40 seeds, both routes)', () => {
  let n = 0;
  sealed(() => {
    ['full', 'short'].forEach((route) => {
      for (let seed = 1; seed <= 40; seed++) {
        let run = R.start({ squad: 'playnow', seed, route });
        const rows = J(run.map.rows);
        const links = J(Object.values(run.map.all).map((x) => x.next));
        Object.values(run.map.all).forEach((x) => x.type === 'crossing' && (x.type = 'hidden'));
        const id = R.ensureCrossing(run);
        const made = run.map.all[id];
        must(id != null && made.type === 'crossing' && made.row > 0 && made.row < run.map.rows.length - 1, 'no Crossing made in the middle rows');
        eq([J(run.map.rows), J(Object.values(run.map.all).map((x) => x.next))], [rows, links], 'the rows and links of the map are as they were');
        eq(Object.values(run.map.all).filter((x) => x.type === 'crossing').length, 1, 'one Crossing');
        // walk to it
        const leadsTo = (from) => from === id || run.map.all[from].next.some(leadsTo);
        const there = (r) => r.nodeId === id;
        there.pick = (r) => r.available.find(leadsTo);
        walk(run, there);
        eq([run.nodeId, R.phase(run)], [id, 'garage'], `seed ${seed} ${route}: the Crossing made opens its garage`);
        run = reload(run);
        must(R.garage(run).vehicles.some((v) => v.usable) && R.pickVehicle(run, 0, 'runner').ok, 'the garage');
        R.setOut(reload(run));
        R.setOut(run);
        run = reload(run);
        eq([R.phase(run), R.briefing(run).vehicles[0].id, R.briefing(run).place.big], ['briefing', 'runner', true], 'the briefing after a reload');
        const m = R.beginMission(run);
        must(m.archetype === 'crossing' && m.vehicles[0].type === 'runner' && !run.garage, 'the mission is not the Crossing picked for');
        run = reload(run);
        eq([R.phase(run), R.briefing(run).vehicles[0].id], ['mission', 'runner'], 'the mission after a reload');
        n++;
      }
    });
  });
  return n + ' maps';
});
check('a save that parses but is not a run is refused, and every real save is taken', () => {
  const good = R.serialize(R.start({ squad: ['cavitt', 'ossa'], seed: 5 }));
  must(R.phase(R.deserialize(good)) === 'map', 'a fresh save does not load');
  const bad = [
    ['an empty object', () => ({})],
    ['a version and a phase alone', () => ({ v: T.SAVE_VERSION, phase: 'map' })],
    ['no pilots', (r) => ((r.heroes = []), r)],
    ['six pilots', (r) => ((r.heroes = r.heroes.concat(r.heroes, r.heroes)), r)],
    ['a card the engine does not know', (r) => ((r.heroes[0].cards[0] = 'no_such_card'), r)],
    ['no map', (r) => (delete r.map, r)],
    ['a stop that is not on the map', (r) => ((r.nodeId = 9999), r)],
    ['a phase the game does not have', (r) => ((r.phase = 'shop'), r)],
    ['a reward phase with no reward', (r) => ((r.phase = 'reward'), r)],
    ['a haven phase with no haven', (r) => ((r.phase = 'haven'), r)],
    ['an event phase with no event', (r) => ((r.phase = 'event'), r)],
    ['a mission phase with no mission', (r) => ((r.phase = 'mission'), r)],
    ['a garage phase with no garage', (r) => ((r.phase = 'garage'), r)],
    ['a draft that never set out', (r) => ((r.phase = 'draft'), r)],
  ];
  bad.forEach(([what, make]) => {
    let threw = '';
    try {
      R.deserialize(JSON.stringify(make(JSON.parse(good))));
    } catch (e) {
      threw = String(e.message);
    }
    must(/not a run that can be played/.test(threw), `${what} was taken as a run${threw ? ' (' + threw + ')' : ''}`);
  });
  ['null', '[]', '"run"', '12', '{'].forEach((json) => {
    let threw = false;
    try {
      R.deserialize(json);
    } catch (e) {
      threw = true;
    }
    must(threw, 'a save of ' + json + ' was taken as a run');
  });
  // a save from a later version of the game is refused too, and marked: the page must not throw it away
  let newer = null;
  try {
    R.deserialize(J(Object.assign(JSON.parse(good), { v: T.SAVE_VERSION + 1 })));
  } catch (e) {
    newer = e;
  }
  must(newer && newer.newer === true, 'a save from a newer game is not told apart from a broken one');
  let broken = null;
  try {
    R.deserialize('{');
  } catch (e) {
    broken = e;
  }
  must(broken && !broken.newer, 'a broken save is taken for a newer one');
  return bad.length + 5 + ' broken saves, 1 newer';
});
check('skirmish scaling by squad: foe vitality 60 / 100 / 150% (the Heart 45 / 100 / 170%), level -1 / 0 / +1, for either kit', () => {
  const want = { 1: [60, 45, -1], 2: [100, 100, 0], 3: [150, 170, 1] };
  let n = 0;
  sealed(() => {
    ['tier', 'start'].forEach((kit) =>
      R.ARCHETYPES.forEach((a) =>
        [1, 2, 3].forEach((tier) =>
          [['cavitt'], ['cavitt', 'ossa'], ['cavitt', 'ossa', 'veil']].forEach((sq) => {
            const s = R.skirmish(a, tier, sq, 77, { kit });
            const b = R.briefing(s.run);
            const w = want[sq.length];
            eq([b.scale.foeHp, b.scale.foeLv], [a === 'boss' ? w[1] : w[0], w[2]], `${a} t${tier} x${sq.length}, kit ${kit}`);
            const m = R.beginMission(s.run);
            eq(m.foeHp || 100, b.scale.foeHp, 'the mission carries the scale');
            if (kit === 'start') must(m.heroes.every((h) => h.cards.length === 6 && !h.gear.length), 'the starting kit grew');
            n++;
          }),
        ),
      ),
    );
  });
  return n + ' specs';
});
check('LF.Run.text: around is not a beat, a hyphenated turn is not one, hp is vitality, the board is the site, an enemy is a foe', () => {
  const t = R.text;
  eq(t('It can turn its head almost all the way round.'), 'It can turn its head almost all the way around.', 'all the way round');
  eq(t('Grab it anywhere and it turns round inside its skin.'), 'Grab it anywhere and it turns around inside its skin.', 'turns round');
  eq(t("{A} leaves a silver trail round {B}'s bedroll."), "{A} leaves a silver trail around {B}'s bedroll.", 'a trail round');
  eq(t('{A} darts round {B} and back.'), '{A} darts around {B} and back.', 'darts round');
  eq(t('As round 2 begins, your track slides 1 extra column: what you played in round 1 comes home sooner.'), 'As beat 2 begins, your track slides 1 extra column: what you played in beat 1 comes home sooner.', 'a numbered round');
  eq(t('foes ending the round there are Weakened 1'), 'foes ending the beat there are Weakened 1', 'the round');
  eq(t('Hold a turn-and-bite ready: Thorns'), 'Hold a turn-and-bite ready: Thorns', 'turn-and-bite');
  eq(t('{A} sips at something sweet and offers {B} a turn.'), '{A} sips at something sweet and offers {B} a turn.', 'a turn at the cup');
  eq(t('your next hit this turn deals +1'), 'your next hit this beat deals +1', 'this turn');
  eq(t('destroy an adjacent foe with 3 or fewer hp and salvage 1 ◇.'), 'destroy an adjacent foe with 3 or fewer vitality and salvage 1 omnicrystal.', 'hp');
  eq(t('if that leaves it at 6 HP or less, bite again for 2.'), 'if that leaves it at 6 vitality or less, bite again for 2.', 'HP');
  eq(t('The Heart, reassured, grows (+10 hp).'), 'The Heart, reassured, grows (+10 vitality).', '+10 hp');
  eq(t('Reveal the whole board for 2 rounds and pinpoint the hidden objective.'), 'Reveal the whole site for 2 beats and pinpoint the hidden objective.', 'the whole board');
  eq(t('Channel the valve three times (Interact ×3) before the flood takes the board'), 'Channel the valve three times (Interact ×3) before the flood takes the site', 'the board');
  eq(t('Respec a hero', 1), 'Take back your pilot’s upgrade points', 'respec, solo');
  eq(t('Respec a hero', 3), 'Take back one pilot’s upgrade points', 'respec, trio');
  eq(t('Party strikes +1 for 2 turns; foes adjacent to you are Weakened 1.'), 'The squad strikes +1 for 2 beats; foes adjacent to you are Weakened 1.', 'a sentence that begins with the party');
  eq(t('Wait it out inside: nothing can target you through the next enemy phase; heal 3.'), 'Wait it out inside: nothing can target you through the next downbeat; heal 3.', 'the enemy phase');
  eq(t('Melee 2 and Anchor the foe for 1 rounds (it cannot move).'), 'Melee 2 and Anchor the foe for 1 beat (it cannot move).', 'one beat');
  eq(t('Blur 1 nodes through foes and Shield 2.'), 'Blur 1 space through foes and Shield 2.', 'one space');
  eq(t('Leave time: Haste: your track slides 1 extra columns.'), 'Leave time: Haste: your track slides 1 extra column.', 'one column');
  eq(t('Hidden for 11 rounds, Weakened 1 for 2 rounds'), 'Hidden for 11 beats, Weakened 1 for 2 beats', 'eleven is not one');
  eq(t('all heroes mint 1 AP at the start of their turns for 2 rounds'), 'all pilots mint 1 AP at the start of each beat for 2 beats', 'their turns');
  // every card face at every level, every flavour line, every gear, vehicle, event and voice line
  const all = [];
  T.CARDS.forEach((c) => {
    all.push(c.flavor);
    ['P', 'E'].forEach((k) => {
      for (let p = 0; p <= 3; p++) for (let e = 0; e <= 3; e++) all.push(typeof c[k].txt === 'function' ? c[k].txt(p, e) : c[k].txt);
    });
  });
  T.GEAR.forEach((x) => all.push(x.desc, x.passive && x.passive.txt, ...(x.abilities || []).map((ab) => (typeof ab.txt === 'function' ? ab.txt(0, 0) : ab.txt))));
  T.VEHICLES.forEach((v) => all.push(v.blurb, ...v.cards.map((c) => c.txt)));
  Object.values(T.TERMINAL_LOG).flat().forEach((x) => all.push(x));
  Object.values(T.VOICES).forEach((v) => Object.values(v).flat().forEach((x) => all.push(x)));
  Object.values(T.MISSIONS).forEach((x) => all.push(x.blurb));
  let n = 0;
  all.filter(Boolean).forEach((src) => {
    [1, 2, 3].forEach((k) => {
      const out = t(src, k);
      n++;
      must(!/\b(rounds?|hero(es)?|bloodlines?|species|nodes?|hp|HP|UP)\b|◇/.test(out) && !/\b(enem(y|ies)|party)\b/i.test(out), 'still the turn game: ' + out);
      must(!/(^|[^\d.])1 (extra )?(beats|spaces|columns)\b/.test(out), 'one of a thing, in the plural: ' + out);
      must(!/\b(way|turns?|trail|tail|head) beat\b|\bbeat-and-/.test(out), 'a round that was not a count of time became a beat: ' + out);
    });
  });
  return `23 lines, ${n} engine strings`;
});

console.log(`\n${checks - failed} of ${checks} checks passed, ${asserts} assertions`);
process.exit(failed ? 1 : 0);
