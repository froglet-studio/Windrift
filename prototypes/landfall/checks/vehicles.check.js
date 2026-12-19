'use strict';
/**
 * The five pocket vehicles, checked in Node:   node checks/vehicles.check.js   (--only data,salt,... for sections)
 *
 * One line per assertion; the exit code is non-zero if any fails. Every vehicle is taken through its life on
 * a Crossing (the sample on the salt flat, which has open and rough ground and trenches, and a Crossing the
 * engine makes on the Reed Delta, which has water) and on the Proving Ground: board, drive on bought distance,
 * every ground it may and may not enter, ground changed by a raise, a blast and a rift, stopping without AP,
 * leaving, passing the controls, a full vehicle, an Anchored rider, its two cards, Mounted faces, the hull, a
 * hazard, the wreck. docs/vehicles.md says what each rule is.
 *
 * Every scene is played on two missions at once: the mission, and a copy of it made through JSON at the
 * start of every stage. After every tick the two must have said the same events, and at the end of every
 * stage they must be the same to the byte. After every tick the dice (pool + banked = 15), the plainness of
 * the state and the vehicles' own rules (no step longer than its pace, never on ground it may not enter, the
 * hull never mended, riders where their vehicle is) are looked at too.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const load = require('./load.js');
const { T, LF, from } = load();
const K = LF.K;
const V = LF.Vehicles;
const SAMPLES = path.join(load.ROOT, 'docs', 'samples');
const SEED = 20261204;
LF.STRICT = true;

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
  const t0 = Date.now();
  try {
    fn();
  } catch (err) {
    ok(false, name + ': threw', err && err.stack ? err.stack.split('\n').slice(0, 5).join(' | ') : String(err));
  }
  console.log(`     (${name}: ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}

/* ───────────────────────────── helpers ───────────────────────────── */
const J = (x) => JSON.stringify(x);
const hash = (m) => crypto.createHash('md5').update(J(m)).digest('hex');
const f3 = (n) => (typeof n === 'number' ? n.toFixed(4) : String(n));
const TYPES = ['skiff', 'wing', 'crawler', 'diver', 'runner'];
const KINDS = ['open', 'rough', 'water', 'gap'];
const SQUAD = ['cavitt', 'ossa'];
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
const copy = (m) => {
  const c = JSON.parse(J(m));
  LF.attach(c);
  return c;
};
/** No foes, no waves, no clock, no wind: the land and the vehicles alone. */
function quiet(m) {
  for (const e of m.enemies) {
    e.alive = false;
    e.intent = null;
  }
  m.spawns = [];
  m.clock = null;
  if (m.place) m.place.weather = 'calm';
}
/** The sample Crossing on the salt flat, each pilot bringing the vehicle named. */
function salt(types) {
  const s = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'spec.pair.crossing.json'), 'utf8'));
  s.spec.vehicles = types.slice();
  return LF.newMission(newRun(SQUAD, SEED), s.spec, { archetype: s.archetype, tier: s.tier, seed: s.seed });
}
/** A Crossing the engine makes on the Reed Delta (water, reeds, open ground). */
function delta(types, ids) {
  const run = newRun(ids || SQUAD, SEED);
  const made = T.missionSpec(run, 'crossing', 2, 'delta', null);
  made.spec.vehicles = types.slice();
  return LF.newMission(run, made.spec, { archetype: 'crossing', tier: 2, seed: made.seed });
}
/** The Proving Ground for a squad. */
function proving(ids) {
  const p = LF.Run.proving(ids, SEED);
  return LF.newMission(p.run, p.spec, { seed: p.seed });
}
const hero = (m, i) => m.heroes[i];
const veh = (m, type) => (m.vehicles || []).find((v) => v.type === type) || null;
const vOf = (m, h) => V.of(m, h);
const def = (type) => T.VEHICLE_BY[type];
const pace = (type) => (K.JOG * def(type).speed) / LF.HZ;
const ap = (h) => T.apValue(h);

/**
 * The first thing wrong with the state after a tick, or null. opt.live: the land moved this tick, so the ground
 * a vehicle drove onto is not judged (it is not the ground the tick saw); opt.downedOk: the scene's own hand
 * has put a pilot down inside a vehicle.
 */
function wrong(m, before, opt) {
  opt = opt || {};
  for (const h of m.heroes) {
    if (h.pool + h.held.length !== T.RULES.POOL)
      return `${h.name}: pool ${h.pool} + banked ${h.held.length} is not ${T.RULES.POOL}`;
    if (h.heldDie && h.heldDie.length !== h.held.length)
      return `${h.name}: ${h.held.length} banked faces but ${h.heldDie.length} kinds`;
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
  for (const v of m.vehicles || []) {
    const d = def(v.type);
    const was = before && before[v.uid];
    if (v.hull < 0 || v.hull > d.hull) return `${d.name}: hull ${v.hull}`;
    if (was && v.hull > was.hull) return `${d.name}: hull mended from ${was.hull} to ${v.hull}`;
    if (!LF.Site.inFence(m.lf.site, v.lf.x, v.lf.z)) return `${d.name} is outside the fence`;
    if (was && !was.set) {
      const step = Math.hypot(v.lf.x - was.x, v.lf.z - was.z);
      if (step > pace(v.type) + 1e-9)
        return `${d.name} went ${step.toFixed(5)} in a tick (its pace is ${pace(v.type).toFixed(5)})`;
      if (step > 0 && !opt.live && !d.ground.includes(V.kindAt(m, v.lf.x, v.lf.z, v.lf.y)))
        return `${d.name} drove onto ${V.kindAt(m, v.lf.x, v.lf.z, v.lf.y)}`;
      if (step > 0 && !(was.hull > 0)) return `the wreck of the ${d.name} moved`;
    }
    const riders = m.heroes.filter((h) => h.ride === v.uid);
    if (riders.length > d.seats) return `${d.name}: ${riders.length} riders in ${d.seats} seats`;
    if (riders.length && !(v.hull > 0)) return `${d.name}: riders in a wreck`;
    if (v.driver != null && !riders.some((h) => h.uid === v.driver)) return `${d.name}: its driver is not in it`;
    if (riders.some((h) => !h.downed) && v.driver == null) return `${d.name}: riders and nobody at the controls`;
    for (const h of riders) {
      if (h.lf.x !== v.lf.x || h.lf.z !== v.lf.z) return `${h.name} is not where the ${d.name} is`;
      if (d.ride && !(h.states[d.ride] && h.states[d.ride].ride))
        return `${h.name} rides a ${d.name} without ${d.ride}`;
      if (h.downed && !opt.downedOk) return `${h.name} is down inside the ${d.name}`;
    }
  }
  for (const h of m.heroes) {
    if (h.ride != null && !(m.vehicles || []).some((v) => v.uid === h.ride))
      return `${h.name} rides a vehicle that is not there`;
    if (h.ride == null && Object.keys(h.states).some((k) => h.states[k] && h.states[k].ride))
      return `${h.name} is on foot with a rider's state`;
    if (h.ride == null && h.lf.r !== LF.BODY.hero.r) return `${h.name} is on foot with a hull's radius`;
  }
  return null;
}
const snapshot = (m) => {
  const o = {};
  for (const v of m.vehicles || []) o[v.uid] = { x: v.lf.x, z: v.lf.z, hull: v.hull, set: false };
  return o;
};

/**
 * Two missions played as one: `m`, and `s`, a copy of it through JSON. tw.do(fn) does the same to both (a
 * scene's own setting-up); tw.step(cmds, n) steps both and holds every tick to the rules; tw.sync(what) asserts
 * that they are the same to the byte and takes a fresh copy for the next stage.
 */
function twin(m, name) {
  const tw = { m, s: copy(m), name, ticks: 0, bad: null, stages: 0, set: false, ev: [] };
  tw.do = (fn) => {
    fn(tw.s);
    tw.set = true;
    return fn(tw.m);
  };
  tw.step = (cmds, n) => {
    const out = [];
    for (let i = 0; i < (n || 1) && !tw.m.over; i++) {
      const c = typeof cmds === 'function' ? cmds(tw.m, i) : i === 0 ? cmds || [] : [];
      const before = snapshot(tw.m);
      if (tw.set) for (const k of Object.keys(before)) before[k].set = true;
      tw.set = false;
      const a = LF.step(tw.m, c);
      const b = LF.step(tw.s, JSON.parse(J(c)));
      tw.ticks++;
      if (!tw.bad && J(a) !== J(b)) tw.bad = `tick ${tw.m.lf.tick}: the copy said other events`;
      if (!tw.bad) {
        const w = wrong(tw.m, before);
        if (w) tw.bad = `tick ${tw.m.lf.tick}: ${w}`;
      }
      for (const e of a) out.push(e);
    }
    tw.ev = out;
    return out;
  };
  tw.exec = (cmd) => tw.do((x) => LF.exec(x, JSON.parse(J(cmd))));
  tw.sync = (what) => {
    tw.stages++;
    const same = hash(tw.m) === hash(tw.s);
    ok(
      same && !tw.bad,
      `${name}: ${what}: the JSON copy carried on identically and every tick kept the rules`,
      tw.bad || (same ? `${tw.ticks} ticks` : 'the copy differs'),
    );
    tw.bad = null;
    tw.ticks = 0;
    tw.s = copy(tw.m);
  };
  return tw;
}
/* the scene's own hands: all of these are done to both missions through tw.do */
const emptyDice = (m, uid) => {
  const h = m.heroes.find((x) => x.uid === uid);
  h.pool += h.held.length;
  h.held = [];
  h.heldDie = [];
  h.temp = [];
};
/** Exactly n AP in hand: the banked dice go back to the pool (pool + banked stays 15) and n AP are minted. */
const giveAP = (m, uid, n) => {
  emptyDice(m, uid);
  m.heroes.find((h) => h.uid === uid).temp = new Array(n).fill('AP');
};
/** Step until the next downbeat (which rolls dice) is more than n ticks away, so that AP can be counted. */
function calm(tw, n) {
  let guard = 0;
  while (tw.m.lf.beatTicks - tw.m.lf.bt <= n && guard++ < 400 && !tw.m.over) tw.step([]);
}
const stop = (m) => m.heroes.forEach((h) => (h.lf.vx = h.lf.vz = 0));
function putVehicle(m, vid, x, z) {
  const v = m.vehicles.find((o) => o.uid === vid);
  v.lf.x = x;
  v.lf.z = z;
  v.lf.y = LF.ground(m, x, z, null);
  v.lf.left = 0;
  v.lf.why = '';
  v.pos = LF.Site.nearestPad(m.lf.site, x, z);
  for (const h of m.heroes) if (h.ride === vid) Object.assign(h.lf, { x, z, y: v.lf.y });
}
function putBody(m, uid, x, z) {
  const u = LF.unit(m, uid);
  Object.assign(u.lf, { x, z, y: LF.ground(m, x, z, null), vx: 0, vz: 0, act: null, fall: 0, airY: 0 });
  u.pos = LF.Site.nearestPad(m.lf.site, x, z);
}
/** Bring one of the mission's own foes back as a still target: no intent, so it neither walks nor strikes. */
function dummy(m, x, z, hp) {
  const e =
    m.enemies.find((o) => !o.boss && !o.shield && T.ENEMIES[o.type].policy === 'rush') ||
    m.enemies.find((o) => !o.boss && !o.shield) ||
    m.enemies[0];
  e.alive = true;
  e.hp = e.maxHp = hp || 40;
  e.states = {};
  e.intent = null;
  e.speed = 0;
  putBody(m, e.uid, x, z);
  return e.uid;
}
const still = (m) => m.enemies.forEach((e) => (e.intent = null));
/** A place at `range` from a pilot that the pilot can see (the first of sixteen bearings), for a target. */
function inSight(m, uid, range) {
  const h = m.heroes.find((o) => o.uid === uid);
  for (let a = 0; a < 16; a++) {
    const px = h.lf.x + Math.cos((a * Math.PI) / 8) * range;
    const pz = h.lf.z + Math.sin((a * Math.PI) / 8) * range;
    if (!LF.Site.inFence(m.lf.site, px, pz)) continue;
    if (LF.sight(m, h.lf.x, h.lf.y + K.EYE, h.lf.z, px, LF.ground(m, px, pz, null) + 0.008, pz)) return [px, pz];
  }
  return [h.lf.x + range, h.lf.z];
}

/* The ground of a site as a raster (before anything is cast), for choosing where to drive. */
function raster(m) {
  const f = m.lf.site.fence;
  const step = 0.004;
  const nx = Math.floor((f.x1 - f.x0) / step) + 1;
  const nz = Math.floor((f.z1 - f.z0) / step) + 1;
  const cells = new Array(nx * nz);
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < nz; j++) cells[i * nz + j] = V.kindAt(m, f.x0 + i * step, f.z0 + j * step, null);
  const at = (x, z) => {
    const i = Math.round((x - f.x0) / step);
    const j = Math.round((z - f.z0) / step);
    return i < 0 || j < 0 || i >= nx || j >= nz ? null : cells[i * nz + j];
  };
  const count = {};
  for (const k of cells) count[k] = (count[k] || 0) + 1;
  return { at, f, step, count };
}
const DIRS = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];
/**
 * A straight drive of `len` from A to B for a vehicle with ground mask `mask`:
 *   enter: every point of it is ground the vehicle may enter, and it ends on `kind`;
 *   not enter: it starts on the vehicle's ground and its last third is `kind`, which the vehicle may not enter.
 * `wide`: the strip either side that must be the same (so that nothing is slid round). Null if the site has none.
 */
function line(R, mask, kind, enter, len, skip, m, vid) {
  const f = R.f;
  let n = skip || 0;
  // whatever stands about (other vehicles, pilots on foot, foes) is not to be driven into
  const about = [];
  if (m) {
    for (const v of m.vehicles || []) if (v.uid !== vid) about.push({ x: v.lf.x, z: v.lf.z, r: V.size(v).r });
    for (const h of m.heroes) if (h.ride == null) about.push({ x: h.lf.x, z: h.lf.z, r: LF.BODY.hero.r });
    for (const e of m.enemies) if (e.alive) about.push({ x: e.lf.x, z: e.lf.z, r: e.lf.r || 0.01 });
  }
  const clear = (x, z) => about.every((o) => Math.hypot(o.x - x, o.z - z) > o.r + 0.03);
  for (let bx = f.x0 + 0.03; bx <= f.x1 - 0.03; bx += 0.008)
    for (let bz = f.z0 + 0.03; bz <= f.z1 - 0.03; bz += 0.008) {
      if (R.at(bx, bz) !== kind) continue;
      for (const d of DIRS) {
        const ax = bx - d[0] * len;
        const az = bz - d[1] * len;
        if (ax < f.x0 + 0.02 || ax > f.x1 - 0.02 || az < f.z0 + 0.02 || az > f.z1 - 0.02) continue;
        let good = true;
        for (let t = 0; t <= 1.3 && good; t += 0.004 / len)
          if (!clear(ax + d[0] * len * t, az + d[1] * len * t)) good = false;
        for (let t = 0; t <= 1.0001 && good; t += 0.004 / len)
          for (const side of [-0.012, 0, 0.012]) {
            const k = R.at(ax + d[0] * len * t - d[1] * side, az + d[1] * len * t + d[0] * side);
            if (
              enter
                ? !mask.includes(k) || (t > 0.9 && k !== kind)
                : t < 0.3
                  ? !mask.includes(k)
                  : t > 0.75
                    ? k !== kind
                    : false
            )
              good = false;
          }
        // beyond B the same ground goes on (for a drive that must stop, a thick stretch of it)
        for (let t = 1; t <= 1.3 && good; t += 0.004 / len)
          if (
            enter
              ? !mask.includes(R.at(ax + d[0] * len * t, az + d[1] * len * t))
              : R.at(ax + d[0] * len * t, az + d[1] * len * t) !== kind
          )
            good = false;
        if (good && n-- <= 0) return { ax, az, bx, bz, dx: d[0], dz: d[1], len };
      }
    }
  return null;
}
/** Seat a pilot in a vehicle by command, set beside it first if need be. Returns the pilot's uid. */
function seat(tw, type, i) {
  const v = veh(tw.m, type);
  const h = hero(tw.m, i);
  if (h.ride === v.uid) return h.uid;
  beside(tw, h.uid, v.uid, 1);
  tw.do((x) => giveAP(x, h.uid, 3));
  tw.exec({ t: 'board', uid: h.uid, vid: v.uid });
  return h.uid;
}
/**
 * Set a pilot on foot beside a vehicle (out of whatever it rode, by command), at the height of its door: this
 * is the scene's hand, so that a boat out on the water can be boarded without a swim.
 */
