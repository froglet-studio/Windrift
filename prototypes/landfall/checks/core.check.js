'use strict';
/**
 * The mission core, checked in Node:   node checks/core.check.js [--quick] [-v] [--only name[,name]]
 *                                                                 [--seeds n] [--from n]
 *
 * One line per assertion; the exit code is non-zero if any fails. It plays whole missions with a scripted
 * player and looks at the state after every tick, replays them from their command logs, copies them through
 * JSON in the middle of things, and sets up small scenes for the rules the land carries (flood, wind, sight,
 * tunnels, shoves, the planted blow). Then it fuzzes every sample with random commands and casts, and soaks
 * the pair Swarm for 40 beats. docs/core.md says what each rule is, and has a section on this check.
 *
 *   -v          print each scenario's last log lines
 *   --quick     3 seeds a sample in the fuzz instead of 20, 12 beats of soak instead of 40 (45 s instead of 135)
 *   --only a,b  run only the sections with these names (`--only fuzz`, `--only "work scene",review`)
 *   --seeds n   fuzz n seeds a sample;  --from k  starting at seed k (a failure names its seed)
 *
 * Nothing here is random: the "random" ticks come from a small generator seeded in this file.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const load = require('./load.js');
const { T, TL, LF, from } = load();
const K = LF.K;
const VERBOSE = process.argv.includes('-v');
const QUICK = process.argv.includes('--quick');
const SAMPLES = path.join(load.ROOT, 'docs', 'samples');
const SQUAD = { solo: ['cavitt'], pair: ['cavitt', 'ossa'] };
const SEED = 20261204;
LF.STRICT = true; // a verb that throws fails the check instead of being noted

let fails = 0;
let count = 0;
function ok(cond, what, detail) {
  count++;
  if (!cond) fails++;
  console.log((cond ? 'ok   ' : 'FAIL ') + what + (detail != null && detail !== '' ? ' :: ' + detail : ''));
  return !!cond;
}
const ONLY = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1].split(',') : null;
function section(name, fn) {
  if (ONLY && !ONLY.includes(name)) return;
  try {
    fn();
  } catch (err) {
    ok(false, name + ': threw', err && err.stack ? err.stack.split('\n').slice(0, 4).join(' | ') : String(err));
  }
}

/* ───────────────────────────── helpers ───────────────────────────── */
const J = (x) => JSON.stringify(x);
const hash = (m) => crypto.createHash('md5').update(J(m)).digest('hex');
const sample = (who, arch) => JSON.parse(fs.readFileSync(path.join(SAMPLES, `spec.${who}.${arch}.json`), 'utf8'));
function newRun(ids, seed) {
  const run = T.newRun(seed);
  if (ids.length > 1) run.party = T.newParty(ids.length);
  for (const id of ids) {
    const h = T.heroFromPrebuilt(
      run,
      T.PREBUILTS.find((p) => p.id === id),
    );
    T.awaken(h);
    run.heroes.push(h);
  }
  T.startMap(run);
  return run;
}
function mission(who, arch, change, opts) {
  const s = sample(who, arch);
  if (change) change(s.spec);
  return LF.newMission(newRun(SQUAD[who], SEED), s.spec, Object.assign({ archetype: s.archetype, tier: s.tier, seed: s.seed }, opts || {}));
}
const copy = (m) => {
  const c = JSON.parse(J(m));
  LF.attach(c);
  return c;
};
/** Leave only these foes in play, and no waves. */
function quiet(m, keep) {
  for (const e of m.enemies)
    if (!keep || !keep(e)) {
      e.alive = false;
      e.intent = null;
    }
  m.spawns = [];
}
/** Set a unit down at a point, on the ground. */
function setAt(m, u, x, z) {
  u.lf.x = x;
  u.lf.z = z;
  u.lf.y = LF.ground(m, x, z, null);
  u.lf.vx = u.lf.vz = 0;
  u.lf.act = null;
  u.lf.fall = 0;
  u.pos = LF.Site.nearestPad(m.lf.site, x, z);
}
function steps(m, n, cmds) {
  const ev = [];
  for (let i = 0; i < n && !m.over; i++) for (const e of LF.step(m, typeof cmds === 'function' ? cmds(m) : cmds || [])) ev.push(e);
  return ev;
}
const settleLand = (m) => {
  let n = 0;
  while (LF.rt(m).live && n++ < 600) LF.step(m, []);
  return n;
};
function lcg(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);
}
/** The first thing wrong with the state after a tick, or null. */
function wrong(m) {
  const site = m.lf.site;
  for (const h of m.heroes) {
    if (h.pool + h.held.length !== T.RULES.POOL) return `${h.name}: pool ${h.pool} + banked ${h.held.length} is not ${T.RULES.POOL}`;
    if (h.heldDie && h.heldDie.length !== h.held.length) return `${h.name}: ${h.held.length} banked faces but ${h.heldDie.length} kinds`;
  }
  const bad = (function walk(v, at) {
    if (typeof v === 'number') return Number.isFinite(v) ? null : at + ' is ' + v;
    if (v === undefined || typeof v === 'function') return at + ' is ' + typeof v;
    if (v && typeof v === 'object')
      for (const k of Object.keys(v)) {
        const r = walk(v[k], at + '.' + k);
        if (r) return r;
      }
    return null;
  })(m, 'm');
  if (bad) return bad;
  for (const u of LF.units(m)) {
    if (!u.lf) return `${u.name} has no lf`;
    if (!LF.Site.inFence(site, u.lf.x, u.lf.z)) return `${u.name} is outside the fence at ${u.lf.x.toFixed(4)}, ${u.lf.z.toFixed(4)}`;
    const loose = u.lf.fall || u.lf.airY > 0 || (u.lf.act && u.lf.act.k === 'shoved') || u.ride != null;
    if (!loose) {
      const off = Math.abs(u.lf.y - LF.ground(m, u.lf.x, u.lf.z, u.lf.y));
      if (off > K.STEP_UP) return `${u.name} is ${off.toFixed(5)} off the ground`;
    }
  }
  return null;
}

/* ───────────────────────────── the scripted player ───────────────────────────── */
/** The first strike this pilot could make now: a strike face it can afford on a foe in reach, else the basic Strike. */
function firstStrike(m, h) {
  for (const id of h.cards)
    for (const fk of T.faceKeys(id)) {
      const face = T.CARD[id][fk];
      if (!face || !face.fx.some((x) => x.v === 'strike')) continue;
      const c = { t: 'face', uid: h.uid, card: id, face: fk };
      const r = LF.can(m, c);
      if (!r.ok) continue;
      if (r.aim.target != null) return Object.assign(c, { target: r.aim.target });
      if (T.liveEnemies(m).some((e) => LF.gap(h, e) <= K.AREA)) return c;
    }
  const c = { t: 'basic', uid: h.uid, key: 'strike' };
  const r = LF.can(m, c);
  return r.ok ? Object.assign(c, { target: r.aim.target }) : null;
}
/** Walk to the beacon, strike what is in reach, Dash once. With `work`, also Interact at the beacon and Shove. */
function player(work) {
  const dashed = {};
  return function (m) {
    const cmds = [];
    const b = m.lf.site.props.find((p) => p.kind === 'beacon');
    for (const h of m.heroes) {
      if (h.downed) continue;
      const dx = b.x - h.lf.x;
      const dz = b.z - h.lf.z;
      const d = Math.hypot(dx, dz);
      const want = d > 0.03 ? { x: dx / d, z: dz / d } : { x: 0, z: 0 };
      const busy = h.lf.act && h.lf.act.k === 'channel';
      if (!busy && (h.lf.vx !== want.x || h.lf.vz !== want.z)) cmds.push({ t: 'move', uid: h.uid, x: want.x, z: want.z });
      if (!dashed[h.uid] && d > 0.06) {
        const c = { t: 'dash', uid: h.uid, x: want.x, z: want.z };
        if (LF.can(m, c).ok) {
          cmds.push(c);
          dashed[h.uid] = true;
          continue;
        }
      }
      if (work && d <= 0.03 && !h.lf.act && m.round % 2 === 1 && LF.can(m, { t: 'interact', uid: h.uid }).ok) {
        cmds.push({ t: 'interact', uid: h.uid });
        continue;
      }
      if (work && m.round % 2 === 0) {
        const c = { t: 'basic', uid: h.uid, key: 'shove' };
        const r = LF.can(m, c);
        if (r.ok) {
          cmds.push(Object.assign(c, { target: r.aim.target }));
          continue;
        }
      }
      if (busy) continue;
      const s = firstStrike(m, h);
      if (s) cmds.push(s);
    }
    return cmds;
  };
}
/**
 * Play a mission to its end. o: { script } or { replay: log }, { side(m, tick) } things the scene does to the
 * land, { trips: Set of ticks } at which the mission is copied through JSON and attached again.
 */
function play(make, o) {
  let m = make();
  const log = [];
  const hashes = [];
  const marks = { zone: -1, channel: -1, land: -1, dash: -1, shoved: -1 };
  const seen = {};
  let bad = null;
  let tick = 0;
  let ms = 0;
  while (!m.over && tick < 4000) {
    if (o.trips && o.trips.has(tick)) m = copy(m);
    if (o.side) o.side(m, tick);
    const cmds = o.replay ? o.replay[tick] || [] : o.script(m);
    log.push(cmds);
    const t0 = process.hrtime.bigint();
    const ev = LF.step(m, cmds);
    ms += Number(process.hrtime.bigint() - t0) / 1e6;
    tick++;
    for (const e of ev) seen[e.t] = (seen[e.t] || 0) + 1;
    if (!bad) {
      const w = wrong(m);
      if (w) bad = `tick ${tick}: ${w}`;
    }
    hashes.push(hash(m));
    const acts = LF.units(m).map((u) => (u.lf.act ? u.lf.act.k : ''));
    if (marks.zone < 0 && m.lf.planted && m.lf.bt < m.lf.beatTicks - 5 && m.lf.zones.some((z) => z.live)) marks.zone = tick;
    if (marks.channel < 0 && m.heroes.some((h) => h.lf.act && h.lf.act.k === 'channel' && h.lf.act.t > 5)) marks.channel = tick;
    if (marks.land < 0 && LF.rt(m).live && tick + 3 <= m.lf.landUntil) marks.land = tick + 3;
    if (marks.dash < 0 && acts.includes('dash')) marks.dash = tick;
    if (marks.shoved < 0 && acts.includes('shoved')) marks.shoved = tick;
  }
  if (VERBOSE) console.log(m.log.slice(-12).map((l) => '       ' + l.text).join('\n'));
  return { m, log, hashes, marks, seen, bad, ticks: tick, ms };
}
const firstDiff = (a, b) => {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i + 1;
  return 0;
};

/* ───────────────────────────── 1. loading and the registries ───────────────────────────── */
section('loading', () => {
  ok(J(LF.SIM_FILES) === J(load.SIM_FILES), 'LF.SIM_FILES is the list checks/load.js loads, lf-play.js after lf-site.js', LF.SIM_FILES.join(' '));
  ok(
    ['lf-core.js', 'lf-site.js', 'lf-play.js', 'lf-verbs.js', 'lf-foes.js', 'lf-objectives.js'].every((f) => from.sim.includes(f)),
    'the core, the site, the play pipeline and the three starters load in Node',
    'not written yet: ' + (from.skipped.join(' ') || 'none'),
  );
  ok(LF.HZ === 30 && K.SPACE === 0.08 && K.BEAT_S === 6 && K.PLANT_AT === 0.65 && K.MELEE === 0.036 && K.STEP_UP === 0.004, 'LF.HZ and LF.K hold the contract’s numbers');
  ok(
    ['verb', 'policy', 'objective', 'vehicleKind', 'screen'].every((r) => typeof LF[r] === 'function'),
    'the five registries exist',
  );
  const was = LF.verb;
  load({ fresh: false, only: ['lf-core.js'] }); // the core again, over what is there
  ok(LF.verb === was && typeof LF.verb('strike') === 'function', 'loading the core again keeps the registries and what is in them');
  const m = mission('solo', 'swarm');
  const a = LF.lookup(m, 'verb', 'no-such-verb');
  const b = LF.lookup(m, 'verb', 'no-such-verb');
  ok(a === null && b === null && m.lf.warn.filter((w) => w === 'verb:no-such-verb').length === 1, 'a missing registry entry is null and is noted once in m.lf.warn', J(m.lf.warn));
});

/* ───────────────────────────── 2. a mission begins ───────────────────────────── */
section('a mission begins', () => {
  const s = sample('pair', 'swarm');
  const eng = T.startMission(newRun(SQUAD.pair, SEED), JSON.parse(J(s.spec)), s.archetype, s.tier, s.seed);
  const m = mission('pair', 'swarm');
  ok(m.round === 1 && m.lf.tick === 0 && m.lf.bt === 0 && m.lf.beatTicks === K.BEAT_S * LF.HZ && !m.over, 'beat 1 has begun: round 1, tick 0, a beat of 180 ticks');
  ok(J(m.heroes.map((h) => [h.held, h.heldDie, h.pool])) === J(eng.heroes.map((h) => [h.held, h.heldDie, h.pool])), 'the first dice roll is the engine’s own', J(m.heroes.map((h) => h.held.join(''))));
  ok(
    m.enemies.every((e) => e.intent && e.intent.lf && Number.isFinite(e.intent.lf.goalX) && e.intent.key && e.intent.label),
    'every foe’s intent was chosen again through LF.policy, in the engine’s shape with a land goal',
    m.enemies.map((e) => e.intent && e.intent.label).join('; '),
  );
  ok(
    LF.units(m).every((u) => u.lf && u.pos === LF.Site.nearestPad(m.lf.site, u.lf.x, u.lf.z)) && wrong(m) === null,
    'every unit stands on the land, inside the fence, its pos the nearest pad',
    String(wrong(m) || ''),
  );
  ok(m.lf.flown === m.heroes[0].uid && mission('pair', 'swarm', null, { flown: 2, beatS: 4 }).lf.flown === 2, 'opts.flown names the pilot flown (default: the first)');
  ok(mission('solo', 'swarm', null, { beatS: 4 }).lf.beatTicks === 120, 'opts.beatS sets the length of a beat', '4 s is 120 ticks');
  let threw = null;
  try {
    T.clone(m);
  } catch (e) {
    threw = e.message;
  }
  ok(threw === null, 'the mission is plain data: T.clone takes it', threw);
  const key = Object.keys(m).filter((k) => !(k in eng));
  ok(J(key) === J(['lf']), 'the only key added to the engine’s mission is m.lf', key.join(' '));
  const h = m.heroes[0];
  ok(
    J(Object.keys(h.lf)) === J(['x', 'z', 'y', 'yaw', 'vx', 'vz', 'act', 'r', 'h', 'airY', 'fall']) && h.lf.r === K.PILOT_R && h.lf.h === K.PILOT_H,
    'u.lf has the contract’s fields (and fall)',
    Object.keys(h.lf).join(' '),
  );
});

/* ───────────────────────────── 3. the Swarm, played to its end ───────────────────────────── */
for (const who of ['solo', 'pair'])
  section(who + ' swarm', () => {
    const make = () => mission(who, 'swarm');
    const a = play(make, { script: player(false) });
    ok(a.m.over, `${who} Swarm: the scripted player plays to the end`, `${a.ticks} ticks, beat ${a.m.round}, ${a.m.won ? 'won' : 'lost'}, held ${a.m.objective.held}/${a.m.objective.need}, ${a.m.stats.kills} kills`);
    ok(a.bad === null, `${who} Swarm: after every tick pool + banked = 15, no NaN, every unit inside the fence and on the ground`, a.bad);
    ok(
      a.m.over && a.m.phase === 'over' && a.m.won !== a.m.lost && (a.seen.win || 0) + (a.seen.lose || 0) === 1,
      `${who} Swarm: it ends won or lost by the engine’s flags, said once`,
      `over ${a.m.over}, won ${a.m.won}, lost ${a.m.lost}, phase ${a.m.phase}`,
    );
    ok(a.seen.play > 0 && a.seen.hit > 0 && a.seen.dash === a.m.heroes.length && a.seen.plant >= a.m.round - 1, `${who} Swarm: it struck, was struck, and each pilot dashed once`, J(a.seen));
    const warn = a.m.lf.warn;
    ok(
      warn.every((w) => /^verb:/.test(w)),
      `${who} Swarm: m.lf.warn holds nothing but verbs not built yet`,
      warn.join(' ') || 'empty',
    );
    const b = play(make, { replay: a.log });
    ok(firstDiff(a.hashes, b.hashes) === 0 && J(a.m) === J(b.m), `${who} Swarm: the same commands twice give the same mission, byte for byte, at every tick`, `${a.ticks} ticks compared`);
    const rnd = lcg(who === 'solo' ? 11 : 12);
    const trips = new Set([a.marks.zone]);
    while (trips.size < 6) trips.add(1 + Math.floor(rnd() * (a.ticks - 2)));
    const c = play(make, { replay: a.log, trips });
    ok(a.marks.zone > 0, `${who} Swarm: one copy is taken in the middle of a beat with a zone planted`, 'tick ' + a.marks.zone);
    const d = firstDiff(a.hashes, c.hashes);
    ok(d === 0 && J(a.m) === J(c.m), `${who} Swarm: copied through JSON and attached at ${trips.size} ticks, it carries on byte for byte`, d ? 'first difference at tick ' + d : 'ticks ' + [...trips].sort((x, y) => x - y).join(', '));
  });

