'use strict';
/**
 * The Shaper, checked in Node:   node checks/shaper.check.js   (--only pay,shapes,... runs some sections)
 *
 * One line per assertion; the exit code is non-zero if any fails. Every cast is made through the real `shape`
 * command and then the land is measured: heights before and after along lines through the cast, how long the
 * land takes to settle, and what a walk across costs under the core's slope tax. docs/shaper.md quotes the
 * numbers this prints. Nothing here is random.
 */
const fs = require('fs');
const path = require('path');
const load = require('./load.js');
const { T, TL, LF } = load();
const K = LF.K;
const S = LF.Shaper;
const SAMPLES = path.join(load.ROOT || path.join(__dirname, '..'), 'docs', 'samples');
const SQUAD = { solo: ['cavitt'], pair: ['cavitt', 'ossa'] };
const SEED = 20261204;
LF.STRICT = true; // a mark that throws fails the check instead of being noted

let fails = 0;
let count = 0;
function ok(cond, what, detail) {
  count++;
  if (!cond) fails++;
  console.log((cond ? 'ok   ' : 'FAIL ') + what + (detail != null && detail !== '' ? ' :: ' + detail : ''));
  return !!cond;
}
const note = (text) => console.log('note ' + text);
const ONLY = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1].split(',') : null;
function section(name, fn) {
  if (ONLY && !ONLY.includes(name)) return;
  try {
    fn();
  } catch (err) {
    ok(false, name + ': threw', err && err.stack ? err.stack.split('\n').slice(0, 5).join(' | ') : String(err));
  }
}

/* ───────────────────────────── scenes ───────────────────────────── */
const J = (x) => JSON.stringify(x);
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
function mission(who, arch) {
  const s = sample(who, arch);
  return LF.newMission(newRun(SQUAD[who], SEED), s.spec, { archetype: s.archetype, tier: s.tier, seed: s.seed });
}
/** A mission that cannot end and where nothing acts but what the check does. `keep(e)` leaves some foes alive. */
function quiet(m, keep) {
  for (const e of m.enemies)
    if (!keep || !keep(e)) {
      e.alive = false;
      e.intent = null;
    } else e.intent = null; // a kept foe stands still until the next beat begins
  m.spawns = [];
  m.objective = { kind: 'free', text: 'free' };
  m.clock = null;
  m.bonus = [];
  return m;
}
const scene = (who, arch, keep) => quiet(mission(who, arch), keep);
function setAt(m, u, x, z) {
  u.lf.x = x;
  u.lf.z = z;
  u.lf.y = LF.ground(m, x, z, null);
  u.lf.vx = u.lf.vz = 0;
  u.lf.act = null;
  u.lf.fall = 0;
  u.pos = LF.Site.nearestPad(m.lf.site, x, z);
}
/** Bank exactly these dice (the pool keeps the rest of the fifteen). */
function give(h, faces) {
  h.held = faces.slice();
  h.temp = [];
  h.pool = 15 - h.held.length;
}
const g = (m, x, z, hint) => LF.ground(m, x, z, hint == null ? null : hint);
const cm = (v) => (v * 100).toFixed(2); // map units to metres
/** Step until the land is still; returns the ticks it took. */
function settle(m) {
  let n = 0;
  while (LF.rt(m).live && n++ < 900) LF.step(m, []);
  return n;
}
/** A `shape` command as lf-input.js builds it: the aim is the line from the pilot's chest to the point. */
function shapeCmd(m, h, cast, x, z, y) {
  const ty = y == null ? g(m, x, z) : y;
  let dx = x - h.lf.x;
  let dy = ty - (h.lf.y + K.EYE);
  let dz = z - h.lf.z;
  const l = Math.hypot(dx, dy, dz) || 1;
  return { t: 'shape', uid: h.uid, cast, tx: x, ty, tz: z, dx: dx / l, dy: dy / l, dz: dz / l };
}
/** Bank the die, cast, and return this tick's events (the land is not settled yet). */
function castNow(m, h, name, x, z, y) {
  give(h, [S.castOf(name).el]);
  return LF.step(m, [shapeCmd(m, h, name, x, z, y)]);
}
const refused = (ev) => ev.find((e) => e.t === 'no') || null;
/** Walk a pilot from a to b by `move` commands; ticks taken, or -1 if it never arrived. */
function walk(m, h, a, b, max) {
  setAt(m, h, a.x, a.z);
  let n = 0;
  const lim = max || 2500;
  while (n < lim) {
    const dx = b.x - h.lf.x;
    const dz = b.z - h.lf.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.002) break;
    LF.step(m, [{ t: 'move', uid: h.uid, x: dx / d, z: dz / d }]);
    n++;
  }
  LF.step(m, [{ t: 'move', uid: h.uid, x: 0, z: 0 }]);
  return n < lim ? n : -1;
}
/** How many ticks more a walk costs on m than on the untouched land of `base` (-1: it never arrived). */
function extra(m, base, a, b) {
  const t = walk(m, m.heroes[0], a, b);
  return t < 0 ? -1 : t - walk(base, base.heroes[0], a, b);
}
/** The first open, flat pad that is no start pad: the ground the casts were tuned on. */
const openPad = (m) => Object.values(m.lf.site.pads).find((p) => !p.height && p.kind === 'open' && !p.start);
/** The open, flat pad nearest the middle of the fence: room on every side for a scene. */
function midPad(m) {
  const F = m.lf.site.fence;
  const cx = (F.x0 + F.x1) / 2;
  const cz = (F.z0 + F.z1) / 2;
  return Object.values(m.lf.site.pads)
    .filter((p) => !p.height && p.kind === 'open')
    .sort((a, b) => Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz) || a.id - b.id)[0];
}
/** Put a body at (x, z), brought inside the fence if it is not. */
function park(m, u, x, z) {
  const p = LF.Site.clampFence(m.lf.site, x, z);
  setAt(m, u, p.x, p.z);
}
/** Length of a line (from a to b in steps) over which test(d) holds. */
function span(a, b, step, test) {
  let n = 0;
  for (let d = a; d <= b + 1e-12; d += step) if (test(d)) n += step;
  return n;
}
/** Every body is somewhere real: finite, inside the fence, standing on the ground (not in it, not in the air). */
function wrong(m) {
  for (const u of LF.units(m)) {
    if (!u.lf) continue;
    const l = u.lf;
    if (![l.x, l.y, l.z].every(Number.isFinite)) return `${u.name}: not a number`;
    if (!LF.Site.inFence(m.lf.site, l.x, l.z))
      return `${u.name}: outside the fence at ${l.x.toFixed(3)}, ${l.z.toFixed(3)}`;
    if (u.ride != null) continue;
    const gy = g(m, l.x, l.z, l.y - (l.airY || 0));
    if (!Number.isFinite(gy)) return `${u.name}: no ground under it`;
    if (l.y - (l.airY || 0) < gy - 1e-6) return `${u.name}: ${cm(gy - l.y)} m inside the ground`;
    if (!l.fall && Math.abs(l.y - (l.airY || 0) - gy) > 1e-6)
      return `${u.name}: ${cm(l.y - gy)} m off the ground and not falling`;
  }
  for (const v of m.vehicles || [])
    if (v.lf && ![v.lf.x, v.lf.y, v.lf.z].every(Number.isFinite)) return `${v.type}: not a number`;
  return null;
}
const hpOf = (m) => J(LF.units(m).map((u) => [u.uid, u.hp, u.downed || false, u.alive !== false]));