function beside(tw, uid, vid, side) {
  if (tw.m.heroes.find((o) => o.uid === uid).ride != null) {
    tw.do((x) => giveAP(x, uid, 1));
    tw.exec({ t: 'leave', uid });
  }
  tw.do((x) => {
    const xv = x.vehicles.find((o) => o.uid === vid);
    const px = xv.lf.x + side * (V.size(xv).r + 0.012);
    putBody(x, uid, px, xv.lf.z);
    x.heroes.find((o) => o.uid === uid).lf.y = Math.max(
      LF.ground(x, px, xv.lf.z, null),
      xv.lf.y + (xv.lf.airY || 0) - K.STEP_Y * 0.9,
    );
  });
}
/** Drive from A along (dx, dz) for n ticks with AP to spare. Returns what was seen on the way. */
function run(tw, vid, uid, L, n) {
  tw.do((x) => {
    stop(x);
    putVehicle(x, vid, L.ax, L.az);
    giveAP(x, uid, 12);
  });
  const seen = { kinds: {}, near: Infinity, dist: 0, bought: 0, top: 0 };
  let px = L.ax;
  let pz = L.az;
  tw.step([{ t: 'drive', uid, x: L.dx, z: L.dz }]);
  for (let i = 0; i < n; i++) {
    const v = tw.m.vehicles.find((o) => o.uid === vid);
    seen.kinds[V.kindAt(tw.m, v.lf.x, v.lf.z, v.lf.y)] = true;
    seen.near = Math.min(seen.near, Math.hypot(v.lf.x - L.bx, v.lf.z - L.bz));
    const d = Math.hypot(v.lf.x - px, v.lf.z - pz);
    seen.dist += d;
    seen.top = Math.max(seen.top, d);
    px = v.lf.x;
    pz = v.lf.z;
    for (const e of tw.ev) if (e.t === 'drive') seen.bought++;
    if (seen.near < 0.003) break;
    if (i % 60 === 59) tw.do((x) => giveAP(x, uid, 12));
    tw.step([]);
  }
  const v = tw.m.vehicles.find((o) => o.uid === vid);
  seen.v = v;
  seen.speed = v.lf.speed;
  seen.why = v.lf.why;
  tw.exec({ t: 'drive', uid, x: 0, z: 0 });
  return seen;
}

/* ───────────────────────────── the data ───────────────────────────── */
section('data', () => {
  ok(
    from.sim.includes('lf-vehicles.js') &&
      typeof V.can === 'function' &&
      ['board', 'leave', 'drive', 'tick', 'wreck'].every((k) => typeof V[k] === 'function'),
    'lf-vehicles.js loads and LF.Vehicles has can, board, leave, drive, tick and wreck',
    Object.keys(V).join(' '),
  );
  ok(
    J(T.VEHICLES.map((v) => v.id)) === J(TYPES) && T.VEHICLE_AP === 1,
    'the engine names the five vehicles and a door or a Drive costs 1 AP',
    T.VEHICLES.map((v) => `${v.id} ${v.seats}/${v.speed}/${v.hull}`).join(', '),
  );
  const want = {
    skiff: [2, 3, 6, 'open,water', null],
    wing: [1, 3, 4, 'open,rough,water,gap', 'Hover'],
    crawler: [3, 2, 10, 'open,rough', 'HazardImmune'],
    diver: [2, 4, 6, 'water', null],
    runner: [1, 4, 4, 'open', null],
  };
  ok(
    TYPES.every(
      (id) =>
        J([def(id).seats, def(id).speed, def(id).hull, def(id).ground.join(','), def(id).ride || null]) === J(want[id]),
    ),
    'seats, speed, hull, grounds and rider states are the tabletop numbers',
  );
  const kd = TYPES.map((id) => LF.vehicleKind(id));
  ok(
    kd.every((k) => k && typeof k.canGo === 'function') &&
      J(kd.map((k) => [k.hover, k.floats, k.dives, k.climbs])) ===
        J([
          [false, true, false, false],
          [true, false, false, false],
          [false, false, false, true],
          [false, true, true, false],
          [false, false, false, false],
        ]),
    'LF.vehicleKind has all five: the Wing flies, the Skiff floats, the Diver dives, the Crawler climbs',
  );
  ok(
    TYPES.every((id) => LF.BODY[id] && LF.BODY[id].r > LF.BODY.hero.r) && K.VEHICLE_LEN > 0 && K.ROUGH_Y > 0,
    'each hull has a body in LF.BODY, larger than a pilot',
  );
  ok(
    J(Object.keys(T.TERRAIN).sort()) === J(KINDS.slice().sort()),
    'the ground kinds are the keys of T.TERRAIN',
    Object.keys(T.TERRAIN).join(' '),
  );
  ok(
    TYPES.every((id) => def(id).cards.length === 2) && TYPES.reduce((n, id) => n + def(id).cards.length, 0) === 10,
    'ten vehicle cards, two a vehicle',
  );
});

/* ───────────────────────────── one vehicle's life ───────────────────────────── */
/**
 * Everything one vehicle does, on one site. `tw` is a twin whose mission has the vehicle; pilot `i` takes it.
 * `R` is the site's ground raster.
 */
function life(tw, R, type, tag) {
  const d = def(type);
  const mask = d.ground;
  const name = `${tag} ${d.name}`;
  const m = tw.m;
  const v = veh(m, type);
  const vid = v.uid;
  const V0 = () => tw.m.vehicles.find((o) => o.uid === vid);
  const hull0 = v.hull;

  /* board, with dice from the bank */
  const h = hero(m, 0);
  const uid = h.uid;
  const H = () => tw.m.heroes.find((o) => o.uid === uid);
  if (H().ride !== vid) {
    if (H().ride != null) {
      tw.do((x) => giveAP(x, uid, 1));
      tw.exec({ t: 'leave', uid });
    }
    tw.do((x) => {
      const xv = x.vehicles.find((o) => o.uid === vid);
      const px = xv.lf.x + V.size(xv).r + 0.012;
      putBody(x, uid, px, xv.lf.z);
      x.heroes.find((o) => o.uid === uid).lf.y = Math.max(
        LF.ground(x, px, xv.lf.z, null),
        xv.lf.y + (xv.lf.airY || 0) - K.STEP_Y * 0.9,
      );
      emptyDice(x, uid);
    });
    const poor = LF.can(tw.m, { t: 'board', uid, vid });
    tw.do((x) => giveAP(x, uid, 1));
    const r = tw.exec({ t: 'board', uid, vid });
    ok(
      !poor.ok && poor.why === 'need 1 AP' && r.ok && H().ride === vid && V0().driver === uid && ap(H()) === 0,
      `${name}: boarding a parked vehicle costs 1 AP, is refused without it, and the first in drives`,
      `${poor.why}; ${r.why || 'boarded'}`,
    );
  } else
    ok(
      V0().driver === uid && V0().owner === 0,
      `${name}: the Crossing starts the pilot inside the vehicle the garage gave them, at the controls`,
    );
  tw.step([], 2);
  ok(
    H().lf.r === LF.BODY[type].r &&
      (!d.ride || (H().states[d.ride] && H().states[d.ride].ride === true)) &&
      H().lf.x === V0().lf.x,
    `${name}: the rider has the hull's body, its place${d.ride ? ' and ' + d.ride : ''}`,
    `r ${H().lf.r}`,
  );
  tw.sync('aboard');

  /* each ground: enter it, or stop at its edge */
  for (const kind of KINDS) {
    if (!R.count[kind]) continue;
    const may = mask.includes(kind);
    const L = line(R, mask, kind, may, may ? 0.06 : 0.07, 0, tw.m, vid);
    if (!L) {
      console.log(`info ${name}: no straight drive ${may ? 'onto' : 'up to'} ${kind} on this site`);
      continue;
    }
    const s = run(tw, vid, uid, L, 260);
    if (may)
      ok(
        s.near < 0.003 && s.kinds[kind] && Object.keys(s.kinds).every((k) => mask.includes(k)),
        `${name}: drives onto ${kind} ground`,
        `to within ${f3(s.near)} of the mark over ${Object.keys(s.kinds).join(', ')}`,
      );
    else {
      const p = V.probe(tw.m, uid, L.dx, L.dz);
      ok(
        !s.kinds[kind] && s.speed === 0 && s.near > 0.004 && /^cannot cross/.test(s.why) && !p.ok && s.v.hull === hull0,
        `${name}: stops at the edge of ${kind} ground, unharmed`,
        `${s.why}; ${f3(s.near)} short after ${f3(s.dist)}`,
      );
    }
  }
  tw.sync('every ground on the site');

  /* speed and the price of distance, on its own ground */
  const home = mask.includes('open') ? 'open' : 'water';
  const L = line(R, [home], home, true, 0.12, 0, tw.m, vid) || line(R, [home], home, true, 0.09, 0, tw.m, vid);
  if (!ok(!!L, `${name}: the site has a straight ${home} run to time it on`)) return;
  calm(tw, 172);
  tw.do((x) => {
    stop(x);
    putVehicle(x, vid, L.ax, L.az);
    giveAP(x, uid, 1);
  });
  const a0 = { x: V0().lf.x, z: V0().lf.z };
  const ev = tw.step([{ t: 'drive', uid, x: L.dx, z: L.dz }]);
  const stretch = d.speed * K.SPACE;
  const first = Math.hypot(V0().lf.x - a0.x, V0().lf.z - a0.z);
  ok(
    ev.filter((e) => e.t === 'drive').length === 1 &&
      ap(H()) === 0 &&
      first > 0 &&
      Math.abs(V0().lf.left + first - stretch) < 1e-9,
    `${name}: the first movement buys ${d.speed} spaces for 1 AP`,
    `left ${f3(V0().lf.left)} of ${f3(stretch)}`,
  );
  // up and down the run (steering is free) until the distance is gone
  let top = first;
  let path = first;
  let prev = { x: V0().lf.x, z: V0().lf.z };
  let ticks = 1;
  let dir = 1;
  while (V0().lf.speed > 0 && ticks < 400) {
    const t = (V0().lf.x - L.ax) * L.dx + (V0().lf.z - L.az) * L.dz;
    const turn = (dir > 0 && t > L.len - 0.012) || (dir < 0 && t < 0.012);
    if (turn) dir = -dir;
    tw.step(turn ? [{ t: 'drive', uid, x: L.dx * dir, z: L.dz * dir }] : []);
    ticks++;
    const step = Math.hypot(V0().lf.x - prev.x, V0().lf.z - prev.z);
    top = Math.max(top, step);
    path += step;
    prev = { x: V0().lf.x, z: V0().lf.z };
  }
  const flat = LF.vehicleKind(type).hover || LF.vehicleKind(type).climbs || home === 'water';
  ok(
    Math.abs(path - stretch) < 1e-6 &&
      V0().lf.left === 0 &&
      top <= pace(type) + 1e-9 &&
      (flat
        ? Math.abs(top - pace(type)) < 1e-9 && ticks <= Math.ceil(stretch / pace(type)) + 2
        : top > pace(type) * K.CLIMB),
    `${name}: it goes exactly the distance bought (${d.speed} x ${K.SPACE}), at ${flat ? '' : 'up to '}JOG x ${d.speed}`,
    `${f3(path)} in ${ticks} ticks, top ${f3(top * LF.HZ)}/s`,
  );
  ok(
    V0().lf.why === 'need 1 AP' &&
      tw.ev.some((e) => e.t === 'no' && e.cmd === 'drive' && e.uid === uid) &&
      (H().lf.vx * L.dx + H().lf.vz * L.dz) * dir > 0.99 &&
      ap(H()) === 0,
    `${name}: out of distance and out of AP it stops and says so, the wish still held`,
    V0().lf.why,
  );
  const at0 = J([V0().lf.x, V0().lf.z]);
  tw.step([], 20);
  ok(J([V0().lf.x, V0().lf.z]) === at0, `${name}: and stays stopped`);
  tw.do((x) => giveAP(x, uid, 1));
  tw.step([], 3);
  ok(
    V0().lf.speed > 0 && ap(H()) === 0 && V0().lf.why === '',
    `${name}: with 1 AP again the held wish buys the next stretch by itself`,
  );
  tw.sync('buying distance');
  // buying by hand
  calm(tw, 20);
  tw.do((x) => {
    putVehicle(x, vid, L.ax, L.az);
    giveAP(x, uid, 2);
  });
  const off = tw.exec({ t: 'drive', uid, auto: false });
  tw.step([{ t: 'drive', uid, x: L.dx, z: L.dz }], 5);
  const waits = V0().lf.why === 'out of distance' && V0().lf.speed === 0 && ap(H()) === 2 && H().lf.noAuto === 1;
  const b1 = tw.exec({ t: 'drive', uid, buy: true });
  const b2 = LF.can(tw.m, { t: 'drive', uid, buy: true });
  tw.step([], 3);
  ok(
    off.ok && waits && b1.ok && ap(H()) === 1 && V0().lf.speed > 0 && !b2.ok && b2.why === 'distance in hand',
    `${name}: with automatic buying off it waits for a Drive, which buys one stretch and no more`,
    `${b2.why}`,
  );
  tw.exec({ t: 'drive', uid, auto: true });
  ok(H().lf.noAuto == null, `${name}: automatic buying comes back on`);
  tw.exec({ t: 'drive', uid, x: 0, z: 0 });
  tw.step([], 2);
  ok(
    V0().lf.speed === 0 && V0().lf.left > 0 && V0().lf.why === '',
    `${name}: a wish of nothing stops it and the distance bought is kept`,
    `left ${f3(V0().lf.left)}`,
  );
  tw.sync('buying by hand');

  /* an Anchored rider */
  calm(tw, 12);
  tw.do((x) => {
    giveAP(x, uid, 3);
    T.anchorEnt(
      x,
      x.heroes.find((o) => o.uid === uid),
      2,
      true,
    );
  });
  tw.step([{ t: 'drive', uid, x: L.dx, z: L.dz }], 4);
  const lv = LF.can(tw.m, { t: 'leave', uid });
  const heldStill = V0().lf.speed === 0 && V0().lf.why === 'Anchored' && ap(H()) === 3;
  const card = d.cards.find((c) => c.tgt === 'self') || d.cards[0];
  const cardCan = LF.can(tw.m, { t: 'vcard', uid, i: card.id });
  ok(
    heldStill && !lv.ok && lv.why === 'Anchored' && (cardCan.ok || !/Anchor/.test(cardCan.why || '')),
    `${name}: an Anchored rider holds it still and cannot get out, but still acts`,
    `${V0().lf.why}; leave: ${lv.why}; ${card.n}: ${cardCan.ok ? 'playable' : cardCan.why}`,
  );
  tw.do((x) => delete x.heroes.find((o) => o.uid === uid).states.Anchored);
  tw.exec({ t: 'drive', uid, x: 0, z: 0 });
  tw.sync('Anchored');

  /* nothing shoves a rider */
  const p0 = J([H().lf.x, H().lf.z]);
  const sh = tw.do((x) =>
    LF.shoveUnit(
      x,
      x.heroes.find((o) => o.uid === uid),
      1,
      0,
      2,
      null,
    ),
  );
  tw.step([], 8);
  ok(sh === 0 && J([H().lf.x, H().lf.z]) === p0 && LF.unmoved(H()), `${name}: a rider is neither pushed nor pulled`);

  /* from a seat: no walking, basics, gear, Interact or Rally */
  tw.do((x) => giveAP(x, uid, 4));
  const refusals = [
    ['dash', { t: 'dash', uid, x: 1, z: 0 }],
    ['basic', { t: 'basic', uid, key: 'strike' }],
    ['interact', { t: 'interact', uid }],
    ['rally', { t: 'rally', uid }],
  ];
  if ((H().gear || []).length) refusals.push(['gear', { t: 'gear', uid, gear: 0, i: 0 }]);
  const why = refusals.map(([k, c]) => [k, LF.can(tw.m, c)]);
  const x0 = V0().lf.x;
  tw.step([{ t: 'move', uid, x: 0, z: 0 }], 2);
  ok(
    why.every(([, r]) => !r.ok && /vehicle|get out|Mounted/.test(r.why)) && V0().lf.x === x0,
    `${name}: no Dash, basic action, ${refusals.length > 4 ? 'gear, ' : ''}Interact or Rally from a seat`,
    why.map(([k, r]) => `${k}: ${r.why}`).join('; '),
  );
  // Mounted and not
  const faces = [];
  for (const id of H().cards)
    for (const fk of T.faceKeys(id))
      if (T.CARD[id][fk] && Array.isArray(T.CARD[id][fk].fx))
        faces.push({ id, fk, mounted: T.isMountedFace(T.CARD[id], fk), face: T.CARD[id][fk] });
  const notM = faces.find((f) => !f.mounted && T.inHand(H(), f.id) && T.faceAwake(H(), f.id, f.fk));
  const rn = notM ? LF.can(tw.m, { t: 'face', uid, card: notM.id, face: notM.fk }) : null;
  const yesM = faces.filter((f) => f.mounted && T.inHand(H(), f.id) && T.faceAwake(H(), f.id, f.fk));
  const ym = yesM.map((f) => LF.can(tw.m, { t: 'face', uid, card: f.id, face: f.fk }));
  ok(
    rn &&
      !rn.ok &&
      rn.why === 'not Mounted: get out first' &&
      yesM.length > 0 &&
      ym.every((r) => r.why !== 'not Mounted: get out first'),
    `${name}: a face that is not Mounted is refused from a seat; a Mounted one is not`,
    `${notM ? notM.face.n + ': ' + rn.why : 'none'}; Mounted: ${yesM.map((f, k) => f.face.n + (ym[k].ok ? '' : ' (' + ym[k].why + ')')).join(', ')}`,
  );
  // and a Mounted face is played from the seat, for what it says, on the card's own track
  const shot = yesM.find((f) => /^foe/.test(f.face.tgt) && !f.face.el && f.face.fx.every((x) => LF.verb(x.v)));
  if (!shot) console.log(`info ${name}: no Mounted face in ${H().name}'s kit is made only of verbs that are built`);
  else {
    calm(tw, 12);
    const eid = tw.do((x) => {
      const at = inSight(x, uid, 0.1);
      const id = dummy(x, at[0], at[1], 40);
      giveAP(x, uid, shot.face.ap);
      return id;
    });
    const hp0 = tw.m.enemies.find((o) => o.uid === eid).hp;
    const r = tw.exec({ t: 'face', uid, card: shot.id, face: shot.fk, target: eid });
    tw.step(() => (still(tw.m), still(tw.s), []), 3);
    const hp1 = tw.m.enemies.find((o) => o.uid === eid).hp;
    ok(
      r.ok && hp1 < hp0 && ap(H()) === 0 && H().ride === vid && !T.inHand(H(), shot.id),
      `${name}: ${shot.face.n}, a Mounted face, is played from the seat: ${shot.face.ap} AP, its damage, its card to the track`,
      r.ok ? `${hp0 - hp1} damage` : r.why,
    );
    tw.do((x) => (x.enemies.find((o) => o.uid === eid).alive = false));
  }
  tw.sync('from a seat');

  /* leave, and board again */
  tw.do((x) => {
    emptyDice(x, uid);
    stop(x);
  });
  const lp = LF.can(tw.m, { t: 'leave', uid });
  const spot = V.exitSpot(tw.m, H(), null);
  if (!spot) {
    // nowhere to stand within reach (a Skiff or a Diver out on the water): leaving is refused, as at the table
    tw.do((x) => giveAP(x, uid, 1));
    const r = LF.can(tw.m, { t: 'leave', uid });
    ok(!r.ok && r.why === 'nowhere to step', `${name}: with no ground in reach, getting out is refused`, r.why);
    const B = line(R, mask, 'open', true, 0.05, 0, tw.m, vid) || line(R, ['water'], 'water', true, 0.03, 0, tw.m, vid);
    const bank = bankOf(tw, R, vid);
    if (bank) tw.do((x) => putVehicle(x, vid, bank.x, bank.z));
    else if (B) tw.do((x) => putVehicle(x, vid, B.bx, B.bz));
    tw.step([], 2);
  }
  tw.do((x) => giveAP(x, uid, 1));
  const out = tw.exec({ t: 'leave', uid, vid });
  tw.step([], 2);
  const k = V.kindAt(tw.m, H().lf.x, H().lf.z, H().lf.y);
  const gap = Math.hypot(H().lf.x - V0().lf.x, H().lf.z - V0().lf.z) - LF.BODY.hero.r - LF.BODY[type].r;
  ok(
    !lp.ok &&
      lp.why === 'need 1 AP' &&
      out.ok &&
      H().ride == null &&
      ap(H()) === 0 &&
      T.TERRAIN[k].foot &&
      gap >= 0 &&
      gap <= K.MELEE + 1e-9 &&
      V0().driver == null &&
      H().lf.r === LF.BODY.hero.r &&
      (!d.ride || !H().states[d.ride]) &&
      !H().lf.fall,
    `${name}: getting out costs 1 AP and sets the pilot on ${k} ground beside it; the vehicle is parked`,
    `${f3(gap)} from the hull`,
  );
  tw.do((x) => giveAP(x, uid, 6));
  const far = tw.do((x) => {
    const o = x.heroes.find((q) => q.uid === uid);
    const keep = { x: o.lf.x, z: o.lf.z, y: o.lf.y };
    const xv = x.vehicles.find((q) => q.uid === vid);
    o.lf.x = xv.lf.x + LF.BODY[type].r + LF.BODY.hero.r + K.MELEE + 0.004;
    o.lf.z = xv.lf.z;
    const r = LF.can(x, { t: 'board', uid, vid });
    Object.assign(o.lf, keep);
    return r;
  });
  tw.do((x) =>
    T.anchorEnt(
      x,
      x.heroes.find((o) => o.uid === uid),
      2,
      true,
    ),
  );
  const anch = LF.can(tw.m, { t: 'board', uid, vid });
  tw.do((x) => delete x.heroes.find((o) => o.uid === uid).states.Anchored);
  const back = tw.exec({ t: 'board', uid, vid });
  ok(
    !far.ok &&
      far.why === 'stand beside it' &&
      !anch.ok &&
      anch.why === 'Anchored' &&
      back.ok &&
      H().ride === vid &&
      V0().driver === uid &&
      ap(H()) === 5,
    `${name}: boarding needs touch reach and is refused while Anchored; then it is 1 AP and the controls`,
    `${far.why}; ${anch.why}`,
  );
  tw.step([], 2);
  tw.sync('out and in again');
}
/** A place on the water within a pilot's reach of ground it can stand on (for a boat to be left from). */
function bankOf(tw, R, vid) {
  const m = tw.m;
  const v = m.vehicles.find((o) => o.uid === vid);
  const f = R.f;
  const r = LF.BODY[v.type].r + LF.BODY.hero.r + K.MELEE * 0.5;
  for (let x = f.x0 + 0.03; x <= f.x1 - 0.03; x += 0.004)
    for (let z = f.z0 + 0.03; z <= f.z1 - 0.03; z += 0.004) {
      if (!def(v.type).ground.includes(R.at(x, z))) continue;
      if (R.at(x, z) !== 'water') continue;
      for (const d of DIRS)
        if (
          R.at(x + d[0] * r, z + d[1] * r) === 'open' &&
          R.at(x + d[0] * (r + 0.008), z + d[1] * (r + 0.008)) === 'open'
        )
          return { x, z };
    }
  return null;
}