/* ───────────────────────────── 4. channels, shoves and moving land, copied mid-way ───────────────────────────── */
section('work scene', () => {
  // a check-only objective: the beacon can be worked, three times wins
  LF.objective('check-work', {
    setup() {},
    tick() {},
    downbeat() {},
    usable: (m, h, prop) => prop.kind === 'beacon',
    interact(m, h, prop) {
      m.objective.done++;
      prop.state = 'worked';
      if (m.objective.done >= m.objective.need) m.won = true;
      return true;
    },
    check() {},
    hud: (m) => [`${m.objective.done}/${m.objective.need}`],
  });
  const make = () =>
    mission('pair', 'swarm', (spec) => {
      spec.objective = { kind: 'check-work', node: spec.objective.node, need: 6, done: 0, text: 'Work the beacon' };
    });
  const side = (m, tick) => {
    const b = m.lf.site.props.find((p) => p.kind === 'beacon');
    if (tick === 30) LF.castLand(m, { cast: 'raise', x: b.x + 0.05, z: b.z + 0.03, r: 0.03, p: 0.6 });
    if (tick === 250) LF.castLand(m, { cast: 'blast', x: b.x - 0.02, z: b.z - 0.07, r: 0.03, p: 0.5, mat: 1 });
    if (tick === 500) LF.castLand(m, { cast: 'quake', x: b.x, z: b.z, r: 0.08, p: 0.7 });
    if (tick === 620) LF.castLand(m, { cast: 'bore', x: b.x + 0.06, z: b.z - 0.05, y: b.y - 0.004, dx: 1, dy: -0.2, dz: 0.3, r: 0.02, p: 0.6, mat: 2 });
  };
  const a = play(make, { script: player(true), side });
  ok(a.m.over && a.bad === null, 'work scene: played to the end with the land moving under it, every tick sound', a.bad || `${a.ticks} ticks, ${a.m.won ? 'won' : 'lost'}, worked ${a.m.objective.done}, ${a.m.lf.casts.length} casts, ${J(a.seen)}`);
  ok(a.m.objective.done > 0 && a.seen.channel >= 2 && a.seen.prop > 0, 'work scene: an Interact channel completed and the objective did its work', `done ${a.m.objective.done}`);
  ok(a.marks.channel > 0 && a.marks.zone > 0 && a.marks.land > 0 && a.marks.dash > 0, 'work scene: there is a tick mid-channel, one with a zone planted, one with land moving, one mid-dash', J(a.marks));
  ok(a.seen.shove > 0, 'work scene: a foe was shoved', (a.seen.shove || 0) + ' shoves' + (a.marks.shoved > 0 ? ', one caught mid-way at tick ' + a.marks.shoved : ''));
  const b = play(make, { replay: a.log, side });
  ok(firstDiff(a.hashes, b.hashes) === 0, 'work scene: the same commands twice give the same mission at every tick', `${a.ticks} ticks`);
  const rnd = lcg(7);
  const trips = new Set(Object.values(a.marks).filter((t) => t > 0 && t < a.ticks));
  const marked = trips.size;
  while (trips.size < marked + 5) trips.add(1 + Math.floor(rnd() * (a.ticks - 2)));
  const c = play(make, { replay: a.log, side, trips });
  const d = firstDiff(a.hashes, c.hashes);
  ok(d === 0 && J(a.m) === J(c.m), `work scene: copied through JSON at 5 random ticks and at each of those ${marked}, it carries on byte for byte`, d ? 'first difference at tick ' + d : 'ticks ' + [...trips].sort((x, y) => x - y).join(', '));
  ok(a.m.lf.warn.every((w) => /^verb:/.test(w)), 'work scene: m.lf.warn holds nothing but verbs not built yet', a.m.lf.warn.join(' ') || 'empty');

  // a channel that moving cancels: nothing kept, nothing paid
  const m = make();
  quiet(m);
  const h = m.heroes[0];
  const beacon = m.lf.site.props.find((p) => p.kind === 'beacon');
  setAt(m, h, beacon.x - 0.02, beacon.z);
  const ap0 = T.apValue(h);
  LF.step(m, [{ t: 'interact', uid: h.uid }]);
  steps(m, 20, []);
  const mid = h.lf.act && h.lf.act.k === 'channel' ? h.lf.act.t : -1;
  const ev = steps(m, 1, [{ t: 'move', uid: h.uid, x: 0, z: 1 }]);
  ok(mid === 21 && h.lf.act === null && T.apValue(h) === ap0 && m.objective.done === 0 && ev.some((e) => e.t === 'channel' && !e.on && !e.done), 'a channel that moving cancels keeps no progress and costs nothing', `t was ${mid}`);
  LF.step(m, [{ t: 'move', uid: h.uid, x: 0, z: 0 }]);
  setAt(m, h, beacon.x - 0.02, beacon.z);
  LF.step(m, [{ t: 'interact', uid: h.uid }]);
  steps(m, K.INTERACT_TICKS - 2, []);
  const before = [m.objective.done, T.apValue(h)];
  steps(m, 2, []);
  ok(J(before) === J([0, ap0]) && m.objective.done === 1 && T.apValue(h) === ap0 - T.RULES.INTERACT_AP, `a channel of ${K.INTERACT_TICKS} ticks completes, and its ${T.RULES.INTERACT_AP} AP is taken then`, `AP ${ap0} -> ${T.apValue(h)}`);
});

/* ───────────────────────────── 5. the round end on a Cascade ───────────────────────────── */
section('cascade', () => {
  const s = sample('pair', 'cascade');
  // the engine's own schedule, on the graph: which round ends make the flood spread
  const eng = T.startMission(newRun(SQUAD.pair, SEED), JSON.parse(J(s.spec)), s.archetype, s.tier, s.seed);
  const wet = () =>
    Object.values(eng.board.nodes)
      .filter((n) => n.hazard)
      .map((n) => n.id)
      .sort((x, y) => x - y);
  const engWet = [];
  const engRose = [];
  for (let r = 1; r < s.spec.clock.value; r++) {
    const n = wet().length;
    T.roundEnd(eng);
    engWet[r] = wet();
    if (engWet[r].length > n) engRose.push(r);
  }
  const m = mission('pair', 'cascade');
  quiet(m);
  const site = m.lf.site;
  const [a, b] = m.heroes;
  const src = site.pads[site.flood.sources[0]];
  const wind = site.wind;
  // a stands Anchored on a pad the first rise will cover; b stands Anchored in the pool
  const low = Object.values(site.pads)
    .filter((p) => p.y > site.water0 + K.WET && p.y + K.WET < site.water0 + K.FLOOD_STEP)
    .sort((p, q) => p.id - q.id)[0];
  setAt(m, a, low.x, low.z);
  T.anchorEnt(m, a, 99, true);
  setAt(m, b, src.x, src.z);
  T.anchorEnt(m, b, 99, true);
  LF.drain(m);
  void wind;
  ok(LF.onHazard(m, b) && !LF.onHazard(m, a), 'Cascade: the flood’s source is a hazard from the start, the ground above the water is not', `water ${site.waterY}, pool ${b.lf.y.toFixed(4)}, a ${a.lf.y.toFixed(4)}`);
  // the pads under the water, as node ids (the ledge is never taken)
  const padsWet = () =>
    Object.values(site.pads)
      .filter((p) => !p.height && p.y + K.WET < site.waterY)
      .map((p) => p.id)
      .sort((x, y) => x - y);
  let wetBad = null;
  const soft = (h) => Math.max(0, T.RULES.HAZARD_DMG - T.boonSum(h, 'hazardSoft'));
  const rose = [];
  const beats = [];
  let perTick = null;
  let order = null;
  let clockBad = null;
  let bad = null;
  const clock0 = m.clock.value;
  while (!m.over && m.round < 20) {
    const round = m.round;
    for (const h of m.heroes) h.hp = h.maxHp; // the scene keeps them standing
    for (let i = 0; i < m.lf.beatTicks - 1; i++) {
      const hp = m.heroes.map((h) => h.hp);
      LF.step(m, []);
      if (!perTick && J(hp) !== J(m.heroes.map((h) => h.hp))) perTick = `beat ${round}, tick ${i}: vitality changed between downbeats`;
      if (!bad) bad = wrong(m);
    }
    const waterBefore = site.waterY;
    const hazDmg = m.stats.hazardDmg;
    const clock = m.clock.value;
    const hp = m.heroes.map((h) => h.hp);
    const ev = LF.step(m, []);
    if (!bad) bad = wrong(m);
    const iWind = ev.findIndex((e) => e.t === 'wind');
    const iHit = ev.findIndex((e) => e.t === 'hit' && e.kind === 'true');
    const iFlood = ev.findIndex((e) => e.t === 'flood');
    if (!order && ((iHit >= 0 && iWind > iHit) || (iFlood >= 0 && iHit > iFlood) || iWind < 0)) order = `beat ${round}: wind ${iWind}, hazard ${iHit}, flood ${iFlood}`;
    if (!clockBad && m.clock.value !== clock - 1) clockBad = `beat ${round}: ${clock} -> ${m.clock.value}`;
    if (site.waterY > waterBefore) rose.push(round);
    if (!wetBad && engWet[round] && J(padsWet()) !== J(engWet[round])) wetBad = `after beat ${round}: land ${padsWet().join(',')}; engine ${engWet[round].join(',')}`;
    beats.push({
      round,
      waterBefore,
      water: site.waterY,
      lost: m.heroes.map((h, i) => hp[i] - h.hp),
      // was each pilot under the water as it stood when hazards were dealt (after the wind, before the rise)?
      under: m.heroes.map((h) => h.lf.y + K.WET < waterBefore),
      hazDmg: m.stats.hazardDmg - hazDmg,
      hits: ev.filter((e) => e.t === 'hit').map((e) => [e.tgt, e.n, e.kind, e.src]),
    });
  }
  ok(bad === null, 'Cascade: every tick sound', bad);
  ok(
    J(rose.slice(0, engRose.length)) === J(engRose) && wetBad === null,
    'Cascade: the flood rises on the engine’s schedule: after every beat the pads under water are the nodes its graph has flooded',
    wetBad || `held back at beat 1, rises at beats ${rose.join(', ')}; the engine’s graph is full after beat ${engRose[engRose.length - 1]}`,
  );
  ok(rose.length === site.flood.max && rose.length - engRose.length <= 1, 'Cascade: the site’s own last step (flood.max = the step after the last pad goes under) is the only rise the graph does not have', `${rose.length} rises, ${engRose.length} on the graph`);
  ok(
    beats.every((x) => Math.abs(x.water - (site.water0 + (rose.filter((r) => r <= x.round).length) * K.FLOOD_STEP)) < 2e-6),
    `Cascade: each rise is ${K.FLOOD_STEP} of water`,
    beats.map((x) => x.water.toFixed(4)).join(' '),
  );
  ok(perTick === null, 'Cascade: standing in the flood costs nothing between downbeats', perTick);
  ok(
    beats.every((x) => x.lost.every((n, i) => n === (x.under[i] ? soft(m.heroes[i]) : 0)) && x.hazDmg === x.lost[0] + x.lost[1] && x.hits.every((hh) => hh[1] === T.RULES.HAZARD_DMG && hh[2] === 'true' && hh[3] === null)),
    `Cascade: at each downbeat a pilot under the water takes ${T.RULES.HAZARD_DMG} true, once, counted in stats.hazardDmg; one above it takes none`,
    beats.map((x) => x.round + ':' + x.lost.join('/')).join(' '),
  );
  const first = beats.find((x) => x.lost[0] > 0);
  const covered = beats.find((x) => x.water > a.lf.y + K.WET);
  ok(first && covered && first.round === covered.round + 1, 'Cascade: the flood rises after hazards are dealt (the beat the water covers a pilot does not hurt them, the next does)', first && covered ? `covered at the end of beat ${covered.round}, first hurt at beat ${first.round}` : 'never');
  ok(beats[0].lost[1] === soft(b) && beats[0].lost[0] === 0, 'Cascade: a pilot in the pool is hurt from the first downbeat', `lost ${beats[0].lost[1]}`);
  ok(order === null && clockBad === null, 'Cascade: in the downbeat’s events the wind comes before the hazard and the flood after; the clock ticks once a beat', order || clockBad);
  ok(m.over && m.lost && !m.won && m.round === clock0 && m.clock.value === 0, 'Cascade: the clock runs out at the engine’s round and the mission is lost', `beat ${m.round}, clock ${m.clock.value}`);
  ok(m.lf.warn.every((w) => /^(objective:valve$|policy:)/.test(w)), 'Cascade: m.lf.warn names only the objective and policies not built yet', m.lf.warn.join(' ') || 'empty');
});

/* ───────────────────────────── 6. wind, shelter, sight, riding the land ───────────────────────────── */
section('wind', () => {
  const m = mission('pair', 'survey');
  quiet(m);
  const site = m.lf.site;
  const w = site.wind;
  const [a, b] = m.heroes;
  const pa = site.pads[8];
  const pb = site.pads[12];
  setAt(m, a, pa.x, pa.z);
  setAt(m, b, pb.x, pb.z);
  const mx = b.lf.x - w.dx * 0.06; // upwind of b
  const mz = b.lf.z - w.dz * 0.06;
  const flat = LF.sight(m, a.lf.x, a.lf.y + K.EYE, a.lf.z, a.lf.x - w.dx * 0.1, LF.ground(m, a.lf.x - w.dx * 0.1, a.lf.z, null) + K.EYE, a.lf.z);
  const farY = LF.ground(m, b.lf.x - w.dx * 0.12, b.lf.z - w.dz * 0.12, null) + K.EYE;
  const open = LF.sight(m, b.lf.x, b.lf.y + K.EYE, b.lf.z, b.lf.x - w.dx * 0.12, farY, b.lf.z - w.dz * 0.12);
  const y0 = b.lf.y;
  const g0 = LF.ground(m, mx, mz, null);
  const rec = LF.castLand(m, { cast: 'raise', x: mx, z: mz, r: 0.05, p: 1 });
  const n = settleLand(m);
  ok(rec && m.lf.casts.length === 1 && J(Object.keys(rec)) === J(['s', 'm', 'x', 'y', 'h', 'dx', 'dy', 'dz', 'r', 'p', 'tick']) && rec.s === TL.SPELL_IX.raise, 'LF.castLand appends the land engine’s own intent to m.lf.casts', J(rec));
  const height = LF.ground(m, mx, mz, null) - g0;
  ok(height > K.EYE && n > 5 && n < 120, 'a mound raised with LF.castLand grows over the next ticks and stands higher than a line of sight', `${(height * 100).toFixed(2)} m after ${n} ticks`);
  ok(b.lf.y > y0 + 0.0005 && wrong(m) === null, 'a body standing on ground that rises rides it up', `+${((b.lf.y - y0) * 100).toFixed(2)} m`);
  const blocked = LF.sight(m, b.lf.x, b.lf.y + K.EYE, b.lf.z, b.lf.x - w.dx * 0.12, farY, b.lf.z - w.dz * 0.12);
  ok(open && flat && !blocked, 'LF.sight is clear over flat ground and blocked by the mound', `before ${open}, behind the mound ${blocked}, in the open ${flat}`);
  ok(LF.sheltered(m, b, w) && !LF.sheltered(m, a, w), 'the mound shelters the unit behind it and not the one in the open');
  const at = [a, b].map((u) => [u.lf.x, u.lf.z]);
  let ev = [];
  while (m.round === 1 && !m.over) ev = LF.step(m, []);
  const moved = [a, b].map((u, i) => Math.hypot(u.lf.x - at[i][0], u.lf.z - at[i][1]));
  const wev = ev.find((e) => e.t === 'wind');
  ok(Math.abs(moved[0] - K.SPACE) < 1e-6 && (a.lf.x - at[0][0]) * w.dx > 0, 'at the downbeat the wind moves the unsheltered unit 1 SPACE downwind', moved[0].toFixed(5));
  ok(moved[1] < 1e-9 && wev && J(wev.moved) === J([a.uid]), 'and does not move the one behind the mound', moved[1].toFixed(5));
  // Shield and Anchored hold in the open
  setAt(m, b, pa.x, pa.z + 0.05);
  T.anchorEnt(m, a, 3, true);
  b.states.Shield = { v: 2, t: 3, all: false };
  const at2 = [a, b].map((u) => u.lf.x);
  while (m.round === 2 && !m.over) LF.step(m, []);
  ok(a.lf.x === at2[0] && b.lf.x === at2[1], 'an Anchored unit and one behind a Shield hold in the wind');
  // the wind blows before hazards are dealt: blown into a scour disc, hurt the same downbeat
  delete a.states.Anchored;
  delete b.states.Shield;
  T.anchorEnt(m, b, 99, true);
  const sx = a.lf.x + w.dx * K.SPACE;
  const disc = LF.Site.addScour(site, { x: sx, z: a.lf.z }, LF.ground(m, sx, a.lf.z, null));
  const hp = a.hp;
  const hz = m.stats.hazardDmg;
  const was = LF.onHazard(m, a);
  let ev3 = [];
  let tickBad = null;
  while (m.round === 3 && !m.over) {
    ev3 = LF.step(m, []);
    if (m.round === 3 && a.hp !== hp) tickBad = 'hurt before the downbeat';
  }
  const iw = ev3.findIndex((e) => e.t === 'wind');
  const ih = ev3.findIndex((e) => e.t === 'hit' && e.tgt === a.uid);
  ok(!was && LF.onHazard(m, a) && hp - a.hp === T.RULES.HAZARD_DMG && m.stats.hazardDmg - hz === T.RULES.HAZARD_DMG && iw >= 0 && ih > iw && !tickBad, 'the wind blows before hazards are dealt: a unit blown into a scour disc takes 3 true at that downbeat', tickBad || `${hp} -> ${a.hp}`);
  // ground raised a metre in the disc is clean again
  T.anchorEnt(m, a, 99, true);
  LF.castLand(m, { cast: 'raise', x: disc.x, z: disc.z, r: 0.04, p: 1 });
  settleLand(m);
  const lift = LF.ground(m, a.lf.x, a.lf.z, null) - disc.y;
  const hp2 = a.hp;
  while (m.round === 4 && !m.over) LF.step(m, []);
  ok(lift > K.SCOUR_LIFT && !LF.onHazard(m, a) && a.hp === hp2, 'a scour disc raised a metre no longer hurts', `raised ${(lift * 100).toFixed(2)} m`);
});