/* ───────────────────────────── the table ───────────────────────────── */
section('table', () => {
  const names = ['raise', 'blast', 'rift', 'shatter', 'bore', 'shove', 'melt', 'twist'];
  ok(
    typeof S.can === 'function' &&
      typeof S.cast === 'function' &&
      typeof S.mark === 'function' &&
      typeof S.foeMark === 'function' &&
      typeof S.aim === 'function',
    'LF.Shaper has can, cast, mark, foeMark and aim',
  );
  ok(
    J(S.CASTS.map((c) => c.cast)) === J(names),
    'LF.Shaper.CASTS is the eight casts of DESIGN.md §4, in order',
    S.CASTS.map((c) => c.n).join(', '),
  );
  ok(
    J(S.CASTS.map((c) => c.el + c.key + (c.shift ? '+' : ''))) ===
      J(['MZ', 'MZ+', 'CX', 'CX+', 'SC', 'SC+', 'TV', 'TV+']),
    'two casts an element, on Z X C V, the second with Shift',
    S.CASTS.map((c) => `${c.n} ${c.el} ${c.keys}`).join(' | '),
  );
  ok(
    S.CASTS.every(
      (c) =>
        c.price.el === c.el &&
        c.price.n === 1 &&
        c.reach === 2.5 &&
        typeof c.txt === 'string' &&
        c.txt.length > 20 &&
        c.txt.length < 220 &&
        c.name === c.n,
    ),
    'each has a name, a price of one etherion of its element, a reach of 2.5 spaces and one sentence of text',
  );
  const q = {
    r:
      TL.R_MIN +
      (Math.round(((S.LAND.twist.r - TL.R_MIN) / (TL.R_MAX - TL.R_MIN)) * 255) / 255) * (TL.R_MAX - TL.R_MIN),
    p: Math.round(S.LAND.twist.p * 255) / 255,
  };
  ok(
    q.p <= 0.1 && q.r >= 0.09,
    'Twist is inside the gentle limit as the land engine keeps it: strength at most 0.1 over a radius of at least 0.09',
    `strength ${q.p.toFixed(4)}, radius ${q.r.toFixed(4)}`,
  );
  ok(
    !/DeepStore/.test(
      fs.readFileSync(path.join(__dirname, '..', 'game', 'lf-shaper.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''),
    ),
    "lf-shaper.js never names the land engine's DeepStore in code",
  );
  const code = fs
    .readFileSync(path.join(__dirname, '..', 'game', 'lf-shaper.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  ok(
    !/Math\.random|Date\b|performance\b|document\b|window\.|T\.stream|setTimeout/.test(code),
    'lf-shaper.js has no Math.random, no clock and no DOM (and draws from no random stream)',
  );
});

/* ───────────────────────────── the price and the refusals ───────────────────────────── */
section('pay', () => {
  const m = scene('pair', 'elite');
  const h = m.heroes[0];
  const pad = openPad(m);
  setAt(m, h, pad.x - 0.1, pad.z);
  setAt(m, m.heroes[1], pad.x - 0.1, pad.z + 0.1);
  for (const C of S.CASTS) {
    const point = [pad.x, pad.z];
    // its own element
    give(h, [C.el, 'AP']);
    const can1 = LF.can(m, shapeCmd(m, h, C.cast, ...point));
    const ev1 = LF.step(m, [shapeCmd(m, h, C.cast, ...point)]);
    const own =
      can1.ok &&
      !refused(ev1) &&
      J(h.held) === J(['AP']) &&
      h.pool === 14 &&
      ev1.some((e) => e.t === 'land') &&
      ev1.some((e) => e.t === 'play' && e.kind === 'shape' && e.name === C.n);
    // Omni
    give(h, ['O']);
    const ev2 = LF.step(m, [shapeCmd(m, h, C.cast, ...point)]);
    const omni = !refused(ev2) && h.held.length === 0 && h.pool === 15 && ev2.some((e) => e.t === 'land');
    // neither
    give(
      h,
      ['M', 'C', 'S', 'T', 'AP', 'AP'].filter((f) => f !== C.el),
    );
    const before = J(m);
    const c3 = shapeCmd(m, h, C.cast, ...point);
    const can3 = LF.can(m, c3);
    const did3 = LF.exec(m, c3);
    const said = LF.rt(m)
      .ev.filter((e) => e.t === 'no')
      .pop();
    const none =
      !can3.ok &&
      !did3.ok &&
      can3.why === `needs ${C.el} (or Omni)` &&
      said &&
      said.why === can3.why &&
      J(m) === before;
    ok(
      own && omni && none,
      `${C.n}: paid with ${C.el}, paid with Omni, refused without either and nothing changed`,
      `own ${own}, Omni ${omni}, refused "${can3.why}"`,
    );
    settle(m);
  }
  // the other refusals
  const cases = [];
  const tryIt = (name, mm, hh, c, want) => {
    const before = J(mm);
    const can = LF.can(mm, c);
    const did = LF.exec(mm, c);
    const said = LF.rt(mm)
      .ev.filter((e) => e.t === 'no')
      .pop();
    const good = !can.ok && !did.ok && can.why === want && said && said.why === want && J(mm) === before;
    cases.push(`${name}: "${can.why}"`);
    return good;
  };
  give(h, ['M', 'O']);
  const reach = S.REACH * K.SPACE;
  const far = tryIt('out of reach', m, h, shapeCmd(m, h, 'raise', h.lf.x + reach + 0.002, h.lf.z), 'out of reach');
  const nearOk = LF.can(m, shapeCmd(m, h, 'raise', h.lf.x + reach - 0.002, h.lf.z)).ok;
  ok(
    far && nearOk,
    'a cast further than 2.5 spaces from the caster is refused; just inside it is allowed',
    `reach ${cm(reach)} m`,
  );
  // no line of sight is needed: a mound between the caster and the point changes nothing
  give(h, ['M', 'M', 'M']);
  LF.step(m, [shapeCmd(m, h, 'raise', h.lf.x + 0.03, h.lf.z)]);
  settle(m);
  const blind = !LF.sight(
    m,
    h.lf.x,
    h.lf.y + K.EYE,
    h.lf.z,
    h.lf.x + 0.08,
    g(m, h.lf.x + 0.08, h.lf.z) + 0.002,
    h.lf.z,
  );
  ok(
    blind && LF.can(m, shapeCmd(m, h, 'raise', h.lf.x + 0.08, h.lf.z)).ok,
    'a cast needs no line of sight: allowed at ground the caster cannot see behind a mound',
  );
  give(h, ['M', 'O']);
  ok(
    tryIt('unknown cast', m, h, Object.assign(shapeCmd(m, h, 'raise', pad.x, pad.z), { cast: 'zzz' }), 'unknown cast'),
    'an unknown cast is refused',
  );
  ok(
    tryIt(
      'prototype name',
      m,
      h,
      Object.assign(shapeCmd(m, h, 'raise', pad.x, pad.z), { cast: 'constructor' }),
      'unknown cast',
    ),
    'a cast named after a built-in ("constructor") is refused',
  );
  ok(
    tryIt('no point', m, h, { t: 'shape', uid: h.uid, cast: 'raise' }, 'no ground point') &&
      tryIt('NaN point', m, h, { t: 'shape', uid: h.uid, cast: 'raise', tx: NaN, tz: 0.5 }, 'no ground point'),
    'a cast with no ground point (or a NaN) is refused',
  );
  h.downed = true;
  const down = tryIt('downed', m, h, shapeCmd(m, h, 'raise', pad.x, pad.z), 'downed');
  h.downed = false;
  ok(down, 'a downed pilot cannot cast');
  // from a vehicle seat
  const mv = scene('pair', 'crossing');
  const hv = mv.heroes[0];
  const v = (mv.vehicles || [])[0];
  if (v && LF.Vehicles) {
    // the Crossing's pilots start aboard; one set on foot boards again by the real command
    let how = 'aboard from the start of the Crossing';
    if (hv.ride == null) {
      setAt(mv, hv, v.lf.x + 0.012, v.lf.z);
      give(hv, ['AP', 'AP', 'M', 'O']);
      const ev = LF.step(mv, [{ t: 'board', uid: hv.uid, vid: v.uid }]);
      how =
        hv.ride === v.uid
          ? 'boarded by the `board` command'
          : 'seated by hand (' + ((refused(ev) || {}).why || 'board did nothing') + ')';
      if (hv.ride !== v.uid) hv.ride = v.uid;
    }
    give(hv, ['M', 'O']);
    ok(
      tryIt('from a seat', mv, hv, shapeCmd(mv, hv, 'raise', hv.lf.x + 0.05, hv.lf.z), 'inside a vehicle'),
      'a pilot in a vehicle seat cannot cast',
      `${v.type}, ${how}`,
    );
  } else
    ok(
      false,
      'a pilot in a vehicle seat cannot cast',
      'no vehicle in the Crossing sample, or lf-vehicles.js is not loaded',
    );
  // off the map (the Crossing's fence runs within reach of the map's edge)
  mv.heroes[1].ride = null; // on foot
  setAt(mv, mv.heroes[1], mv.lf.site.fence.x1 - 0.005, 0.5);
  give(mv.heroes[1], ['M', 'O']);
  ok(
    tryIt('off the map', mv, mv.heroes[1], shapeCmd(mv, mv.heroes[1], 'raise', 1.01, 0.5), 'off the map'),
    'a cast at a point off the map is refused',
  );
  note('refusals: ' + cases.join(' | '));
});

/* ───────────────────────────── the shape of each cast ───────────────────────────── */
section('shapes', () => {
  const base = scene('solo', 'elite');
  const pad = openPad(base);
  const X = pad.x;
  const Z = pad.z;
  const fresh = () => {
    const m = scene('solo', 'elite');
    setAt(m, m.heroes[0], X - 0.1, Z); // 10 m back: inside reach and inside the fence
    return m;
  };
  const d = (m, x, z) => g(m, x, z) - g(base, x, z);
  const sources = (m) => LF.rt(m).set.ops.length;

  // Raise
  {
    const m = fresh();
    castNow(m, m.heroes[0], 'raise', X, Z);
    const n = settle(m);
    const top = d(m, X, Z);
    const wHalf = span(-0.06, 0.06, 0.0005, (s) => d(m, X + s, Z) >= top / 2);
    const wHalfZ = span(-0.06, 0.06, 0.0005, (s) => d(m, X, Z + s) >= top / 2);
    const wEye = span(-0.06, 0.06, 0.0005, (s) => d(m, X + s, Z) >= K.EYE);
    ok(
      top >= 0.023 && top <= 0.028 && wHalf >= 0.026 && wHalf <= 0.036 && Math.abs(wHalf - wHalfZ) < 0.004,
      'Raise: a mound about 2.5 m high and 3 m across (at half its height)',
      `${cm(top)} m high, ${cm(wHalf)} m across at half height (${cm(wHalfZ)} m the other way), ${cm(wEye)} m across at eye height`,
    );
    ok(
      n <= 60 && sources(m) === 1,
      'Raise: settles inside 2 seconds and keeps one source',
      `${n} ticks, ${sources(m)} source`,
    );
  }
  // Blast
  let craterDepth = 0;
  {
    const m = fresh();
    castNow(m, m.heroes[0], 'blast', X, Z);
    const n = settle(m);
    const deep = -d(m, X, Z);
    craterDepth = deep;
    const wHalf = span(-0.06, 0.06, 0.0005, (s) => -d(m, X + s, Z) >= deep / 2);
    const mouth = span(-0.06, 0.06, 0.0005, (s) => -d(m, X + s, Z) >= 0.002);
    ok(
      deep >= 0.024 && deep <= 0.032 && wHalf >= 0.032 && wHalf <= 0.045,
      'Blast: a crater about 4 m across (at half its depth) and nearly 3 m deep',
      `${cm(deep)} m deep, ${cm(wHalf)} m across at half depth, ${cm(mouth)} m at the lip`,
    );
    ok(n <= 40 && sources(m) === 1, 'Blast: settles inside a second and a half and keeps one source', `${n} ticks`);
  }
  // Rift
  {
    const m = fresh();
    castNow(m, m.heroes[0], 'rift', X, Z);
    const n = settle(m);
    let deep = 0;
    for (let s = -0.02; s <= 0.16; s += 0.001) deep = Math.max(deep, -d(m, X + s, Z));
    const len = span(-0.04, 0.2, 0.0005, (s) => -d(m, X + s, Z) >= 0.005);
    let first = null;
    for (let s = -0.04; s <= 0.2 && first == null; s += 0.0005) if (-d(m, X + s, Z) >= 0.005) first = s;
    const wide = span(-0.05, 0.05, 0.0005, (s) => -d(m, X + 0.06, Z + s) >= deep / 2);
    const behind = Math.abs(d(m, X - 0.03, Z));
    ok(
      len >= 0.11 && len <= 0.14 && deep >= 0.018 && deep <= 0.026,
      'Rift: a trench about 12 m long and 2 m deep',
      `${cm(len)} m long (deeper than 0.5 m), ${cm(deep)} m deep, ${cm(wide)} m wide at half depth`,
    );
    ok(
      Math.abs(first) <= 0.015 && behind < 0.002,
      'Rift: the trench starts at the cast point and runs along the aim, not behind it',
      `starts ${cm(first)} m from the point; ${cm(behind)} m of change 3 m behind it`,
    );
    ok(n <= 40 && sources(m) === 1, 'Rift: settles inside a second and a half and keeps one source', `${n} ticks`);
  }
  // Shatter
  {
    const m = fresh();
    castNow(m, m.heroes[0], 'shatter', X, Z);
    const n = settle(m);
    let lo = 0;
    let hi = 0;
    let rough = 0;
    let cnt = 0;
    for (let a = -0.05; a <= 0.05; a += 0.002)
      for (let b = -0.05; b <= 0.05; b += 0.002) {
        if (Math.hypot(a, b) > 0.045) continue;
        const v = d(m, X + a, Z + b);
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
        rough += v * v;
        cnt++;
      }
    const out = Math.max(
      ...[0, 1, 2, 3, 4, 5, 6, 7].map((k) =>
        Math.abs(d(m, X + Math.cos((k * Math.PI) / 4) * 0.09, Z + Math.sin((k * Math.PI) / 4) * 0.09)),
      ),
    );
    ok(
      lo <= -0.008 && lo >= -0.02 && hi <= 0.006 && out < 0.003,
      'Shatter: cracks about a metre deep within 4.5 m of the point, nothing raised, the land 9 m away left alone',
      `deepest ${cm(lo)} m, highest ${cm(hi)} m, roughness ${cm(Math.sqrt(rough / cnt))} m rms, ${cm(out)} m of change at 9 m`,
    );
    ok(
      n <= 40 && sources(m) === 4,
      'Shatter: settles inside a second and a half and keeps four sources (three cracks and the roughening)',
      `${n} ticks, ${sources(m)} sources`,
    );
  }
  // Shove and Twist move the land itself: a marker mound shows by how much
  const peak = (m, x0, z0, rad) => {
    let best = -1;
    let bx = 0;
    let bz = 0;
    for (let x = x0 - rad; x <= x0 + rad; x += 0.001)
      for (let z = z0 - rad; z <= z0 + rad; z += 0.001) {
        const v = d(m, x, z);
        if (v > best) ((best = v), (bx = x), (bz = z));
      }
    return { x: bx, z: bz, v: best };
  };
  const marker = (m, x, z) => {
    LF.castLand(m, { cast: 'raise', x, z, y: g(m, x, z) + 0.012, r: 0.02, p: 1 });
    settle(m);
    return peak(m, x, z, 0.01);
  };
  {
    const m = fresh();
    const p0 = marker(m, X, Z);
    castNow(m, m.heroes[0], 'shove', X, Z);
    const n = settle(m);
    const p1 = peak(m, X + 0.05, Z, 0.09);
    const moved = p1.x - p0.x;
    ok(
      moved >= 0.065 && moved <= 0.09 && Math.abs(p1.z - p0.z) < 0.005,
      'Shove: the ground at the point slides about 1 space along the aim',
      `${cm(moved)} m along the aim, ${cm(p1.z - p0.z)} m sideways; the marker ${cm(p0.v)} m -> ${cm(p1.v)} m high`,
    );
    ok(n <= 40, 'Shove: settles inside a second and a half', `${n} ticks`);
  }
  {
    const m = fresh();
    const p0 = marker(m, X + 0.04, Z);
    castNow(m, m.heroes[0], 'twist', X, Z);
    const n = settle(m);
    const op = LF.rt(m).set.ops.find((o) => o.type === TL.D.TWIST);
    const p1 = peak(m, X + 0.04, Z, 0.06);
    const turned = Math.atan2(p1.z - Z, p1.x - X) - Math.atan2(p0.z - Z, p0.x - X);
    const want = S.turnAt(Math.hypot(p0.x - X, p0.z - Z));
    ok(
      Math.abs(turned - want) < 0.05 && turned > 0.3,
      'Twist: the land 4 m from the point turns by LF.Shaper.turnAt, anticlockwise seen from above',
      `turned ${turned.toFixed(3)} rad, turnAt says ${want.toFixed(3)}; ${S.turnAt(0).toFixed(3)} rad at the centre, ${S.turnAt(0.08).toFixed(3)} at 8 m, ${S.turnAt(0.146).toFixed(3)} at 14.6 m`,
    );
    ok(
      op && op.p <= 0.1 && op.r >= 0.09 && n <= 60,
      'Twist: the source the land engine holds is inside the gentle limit, and it settles inside 2 seconds',
      op ? `strength ${op.p.toFixed(4)}, radius ${op.r.toFixed(4)}, ${n} ticks` : 'no twist source',
    );
  }
  // Melt undoes
  {
    const m = fresh();
    const h = m.heroes[0];
    castNow(m, h, 'raise', X, Z);
    settle(m);
    const top0 = d(m, X, Z);
    castNow(m, h, 'melt', X, Z);
    const n = settle(m);
    const top1 = d(m, X, Z);
    const m2 = fresh();
    castNow(m2, m2.heroes[0], 'blast', X, Z);
    settle(m2);
    const pit0 = d(m2, X, Z);
    castNow(m2, m2.heroes[0], 'melt', X, Z);
    settle(m2);
    const pit1 = d(m2, X, Z);
    const m3 = fresh();
    castNow(m3, m3.heroes[0], 'rift', X, Z);
    settle(m3);
    let r0 = 0;
    for (let s = 0; s <= 0.12; s += 0.002) r0 = Math.min(r0, d(m3, X + s, Z));
    setAt(m3, m3.heroes[0], X - 0.05, Z);
    castNow(m3, m3.heroes[0], 'melt', X + 0.06, Z);
    settle(m3);
    let r1 = 0;
    for (let s = 0; s <= 0.12; s += 0.002) r1 = Math.min(r1, d(m3, X + s, Z));
    ok(top0 > 0.023 && top1 < top0 * 0.4, 'Melt lowers a mound it is cast on', `${cm(top0)} m -> ${cm(top1)} m`);
    ok(pit0 < -0.024 && pit1 > -0.003, 'Melt fills a crater it is cast on', `${cm(pit0)} m -> ${cm(pit1)} m`);
    ok(
      r0 < -0.018 && r1 > -0.006,
      'Melt fills a trench it is cast on the middle of',
      `deepest ${cm(r0)} m -> ${cm(r1)} m`,
    );
    const m4 = fresh();
    castNow(m4, m4.heroes[0], 'melt', X, Z);
    settle(m4);
    let virgin = 0;
    for (let a = -0.1; a <= 0.1; a += 0.004)
      for (let b = -0.1; b <= 0.1; b += 0.004) virgin = Math.max(virgin, Math.abs(d(m4, X + a, Z + b)));
    ok(
      virgin < 0.006 && n <= 130,
      'Melt on untouched ground only smooths it, and settles inside 4.5 seconds',
      `moves it at most ${cm(virgin)} m; ${n} ticks`,
    );
  }
  // Shatter roughens what is there, and never makes a trap of it
  {
    const m = fresh();
    const h = m.heroes[0];
    castNow(m, h, 'blast', X, Z);
    settle(m);
    for (let k = 0; k < 4; k++) {
      setAt(m, h, X - 0.1, Z);
      castNow(m, h, 'shatter', X, Z);
      settle(m);
    }
    const out = walk(m, h, { x: X, z: Z }, { x: X + 0.07, z: Z });
    ok(
      out > 0 && out < 300 && -d(m, X, Z) > craterDepth,
      'a crater shattered four times is deeper and rougher, and a walker still climbs out of it',
      `${cm(-d(m, X, Z))} m deep; out in ${out} ticks`,
    );
  }
  note(`measured on the Elite sample at pad ${pad.id} (${X.toFixed(3)}, ${Z.toFixed(3)})`);
});

/* ───────────────────────────── sight and wind ───────────────────────────── */
section('cover', () => {
  const m = scene('pair', 'survey');
  const [a, b] = m.heroes;
  const pad = openPad(m);
  const wind = m.lf.site.wind;
  // the two pilots stand 6 m apart along the wind, the point between them
  const ux = wind ? wind.dx : 1;
  const uz = wind ? wind.dz : 0;
  setAt(m, a, pad.x + ux * 0.03, pad.z + uz * 0.03); // downwind of the point
  setAt(m, b, pad.x - ux * 0.03, pad.z - uz * 0.03); // upwind of it
  const before = {
    sees: LF.sees(m, a, b),
    sa: wind ? LF.sheltered(m, a, wind) : null,
    sb: wind ? LF.sheltered(m, b, wind) : null,
  };
  castNow(m, a, 'raise', pad.x, pad.z);
  settle(m);
  const after = {
    sees: LF.sees(m, a, b),
    sa: wind ? LF.sheltered(m, a, wind) : null,
    sb: wind ? LF.sheltered(m, b, wind) : null,
  };
  ok(
    before.sees && !after.sees && !LF.sees(m, b, a),
    'a Raise between two standing pilots stops their line of sight, both ways',
    `before ${before.sees}, after ${after.sees}`,
  );
  ok(
    !!wind && before.sa === false && after.sa === true && after.sb === false,
    'a Raise shelters the pilot downwind of it from the wind, and not the one upwind',
    wind
      ? `wind (${wind.dx}, ${wind.dz}); downwind pilot ${before.sa} -> ${after.sa}, upwind pilot ${before.sb} -> ${after.sb}`
      : 'the Survey sample has no wind',
  );
  // beside the mound the line is open again
  setAt(m, b, pad.x - ux * 0.03 - uz * 0.05, pad.z - uz * 0.03 + ux * 0.05);
  setAt(m, a, pad.x + ux * 0.03 - uz * 0.05, pad.z + uz * 0.03 + ux * 0.05);
  ok(LF.sees(m, a, b), 'five metres to the side of the mound the two see each other again');
  // a berm left by Brace is a mark, not cover: it stops no sight and no wind
  const m2 = scene('pair', 'survey', (e) => e === m.enemies[0] || true);
  const foe = m2.enemies.find((e) => e.alive);
  const p2 = openPad(m2);
  const [c, e2] = m2.heroes;
  if (foe) {
    setAt(m2, c, p2.x, p2.z);
    setAt(m2, e2, p2.x, p2.z + 0.2);
    setAt(m2, foe, p2.x + (wind ? -wind.dx : 1) * 0.06, p2.z + (wind ? -wind.dz : 0) * 0.06); // upwind of the pilot
    foe.intent = null;
    give(c, ['AP', 'AP']);
    const ev = LF.step(m2, [{ t: 'basic', uid: c.uid, key: 'brace' }]);
    settle(m2);
    ok(
      ev.some((e) => e.t === 'land' && e.cast === 'raise') &&
        LF.sees(m2, c, foe) &&
        (!wind || !LF.sheltered(m2, c, wind)),
      'the berm a Brace leaves blocks no sight and gives no shelter from the wind',
    );
  } else
    ok(
      false,
      'the berm a Brace leaves blocks no sight and gives no shelter from the wind',
      'no foe in the Survey sample',
    );
});

/* ───────────────────────────── walking ───────────────────────────── */
section('walk', () => {
  const base = scene('solo', 'elite');
  const pad = openPad(base);
  const X = pad.x;
  const Z = pad.z;
  const fresh = (name, px, pz) => {
    const m = scene('solo', 'elite');
    setAt(m, m.heroes[0], X - 0.1, Z);
    castNow(m, m.heroes[0], name, px == null ? X : px, pz == null ? Z : pz);
    settle(m);
    return m;
  };
  const sec = (t) => (t / LF.HZ).toFixed(2) + ' s';
  {
    const m = fresh('blast');
    const c1 = extra(m, base, { x: X - 0.06, z: Z }, { x: X + 0.06, z: Z });
    const c2 = extra(m, base, { x: X, z: Z - 0.06 }, { x: X, z: Z + 0.06 });
    const c3 = extra(m, base, { x: X - 0.06, z: Z + 0.008 }, { x: X + 0.06, z: Z + 0.008 });
    const out = walk(m, m.heroes[0], { x: X, z: Z }, { x: X + 0.06, z: Z });
    const flat = walk(base, base.heroes[0], { x: X, z: Z }, { x: X + 0.06, z: Z });
    ok(
      Math.min(c1, c2, c3) >= LF.HZ,
      'crossing a Blast crater costs a walker at least a second',
      `+${sec(c1)} and +${sec(c2)} through the middle, +${sec(c3)} 0.8 m off it`,
    );
    ok(
      out > 0 && out < flat * 3,
      'a walker at the bottom of a crater walks out: it is never a trap',
      `${out} ticks to 6 m away (${flat} on the flat)`,
    );
  }
  {
    const m = fresh('rift');
    const c1 = extra(m, base, { x: X + 0.06, z: Z - 0.06 }, { x: X + 0.06, z: Z + 0.06 });
    const c2 = extra(m, base, { x: X + 0.1, z: Z - 0.06 }, { x: X + 0.1, z: Z + 0.06 });
    const c3 = extra(m, base, { x: X + 0.02, z: Z - 0.06 }, { x: X + 0.02, z: Z + 0.06 });
    const out = walk(m, m.heroes[0], { x: X + 0.06, z: Z }, { x: X + 0.06, z: Z + 0.06 });
    const flat = walk(base, base.heroes[0], { x: X + 0.06, z: Z }, { x: X + 0.06, z: Z + 0.06 });
    const along = walk(m, m.heroes[0], { x: X + 0.02, z: Z }, { x: X + 0.11, z: Z });
    ok(
      Math.min(c1, c2, c3) >= LF.HZ,
      'crossing a Rift trench costs a walker at least a second, anywhere along it',
      `+${sec(c1)} at the middle, +${sec(c2)} at 10 m, +${sec(c3)} at 2 m`,
    );
    ok(
      out > 0 && out < flat * 3 && along > 0,
      'a walker in the trench climbs out of its side, and can walk its length',
      `${out} ticks out (${flat} on the flat); ${along} ticks along 9 m of its floor`,
    );
  }
  {
    const m = fresh('shatter');
    const costs = [];
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 8;
      costs.push(
        extra(
          m,
          base,
          { x: X - Math.cos(a) * 0.08, z: Z - Math.sin(a) * 0.08 },
          { x: X + Math.cos(a) * 0.08, z: Z + Math.sin(a) * 0.08 },
        ),
      );
    }
    const out = walk(m, m.heroes[0], { x: X, z: Z }, { x: X + 0.06, z: Z });
    ok(
      costs.every((c) => c >= 6 && c <= 60) && out > 0,
      'crossing Shattered ground costs a walker something whichever way it is crossed, never more than 2 seconds, and never traps',
      costs.map((c) => '+' + sec(c)).join(', '),
    );
  }
  {
    const m = fresh('raise');
    const over = extra(m, base, { x: X - 0.06, z: Z }, { x: X + 0.06, z: Z });
    const round = extra(m, base, { x: X - 0.06, z: Z + 0.03 }, { x: X + 0.06, z: Z + 0.03 });
    ok(
      over > LF.HZ && round < 10,
      'a Raise mound is a climb to go over and nothing to go round',
      `+${sec(over)} over the top, +${sec(round)} three metres to the side`,
    );
  }
});

/* ───────────────────────────── the bore ───────────────────────────── */
section('bore', () => {
  // through a ledge: the Survey's plateau, from the pad below its climb
  const base = scene('solo', 'survey');
  const site = base.lf.site;
  const hp = Object.values(site.pads).find((p) => p.height);
  const cl = (site.climbs || []).find((c) => c.b === hp.id || c.a === hp.id);
  const gp = site.pads[cl.a === hp.id ? cl.b : cl.a];
  const dl = Math.hypot(hp.x - gp.x, hp.z - gp.z);
  const ux = (hp.x - gp.x) / dl;
  const uz = (hp.z - gp.z) / dl;
  let foot = 0;
  for (let s = 0; s < dl; s += 0.0005)
    if (g(base, gp.x + ux * s, gp.z + uz * s) - gp.y > 0.004) {
      foot = s;
      break;
    }
  const m = scene('solo', 'survey');
  const h = m.heroes[0];
  // the pilot stands 6 m short of the wall and points at the top of it, 6 m past its foot
  setAt(m, h, gp.x + ux * (foot - 0.06), gp.z + uz * (foot - 0.06));
  const px = gp.x + ux * (foot + 0.06);
  const pz = gp.z + uz * (foot + 0.06);
  const wallTop = g(m, px, pz) - h.lf.y;
  give(h, ['S']);
  const aim = S.aim(m, h.uid, 'bore', { x: px, z: pz, y: g(m, px, pz) });
  const mouthAt = aim.x == null ? NaN : (aim.x - gp.x) * ux + (aim.z - gp.z) * uz;
  ok(
    aim.ok && Math.abs(mouthAt - foot) < 0.012 && Math.abs(aim.y - h.lf.y) < 0.006,
    "Bore aimed at the top of a ledge opens at the foot of its wall, on the caster's level",
    `the point is ${cm(wallTop)} m above the pilot; the mouth is ${cm(mouthAt - foot)} m from the foot and ${cm(aim.y - h.lf.y)} m above the pilot's feet`,
  );
  const ev = LF.step(m, [shapeCmd(m, h, 'bore', px, pz)]);
  const n = settle(m);
  const set = LF.rt(m).set;
  const y0 = aim.y;
  const axisY = y0 + S.LAND.bore.lift;
  // how much rock the axis went through, the headroom, and the floor
  let dug = 0;
  let minHead = 9;
  let floorDev = 0;
  let last = 0;
  const bset = LF.rt(base).set;
  for (let s = -0.02; s < 0.16; s += 0.0005) {
    const x = aim.x + ux * s;
    const z = aim.z + uz * s;
    if (bset.field(x, axisY, z) < 0 && set.field(x, axisY, z) > 0) {
      dug += 0.0005;
      last = s;
      const fl = g(m, x, z, y0);
      let roof = null;
      for (let y = fl + 0.0005; y < fl + 0.06 && roof == null; y += 0.0005) if (set.field(x, y, z) < 0) roof = y;
      if (roof != null) minHead = Math.min(minHead, roof - fl);
      floorDev = Math.max(floorDev, Math.abs(fl - y0));
    }
  }
  ok(
    !refused(ev) && dug >= 0.06,
    'Bore: a tunnel right through the rock of the ledge (the plateau is 7.5 m through at its foot)',
    `${cm(dug)} m of rock opened along the axis; settled in ${n} ticks`,
  );
  ok(
    minHead >= K.PILOT_H && minHead < 1 && floorDev <= 0.008,
    'Bore: the tunnel is level and tall enough to stand in',
    `headroom at least ${cm(minHead)} m (a pilot is ${cm(K.PILOT_H)} m); its floor within ${cm(floorDev)} m of the mouth's level`,
  );
  // walk it, end to end: from where the pilot stood, under the plateau, out of the far side
  const A = { x: h.lf.x, z: h.lf.z };
  const B = { x: aim.x + ux * (last + 0.01), z: aim.z + uz * (last + 0.01) };
  setAt(m, h, A.x, A.z);
  let t = 0;
  let under = 0;
  let climbed = 0;
  while (Math.hypot(B.x - h.lf.x, B.z - h.lf.z) > 0.002 && t++ < 900) {
    const dd = Math.hypot(B.x - h.lf.x, B.z - h.lf.z);
    LF.step(m, [{ t: 'move', uid: h.uid, x: (B.x - h.lf.x) / dd, z: (B.z - h.lf.z) / dd }]);
    under = Math.max(under, g(m, h.lf.x, h.lf.z) - h.lf.y);
    climbed = Math.max(climbed, h.lf.y - y0);
  }
  const tFlat = Math.round(Math.hypot(B.x - A.x, B.z - A.z) / (K.JOG / LF.HZ));
  ok(
    t < 900 && t <= tFlat * 1.3 && under > 0.025 && climbed < 0.006 && wrong(m) === null,
    'Bore: a pilot walks it end to end at a jog, under the plateau and out of the far side, without climbing',
    `${t} ticks for ${cm(Math.hypot(B.x - A.x, B.z - A.z))} m (${tFlat} on the flat); up to ${cm(under)} m from its feet to the plateau above; never more than ${cm(climbed)} m above the mouth`,
  );
  const back = walk(m, h, B, A);
  ok(back > 0 && back <= tFlat * 1.3, 'Bore: and walks back through it', `${back} ticks`);
  // through anything: a Raise mound, from its foot
  const m2 = scene('solo', 'elite');
  const b2 = scene('solo', 'elite');
  const pad = openPad(m2);
  const h2 = m2.heroes[0];
  setAt(m2, h2, pad.x - 0.08, pad.z);
  castNow(m2, h2, 'raise', pad.x, pad.z);
  settle(m2);
  const A2 = { x: pad.x - 0.05, z: pad.z };
  const B2 = { x: pad.x + 0.05, z: pad.z };
  const over = extra(m2, b2, A2, B2);
  setAt(m2, h2, pad.x - 0.08, pad.z);
  const a2 = S.aim(m2, h2.uid, 'bore', { x: pad.x, z: pad.z });
  castNow(m2, h2, 'bore', pad.x, pad.z);
  settle(m2);
  const y2 = g(b2, pad.x, pad.z);
  let rise = 0;
  setAt(m2, h2, A2.x, A2.z);
  let t2 = 0;
  while (h2.lf.x < B2.x - 0.002 && t2++ < 600) {
    LF.step(m2, [{ t: 'move', uid: h2.uid, x: 1, z: 0 }]);
    rise = Math.max(rise, h2.lf.y - y2);
  }
  const through = t2 - walk(b2, b2.heroes[0], A2, B2);
  ok(
    a2.x < pad.x - 0.01 && a2.x > pad.x - 0.05 && t2 < 600 && through < over / 2 && rise < 0.006 && wrong(m2) === null,
    "Bore through a Raise mound opens at the mound's foot and cuts a level way through it",
    `the mouth is ${cm(pad.x - a2.x)} m short of the mound's middle; over the mound cost +${(over / LF.HZ).toFixed(2)} s, through it +${(through / LF.HZ).toFixed(2)} s, never more than ${cm(rise)} m above the ground it started on`,
  );
  // into a hillside with no wall on the way: it opens at the point, and runs level under the hill for its full length
  const m4 = scene('solo', 'elite');
  const h4 = m4.heroes[0];
  const mp = midPad(m4);
  LF.castLand(m4, { cast: 'raise', x: mp.x, z: mp.z, r: 0.16, p: 1 }); // a hill 16 m in radius, by the land's own door
  settle(m4);
  const hill = g(m4, mp.x, mp.z) - g(b2, mp.x, mp.z);
  const b4 = JSON.parse(J(m4));
  LF.attach(b4);
  setAt(m4, h4, mp.x - 0.2, mp.z);
  const a4 = S.aim(m4, h4.uid, 'bore', { x: mp.x - 0.13, z: mp.z });
  castNow(m4, h4, 'bore', mp.x - 0.13, mp.z);
  settle(m4);
  let dug4 = 0;
  let end4 = 0;
  const axis4 = a4.y + S.LAND.bore.lift;
  for (let s = -0.03; s < 0.16; s += 0.0005)
    if (LF.rt(b4).set.field(a4.x + s, axis4, mp.z) < 0 && LF.rt(m4).set.field(a4.x + s, axis4, mp.z) > 0) {
      dug4 += 0.0005;
      end4 = s;
    }
  const t4 = walk(m4, h4, { x: a4.x - 0.02, z: mp.z }, { x: a4.x + end4 - 0.006, z: mp.z });
  const roofed = g(m4, h4.lf.x, h4.lf.z) - h4.lf.y;
  ok(
    Math.abs(a4.x - (mp.x - 0.13)) < 1e-9 &&
      t4 > 0 &&
      roofed > 0.015 &&
      Math.abs(h4.lf.y - a4.y) < 0.008 &&
      wrong(m4) === null,
    'Bore: with no wall on the way it opens at the point; into a raised hillside it is a cutting that becomes a tunnel, walked to its blind end',
    `a ${cm(hill)} m hill; ${cm(dug4)} m of earth opened along the axis, to ${cm(end4)} m past the point; ${t4} ticks; ${cm(roofed)} m from the pilot's feet to the hillside above; ${cm(h4.lf.y - a4.y)} m above the mouth`,
  );
  // its full length, in the site's own rock: the cast's own numbers, 3.5 m under a pad
  const m5 = scene('solo', 'elite');
  const LB = S.LAND.bore;
  const y5 = pad.y - 0.035;
  LF.castLand(m5, { cast: 'bore', x: pad.x, z: pad.z, y: y5, r: LB.r, p: LB.p, dx: 1, dy: 0, dz: 0 });
  settle(m5);
  const set5 = LF.rt(m5).set;
  let a5 = null;
  let e5 = null;
  for (let s = -0.05; s < 0.25; s += 0.0005)
    if (set5.field(pad.x + s, y5, pad.z) > 0) {
      if (a5 == null) a5 = s;
      e5 = s;
    }
  const radAt = (f) => {
    let up = 0;
    for (let q = 0; q < 0.03; q += 0.0002) {
      if (set5.field(pad.x + a5 + (e5 - a5) * f, y5 + q, pad.z) > 0) up = q;
      else break;
    }
    return up;
  };
  const rads = [0.1, 0.5, 0.9].map(radAt);
  ok(
    e5 - a5 >= 0.1 &&
      e5 - a5 <= 0.12 &&
      e5 >= 0.085 &&
      e5 <= 0.1 &&
      Math.min(...rads) >= 0.008 &&
      rads[1] >= 0.012 &&
      Math.abs(g(m5, pad.x + 0.04, pad.z) - g(b2, pad.x + 0.04, pad.z)) < 0.0005,
    'Bore: in solid ground the tunnel is about 10 m long from the point and over a metre in radius at its middle, and the surface above it is untouched',
    `the surface moved ${cm(g(m5, pad.x + 0.04, pad.z) - g(b2, pad.x + 0.04, pad.z))} m; ${cm(e5 - a5)} m of air, from ${cm(a5)} m to ${cm(e5)} m of the point; radius ${rads.map(cm).join(' / ')} m at a tenth, half and nine tenths of its length`,
  );
  // on open ground it is only a level groove
  const m3 = scene('solo', 'elite');
  setAt(m3, m3.heroes[0], pad.x - 0.1, pad.z);
  castNow(m3, m3.heroes[0], 'bore', pad.x, pad.z);
  settle(m3);
  let groove = 0;
  for (let s = 0; s < 0.1; s += 0.002) groove = Math.max(groove, g(b2, pad.x + s, pad.z) - g(m3, pad.x + s, pad.z));
  const cross = extra(m3, b2, { x: pad.x + 0.04, z: pad.z - 0.05 }, { x: pad.x + 0.04, z: pad.z + 0.05 });
  ok(
    groove < 0.015 && cross < LF.HZ,
    'Bore on open ground is only a level groove, cheap to cross',
    `${cm(groove)} m at its deepest (where the ground rises along it); +${(cross / LF.HZ).toFixed(2)} s to cross`,
  );
});

/* ───────────────────────────── units ───────────────────────────── */
section('units', () => {
  /** A scene with two pilots and the foes still standing, none of them acting. Returns { m, a, b, foes, X, Z }. */
  const stage = (arch) => {
    const m = scene('pair', arch || 'elite', () => true);
    const pad = midPad(m);
    const [a, b] = m.heroes;
    for (const h of m.heroes) h.ride = null;
    setAt(m, a, pad.x - 0.12, pad.z); // the caster aims along +x
    park(m, b, pad.x - 0.12, pad.z + 0.02);
    const foes = m.enemies.filter((e) => e.alive && e.lf);
    foes.forEach((e, i) => park(m, e, pad.x + 0.02 * i, pad.z + 0.19)); // out of the way, inside the fence
    return { m, a, b, foes, X: pad.x, Z: pad.z };
  };
  const still = (m) => LF.units(m).every((u) => !u.lf || (!u.lf.fall && (!u.lf.act || u.lf.act.k !== 'shoved')));
  const run = (m) => {
    let n = 0;
    let bad = null;
    do {
      LF.step(m, []);
      for (const u of LF.units(m))
        if (u.lf && u.lf.y - (u.lf.airY || 0) < g(m, u.lf.x, u.lf.z, u.lf.y) - 1e-6)
          bad = bad || `${u.name} was inside the ground at tick ${n}`;
    } while ((LF.rt(m).live || !still(m)) && n++ < 900);
    return bad;
  };
  // Raise carries whoever stands there up
  {
    const { m, a, b, foes, X, Z } = stage();
    const f = foes[0];
    setAt(m, b, X + 0.003, Z);
    setAt(m, f, X - 0.004, Z + 0.003);
    const y0 = b.lf.y;
    const f0 = f.lf.y;
    const hp = hpOf(m);
    castNow(m, a, 'raise', X, Z);
    const bad = run(m);
    ok(
      !bad && b.lf.y - y0 > 0.02 && f.lf.y - f0 > 0.018 && wrong(m) === null && hpOf(m) === hp,
      'a pilot and a foe standing where a Raise is cast ride it up, and nobody is hurt',
      bad || wrong(m) || `pilot +${cm(b.lf.y - y0)} m, ${f.name} +${cm(f.lf.y - f0)} m`,
    );
  }
  // Blast drops them in
  {
    const { m, a, b, foes, X, Z } = stage();
    const f = foes[0];
    setAt(m, b, X + 0.003, Z);
    setAt(m, f, X - 0.004, Z + 0.003);
    const y0 = b.lf.y;
    const f0 = f.lf.y;
    const hp = hpOf(m);
    castNow(m, a, 'blast', X, Z);
    const fell = b.lf.fall || 0;
    const bad = run(m);
    ok(
      !bad && y0 - b.lf.y > 0.02 && f0 - f.lf.y > 0.018 && wrong(m) === null && hpOf(m) === hp,
      'a pilot and a foe standing where a Blast is cast drop into the crater (falling, never inside the ground), and nobody is hurt',
      bad ||
        wrong(m) ||
        `pilot ${cm(b.lf.y - y0)} m, ${f.name} ${cm(f.lf.y - f0)} m; in the air on the first tick: ${fell ? 'yes' : 'no'}`,
    );
    const out = walk(m, b, { x: b.lf.x, z: b.lf.z }, { x: X + 0.06, z: Z });
    ok(out > 0, 'and the pilot who dropped in walks out', `${out} ticks`);
  }
  // Shove
  const shoveIn = (arch, label, spaces) => {
    const { m, a, b, foes: all, X, Z } = stage(arch);
    const foes = all.filter((e) => !LF.unmoved(e)); // a Warden is rooted by nature: it is not the free one
    const f = foes[0];
    const f2 = foes[1];
    setAt(m, b, X + 0.02, Z);
    setAt(m, f, X - 0.03, Z + 0.02);
    if (f2) {
      setAt(m, f2, X, Z - 0.04);
      T.anchorEnt(m, f2, 2);
    }
    const at = { b: [b.lf.x, b.lf.z], f: [f.lf.x, f.lf.z], f2: f2 ? [f2.lf.x, f2.lf.z] : null, a: [a.lf.x, a.lf.z] };
    const hp = hpOf(m);
    castNow(m, a, 'shove', X, Z);
    const bad = run(m);
    const db = b.lf.x - at.b[0];
    const df = f.lf.x - at.f[0];
    const want = spaces * K.SPACE;
    const held = f2 ? Math.hypot(f2.lf.x - at.f2[0], f2.lf.z - at.f2[1]) : 0;
    ok(
      !bad &&
        Math.abs(db - want) < 0.012 &&
        Math.abs(df - want) < 0.012 &&
        Math.abs(b.lf.z - at.b[1]) < 0.01 &&
        held < 1e-9 &&
        Math.hypot(a.lf.x - at.a[0], a.lf.z - at.a[1]) < 1e-9 &&
        wrong(m) === null &&
        hpOf(m) === hp,
      `Shove (${label}): a pilot and a foe within a space of the point go ${spaces} space${spaces > 1 ? 's' : ''} along the aim, the Anchored foe holds, the caster 12 m away stays, nobody is hurt`,
      bad ||
        wrong(m) ||
        `pilot ${cm(db)} m, ${f.name} ${cm(df)} m, Anchored ${f2 ? f2.name + ' ' + cm(held) + ' m' : '(no second foe)'}${hpOf(m) === hp ? '' : '; SOMEONE WAS HURT'}`,
    );
  };
  shoveIn('elite', 'normal gravity', 1);
  shoveIn('swarm', 'light gravity: the engine adds a space', 2);
  shoveIn('vault', 'heavy gravity', 1);
  // the caster is on the ground too; and a cast is instant, so it can be made in the middle of a Dash
  {
    const { m, a, X, Z } = stage();
    setAt(m, a, X, Z);
    const x0 = a.lf.x;
    castNow(m, a, 'shove', X + 0.03, Z);
    const bad = run(m);
    const went = a.lf.x - x0;
    give(a, ['AP', 'AP', 'M']);
    LF.step(m, [{ t: 'dash', uid: a.uid, x: 0, z: 1 }]);
    const dashing = !!(a.lf.act && a.lf.act.k === 'dash');
    const ev = LF.step(m, [shapeCmd(m, a, 'raise', a.lf.x + 0.05, a.lf.z)]);
    const stillDashing = !!(a.lf.act && a.lf.act.k === 'dash');
    ok(
      !bad &&
        Math.abs(went - K.SPACE) < 0.012 &&
        dashing &&
        stillDashing &&
        !refused(ev) &&
        ev.some((e) => e.t === 'land'),
      'a caster within a space of its own Shove goes with the ground; and a cast made in the middle of a Dash is carried out without ending the Dash',
      bad ||
        `the caster went ${cm(went)} m; dashing ${dashing}, cast ${refused(ev) ? 'refused: ' + refused(ev).why : 'made'}, still dashing ${stillDashing}`,
    );
  }
  // Shove toward the fence: nobody leaves
  {
    const { m, a, b } = stage();
    const F = m.lf.site.fence;
    const z = (F.z0 + F.z1) / 2;
    setAt(m, a, F.x1 - 0.1, z);
    setAt(m, b, F.x1 - 0.02, z);
    castNow(m, a, 'shove', F.x1 - 0.02, z);
    const bad = run(m);
    ok(
      !bad && wrong(m) === null && b.lf.x <= F.x1 + 1e-9,
      'a Shove toward the fence stops at the fence',
      bad || wrong(m) || `pilot at ${cm(F.x1 - b.lf.x)} m inside it`,
    );
  }
  // Twist
  {
    const { m, a, b, foes, X, Z } = stage();
    const f = foes[0];
    const f2 = foes[1];
    park(m, a, X - 0.19, Z);
    setAt(m, b, X + 0.04, Z);
    setAt(m, f, X, Z + 0.08);
    if (f2) {
      setAt(m, f2, X - 0.03, Z - 0.03);
      T.anchorEnt(m, f2, 2);
    }
    const at = {
      b: [b.lf.x - X, b.lf.z - Z],
      f: [f.lf.x - X, f.lf.z - Z],
      f2: f2 ? [f2.lf.x, f2.lf.z] : null,
      a: [a.lf.x, a.lf.z],
    };
    const yaw0 = b.lf.yaw;
    const hp = hpOf(m);
    castNow(m, a, 'twist', X, Z);
    const bad = run(m);
    const turn = (u, p) => {
      let t = Math.atan2(u.lf.z - Z, u.lf.x - X) - Math.atan2(p[1], p[0]);
      if (t < -Math.PI) t += 2 * Math.PI;
      return t;
    };
    const tb = turn(b, at.b);
    const tf = turn(f, at.f);
    const wb = S.turnAt(Math.hypot(at.b[0], at.b[1]));
    const wf = S.turnAt(Math.hypot(at.f[0], at.f[1]));
    const rb = Math.hypot(b.lf.x - X, b.lf.z - Z) - Math.hypot(at.b[0], at.b[1]);
    const held = f2 ? Math.hypot(f2.lf.x - at.f2[0], f2.lf.z - at.f2[1]) : 0;
    ok(
      !bad &&
        Math.abs(tb - wb) < 0.06 &&
        Math.abs(tf - wf) < 0.06 &&
        Math.abs(rb) < 0.006 &&
        held < 1e-9 &&
        Math.abs(b.lf.yaw - yaw0 - wb) < 0.01 &&
        wrong(m) === null &&
        hpOf(m) === hp,
      'Twist: a pilot 4 m and a foe 8 m from the point are carried round it by the angle the land turns there, the Anchored foe holds, nobody is hurt',
      bad ||
        wrong(m) ||
        `pilot turned ${tb.toFixed(3)} rad (the land ${wb.toFixed(3)}) and is ${cm(rb)} m further out; ${f.name} ${tf.toFixed(3)} (the land ${wf.toFixed(3)}); Anchored moved ${cm(held)} m; caster moved ${cm(Math.hypot(a.lf.x - at.a[0], a.lf.z - at.a[1]))} m`,
    );
  }
  // all eight with a crowd on the point, in heavy gravity: no damage from any
  {
    const { m, a, b, foes, X, Z } = stage('vault');
    const hp = hpOf(m);
    let bad = null;
    for (const C of S.CASTS) {
      setAt(m, a, X - 0.12, Z);
      setAt(m, b, X + 0.004, Z);
      foes.forEach((e, i) => setAt(m, e, X + Math.cos(i * 2.1) * 0.03, Z + Math.sin(i * 2.1) * 0.03));
      foes.forEach((e) => (e.intent = null));
      const ev = castNow(m, a, C.cast, X, Z);
      if (refused(ev)) bad = bad || `${C.n} refused: ${refused(ev).why}`;
      if (ev.some((e) => e.t === 'hit')) bad = bad || `${C.n} hit someone`;
      bad = bad || run(m) || wrong(m);
      for (const e of m.enemies) e.intent = null;
      if (m.over) bad = bad || 'the mission ended';
    }
    ok(
      !bad && hpOf(m) === hp,
      "all eight casts on a point crowded with two pilots and the Vault's foes, in heavy gravity: no damage, nobody in the ground or over the fence",
      bad || (hpOf(m) === hp ? `${foes.length} foes` : 'hit points changed'),
    );
  }
});

/* ───────────────────────────── awkward places ───────────────────────────── */
section('places', () => {
  /** Cast all eight at one point (a fresh scene each), a second pilot standing on it. One line. */
  const everyCast = (label, arch, find, keep) => {
    const out = [];
    let bad = null;
    let extraNote = '';
    for (const C of S.CASTS) {
      const m = scene('pair', arch, keep);
      const [a, b] = m.heroes;
      const at = find(m);
      if (!at) {
        bad = 'no such place in the ' + arch + ' sample';
        break;
      }
      for (const h of m.heroes) h.ride = null; // the Crossing's pilots start aboard: these scenes are on foot
      for (const e of m.enemies)
        if (e.alive && e.lf && !at.foe) setAt(m, e, at.cx, at.cz + (at.cz > 0.5 ? -0.19 : 0.19));
      setAt(m, a, at.cx, at.cz);
      if (at.stand !== false) setAt(m, b, at.bx == null ? at.x : at.bx, at.bz == null ? at.z : at.bz);
      else setAt(m, b, at.cx, at.cz + 0.01);
      for (const e of m.enemies) e.intent = null;
      const before = at.watch ? at.watch(m) : null;
      const ev = castNow(m, a, C.cast, at.x, at.z);
      const r = refused(ev);
      let n = 0;
      do LF.step(m, []);
      while (
        (LF.rt(m).live || LF.units(m).some((u) => u.lf && (u.lf.fall || (u.lf.act && u.lf.act.k === 'shoved')))) &&
        n++ < 900
      );
      const w = wrong(m);
      let nan = false;
      for (let i = -3; i <= 3; i++)
        for (let k = -3; k <= 3; k++)
          if (
            !Number.isFinite(g(m, Math.min(1, Math.max(0, at.x + i * 0.02)), Math.min(1, Math.max(0, at.z + k * 0.02))))
          )
            nan = true;
      if (w || nan || r || n > 900)
        bad =
          bad ||
          `${C.n}: ${r ? 'refused (' + r.why + ')' : w || (nan ? 'the ground is not a number' : 'never came to rest')}`;
      if (at.after) {
        const s = at.after(m, before, C);
        if (s && s.bad) bad = bad || `${C.n}: ${s.bad}`;
        if (s && s.note) extraNote = s.note;
      }
      out.push(C.n);
    }
    ok(
      !bad && out.length === 8,
      `${label}: all eight casts are carried out, the land stays a number, and every body ends on the ground inside the fence`,
      bad || extraNote,
    );
  };
  const mid = (m) => (m.lf.site.fence.z0 + m.lf.site.fence.z1) / 2;
  everyCast('on the fence line', 'elite', (m) => ({
    x: m.lf.site.fence.x1,
    z: mid(m),
    cx: m.lf.site.fence.x1 - 0.06,
    cz: mid(m),
  }));
  everyCast('beyond the fence, a pilot standing against it', 'elite', (m) => ({
    x: m.lf.site.fence.x1 + 0.03,
    z: mid(m),
    cx: m.lf.site.fence.x1 - 0.05,
    cz: mid(m),
    bx: m.lf.site.fence.x1 - 0.001,
    bz: mid(m),
  }));
  everyCast('in a corner of the fence', 'elite', (m) => ({
    x: m.lf.site.fence.x0 + 0.004,
    z: m.lf.site.fence.z0 + 0.004,
    cx: m.lf.site.fence.x0 + 0.06,
    cz: m.lf.site.fence.z0 + 0.06,
  }));
  everyCast('at the edge of the map', 'crossing', (m) => ({
    x: 1,
    z: mid(m),
    cx: m.lf.site.fence.x1 - 0.01,
    cz: mid(m),
    bx: m.lf.site.fence.x1 - 0.002,
    bz: mid(m) + 0.01,
  }));
  everyCast('in the corner of the map', 'crossing', (m) => ({
    x: 0,
    z: m.lf.site.fence.z0 - 0.1 < 0 ? 0 : m.lf.site.fence.z0 - 0.1,
    cx: m.lf.site.fence.x0 + 0.01,
    cz: m.lf.site.fence.z0 + 0.01,
    stand: false,
  }));
  let wet = '';
  everyCast('under water', 'salvage', (m) => {
    const F = m.lf.site.fence;
    const wy = m.lf.site.waterY;
    let best = null;
    for (let x = F.x0 + 0.02; x <= F.x1 - 0.02; x += 0.01)
      for (let z = F.z0 + 0.02; z <= F.z1 - 0.02; z += 0.01) {
        const depth = wy - g(m, x, z);
        if (depth > 0.003 && (!best || depth > best.depth)) best = { x, z, depth };
      }
    if (!best) return null;
    return {
      x: best.x,
      z: best.z,
      cx: Math.min(F.x1 - 0.01, Math.max(F.x0 + 0.01, best.x - 0.08)),
      cz: best.z,
      watch: (mm) => g(mm, best.x, best.z),
      after: (mm, y0, C) => {
        const y1 = g(mm, best.x, best.z);
        if (C.cast === 'raise')
          wet = `the bed ${cm(wy - y0)} m under water; a Raise there lifts it ${cm(y1 - y0)} m, to ${cm(y1 - wy)} m ${y1 > wy ? 'above' : 'below'} the water`;
        return {
          bad: C.cast === 'raise' && !(y1 - y0 > 0.02) ? 'the mound did not rise under water' : null,
          note: wet,
        };
      },
    };
  });
  everyCast('on the edge of a ledge', 'survey', (m) => {
    const s = m.lf.site;
    const hp = Object.values(s.pads).find((p) => p.height);
    const cl = (s.climbs || []).find((c) => c.b === hp.id || c.a === hp.id);
    const gp = s.pads[cl.a === hp.id ? cl.b : cl.a];
    const dl = Math.hypot(hp.x - gp.x, hp.z - gp.z);
    const ux = (hp.x - gp.x) / dl;
    const uz = (hp.z - gp.z) / dl;
    let foot = 0;
    for (let d = 0; d < dl; d += 0.0005)
      if (g(m, gp.x + ux * d, gp.z + uz * d) - gp.y > 0.004) {
        foot = d;
        break;
      }
    // the point is on the wall itself; the second pilot stands on the plateau above it
    return {
      x: gp.x + ux * (foot + 0.01),
      z: gp.z + uz * (foot + 0.01),
      cx: gp.x + ux * (foot - 0.08),
      cz: gp.z + uz * (foot - 0.08),
      bx: gp.x + ux * (foot + 0.035),
      bz: gp.z + uz * (foot + 0.035),
    };
  });
  let propNote = '';
  everyCast('on a prop', 'swarm', (m) => {
    const p = (m.lf.site.props || [])[0];
    if (!p) return null;
    return {
      x: p.x,
      z: p.z,
      cx: Math.max(m.lf.site.fence.x0 + 0.01, p.x - 0.1),
      cz: p.z,
      watch: (mm) => J((mm.lf.site.props || []).map((q) => [q.id, q.kind, q.x, q.z, q.state])),
      after: (mm, before, C) => {
        const q = mm.lf.site.props[0];
        const off = Math.abs(q.y - g(mm, q.x, q.z));
        if (C.cast === 'raise')
          propNote = `a ${q.kind}: after a Raise its stored height is ${cm(off)} m from the ground under it (the Shaper never moves a prop)`;
        return {
          bad:
            J((mm.lf.site.props || []).map((r) => [r.id, r.kind, r.x, r.z, r.state])) !== before
              ? 'a prop was moved or changed'
              : null,
          note: propNote,
        };
      },
    };
  });
  let vehNote = '';
  if (LF.Vehicles)
    everyCast('under a vehicle with a pilot aboard', 'crossing', (m) => {
      const v = (m.vehicles || [])[0];
      if (!v) return null;
      return {
        x: v.lf.x,
        z: v.lf.z,
        cx: v.lf.x + 0.08,
        cz: v.lf.z,
        bx: v.lf.x + 0.03,
        bz: v.lf.z + 0.03,
        watch: (mm) => {
          mm.heroes[1].ride = mm.vehicles[0].uid; // seated by hand: the second pilot rides it
          mm.heroes[1].lf.x = v.lf.x;
          mm.heroes[1].lf.z = v.lf.z;
          return [mm.vehicles[0].lf.x, mm.vehicles[0].lf.z, mm.vehicles[0].hull];
        },
        after: (mm, before, C) => {
          const w = mm.vehicles[0];
          const gy = g(mm, w.lf.x, w.lf.z, w.lf.y);
          const r = mm.heroes[1];
          const badV =
            w.lf.x !== before[0] || w.lf.z !== before[1]
              ? 'the vehicle was moved'
              : w.hull !== before[2]
                ? 'the hull was hurt'
                : Math.abs(w.lf.y - gy) > 1e-6
                  ? `the vehicle is ${cm(w.lf.y - gy)} m off the ground under it`
                  : r.lf.x !== w.lf.x || r.lf.z !== w.lf.z
                    ? 'the rider left its seat'
                    : null;
          vehNote = `a ${w.type}: it stays where it is and follows the ground under it up and down, rider and all`;
          return { bad: badV, note: vehNote };
        },
      };
    });
  else note('lf-vehicles.js is not loaded: casts under a vehicle were not exercised');
  everyCast(
    'under a foe',
    'elite',
    (m) => {
      const e = m.enemies.find((x) => x.alive && x.lf);
      if (!e) return null;
      const pad = openPad(m);
      setAt(m, e, pad.x, pad.z);
      const hp = e.hp;
      return {
        x: pad.x,
        z: pad.z,
        cx: pad.x - 0.1,
        cz: pad.z,
        bx: pad.x - 0.1,
        bz: pad.z + 0.02,
        foe: true,
        after: (mm) => ({ bad: !e.alive || e.hp !== hp ? 'the foe was hurt' : null, note: `${e.name} (${e.type})` }),
      };
    },
    (e) => e.type === 'bulwark',
  );
});

/* ───────────────────────────── 300 casts ───────────────────────────── */
section('many', () => {
  const m = scene('solo', 'elite');
  const h = m.heroes[0];
  const F = m.lf.site.fence;
  const names = S.CASTS.map((c) => c.cast);
  let said = 0;
  let saidAt = -1;
  let firstDrop = -1;
  let refusedN = 0;
  let nan = null;
  let most = 0;
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 300; i++) {
    // the pilot tours the site; each cast lands somewhere within reach of where it stands
    const u = (i * 0.61803398875) % 1;
    const w = (i * 0.41421356237) % 1;
    setAt(m, h, F.x0 + 0.06 + u * (F.x1 - F.x0 - 0.12), F.z0 + 0.06 + w * (F.z1 - F.z0 - 0.12));
    const a = i * 2.39996;
    const rr = 0.03 + ((i * 7) % 10) * 0.016;
    const ev = castNow(m, h, names[i % 8], h.lf.x + Math.cos(a) * rr, h.lf.z + Math.sin(a) * rr);
    const all = ev.concat(LF.step(m, []), LF.step(m, []), LF.step(m, []), LF.step(m, []), LF.step(m, []));
    if (refused(ev)) refusedN++;
    for (const e of all)
      if (e.t === 'say' && /oldest/.test(e.text)) {
        said++;
        if (saidAt < 0) saidAt = i;
      }
    const set = LF.rt(m).set;
    if (set.dropped > 0 && firstDrop < 0) firstDrop = i;
    most = Math.max(most, set.ops.length);
    if (!nan && wrong(m)) nan = `cast ${i} (${names[i % 8]}): ${wrong(m)}`;
    if (!nan && ![h.hp, h.pool].every(Number.isFinite)) nan = `cast ${i}: the pilot's numbers`;
  }
  const castMs = Number(process.hrtime.bigint() - t0) / 1e6;
  settle(m);
  let bad = 0;
  for (let x = 0; x <= 1; x += 0.02) for (let z = 0; z <= 1; z += 0.02) if (!Number.isFinite(g(m, x, z))) bad++;
  ok(
    refusedN === 0 && !nan && bad === 0 && !m.over,
    '300 casts in one mission (every cast in turn, all over the site): none refused, no NaN anywhere, every body on the ground inside the fence',
    nan || `${bad} bad heights on a 51 x 51 grid; ${castMs.toFixed(0)} ms for the 1,800 ticks`,
  );
  ok(
    most <= TL.DEEP_MAX && LF.rt(m).set.dropped > 0,
    'the list of sources never passes 256: the oldest marks heal',
    `at most ${most} live; ${LF.rt(m).set.dropped} healed`,
  );
  ok(
    said === 1 && saidAt === firstDrop && m.lf.flags.landForgets === 1,
    'the player is told once, on the cast that first heals an old mark, that the land forgets its oldest marks',
    `${said} notice(s), at cast ${saidAt}; the first old mark healed at cast ${firstDrop}; "${(m.log.find((l) => /oldest/.test(l.text)) || {}).text || 'not in the log any more'}"`,
  );
  // speed with the land full: the core's own budgets (checks/core.check.js, "speed")
  let ms = 0;
  let tick = 0;
  for (let i = 0; i < 1800; i++) {
    const a = i / 90;
    const t1 = process.hrtime.bigint();
    LF.step(m, [{ t: 'move', uid: h.uid, x: Math.cos(a), z: Math.sin(a) }]);
    ms += Number(process.hrtime.bigint() - t1) / 1e6;
    tick++;
  }
  ok(
    ms < 3000 && wrong(m) === null,
    "with 256 sources in the land, 1,800 ticks (ten beats, a pilot walking) still step in under the core's 3 seconds",
    `${ms.toFixed(0)} ms for ${tick} ticks`,
  );
  let landMs = 0;
  for (let i = 0; i < 180; i++) {
    const cmds = [];
    if (i % 4 === 0 && i < 160) {
      give(h, [S.castOf(names[(i / 4) % 8]).el]);
      cmds.push(shapeCmd(m, h, names[(i / 4) % 8], h.lf.x + Math.cos(i) * 0.08, h.lf.z + Math.sin(i) * 0.08));
    }
    const t1 = process.hrtime.bigint();
    LF.step(m, cmds);
    landMs += Number(process.hrtime.bigint() - t1) / 1e6;
  }
  ok(
    landMs < 3000 && wrong(m) === null,
    "and a beat with 40 more casts in it steps in under the core's 3 seconds",
    `${landMs.toFixed(0)} ms`,
  );
});

/* ───────────────────────────── marks ───────────────────────────── */
section('marks', () => {
  const lands = (ev) => ev.filter((e) => e.t === 'land');
  /** A play's context as lf-play.js hands it to a verb, for the effects the sample kits cannot produce. */
  const ctxOf = (m, src, more) =>
    Object.assign(
      {
        m,
        src,
        face: { n: 'a face' },
        card: null,
        fk: 'P',
        P: 1,
        E: 1,
        tx: src.lf.x,
        tz: src.lf.z,
        ty: src.lf.y,
        target: null,
        last: null,
        met: true,
        val: (fx, k) => fx[k],
        mag: (x) => x,
        flag: (x) => !!x,
      },
      more || {},
    );
  const base = scene('pair', 'elite');
  const pad = midPad(base);
  const X = pad.x;
  const Z = pad.z;
  const stage = (keep) => {
    const m = scene('pair', 'elite', keep || (() => false));
    setAt(m, m.heroes[0], X, Z);
    park(m, m.heroes[1], X - 0.15, Z + 0.1);
    for (const e of m.enemies) if (e.alive && e.lf) park(m, e, X + 0.2, Z + 0.2);
    return m;
  };
  const d = (m, x, z) => g(m, x, z) - g(base, x, z);
  const ev0 = (m) => (LF.rt(m).ev.length = 0);
  // area strikes crater in proportion to damage
  {
    const rows = [];
    let prev = { deep: 0, wide: 0 };
    let grows = true;
    for (const dmg of [3, 6, 12]) {
      const m = stage();
      const h = m.heroes[0];
      ev0(m);
      S.mark(ctxOf(m, h), { v: 'strike', kind: 'area', dmg });
      const made = lands(LF.rt(m).ev).length;
      setAt(m, h, X - 0.1, Z);
      settle(m);
      const deep = -d(m, X, Z);
      const wide = span(-0.06, 0.06, 0.0005, (s) => -d(m, X + s, Z) >= deep / 2);
      if (made !== 1 || !(deep > prev.deep) || !(wide > prev.wide)) grows = false;
      prev = { deep, wide };
      rows.push(`${dmg} damage: ${cm(deep)} m deep, ${cm(wide)} m across`);
    }
    ok(
      grows && prev.deep < 0.02,
      'an area strike craters the ground under it, deeper and wider for more damage, and never as deep as a Blast',
      rows.join('; '),
    );
    const m = stage();
    const h = m.heroes[0];
    ev0(m);
    S.mark(ctxOf(m, h), { v: 'strike', kind: 'area', dmg: 2 });
    S.mark(ctxOf(m, h), { v: 'strike', kind: 'melee', dmg: 12 });
    S.mark(ctxOf(m, h), { v: 'strike', kind: 'los', dmg: 12 });
    S.mark(ctxOf(m, h), { v: 'blink' });
    S.mark(ctxOf(m, h), { v: 'heal', n: 5 });
    S.mark(ctxOf(m, h), { v: 'constructor' });
    S.mark(ctxOf(m, h), { v: 'shield' }); // no foe near: no threat, no berm
    ok(
      lands(LF.rt(m).ev).length === 0 && !m.lf.shaper,
      'a small area strike, a blow on one foe, a blink, a heal and a Shield with no foe near leave nothing',
      `${lands(LF.rt(m).ev).length} marks`,
    );
    S.mark(ctxOf(m, h, { tx: X + 0.1, tz: Z + 0.05 }), { v: 'strike', kind: 'nodeArea', dmg: 5 });
    const at = lands(LF.rt(m).ev)[0];
    ok(
      at && Math.abs(at.x - (X + 0.1)) < 1e-9 && Math.abs(at.z - (Z + 0.05)) < 1e-9,
      'an area strike thrown at a ground point craters that point',
    );
  }
  // the element paid cuts the mark
  {
    const rec = (el) => {
      const m = stage();
      S.mark(ctxOf(m, m.heroes[0], { face: { n: 'x', el } }), { v: 'strike', kind: 'area', dmg: 6 });
      return m.lf.casts[m.lf.casts.length - 1];
    };
    const none = rec(undefined);
    const M = rec('M');
    const C = rec('C');
    const Sp = rec('S');
    const Tm = rec('T');
    ok(
      M.r > none.r && C.p > none.p && Sp.r > none.r && Sp.p < none.p && Tm.r < none.r && Tm.m === 1 && none.m === 0,
      'the element paid cuts the mark: Mass bigger, Charge sharper, Space wider and shallower, Time smaller and in sand',
      `radius ${[none, M, C, Sp, Tm].map((r) => cm(r.r)).join(' / ')} m, strength ${[none, M, C, Sp, Tm].map((r) => r.p.toFixed(2)).join(' / ')} (none / M / C / S / T)`,
    );
  }
  // a push or pull of two or more spaces ploughs a groove
  {
    const m = stage((e) => e.type === 'biter');
    const h = m.heroes[0];
    const f = m.enemies.find((e) => e.alive);
    setAt(m, f, X + 0.012, Z);
    f.intent = null;
    ev0(m);
    LF.shoveUnit(m, f, 1, 0, 2, h);
    S.mark(ctxOf(m, h, { target: f, last: f }), { v: 'force', kind: 'push', n: 2 });
    const made = lands(LF.rt(m).ev);
    for (let i = 0; i < 12; i++) LF.step(m, []);
    f.intent = null;
    settle(m);
    let deep = 0;
    for (let s = 0; s < 0.08; s += 0.001) deep = Math.max(deep, -d(m, X + 0.012 + s, Z));
    const len = span(-0.02, 0.12, 0.0005, (s) => -d(m, X + 0.012 + s, Z) >= 0.004);
    const m2 = stage((e) => e.type === 'biter');
    const f2 = m2.enemies.find((e) => e.alive);
    setAt(m2, f2, X + 0.012, Z);
    ev0(m2);
    LF.shoveUnit(m2, f2, 1, 0, 1, m2.heroes[0]);
    S.mark(ctxOf(m2, m2.heroes[0], { target: f2, last: f2 }), { v: 'force', kind: 'push', n: 1 });
    const one = lands(LF.rt(m2).ev).length;
    T.anchorEnt(m2, f2, 2);
    f2.lf.act = null;
    LF.shoveUnit(m2, f2, 1, 0, 3, m2.heroes[0]);
    S.mark(ctxOf(m2, m2.heroes[0], { target: f2, last: f2 }), { v: 'force', kind: 'push', n: 3 });
    const heldN = lands(LF.rt(m2).ev).length;
    ok(
      made.length === 1 &&
        made[0].cast === 'rift' &&
        deep > 0.005 &&
        deep < 0.014 &&
        len > 0.03 &&
        len < 0.07 &&
        one === 0 &&
        heldN === 0,
      'a push of 2 spaces ploughs a short groove along the way the foe goes; a push of 1, or of a foe that holds, leaves nothing',
      `${cm(deep)} m deep, ${cm(len)} m long`,
    );
  }
  // real plays, through lf-play.js
  {
    const m = stage((e) => e.type === 'biter');
    const [h, h2] = m.heroes;
    const f = m.enemies.find((e) => e.alive);
    setAt(m, f, X + 0.1, Z);
    f.intent = null;
    give(h, ['AP', 'AP']);
    const ev = LF.step(m, [{ t: 'basic', uid: h.uid, key: 'brace' }]);
    const made = lands(ev);
    settle(m);
    f.intent = null;
    let top = 0;
    let tx = 0;
    for (let s = -0.02; s <= 0.06; s += 0.0005) if (d(m, X + s, Z) > top) ((top = d(m, X + s, Z)), (tx = s));
    ok(
      !refused(ev) &&
        made.length === 1 &&
        made[0].cast === 'raise' &&
        tx > 0.01 &&
        tx < 0.035 &&
        top > 0.004 &&
        top < K.PILOT_H * 0.5,
      'a real Brace banks a low berm between the pilot and the nearest foe (10 m away)',
      `${cm(top)} m high, ${cm(tx)} m from the pilot toward the foe${refused(ev) ? '; refused: ' + refused(ev).why : ''}`,
    );
    // Nedira's Pop: an area strike, two pushes of 1 and a Shield
    const pop = h2.cards.includes('heh_burst');
    if (pop) {
      if (T.heroE(h2, 'heh_burst') < 1) h2.up.heh_burst = [(h2.up.heh_burst || [0, 0])[0], 1]; // the scene awakens the card
      setAt(m, h2, X - 0.1, Z + 0.1);
      setAt(m, f, X - 0.1 + 0.014, Z + 0.1);
      f.intent = null;
      const hpF = f.hp;
      give(h2, ['O', 'O', 'AP', 'AP', 'AP', 'AP']);
      const before = m.lf.shaper.marks;
      const ev2 = LF.step(m, [
        { t: 'face', uid: h2.uid, card: 'heh_burst', face: 'E', tx: h2.lf.x, tz: h2.lf.z, ty: h2.lf.y },
      ]);
      const made2 = lands(ev2);
      ok(
        !refused(ev2) && f.hp < hpF && made2.some((e) => e.cast === 'blast') && made2.length <= S.MARKS_A_BEAT - before,
        'a real area face (Pop, an Ethereal area strike with two 1-space pushes and a Shield) craters the ground under the pilot',
        `${made2.map((e) => e.cast).join(', ')}; the foe took ${hpF - f.hp}${refused(ev2) ? '; refused: ' + refused(ev2).why : ''}`,
      );
    } else note('the pair has no area face in its kits: a real area strike was not played');
    const blinker = h.cards.includes('rav_carrion');
    if (blinker) {
      give(h, ['O', 'O', 'AP', 'AP']);
      const n0 = m.lf.casts.length;
      const ev3 = LF.step(m, [
        { t: 'face', uid: h.uid, card: 'rav_carrion', face: 'E', tx: h.lf.x + 0.05, tz: h.lf.z + 0.05, ty: h.lf.y },
      ]);
      ok(
        !refused(ev3) ? m.lf.casts.length === n0 : true,
        'a real blink (Pick the Weak) leaves nothing',
        refused(ev3)
          ? 'the play was refused here (' + refused(ev3).why + '): not exercised'
          : `${lands(ev3).length} marks`,
      );
    }
  }
  // the budget: four marks a beat, however many are asked for; player casts are never counted
  {
    const m = stage();
    const h = m.heroes[0];
    ev0(m);
    for (let i = 0; i < 10; i++)
      S.mark(ctxOf(m, h, { tx: X + 0.02 * i, tz: Z + 0.06 }), { v: 'strike', kind: 'nodeArea', dmg: 6 });
    const made = lands(LF.rt(m).ev).length;
    const st = Object.assign({}, m.lf.shaper);
    setAt(m, h, X - 0.1, Z);
    const evc = castNow(m, h, 'raise', X, Z);
    const cast = !refused(evc) && lands(evc).length === 1;
    const round = m.round;
    let n = 0;
    while (m.round === round && n++ < 400) LF.step(m, []);
    ev0(m);
    for (let i = 0; i < 10; i++)
      S.mark(ctxOf(m, h, { tx: X + 0.02 * i, tz: Z - 0.06 }), { v: 'strike', kind: 'nodeArea', dmg: 6 });
    const next = lands(LF.rt(m).ev).length;
    ok(
      made === S.MARKS_A_BEAT &&
        st.marks === S.MARKS_A_BEAT &&
        st.skipped === 10 - S.MARKS_A_BEAT &&
        cast &&
        next === S.MARKS_A_BEAT,
      `no more than ${S.MARKS_A_BEAT} marks a beat: ten asked for, ${S.MARKS_A_BEAT} left, the rest skipped; a player's cast still goes through; the next beat has its own ${S.MARKS_A_BEAT}`,
      `${made} then ${next}; state ${J(m.lf.shaper)}`,
    );
  }
  // none on a crowded tile
  {
    const m = stage();
    const h = m.heroes[0];
    const px = X + 0.05;
    const pz = Z + 0.05;
    for (let i = 0; i < S.CROWD; i++)
      LF.castLand(m, { cast: 'raise', x: px + (i % 6) * 0.0005, z: pz + ((i / 6) | 0) * 0.0005, r: 0.012, p: 0.1 });
    settle(m);
    const crowd = S.crowdAt(m, px, pz, 0.04);
    ev0(m);
    S.mark(ctxOf(m, h, { tx: px, tz: pz }), { v: 'strike', kind: 'nodeArea', dmg: 6 });
    const there = lands(LF.rt(m).ev).length;
    S.mark(ctxOf(m, h, { tx: px - 0.25, tz: pz }), { v: 'strike', kind: 'nodeArea', dmg: 6 });
    const elsewhere = lands(LF.rt(m).ev).length - there;
    setAt(m, h, px - 0.1, pz);
    const evc = castNow(m, h, 'blast', px, pz);
    ok(
      crowd >= S.CROWD && there === 0 && elsewhere === 1 && !refused(evc) && lands(evc).length === 1,
      `no mark is left on a map tile that already carries ${S.CROWD} sources (the GPU reads ${TL.DEEP_K} a tile); elsewhere it is, and a player's cast there is still allowed`,
      `${crowd} sources on the tile; skipped ${m.lf.shaper.skipped}`,
    );
  }
  // foes
  {
    const foeIn = (arch, type) => {
      const m = scene('pair', arch, (e) => e.type === type);
      const e = m.enemies.find((x) => x.alive && x.type === type);
      if (!e) return null;
      const p = midPad(m);
      for (const h of m.heroes) h.ride = null;
      setAt(m, e, p.x, p.z);
      setAt(m, m.heroes[0], p.x + 0.06, p.z);
      park(m, m.heroes[1], p.x - 0.15, p.z + 0.1);
      e.intent = null;
      ev0(m);
      const b = scene('pair', arch);
      return { m, e, p, b, dd: (x, z) => g(m, x, z) - g(b, x, z) };
    };
    const keys = Object.keys(S.FOE_MARKS).filter(
      (k) => !(T.ENEMIES[k.split('.')[0]] && T.ENEMIES[k.split('.')[0]].abilities[k.split('.')[1]]),
    );
    ok(
      keys.length === 0,
      'every foe blow in LF.Shaper.FOE_MARKS is an ability in the bestiary',
      keys.join(', ') || Object.keys(S.FOE_MARKS).join(', '),
    );
    const br = foeIn('crossing', 'brute');
    if (br) {
      const hp = hpOf(br.m);
      const did = S.foeMark(br.m, br.e, { key: 'slam' }, br.p.x + 0.02, br.p.z);
      settle(br.m);
      const deep = -br.dd(br.p.x + 0.02, br.p.z);
      ok(
        did && deep > 0.012 && deep < 0.022 && hpOf(br.m) === hp,
        "the Brute's Slam craters the spot it was planted on",
        `${cm(deep)} m deep`,
      );
    } else ok(false, "the Brute's Slam craters the spot it was planted on", 'no Brute in the Crossing sample');
    const bu = foeIn('elite', 'bulwark');
    if (bu) {
      const n0 = LF.rt(bu.m).set.ops.length;
      const did = S.foeMark(bu.m, bu.e, { key: 'quake' }, bu.p.x, bu.p.z);
      let peak = 0;
      let n = 0;
      while (LF.rt(bu.m).live && n++ < 900) {
        LF.step(bu.m, []);
        bu.e.intent = null;
        peak = Math.max(peak, Math.abs(bu.dd(bu.p.x + 0.04, bu.p.z)));
      }
      const left = Math.abs(bu.dd(bu.p.x + 0.04, bu.p.z));
      ok(
        did && peak > 0.004 && left < 1e-6 && LF.rt(bu.m).set.ops.length === n0 && wrong(bu.m) === null,
        "the Bulwark's Quake sends the land engine's wave through the ground and leaves no mark and no source behind",
        `${cm(peak)} m of swell 4 m away, ${cm(left)} m afterwards; ${n} ticks`,
      );
      const did2 = S.foeMark(bu.m, bu.e, { key: 'brace' });
      const did3 = S.foeMark(bu.m, bu.e, { key: 'crush' });
      ok(did2 && !did3, "the Bulwark's Brace raises a berm; its Crush (a blow on one pilot) leaves nothing");
    } else ok(false, "the Bulwark's Quake sends the land engine's wave", 'no Bulwark in the Elite sample');
    const wa = foeIn('vault', 'warden');
    if (wa) {
      const did = S.foeMark(wa.m, wa.e, { key: 'brace' });
      const made = lands(LF.rt(wa.m).ev)[0];
      settle(wa.m);
      const side = made ? made.x - wa.e.lf.x : 0;
      const top = made ? wa.dd(made.x, made.z) : 0;
      const none = S.foeMark(wa.m, wa.e, { key: 'cleave' });
      ok(
        did && made && made.cast === 'raise' && side > 0.005 && top > 0.008 && top < 0.016 && !none,
        "the Warden's Brace raises a berm on the side the nearest pilot is on; its Cleave leaves nothing",
        `${cm(top)} m high, ${cm(side)} m from the Warden toward the pilot`,
      );
    } else ok(false, "the Warden's Brace raises a berm", 'no Warden in the Vault sample');
    const he = foeIn('boss', 'heart');
    if (he) {
      const did = S.foeMark(he.m, he.e, { key: 'crush' }, he.p.x + 0.03, he.p.z);
      settle(he.m);
      const deep = -he.dd(he.p.x + 0.03, he.p.z);
      const out = walk(he.m, he.m.heroes[1], { x: he.p.x + 0.03, z: he.p.z }, { x: he.p.x + 0.03, z: he.p.z + 0.07 });
      ok(
        did &&
          deep > 0.02 &&
          deep < 0.03 &&
          out > 0 &&
          !S.foeMark(he.m, he.e, { key: 'lance' }) &&
          !S.foeMark(he.m, he.e, { key: 'call' }),
        "the Heart's Crush tears a pit a pilot can still walk out of; its Lance and its Call leave nothing",
        `${cm(deep)} m deep; out in ${out} ticks`,
      );
      // its second phase shakes the site, once, without being asked
      const m = he.m;
      settle(m);
      const n0 = LF.rt(m).set.ops.length;
      const log0 = m.log.length;
      he.e.phase = 2;
      ev0(m);
      S.foeMark(m, he.e, { key: 'lance' });
      const shook = lands(LF.rt(m).ev).filter((e) => e.cast === 'quake').length;
      S.foeMark(m, he.e, { key: 'lance' });
      S.foeMark(m, he.e, { key: 'phase2' });
      S.shake(m, 0.5, 0.5);
      const again = lands(LF.rt(m).ev).filter((e) => e.cast === 'quake').length;
      let peak = 0;
      let n = 0;
      while (LF.rt(m).live && n++ < 900) {
        LF.step(m, []);
        he.e.intent = null;
        peak = Math.max(peak, Math.abs(g(m, he.e.lf.x + 0.1, he.e.lf.z) - g(he.b, he.e.lf.x + 0.1, he.e.lf.z)));
      }
      ok(
        shook === 1 &&
          again === 1 &&
          m.lf.shaper.shook === 1 &&
          peak > 0.004 &&
          LF.rt(m).set.ops.length === n0 &&
          m.log.slice(log0).filter((l) => /shakes/.test(l.text)).length === 1 &&
          wrong(m) === null,
        "the Heart's second phase shakes the site once (noticed at the next blow; asking again does nothing), and the wave leaves no source",
        `${cm(peak)} m of swell 10 m from the Heart; ${n} ticks`,
      );
    } else ok(false, "the Heart's Crush tears a pit", 'no Heart in the Boss sample');
    const bi = foeIn('elite', 'biter');
    if (bi)
      ok(
        !S.foeMark(bi.m, bi.e, { key: 'bite' }, bi.p.x, bi.p.z) &&
          !S.foeMark(bi.m, bi.e, 'zzz') &&
          !S.foeMark(bi.m, bi.e, null) &&
          !S.foeMark(bi.m, null, { key: 'slam' }) &&
          !bi.m.lf.shaper,
        "a small blow (a Biter's bite), an unknown ability and a missing foe leave nothing",
      );
  }
  // a scripted fight: real foes, real Braces, and every blow reported as lf-foes.js will
  {
    const m = mission('pair', 'elite');
    const perBeat = {};
    let bad = null;
    let beats = 0;
    let total = 0;
    let most = 0;
    const calls = /foeMark/.test(fs.readFileSync(path.join(__dirname, '..', 'game', 'lf-foes.js'), 'utf8'));
    for (let i = 0; i < 180 * 8 && !m.over; i++) {
      const cmds = [];
      for (const h of m.heroes) {
        const c = { t: 'basic', uid: h.uid, key: 'brace' };
        if (i % 20 === 0 && LF.can(m, c).ok) cmds.push(c);
        const f = T.liveEnemies(m).find((e) => e.lf);
        if (f && !h.downed) {
          const dd = Math.hypot(f.lf.x - h.lf.x, f.lf.z - h.lf.z) || 1;
          cmds.push({ t: 'move', uid: h.uid, x: (f.lf.x - h.lf.x) / dd, z: (f.lf.z - h.lf.z) / dd });
        }
      }
      // what the foes file will report at the downbeat, and what an area face would at any time
      ev0(m); // last tick's events are counted already
      if (m.lf.bt === m.lf.beatTicks - 1 && !calls)
        for (const e of T.liveEnemies(m)) {
          if (!e.lf || !e.intent) continue;
          const zone = e.intent.lf && e.intent.lf.zone != null ? LF.zoneOf(m, e.intent.lf.zone) : null;
          for (const key of Object.keys(T.ENEMIES[e.type].abilities))
            S.foeMark(m, e, { key }, zone ? zone.x : e.lf.x, zone ? zone.z : e.lf.z);
        }
      if (i % 30 === 7)
        for (const h of m.heroes) if (!h.downed) S.mark(ctxOf(m, h), { v: 'strike', kind: 'area', dmg: 4 + (i % 5) });
      const pre = lands(LF.rt(m).ev).length; // marks made by the direct calls above, before the step clears them
      const round = m.round;
      const ev = LF.step(m, cmds);
      const n = pre + lands(ev).length;
      perBeat[round] = (perBeat[round] || 0) + n;
      total += n;
      most = Math.max(most, LF.rt(m).set.ops.length);
      if (!bad && wrong(m)) bad = `tick ${i}: ${wrong(m)}`;
      beats = m.round;
    }
    const worst = Math.max(...Object.values(perBeat));
    ok(
      !bad && worst <= S.MARKS_A_BEAT && total > 0 && m.lf.shaper.skipped > 0 && most < TL.DEEP_MAX,
      `a scripted fight (the pair on the Elite site, Braces, area blows and every foe blow reported): never more than ${S.MARKS_A_BEAT} marks in a beat`,
      bad ||
        `${total} marks over ${beats} beats (most in one beat ${worst}), ${m.lf.shaper.skipped} skipped by the budget, ${most} sources at most${m.over ? '; the mission ended: ' + m.over : ''}`,
    );
    note(
      calls
        ? 'lf-foes.js calls LF.Shaper.foeMark itself: the fight used its calls'
        : "lf-foes.js does not call LF.Shaper.foeMark yet: the fight above reported each foe's blow by hand, at the tick before the downbeat",
    );
  }
});

/* ───────────────────────────── aim ───────────────────────────── */
section('aim', () => {
  const m = scene('solo', 'elite');
  const h = m.heroes[0];
  const pad = openPad(m);
  setAt(m, h, pad.x - 0.1, pad.z);
  give(h, ['M', 'C', 'S', 'T']);
  const before = J(m);
  const shapes = S.CASTS.map((C) => {
    const a = S.aim(m, h.uid, C.cast, { x: pad.x, z: pad.z, y: pad.y });
    const keys = J(Object.keys(a).sort()) === J(['ally', 'ok', 'reach', 'target', 'why', 'x', 'y', 'z', 'zone']);
    return (
      keys &&
      a.ok &&
      a.why === null &&
      a.reach === S.REACH * K.SPACE &&
      a.zone &&
      (a.zone.kind === 'disc'
        ? a.zone.r > 0
        : a.zone.kind === 'band' && Math.hypot(a.zone.x2 - a.zone.x, a.zone.z2 - a.zone.z) > 0.05 && a.zone.w > 0)
    );
  });
  const far = S.aim(m, h.uid, 'raise', { x: h.lf.x + 0.3, z: h.lf.z });
  const noCursor = S.aim(m, h.uid, 'melt', null);
  const same = J(m) === before;
  give(h, ['AP']);
  const poor = S.aim(m, h.uid, 'rift', { x: pad.x, z: pad.z });
  ok(
    shapes.every(Boolean) &&
      !far.ok &&
      far.why === 'out of reach' &&
      far.zone &&
      !poor.ok &&
      /Omni/.test(poor.why) &&
      noCursor.ok &&
      noCursor.x != null &&
      S.aim(m, 99, 'raise', {}).why === 'no such pilot' &&
      S.aim(m, h.uid, 'zzz', {}).why === 'unknown cast',
    "LF.Shaper.aim answers in LF.aim's shape: the point, the reach, the ground a cast would cover (a disc or a band), and why not when it would be refused",
    `out of reach: "${far.why}"; no die: "${poor.why}"`,
  );
  ok(same, 'aiming changes nothing in the mission');
});

/* ───────────────────────────── copies and determinism ───────────────────────────── */
section('copy', () => {
  /** A fixed script: casts, marks and walking, for `ticks` ticks from tick `from`. */
  const script = (m, i) => {
    const [a, b] = m.heroes;
    const cmds = [];
    const pad = midPad(m);
    const at = (k) => [pad.x + Math.cos(k) * 0.03, pad.z + Math.sin(k) * 0.03];
    if (i === 0) cmds.push(shapeCmd(m, a, 'shove', ...at(0)));
    if (i === 1) cmds.push(shapeCmd(m, a, 'melt', ...at(1)));
    if (i === 2) cmds.push(shapeCmd(m, a, 'twist', pad.x, pad.z));
    if (i === 9) cmds.push(shapeCmd(m, a, 'raise', ...at(2)));
    if (i === 14) cmds.push(shapeCmd(m, a, 'shatter', ...at(3)));
    if (i === 30) cmds.push(shapeCmd(m, a, 'bore', ...at(4)));
    if (i === 50) cmds.push(shapeCmd(m, a, 'blast', ...at(5)));
    if (i === 70) cmds.push(shapeCmd(m, a, 'rift', ...at(6)));
    if (i % 25 === 5) cmds.push({ t: 'basic', uid: b.uid, key: 'brace' });
    cmds.push({ t: 'move', uid: b.uid, x: Math.cos(i / 20), z: Math.sin(i / 20) });
    return cmds;
  };
  const start = () => {
    const m = scene('pair', 'vault', (e) => e.type === 'warden' || e.type === 'biter');
    const pad = midPad(m);
    const [a, b] = m.heroes;
    setAt(m, a, pad.x - 0.12, pad.z);
    setAt(m, b, pad.x + 0.03, pad.z + 0.01);
    m.enemies.filter((e) => e.alive).forEach((e, i) => setAt(m, e, pad.x + 0.02 + 0.03 * i, pad.z - 0.03));
    for (const e of m.enemies) e.intent = null;
    give(a, ['O', 'O', 'O', 'O', 'O', 'O', 'O', 'O']);
    give(b, ['AP', 'AP', 'AP', 'AP', 'AP', 'AP']);
    return m;
  };
  const m = start();
  for (let i = 0; i < 4; i++) LF.step(m, script(m, i));
  const b = m.heroes[1];
  const mid = {
    live: LF.rt(m).live,
    shoved: LF.units(m).filter((u) => u.lf && u.lf.act && u.lf.act.k === 'shoved').length,
    casts: m.lf.casts.length,
    marks: m.lf.shaper ? m.lf.shaper.marks : 0,
  };
  const text = J(m);
  const copy = JSON.parse(text);
  LF.attach(copy);
  ok(
    mid.live && mid.shoved > 0 && J(copy) === text,
    'a mission is copied through JSON in the middle of a cast: the land still moving, units mid-shove',
    `${mid.casts} casts in the land, ${mid.shoved} units being moved, ${mid.marks} marks this beat; ${text.length} bytes`,
  );
  let differ = -1;
  let evDiffer = -1;
  for (let i = 4; i < 220; i++) {
    const e1 = LF.step(m, script(m, i));
    const e2 = LF.step(copy, script(copy, i));
    if (differ < 0 && J(m) !== J(copy)) differ = i;
    if (evDiffer < 0 && J(e1) !== J(e2)) evDiffer = i;
  }
  const hOf = (mm) =>
    [0, 0.01, 0.02, 0.03, 0.05, 0.08].map((s) => g(mm, midPad(mm).x + s, midPad(mm).z + s / 2)).join(',');
  ok(
    differ < 0 && evDiffer < 0 && hOf(m) === hOf(copy) && wrong(m) === null,
    'the copy, attached, carries on exactly as the original: the same state, the same events and the same land for 216 more ticks of casts, marks and walking',
    differ >= 0
      ? `state differs at tick ${differ}`
      : evDiffer >= 0
        ? `events differ at tick ${evDiffer}`
        : `${m.lf.casts.length} casts; shaper state ${J(m.lf.shaper)}; held ${J(m.heroes[0].held)}`,
  );
  void b;
  // the same script twice from scratch
  const again = start();
  for (let i = 0; i < 220; i++) LF.step(again, script(again, i));
  ok(J(again) === J(m), 'the same commands from the same start give the same mission, byte for byte');
  // the budget's count travels with the copy
  const m3 = scene('pair', 'elite');
  const h3 = m3.heroes[0];
  const ctx = (mm, k) => ({
    m: mm,
    src: mm.heroes[0],
    face: {},
    fk: 'P',
    tx: h3.lf.x + 0.03 * k,
    tz: h3.lf.z + 0.05,
    ty: h3.lf.y,
    val: (fx, key) => fx[key],
  });
  S.mark(ctx(m3, 0), { v: 'strike', kind: 'nodeArea', dmg: 5 });
  S.mark(ctx(m3, 1), { v: 'strike', kind: 'nodeArea', dmg: 5 });
  const c3 = JSON.parse(J(m3));
  LF.attach(c3);
  for (let k = 2; k < 8; k++) {
    S.mark(ctx(m3, k), { v: 'strike', kind: 'nodeArea', dmg: 5 });
    S.mark(ctx(c3, k), { v: 'strike', kind: 'nodeArea', dmg: 5 });
  }
  ok(
    J(m3) === J(c3) && c3.lf.shaper.marks === S.MARKS_A_BEAT && c3.lf.casts.length === S.MARKS_A_BEAT,
    'the marks already left this beat are counted in the copy too: it leaves two more and skips the rest, as the original does',
    J(c3.lf.shaper),
  );
});

console.log(`\n${count - fails}/${count} passed${fails ? `, ${fails} FAILED` : ''}`);
process.exit(fails ? 1 : 0);