/* ───────────────────────────── the two cards of a vehicle ───────────────────────────── */
function cards(tw, type, tag) {
  const d = def(type);
  const name = `${tag} ${d.name}`;
  const vid = veh(tw.m, type).uid;
  const V0 = () => tw.m.vehicles.find((o) => o.uid === vid);
  const uid = V0().driver;
  const H = () => tw.m.heroes.find((o) => o.uid === uid);
  const E = (id) => tw.m.enemies.find((o) => o.uid === id);
  const r = LF.BODY[type].r;
  tw.do((x) => {
    stop(x);
    x.vehicles.find((o) => o.uid === vid).used = [];
  });
  for (const c of d.cards) {
    const i = d.cards.indexOf(c);
    const far = c.tgt === 'foe_any';
    const los = c.tgt === 'foe_los';
    const off = far ? 0.4 : los ? 0.12 : r + 0.005 + 0.012;
    // a still target: beside the hull for touch, in sight for a gun, far off for the Long Gun and the Spotter
    const eid = tw.do((x) => {
      const xv = x.vehicles.find((o) => o.uid === vid);
      const f = x.lf.site.fence;
      let ex = xv.lf.x + off;
      let ez = xv.lf.z;
      if (far) {
        ex = xv.lf.x < (f.x0 + f.x1) / 2 ? f.x1 - 0.03 : f.x0 + 0.03;
        ez = xv.lf.z < (f.z0 + f.z1) / 2 ? f.z1 - 0.03 : f.z0 + 0.03;
      } else if (los) {
        // somewhere at that range the rider can see
        const xh = x.heroes.find((o) => o.uid === uid);
        let best = null;
        for (let a = 0; a < 16 && !best; a++) {
          const px = xv.lf.x + Math.cos((a * Math.PI) / 8) * off;
          const pz = xv.lf.z + Math.sin((a * Math.PI) / 8) * off;
          if (!LF.Site.inFence(x.lf.site, px, pz)) continue;
          const py = LF.ground(x, px, pz, null);
          if (LF.sight(x, xh.lf.x, xh.lf.y + K.EYE, xh.lf.z, px, py + 0.008, pz)) best = [px, pz];
        }
        if (best) [ex, ez] = best;
      }
      const id = dummy(x, ex, ez, 40);
      emptyDice(x, uid);
      giveAP(x, uid, c.ap);
      return id;
    });
    const A = LF.Play.action(tw.m, { t: 'vcard', uid, i: c.id });
    const hp0 = E(eid).hp;
    const d0 = LF.dist(E(eid), V0().lf);
    const w0 = tw.m.lf.warn.length;
    const played = tw.exec({
      t: 'vcard',
      uid,
      i,
      target: c.tgt === 'self' || c.tgt === 'foe_adj_all' ? undefined : eid,
    });
    const again = (tw.do((x) => giveAP(x, uid, c.ap)), LF.can(tw.m, { t: 'vcard', uid, i: c.id, target: eid }));
    tw.do((x) => emptyDice(x, uid));
    tw.step((x) => (still(tw.m), still(tw.s), []), K.SHOVE_TICKS + 2);
    const verbs = c.fx.map((x) => x.v);
    const missing = verbs.filter((x) => !LF.verb(x));
    const strike = c.fx.find((x) => x.v === 'strike');
    const force = c.fx.find((x) => x.v === 'force');
    const fxOk = [];
    if (strike)
      fxOk.push([
        `${strike.dmg(0, 0)} damage`,
        hp0 - E(eid).hp ===
          strike.dmg(0, 0) + (T.gravityBand && force && tw.m.place.gravity === 'heavy' ? force.n(0, 0) : 0),
      ]);
    if (force) fxOk.push([`a push of ${force.n(0, 0)}`, LF.dist(E(eid), V0().lf) - d0 > 0.6 * force.n(0, 0) * K.SPACE]);
    if (verbs.includes('mark') && !missing.includes('mark')) fxOk.push(['a Mark', !!E(eid).states.Marked]);
    if (verbs.includes('hidden') && !missing.includes('hidden')) fxOk.push(['Hidden', !!H().states.Hidden]);
    if (verbs.includes('shield')) fxOk.push(['a Shield', !!H().states.Shield]);
    ok(
      A.ok &&
        A.A.P === 0 &&
        A.A.E === 0 &&
        played.ok &&
        V0().used.includes(c.id) &&
        !again.ok &&
        again.why === 'once a beat' &&
        fxOk.every((q) => q[1]) &&
        missing.every((x) => tw.m.lf.warn.includes('verb:' + x)) &&
        (missing.length || tw.m.lf.warn.length === w0),
      `${name}: ${c.n} (${c.ap} AP, ${c.seat === 'driver' ? 'the driver' : 'any seat'}) is played at P 0 / E 0, paid by the rider, once a beat`,
      `${played.ok ? fxOk.map((q) => q[0] + (q[1] ? '' : ' MISSING')).join(', ') || 'no effect to see' : played.why}${missing.length ? '; not built yet: ' + missing.join(', ') : ''}; again: ${again.why}`,
    );
    if (verbs.includes('hidden') && !missing.includes('hidden') && H().states.Hidden) {
      tw.do((x) => giveAP(x, uid, 1));
      const L0 = { x: V0().lf.x };
      tw.step([{ t: 'drive', uid, x: -1, z: 0 }], 3);
      tw.exec({ t: 'drive', uid, x: 0, z: 0 });
      ok(
        V0().lf.x === L0.x || !H().states.Hidden,
        `${name}: driving breaks the driver's Hidden, as a move does at the table`,
        V0().lf.x === L0.x ? 'it could not move here' : 'revealed',
      );
    }
    if (verbs.includes('shield') && H().states.Shield) {
      const hull = V0().hull;
      const hp = H().hp;
      tw.do((x) =>
        LF.hurt(
          x,
          x.enemies.find((o) => o.uid === eid),
          x.heroes.find((o) => o.uid === uid),
          3,
          { kind: 'melee' },
        ),
      );
      ok(
        V0().hull === hull - 1 && H().hp === hp,
        `${name}: a blow of 3 on a rider behind Shield 2 takes 1 off the hull`,
        `hull ${hull} to ${V0().hull}`,
      );
    }
    tw.do((x) => {
      x.enemies.find((o) => o.uid === eid).alive = false;
    });
  }
  // the next beat gives both back
  const round = tw.m.round;
  let n = 0;
  while (tw.m.round === round && n++ < 400) tw.step((x) => (still(tw.m), still(tw.s), []));
  ok(
    tw.m.round === round + 1 && V0().used.length === 0,
    `${name}: both cards come back at the next beat`,
    `beat ${tw.m.round}`,
  );
  tw.sync('its two cards');
}

/* ───────────────────────────── the hull ───────────────────────────── */
function hull(tw, R, type, tag) {
  const d = def(type);
  const name = `${tag} ${d.name}`;
  const vid = veh(tw.m, type).uid;
  const V0 = () => tw.m.vehicles.find((o) => o.uid === vid);
  const uid = V0().driver;
  const H = () => tw.m.heroes.find((o) => o.uid === uid);
  tw.do((x) => {
    stop(x);
    emptyDice(x, uid);
    delete x.heroes.find((o) => o.uid === uid).states.Shield;
    x.vehicles.find((o) => o.uid === vid).hull = d.hull;
  });
  // a foe's own blow, through its own policy: a rusher beside the hull bites at the downbeat
  const eid = tw.do((x) => {
    const xv = x.vehicles.find((o) => o.uid === vid);
    const e = x.enemies.find((o) => T.ENEMIES[o.type].policy === 'rush') || x.enemies[0];
    e.alive = true;
    e.hp = e.maxHp;
    e.states = {};
    if (e.hy) e.hy.cd = 99; // its role's own bite, not a harder face of its hybrid card, which could wreck the hull
    putBody(x, e.uid, xv.lf.x + LF.BODY[type].r + 0.012, xv.lf.z);
    return e.uid;
  });
  const hp0 = H().hp;
  const round = tw.m.round;
  let n = 0;
  let seen = null;
  while (tw.m.round < round + 2 && V0().hull === d.hull && n++ < 500) {
    tw.step([]);
    const e = tw.m.enemies.find((o) => o.uid === eid);
    if (e.intent && !seen) seen = { target: e.intent.target, label: e.intent.label };
  }
  ok(
    V0().hull < d.hull && V0().hull >= 0 && H().hp === hp0 && seen && seen.target === uid,
    `${name}: a foe goes for the rider and its blow lands on the hull, not the pilot`,
    `${seen ? seen.label : 'no intent'}; hull ${d.hull} to ${V0().hull}, pilot ${H().hp}/${hp0}`,
  );
  tw.do((x) => {
    x.enemies.find((o) => o.uid === eid).alive = false;
    x.enemies.find((o) => o.uid === eid).intent = null;
    x.vehicles.find((o) => o.uid === vid).hull = d.hull;
  });
  tw.sync("a foe's blow");

  // a hazard, once a beat however many ride
  const mate = tw.m.heroes.find((o) => o.uid !== uid);
  if (d.seats > 1 && mate.ride !== vid) {
    if (mate.ride != null) {
      tw.do((x) => giveAP(x, mate.uid, 1));
      tw.exec({ t: 'leave', uid: mate.uid });
    }
    tw.do((x) => {
      const xv = x.vehicles.find((o) => o.uid === vid);
      const px = xv.lf.x + LF.BODY[type].r + 0.012;
      putBody(x, mate.uid, px, xv.lf.z);
      x.heroes.find((o) => o.uid === mate.uid).lf.y = Math.max(
        LF.ground(x, px, xv.lf.z, null),
        xv.lf.y + (xv.lf.airY || 0) - K.STEP_Y * 0.9,
      );
      giveAP(x, mate.uid, 1);
    });
    tw.exec({ t: 'board', uid: mate.uid, vid });
  }
  const riders = tw.m.heroes.filter((o) => o.ride === vid).length;
  tw.do((x) => {
    const xv = x.vehicles.find((o) => o.uid === vid);
    LF.Site.addScour(x.lf.site, { x: xv.lf.x, z: xv.lf.z }, LF.ground(x, xv.lf.x, xv.lf.z, xv.lf.y));
  });
  const on = LF.onHazard(tw.m, H());
  const r0 = tw.m.round;
  const hpAll = J(tw.m.heroes.map((o) => o.hp));
  n = 0;
  while (tw.m.round === r0 && n++ < 400) tw.step([]);
  const immune = d.ride === 'Hover' || d.ride === 'HazardImmune';
  ok(
    on && V0().hull === d.hull - (immune ? 0 : T.RULES.HAZARD_DMG) && J(tw.m.heroes.map((o) => o.hp)) === hpAll,
    immune
      ? `${name}: a hazard does not touch it (${d.ride})`
      : `${name}: a hazard burns the hull ${T.RULES.HAZARD_DMG} once a beat, with ${riders} aboard`,
    `hull ${d.hull} to ${V0().hull}`,
  );
  tw.do((x) => (x.lf.site.scour.length = 0));
  tw.sync('a hazard');

  // the wreck
  const riderIds = tw.m.heroes.filter((o) => o.ride === vid).map((o) => o.uid);
  const where = { x: V0().lf.x, z: V0().lf.z };
  const wrecks0 = tw.m.stats.wrecks || 0;
  tw.do((x) => {
    const src = x.enemies.find((o) => o.uid === eid);
    src.alive = true;
    let guard = 0;
    while (x.vehicles.find((o) => o.uid === vid).hull > 0 && guard++ < 20)
      LF.hurt(
        x,
        src,
        x.heroes.find((o) => o.uid === uid),
        3,
        { kind: 'melee' },
      );
    src.alive = false;
  });
  tw.step([], 3);
  const down = riderIds.map((id) => tw.m.heroes.find((o) => o.uid === id));
  const stand = down.map((o) => ({
    k: V.kindAt(tw.m, o.lf.x, o.lf.z, o.lf.y),
    site: LF.Site.kindAt(tw.m.lf.site, o.lf.x, o.lf.z),
    far: Math.hypot(o.lf.x - where.x, o.lf.z - where.z),
    haz: LF.onHazard(tw.m, o),
  }));
  ok(
    V0() &&
      V0().hull === 0 &&
      V0().driver == null &&
      V0().lf.x === where.x &&
      V0().lf.z === where.z &&
      tw.m.stats.wrecks === wrecks0 + 1 &&
      down.every(
        (o) =>
          o.ride == null &&
          !o.downed &&
          o.lf.r === LF.BODY.hero.r &&
          !Object.keys(o.states).some((s) => o.states[s] && o.states[s].ride),
      ) &&
      stand.every((s) => T.TERRAIN[s.k].foot && s.site !== 'gap' && s.site !== 'water' && !s.haz),
    `${name}: at hull 0 it is a wreck where it stood and its ${down.length} rider${down.length === 1 ? ' is' : 's are'} set down on ground they can stand on`,
    stand.map((s) => `${s.k} ${f3(s.far)} away`).join(', '),
  );
  ok(new Set(down.map((o) => J([o.lf.x, o.lf.z]))).size === down.length, `${name}: each rider has a place of its own`);
  tw.do((x) => giveAP(x, uid, 3));
  tw.do((x) => {
    const xv = x.vehicles.find((o) => o.uid === vid);
    putBody(x, uid, xv.lf.x + LF.BODY[type].r + 0.01, xv.lf.z);
    x.heroes.find((o) => o.uid === uid).lf.y = xv.lf.y;
  });
  const br = LF.can(tw.m, { t: 'board', uid, vid });
  const dr = LF.can(tw.m, { t: 'drive', uid, x: 1, z: 0 });
  tw.do((x) => putBody(x, uid, down[0].lf.x, down[0].lf.z));
  const r1 = tw.m.round;
  n = 0;
  while (tw.m.round < r1 + 2 && n++ < 500) tw.step([]);
  ok(
    !br.ok && br.why === 'wrecked' && !dr.ok && V0().hull === 0 && !tw.m.over,
    `${name}: a wreck is never boarded, driven or mended, and the mission goes on on foot`,
    `board: ${br.why}; drive: ${dr.why}`,
  );
  // on foot, the pilot still walks
  tw.do((x) => giveAP(x, uid, 1));
  const w0 = { x: H().lf.x, z: H().lf.z };
  tw.step([{ t: 'move', uid, x: 0, z: 1 }], 20);
  tw.step([{ t: 'move', uid, x: 0, z: 0 }]);
  ok(Math.hypot(H().lf.x - w0.x, H().lf.z - w0.z) > 0.004, `${name}: its pilot walks on`);
  tw.sync('the wreck');
}