/* ───────────────────────────── 7. tunnels ───────────────────────────── */
section('bore', () => {
  const m = mission('pair', 'survey', (spec) => {
    spec.place.weather = 'calm';
  });
  quiet(m);
  const m0 = copy(m);
  const [a, u] = m.heroes;
  setAt(m, a, m.lf.site.pads[1].x, m.lf.site.pads[1].z);
  // a bore driven along the ground under a unit: the ground under its feet is gone
  setAt(m, u, 0.45, 0.6);
  const y0 = u.lf.y;
  LF.castLand(m, { cast: 'bore', x: u.lf.x - 0.03, z: u.lf.z, y: y0 - 0.006, dx: 1, dy: 0, dz: 0, r: 0.02, p: 0.5 });
  let fell = 0;
  let bad = null;
  for (let i = 0; i < 200 && (LF.rt(m).live || u.lf.fall); i++) {
    const y = u.lf.y;
    LF.step(m, []);
    if (u.lf.fall) fell++;
    // a tick takes it down a fall step at most, and as far again where the sinking ground was still under its feet
    if (!bad && y - u.lf.y > K.FALL + K.STEP_UP + 1e-9) bad = `dropped ${(y - u.lf.y).toFixed(5)} in a tick`;
    if (!bad) bad = wrong(m);
  }
  const floor = LF.ground(m, u.lf.x, u.lf.z, u.lf.y);
  ok(fell > 1 && bad === null && y0 - u.lf.y > 0.01 && Math.abs(u.lf.y - floor) < 1e-6 && u.lf.fall === 0, 'a bore under a unit makes it fall, over several ticks, onto the floor of the bore', bad || `${((y0 - u.lf.y) * 100).toFixed(2)} m in ${fell} ticks`);
  ok(u.hp === u.maxHp, 'falling does no damage');
  // a tunnel through a mound: a walker follows its floor under the roof
  const t = copy(m0);
  const w = t.heroes[1];
  const cx = 0.45;
  const cz = 0.6;
  LF.castLand(t, { cast: 'raise', x: cx, z: cz, r: 0.07, p: 1 });
  settleLand(t);
  LF.castLand(t, { cast: 'bore', x: cx - 0.07, z: cz, y: LF.ground(t, cx - 0.07, cz, null) + 0.006, dx: 1, dy: 0, dz: 0, r: 0.016, p: 1 });
  settleLand(t);
  setAt(t, w, cx - 0.1, cz);
  let under = 0;
  let roof = 0;
  bad = null;
  for (let i = 0; i < 260; i++) {
    LF.step(t, [{ t: 'move', uid: w.uid, x: 1, z: 0 }]);
    const top = LF.rt(t).set.topY(w.lf.x, w.lf.z);
    if (top - w.lf.y > 0.008) (under++, (roof = Math.max(roof, top - w.lf.y)));
    if (!bad) bad = wrong(t);
  }
  ok(under > 10 && bad === null && w.lf.x > cx + 0.05, 'a walker goes through a tunnel on its floor, under the roof (groundY with a hint), and out the far side', bad || `${under} ticks under a roof up to ${(roof * 100).toFixed(2)} m above its feet`);
  const c = copy(t);
  steps(t, 30, [{ t: 'move', uid: w.uid, x: -1, z: 0 }]);
  steps(c, 30, [{ t: 'move', uid: w.uid, x: -1, z: 0 }]);
  ok(J(t) === J(c) && t.lf.casts.length === 2, 'a copy with casts in its log rebuilds the same land and carries on byte for byte, inside the tunnel');
});

/* ───────────────────────────── 8. moving over the land ───────────────────────────── */
section('bodies', () => {
  const m = mission('pair', 'swarm');
  quiet(m);
  const [h, o] = m.heroes;
  const site = m.lf.site;
  const p8 = site.pads[8];
  setAt(m, h, p8.x, p8.z);
  setAt(m, o, p8.x, p8.z + 0.09);
  // jog: JOG map units a second on open ground
  const x0 = h.lf.x;
  steps(m, 30, [{ t: 'move', uid: h.uid, x: 1, z: 0 }]);
  const jog = h.lf.x - x0;
  ok(Math.abs(jog - K.JOG) < K.JOG * 0.05, 'a pilot jogs K.JOG map units a second on open ground', jog.toFixed(5));
  // dash: 1 AP, DASH_LEN over DASH_TICKS
  LF.step(m, [{ t: 'move', uid: h.uid, x: 0, z: 0 }]);
  const ap = T.apValue(h);
  const x1 = h.lf.x;
  LF.step(m, [{ t: 'dash', uid: h.uid, x: -1, z: 0 }]);
  const during = h.lf.act && h.lf.act.k;
  steps(m, K.DASH_TICKS, []);
  ok(during === 'dash' && h.lf.act === null && T.apValue(h) === ap - T.RULES.MOVE_AP && Math.abs(x1 - h.lf.x - K.DASH_LEN) < K.DASH_LEN * 0.05, `a Dash costs ${T.RULES.MOVE_AP} AP through the engine’s pay and carries K.DASH_LEN in K.DASH_TICKS ticks`, (x1 - h.lf.x).toFixed(5));
  // Anchored: no move of its own, still acts
  T.anchorEnt(m, h, 2, true);
  const x2 = h.lf.x;
  steps(m, 10, [{ t: 'move', uid: h.uid, x: 1, z: 0 }]);
  const dashNo = LF.can(m, { t: 'dash', uid: h.uid, x: 1, z: 0 });
  ok(h.lf.x === x2 && !dashNo.ok && dashNo.why === 'Anchored' && LF.can(m, { t: 'basic', uid: h.uid, key: 'brace' }).ok, 'an Anchored pilot cannot move or Dash by its own will, and still acts');
  delete h.states.Anchored;
  // downed: does not move
  o.downed = true;
  o.hp = 0;
  const oz = o.lf.z;
  steps(m, 5, [{ t: 'move', uid: o.uid, x: 0, z: 1 }]);
  ok(o.lf.z === oz && !LF.can(m, { t: 'move', uid: o.uid, x: 0, z: 1 }).ok, 'a downed pilot does not move');
  // rally within touch
  LF.step(m, [{ t: 'move', uid: h.uid, x: 0, z: 0 }]);
  setAt(m, h, o.lf.x + 0.2, o.lf.z);
  const far = LF.can(m, { t: 'rally', uid: h.uid });
  setAt(m, h, o.lf.x + 0.02, o.lf.z);
  h.temp = ['AP', 'AP'];
  const ap2 = T.apValue(h);
  const r = LF.exec(m, { t: 'rally', uid: h.uid });
  ok(!far.ok && far.why === 'not beside them' && r.ok && !o.downed && o.hp === T.RULES.RALLY_HP && T.apValue(h) === ap2 - T.RULES.RALLY_AP, `Rally: beside a downed ally, ${T.RULES.RALLY_AP} AP, back up at ${T.RULES.RALLY_HP}`);
  h.temp = [];
  // soft separation
  setAt(m, o, h.lf.x + 0.004, h.lf.z);
  steps(m, 40, []);
  ok(LF.dist(h, o) >= h.lf.r + o.lf.r - 1e-4, 'two bodies that overlap are eased apart to their radii', LF.dist(h, o).toFixed(5));
  // the fence
  setAt(m, h, site.fence.x1 - 0.01, p8.z);
  steps(m, 60, [{ t: 'move', uid: h.uid, x: 1, z: 0 }]);
  ok(h.lf.x === site.fence.x1, 'a body walks to the fence and no further', h.lf.x.toFixed(4));
  LF.step(m, [{ t: 'move', uid: h.uid, x: 0, z: 0 }]);

  // slopes: a rise over run past SLOPE_MAX is walked at CLIMB of the speed
  const m2 = mission('pair', 'survey', (spec) => (spec.place.weather = 'calm'));
  quiet(m2);
  const u = m2.heroes[0];
  LF.castLand(m2, { cast: 'raise', x: 0.5, z: 0.56, r: 0.03, p: 1 });
  settleLand(m2);
  // find the steepest stretch on the mound's west flank
  let best = { s: 0, x: 0 };
  for (let x = 0.44; x < 0.5; x += 0.001) {
    const s = (LF.ground(m2, x + K.PROBE, 0.56, null) - LF.ground(m2, x, 0.56, null)) / K.PROBE;
    if (s > best.s) best = { s, x };
  }
  setAt(m2, u, best.x, 0.56);
  const bx = u.lf.x;
  LF.step(m2, [{ t: 'move', uid: u.uid, x: 1, z: 0 }]);
  const went = u.lf.x - bx;
  const full = K.JOG / LF.HZ;
  const tax = best.s <= K.SLOPE_FREE ? 1 : best.s >= K.SLOPE_MAX ? K.CLIMB : 1 - ((1 - K.CLIMB) * (best.s - K.SLOPE_FREE)) / (K.SLOPE_MAX - K.SLOPE_FREE);
  ok(best.s > K.SLOPE_FREE && Math.abs(went - full * tax) < full * 0.02, 'a slope steeper than SLOPE_FREE taxes the step, down to CLIMB at SLOPE_MAX', `slope ${best.s.toFixed(2)}: ${(went / full).toFixed(2)} of a step (expected ${tax.toFixed(2)})`);
  // wading
  const m3 = mission('pair', 'cascade');
  quiet(m3);
  const v = m3.heroes[0];
  const src = m3.lf.site.pads[m3.lf.site.flood.sources[0]];
  m3.place.weather = 'calm';
  m3.hazardSpread.dormant = true;
  m3.lf.site.waterY = src.y + 0.01; // 1 m of water over the pool's floor
  setAt(m3, v, src.x, src.z);
  const depth = m3.lf.site.waterY - v.lf.y;
  const vx = v.lf.x;
  LF.step(m3, [{ t: 'move', uid: v.uid, x: -1, z: 0 }]);
  const wade = (vx - v.lf.x) / full;
  m3.lf.site.waterY = v.lf.y + 0.02;
  const vx2 = v.lf.x;
  LF.step(m3, [{ t: 'move', uid: v.uid, x: -1, z: 0 }]);
  const swim = (vx2 - v.lf.x) / full;
  ok(depth > K.WADE_Y && depth < K.SWIM_Y && Math.abs(wade - K.WADE) < 0.05 && Math.abs(swim - K.SWIM) < 0.05, 'water deeper than 0.5 m slows a walker to 60%, deeper than 1.5 m to 30%', `${wade.toFixed(2)}, ${swim.toFixed(2)}`);
});

/* ───────────────────────────── 9. shoves ───────────────────────────── */
section('shoves', () => {
  const run = (m, n) => steps(m, n || K.SHOVE_TICKS + 2, []);
  // light gravity (the Swarm sample): a space further
  const m = mission('pair', 'swarm');
  const site = m.lf.site;
  const e = m.enemies.find((x) => x.type === 'biter');
  quiet(m, (x) => x === e);
  e.intent = null;
  const h = m.heroes[0];
  const p8 = site.pads[8];
  setAt(m, h, p8.x - 0.03, p8.z);
  setAt(m, e, p8.x, p8.z);
  let x0 = e.lf.x;
  let got = LF.shoveUnit(m, e, 1, 0, 1, h);
  const mid = e.lf.act && e.lf.act.k;
  run(m);
  ok(m.place.gravity === 'light' && got === 2 && mid === 'shoved' && e.lf.act === null && Math.abs(e.lf.x - x0 - 2 * K.SPACE) < 0.002, 'light gravity: a shove of 1 goes 2 spaces, as a short `shoved` act', `${(e.lf.x - x0).toFixed(4)} in ${K.SHOVE_TICKS} ticks`);
  // Anchored holds
  T.anchorEnt(m, e, 2);
  x0 = e.lf.x;
  got = LF.shoveUnit(m, e, 1, 0, 2, h);
  run(m);
  ok(got === 0 && e.lf.x === x0 && e.lf.act === null, 'LF.shoveUnit: an Anchored unit holds');
  delete e.states.Anchored;
  // the fence stops it
  setAt(m, e, site.fence.x1 - 0.05, p8.z);
  got = LF.shoveUnit(m, e, 1, 0, 3, h);
  run(m);
  ok(got === 4 && e.lf.x === site.fence.x1 && e.lf.act === null && wrong(m) === null, 'LF.shoveUnit: a shove stops at the fence', `x ${e.lf.x.toFixed(4)}, fence ${site.fence.x1}`);
  // a pull stops beside the puller
  setAt(m, e, h.lf.x + 0.1, h.lf.z);
  got = LF.shoveUnit(m, e, -1, 0, 3, h, { pull: true });
  run(m);
  ok(got > 0 && LF.gap(e, h) >= 0 && LF.gap(e, h) < 0.004, 'LF.shoveUnit: a pull stops beside the one who pulls', `gap ${LF.gap(e, h).toFixed(4)}`);
  // moved breaks Hidden
  e.states.Hidden = { t: 3, canMove: true };
  setAt(m, e, p8.x, p8.z);
  LF.shoveUnit(m, e, 0, 1, 1, h);
  ok(!e.states.Hidden, 'being shoved breaks Hidden');
  run(m);

  // heavy gravity (the Vault sample): 1 true damage a space moved
  const m2 = mission('pair', 'vault');
  const f = m2.enemies.find((x) => x.type === 'biter') || m2.enemies[0];
  quiet(m2, (x) => x === f);
  f.intent = null;
  const h2 = m2.heroes[0];
  const pad = m2.lf.site.pads[8];
  setAt(m2, h2, pad.x - 0.03, pad.z);
  setAt(m2, f, pad.x, pad.z);
  f.states = {}; // a pilot's instinct may have Marked it: this is about gravity alone
  const hp = f.hp;
  const fx0 = f.lf.x;
  got = LF.shoveUnit(m2, f, 1, 0, 2, h2);
  const ev = run(m2);
  const spaces = Math.round((f.lf.x - fx0) / K.SPACE);
  ok(m2.place.gravity === 'heavy' && got === 2 && spaces === 2 && (f.alive ? hp - f.hp : hp) === 2 && ev.some((x) => x.t === 'hit' && x.kind === 'true' && x.n === 2 && x.src === h2.uid), 'heavy gravity: a shove of 2 spaces deals 2 true damage when it lands', `${hp} -> ${f.hp}`);

  // a rider is not moved (the Crossing sample starts its pilots in their vehicles)
  const m3 = mission('pair', 'crossing');
  const rider = m3.heroes.find((x) => x.ride != null);
  const rx = rider ? rider.lf.x : 0;
  got = rider ? LF.shoveUnit(m3, rider, 1, 0, 2, null) : -1;
  run(m3);
  ok(rider && got === 0 && rider.lf.x === rx, 'LF.shoveUnit: a pilot inside a vehicle is not moved');
});

/* ───────────────────────────── 10. the one door to T.damage ───────────────────────────── */
section('hurt', () => {
  const m = mission('pair', 'swarm');
  const e = m.enemies.find((x) => x.type === 'biter');
  quiet(m, (x) => x === e);
  const [h, o] = m.heroes;
  const p8 = m.lf.site.pads[8];
  setAt(m, h, p8.x, p8.z);
  setAt(m, e, p8.x + 0.02, p8.z);
  setAt(m, o, p8.x - 0.1, p8.z + 0.1);
  let hp = e.hp;
  let n = LF.hurt(m, h, e, 2, { kind: 'melee', strike: true });
  let ev = LF.rt(m).ev.filter((x) => x.t === 'hit');
  ok(n === hp - e.hp && n >= 2 && ev.length === 1 && ev[0].tgt === e.uid && ev[0].src === h.uid && ev[0].n === n && Math.abs(ev[0].x - e.lf.x) < 1e-9, 'LF.hurt deals T.damage’s number and emits one `hit` at the target', `${n} dealt`);
  // true and pierce flags pass through a Shield
  e.shield = 5;
  hp = e.hp;
  const blocked = LF.hurt(m, h, e, 2, { kind: 'melee' });
  const tr = LF.hurt(m, h, e, 1, { kind: 'true', trueDmg: true });
  ok(blocked === 0 && tr === 1 && e.hp === hp - 1, 'a Shield stops a plain blow, true damage passes it', `shield 5: ${blocked} then ${tr}`);
  e.shield = 0;
  // Thorns with a push: the striker is shoved on the land
  h.states.Thorns = { next: 1, dmg: 1, push: 1, t: 2 };
  const ex = e.lf.x;
  hp = h.hp;
  LF.hurt(m, e, h, 2, { kind: 'melee' });
  steps(m, K.SHOVE_TICKS + 2, []);
  ok(h.hp < hp && e.lf.x > ex + K.SPACE && !(h.states.Thorns && h.states.Thorns.push), 'Thorns with a push: the lift-out is done on the land (the striker is shoved back)', `moved ${(e.lf.x - ex).toFixed(4)}`);
  // kill and down
  setAt(m, e, p8.x + 0.02, p8.z);
  const kills = m.stats.kills;
  LF.hurt(m, h, e, 99, { kind: 'true', trueDmg: true });
  ev = LF.rt(m).ev;
  const again = LF.hurt(m, h, e, 5, { kind: 'melee' });
  ok(!e.alive && m.stats.kills === kills + 1 && ev.some((x) => x.t === 'die' && x.uid === e.uid) && again === 0, 'a kill is the engine’s (stats counted, `die` emitted) and the dead cannot be struck again');
  LF.hurt(m, null, o, 99, { kind: 'true', trueDmg: true });
  const down = LF.rt(m).ev.some((x) => x.t === 'down' && x.uid === o.uid);
  ok(o.downed && o.hp === 0 && down && LF.hurt(m, null, o, 5, { kind: 'true', trueDmg: true }) === 0 && !m.over, 'a pilot at 0 goes down (`down` emitted) and cannot be struck again; the mission goes on while one stands');
  LF.hurt(m, null, h, 99, { kind: 'true', trueDmg: true });
  LF.step(m, []);
  ok(m.over && m.lost && !m.won, 'with no pilot standing the mission is lost by the engine’s flags');

  // the Proving Ground: parked vehicles, a free objective, nothing ends it
  const pg = mission('pair', 'swarm', (spec) => {
    spec.proving = true;
    spec.objective = { kind: 'free', text: 'Try everything.' };
    spec.clock = null;
    spec.spawns = [];
    spec.park = ['skiff', 'wing', 'crawler', 'diver', 'runner'];
    spec.parkAt = [1, 2, 11, 12, 13];
  });
  ok(pg.lf.proving === true && pg.clock === null && pg.vehicles.length === 5 && pg.vehicles.every((v, i) => v.owner === null && v.driver === null && v.lf && v.pos === [1, 2, 11, 12, 13][i] && Number.isFinite(v.lf.y)), 'the Proving Ground: five vehicles parked on their nodes with no owner, spec.proving kept on m.lf');
  for (const x of pg.heroes) LF.hurt(pg, null, x, 99, { kind: 'true', trueDmg: true });
  steps(pg, 400, []);
  ok(!pg.over && pg.heroes.every((x) => !x.downed && x.hp > 0) && wrong(pg) === null && pg.lf.warn.every((w) => /^verb:/.test(w)), 'the Proving Ground: the free objective stands a downed pilot back up and nothing ends the mission', `beat ${pg.round}, warn ${pg.lf.warn.join(' ') || 'empty'}`);
});

/* ───────────────────────────── 10b. the round, beside the engine's own ───────────────────────────── */
section('parity', () => {
  // With no foes and calm air nothing in a round reads the board, so the engine's own round (T.endHeroPhase on
  // the graph) and a beat on the land must leave the pilots the same: dice, track, states, vitality, the air.
  const s = sample('pair', 'swarm');
  const eng = T.startMission(newRun(SQUAD.pair, SEED), JSON.parse(J(s.spec)), s.archetype, s.tier, s.seed);
  const m = mission('pair', 'swarm');
  for (const x of [eng, m]) {
    for (const e of x.enemies) ((e.alive = false), (e.intent = null));
    x.spawns = [];
    const [h, o] = x.heroes;
    h.hp -= 9;
    o.hp -= 4;
    h.states.Shield = { v: 2, t: 2, all: false };
    h.states.Marked = { each: 1, t: 1, next: 2 };
    h.states.Empower = [{ n: 1, t: 2, uses: 1, kind: null }, { n: 2, uses: 1, kind: null }];
    h.states.Freecast = [{ n: 1, t: 1 }];
    h.states.Weak = { v: 1, t: 1 };
    h.states.Anchored = { t: 2 };
    h.states.HazardImmune = { t: 3 };
    h.states.Wound = { n: 2, owner: o.uid, kind: 'bleed', stay: 1, heal: 1 };
    h.states.Rewind = { cap: 3, hp: h.hp + 5 };
    o.states.Wound = { n: 1, owner: h.uid, kind: 'burn' };
    o.states.Hidden = { t: 2, canMove: false };
    x.air = { M: 2, C: 1, S: 0, T: 0, O: 2 };
    // a card on the track, so the slide is seen
    h.track.push({ card: h.cards[0], phase: 'cd', left: 2, cd: 0, note: 'cooling' });
  }
  const view = (x) => J([x.round, x.clock, x.air, x.heroes.map((h) => [h.hp, h.downed, h.states, h.held, h.heldDie, h.pool, h.temp, h.track, h.rollPick || null])]);
  const diffs = [];
  for (let r = 1; r <= 4; r++) {
    T.endHeroPhase(eng);
    steps(m, m.lf.beatTicks, []);
    if (view(eng) !== view(m)) diffs.push(`after round ${r}: engine ${view(eng)} | land ${view(m)}`);
  }
  ok(diffs.length === 0, 'four beats with no foes leave the pilots exactly as four of the engine’s own rounds do (dice, track, states, Wounds, Rewind, the air, the clock)', diffs[0] || `round ${m.round}, clock ${m.clock.value}, dice ${m.heroes.map((h) => h.held.join('')).join(' ')}`);
  ok(wrong(m) === null, 'and every tick’s invariants hold at the end', String(wrong(m) || ''));
});

/* ───────────────────────────── 10c. Fields and dusk ───────────────────────────── */
section('fields', () => {
  const m = mission('solo', 'swarm');
  const e = m.enemies.find((x) => x.type === 'biter');
  quiet(m, (x) => x === e);
  const h = m.heroes[0];
  const p8 = m.lf.site.pads[8];
  setAt(m, h, p8.x - 0.2, p8.z);
  setAt(m, e, p8.x + 0.12, p8.z);
  e.states = {};
  e.intent = { key: 'bite', target: h.uid, targetName: h.name, label: 'walks', dmg: 0, kind: 'melee', lf: { goalX: p8.x - 0.04, goalZ: p8.z, stop: 0, zone: null } };
  // a snare on the ground: springs on the first foe to cross its edge, once
  const f = LF.field(m, { on: 'enter', trips: 1, t: 3, owner: h.uid, side: 'hero', fx: [{ kw: 'strike', n: 2, t: 1 }, { kw: 'anchor', n: 0, t: 1 }] }, { x: p8.x, z: p8.z });
  const hp = e.hp;
  let sprung = -1;
  let dist = 0;
  for (let i = 0; i < 116 && sprung < 0; i++) {
    LF.step(m, []);
    if (e.hp < hp) ((sprung = i), (dist = Math.hypot(e.lf.x - p8.x, e.lf.z - p8.z)));
  }
  ok(sprung > 0 && hp - e.hp === 2 && T.isAnchored(e) && !m.fields.includes(f) && Math.abs(dist - 0.5 * K.SPACE) < 0.003, 'a Field `on enter` springs on the foe that crosses its edge, once, and is spent', `at ${(dist / K.SPACE).toFixed(2)} spaces from its centre: ${hp} -> ${e.hp}, Anchored`);
  const stopped = e.lf.x;
  steps(m, 20, []);
  ok(e.lf.x === stopped, 'an Anchored foe does not walk on');
  // a Field `on end` springs at the downbeat on whoever stands in it; one around a pilot follows the pilot
  delete e.states.Anchored;
  e.intent = null;
  const g = LF.field(m, { on: 'end', around: h.uid, radius: 1, t: 2, owner: h.uid, side: 'hero', fx: [{ kw: 'strike', n: 1, t: 1 }] }, null);
  setAt(m, h, e.lf.x - 0.06, e.lf.z);
  const hp2 = e.hp;
  let tickBad = false;
  while (m.round === 1) {
    LF.step(m, []);
    if (m.round === 1 && e.hp !== hp2) tickBad = true;
  }
  ok(!tickBad && hp2 - e.hp === 1 && m.fields.includes(g) && g.t === 1, 'a Field `on end` around a pilot springs at the downbeat, and ages a beat', `${hp2} -> ${e.hp}`);
  // dusk: a face placed now lands at the downbeat, after the foes
  const strikes = [];
  for (const id of h.cards) for (const fk of T.faceKeys(id)) if (T.CARD[id][fk] && T.CARD[id][fk].tgt === 'foe_melee' && T.CARD[id][fk].fx[0].v === 'strike') strikes.push([id, fk]);
  const [cid, fk] = strikes[0];
  e.hp = e.maxHp;
  e.states = {};
  e.intent = null;
  setAt(m, h, e.lf.x - 0.02, e.lf.z);
  m.dusk = [{ uid: h.uid, card: cid, face: fk, P: 0, E: 0, node: null, lf: { x: e.lf.x, z: e.lf.z, y: e.lf.y, target: e.uid, ally: null, choice: null } }];
  let early = false;
  let last = [];
  while (m.round === 2) {
    last = LF.step(m, []);
    if (m.round === 2 && e.hp !== e.maxHp) early = true;
  }
  const iDown = last.findIndex((x) => x.t === 'downbeat');
  const iHit = last.findIndex((x) => x.t === 'hit' && x.tgt === e.uid);
  ok(!early && e.hp < e.maxHp && m.dusk.length === 0 && iHit > iDown && iDown >= 0, 'a dusk face waits in m.dusk and lands at the downbeat through the verb registry', `${T.CARD[cid].name}: ${e.maxHp} -> ${e.hp}`);
});

/* ───────────────────────────── 11. the planted blow ───────────────────────────── */
section('foes', () => {
  const p8of = (m) => m.lf.site.pads[8];
  // a Stinger's shot: tracks its target, and the land stops it
  const shot = (mound) => {
    const m = mission('solo', 'swarm');
    quiet(m);
    const h = m.heroes[0];
    const p = p8of(m);
    setAt(m, h, p.x - 0.08, p.z);
    // a Stinger the engine makes, set on the land, its intent chosen by its policy
    const e = LF.place(m, T.spawnEnemy(m, 'stinger', m.tier, 8), p.x + 0.08, p.z, Math.PI);
    T.anchorEnt(m, e, 99); // it holds its ground, so the mound stays between them
    e.intent = LF.policyOf(m, e).choose(m, e);
    if (mound) LF.castLand(m, { cast: 'raise', x: p.x, z: p.z, r: 0.05, p: 1 });
    const hp = h.hp;
    let ev = [];
    let planted = null;
    while (m.round === 1 && !m.over) {
      // the pilot sidesteps after the plant: a shot along a line follows
      const side = m.lf.planted ? [{ t: 'move', uid: h.uid, x: 0, z: 1 }] : [];
      ev = LF.step(m, side);
      if (m.lf.planted && !planted) planted = m.lf.zones.find((z) => z.by === e.uid) || null;
    }
    return { lost: hp - h.hp, miss: ev.some((x) => x.t === 'miss'), dmg: T.enemyDmg(e, T.ENEMIES.stinger.abilities.sting), planted, sees: LF.sees(m, e, h), gap: LF.gap(e, h) };
  };
  const open = shot(false);
  const behind = shot(true);
  ok(open.lost === open.dmg && !open.miss && open.planted && open.planted.kind === 'band', 'a foe’s shot along a line tracks a pilot who sidesteps after the plant, and lands', `${open.lost} lost, in sight ${open.sees}, ${open.gap.toFixed(3)} apart`);
  ok(behind.lost === 0 && behind.miss && !behind.sees && behind.gap <= K.RANGE, 'the same shot misses a pilot behind a mound', `${behind.lost} lost`);
  // a Biter's bite: lands on the planted ground
  const bite = (leave) => {
    const m = mission('solo', 'swarm');
    const e = m.enemies.find((x) => x.type === 'biter');
    quiet(m, (x) => x === e);
    const h = m.heroes[0];
    const p = p8of(m);
    setAt(m, h, p.x - 0.03, p.z);
    setAt(m, e, p.x + 0.05, p.z);
    const hp = h.hp;
    let ev = [];
    let zone = null;
    let ex = null;
    let walked = 0;
    let after = 0;
    while (m.round === 1 && !m.over) {
      const cmds = m.lf.planted && leave ? [{ t: 'move', uid: h.uid, x: -1, z: 0 }] : [];
      const x = e.lf.x;
      ev = LF.step(m, cmds);
      if (!m.lf.planted) walked += Math.abs(e.lf.x - x);
      else if (m.round === 1) after += Math.abs(e.lf.x - x);
      if (m.lf.planted && !zone) {
        zone = m.lf.zones.find((z) => z.by === e.uid) || null;
        ex = { gap: LF.gap(e, h), bt: m.lf.bt, live: zone && zone.live };
      }
    }
    return { lost: hp - h.hp, miss: ev.some((x) => x.t === 'miss'), dmg: T.enemyDmg(e, T.ENEMIES.biter.abilities.bite), zone, ex, walked, after, m, e, h };
  };
  const stay = bite(false);
  const left = bite(true);
  ok(stay.zone && stay.zone.kind === 'disc' && stay.ex.live && stay.ex.bt === Math.round(K.PLANT_AT * 180) && stay.ex.gap <= K.MELEE, 'a Biter closes during the move window and plants a disc at PLANT_AT of the beat', `planted at tick ${stay.ex.bt}, ${stay.ex.gap.toFixed(4)} from the pilot`);
  ok(stay.walked > 0.03 && stay.after === 0, 'a foe moves only before it plants', `${stay.walked.toFixed(4)} then ${stay.after}`);
  ok(stay.lost === stay.dmg && !stay.miss, 'the bite lands on a pilot still standing in the planted zone', `${stay.lost} lost`);
  ok(left.lost === 0 && left.miss, 'and misses a pilot who left it', `${left.lost} lost`);
  ok(stay.m.round === 2 && stay.e.intent && stay.e.intent.lf.zone === null && stay.m.lf.zones.length === 0 && !stay.m.lf.planted, 'the next beat begins with new intents and no zones');
  // a foe's speed: n spaces over the move window
  const m = mission('solo', 'swarm');
  const e = m.enemies.find((x) => x.type === 'biter');
  quiet(m, (x) => x === e);
  const h = m.heroes[0];
  const p = p8of(m);
  setAt(m, h, p.x - 0.14, p.z);
  setAt(m, e, p.x + 0.14, p.z);
  const x0 = e.lf.x;
  let first = -1;
  let last = -1;
  while (m.round === 1) {
    const x = e.lf.x;
    LF.step(m, []);
    if (e.lf.x !== x) (first < 0 && (first = m.lf.bt - 1), (last = m.lf.bt - 1));
  }
  ok(Math.abs(x0 - e.lf.x - e.speed * K.SPACE) < 0.004 && first === Math.round(K.MOVE_FROM * 180) && last === Math.round(K.PLANT_AT * 180) - 1, `a foe of speed ${e.speed} walks ${e.speed} spaces a beat, between MOVE_FROM and PLANT_AT`, `${(x0 - e.lf.x).toFixed(4)} in ticks ${first}..${last}`);
});