/* ───────────────────────────── land that is changed ───────────────────────────── */
/** The kinds along a straight line now, measured (not from the raster). */
function along(m, L, y) {
  const seen = {};
  for (let t = 0; t <= 1.0001; t += 0.002 / L.len)
    seen[V.kindAt(m, L.ax + (L.bx - L.ax) * t, L.az + (L.bz - L.az) * t, y == null ? null : y)] = true;
  return Object.keys(seen);
}
function settle(tw) {
  let n = 0;
  while (LF.rt(tw.m).live && n++ < 900) tw.step([]);
}
/** Cast on the middle of a drive, then drive it: the vehicle goes on if every ground on the way is its own. */
function shaped(tw, R, type, tag, cast, opt) {
  const d = def(type);
  const name = `${tag} ${d.name}`;
  const vid = veh(tw.m, type).uid;
  const V0 = () => tw.m.vehicles.find((o) => o.uid === vid);
  const uid = V0().driver;
  const home = d.ground.includes('open') && !opt.water ? 'open' : 'water';
  const L = line(R, [home], home, true, 0.1, opt.skip || 0, tw.m, vid);
  if (!L) return console.log(`info ${name}: no straight ${home} drive for a ${cast} on this site`);
  const mx = (L.ax + L.bx) / 2;
  const mz = (L.az + L.bz) / 2;
  tw.do((x) => {
    stop(x);
    putVehicle(x, vid, L.ax, L.az);
  });
  const before = along(tw.m, L);
  let casts = 0;
  const want = (m) => (opt.until ? opt.until(V.kindAt(m, mx, mz, null), along(m, L)) : true);
  do {
    tw.do((x) => LF.castLand(x, { cast, x: mx, z: mz, r: opt.r, p: opt.p, dx: -L.dz, dy: -0.3, dz: L.dx }));
    casts++;
    settle(tw);
  } while (!want(tw.m) && casts < 6);
  const kinds = along(tw.m, L);
  const through = kinds.every((k) => d.ground.includes(k));
  const hull0 = V0().hull;
  const s = run(tw, vid, uid, L, 320);
  const made = kinds.filter((k) => !before.includes(k));
  if (through)
    ok(
      s.near < 0.003 && s.v.hull === hull0,
      `${name}: after ${casts} ${cast}${casts > 1 ? 's' : ''} the way is ${kinds.join(' and ')}, and it drives through`,
      `made: ${made.join(', ') || 'nothing new'}`,
    );
  else
    ok(
      s.near > 0.006 &&
        s.speed === 0 &&
        /^cannot cross/.test(s.why) &&
        s.v.hull === hull0 &&
        Object.keys(s.kinds).every((k) => d.ground.includes(k)),
      `${name}: after ${casts} ${cast}${casts > 1 ? 's' : ''} there is ${made.join(' and ') || kinds.join(', ')} in the way, and it stops at the edge, unharmed`,
      `${s.why}; ${f3(s.near)} short`,
    );
  return { kinds, made, through, casts };
}

/* ───────────────────────────── scenes ───────────────────────────── */
let R_SALT = null;
let R_DELTA = null;
let R_PROVE = null;
const withAll = (m, fn) => {
  quiet(m);
  if (fn) fn(m);
  return m;
};

section('salt', () => {
  // the sample Crossing: open and rough ground, and trenches; the wind blows (and moves no vehicle)
  for (const type of ['runner', 'crawler', 'wing', 'skiff']) {
    const m = withAll(salt([type, type === 'crawler' ? 'runner' : 'crawler']));
    if (!R_SALT) {
      R_SALT = raster(m);
      ok(
        R_SALT.count.open > 0 && R_SALT.count.rough > 0 && R_SALT.count.gap > 0 && !R_SALT.count.water,
        'the sample Crossing has open and rough ground and gaps, measured on the land',
        J(R_SALT.count),
      );
    }
    const tw = twin(m, 'Crossing (salt flat)');
    life(tw, R_SALT, type, 'Crossing (salt flat):');
    cards(tw, type, 'Crossing (salt flat):');
    hull(tw, R_SALT, type, 'Crossing (salt flat):');
  }
  // a Diver has no water here: the engine leaves it at home, and nothing needs it
  const m = withAll(salt(['diver', 'crawler']));
  const h = m.heroes[0];
  const r = [LF.can(m, { t: 'drive', uid: h.uid, x: 1, z: 0 }), LF.can(m, { t: 'leave', uid: h.uid })];
  const x0 = h.lf.x;
  for (let i = 0; i < 30; i++) LF.step(m, i ? [] : [{ t: 'move', uid: h.uid, x: 1, z: 0 }]);
  ok(
    !veh(m, 'diver') &&
      h.ride == null &&
      r.every((q) => !q.ok && q.why === 'not inside a vehicle') &&
      h.lf.x > x0 + 0.02 &&
      !wrong(m),
    'Crossing (salt flat): a Diver with no water to stand in is not brought, and its pilot walks',
    r.map((q) => q.why).join('; '),
  );
});

section('wind', () => {
  const m = salt(['runner', 'crawler']);
  for (const e of m.enemies) ((e.alive = false), (e.intent = null));
  m.spawns = [];
  m.clock = null;
  const at = J(m.vehicles.map((v) => [v.lf.x, v.lf.z]));
  const round = m.round;
  let wind = 0;
  let n = 0;
  while (m.round < round + 2 && n++ < 500) for (const e of LF.step(m, [])) if (e.t === 'wind') wind++;
  ok(
    m.place.weather === 'wind' &&
      wind >= 2 &&
      J(m.vehicles.map((v) => [v.lf.x, v.lf.z])) === at &&
      m.heroes.every((h) => h.ride != null),
    'the wind of the salt flat blows two beats and moves no vehicle and no rider',
    `${wind} gusts`,
  );
});

section('delta', () => {
  // a Crossing with water: the Skiff sets out with its pilot, the Diver waits on the nearest water
  for (const type of ['skiff', 'diver', 'wing', 'crawler', 'runner']) {
    const m = withAll(delta([type, type === 'skiff' ? 'diver' : 'skiff']));
    if (!R_DELTA) {
      R_DELTA = raster(m);
      ok(
        R_DELTA.count.open > 0 && R_DELTA.count.rough > 0 && R_DELTA.count.water > 0,
        'the Reed Delta Crossing has open and rough ground and water, measured on the land',
        J(R_DELTA.count),
      );
    }
    if (type === 'diver') {
      const v = veh(m, 'diver');
      ok(
        v &&
          v.driver == null &&
          m.heroes[0].ride == null &&
          V.kindAt(m, v.lf.x, v.lf.z, null) === 'water' &&
          v.owner === 0,
        'Crossing (Reed Delta): a Diver that cannot stand on its pilot’s start waits, parked, on the nearest water',
      );
    }
    const tw = twin(m, 'Crossing (Reed Delta)');
    life(tw, R_DELTA, type, 'Crossing (Reed Delta):');
    if (type === 'skiff' || type === 'diver') {
      cards(tw, type, 'Crossing (Reed Delta):');
      hull(tw, R_DELTA, type, 'Crossing (Reed Delta):');
    }
  }
});

section('shaped', () => {
  // ground changed by LF.castLand: a rift, a blast, a raise, in front of each vehicle
  const got = { gap: 0, rough: 0, land: 0, stopped: 0, through: 0 };
  const note = (r) => {
    if (!r) return;
    if (r.made.includes('gap')) got.gap++;
    if (r.made.includes('rough')) got.rough++;
    if (r.made.includes('open') || r.made.includes('rough')) got.land++;
    if (r.through) got.through++;
    else got.stopped++;
  };
  for (const type of ['runner', 'crawler', 'wing', 'skiff']) {
    const base = withAll(salt([type, type === 'crawler' ? 'runner' : 'crawler']));
    if (!R_SALT) R_SALT = raster(base);
    let tw = twin(copy(base), 'shaped land');
    note(shaped(tw, R_SALT, type, 'rift:', 'rift', { r: 0.02, p: 0.6, until: (k, all) => all.includes('gap') }));
    tw.sync(`${type}: a rift across its way`);
    tw = twin(copy(base), 'shaped land');
    note(
      shaped(tw, R_SALT, type, 'blast:', 'blast', {
        r: 0.015,
        p: 0.5,
        until: (k, all) => all.includes('rough') || all.includes('gap'),
      }),
    );
    tw.sync(`${type}: a blast in its way`);
    tw = twin(copy(base), 'shaped land');
    note(shaped(tw, R_SALT, type, 'raise:', 'raise', { r: 0.015, p: 0.6 }));
    tw.sync(`${type}: a raise in its way`);
    tw = twin(copy(base), 'shaped land');
    note(shaped(tw, R_SALT, type, 'broad raise:', 'raise', { r: 0.03, p: 1 }));
    tw.sync(`${type}: a broad raise in its way`);
  }
  for (const type of ['diver', 'skiff', 'wing']) {
    const base = withAll(delta([type, type === 'skiff' ? 'diver' : 'skiff']));
    if (!R_DELTA) R_DELTA = raster(base);
    const tw = twin(copy(base), 'shaped land');
    seat(tw, type, 0);
    note(
      shaped(tw, R_DELTA, type, 'raise in the water:', 'raise', {
        r: 0.03,
        p: 1,
        water: true,
        until: (k) => k !== 'water',
      }),
    );
    tw.sync(`${type}: an island raised in its way`);
  }
  ok(
    got.gap >= 3 && got.rough >= 1 && got.land >= 3 && got.stopped >= 4 && got.through >= 4,
    'between them the casts made gaps, rough ground and dry land, stopped vehicles and let vehicles through',
    J(got),
  );

  // the land changes under a parked vehicle: it stays put, whole, and cannot drive until it can
  const m = withAll(delta(['diver', 'skiff']));
  const tw = twin(m, 'shaped land');
  const uid = seat(tw, 'diver', 0);
  const vid = veh(tw.m, 'diver').uid;
  const V0 = () => tw.m.vehicles.find((o) => o.uid === vid);
  const L = line(R_DELTA, ['water'], 'water', true, 0.08, 0, tw.m, vid);
  tw.do((x) => putVehicle(x, vid, L.ax, L.az));
  tw.step([], 2);
  const at = { x: V0().lf.x, z: V0().lf.z };
  let casts = 0;
  while (V.kindAt(tw.m, at.x, at.z, null) === 'water' && casts++ < 6) {
    tw.do((x) => LF.castLand(x, { cast: 'raise', x: at.x, z: at.z, r: 0.03, p: 1 }));
    settle(tw);
  }
  const under = V.kindAt(tw.m, at.x, at.z, null);
  calm(tw, 40);
  tw.do((x) => giveAP(x, uid, 3));
  tw.step([{ t: 'drive', uid, x: L.dx, z: L.dz }], 30);
  const info = V.info(tw.m, V0());
  ok(
    under !== 'water' &&
      V0().lf.x === at.x &&
      V0().lf.z === at.z &&
      V0().hull === def('diver').hull &&
      /^stuck on/.test(V0().lf.why) &&
      !info.canStand &&
      ap(tw.m.heroes.find((o) => o.uid === uid)) === 3 &&
      Math.abs(V0().lf.y - LF.ground(tw.m, at.x, at.z, null)) < 1e-5,
    `a Diver whose water is raised into ${under} ground stays put, whole, on the new ground, and spends nothing`,
    `${V0().lf.why} after ${casts} raises`,
  );
  tw.exec({ t: 'drive', uid, x: 0, z: 0 });
  tw.sync('a Diver left dry');
  let blasts = 0;
  while (V.kindAt(tw.m, at.x, at.z, null) !== 'water' && blasts++ < 8) {
    tw.do((x) => LF.castLand(x, { cast: 'blast', x: at.x, z: at.z, r: 0.03, p: 1 }));
    settle(tw);
  }
  const stayed = V0().lf.x === at.x && V0().lf.z === at.z;
  tw.do((x) => giveAP(x, uid, 3));
  tw.step([{ t: 'drive', uid, x: L.dx, z: L.dz }], 12);
  ok(
    stayed &&
      V.kindAt(tw.m, at.x, at.z, null) === 'water' &&
      Math.hypot(V0().lf.x - at.x, V0().lf.z - at.z) > 0.02 &&
      V0().lf.why === '',
    'when the ground is blasted back under the water it drives again from where it stayed',
    `${blasts} blasts`,
  );
  tw.exec({ t: 'drive', uid, x: 0, z: 0 });
  tw.sync('a Diver afloat again');
  // a Runner with a rift cut under it
  const m2 = withAll(salt(['runner', 'crawler']));
  const tw2 = twin(m2, 'shaped land');
  const v2 = veh(m2, 'runner');
  const L2 = line(R_SALT, ['open'], 'open', true, 0.08, 0, tw2.m, v2.uid);
  tw2.do((x) => putVehicle(x, v2.uid, L2.ax, L2.az));
  tw2.do((x) => LF.castLand(x, { cast: 'rift', x: L2.ax, z: L2.az, r: 0.02, p: 0.7, dx: -L2.dz, dy: -0.3, dz: L2.dx }));
  settle(tw2);
  const u2 = v2.driver;
  tw2.do((x) => giveAP(x, u2, 3));
  tw2.step([{ t: 'drive', uid: u2, x: L2.dx, z: L2.dz }], 20);
  const R2 = tw2.m.vehicles.find((o) => o.uid === v2.uid);
  const k2 = V.kindAt(tw2.m, R2.lf.x, R2.lf.z, R2.lf.y);
  const out = LF.can(tw2.m, { t: 'leave', uid: u2 });
  ok(
    k2 !== 'open' &&
      R2.lf.x === L2.ax &&
      R2.lf.z === L2.az &&
      /^stuck on/.test(R2.lf.why) &&
      R2.hull === def('runner').hull &&
      out.ok,
    `a Runner with a rift cut under it stands on ${k2}, cannot drive, is not harmed, and its pilot can still get out`,
    R2.lf.why,
  );
  tw2.sync('a Runner in a rift');
  // a deeper rift: nothing within a step of its deck, and its pilot, who cannot shape the land from a seat, still climbs out
  const m3 = withAll(salt(['runner', 'crawler']));
  const tw3 = twin(m3, 'shaped land');
  const v3 = veh(m3, 'runner');
  const u3 = v3.driver;
  tw3.do((x) => putVehicle(x, v3.uid, L2.ax, L2.az));
  const top = LF.ground(tw3.m, L2.ax, L2.az, null);
  tw3.do((x) => LF.castLand(x, { cast: 'rift', x: L2.ax, z: L2.az, r: 0.03, p: 1, dx: -L2.dz, dy: -0.3, dz: L2.dx }));
  settle(tw3);
  calm(tw3, 20);
  tw3.do((x) => giveAP(x, u3, 2));
  const R3 = () => tw3.m.vehicles.find((o) => o.uid === v3.uid);
  const P3 = () => tw3.m.heroes.find((o) => o.uid === u3);
  const deck3 = R3().lf.y + R3().lf.airY;
  const cast3 = LF.can(tw3.m, { t: 'shape', uid: u3, cast: 'raise' });
  tw3.step([{ t: 'drive', uid: u3, x: L2.dx, z: L2.dz }], 10);
  const stuck3 = /^stuck on/.test(R3().lf.why) && R3().lf.x === L2.ax && ap(P3()) === 2;
  const why3 = R3().lf.why;
  const out3 = tw3.exec({ t: 'leave', uid: u3 });
  tw3.step([{ t: 'move', uid: u3, x: 0, z: 0 }], 3);
  const k3 = V.kindAt(tw3.m, P3().lf.x, P3().lf.z, P3().lf.y);
  ok(
    top - deck3 > K.STEP_Y &&
      stuck3 &&
      out3.ok &&
      P3().ride == null &&
      ap(P3()) === 1 &&
      T.TERRAIN[k3].foot &&
      P3().lf.y - deck3 > K.STEP_Y &&
      R3().hull === def('runner').hull,
    `a Runner at the bottom of a rift ${((top - deck3) * 100).toFixed(1)} m deep cannot drive, and its pilot climbs out onto ${k3} ground for 1 AP: a stranded vehicle never holds its pilot`,
    `${why3}; from a seat the Shaper says: ${cast3.ok ? 'allowed' : cast3.why}`,
  );
  tw3.sync('a Runner deep in a rift');
});