/* ───────────────────────────── 12. playing things ───────────────────────────── */
section('play', () => {
  const m = mission('pair', 'swarm');
  const e = m.enemies.find((x) => x.type === 'biter');
  const far = m.enemies.find((x) => x.type === 'stinger');
  quiet(m, (x) => x === e || x === far);
  e.intent = far.intent = null;
  const [h, o] = m.heroes;
  const p8 = m.lf.site.pads[8];
  setAt(m, h, p8.x, p8.z);
  setAt(m, o, p8.x - 0.02, p8.z + 0.02);
  setAt(m, e, p8.x + 0.025, p8.z);
  setAt(m, far, p8.x + 0.2, p8.z);
  h.lf.yaw = 0;
  // every basic action resolves and can be asked about
  const flows = {};
  for (const b of T.BASIC) {
    const a = LF.aim(m, h.uid, { t: 'basic', key: b.id }, { x: e.lf.x, z: e.lf.z });
    flows[b.id] = b.tgt + (a.ok ? '' : '!' + a.why);
  }
  ok(T.BASIC.length === 12 && T.BASIC.every((b) => flows[b.id] === b.tgt), 'LF.aim resolves all twelve basic actions at a foe beside the pilot', Object.values(flows).join(' '));
  let a = LF.aim(m, h.uid, { t: 'basic', key: 'strike' }, { x: e.lf.x, z: e.lf.z });
  ok(a.ok && a.target === e.uid && a.reach === K.MELEE, 'foe_melee: the foe within MELEE beyond the two radii', `gap ${LF.gap(h, e).toFixed(4)}`);
  a = LF.aim(m, h.uid, { t: 'basic', key: 'strike' }, { x: far.lf.x, z: far.lf.z });
  ok(a.ok && a.target === e.uid, 'a cursor on the ground far away falls back to the nearest foe in reach in front of the pilot');
  a = LF.aim(m, h.uid, { t: 'basic', key: 'strike' }, { x: far.lf.x, z: far.lf.z, target: far.uid });
  ok(!a.ok && a.why === 'out of reach', 'a foe named as the target and out of reach is refused, not swapped for another', a.why);
  a = LF.aim(m, h.uid, { t: 'basic', key: 'strike' }, { target: 987654 });
  ok(!a.ok && a.why === 'no such target', 'a target that is no foe is refused', a.why);
  {
    const was = J(m);
    const r = LF.exec(m, { t: 'basic', uid: h.uid, key: 'strike', target: far.uid });
    LF.rt(m).ev.length = 0;
    ok(!r.ok && J(m) === was, 'and the play is refused with nothing paid and nobody hit', r.why);
  }
  setAt(m, e, p8.x + 0.1, p8.z);
  a = LF.aim(m, h.uid, { t: 'basic', key: 'strike' }, {});
  ok(!a.ok && a.why === 'out of reach', 'with no foe in reach the aim is refused with a reason', a.why);
  a = LF.aim(m, h.uid, { t: 'basic', key: 'arc_C' }, { x: far.lf.x, z: far.lf.z });
  ok(a.ok && a.target === far.uid && a.reach === 3 * K.SPACE, 'foe_r3: 3 spaces of land', `gap ${LF.gap(h, far).toFixed(3)}`);
  far.states.Hidden = { t: 3, canMove: true };
  setAt(m, e, h.lf.x - 0.3, h.lf.z); // out of every reach
  a = LF.aim(m, h.uid, { t: 'basic', key: 'arc_C' }, { x: far.lf.x, z: far.lf.z });
  far.states.Located = { t: 2 };
  const a2 = LF.aim(m, h.uid, { t: 'basic', key: 'arc_C' }, { x: far.lf.x, z: far.lf.z });
  ok(!a.ok && a.why === 'hidden' && a2.ok && a2.target === far.uid, 'a Hidden foe cannot be picked unless Located');
  delete far.states.Hidden;
  delete far.states.Located;
  a = LF.aim(m, h.uid, { t: 'basic', key: 'scramble_S' }, { x: h.lf.x + 0.5, z: h.lf.z });
  const mvFx = T.BASIC_BY.scramble_S.fx.find((x) => x.v === 'move');
  const mv = { n: typeof mvFx.n === 'function' ? mvFx.n(0, 0) : mvFx.n };
  ok(a.ok && Math.abs(a.x - h.lf.x - mv.n * K.SPACE) < 1e-9 && a.reach === mv.n * K.SPACE, 'node_move: a ground point past the reach is brought back to it', `${((a.x - h.lf.x) / K.SPACE).toFixed(2)} spaces`);
  a = LF.aim(m, h.uid, { t: 'basic', key: 'lend' }, {});
  ok(a.ok && a.ally === o.uid, 'ally_adj: the ally within touch');
  // a los flow needs sight
  const los = { tgt: 'foe_los', fxs: [], P: 0, E: 0 };
  a = LF.aim(m, h.uid, los, { x: far.lf.x, z: far.lf.z });
  LF.castLand(m, { cast: 'raise', x: p8.x + 0.1, z: p8.z, r: 0.05, p: 1 });
  settleLand(m);
  const b = LF.aim(m, h.uid, los, { x: far.lf.x, z: far.lf.z });
  ok(a.ok && a.target === far.uid && a.reach === K.RANGE && !b.ok && b.why === 'no line of sight', 'foe_los: within RANGE with a clear line; a mound in the way refuses it', b.why);

  // Strike: the cost is the engine's, the damage T.damage's, through the verb registry
  setAt(m, h, p8.x - 0.1, p8.z - 0.1);
  setAt(m, e, h.lf.x + 0.02, h.lf.z);
  h.temp = ['AP', 'AP', 'AP', 'AP'];
  const ap = T.apValue(h);
  const hp = e.hp;
  const before = J(h.track);
  let ev = LF.step(m, [{ t: 'basic', uid: h.uid, key: 'strike', tx: e.lf.x, tz: e.lf.z }]);
  ok(T.apValue(h) === ap - T.BASIC_BY.strike.ap && e.hp < hp && ev.some((x) => x.t === 'play' && x.kind === 'basic' && x.name === 'Strike') && ev.some((x) => x.t === 'hit' && x.tgt === e.uid) && J(h.track) === before, 'a basic Strike: 2 AP by the engine’s pay, a `play` and a `hit`, nothing on the track', `${hp} -> ${e.hp}`);
  // Shove: through LF.shoveUnit
  e.hp = e.maxHp;
  const ex = e.lf.x;
  h.temp = ['AP', 'AP'];
  LF.step(m, [{ t: 'basic', uid: h.uid, key: 'shove', target: e.uid }]);
  steps(m, K.SHOVE_TICKS + 1, []);
  ok(e.lf.x - ex > K.SPACE, 'a basic Shove pushes the foe away over the land', (e.lf.x - ex).toFixed(4));
  // Brace: the engine's Shield
  h.temp = ['AP'];
  LF.step(m, [{ t: 'basic', uid: h.uid, key: 'brace' }]);
  ok(h.states.Shield || h.states.Preempt, 'a basic Brace shields the pilot through the engine', J(h.states.Shield || h.states.Preempt));
  // a trait face: the gate and the track are the engine's
  h.temp = [];
  const faces = [];
  for (const id of h.cards) for (const fk of T.faceKeys(id)) if (T.CARD[id][fk] && T.CARD[id][fk].fx.some((x) => x.v === 'strike') && ['foe_melee', 'foe_r2', 'foe_r3', 'foe_los'].includes(T.CARD[id][fk].tgt)) faces.push([id, fk]);
  const [cid, fk] = faces.find(([id, k]) => !T.isEthFace(k)) || faces[0];
  const face = T.CARD[cid][fk];
  const elt = face.elt || T.CARD[cid].el;
  h.temp = Array(face.ap).fill('AP').concat(Array(face.el || 0).fill(elt));
  setAt(m, e, h.lf.x + 0.02, h.lf.z);
  e.hp = e.maxHp;
  const cmd = { t: 'face', uid: h.uid, card: cid, face: fk, target: e.uid, tx: e.lf.x, tz: e.lf.z };
  const can = LF.can(m, cmd);
  ev = LF.step(m, [cmd]);
  const onTrack = h.track.some((t) => t.card === cid);
  ok(can.ok && ev.some((x) => x.t === 'play' && x.card === cid && x.face === fk) && e.hp < e.maxHp && onTrack === (face.cd > 0 || face.dur > 0) && h.temp.length === 0, `a trait face (${T.CARD[cid].name}: ${face.n}) is paid for, struck with and sent to the track by the engine`, `${e.maxHp} -> ${e.hp}, cooldown ${face.cd}`);
  const again = LF.can(m, cmd);
  ok(onTrack ? !again.ok && again.why === 'on track' : true, 'and cannot be played again while it is on the track', again.why);
  // an Ethereal face not awake, a face not in the kit, a face that cannot be paid for
  const asleep = h.cards.find((id) => T.CARD[id].E && T.heroE(h, id) < T.RULES.ETHEREAL_MIN_E);
  const r1 = asleep ? LF.can(m, { t: 'face', uid: h.uid, card: asleep, face: 'E' }) : { ok: false, why: 'needs E 1' };
  const other = Object.keys(T.CARD).find((id) => !h.cards.includes(id) && T.CARD[id].P);
  const r2 = LF.can(m, { t: 'face', uid: h.uid, card: other, face: 'P' });
  const dear = h.cards.find((id) => T.inHand(h, id) && T.CARD[id].P && T.CARD[id].P.ap > 0);
  const hold = [h.held, h.heldDie, h.pool];
  h.pool += h.held.length;
  h.held = [];
  h.heldDie = [];
  const r3 = LF.can(m, { t: 'face', uid: h.uid, card: dear, face: 'P' });
  [h.held, h.heldDie, h.pool] = hold;
  ok(/^needs E/.test(r1.why) && r2.why === 'not in your kit' && r3.why === 'cannot pay', 'the gate is the engine’s: not awake, not in the kit, cannot pay', [r1.why, r2.why, r3.why].join(' | '));
  // a verb that is not built is skipped with a warning
  const w0 = m.lf.warn.length;
  h.temp = ['AP', 'AP'];
  const sp = LF.exec(m, { t: 'basic', uid: h.uid, key: 'spot', target: e.uid });
  const known = !!LF.verb('mark');
  ok(sp.ok && (known ? m.lf.warn.length === w0 : m.lf.warn.includes('verb:mark')), 'a verb that is not built yet is skipped and named once in m.lf.warn, never thrown', known ? 'mark is built' : m.lf.warn.join(' '));
  // LF.Shaper.mark is called after each effect when it exists
  const had = LF.Shaper;
  const marks = [];
  LF.Shaper = Object.assign({}, had || {}, { mark: (ctx, fx) => marks.push(fx.v) });
  h.temp = ['AP', 'AP'];
  LF.exec(m, { t: 'basic', uid: h.uid, key: 'strike', target: e.uid });
  if (had) LF.Shaper = had;
  else delete LF.Shaper;
  ok(J(marks) === J(['strike']), 'LF.Shaper.mark(ctx, fx) is called after each effect when it is defined', marks.join(' '));
});

/* ───────────────────────────── 13. commands that are refused ───────────────────────────── */
section('refusals', () => {
  const m = mission('pair', 'swarm');
  const [h, o] = m.heroes;
  LF.step(m, []);
  const cases = [
    ['not a command', null],
    ['unknown command', { t: 'fly', uid: h.uid }],
    ['unknown pilot', { t: 'move', uid: 999, x: 1, z: 0 }],
    ['move without a direction', { t: 'move', uid: h.uid, x: NaN, z: 0 }],
    ['look without a direction', { t: 'look', uid: h.uid }],
    ['dash without a direction', { t: 'dash', uid: h.uid, x: 0, z: 0 }],
    ['interact with nothing near', { t: 'interact', uid: h.uid }],
    ['rally with no one down', { t: 'rally', uid: h.uid }],
    ['pick a die the pilot has not', { t: 'pick', uid: h.uid, el: 'plain' }],
    ['an unknown dice action', { t: 'channel', uid: h.uid, key: 'melt' }],
    ['spend dice that are not there as AP', { t: 'channel', uid: h.uid, key: 'asAP', idx: [97, 98] }],
    ['dump a die that is not there', { t: 'channel', uid: h.uid, key: 'dump', i: 40 }],
    ['a reroll no face granted', { t: 'channel', uid: h.uid, key: 'reroll', idx: [0] }],
    ['a face that does not exist', { t: 'face', uid: h.uid, card: 'no-such-card', face: 'P' }],
    ['a basic that does not exist', { t: 'basic', uid: h.uid, key: 'no-such-basic' }],
    ['a Strike with no foe in reach', { t: 'basic', uid: h.uid, key: 'strike' }],
    ['gear the pilot has not', { t: 'gear', uid: h.uid, gear: 7, i: 0 }],
    ['a vehicle card on foot', { t: 'vcard', uid: h.uid, i: 0 }],
    ['shape', { t: 'shape', uid: h.uid, cast: 'raise', tx: 0.5, tz: 0.5 }],
    ['board', { t: 'board', uid: h.uid, vid: 1 }],
    ['leave', { t: 'leave', uid: h.uid }],
    ['drive', { t: 'drive', uid: h.uid, x: 1, z: 0 }],
  ];
  // and with no AP at all: a Dash
  const spent = JSON.parse(J(m));
  LF.attach(spent);
  const sh = spent.heroes[0];
  while (sh.held.length) LF.exec(spent, { t: 'channel', uid: sh.uid, key: 'dump', i: 0 });
  const dry = J(spent);
  const dr = LF.can(spent, { t: 'dash', uid: sh.uid, x: 1, z: 0 });
  const de = LF.step(spent, [{ t: 'dash', uid: sh.uid, x: 1, z: 0 }]);
  ok(sh.pool === 15 && !dr.ok && /AP/.test(dr.why) && de.some((e) => e.t === 'no' && e.uid === sh.uid && e.why === dr.why) && sh.lf.act === null, 'a Dash with no AP is refused with the reason (after every die was dumped, the pool is 15)', dr.why);
  void dry;
  const bad = [];
  const whys = [];
  for (const [name, c] of cases) {
    const before = J(m);
    const can = LF.can(m, c);
    const did = LF.exec(m, c);
    const ev = LF.rt(m).ev.filter((e) => e.t === 'no');
    const said = ev[ev.length - 1];
    if (can.ok || did.ok || typeof can.why !== 'string' || !can.why || !said || said.why !== can.why || J(m) !== before) bad.push(name + (can.ok ? ' (allowed)' : J(m) !== before ? ' (changed the mission)' : ' (no reason)'));
    whys.push(can.why);
    LF.rt(m).ev.length = 0;
  }
  ok(bad.length === 0, `every refused command (${cases.length} of them) gives a reason, emits \`no\`, and changes nothing`, bad.join('; ') || [...new Set(whys)].join(' | '));
  const built = (ns) => !!LF[ns];
  ok(
    ['shape', 'board', 'leave', 'drive'].every((t) => {
      const r = LF.can(m, cases.find((c) => c[0] === t)[1]);
      return built(t === 'shape' ? 'Shaper' : 'Vehicles') ? !r.ok : r.why === 'not built';
    }),
    'shape, board, leave and drive are refused with "not built" until their files exist',
    `Shaper ${built('Shaper') ? 'loaded' : 'absent'}, Vehicles ${built('Vehicles') ? 'loaded' : 'absent'}`,
  );
  // what is allowed is done
  const picks = T.diceSet(h).filter((k) => k !== 'plain');
  const pk = picks.length ? LF.exec(m, { t: 'pick', uid: h.uid, el: picks[0] }) : { ok: true };
  ok(pk.ok && (!picks.length || J(h.rollPick) === J([picks[0]])), 'pick sets the element die of the next roll through the engine', picks[0] || 'no element dice');
  const held = h.held.length;
  const dmp = LF.exec(m, { t: 'channel', uid: h.uid, key: 'dump', i: 0 });
  ok(dmp.ok && h.held.length === held - 1 && h.pool + h.held.length === 15, 'channel dump returns a banked die to the pool');
  LF.exec(m, { t: 'look', uid: o.uid, yaw: 1.5 });
  LF.exec(m, { t: 'move', uid: o.uid, x: 3, z: 4 });
  ok(o.lf.yaw === 1.5 && Math.abs(Math.hypot(o.lf.vx, o.lf.vz) - 1) < 1e-12, 'look sets the facing; a move longer than 1 is brought back to 1');
  m.over = true;
  const late = LF.can(m, { t: 'move', uid: h.uid, x: 1, z: 0 });
  ok(!late.ok && late.why === 'the mission is over' && LF.step(m, []).length === 0, 'once the mission is over every command is refused and a step does nothing');
});

/* ───────────────────────────── 14. every sample starts, steps and copies ───────────────────────────── */
section('every sample', () => {
  const index = fs.readdirSync(SAMPLES).filter((f) => /^spec\.(solo|pair)\.\w+\.json$/.test(f));
  const archs = [...new Set(index.map((f) => f.split('.')[2]))];
  ok(archs.length === 9 && index.length === 18, 'the samples hold nine archetypes, solo and pair', archs.join(' '));
  for (const f of index) {
    const [, who, arch] = f.split('.');
    let line = '';
    let good = false;
    try {
      const m = mission(who, arch);
      let bad = wrong(m);
      for (let i = 0; i < 400; i++) {
        LF.step(m, []);
        if (!bad) bad = wrong(m) && `tick ${i + 1}: ${wrong(m)}`;
      }
      T.clone(m);
      const c = copy(m);
      steps(m, 100, []);
      steps(c, 100, []);
      const same = J(m) === J(c);
      const strange = m.lf.warn.filter((w) => !/^(verb|policy|objective):/.test(w));
      good = !bad && same && strange.length === 0;
      line = bad || (!same ? 'the copy diverged' : `beat ${m.round}${m.over ? (m.won ? ', won' : ', lost') : ''}; not built: ${m.lf.warn.join(' ') || 'nothing'}`);
    } catch (err) {
      line = 'threw: ' + (err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err);
    }
    ok(good, `${who} ${arch}: starts, steps 400 ticks with idle pilots, copies at tick 400 and carries on the same for 100 more`, line);
  }
});

/* ───────────────────────────── 15. speed ───────────────────────────── */
section('speed', () => {
  // ten beats of the pair Swarm with the scripted player (a new mission when one ends), the stepping alone timed
  let ticks = 0;
  let ms = 0;
  let missions = 0;
  while (ticks < 1800) {
    const m = mission('pair', 'swarm');
    const script = player(false);
    missions++;
    while (!m.over && ticks < 1800) {
      const cmds = script(m);
      const t0 = process.hrtime.bigint();
      LF.step(m, cmds);
      ms += Number(process.hrtime.bigint() - t0) / 1e6;
      ticks++;
    }
  }
  ok(ms < 3000, '1,800 ticks of the pair Swarm (ten beats) step in under 3 seconds', `${ms.toFixed(0)} ms over ${missions} missions`);
  // and with the land moving: 256 casts in the log
  const m = mission('pair', 'swarm');
  quiet(m);
  const rnd = lcg(3);
  for (let i = 0; i < 40; i++) LF.castLand(m, { cast: ['raise', 'blast', 'rift'][i % 3], x: 0.3 + rnd() * 0.4, z: 0.35 + rnd() * 0.3, r: 0.02 + rnd() * 0.03, p: rnd() });
  const t0 = process.hrtime.bigint();
  steps(m, 180, [{ t: 'move', uid: m.heroes[0].uid, x: 1, z: 0 }]);
  const landMs = Number(process.hrtime.bigint() - t0) / 1e6;
  ok(landMs < 3000 && wrong(m) === null, 'a beat with 40 casts in the land (all bodies re-settled while it moves) steps in under 3 seconds', `${landMs.toFixed(0)} ms`);
});

/* ───────────────────────────── 15b. what the review found ─────────────────────────────
 * One assertion or two for each defect the review of the core fixed, so that none comes back. */
section('review', () => {
  const scene = () => {
    const m = mission('pair', 'swarm');
    const e = m.enemies.find((x) => x.type === 'biter');
    quiet(m, (x) => x === e);
    e.intent = null;
    const [h, o] = m.heroes;
    const p8 = m.lf.site.pads[8];
    setAt(m, h, p8.x, p8.z);
    setAt(m, o, p8.x - 0.03, p8.z + 0.03);
    setAt(m, e, p8.x + 0.025, p8.z);
    return { m, e, h, o, p8 };
  };
  // names that every object has are not names of commands, cards, faces, actions, gear or registry entries
  {
    const { m, h } = scene();
    const card = h.cards[0];
    const cmds = [
      { t: 'constructor', uid: h.uid },
      { t: '__proto__', uid: h.uid },
      { t: 'toString', uid: h.uid },
      { t: 'face', uid: h.uid, card: 'constructor', face: 'P' },
      { t: 'face', uid: h.uid, card: 'toString', face: 'E' },
      { t: 'face', uid: h.uid, card, face: 'n' },
      { t: 'face', uid: h.uid, card, face: 'name' },
      { t: 'face', uid: h.uid, card, face: 'constructor' },
      { t: 'basic', uid: h.uid, key: 'constructor' },
      { t: 'basic', uid: h.uid, key: 'hasOwnProperty' },
      { t: 'gear', uid: h.uid, gear: 'constructor', i: 0 },
      { t: 'gear', uid: h.uid, gear: 0, i: 'toString' },
      { t: 'vcard', uid: h.uid, i: 'constructor' },
      { t: 'channel', uid: h.uid, key: 'constructor' },
      { t: 'interact', uid: h.uid, prop: 'constructor' },
      null,
      7,
      'move',
      { t: {}, uid: {} },
      { t: 'move', uid: 'constructor', x: 1, z: 0 },
    ];
    const was = J(m);
    let bad = null;
    for (const c of cmds) {
      let r;
      try {
        const can = LF.can(m, c);
        r = LF.exec(m, c);
        if (can.ok || r.ok || typeof r.why !== 'string') bad = bad || `${J(c)} was not refused with a reason`;
      } catch (err) {
        bad = bad || `${J(c)} threw ${err.message}`;
      }
    }
    const nos = LF.rt(m).ev.filter((x) => x.t === 'no');
    LF.rt(m).ev.length = 0;
    ok(bad === null && J(m) === was, 'a command, card, face, action or gear named like a method of every object is refused and changes nothing', bad || `${cmds.length} commands`);
    ok(nos.length === cmds.length && nos.every((x) => (x.uid === null || typeof x.uid === 'number') && (x.cmd === null || typeof x.cmd === 'string')), 'and each refusal is an event whose uid and cmd are a number and a name, or null', J(nos.slice(-4)));
    ok(
      ['constructor', 'toString', '__proto__', 'hasOwnProperty'].every((k) => LF.verb(k) === null && LF.policy(k) === null && LF.objective(k) === null && LF.vehicleKind(k) === null && LF.screen(k) === null),
      'no registry answers to such a name',
    );
  }
  // a direction that cannot be measured costs nothing; one too long to measure is still a direction
  {
    const { m, h } = scene();
    steps(m, Math.ceil(K.MOVE_FROM * m.lf.beatTicks) + 1, []);
    const was = J(m);
    const r1 = LF.exec(m, { t: 'dash', uid: h.uid, x: NaN, z: 1 });
    const r2 = LF.exec(m, { t: 'dash', uid: h.uid, x: 0, z: 0 });
    LF.rt(m).ev.length = 0;
    const same = J(m) === was;
    LF.exec(m, { t: 'move', uid: h.uid, x: 1e308, z: 1e308 });
    const v = Math.hypot(h.lf.vx, h.lf.vz);
    const vx = h.lf.vx;
    const r3 = LF.exec(m, { t: 'move', uid: h.uid, x: NaN, z: -Infinity });
    LF.exec(m, { t: 'move', uid: h.uid, x: 0, z: 0 });
    ok(!r1.ok && !r2.ok && same && Math.abs(v - 1) < 1e-9 && !r3.ok && vx > 0.7 && h.lf.vx === 0 && h.lf.vz === 0, 'a Dash with no direction is refused unpaid; a wish too long to measure is a full-speed one; a wish that is no number is refused', `${r1.why}; ${r3.why}; |v| ${v}`);
  }
  // a shove is walked in strides: a ridge thinner than one tick's push still stops it
  {
    const { m, e, h, p8 } = scene();
    const c = p8.x + 0.05;
    // two trenches side by side leave a ridge between them, 3 m high and steeper than a body can be shoved up
    LF.castLand(m, { cast: 'rift', x: c - 0.016, z: p8.z, r: 0.03, p: 1, dx: 0, dy: 0, dz: 1 });
    LF.castLand(m, { cast: 'rift', x: c + 0.016, z: p8.z, r: 0.03, p: 1, dx: 0, dy: 0, dz: 1 });
    settleLand(m);
    const ridge = LF.ground(m, c, p8.z, null);
    setAt(m, e, c - 0.016, p8.z);
    const y0 = e.lf.y;
    // 3 spaces from the floor of the first trench at the ridge: 0.04 a tick, the ridge is 0.03 from floor to floor
    const got = LF.shoveUnit(m, e, 1, 0, 2, h);
    let bad = null;
    for (let i = 0; i < K.SHOVE_TICKS + 2; i++) {
      LF.step(m, []);
      bad = bad || wrong(m);
    }
    ok(got === 3 && ridge - y0 > 0.02 && e.lf.x < c && e.lf.act === null && bad === null, 'a shove at a steep ridge thinner than one tick of the push is stopped by it, not carried through', bad || `ridge ${((ridge - y0) * 100).toFixed(1)} m over the trench floor; the foe went ${(e.lf.x - (c - 0.016)).toFixed(4)} of ${(got * K.SPACE).toFixed(2)}`);
  }
  // a shove under way ends when its unit is held
  {
    const { m, e, h } = scene();
    LF.shoveUnit(m, e, 1, 0, 3, h);
    steps(m, 2, []);
    const x = e.lf.x;
    T.anchorEnt(m, e, 2, true);
    steps(m, 3, []);
    ok(e.lf.x === x && e.lf.act === null, 'a unit Anchored while it is being shoved stops where it is', `${(e.lf.x - x).toFixed(5)} further`);
  }
  // the dead strike nobody, and a pilot outside time takes nothing of a blow
  {
    const { m, e, h } = scene();
    e.alive = false;
    h.states.Thorns = { next: 2, push: 1, t: 2 };
    const hp = h.hp;
    const dealt = LF.hurt(m, e, h, 5, { kind: 'melee' });
    ok(dealt === 0 && h.hp === hp && e.lf.act === null && h.states.Thorns.push === 1, 'a foe that has died lands no blow (and springs no Thorns)');
    e.alive = true;
    delete h.states.Thorns;
    h.states.Stasis = { t: 1 };
    const ab = { n: 'Test', kind: 'melee', dmg: 3, push: 2, anchor: 2, weaken: 1 };
    const x = h.lf.x;
    LF.Foes.hit(m, e, ab, h);
    steps(m, K.SHOVE_TICKS + 1, []);
    ok(h.hp === hp && h.lf.x === x && !h.states.Anchored && !h.states.Weak, 'a pilot in Stasis takes no damage, push, Anchor or Weaken from a foe\'s blow');
  }
  // an Interact that comes to nothing says so: nothing paid, the channel closed with done false, then a `no`
  {
    let will = false;
    LF.objective('check-review', {
      setup() {},
      tick() {},
      downbeat() {},
      check() {},
      usable: (m, h, prop) => prop.kind === 'beacon',
      interact: () => will,
      hud: () => [],
    });
    const m = mission('pair', 'swarm', (spec) => {
      spec.objective = { kind: 'check-review', node: spec.objective.node, need: 1, done: 0, text: 'Work the beacon' };
    });
    quiet(m);
    const h = m.heroes[0];
    const b = m.lf.site.props.find((p) => p.kind === 'beacon');
    setAt(m, h, b.x + 0.01, b.z);
    const closing = (ev) => ev.filter((e) => e.t === 'channel' && !e.on).map((e) => e.done);
    const ap = T.apValue(h);
    let r = LF.exec(m, { t: 'interact', uid: h.uid });
    let ev = steps(m, K.INTERACT_TICKS + 1, []);
    const turnedDown = r.ok && J(closing(ev)) === '[false]' && ev.some((e) => e.t === 'no' && e.cmd === 'interact') && T.apValue(h) === ap && h.lf.act === null;
    // and one whose cost is gone by the time it completes
    will = true;
    r = LF.exec(m, { t: 'interact', uid: h.uid });
    while (h.held.length) T.dump(m, h, 0);
    ev = steps(m, K.INTERACT_TICKS + 1, []);
    ok(turnedDown && r.ok && J(closing(ev)) === '[false]' && ev.some((e) => e.t === 'no' && e.cmd === 'interact') && !ev.some((e) => e.t === 'prop') && h.pool === T.RULES.POOL, 'an Interact the objective turns down, or that can no longer be paid for, closes its channel with done false and a `no`', `AP ${ap}`);
  }
  // a rider's hull is hit once, and said once
  {
    const m = mission('pair', 'crossing');
    const rider = m.heroes.find((x) => x.ride != null);
    const v = rider ? T.vehicleOf(m, rider) : null;
    const e = m.enemies.find((x) => x.alive);
    const hull = v ? v.hull : 0;
    LF.rt(m).ev.length = 0;
    if (rider) LF.hurt(m, e, rider, 2, { kind: 'melee' });
    const said = LF.rt(m).ev.filter((x) => x.t === 'fx' && x.fx.t === 'hull');
    ok(rider && v && hull - v.hull > 0 && said.length === 1 && said[0].fx.amount === hull - v.hull, 'a blow on a rider takes the hull down once and says so once', v ? `hull ${hull} -> ${v.hull}, ${said.length} event` : 'no rider in the Crossing sample');
  }
  // won and lost on the same tick is won, said once
  {
    const { m } = scene();
    m.won = true;
    for (const h of m.heroes) ((h.hp = 0), (h.downed = true));
    const ev = LF.step(m, []);
    ok(m.over && m.won && !m.lost && ev.filter((x) => x.t === 'win').length === 1 && !ev.some((x) => x.t === 'lose'), 'the last pilot falling on the tick the mission is won: it is won, with one `win` event and no `lose`');
    const n = m.lf.casts.length;
    const tick = m.lf.tick;
    const rec = LF.castLand(m, { cast: 'raise', x: 0.5, z: 0.5 });
    LF.step(m, [{ t: 'move', uid: m.heroes[0].uid, x: 1, z: 0 }]);
    ok(rec === null && m.lf.casts.length === n && m.lf.tick === tick, 'a mission that is over takes no cast and no tick');
  }
  // a copy of a mission shares the land's world with it (nobody writes to one), so attaching a copy is cheap
  {
    const m = mission('pair', 'swarm');
    const other = mission('pair', 'vault');
    const w = LF.rt(m).world;
    const again = copy(m);
    const shared = LF.rt(again).world;
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < 20; i++) LF.attach(again);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const back = copy(other);
    const fresh = LF.Site.world(m.lf.site);
    const third = copy(m);
    ok(
      LF.rt(again).world === shared && LF.rt(back).world !== shared && LF.rt(back).world.H0.some((v, i) => v !== w.H0[i]) && LF.rt(third).world.H0.every((v, i) => v === fresh.H0[i]) && LF.rt(third).world.bands.every((b, j) => b.every((v, i) => v === fresh.bands[j][i])),
      'copies of a mission share one world; another site gets its own; coming back to the first gives its land again, number for number',
    );
    ok(ms < 400, 'so twenty attaches of a copy take well under half a second', `${ms.toFixed(0)} ms`);
  }
  // every kind of cast, straight down under a unit: it is never left inside the land, and ends on a floor
  {
    const base = scene();
    quiet(base.m);
    let bad = null;
    let n = 0;
    let deepest = 0;
    for (const sp of TL.SPELLS) {
      for (const p of [0.5, 0.92]) {
        const m = copy(base.m);
        const u = m.heroes[0];
        const y0 = u.lf.y;
        const set = LF.rt(m).set;
        LF.castLand(m, { cast: sp.id, x: u.lf.x, z: u.lf.z, r: 0.0566, p, dx: 0, dy: -1, dz: 0 });
        let falls = 0;
        for (let i = 0; i < 700 && !bad && (LF.rt(m).live || u.lf.fall); i++) {
          LF.step(m, []);
          if (u.lf.fall) falls++;
          else if (set.field(u.lf.x, u.lf.y + K.FLOOR, u.lf.z) < 0) bad = `${sp.id} p ${p}: tick ${i + 1}: buried at ${u.lf.y.toFixed(5)}`;
          else if (set.field(u.lf.x, u.lf.y - K.FLOOR, u.lf.z) >= 0) bad = `${sp.id} p ${p}: tick ${i + 1}: over nothing at ${u.lf.y.toFixed(5)}`;
          if (falls > 400) bad = `${sp.id} p ${p}: falling for ever`;
        }
        const g1 = LF.ground(m, u.lf.x, u.lf.z, u.lf.y);
        if (!bad && (u.lf.fall || Math.abs(g1 - u.lf.y) > 1e-6 || Math.abs(LF.ground(m, u.lf.x, u.lf.z, g1) - g1) > 1e-6)) bad = `${sp.id} p ${p}: ends at ${u.lf.y} with the ground at ${g1}`;
        if (!bad) bad = wrong(m);
        deepest = Math.max(deepest, y0 - u.lf.y);
        n++;
      }
    }
    ok(bad === null, 'each of the nine casts, straight down under a pilot, leaves it on a floor every tick: never inside the land, never over nothing', bad || `${n} casts; the deepest took it ${(deepest * 100).toFixed(1)} m down`);
    // a shaft bored to bedrock with a pilot at the bottom, then ground raised in the shaft: the pilot comes up
    // with it. At every pad of the site: whether the old sliver of air at bedrock held it down hung on a hair.
    bad = null;
    let least = 1;
    const pads = Object.values(base.m.lf.site.pads);
    for (const p of pads) {
      const m = copy(base.m);
      const u = m.heroes[0];
      const set = LF.rt(m).set;
      setAt(m, u, p.x, p.z);
      LF.castLand(m, { cast: 'bore', x: u.lf.x, z: u.lf.z, r: 0.0566, p: 0.92, dx: 0, dy: -1, dz: 0 });
      for (let i = 0; i < 700 && (LF.rt(m).live || u.lf.fall); i++) LF.step(m, []);
      const floor = u.lf.y;
      LF.castLand(m, { cast: 'raise', x: u.lf.x, z: u.lf.z, r: 0.06, p: 1 });
      for (let i = 0; i < 700 && !bad && (LF.rt(m).live || u.lf.fall); i++) {
        LF.step(m, []);
        if (!u.lf.fall && set.field(u.lf.x, u.lf.y + K.FLOOR, u.lf.z) < 0) bad = `pad ${p.id}, tick ${i + 1}: buried at ${u.lf.y.toFixed(5)}`;
      }
      bad = bad || wrong(m) || (Math.abs(floor - TL.BED) > 1e-4 ? `pad ${p.id}: the shaft's floor is at ${floor}` : null);
      least = Math.min(least, u.lf.y - floor);
      if (bad) break;
    }
    ok(bad === null && least > 0.01, 'ground raised in a shaft lifts the pilot at its bottom: a body is never left inside the land', bad || `at ${pads.length} pads, from bedrock up by ${(least * 100).toFixed(1)} m at least`);
  }
});

/* ───────────────────────────── 16. fuzz ─────────────────────────────
 * Random commands, valid and not, every tick; random land cast under the units; states, Fields, decoys, blows and
 * shoves dressed on at random. After every tick the invariants of fuzzWrong() must hold, and a second run of the
 * same seed, copied through JSON on the way, must be the same mission at every sixtieth tick and at its end.
 * 20 seeds a sample (3 with --quick), 900 ticks each. `--seeds n` and `--only fuzz` narrow a hunt. */
const NUMS = [NaN, Infinity, -Infinity, 1e308, -1e308, 0, -0, 1e-320, null, undefined, 'x', {}, []];
const PROTO = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'nope', '', null, undefined, 7];
const pickOf = (rnd, a) => a[Math.floor(rnd() * a.length) % a.length];
const IDS = T.PREBUILTS.map((p) => p.id);