section('proving', () => {
  // all five parked with no owner, for anyone to board; a squad of four to fill the seats
  const m = withAll(proving(['cavitt', 'ossa', 'marish', 'veil']));
  R_PROVE = raster(m);
  ok(
    J(m.vehicles.map((v) => v.type)) === J(TYPES) &&
      m.vehicles.every((v) => v.owner == null && v.driver == null && v.hull === def(v.type).hull && v.lf) &&
      m.heroes.every((h) => h.ride == null) &&
      m.lf.proving,
    'the Proving Ground parks all five with no owner and nobody in them',
    m.vehicles.map((v) => `${v.type} on ${V.kindAt(m, v.lf.x, v.lf.z, null)}`).join(', '),
  );
  ok(
    m.vehicles.every((v) => V.canGo(m, v, v.lf.x, v.lf.z)),
    'each is parked on ground it can stand on',
  );
  for (const type of TYPES) {
    const tw = twin(copy(m), 'Proving Ground');
    life(tw, R_PROVE, type, 'Proving Ground:');
    cards(tw, type, 'Proving Ground:');
    hull(tw, R_PROVE, type, 'Proving Ground:');
  }
  // seats: a full vehicle refuses a boarder; the controls pass on; an empty vehicle is parked
  const tw0 = { m };
  for (const type of TYPES) {
    const d = def(type);
    // three pilots fill any seat on the Proving Ground but the Crawler's: four pilots take four Crawlers on a Crossing
    const four = d.seats >= tw0.m.heroes.length;
    const where = four ? 'Crossing (four pilots)' : 'Proving Ground';
    const tw = four
      ? twin(withAll(delta(['crawler', 'crawler', 'crawler', 'crawler'], ['cavitt', 'ossa', 'marish', 'veil'])), where)
      : twin(copy(m), where);
    const Rs = four ? raster(tw.m) : R_PROVE;
    const vid = veh(tw.m, type).uid;
    const V0 = () => tw.m.vehicles.find((o) => o.uid === vid);
    const ids = [];
    for (let i = 0; i < d.seats; i++) ids.push(seat(tw, type, i));
    tw.step([], 2);
    const extra = tw.m.heroes[d.seats];
    calm(tw, 30);
    beside(tw, extra.uid, vid, -1);
    tw.do((x) => giveAP(x, extra.uid, 2));
    const full = tw.exec({ t: 'board', uid: extra.uid, vid });
    ok(
      tw.m.heroes.filter((h) => h.ride === vid).length === d.seats &&
        V0().driver === ids[0] &&
        !full.ok &&
        full.why === 'no free seat' &&
        ap(tw.m.heroes[d.seats]) === 2 &&
        tw.ev !== null,
      `${where}: the ${d.name} takes ${d.seats} and refuses one more`,
      full.why,
    );
    if (d.seats > 1) {
      // a passenger does not steer; the driver's own card is the driver's; any seat's card is paid by who plays it
      tw.do((x) => {
        giveAP(x, ids[1], 3);
        giveAP(x, ids[0], 3);
      });
      const steer = tw.exec({ t: 'drive', uid: ids[1], x: 1, z: 0 });
      const dc = d.cards.find((c) => c.seat === 'driver');
      const ac = d.cards.find((c) => c.seat === 'any');
      const notMine = LF.can(tw.m, { t: 'vcard', uid: ids[1], i: dc.id });
      const eid = tw.do((x) => {
        const xv = x.vehicles.find((o) => o.uid === vid);
        const far = ac.tgt === 'foe_any';
        const xh = x.heroes.find((o) => o.uid === ids[1]);
        let at = [xv.lf.x + 0.1, xv.lf.z];
        for (let a = 0; a < 16; a++) {
          const px = xv.lf.x + Math.cos((a * Math.PI) / 8) * (far ? 0.3 : 0.1);
          const pz = xv.lf.z + Math.sin((a * Math.PI) / 8) * (far ? 0.3 : 0.1);
          if (!LF.Site.inFence(x.lf.site, px, pz)) continue;
          if (far || LF.sight(x, xh.lf.x, xh.lf.y + K.EYE, xh.lf.z, px, LF.ground(x, px, pz, null) + 0.008, pz)) {
            at = [px, pz];
            break;
          }
        }
        return dummy(x, at[0], at[1], 40);
      });
      const gun = tw.exec({ t: 'vcard', uid: ids[1], i: ac.id, target: eid });
      const second = LF.can(tw.m, { t: 'vcard', uid: ids[0], i: ac.id, target: eid });
      const P = (id) => tw.m.heroes.find((o) => o.uid === id);
      ok(
        !steer.ok &&
          steer.why === 'someone else is driving' &&
          !notMine.ok &&
          /driver/.test(notMine.why) &&
          gun.ok &&
          ap(P(ids[1])) === 3 - ac.ap &&
          ap(P(ids[0])) === 3 &&
          !second.ok &&
          second.why === 'once a beat',
        `${where}: in the ${d.name} a passenger cannot steer or play ${dc.n}, plays ${ac.n} from its own dice, and that is the vehicle's once this beat`,
        `${steer.why}; ${notMine.why}; ${gun.ok ? 'fired' : gun.why}; ${second.why}`,
      );
      tw.do((x) => (x.enemies.find((o) => o.uid === eid).alive = false));
      // the passenger's stale wish, then the driver gets out
      tw.do((x) => {
        const p = x.heroes.find((o) => o.uid === ids[1]);
        p.lf.vx = 1;
        p.lf.vz = 0;
        giveAP(x, ids[0], 1);
      });
      const spot = V.exitSpot(tw.m, P(ids[0]), null);
      if (!spot) {
        const b = bankOf(tw, Rs, vid);
        tw.do((x) => putVehicle(x, vid, b.x, b.z));
        tw.step([], 2);
      }
      const at = J([V0().lf.x, V0().lf.z]);
      const out = tw.exec({ t: 'leave', uid: ids[0] });
      tw.step([], 5);
      ok(
        out.ok && V0().driver === ids[1] && P(ids[1]).lf.vx === 0 && J([V0().lf.x, V0().lf.z]) === at,
        `${where}: when the ${d.name}'s driver gets out the next rider has the controls, and it does not drive off on an old wish`,
      );
      for (let i = 1; i < d.seats; i++) {
        tw.do((x) => giveAP(x, ids[i], 1));
        tw.exec({ t: 'leave', uid: ids[i] });
      }
      tw.step([], 2);
      ok(
        V0().driver == null && !tw.m.heroes.some((h) => h.ride === vid) && V0().lf.speed === 0,
        `${where}: with nobody inside the ${d.name} is parked`,
      );
    }
    tw.sync(`${type}: seats and controls`);
  }
});

section('way', () => {
  // a vehicle is never driven through a foe or another vehicle, pays nothing for trying, and can always back away
  const m = withAll(proving(['cavitt', 'ossa']));
  const R = R_PROVE || raster(m);
  for (const what of ['a foe', 'a parked vehicle']) {
    const tw = twin(copy(m), 'in the way');
    const uid = seat(tw, 'runner', 0);
    const vid = veh(tw.m, 'runner').uid;
    const V0 = () => tw.m.vehicles.find((o) => o.uid === vid);
    const L = line(R, ['open'], 'open', true, 0.1, 0, tw.m, vid);
    if (!ok(!!L, `in the way: the Proving Ground has a clear open run for ${what}`)) continue;
    const other = veh(tw.m, 'skiff').uid;
    const r = tw.do((x) => {
      stop(x);
      putVehicle(x, vid, L.ax, L.az);
      if (what === 'a foe')
        return x.enemies.find((o) => o.uid === dummy(x, L.ax + L.dx * 0.05, L.az + L.dz * 0.05, 40)).lf.r;
      putVehicle(x, other, L.ax + L.dx * 0.05, L.az + L.dz * 0.05);
      return LF.BODY.skiff.r;
    });
    calm(tw, 80);
    tw.do((x) => giveAP(x, uid, 1));
    tw.step(() => (still(tw.m), still(tw.s), []), 1);
    tw.step([{ t: 'drive', uid, x: L.dx, z: L.dz }]);
    tw.step(() => (still(tw.m), still(tw.s), []), 45);
    const gap = Math.hypot(V0().lf.x - (L.ax + L.dx * 0.05), V0().lf.z - (L.az + L.dz * 0.05)) - r - LF.BODY.runner.r;
    const left = V0().lf.left;
    const held =
      V0().lf.speed === 0 &&
      V0().lf.why === 'something is in the way' &&
      gap > -1e-9 &&
      gap < pace('runner') + 1e-9 &&
      left > 0 &&
      ap(tw.m.heroes.find((o) => o.uid === uid)) === 0;
    tw.step([{ t: 'drive', uid, x: -L.dx, z: -L.dz }], 6);
    ok(
      held && V0().lf.speed > 0 && V0().lf.why === '' && V0().lf.left < left,
      `in the way: a Runner stops against ${what}, keeps the distance it bought, and backs away on it`,
      `${f3(gap)} from it; ${f3(left)} in hand`,
    );
    tw.exec({ t: 'drive', uid, x: 0, z: 0 });
    tw.sync(`stopped by ${what}`);
  }
});

section('wrecks', () => {
  // a Skiff wrecked out on the water, a Wing wrecked over a trench: the riders come down on ground they can stand on
  if (!R_DELTA) R_DELTA = raster(withAll(delta(['skiff', 'diver'])));
  if (!R_SALT) R_SALT = raster(withAll(salt(['runner', 'crawler'])));
  const sea = (() => {
    const f = R_DELTA.f;
    let best = null;
    for (let x = f.x0 + 0.04; x <= f.x1 - 0.04; x += 0.008)
      for (let z = f.z0 + 0.04; z <= f.z1 - 0.04; z += 0.008) {
        let r = 0;
        while (
          r < 0.2 &&
          [0, 1, 2, 3, 4, 5, 6, 7].every(
            (a) => R_DELTA.at(x + Math.cos((a * Math.PI) / 4) * r, z + Math.sin((a * Math.PI) / 4) * r) === 'water',
          )
        )
          r += 0.008;
        if (!best || r > best.r) best = { x, z, r };
      }
    return best;
  })();
  const cases = [
    ['a Skiff with two aboard, out on the water', delta(['skiff', 'diver']), 'skiff', sea, 2],
    ['a Wing over a trench', salt(['wing', 'crawler']), 'wing', null, 1],
  ];
  for (const [what, m, type, at, n] of cases) {
    withAll(m);
    const tw = twin(m, 'wrecks');
    const ids = [];
    for (let i = 0; i < n; i++) ids.push(seat(tw, type, i));
    const vid = veh(tw.m, type).uid;
    let p = at;
    if (!p) {
      const g = Object.values(tw.m.lf.site.pads).find((q) => q.kind === 'gap');
      p = { x: g.x, z: g.z, r: 0 };
    }
    tw.do((x) => putVehicle(x, vid, p.x, p.z));
    tw.step([], 3);
    const V0 = () => tw.m.vehicles.find((o) => o.uid === vid);
    const deck = V0().lf.y + V0().lf.airY;
    const noExit = LF.can(tw.m, { t: 'leave', uid: ids[0] });
    tw.do((x) => {
      const e = x.enemies[0];
      e.alive = true;
      let guard = 0;
      while (x.vehicles.find((o) => o.uid === vid).hull > 0 && guard++ < 20)
        LF.hurt(
          x,
          e,
          x.heroes.find((o) => o.uid === ids[0]),
          3,
          { kind: 'melee' },
        );
      e.alive = false;
    });
    tw.step([], 3);
    const down = ids.map((id) => tw.m.heroes.find((o) => o.uid === id));
    const st = down.map((o) => ({
      k: V.kindAt(tw.m, o.lf.x, o.lf.z, o.lf.y),
      site: LF.Site.kindAt(tw.m.lf.site, o.lf.x, o.lf.z),
      far: Math.hypot(o.lf.x - p.x, o.lf.z - p.z),
      y: o.lf.y,
    }));
    ok(
      V0().hull === 0 &&
        V0().lf.airY === 0 &&
        down.every((o) => o.ride == null && !o.downed) &&
        st.every((s) => T.TERRAIN[s.k].foot && s.site !== 'water' && s.site !== 'gap') &&
        (type !== 'wing' || st.every((s) => s.y > deck - 0.02)),
      `${what} (${noExit.ok ? 'ground in reach' : 'no way out: ' + noExit.why}), wrecked: its riders are set down on the nearest ground they can stand on`,
      st.map((s) => `${s.k}, ${f3(s.far)} away`).join('; ') + (at ? `; the water is ${f3(at.r)} wide about it` : ''),
    );
    tw.sync(what);
  }
});

section('determinism', () => {
  // the same script twice from nothing, and once more through a JSON copy every 37 ticks
  const script = (m, i) => {
    const out = [];
    const a = m.heroes[0];
    const b = m.heroes[1];
    if (i === 0) out.push({ t: 'drive', uid: a.uid, x: 1, z: 0.2 }, { t: 'drive', uid: b.uid, x: 1, z: -0.3 });
    if (i === 90) out.push({ t: 'drive', uid: a.uid, x: 0, z: 1 }, { t: 'vcard', uid: b.uid, i: 0 });
    if (i === 200) out.push({ t: 'leave', uid: a.uid }, { t: 'drive', uid: b.uid, x: -1, z: 0.5 });
    if (i === 230) out.push({ t: 'move', uid: a.uid, x: 1, z: 0 });
    if (i === 300)
      out.push({ t: 'board', uid: a.uid, vid: m.vehicles[0].uid }, { t: 'shape', uid: a.uid, cast: 'raise' });
    if (i === 320) out.push({ t: 'drive', uid: a.uid, x: -1, z: 0 }, { t: 'drive', uid: b.uid, auto: false });
    if (i === 420) out.push({ t: 'drive', uid: b.uid, buy: true, x: 0, z: 1 });
    return out;
  };
  const play = (viaJson) => {
    let m = salt(['runner', 'crawler']);
    m.clock = null;
    const ev = [];
    let bad = null;
    for (let i = 0; i < 620 && !m.over; i++) {
      if (viaJson && i % 37 === 0) m = copy(m);
      if (i === 150)
        LF.castLand(m, { cast: 'blast', x: m.vehicles[1].lf.x + 0.03, z: m.vehicles[1].lf.z, r: 0.02, p: 0.6 });
      ev.push(J(LF.step(m, script(m, i))));
      bad = bad || wrong(m, null);
    }
    return { h: hash(m), ev: crypto.createHash('md5').update(ev.join('\n')).digest('hex'), bad, m };
  };
  const a = play(false);
  const b = play(false);
  const c = play(true);
  ok(
    a.h === b.h && a.ev === b.ev,
    'a Crossing with its foes, played twice from the same seed and commands, is the same to the byte',
    a.h,
  );
  ok(a.h === c.h && a.ev === c.ev, 'and the same again when the mission goes through JSON every 37 ticks', c.h);
  ok(
    !a.bad,
    'pool + banked = 15 and plain state on every one of its ticks',
    a.bad || `${a.m.lf.tick} ticks, beat ${a.m.round}, hulls ${a.m.vehicles.map((v) => v.hull).join('/')}`,
  );
});