/** One command, as likely wrong as right: junk numbers, junk names, the dead and the absent as targets. */
function fuzzCommand(m, rnd) {
  const pick = (a) => pickOf(rnd, a);
  const h = pick(m.heroes);
  const everyone = m.heroes.concat(m.enemies, m.decoys);
  const uid = rnd() < 0.03 ? pick([null, undefined, -1, 99999, 'x', m.enemies.length ? m.enemies[0].uid : 0]) : h.uid;
  const num = () => (rnd() < 0.04 ? pick(NUMS) : rnd() * 2 - 1);
  const who = () => (rnd() < 0.12 ? pick([null, -1, 'x', 99999, h.uid, {}]) : pick(everyone).uid);
  const near = (v) => (rnd() < 0.04 ? pick(NUMS) : v + (rnd() - 0.5) * (rnd() < 0.5 ? 0.06 : 0.5));
  const aimAt = () => {
    const u = pick(everyone.filter((x) => x.lf));
    const c = { tx: near(u.lf.x), tz: near(u.lf.z) };
    if (rnd() < 0.3) c.ty = near(u.lf.y);
    if (rnd() < 0.6) c.target = rnd() < 0.7 ? u.uid : who();
    if (rnd() < 0.2) c.ally = who();
    if (rnd() < 0.2) c.choice = pick(['push', 'pull', 'zzz', null]);
    return c;
  };
  const r = rnd();
  if (r < 0.2) return { t: 'move', uid, x: num(), z: num() };
  if (r < 0.23) return { t: 'look', uid, yaw: rnd() < 0.1 ? pick(NUMS) : rnd() * 7 - 3.5 };
  if (r < 0.31) return { t: 'dash', uid, x: num(), z: num() };
  if (r < 0.5) {
    const card = rnd() < 0.9 ? pick(h.cards) : pick(Object.keys(T.CARD).concat(PROTO));
    const face = rnd() < 0.92 ? pick(T.faceKeys(card)) : pick(['P', 'E', 'P2', 'E3', 'X', 'name', 'fx', 'n', 'el', 'id'].concat(PROTO));
    return Object.assign({ t: 'face', uid, card, face }, aimAt());
  }
  if (r < 0.62) return Object.assign({ t: 'basic', uid, key: rnd() < 0.93 ? pick(T.BASIC).id : pick(PROTO) }, aimAt());
  if (r < 0.66) {
    const gear = rnd() < 0.5 ? Math.floor(rnd() * 3) : pick(T.GEAR.map((x) => x.id).concat(PROTO, NUMS));
    return Object.assign({ t: 'gear', uid, gear, i: rnd() < 0.9 ? Math.floor(rnd() * 2) : pick(NUMS) }, aimAt());
  }
  if (r < 0.71) return { t: 'interact', uid };
  if (r < 0.75) return { t: 'rally', uid, target: rnd() < 0.5 ? undefined : who() };
  if (r < 0.78) return { t: 'pick', uid, el: pick(['M', 'C', 'S', 'T', 'O', 'plain', 'AP'].concat(PROTO)) };
  if (r < 0.86) {
    const i = () => (rnd() < 0.1 ? pick(NUMS.concat([-1, 0.5, 99])) : Math.floor(rnd() * 6));
    const idx = rnd() < 0.08 ? pick([null, 'x', {}, [], [0, 0], [{}], [NaN]]) : rnd() < 0.4 ? [i()] : [i(), i()];
    return { t: 'channel', uid, key: pick(['valve', 'asAP', 'asAP', 'dump', 'reroll', 'zzz', 'constructor', null]), idx, i: i() };
  }
  if (r < 0.92) {
    const t = pick(['shape', 'board', 'leave', 'drive', 'vcard']);
    const c = { t, uid, cast: pick(['raise', 'bore', 'zzz']), vid: who(), i: rnd() < 0.8 ? Math.floor(rnd() * 3) : pick(PROTO) };
    return Object.assign(c, { x: num(), z: num(), dx: num(), dy: num(), dz: num() }, aimAt());
  }
  const junk = [null, undefined, 7, 'move', [], {}, { t: null }, { t: 'zzz', uid }, { t: 'constructor', uid }, { t: '__proto__', uid }];
  return pick(junk.concat([{ t: 'toString', uid }, { uid }, { t: 'move' }, { t: 'face', uid }, { t: 'basic', uid }, { t: 'gear', uid }, { t: 'vcard', uid }, { t: 'channel', uid }]));
}
/** A command the sim says it would carry out now (or null): a play aimed by the sim itself, a Dash, dice. */
function fuzzValid(m, rnd) {
  const h = pickOf(rnd, m.heroes);
  const opts = [];
  for (const id of h.cards) for (const fk of T.faceKeys(id)) opts.push({ t: 'face', uid: h.uid, card: id, face: fk });
  for (const b of T.BASIC) opts.push({ t: 'basic', uid: h.uid, key: b.id });
  (h.gear || []).forEach((g, gi) => [0, 1].forEach((i) => opts.push({ t: 'gear', uid: h.uid, gear: rnd() < 0.5 ? gi : g.id, i })));
  opts.push({ t: 'interact', uid: h.uid }, { t: 'rally', uid: h.uid }, { t: 'dash', uid: h.uid, x: rnd() - 0.5, z: rnd() - 0.5 }, { t: 'channel', uid: h.uid, key: 'valve' });
  for (const s of T.apSpends(h)) opts.push({ t: 'channel', uid: h.uid, key: 'asAP', idx: s });
  const e = pickOf(rnd, LF.units(m));
  for (let k = 0; k < 5; k++) {
    const c = Object.assign({}, pickOf(rnd, opts));
    if (rnd() < 0.5) ((c.tx = e.lf.x), (c.tz = e.lf.z));
    const r = LF.can(m, c);
    if (!r.ok) continue;
    if (r.aim) {
      if (r.aim.target != null) c.target = r.aim.target;
      if (r.aim.ally != null) c.ally = r.aim.ally;
      if (rnd() < 0.5 && r.aim.x != null) ((c.tx = r.aim.x), (c.tz = r.aim.z), (c.ty = r.aim.y));
    }
    return c;
  }
  return null;
}
/** What the scene does to the mission between ticks: land, states, Fields, decoys, blows, shoves, dice. */
function fuzzSide(m, rnd, o) {
  const pick = (a) => pickOf(rnd, a);
  const ri = (n) => Math.floor(rnd() * n);
  const all = m.heroes.concat(m.enemies, m.decoys).filter((u) => u.lf);
  const live = all.filter((u) => LF.standing(u) && u.kind !== 'decoy' && (u.kind !== 'enemy' || u.alive));
  if (m.over) {
    // a mission that is over is left alone, and its land no longer takes a cast
    if (LF.castLand(m, { cast: 'raise', x: 0.5, z: 0.5 }) !== null) throw new Error('LF.castLand cast into a mission that is over');
    return;
  }
  if (rnd() < o.pCast) {
    const u = pick(all);
    const j = () => (rnd() - 0.5) * (rnd() < 0.7 ? 0.02 : 0.2);
    LF.castLand(m, {
      cast: rnd() < 0.03 ? pick(['zzz', 99, null, 'constructor']) : pick(TL.SPELLS).id,
      x: rnd() < 0.02 ? pick(NUMS) : u.lf.x + j(),
      z: rnd() < 0.02 ? pick(NUMS) : u.lf.z + j(),
      y: rnd() < 0.5 ? undefined : u.lf.y + (rnd() - 0.5) * 0.03,
      r: rnd() < 0.05 ? pick(NUMS) : 0.012 + rnd() * 0.07,
      p: rnd() < 0.05 ? pick(NUMS) : rnd(),
      dx: rnd() < 0.2 ? 0 : rnd() - 0.5,
      dy: rnd() < 0.5 ? 0 : rnd() < 0.05 ? NaN : -rnd(),
      dz: rnd() < 0.2 ? 0 : rnd() - 0.5,
      mat: ri(3),
    });
  }
  if (!live.length || rnd() >= o.pDress) return;
  const u = pick(live);
  const hero = u.kind === 'hero';
  const h = pick(m.heroes);
  const k = ri(30);
  if (k === 0) u.states.Shield = { v: 1 + ri(3), t: 1 + ri(2), all: rnd() < 0.5 };
  else if (k === 1 && hero) u.states.Preempt = { v: 1 + ri(2), reflect: ri(3), t: 1, reposition: 1 + ri(2) };
  else if (k === 2 && hero) u.states.Thorns = rnd() < 0.5 ? { v: 1, t: 2 } : { next: 2, push: 1 + ri(2), t: 2 };
  else if (k === 3) u.states.Hidden = { t: rnd() < 0.5 ? 99 : 2, canMove: rnd() < 0.5 };
  else if (k === 4 && !hero) u.states.Located = { t: 2 };
  else if (k === 5) T.anchorEnt(m, u, 1 + ri(2), true);
  else if (k === 6) u.states.Weak = { v: 1 + ri(2), t: 1 };
  else if (k === 7) T.markUnit(m, u, rnd() < 0.5 ? { next: 2, pierce: rnd() < 0.3 } : { each: 1, t: 2 });
  else if (k === 8 && hero) u.states.Empower = [{ v: 2, uses: 1, kind: null, pierce: rnd() < 0.3, t: rnd() < 0.5 ? null : 2 }];
  else if (k === 9 && hero) u.states.Freecast = [{ n: 1, t: 2 }];
  else if (k === 10 && hero) u.states.Engines = [{ kind: pick(['regen', 'draw', 'ap']), val: 1, face: pick(['M', 'C', 'S', 'T']), t: 2, cleanse: rnd() < 0.5, mintAlt: ri(2) }];
  else if (k === 11 && hero) u.states.Morph = { bonus: 1, climb: rnd() < 0.5, reach: rnd() < 0.5, move: 1, t: 2, crash: rnd() < 0.5 ? 2 : 0 };
  else if (k === 12) T.woundUnit(m, u, 1 + ri(2), h, ri(2), 'bleed', ri(2));
  else if (k === 13) {
    const b = pick(live);
    if (b !== u) T.linkUnits(m, u, b, 2);
  } else if (k === 14 && hero) u.states.Phoenix = { hp: 5, t: 2 };
  else if (k === 15 && hero) u.states.Rewind = { hp: u.hp, cap: 4, t: 1 };
  else if (k === 16) u.states.Stasis = { t: 1 };
  else if (k === 17) u.states.Hover = { t: 1 + ri(2) };
  else if (k === 18) u.states.HazardImmune = { t: 2 };
  else if (k === 19 && hero) u.states.StatusImmune = { t: 2 };
  else if (k === 20) {
    const kw = pick(['strike', 'weaken', 'anchor', 'mark', 'hidden', 'heal', 'pull', 'push', 'reveal']);
    const rec = { radius: ri(2), on: pick(['enter', 'end']), trips: rnd() < 0.5 ? null : 1 + ri(2), t: 1 + ri(3), owner: rnd() < 0.8 ? h.uid : null, side: rnd() < 0.8 ? 'hero' : 'enemy' };
    rec.fx = [{ kw, n: 1 + ri(2), t: 1, pierce: rnd() < 0.3 }];
    if (rnd() < 0.3) LF.field(m, Object.assign(rec, { around: h.uid, ring: rnd() < 0.5 }), null);
    else LF.field(m, rec, { x: u.lf.x + (rnd() - 0.5) * 0.1, z: u.lf.z + (rnd() - 0.5) * 0.1 });
  } else if (k === 21 && m.decoys.length < 3) {
    const d = { kind: 'decoy', uid: ++m.uids, name: 'decoy', pos: h.pos, hp: 6, t: 1 + ri(3), owner: h.uid, strike: rnd() < 0.5 ? 2 : 0 };
    m.decoys.push(d);
    LF.place(m, d, u.lf.x + (rnd() - 0.5) * 0.06, u.lf.z + (rnd() - 0.5) * 0.06, 0, u.lf.y);
  } else if (k === 22 || k === 23) {
    // a blow from anyone (or no one) on anyone, the dead and the downed included
    const src = rnd() < 0.2 ? null : pick(all);
    const kind = pick(['melee', 'los', 'area', 'any', 'true']);
    LF.hurt(m, src, pick(all), ri(7), { kind, strike: rnd() < 0.5, pierce: rnd() < 0.2, trueDmg: kind === 'true', forceZero: rnd() < 0.1 });
  } else if (k === 24) LF.shoveUnit(m, pick(all), rnd() < 0.1 ? 0 : rnd() - 0.5, rnd() < 0.1 ? 0 : rnd() - 0.5, ri(4), rnd() < 0.5 ? pick(all) : null, { pull: rnd() < 0.4 });
  else if (k === 25) T.mint(h, pick(['AP', 'AP', 'M', 'C', 'S', 'T', 'O']), 1 + ri(2));
  else if (k === 26) LF.reveal(m, rnd() < 0.5 ? h : null, u.lf.x, u.lf.z, ri(3), 1 + ri(2));
  else if (k === 27 && !h.downed) T.healUnit(m, h, 1 + ri(6));
  else if (k === 28 && !h.downed && !T.isAnchored(h)) LF.dashBody(m, h, rnd() - 0.5, rnd() - 0.5, rnd() * 0.3, { free: rnd() < 0.5 });
  else if (k === 29) h.freeMove = (h.freeMove || 0) + 1;
  LF.drain(m);
}
/** What must stay true of a mission from one tick to the next. `was`: fuzzNote(m) taken before the step. */
function fuzzNote(m) {
  const n = { tick: m.lf.tick, bt: m.lf.bt, round: m.round, over: m.over, won: m.won, clock: m.clock ? m.clock.value : null, hazard: m.stats.hazardDmg, u: {}, engines: {} };
  for (const u of m.heroes.concat(m.enemies))
    n.u[u.uid] = { x: u.lf.x, z: u.lf.z, hp: u.hp, up: LF.standing(u), held: T.isAnchored(u) && u.ride == null, ride: u.ride == null ? null : u.ride };
  for (const h of m.heroes) n.engines[h.uid] = !!(h.states.Engines && h.states.Engines.length);
  return n;
}
const ACTS = { hero: ['dash', 'channel', 'shoved', 'cast', 'board'], enemy: ['shoved'], decoy: [], pet: ['shoved'] };
function fuzzWrong(m, was, st8) {
  const L = m.lf;
  const site = L.site;
  const set = LF.rt(m).set;
  const downbeat = was.bt === L.beatTicks - 1;
  if (m.fx.length) return 'm.fx was not drained';
  if (m.log.length > K.LOG_MAX) return 'm.log holds ' + m.log.length + ' lines';
  if (!was.over && L.tick !== was.tick + 1) return 'the tick went from ' + was.tick + ' to ' + L.tick;
  if (was.over && (L.tick !== was.tick || !m.over)) return 'a finished mission moved on';
  if (!m.over && (m.round !== 1 + Math.floor(L.tick / L.beatTicks) || L.bt !== L.tick % L.beatTicks)) return `beat ${m.round}, bt ${L.bt} at tick ${L.tick}`;
  if (m.over && (m.won === m.lost || m.phase !== 'over')) return `over with won ${m.won}, lost ${m.lost}, phase ${m.phase}`;
  if (!m.over && (m.won || m.lost)) return 'won or lost but not over';
  if (!m.over && !T.liveHeroes(m).length) return 'no pilot stands and the mission goes on';
  if (was.clock != null && m.clock && m.clock.value !== was.clock) {
    const reset = m.clock.value === 4 && /drowns/.test(m.clock.label);
    if (!reset && !(downbeat && m.clock.value === was.clock - 1)) return `the clock went from ${was.clock} to ${m.clock.value} at bt ${was.bt}`;
    if (!reset && was.won) return 'the clock ticked on a mission already won';
  }
  if (m.stats.hazardDmg !== was.hazard && !downbeat) return 'hazard damage outside a downbeat';
  for (const w of L.warn) if (!/^(verb|policy|objective|cast):[\w*~-]*$/.test(w)) return 'a soft error: ' + w;
  for (const z of L.zones) {
    const by = LF.unit(m, z.by);
    if (z.live && !(by && by.kind === 'enemy' && by.alive)) return 'a live zone of a foe that does not stand';
  }
  for (const h of m.heroes) {
    if (h.pool + h.held.length !== T.RULES.POOL) return `${h.name}: pool ${h.pool} + banked ${h.held.length} is not ${T.RULES.POOL}`;
    if (h.heldDie.length !== h.held.length) return `${h.name}: ${h.held.length} banked faces but ${h.heldDie.length} kinds`;
    if (h.pool < 0) return `${h.name}: pool ${h.pool}`;
    if (downbeat && !was.engines[h.uid] && !m.over && h.temp.length) return `${h.name} kept ${h.temp.length} minted dice over the downbeat`;
    if (h.downed ? h.hp !== 0 : !(h.hp > 0)) return `${h.name} is ${h.downed ? 'downed' : 'up'} with ${h.hp}`;
    if (h.hp > h.maxHp) return `${h.name} has ${h.hp} of ${h.maxHp}`;
    const w = was.u[h.uid];
    if (h.downed && !w.up && (h.lf.x !== w.x || h.lf.z !== w.z)) return `${h.name} moved while downed`;
    if (h.downed && (h.lf.act || h.lf.vx || h.lf.vz)) return `${h.name} is downed and still acting`;
    if (h.ride != null) {
      const v = T.vehicleOf(m, h);
      if (!v) return `${h.name} rides a vehicle that is gone`;
      if (v.lf && (v.lf.x !== h.lf.x || v.lf.z !== h.lf.z)) return `${h.name} is not where their vehicle is`;
    }
  }
  for (const e of m.enemies) {
    const w = was.u[e.uid];
    if (e.alive && !(e.hp > 0)) return `${e.name} lives with ${e.hp}`;
    if (!w) continue;
    if (!w.up && e.alive) return `${e.name} came back from the dead`;
    if (!w.up && (e.hp !== w.hp || e.lf.x !== w.x || e.lf.z !== w.z)) return `${e.name} was struck or moved after it died`;
  }
  for (const u of LF.units(m)) {
    const l = u.lf;
    if (!l) return `${u.name} has no lf`;
    for (const k of ['x', 'z', 'y', 'yaw', 'vx', 'vz', 'r', 'h', 'airY', 'fall']) if (!Number.isFinite(l[k])) return `${u.name}.lf.${k} is ${l[k]}`;
    if (!LF.Site.inFence(site, l.x, l.z)) return `${u.name} is outside the fence at ${l.x.toFixed(4)}, ${l.z.toFixed(4)}`;
    if (Math.hypot(l.vx, l.vz) > 1 + 1e-9) return `${u.name} wishes to move faster than it can`;
    if (l.act && (!(ACTS[u.kind] || []).includes(l.act.k) || !(l.act.t < l.act.n))) return `${u.name} has act ${J(l.act)}`;
    if (l.act && l.act.k === 'channel' && !site.props.some((p) => p.id === l.act.prop)) return `${u.name} channels on nothing`;
    if (LF.standing(u) && !site.pads[u.pos]) return `${u.name}.pos ${u.pos} is no pad`;
    const w = was.u[u.uid];
    if (w && w.held && w.ride === (u.ride == null ? null : u.ride) && T.isAnchored(u) && w.up && LF.standing(u) && (l.x !== w.x || l.z !== w.z))
      return `${u.name} is Anchored and was moved ${Math.hypot(l.x - w.x, l.z - w.z).toFixed(5)}`;
    if (u.ride != null) continue;
    const feet = l.y - l.airY;
    if (l.fall) {
      // (a mission that ends with a body in the air leaves it there: nothing moves once it is over)
      if (!m.over) st8.fall[u.uid] = (st8.fall[u.uid] || 0) + 1;
      if (st8.fall[u.uid] > 200) return `${u.name} has been falling for 200 ticks`;
      if (l.y < LF.ground(m, l.x, l.z, feet) - 1e-6) return `${u.name} fell through the ground`;
    } else {
      st8.fall[u.uid] = 0;
      // the quick look: air K.FLOOR over the feet and ground K.FLOOR under them is a floor within K.FLOOR of
      // them, which is what LF.ground would say; only when that fails is the ground itself asked
      if (set.ops.length && set.field(l.x, feet + K.FLOOR, l.z) >= 0 && set.field(l.x, feet - K.FLOOR, l.z) < 0) continue;
      const gy = LF.ground(m, l.x, l.z, feet);
      const off = feet - gy;
      const moving = LF.rt(m).live || (l.act && l.act.k === 'shoved');
      if (Math.abs(off) > (moving ? K.STEP_UP * 2 : K.STEP_UP) + 1e-6) return `${u.name} stands ${off.toFixed(5)} off the ground${l.airY ? ' it hovers over' : ''} (${u.kind}${LF.standing(u) ? '' : ', down'}, act ${l.act ? l.act.k : 'none'}, land ${LF.rt(m).live ? 'moving' : 'still'} until ${L.landUntil}, ${set.ops.length} ops, ${L.casts.length} casts)`;
      // feet on a floor: air just above them, ground just below
      if (!l.airY && !moving && (set.field(l.x, l.y + 0.0015, l.z) < 0 || set.field(l.x, l.y - 0.0015, l.z) > 0)) return `${u.name} stands inside the land or over nothing`;
    }
  }
  return null;
}
/** Everything in m is plain data: no NaN, no undefined, no function, no typed array, no object shared by two keys. */
function plainWrong(m) {
  const seen = new Set();
  return (function walk(v, at) {
    if (typeof v === 'number') return Number.isFinite(v) ? null : at + ' is ' + v;
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') return at + ' is ' + typeof v;
    if (v && typeof v === 'object') {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== Array.prototype) return at + ' is not a plain object';
      if (seen.has(v)) return at + ' is held in two places';
      seen.add(v);
      for (const k of Object.keys(v)) {
        const r = walk(v[k], at + '.' + k);
        if (r) return r;
      }
    }
    return null;
  })(m, 'm');
}
function fuzzMission(who, arch, seed) {
  const rnd = lcg(seed * 7919 + 13);
  const s = sample(who, arch);
  const ids = IDS.slice().sort(() => rnd() - 0.5).slice(0, SQUAD[who].length);
  // the place: every third seed keeps the sample's own, the others draw gravity and weather
  if (seed % 3) s.spec.place = { gravity: pickOf(rnd, ['normal', 'light', 'heavy']), g: 1, weather: pickOf(rnd, ['calm', 'wind', 'wind', 'fog']), wind: rnd() < 0.5 ? 1 : -1 };
  const run = newRun(ids, SEED + seed);
  if (seed % 2) for (const h of run.heroes) for (const id of [pickOf(rnd, T.GEAR).id, 'baton']) if (!h.gear.some((x) => x.id === id)) T.equipGear(h, id);
  return LF.newMission(run, s.spec, { archetype: s.archetype, tier: s.tier, seed: s.seed + seed, beatS: seed % 4 === 3 ? 4 : undefined });
}
/**
 * One fuzzed run of 900 ticks. `trips`: ticks at which the mission is copied through JSON first. `deep`: the
 * invariants are asserted every tick (else the run is only for comparing). `init`: the opening mission as JSON
 * text, to start from instead of building it. Returns its trace.
 */
function fuzzRun(who, arch, seed, trips, deep, init) {
  let m = init ? copy(JSON.parse(init)) : fuzzMission(who, arch, seed);
  const rnd = lcg(seed * 104729 + 7);
  // one seed in ten casts land every third tick: more than the land engine keeps (TL.DEEP_MAX), so the oldest go
  const o = { pCast: seed % 10 === 3 ? 0.35 : 0.03, pDress: 0.12 };
  const st8 = { fall: {} };
  const out = { m: null, bad: null, init: deep ? J(m) : null, hashes: [], evs: crypto.createHash('md5'), refused: 0, done: 0, casts: 0, over: 0, ends: 0, soft: 0 };
  let bad = plainWrong(m);
  for (let tick = 0; tick < 900 && !bad; tick++) {
    if (trips.includes(tick)) m = copy(m);
    const cmds = [];
    try {
      fuzzSide(m, rnd, o);
      const n = rnd() < 0.45 ? 0 : 1 + Math.floor(rnd() * 3);
      for (let i = 0; i < n; i++) {
        const c = rnd() < 0.35 ? fuzzValid(m, rnd) : fuzzCommand(m, rnd);
        if (c !== null || rnd() < 0.1) cmds.push(c);
      }
      // now and then: a command the sim refuses must leave the mission exactly as it was
      if (deep && tick % 11 === 3 && !m.over) {
        for (const c of cmds) {
          const before = J(m);
          const can = LF.can(m, c);
          if (J(m) !== before) bad = `LF.can changed the mission: ${J(c)}`;
          else if (!can || typeof can.ok !== 'boolean' || (!can.ok && typeof can.why !== 'string')) bad = `LF.can answered ${J(can)} to ${J(c)}`;
          else if (!can.ok) {
            const r = LF.exec(m, c);
            if (r.ok) bad = `LF.can refused what LF.exec then did: ${J(c)}`;
            else if (J(m) !== before) bad = `a refused command changed the mission: ${J(c)} (${r.why})`;
          }
          if (bad) break;
        }
      }
      const was = fuzzNote(m);
      const ev = bad ? [] : LF.step(m, cmds);
      for (const e of ev) {
        if (!e || typeof e.t !== 'string') bad = bad || 'an event without a name: ' + J(e);
        else if (e.t === 'no') (out.refused++, typeof e.why === 'string' || (bad = bad || 'a refusal without a why'));
        else if (e.t === 'play' || e.t === 'dash' || e.t === 'channel') out.done++;
        else if (e.t === 'win' || e.t === 'lose') out.ends++;
      }
      out.evs.update(J(ev));
      if (deep) bad = bad || fuzzWrong(m, was, st8) || (tick % 20 === 19 || m.over ? plainWrong(m) : null);
      if (out.ends > 1 || (out.ends === 1) !== m.over) bad = bad || `${out.ends} win or lose events, over ${m.over}`;
    } catch (err) {
      bad = 'threw: ' + (err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err);
    }
    if (bad) bad = `tick ${tick + 1} (beat ${m.round}, bt ${m.lf.bt}): ${bad}`;
    if (tick % 60 === 59) out.hashes.push(hash(m));
  }
  out.m = m;
  out.bad = bad;
  out.casts = m.lf.casts.length;
  out.over = m.over ? (m.won ? 1 : 2) : 0;
  out.soft = m.lf.warn.length;
  out.hashes.push(hash(m), out.evs.digest('hex'));
  return out;
}
section('fuzz', () => {
  const at = process.argv.indexOf('--seeds');
  const SEEDS = at > 0 ? +process.argv[at + 1] : QUICK ? 3 : 20;
  const from = process.argv.includes('--from') ? +process.argv[process.argv.indexOf('--from') + 1] : 1;
  const index = fs.readdirSync(SAMPLES).filter((f) => /^spec\.(solo|pair)\.\w+\.json$/.test(f));
  const total = { ticks: 0, refused: 0, done: 0, casts: 0, won: 0, lost: 0, most: 0 };
  const t0 = Date.now();
  for (const f of index) {
    const [, who, arch] = f.split('.');
    const bad = [];
    for (let seed = from; seed < from + SEEDS && bad.length < 3; seed++) {
      const a = fuzzRun(who, arch, seed, [], true);
      if (a.bad) {
        bad.push(`seed ${seed}: ${a.bad}`);
        continue;
      }
      // the same run again, only what it comes to compared: begun from the first run's opening mission as JSON
      // (every fifth seed builds it anew instead) and copied through JSON on the way, twice when the land is busy
      const trips = seed % 10 === 3 ? [100 + ((seed * 37) % 300), 500 + ((seed * 53) % 350)] : [60 + ((seed * 137) % 780)];
      const b = fuzzRun(who, arch, seed, trips, false, seed % 5 ? a.init : null);
      const d = firstDiff(a.hashes, b.hashes);
      if (b.bad) bad.push(`seed ${seed}, second run: ${b.bad}`);
      else if (d) bad.push(`seed ${seed}: the second run (copied at ${seed % 5 ? 'the start and ' : ''}tick${trips.length > 1 ? 's' : ''} ${trips.join(' and ')}) differs ${d > a.hashes.length - 2 ? (d === a.hashes.length ? 'in its events' : 'at the end') : 'by tick ' + d * 60}`);
      total.ticks += a.m.lf.tick + b.m.lf.tick;
      total.refused += a.refused;
      total.done += a.done;
      total.casts += a.casts;
      total.most = Math.max(total.most, a.casts);
      if (a.over === 1) total.won++;
      if (a.over === 2) total.lost++;
    }
    ok(!bad.length, `fuzz, ${who} ${arch}: ${SEEDS} seeds of 900 ticks keep every invariant and run the same twice`, bad.join(' ;; '));
  }
  ok(total.done > 0 && total.refused > 0, 'the fuzz both did things and was refused things', `${total.ticks} ticks, ${total.done} plays, dashes and channels, ${total.refused} refusals, ${total.casts} casts (${total.most} in one mission), ${total.won} won, ${total.lost} lost, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
});

/* ───────────────────────────── 17. soak ─────────────────────────────
 * The pair Swarm held open for 40 beats (12 with --quick): the scripted player holds the beacon, strikes, shoves
 * and works; land is cast under a unit every beat; at each beat start the hold and the clock are wound back and
 * the squad is patched up, so the mission neither wins nor loses (nothing at the Swarm's beacon is worked: it is
 * held by standing there). Every tick keeps the fuzz's invariants; the
 * mission is the same on a second run that goes through JSON three times; and nothing but the engine's own roll
 * of the dead (m.enemies keeps them), the cast log and the squad's tallies grows with the beats. */
function soakRun(beats, trips) {
  let m = mission('pair', 'swarm');
  const script = player(true);
  const rnd = lcg(40);
  const st8 = { fall: {} };
  const BT = m.lf.beatTicks;
  const out = { m: null, bad: null, hashes: [], ms: [], size: [], ops: 0, peak: { zones: 0, fields: 0, dusk: 0, warn: 0, log: 0, foes: 0, ev: 0 }, n: { spawn: 0, die: 0, hit: 0, play: 0, down: 0, land: 0, shove: 0, channel: 0 } };
  let ms = 0;
  for (let tick = 0; tick < beats * BT && !out.bad; tick++) {
    if (trips.includes(tick)) m = copy(m);
    if (m.lf.bt === 0) {
      // held open: the count at the beacon and the clock are wound back, the squad is patched up
      if (m.objective && m.objective.held != null) m.objective.held = 0;
      if (m.clock) m.clock.value = 10;
      for (const h of m.heroes) {
        h.downed = false;
        h.hp = h.maxHp;
      }
    }
    if (m.lf.bt === 30) {
      const u = pickOf(rnd, LF.units(m).filter((x) => LF.standing(x)));
      LF.castLand(m, { cast: pickOf(rnd, TL.SPELLS).id, x: u.lf.x + (rnd() - 0.5) * 0.02, z: u.lf.z + (rnd() - 0.5) * 0.02, r: 0.02 + rnd() * 0.04, p: rnd(), dx: rnd() - 0.5, dy: -rnd(), dz: rnd() - 0.5, mat: Math.floor(rnd() * 3) });
    }
    const cmds = script(m);
    const was = fuzzNote(m);
    const t0 = process.hrtime.bigint();
    let ev;
    try {
      ev = LF.step(m, cmds);
    } catch (err) {
      out.bad = `tick ${tick + 1}: threw: ${err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err}`;
      break;
    }
    ms += Number(process.hrtime.bigint() - t0) / 1e6;
    for (const e of ev) if (out.n[e.t] != null && (e.t !== 'channel' || e.done)) out.n[e.t]++;
    const bad = fuzzWrong(m, was, st8) || (m.lf.bt === 0 ? plainWrong(m) : null) || (m.over ? 'the mission ended' : null);
    if (bad) out.bad = `tick ${tick + 1} (beat ${m.round}, bt ${m.lf.bt}): ${bad}`;
    const P = out.peak;
    P.zones = Math.max(P.zones, m.lf.zones.length);
    P.fields = Math.max(P.fields, m.fields.length);
    P.dusk = Math.max(P.dusk, m.dusk.length);
    P.warn = Math.max(P.warn, m.lf.warn.length);
    P.log = Math.max(P.log, m.log.length);
    P.ev = Math.max(P.ev, ev.length);
    P.foes = Math.max(P.foes, T.liveEnemies(m).length);
    if (m.lf.bt === 0) {
      out.hashes.push(hash(m));
      if (m.round % 10 === 1) {
        out.ms.push(ms);
        ms = 0;
        // what the mission holds besides the engine's roll of the dead
        const lean = JSON.parse(J(m));
        lean.enemies = lean.enemies.filter((e) => e.alive);
        out.size.push(J(lean).length);
      }
    }
  }
  out.m = m;
  out.ops = LF.rt(m).set.ops.length;
  return out;
}
section('soak', () => {
  const BEATS = QUICK ? 12 : 40;
  const a = soakRun(BEATS, []);
  ok(!a.bad, `the pair Swarm held open for ${BEATS} beats keeps every invariant on every tick`, a.bad || `${BEATS * a.m.lf.beatTicks} ticks`);
  if (a.bad) return;
  const n = a.n;
  ok(
    n.spawn >= BEATS / 4 && n.die >= BEATS / 4 && n.hit >= BEATS && n.play >= BEATS && a.m.lf.casts.length === BEATS && n.shove > 0,
    'and it was a fight all the way: waves came, foes fell, pilots struck and shoved, the land was cast every beat',
    `${n.spawn} spawned, ${n.die} died, ${n.hit} hits, ${n.play} plays, ${n.shove} shoves, ${n.down} pilots went down, ${a.m.lf.casts.length} casts`,
  );
  const b = soakRun(BEATS, [77, Math.floor((BEATS * a.m.lf.beatTicks) / 2) + 31, BEATS * a.m.lf.beatTicks - 45]);
  const d = firstDiff(a.hashes, b.hashes);
  ok(!b.bad && d === 0, 'a second run, copied through JSON three times on the way, is the same mission at every beat', b.bad || (d === 0 ? `${a.hashes.length} beats compared` : `first differs at beat ${d + 1}`));
  const P = a.peak;
  ok(
    P.log <= K.LOG_MAX && P.warn <= 24 && P.zones <= 4 * P.foes && P.fields <= 8 && P.dusk <= 8 && a.m.lf.casts.length === BEATS && a.ops <= TL.DEEP_MAX,
    'nothing piles up: the log is capped, zones go with their beat, a missing verb is noted once, the cast log is one a beat',
    `${P.warn} notes (${a.m.lf.warn.join(' ')}), at most ${P.zones} zones, ${P.fields} Fields, ${P.dusk} dusk plays, ${P.log} log lines, ${P.ev} events in a tick, ${P.foes} foes standing; ${a.ops} ops in the land`,
  );
  const first = a.size[0];
  const last = a.size[a.size.length - 1];
  ok(last < first * 1.25 + 1500 * BEATS, 'the mission, the dead aside, is no bigger at the end than the cast log and the squad\'s tallies make it', `${first} bytes after beat 1, ${a.size.join(', ')} every ten beats`);
  if (a.ms.length > 2) {
    const lo = a.ms[1];
    const hi = a.ms[a.ms.length - 1];
    ok(hi < lo * 4 + 400, 'the last ten beats step no slower than the land engine\'s cost for the casts they hold', `${a.ms.slice(1).map((x) => x.toFixed(0)).join(', ')} ms per ten beats`);
  }
});

console.log(`\n${count - fails} of ${count} assertions passed`);
process.exit(fails ? 1 : 0);