section('refusals', () => {
  // a refused command changes nothing at all
  const m = withAll(proving(['cavitt', 'ossa']));
  LF.step(m, []);
  const h = m.heroes[0];
  const v = veh(m, 'runner');
  const cmds = [
    { t: 'board', uid: h.uid, vid: v.uid },
    { t: 'board', uid: h.uid, vid: 99999 },
    { t: 'board', uid: h.uid, vid: 'constructor' },
    { t: 'board', uid: h.uid },
    { t: 'leave', uid: h.uid },
    { t: 'leave', uid: h.uid, vid: v.uid },
    { t: 'drive', uid: h.uid, x: 1, z: 0 },
    { t: 'drive', uid: h.uid, buy: true },
    { t: 'drive', uid: h.uid, x: NaN, z: 1 },
    { t: 'vcard', uid: h.uid, i: 0 },
    { t: 'vcard', uid: h.uid, i: 'ram' },
  ];
  const before = hash(m);
  const why = cmds.map((c) => LF.exec(m, c));
  ok(
    why.every((r) => !r.ok && typeof r.why === 'string' && r.why) && hash(m) === before,
    `${cmds.length} refused vehicle commands change nothing`,
    why.map((r) => r.why).join(' | '),
  );
  const can = cmds.map((c) => LF.can(m, c));
  ok(hash(m) === before && can.every((r) => !r.ok), 'LF.can answers them without changing anything');
  // a pilot who is a seat away, a seat taken, a mission with no vehicles at all
  const s = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'spec.pair.swarm.json'), 'utf8'));
  const plain = LF.newMission(newRun(SQUAD, SEED), s.spec, { archetype: s.archetype, tier: s.tier, seed: s.seed });
  const none = [
    LF.can(plain, { t: 'board', uid: plain.heroes[0].uid, vid: 1 }),
    LF.can(plain, { t: 'drive', uid: plain.heroes[0].uid, x: 1, z: 0 }),
    LF.can(plain, { t: 'leave', uid: plain.heroes[0].uid }),
  ];
  for (let i = 0; i < 40; i++) LF.step(plain, []);
  ok(
    none.every((r) => !r.ok) && !(plain.vehicles || []).length && !wrong(plain, null),
    'a mission with no vehicles runs as before and refuses the three commands',
    none.map((r) => r.why).join(' | '),
  );
});

/* ───────────────────────────── the review ─────────────────────────────
 * One or two assertions for each defect the review of this file fixed, so that none comes back.
 */
section('review', () => {
  const moved = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const at = (o) => ({ x: o.lf.x, z: o.lf.z });
  const drives = (ev) => ev.filter((e) => e.t === 'drive').length;

  /* 1. a walk is not a wish to drive: boarding on the move neither moves the vehicle nor buys a stretch */
  {
    const tw = twin(withAll(salt(['runner', 'crawler'])), 'review: doors');
    const h = hero(tw.m, 0);
    const vid = veh(tw.m, 'runner').uid;
    const V0 = () => tw.m.vehicles.find((o) => o.uid === vid);
    beside(tw, h.uid, vid, 1);
    calm(tw, 150);
    tw.do((x) => giveAP(x, h.uid, 3));
    const v0 = at(V0());
    tw.step([{ t: 'move', uid: h.uid, x: -1, z: 0 }], 2);
    const walking = h.lf.vx;
    const ev = tw.step([{ t: 'board', uid: h.uid, vid }]).concat(tw.step([], 40));
    ok(
      walking === -1 &&
        h.ride === vid &&
        V0().driver === h.uid &&
        moved(at(V0()), v0) === 0 &&
        V0().lf.left === 0 &&
        drives(ev) === 0 &&
        ap(h) === 2 &&
        h.lf.vx === 0 &&
        h.lf.vz === 0,
      'review: a pilot who boards while walking takes the controls of a vehicle that stays where it is: 1 AP, and no stretch bought',
      `walked at ${walking}; then ${f3(moved(at(V0()), v0))} driven, ${drives(ev)} bought, ${ap(h)} AP of 3 left`,
    );
    /* 2. getting out while steering does not leave the pilot walking */
    tw.step([{ t: 'drive', uid: h.uid, x: 1, z: 0 }], 6);
    const drove = moved(at(V0()), v0);
    const wish = h.lf.vx;
    const out = tw.step([{ t: 'leave', uid: h.uid }]);
    const p0 = at(h);
    const v1 = at(V0());
    tw.step([], 30);
    ok(
      drove > 0.02 &&
        wish === 1 &&
        out.some((e) => e.t === 'leave') &&
        h.ride == null &&
        moved(at(h), p0) === 0 &&
        h.lf.vx === 0 &&
        moved(at(V0()), v1) === 0 &&
        V0().driver == null &&
        ap(h) === 0,
      'review: a driver who gets out while steering stands where it stepped out, and the vehicle is parked',
      `drove ${f3(drove)} steering at ${wish}; out, then walked ${f3(moved(at(h), p0))} in a second`,
    );
    /* 3. a steering wish however long keeps its direction; one that cannot be measured is refused */
    tw.do((x) => giveAP(x, h.uid, 3));
    tw.exec({ t: 'board', uid: h.uid, vid });
    const big = tw.exec({ t: 'drive', uid: h.uid, x: 1e300, z: -1e300 });
    const w1 = [h.lf.vx, h.lf.vz];
    const v2 = at(V0());
    tw.step([], 3);
    const d2 = { x: V0().lf.x - v2.x, z: V0().lf.z - v2.z };
    const huge = tw.exec({ t: 'drive', uid: h.uid, x: -1.7e308, z: 0 });
    const w2 = [h.lf.vx, h.lf.vz];
    const inf = LF.exec(copy(tw.m), { t: 'drive', uid: h.uid, x: Infinity, z: 0 });
    const nan = LF.exec(copy(tw.m), { t: 'drive', uid: h.uid, x: 1, z: NaN });
    ok(
      big.ok &&
        Math.abs(w1[0] - Math.SQRT1_2) < 1e-9 &&
        Math.abs(w1[1] + Math.SQRT1_2) < 1e-9 &&
        d2.x > 0.005 &&
        Math.abs(d2.x + d2.z) < 1e-9 &&
        huge.ok &&
        w2[0] === -1 &&
        w2[1] === 0 &&
        !inf.ok &&
        inf.why === 'no direction' &&
        !nan.ok &&
        nan.why === 'no direction',
      'review: a steering wish of any length is a wish of 1 in its own direction; one with no direction is refused',
      `(1e300, -1e300) steers ${f3(w1[0])}, ${f3(w1[1])} and went ${f3(d2.x)}, ${f3(d2.z)}; (-1.7e308, 0) steers ${w2}; Infinity: ${inf.why}; NaN: ${nan.why}`,
    );
    tw.exec({ t: 'drive', uid: h.uid, x: 0, z: 0 });
    tw.sync('boarding on the move, getting out while steering, a wish of any length');

    /* 4. a wreck's rider is seen: thrown clear, it is no longer Hidden, whichever kind of Hidden it was */
    tw.do((x) => {
      x.heroes[0].states.Hidden = { t: 3, canMove: true };
    });
    tw.exec({ t: 'drive', uid: h.uid, x: 1, z: 0 });
    tw.step([], 4);
    const hidDriving = !!h.states.Hidden;
    tw.do((x) => {
      const e = x.enemies[0];
      e.alive = true;
      let guard = 0;
      while (x.vehicles.find((o) => o.uid === vid).hull > 0 && guard++ < 20)
        LF.hurt(x, e, x.heroes[0], 3, { kind: 'melee' });
      e.alive = false;
    });
    const p1 = at(h);
    tw.step([], 20);
    ok(
      hidDriving &&
        V0().hull === 0 &&
        h.ride == null &&
        !h.states.Hidden &&
        !h.states[def('runner').ride || 'none'] &&
        h.lf.vx === 0 &&
        moved(at(h), p1) === 0,
      'review: a Hidden pilot who can move while Hidden stays Hidden driving, and is seen when the wreck throws it clear (and does not walk off)',
      `Hidden while driving: ${hidDriving}; after the wreck: ${!!h.states.Hidden}`,
    );
    tw.sync('a Hidden rider and a wreck');
  }

  /* 5. ground the site made open is open: nothing reads rough until something breaks it */
  for (const [name, make] of [
    ['the salt flat', () => salt(['runner', 'crawler'])],
    ['the Reed Delta', () => delta(['skiff', 'diver'])],
    ['the Proving Ground', () => proving(['cavitt', 'ossa', 'marish'])],
  ]) {
    const m = withAll(make());
    const f = m.lf.site.fence;
    const n = { open: 0, rough: 0, other: 0, siteRough: 0, siteRoughKept: 0 };
    for (let x = f.x0; x <= f.x1; x += 0.004)
      for (let z = f.z0; z <= f.z1; z += 0.004) {
        const site = LF.Site.kindAt(m.lf.site, x, z);
        const k = V.kindAt(m, x, z, null);
        if (site === 'open') n[k === 'open' ? 'open' : k === 'rough' ? 'rough' : 'other']++;
        if (site === 'rough') {
          n.siteRough++;
          if (k === 'rough') n.siteRoughKept++;
        }
      }
    ok(
      n.open > 500 && n.rough === 0 && (n.siteRough === 0 || n.siteRoughKept > 0),
      `review: on ${name} as it was made, no open ground reads rough`,
      `${n.open} open places read open, ${n.rough} rough, ${n.other} water or gap at an edge; ${n.siteRoughKept} of ${n.siteRough} rough places read rough`,
    );
  }

  /* 6. a vehicle on ground it cannot cross: it drives off the edge if a step ends on its own ground, and is
        stuck inside; nothing is bought while it is stuck, and its pilot is never held */
  {
    const tw = twin(withAll(salt(['runner', 'crawler'])), 'review: stuck');
    const h = hero(tw.m, 0);
    const vid = veh(tw.m, 'runner').uid;
    const V0 = () => tw.m.vehicles.find((o) => o.uid === vid);
    const R = { f: tw.m.lf.site.fence };
    const s = copy(tw.m);
    const sv = s.vehicles.find((o) => o.uid === vid);
    const p = pace('runner');
    let edge = null;
    let deep = null;
    const others = () => s.vehicles.filter((o) => o.uid !== vid).concat(s.heroes.filter((o) => o.ride == null));
    for (let x = R.f.x0 + 0.03; x <= R.f.x1 - 0.03 && !(edge && deep); x += 0.004)
      for (let z = R.f.z0 + 0.03; z <= R.f.z1 - 0.03 && !(edge && deep); z += 0.004) {
        if (V.kindAt(s, x, z, null) !== 'rough' || others().some((o) => Math.hypot(o.lf.x - x, o.lf.z - z) < 0.05))
          continue;
        putVehicle(s, vid, x, z);
        const ways = DIRS.map((d) => V.probe(s, sv.driver, d[0], d[1]));
        if (!edge) {
          const i = ways.findIndex((w) => w.ok && w.kind === 'open');
          if (i >= 0) edge = { x, z, d: DIRS[i] };
        }
        if (!deep && ways.every((w) => !w.ok && w.why === 'stuck on rough ground')) deep = { x, z };
      }
    if (!edge || !deep)
      ok(false, 'review: the salt flat has rough ground with an edge and a middle for a Runner', J({ edge, deep }));
    else {
      calm(tw, 150);
      tw.do((x) => {
        stop(x);
        putVehicle(x, vid, deep.x, deep.z);
        giveAP(x, h.uid, 3);
      });
      const seen = [];
      let bought = 0;
      for (const d of DIRS) {
        bought += drives(tw.step([{ t: 'drive', uid: h.uid, x: d[0], z: d[1] }], 3));
        seen.push(V0().lf.why);
      }
      const buy = LF.can(tw.m, { t: 'drive', uid: h.uid, buy: true });
      const parkedBuy = LF.can(tw.m, { t: 'drive', uid: h.uid, x: 0, z: 0, buy: true });
      const out = LF.can(tw.m, { t: 'leave', uid: h.uid });
      ok(
        moved(at(V0()), deep) === 0 &&
          seen.every((w) => w === 'stuck on rough ground') &&
          bought === 0 &&
          ap(h) === 3 &&
          !buy.ok &&
          buy.why === 'stuck on rough ground' &&
          !parkedBuy.ok &&
          parkedBuy.why === 'stuck on rough ground' &&
          out.ok,
        'review: a Runner in the middle of rough ground is stuck whichever way it steers: nothing is bought, by the tick or by hand, and its pilot can get out',
        `${seen.join(', ')}; buy: ${buy.why}; ${ap(h)} AP of 3`,
      );
      tw.do((x) => {
        stop(x);
        putVehicle(x, vid, edge.x, edge.z);
        giveAP(x, h.uid, 3);
      });
      const from = V.kindAt(tw.m, V0().lf.x, V0().lf.z, V0().lf.y);
      const ev = tw.step([{ t: 'drive', uid: h.uid, x: edge.d[0], z: edge.d[1] }], 4);
      const to = V.kindAt(tw.m, V0().lf.x, V0().lf.z, V0().lf.y);
      ok(
        from === 'rough' &&
          to === 'open' &&
          moved(at(V0()), edge) > p &&
          drives(ev) === 1 &&
          ap(h) === 2 &&
          V0().lf.why === '',
        'review: a Runner at the edge of rough ground drives off it onto open ground, for the price of any stretch',
        `from ${from} to ${to}, ${f3(moved(at(V0()), edge))} in four ticks, ${drives(ev)} bought`,
      );
      tw.exec({ t: 'drive', uid: h.uid, x: 0, z: 0 });
      tw.sync('stuck in the middle, off at the edge');
    }
  }

  /* 7. a boat over water deeper than a step is boarded from the surface (a swimmer's feet are on the bed) */
  {
    const tw = twin(withAll(delta(['skiff', 'diver'])), 'review: deep water');
    const h = hero(tw.m, 0);
    const vid = veh(tw.m, 'skiff').uid;
    const V0 = () => tw.m.vehicles.find((o) => o.uid === vid);
    const R = R_DELTA || raster(tw.m);
    const L = line(R, ['water'], 'water', true, 0.06, 0, tw.m, vid);
    if (!L) ok(false, 'review: the Reed Delta has a stretch of water');
    else {
      beside(tw, h.uid, vid, 1);
      const w = tw.m.lf.site.waterY;
      const sx = L.ax + V.size(V0()).r + LF.BODY.hero.r + 0.004;
      let casts = 0;
      tw.do((x) => putVehicle(x, vid, L.ax, L.az));
      do {
        tw.do((x) => LF.castLand(x, { cast: 'blast', x: sx + 0.01, z: L.az, r: 0.03, p: 1 }));
        casts++;
        settle(tw);
      } while (w - LF.ground(tw.m, sx, L.az, null) <= K.STEP_Y + 0.004 && casts < 6);
      calm(tw, 60);
      tw.do((x) => {
        putVehicle(x, vid, L.ax, L.az);
        putBody(x, h.uid, sx, L.az);
        giveAP(x, h.uid, 2);
      });
      tw.step([], 3);
      const depth = w - h.lf.y;
      const deckOver = V0().lf.y + V0().lf.airY - h.lf.y;
      const can = LF.can(tw.m, { t: 'board', uid: h.uid, vid });
      tw.step([{ t: 'board', uid: h.uid, vid }]);
      ok(
        V.kindAt(tw.m, V0().lf.x, V0().lf.z, V0().lf.y) === 'water' &&
          depth > K.STEP_Y &&
          deckOver > K.STEP_Y &&
          can.ok &&
          h.ride === vid &&
          ap(h) === 1,
        'review: a pilot swimming beside a Skiff in water deeper than a step boards it from the surface',
        `${casts} blast${casts > 1 ? 's' : ''}: the bed is ${f3(depth)} under the water and ${f3(deckOver)} under the deck (a step is ${K.STEP_Y}); ${can.ok ? 'boards' : can.why}`,
      );
      tw.sync('boarding from deep water');
    }
  }

  /* 8. a wreck with no ground anywhere: its riders come down where it stood, apart, inside the fence, on the bed */
  {
    const tw = twin(withAll(proving(['cavitt', 'ossa', 'marish'])), 'review: nowhere');
    const ids = [0, 1, 2].map((i) => seat(tw, 'crawler', i));
    const vid = veh(tw.m, 'crawler').uid;
    const V0 = () => tw.m.vehicles.find((o) => o.uid === vid);
    const f = tw.m.lf.site.fence;
    tw.do((x) => {
      putVehicle(x, vid, f.x1 - 0.0005, f.z1 - 0.0005);
      x.lf.site.waterY += 1;
    });
    const where = at(V0());
    tw.do((x) => {
      const e = x.enemies[0];
      e.alive = true;
      let guard = 0;
      while (x.vehicles.find((o) => o.uid === vid).hull > 0 && guard++ < 20)
        LF.hurt(x, e, x.heroes[0], 3, { kind: 'melee' });
      e.alive = false;
    });
    const down = ids.map((id) => tw.m.heroes.find((o) => o.uid === id));
    const apart = down.every((a, i) => down.every((b, j) => i === j || moved(at(a), at(b)) > 1e-6));
    ok(
      V0().hull === 0 &&
        down.every(
          (o) =>
            o.ride == null &&
            LF.Site.inFence(tw.m.lf.site, o.lf.x, o.lf.z) &&
            moved(at(o), where) < 0.01 &&
            Math.abs(o.lf.y - LF.ground(tw.m, o.lf.x, o.lf.z, o.lf.y)) < 1e-9 &&
            o.lf.r === LF.BODY.hero.r,
        ) &&
        apart,
      'review: a Crawler wrecked in the corner of a drowned site sets its three riders down where it stood: inside the fence, apart, on the bed',
      down.map((o) => `${f3(o.lf.x - where.x)}, ${f3(o.lf.z - where.z)}`).join('; '),
    );
    tw.step([], 5);
    tw.sync('a wreck with nowhere to stand');
  }
});

/* ───────────────────────────── the fuzz ─────────────────────────────
 * Twenty seeds of random use, valid and not: walking, boarding, leaving, steering, buying, cards, faces, casts
 * and commands that are not commands at all, on the three sites, with the scene's own hand giving dice, shaping
 * the land under hulls, hurting hulls and pilots, Anchoring, hiding, resting and raising the water. Every tick
 * is held to the rules (the dice, plain state, bodies on the ground inside the fence, the vehicles' own rules,
 * the price of every door and every stretch, nothing bought that was not asked for, a refusal changing nothing,
 * LF.can agreeing with LF.exec), and every seed is played three times: twice from nothing and once through a
 * JSON copy every 41 ticks. The three must end the same to the byte and have said the same events.
 */
const QUICK = process.argv.includes('--quick');
const FUZZ_SEEDS = 20;
const FUZZ_TICKS = QUICK ? 360 : 840;
/** The fuzz's own chance (never the sim's): mulberry32. */
function chance(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const FUZZ_CASTS = ['raise', 'blast', 'rift', 'melt', 'shatter', 'twist', 'quake', 'shove', 'bore'];
const JUNK = [
  null,
  undefined,
  NaN,
  Infinity,
  -Infinity,
  1e308,
  -1e308,
  -1,
  0.5,
  99999,
  '',
  'constructor',
  '__proto__',
  'toString',
  {},
  [],
  true,
];
const FUZZ_SCENES = [
  'salt flat, two pilots, its foes',
  'Reed Delta, two pilots, its foes',
  'Proving Ground, three pilots',
  'Reed Delta, four pilots',
  'salt flat, short beats',
];
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
function fuzzScene(i, r) {
  const pick = (list) => list[Math.floor(r() * list.length)];
  const k = i % FUZZ_SCENES.length;
  const beatS = [6, 4, 3, 2, 2][k];
  let m;
  if (k === 0 || k === 4) {
    const s = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'spec.pair.crossing.json'), 'utf8'));
    s.spec.vehicles = [pick(['runner', 'crawler', 'wing', 'skiff']), pick(['runner', 'crawler', 'wing', 'skiff'])];
    m = LF.newMission(newRun(SQUAD, SEED + i), s.spec, { archetype: s.archetype, tier: s.tier, seed: s.seed, beatS });
  } else if (k === 2) {
    const p = LF.Run.proving(['cavitt', 'ossa', 'marish'], SEED + i);
    m = LF.newMission(p.run, p.spec, { seed: p.seed, beatS });
  } else {
    const ids = k === 3 ? ['cavitt', 'ossa', 'marish', 'veil'] : ['kess', 'mycel'];
    const run = newRun(ids, SEED + i);
    const made = T.missionSpec(run, 'crossing', 2, 'delta', null);
    made.spec.vehicles = ids.map(() => pick(TYPES));
    m = LF.newMission(run, made.spec, { archetype: 'crossing', tier: 2, seed: made.seed, beatS });
  }
  m.clock = null; // the fuzz is not a race
  if (k === 4) quiet(m);
  return m;
}
const riderCount = (m, v) => m.heroes.filter((h) => h.ride === v.uid).length;
/** The scene's own hand, the same in every run of a seed: what play alone would do too seldom. */
function fuzzHand(m, r, S) {
  const pick = (list) => list[Math.floor(r() * list.length)];
  const h = pick(m.heroes);
  const q = r();
  if (q < 0.07) giveAP(m, h.uid, 1 + Math.floor(r() * 6));
  else if (q < 0.075) emptyDice(m, h.uid);
  else if (q < 0.09) {
    // the land, under or beside a hull or a pilot
    const at = r() < 0.7 && m.vehicles.length ? pick(m.vehicles).lf : h.lf;
    const a = r() * Math.PI * 2;
    const off = r() < 0.4 ? 0 : r() * 0.04;
    LF.castLand(m, {
      cast: pick(FUZZ_CASTS),
      x: at.x + Math.cos(a) * off,
      z: at.z + Math.sin(a) * off,
      r: 0.012 + r() * 0.04,
      p: 0.2 + r() * 0.8,
      dx: Math.cos(a),
      dy: r() < 0.5 ? -1 : -0.2,
      dz: Math.sin(a),
    });
    S.casts++;
  } else if (q < 0.102) {
    // a blow, on a rider's hull or a walker's own skin
    const foe = m.enemies.find((e) => e.alive) || null;
    const riding = h.ride != null;
    const hull0 = riding ? m.vehicles.find((v) => v.uid === h.ride).hull : 0;
    const dealt = LF.hurt(
      m,
      r() < 0.5 ? foe : null,
      h,
      1 + Math.floor(r() * 5),
      r() < 0.5 ? { kind: 'melee' } : { kind: 'true', trueDmg: true },
    );
    if (riding && dealt > 0) {
      S.hullHits++;
      const v = m.vehicles.find((o) => o.type && hull0 > 0 && o.hull === 0 && riderCount(m, o) === 0 && h.ride == null);
      if (v) S.wrecks++;
    }
  } else if (q < 0.107) T.anchorEnt(m, h, 1 + Math.floor(r() * 2), true);
  else if (q < 0.112) h.states.Hidden = { t: 2, canMove: r() < 0.3 };
  else if (q < 0.118 && h.ride == null && !h.downed && !h.lf.act) {
    // beside a vehicle, at its door
    const vs = m.vehicles.filter((v) => v.hull > 0);
    if (vs.length) {
      const v = pick(vs);
      const a = r() * Math.PI * 2;
      const d = V.size(v).r + LF.BODY.hero.r + r() * K.MELEE * 1.2;
      const p = LF.Site.clampFence(m.lf.site, v.lf.x + Math.cos(a) * d, v.lf.z + Math.sin(a) * d);
      putBody(m, h.uid, p.x, p.z);
    }
  } else if (q < 0.12 && S.floods < 2 && m.lf.site.waterY > 0) {
    m.lf.site.waterY = Math.round((m.lf.site.waterY + 0.006) * 1e6) / 1e6; // the water rises 0.6 m
    S.floods++;
  } else if (q < 0.1215 && h.ride != null && !h.downed) {
    h.hp = 0;
    h.downed = true; // nothing in play downs a rider (the hull takes the blow): the hand does
    S.downedInside++;
  } else if (q < 0.126 && h.downed) {
    h.downed = false;
    h.hp = T.RULES.RALLY_HP;
  } else if (q < 0.129) h.rested = true;
}
/** A few random commands: most of them meant, some of them nonsense. */
function fuzzCommands(m, r) {
  const pick = (list) => list[Math.floor(r() * list.length)];
  const junk = () => pick(JUNK);
  const n = r() < 0.45 ? 0 : r() < 0.8 ? 1 : r() < 0.95 ? 2 : 4;
  const dirOf = () => {
    const a = r() * Math.PI * 2;
    const l = r() < 0.1 ? 3 : r() < 0.3 ? r() : 1;
    return [Math.cos(a) * l, Math.sin(a) * l];
  };
  const out = [];
  for (let k = 0; k < n; k++) {
    const h = pick(m.heroes);
    const uid = r() < 0.03 ? junk() : h.uid;
    const live = m.vehicles.filter((v) => v.hull > 0);
    const nearest = live.slice().sort((a, b) => LF.dist(a, h) - LF.dist(b, h) || a.uid - b.uid)[0] || null;
    const foes = m.enemies.filter((e) => e.alive);
    const foe = foes.length ? pick(foes).uid : junk();
    const q = r();
    const [dx, dz] = dirOf();
    if (q < 0.16) {
      const to =
        h.ride == null && nearest && r() < 0.7 ? LF.V.norm(nearest.lf.x - h.lf.x, nearest.lf.z - h.lf.z) : null;
      out.push({ t: 'move', uid, x: to ? to.x : r() < 0.2 ? 0 : dx, z: to ? to.z : r() < 0.2 ? 0 : dz });
    } else if (q < 0.34) {
      const z = r();
      out.push(
        z < 0.12
          ? { t: 'drive', uid, x: 0, z: 0 }
          : z < 0.2
            ? { t: 'drive', uid, x: junk(), z: r() < 0.5 ? junk() : dz }
            : { t: 'drive', uid, x: dx, z: dz },
      );
    } else if (q < 0.39)
      out.push(r() < 0.5 ? { t: 'drive', uid, buy: true } : { t: 'drive', uid, buy: true, x: dx, z: dz });
    else if (q < 0.41) out.push({ t: 'drive', uid, auto: r() < 0.5 ? r() < 0.5 : junk() });
    else if (q < 0.56) {
      const z = r();
      out.push({
        t: 'board',
        uid,
        vid: z < 0.7 && nearest ? nearest.uid : z < 0.9 && m.vehicles.length ? pick(m.vehicles).uid : junk(),
      });
    } else if (q < 0.65) {
      const z = r();
      const c = { t: 'leave', uid };
      if (z < 0.3) ((c.tx = h.lf.x + dx * 0.05), (c.tz = h.lf.z + dz * 0.05));
      else if (z < 0.4) c.vid = h.ride;
      else if (z < 0.5) c.vid = m.vehicles.length ? pick(m.vehicles).uid : junk();
      else if (z < 0.6) ((c.tx = junk()), (c.tz = junk()), (c.vid = junk()));
      out.push(c);
    } else if (q < 0.76) {
      const v = h.ride != null ? m.vehicles.find((o) => o.uid === h.ride) : null;
      const z = r();
      const c = { t: 'vcard', uid, i: z < 0.4 ? 0 : z < 0.8 ? 1 : z < 0.9 && v ? def(v.type).cards[0].id : junk() };
      if (r() < 0.6) c.target = foe;
      if (r() < 0.3) ((c.tx = h.lf.x + dx * 0.1), (c.tz = h.lf.z + dz * 0.1));
      out.push(c);
    } else if (q < 0.82) {
      const c = {
        t: 'face',
        uid,
        card: r() < 0.9 ? pick(h.cards) : junk(),
        face: r() < 0.5 ? 'P' : r() < 0.9 ? 'E' : junk(),
      };
      if (r() < 0.6) c.target = foe;
      if (r() < 0.5) ((c.tx = h.lf.x + dx * 0.1), (c.tz = h.lf.z + dz * 0.1));
      out.push(c);
    } else if (q < 0.85)
      out.push({
        t: 'basic',
        uid,
        key: r() < 0.9 ? pick(Object.keys(T.BASIC_BY)) : junk(),
        target: foe,
        tx: h.lf.x + dx * 0.05,
        tz: h.lf.z + dz * 0.05,
      });
    else if (q < 0.88) out.push({ t: 'dash', uid, x: r() < 0.9 ? dx : junk(), z: dz });
    else if (q < 0.895) out.push({ t: 'interact', uid });
    else if (q < 0.91) out.push({ t: 'rally', uid });
    else if (q < 0.94) {
      const at = r() < 0.5 && nearest ? nearest.lf : h.lf;
      out.push({
        t: 'shape',
        uid,
        cast: r() < 0.9 ? pick(['raise', 'blast', 'rift', 'shatter', 'bore', 'shove', 'melt', 'twist']) : junk(),
        tx: at.x + dx * 0.03,
        tz: at.z + dz * 0.03,
        dx,
        dz,
      });
    } else if (q < 0.95) out.push({ t: 'look', uid, yaw: r() < 0.9 ? r() * 6 : junk() });
    else if (q < 0.96)
      out.push({ t: 'channel', uid, key: pick(['valve', 'asAP', 'dump', 'reroll', junk()]), idx: [0], i: 0 });
    else if (q < 0.97) out.push({ t: 'pick', uid, el: pick(['M', 'C', 'S', 'T', junk()]) });
    else
      out.push(
        pick([
          null,
          7,
          'board',
          [],
          {},
          { t: 'board' },
          { uid },
          { t: junk(), uid },
          { t: 'drive', uid: 'constructor', x: 1, z: 0 },
          { t: 'leave', uid: -1 },
          { t: '__proto__', uid },
          { t: 'drive' },
        ]),
      );
  }
  return out;
}
/** What the fuzz measures a step against: taken after the commands, before the tick. */
function fuzzBefore(m) {
  const o = { v: {}, h: {}, live: m.lf.tick <= m.lf.landUntil, over: m.over };
  for (const v of m.vehicles) {
    const riders = m.heroes.filter((h) => h.ride === v.uid);
    const d = riders.find((h) => h.uid === v.driver) || null;
    o.v[v.uid] = {
      x: v.lf.x,
      z: v.lf.z,
      hull: v.hull,
      set: false,
      left: v.lf.left || 0,
      driver: v.driver,
      still: !(v.hull > 0) || !d || d.downed || d.rested || riders.some((h) => T.isAnchored(h)),
    };
  }
  o.hidden = {};
  for (const h of m.heroes) o.h[h.uid] = { ap: ap(h), ride: h.ride == null ? null : h.ride };
  return o;
}
/** Bodies: inside the fence, on the ground and not in it, riders in their seats. The first that is not, or null. */
function fuzzBodies(m) {
  const site = m.lf.site;
  for (const u of LF.units(m)) {
    const l = u.lf;
    if (!l) continue;
    if (!LF.Site.inFence(site, l.x, l.z)) return `${u.name} is outside the fence`;
    if (u.ride != null) continue;
    const g = LF.ground(m, l.x, l.z, l.y - l.airY);
    if (l.y - l.airY < g - 1e-5) return `${u.name} is ${f3(g - (l.y - l.airY))} inside the ground`;
    if (!l.fall && !l.airY && l.y - g > K.STEP_UP + 1e-5)
      return `${u.name} stands ${f3(l.y - g)} over the ground and is not falling`;
  }
  for (const v of m.vehicles) {
    const L = v.lf;
    const g = LF.ground(m, L.x, L.z, L.y);
    if (Math.abs(L.y - g) > 1e-5) return `the ${def(v.type).name}'s ground is ${f3(L.y)} and the land's ${f3(g)}`;
    if (!(L.airY >= 0) || !(L.left >= 0) || L.left > def(v.type).speed * K.SPACE + 1e-12 || typeof L.why !== 'string')
      return `the ${def(v.type).name}: airY ${L.airY}, left ${L.left}, why ${L.why}`;
    if (!(v.hull > 0) && (v.driver != null || L.left !== 0 || L.airY !== 0 || L.speed !== 0))
      return `the wreck of the ${def(v.type).name} still has a driver, distance, lift or speed`;
    for (const h of m.heroes)
      if (h.ride === v.uid && h.lf.y !== L.y) return `${h.name} is not at the ${def(v.type).name}'s height`;
  }
  for (const h of m.heroes) {
    if (!(h.hp >= 0 && h.hp <= h.maxHp)) return `${h.name}: hp ${h.hp} of ${h.maxHp}`;
    if (!(ap(h) >= 0)) return `${h.name}: ${ap(h)} AP`;
    if (h.lf.noAuto != null && h.lf.noAuto !== 1) return `${h.name}: noAuto ${h.lf.noAuto}`;
    if (!fin(h.lf.vx) || !fin(h.lf.vz) || Math.hypot(h.lf.vx, h.lf.vz) > 1 + 1e-9)
      return `${h.name}: a wish of ${h.lf.vx}, ${h.lf.vz}`;
  }
  return null;
}
function fuzzRun(i, viaJson) {
  const r = chance(7919 * (i + 1));
  let m = fuzzScene(i, r);
  const scene = FUZZ_SCENES[i % FUZZ_SCENES.length];
  const execMode = i % 2 === 0; // commands one at a time, each judged; else all of them through LF.step
  const said = crypto.createHash('md5');
  const S = {
    ticks: 0,
    cmds: 0,
    refused: 0,
    boards: 0,
    leaves: 0,
    strandedOut: 0,
    bought: 0,
    byHand: 0,
    plays: 0,
    vcards: 0,
    wrecks: 0,
    hullHits: 0,
    casts: 0,
    floods: 0,
    downedInside: 0,
    drove: 0,
    overAt: null,
    whys: {},
  };
  let bad = null;
  const fail = (s) => {
    if (!bad) bad = `tick ${m.lf.tick}: ${s}`;
  };
  const steered = {}; // uid: has this driver asked to move since it took the controls?
  for (let t = 0; t < FUZZ_TICKS; t++) {
    if (viaJson && t % 41 === 0) m = copy(m);
    if (m.over) {
      // nothing moves once it is over, and every command is refused
      if (S.overAt == null) S.overAt = t;
      const was = J(m);
      const h = m.heroes[0];
      const rs = [
        { t: 'board', uid: h.uid, vid: m.vehicles[0] && m.vehicles[0].uid },
        { t: 'leave', uid: h.uid },
        { t: 'drive', uid: h.uid, x: 1, z: 0 },
      ].map((c) => LF.exec(m, c));
      const ev = LF.step(m, [{ t: 'drive', uid: h.uid, buy: true }]);
      if (rs.some((x) => x.ok) || ev.length || J(m) !== was) fail('the mission is over and something still happened');
      break;
    }
    fuzzHand(m, r, S);
    const cmds = fuzzCommands(m, r);
    S.cmds += cmds.length;
    let pre;
    let ev;
    const told = LF.rt(m).ev.length; // what the last step said is still there (a fresh copy has none of it)
    if (execMode) {
      for (const c of cmds) {
        const isCmd = !!c && typeof c === 'object';
        const h = isCmd ? m.heroes.find((x) => x.uid === c.uid) || null : null;
        const v0 = h && h.ride != null ? m.vehicles.find((x) => x.uid === h.ride) : null;
        const tv = isCmd && c.t === 'board' ? m.vehicles.find((x) => x.uid === c.vid) || null : null;
        const stranded0 =
          !!v0 &&
          v0.hull > 0 &&
          !LF.vehicleKind(v0.type).hover &&
          !def(v0.type).ground.includes(V.kindAt(m, v0.lf.x, v0.lf.z, v0.lf.y));
        const b = h && {
          deck: v0 ? v0.lf.y + (v0.lf.airY || 0) : 0,
          stranded: stranded0,
          ap: ap(h),
          ride: h.ride,
          downed: h.downed,
          rested: h.rested,
          anch: T.isAnchored(h),
          wasDriver: !!v0 && v0.driver === h.uid,
          left: v0 ? v0.lf.left || 0 : 0,
          held: !!v0 && m.heroes.some((x) => x.ride === v0.uid && T.isAnchored(x)),
          gap: tv ? Math.hypot(h.lf.x - tv.lf.x, h.lf.z - tv.lf.z) - h.lf.r - V.size(tv).r : null,
          seats: tv ? riderCount(m, tv) : 0,
          hull: tv ? tv.hull : 0,
        };
        const was = J(m);
        const asked = J(c);
        const can = LF.can(m, c);
        if (J(m) !== was || J(c) !== asked) fail('LF.can changed the mission or the command: ' + asked);
        const res = LF.exec(m, c);
        if (!res || !!res.ok !== !!(can && can.ok))
          fail(
            `LF.can said ${can && can.ok} (${can && can.why}) and LF.exec ${res && res.ok} (${res && res.why}): ${J(c)}`,
          );
        if (!res.ok) {
          S.refused++;
          if (J(m) !== was) fail('a refused command changed the mission: ' + J(c) + ' (' + res.why + ')');
          if (typeof res.why !== 'string' || !res.why) fail('refused without a reason: ' + J(c));
          continue;
        }
        const t3 = c.t;
        const vehicleCmd =
          t3 === 'board' || t3 === 'leave' || (t3 === 'drive' && (c.buy || c.x != null || c.z != null));
        if (vehicleCmd && b.downed) fail('a downed pilot was let ' + t3);
        if (t3 === 'board') {
          S.boards++;
          const v = m.vehicles.find((x) => x.uid === c.vid);
          if (
            b.ride != null ||
            b.rested ||
            b.anch ||
            !(b.hull > 0) ||
            b.gap > K.MELEE + 1e-9 ||
            b.seats >= def(v.type).seats
          )
            fail(`boarded against the rules: ${J(b)}`);
          if (ap(h) !== b.ap - 1) fail(`boarding cost ${b.ap - ap(h)} AP`);
          if (h.ride !== v.uid || h.lf.x !== v.lf.x || h.lf.z !== v.lf.z || h.lf.r !== LF.BODY[v.type].r || h.lf.act)
            fail('boarded, and not seated');
          if (h.lf.vx || h.lf.vz) fail('boarded with a wish still held: the vehicle would drive off unasked');
          if (riderCount(m, v) > def(v.type).seats) fail('boarded a full vehicle');
          steered[h.uid] = false;
        } else if (t3 === 'leave') {
          S.leaves++;
          const v = m.vehicles.find((x) => x.uid === b.ride);
          if (b.rested || b.anch || !v) fail(`left against the rules: ${J(b)}`);
          if (ap(h) !== b.ap - 1) fail(`getting out cost ${b.ap - ap(h)} AP`);
          const far = Math.hypot(h.lf.x - v.lf.x, h.lf.z - v.lf.z) - V.size(v).r - LF.BODY.hero.r;
          if (
            h.ride != null ||
            h.lf.r !== LF.BODY.hero.r ||
            Object.keys(h.states).some((k) => h.states[k] && h.states[k].ride)
          )
            fail('got out, and still a rider');
          if (far < -1e-9 || far > K.MELEE + 1e-9) fail(`got out ${f3(far)} from the hull`);
          if (!LF.Site.inFence(m.lf.site, h.lf.x, h.lf.z)) fail('got out beyond the fence');
          if (Math.abs(h.lf.y - LF.ground(m, h.lf.x, h.lf.z, h.lf.y)) > 1e-5) fail('got out and not onto the ground');
          if (h.lf.vx || h.lf.vz) fail('got out with a wish still held: the pilot would walk off unasked');
          const onto = V.kindAt(m, h.lf.x, h.lf.z, h.lf.y);
          if (b.stranded) S.strandedOut++;
          else if (!T.TERRAIN[onto].foot || Math.abs(h.lf.y - b.deck) > K.STEP_Y + 1e-9)
            fail(`got out of a vehicle that was not stranded onto ${onto}, ${f3(h.lf.y - b.deck)} from its deck`);
          for (const u of LF.units(m))
            if (u !== h && u.lf && u.ride == null && LF.standing(u) && LF.dist(u, h) < u.lf.r + LF.BODY.hero.r - 1e-9)
              fail(`got out into ${u.name}`);
          if (
            b.wasDriver &&
            v.driver != null &&
            !m.heroes.some((x) => x.uid === v.driver && x.ride === v.uid && !x.downed)
          )
            fail('the controls passed to nobody');
          if (v.driver != null) steered[v.driver] = b.wasDriver ? false : steered[v.driver];
          steered[h.uid] = false;
        } else if (t3 === 'drive') {
          if (c.buy) {
            S.byHand++;
            const v = m.vehicles.find((x) => x.uid === h.ride);
            if (!b.wasDriver || b.rested || b.held || b.left > 1e-9)
              fail(`bought a stretch against the rules: ${J(b)}`);
            if (ap(h) !== b.ap - 1 || Math.abs(v.lf.left - def(v.type).speed * K.SPACE) > 1e-12)
              fail(`a stretch by hand: ${b.ap - ap(h)} AP for ${v.lf.left}`);
          } else if (ap(h) !== b.ap) fail('steering cost AP');
          if ((c.x != null || c.z != null) && !b.wasDriver) fail('someone who was not driving steered');
          if (fin(c.x) && fin(c.z) && h.ride != null) steered[h.uid] = Math.hypot(c.x, c.z) > 0;
        } else if (t3 === 'move' && h.ride != null && fin(c.x) && fin(c.z)) steered[h.uid] = Math.hypot(c.x, c.z) > 0;
        else if (t3 === 'vcard') S.vcards++;
        else if (t3 === 'face' || t3 === 'basic') S.plays++;
      }
      said.update(J(LF.rt(m).ev.slice(told)));
      pre = fuzzBefore(m);
      ev = LF.step(m, []);
    } else {
      pre = fuzzBefore(m);
      ev = LF.step(m, cmds);
      for (const e of ev) {
        if (e.t === 'no') S.refused++;
        else if (e.t === 'board') S.boards++;
        else if (e.t === 'leave') S.leaves++;
        else if (e.t === 'play') e.kind === 'vcard' ? S.vcards++ : S.plays++;
      }
    }
    S.ticks++;
    said.update(J(ev));
    if (bad) continue;
    /* the tick, against the rules */
    const w =
      wrong(m, pre.v, { live: pre.live || m.lf.tick <= m.lf.landUntil, downedOk: S.downedInside > 0 }) ||
      fuzzBodies(m) ||
      (function plain(v, at) {
        if (typeof v === 'number') return Number.isFinite(v) ? null : 'an event holds ' + v + ' at ' + at;
        if (v === undefined || typeof v === 'function') return 'an event holds ' + typeof v + ' at ' + at;
        if (v && typeof v === 'object')
          for (const k of Object.keys(v)) {
            // the core's `no` repeats the uid it was sent when that is a number, NaN and Infinity included
            if (v.t === 'no' && k === 'uid') continue;
            const bad = plain(v[k], at + '.' + k);
            if (bad) return bad;
          }
        return null;
      })(ev, 'ev');
    if (w) fail(w);
    if ((m.stats.wrecks || 0) !== m.vehicles.filter((v) => !(v.hull > 0)).length)
      fail(`${m.stats.wrecks} wrecks counted, ${m.vehicles.filter((v) => !(v.hull > 0)).length} lying about`);
    const boundary = ev.some(
      (e) => e.t === 'beat' || e.t === 'downbeat' || e.t === 'roll' || (e.t === 'channel' && e.done),
    );
    for (const v of m.vehicles) {
      const p = pre.v[v.uid];
      if (!p) continue;
      const d = def(v.type);
      const moved = Math.hypot(v.lf.x - p.x, v.lf.z - p.z);
      const bought = ev.filter((e) => e.t === 'drive' && e.vid === v.uid);
      S.bought += bought.length;
      if (moved > 0) S.drove++;
      if (v.lf.why) S.whys[v.lf.why] = (S.whys[v.lf.why] || 0) + 1;
      if (v.hull > 0 && Math.abs(v.lf.speed - moved * LF.HZ) > 1e-9)
        fail(`the ${d.name} says ${v.lf.speed} a second and went ${moved} in the tick`);
      if (v.hull > 0 && moved > 0 && v.lf.why) fail(`the ${d.name} moved and says it cannot: ${v.lf.why}`);
      if (
        moved > 0 &&
        m.heroes.some((h) => h.ride === v.uid && h.states.Hidden && !h.states.Hidden.canMove && !pre.hidden[h.uid])
      )
        fail(`the ${d.name} drove and a rider is still Hidden`);
      if (execMode) {
        // the price of distance: what was in hand, plus a stretch if one was bought, less what was driven
        if (moved > 0 && p.still) fail(`the ${d.name} moved with nobody fit to drive it, or with an Anchored rider`);
        if (bought.length > 1) fail(`the ${d.name} bought ${bought.length} stretches in a tick`);
        if (v.hull > 0) {
          const had = bought.length ? d.speed * K.SPACE : p.left;
          // a remainder under the sim's sliver (1e-6) is dropped to 0, as lf-vehicles.js does
          const rest = had - moved > 1e-6 ? had - moved : 0;
          if (Math.abs(rest - v.lf.left) > 2e-9) fail(`the ${d.name} had ${had}, drove ${moved} and has ${v.lf.left}`);
          if (bought.length && p.left > 1e-9) fail(`the ${d.name} bought a stretch with ${p.left} in hand`);
        }
        for (const e of bought) {
          if (e.ap !== T.VEHICLE_AP || e.uid !== p.driver)
            fail(`a stretch was bought by ${e.uid} for ${e.ap} AP (the driver is ${p.driver})`);
          if (!steered[e.uid]) fail(`the ${d.name} bought a stretch its driver never asked for`);
          if (!(moved > 0)) fail(`the ${d.name} bought a stretch and did not move`);
        }
        if (v.driver !== p.driver && v.driver != null) steered[v.driver] = false;
      }
    }
    if (execMode)
      for (const h of m.heroes) {
        const p = pre.h[h.uid];
        const paid = ev.filter((e) => e.t === 'drive' && e.uid === h.uid).length * T.VEHICLE_AP;
        if (!boundary && ap(h) !== p.ap - paid)
          fail(`${h.name} had ${p.ap} AP, bought ${paid} of driving and has ${ap(h)}`);
        if (p.ride != null && h.ride == null) steered[h.uid] = false;
      }
  }
  return { h: hash(m), ev: said.digest('hex'), bad, S, scene, m };
}
section('fuzz', () => {
  const sum = {};
  const whys = {};
  for (let i = 0; i < FUZZ_SEEDS; i++) {
    const a = fuzzRun(i, false);
    const b = fuzzRun(i, false);
    const c = fuzzRun(i, true);
    for (const k of Object.keys(a.S)) if (typeof a.S[k] === 'number') sum[k] = (sum[k] || 0) + a.S[k];
    for (const k of Object.keys(a.S.whys)) whys[k] = (whys[k] || 0) + a.S.whys[k];
    sum.over = (sum.over || 0) + (a.S.overAt != null ? 1 : 0);
    ok(
      !a.bad && !c.bad,
      `fuzz seed ${i} (${a.scene}; ${i % 2 ? 'commands through LF.step' : 'each command judged'}): every tick kept the rules`,
      a.bad ||
        c.bad ||
        `${a.S.ticks} ticks, ${a.S.cmds} commands (${a.S.refused} refused), ${a.S.boards} in, ${a.S.leaves} out, ${a.S.bought + a.S.byHand} stretches, ${a.S.vcards} cards, ${a.S.casts} casts, hulls ${a.m.vehicles.map((v) => v.hull).join('/')}${a.S.overAt != null ? ', over at ' + a.S.overAt : ''}`,
    );
    ok(
      a.h === b.h && a.ev === b.ev && a.h === c.h && a.ev === c.ev,
      `fuzz seed ${i}: played twice it is the same to the byte, and the same again through JSON every 41 ticks`,
      a.h === b.h && a.ev === b.ev
        ? a.h === c.h && a.ev === c.ev
          ? a.h
          : 'the JSON copy went another way'
        : 'two plain runs differ',
    );
  }
  ok(
    sum.boards >= 40 &&
      sum.leaves >= 15 &&
      sum.bought >= 40 &&
      sum.byHand >= 3 &&
      sum.vcards >= 10 &&
      sum.refused >= 1000 &&
      sum.casts >= 60 &&
      sum.hullHits >= 20 &&
      sum.wrecks >= 3 &&
      sum.drove >= 1000,
    'the fuzz did what it is for: doors, stretches bought by the tick and by hand, cards, refusals, casts, blows on hulls, wrecks',
    Object.keys(sum)
      .map((k) => `${k} ${sum[k]}`)
      .join(', '),
  );
  const said = Object.keys(whys);
  ok(
    ['need 1 AP', 'out of distance', 'Anchored', 'something is in the way', 'the edge of the site', 'resting'].every(
      (k) => whys[k],
    ) &&
      said.some((k) => /^cannot cross/.test(k)) &&
      said.some((k) => /^stuck on/.test(k)),
    'and its vehicles stopped for every reason there is',
    said.map((k) => `${k} (${whys[k]})`).join(', '),
  );
});

console.log(`\n${count - fails}/${count} assertions passed${fails ? ', ' + fails + ' FAILED' : ''}`);
if (from.skipped.length) console.log('not loaded (not written yet): ' + from.skipped.join(', '));
console.log(
  'verbs the vehicle cards use that are not built: ' +
    (['strike', 'force', 'mark', 'hidden', 'shield'].filter((x) => !LF.verb(x)).join(', ') || 'none'),
);
process.exit(fails ? 1 : 0);
