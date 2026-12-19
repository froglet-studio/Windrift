#!/usr/bin/env node
'use strict';
/**
 * The site generator (game/lf-site.js) against its contract: docs/DESIGN.md section 3, docs/ARCHITECTURE.md
 * (m.lf.site) and docs/site.md.
 *
 *   node checks/site.check.js             all 18 samples at their own seed and 5 more, every atlas page, then
 *                                         40 seeded specs for each archetype
 *   node checks/site.check.js --quick     the samples at their own seed and 1 more, 8 seeded specs an archetype;
 *                                         no atlas sweep
 *   node checks/site.check.js cascade     only the samples and archetypes whose name holds the word
 *
 * One line per assertion: how many cases it held for and the worst number seen, or the cases it failed for.
 * Lines that start "info" report a number without judging it. Exits 1 if any assertion failed.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const load = require('./load.js');

const args = process.argv.slice(2);
const QUICK = args.includes('--quick');
const WORDS = args.filter((a) => !a.startsWith('--'));
const SAMPLES = path.join(__dirname, '..', 'docs', 'samples');

const { T, TL, LF, from } = load({ only: ['lf-core.js', 'lf-site.js'] });
const Site = LF.Site;
const K = Object.assign(
  {
    SPACE: 0.08,
    PILOT_R: 0.006,
    SLOPE_FREE: 0.35,
    SLOPE_MAX: 1.4,
    CLIMB: 0.2,
    JOG: 0.04,
    LEDGE_H: 0.035,
    FLOOD_STEP: 0.012,
    SCOUR_R: 0.036,
    FENCE: 0.12,
  },
  LF.K || {},
);
const N = TL.N;
const EXTRA_SEEDS = QUICK ? [7] : [1, 7, 20261204, 987654321, 4294967295];

/* ───────────── the tally ───────────── */
const tally = new Map();
/** One case of an assertion. `worst` is a number to report (the largest seen is printed). */
function check(name, ok, where, worst, detail) {
  let t = tally.get(name);
  if (!t) tally.set(name, (t = { n: 0, fails: [], worst: null, info: false }));
  t.n++;
  if (typeof worst === 'number' && (t.worst == null || worst > t.worst)) t.worst = worst;
  if (!ok) t.fails.push(where + (detail ? ' (' + detail + ')' : ''));
}
function info(name, value, where) {
  let t = tally.get(name);
  if (!t) tally.set(name, (t = { n: 0, fails: [], worst: null, info: true, at: '', over: 0 }));
  t.n++;
  if (t.worst == null || value > t.worst) {
    t.worst = value;
    t.at = where || '';
  }
}
const num = (v) => (Math.abs(v) >= 100 || v === Math.round(v) ? String(Math.round(v * 100) / 100) : v.toPrecision(3));

/* ───────────── helpers ───────────── */
const clone = (o) => JSON.parse(JSON.stringify(o));
const padsOf = (site) =>
  Object.keys(site.pads)
    .map((k) => site.pads[k])
    .sort((a, b) => a.id - b.id);
function plain(v, at) {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return null;
  if (typeof v === 'number') return isFinite(v) ? null : at + ' is not a finite number';
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const e = plain(v[i], at + '[' + i + ']');
      if (e) return e;
    }
    return null;
  }
  if (typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    for (const k of Object.keys(v)) {
      const e = plain(v[k], at + '.' + k);
      if (e) return e;
    }
    return null;
  }
  return at + ' is ' + (v === undefined ? 'undefined' : Object.prototype.toString.call(v));
}
function sameGrid(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
/** Heights along a straight line, one sample every `step`. */
function profile(H, ax, az, bx, bz, step) {
  const L = Math.hypot(bx - ax, bz - az);
  const n = Math.max(1, Math.ceil(L / step));
  const out = [];
  for (let i = 0; i <= n; i++) out.push(TL.bilinear(H, ax + ((bx - ax) * i) / n, az + ((bz - az) * i) / n));
  return { h: out, ds: L / n };
}
function worstSlope(p) {
  let w = 0;
  for (let i = 1; i < p.h.length; i++) w = Math.max(w, Math.abs(p.h[i] - p.h[i - 1]) / p.ds);
  return w;
}
/** Heights over a disc: 6 rings of 24 and the centre. */
function disc(H, x, z, r) {
  const out = [TL.bilinear(H, x, z)];
  for (let i = 1; i <= 6; i++)
    for (let j = 0; j < 24; j++) {
      const a = (j / 24) * Math.PI * 2;
      out.push(TL.bilinear(H, x + (Math.cos(a) * r * i) / 6, z + (Math.sin(a) * r * i) / 6));
    }
  return out;
}
const walkable = (p) => !p.height && (p.kind === 'open' || p.kind === 'rough');
function distSeg(px, pz, ax, az, bx, bz) {
  const vx = bx - ax;
  const vz = bz - az;
  const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2)) : 0;
  return Math.hypot(px - ax - vx * t, pz - az - vz * t);
}

/* ───────────── a second look, written without reading how the land is made ─────────────
   A walker with ARCHITECTURE's slope tax, the walk graph on the real ground, the ramp lines raised, and the
   Crossing's ground kinds. Run on every site of this check, the 40 seeded specs an archetype included. */
const STRIDE = K.JOG / 30; // what a jogging pilot covers in one tick
/** The share of full speed on a slope (rise over run): all of it up to SLOPE_FREE, falling to CLIMB at SLOPE_MAX. */
const pace = (sl) =>
  sl <= K.SLOPE_FREE
    ? 1
    : sl >= K.SLOPE_MAX
      ? K.CLIMB
      : 1 - ((1 - K.CLIMB) * (sl - K.SLOPE_FREE)) / (K.SLOPE_MAX - K.SLOPE_FREE);
/** A walker along a line of length L over heights hAt(f), f in 0..1: its time over its flat time, and the worst slope. */
function walker(L, hAt) {
  const n = Math.max(1, Math.ceil(L / STRIDE));
  let cost = 0;
  let worst = 0;
  let prev = hAt(0);
  for (let i = 1; i <= n; i++) {
    const h = hAt(i / n);
    const sl = Math.abs(h - prev) / (L / n);
    if (sl > worst) worst = sl;
    cost += 1 / pace(sl);
    prev = h;
  }
  return { cost: cost / n, worst };
}
const along = (H, ax, az, bx, bz) => (f) => TL.bilinear(H, ax + (bx - ax) * f, az + (bz - az) * f);
const ON_FOOT = ['lever', 'valve', 'cache', 'crate', 'dock', 'mark', 'beacon'];

function probe(tag, spec, site, H, type) {
  const P = site.pads;
  const pads = padsOf(site);
  const flood = site.flood.max > 0;

  // 1. a walker along every walk edge, and which edges a pilot can use at flood step 0
  const foot = {};
  for (const [a, b] of site.edges) {
    const pa = P[a];
    const pb = P[b];
    if (!walkable(pa) || !walkable(pb)) continue;
    const where = tag + ' ' + pa.label + '-' + pb.label;
    const L = Math.hypot(pa.x - pb.x, pa.z - pb.z);
    const w = walker(L, along(H, pa.x, pa.z, pb.x, pb.z));
    check(
      pa.kind === 'open' && pb.kind === 'open'
        ? 'walker: a walk edge between two open pads costs at most 2.5 times its flat time'
        : 'walker: a walk edge with a rough end costs at most 2.5 times its flat time',
      w.cost <= 2.5,
      where,
      w.cost,
    );
    check(
      "walker: no walk edge between two walkable pads asks for a climb (slope under SLOPE_MAX at a pilot's stride)",
      w.worst < K.SLOPE_MAX,
      where,
      w.worst,
    );
    const n = Math.max(1, Math.ceil(L / 0.0025));
    let deep = 0;
    let hole = false;
    for (let i = 0; i <= n; i++) {
      const x = pa.x + ((pb.x - pa.x) * i) / n;
      const z = pa.z + ((pb.z - pa.z) * i) / n;
      deep = Math.max(deep, site.water0 - TL.bilinear(H, x, z));
      const kind = Site.kindAt(site, x, z);
      if (kind === 'water' || kind === 'gap') hole = true;
    }
    check(
      'on foot: a walk edge between two walkable pads runs through no pool or trench (kindAt) and no water over 0.5 m deep at step 0',
      !hole && deep <= 0.005,
      where,
      deep,
    );
    if (!hole && deep <= 0.005 && w.worst < K.SLOPE_MAX) {
      (foot[a] = foot[a] || []).push(b);
      (foot[b] = foot[b] || []).push(a);
    }
  }

  // 2. reach on foot from the first start
  const starts = (spec.starts || []).filter((id) => P[id]);
  const seen = new Set();
  if (starts.length) {
    const lost = [];
    if (walkable(P[starts[0]])) seen.add(starts[0]);
    const q = [...seen];
    while (q.length) {
      const id = q.pop();
      for (const o of foot[id] || [])
        if (!seen.has(o)) {
          seen.add(o);
          q.push(o);
        }
    }
    for (const id of starts) if (!seen.has(id)) lost.push('start ' + P[id].label);
    for (let i = 0; i < 5; i++) {
      const at = Site.startPos(site, spec, i);
      if (site.water0 - TL.bilinear(H, at.x, at.z) > 0.005) lost.push('pilot ' + i + ' is set down in deep water');
    }
    for (const q2 of site.props)
      if (ON_FOOT.includes(q2.kind) && !seen.has(q2.node)) lost.push(q2.id + ' on ' + P[q2.node].label);
    check(
      'on foot: every start and every lever, valve, cache, crate, dock, mark and beacon is reached from a start by walk edges at flood step 0',
      !lost.length,
      tag,
      null,
      lost.join(', '),
    );
  }

  // 3. the ramp lines, raised: the land with the straight line from `from` up to `to` laid on it
  const ramps = {};
  for (const c of site.climbs) {
    const hp = P[c.b];
    const lp = P[c.a];
    const where = tag + ' ' + lp.label + ' up to ' + hp.label;
    const L = Math.hypot(c.to.x - c.from.x, c.to.z - c.from.z);
    const ground = along(H, c.from.x, c.from.z, c.to.x, c.to.z);
    const raised = (f) => Math.max(ground(f), c.from.y + (c.to.y - c.from.y) * f);
    const w = walker(L, raised);
    // the line ends at the top's height on the rim of the flat top; the grid rounds a cliff's edge, so the
    // ground under that very point may lie a step (STEP_UP, 0.4 m) low; half a cell further in it is the top
    const inX = c.to.x + ((c.to.x - c.from.x) / L) * (0.5 / N);
    const inZ = c.to.z + ((c.to.z - c.from.z) / L) * (0.5 / N);
    const meets =
      Math.hypot(c.to.x - hp.x, c.to.z - hp.z) <= 0.78 * hp.r + 2e-6 &&
      c.to.y === hp.y &&
      Math.abs(raised(1) - hp.y) <= 1e-6 &&
      Math.abs(TL.bilinear(H, inX, inZ) - hp.y) <= 0.003 &&
      (flood || hp.y - TL.bilinear(H, c.to.x, c.to.z) <= 0.004);
    let clear =
      Site.inFence(site, c.from.x, c.from.z) && Math.abs(TL.bilinear(H, c.from.x, c.from.z) - c.from.y) <= 0.002;
    let why = clear ? '' : 'its foot is outside the fence or off the ground';
    for (const o of pads)
      if (o.height && o !== hp) {
        if (distSeg(o.x, o.z, c.from.x, c.from.z, c.to.x, c.to.z) < 1.22 * o.r) {
          clear = false;
          why = 'the line crosses plateau ' + o.label;
        }
        if (distSeg(o.x, o.z, lp.x, lp.z, c.from.x, c.from.z) < 1.22 * o.r) {
          clear = false;
          why = 'the walk to its foot crosses plateau ' + o.label;
        }
      }
    for (let i = 0; i <= 16; i++) {
      const kind = Site.kindAt(
        site,
        c.from.x + ((c.to.x - c.from.x) * i) / 16,
        c.from.z + ((c.to.z - c.from.z) * i) / 16,
      );
      if ((kind === 'water' || kind === 'gap') && kind !== lp.kind) {
        clear = false;
        why = 'the line runs through a ' + (kind === 'gap' ? 'trench' : 'pool');
      }
    }
    const legL = Math.hypot(lp.x - c.from.x, lp.z - c.from.z);
    const leg = legL > 1e-6 ? walker(legL, along(H, lp.x, lp.z, c.from.x, c.from.z)) : { cost: 1, worst: 0 };
    const up = meets && w.worst < K.SLOPE_MAX && w.cost <= 2.5;
    const way = clear && leg.worst < K.SLOPE_MAX;
    ramps[c.a + '>' + c.b] = up && way;
    check(
      'ramp: a recorded line ends on the flat top of its plateau, keeps off every other plateau, pool and trench, and starts on the ground in the fence',
      meets && clear,
      where,
      null,
      meets ? why : 'it does not meet the top',
    );
    if (!flood) {
      check(
        'ramp: raised on a site without a flood, the line is walked up to the top (slope under SLOPE_MAX all the way, at most 2.5 times its flat time)',
        up,
        where,
        w.worst,
        'worst slope ' + num(w.worst) + ', cost ' + num(w.cost),
      );
      check(
        "ramp: the straight walk from its ground pad to the line's foot asks for no climb (slope under SLOPE_MAX)",
        leg.worst < K.SLOPE_MAX,
        where,
        leg.worst,
      );
    } else
      info(
        'info: flood site, grade of a recorded ramp line (rise over run; no mission raises one there)',
        c.grade,
        where,
      );
  }

  // 4. the Vault: its prop on the ledge, and the lever's ramp up to it
  if (spec.objective && spec.objective.kind === 'vault') {
    const v = site.props.find((q) => q.kind === 'vault');
    const lever = site.props.find((q) => q.kind === 'lever');
    const ledge = v ? P[v.node] : null;
    const lines = ledge ? site.climbs.filter((c) => c.b === ledge.id) : [];
    const want = (spec.board.climb || []).filter((e) => ledge && e.includes(ledge.id)).length;
    check(
      'vault: the vault prop stands on a height pad at the height of its top, and the lever on a pad reached on foot',
      !!ledge &&
        ledge.height &&
        v.node === spec.objective.node &&
        v.y === ledge.y &&
        Math.abs(TL.bilinear(H, v.x, v.z) - ledge.y) <= 0.002 &&
        !!lever &&
        lever.node === spec.objective.leverNode &&
        seen.has(lever.node),
      tag,
    );
    check(
      'vault: every climb edge of the ledge has a ramp line that, raised, is walked from its ground pad up to the ledge top',
      lines.length >= 1 && lines.length === want && lines.every((c) => ramps[c.a + '>' + c.b]),
      tag,
      null,
      lines
        .filter((c) => !ramps[c.a + '>' + c.b])
        .map((c) => P[c.a].label + ' up to ' + P[c.b].label)
        .join(', '),
    );
  }

  // 5. the Crossing: posts on foot, and the page's water and gaps on the land
  if (type === 'crossing') {
    const posts = site.props.filter((q) => q.kind === 'mark');
    const lost = posts.filter((q) => !seen.has(q.node)).map((q) => P[q.node].label);
    check(
      'crossing: every post is reached on foot from a start without entering a water or gap pad',
      posts.length > 0 && !lost.length,
      tag,
      null,
      posts.length ? lost.join(', ') : 'no posts',
    );
    const nodes = Object.keys(spec.board.nodes).map((k) => spec.board.nodes[k]);
    const ids = (kind) =>
      JSON.stringify(
        nodes
          .filter((n) => !n.height && n.terrain === kind)
          .map((n) => n.id)
          .sort((a, b) => a - b),
      );
    const laid = (kind) => JSON.stringify(pads.filter((p) => p.kind === kind).map((p) => p.id));
    let ok = true;
    let why = '';
    for (const kind of ['water', 'gap', 'rough'])
      if (ids(kind) !== laid(kind)) {
        ok = false;
        why = kind + ' pads ' + laid(kind) + ', the spec has ' + ids(kind);
      }
    for (const p of pads) {
      if (
        p.kind === 'water' &&
        !(Math.max(...disc(H, p.x, p.z, 0.6 * p.r)) < site.water0 - 0.01 && Site.kindAt(site, p.x, p.z) === 'water')
      ) {
        ok = false;
        why = p.label + ' is not a pool over 1 m deep';
      }
      if (p.kind === 'gap' && !(TL.bilinear(H, p.x, p.z) < p.rimY - 0.05 && Site.kindAt(site, p.x, p.z) === 'gap')) {
        ok = false;
        why = p.label + ' is not a trench over 5 m deep';
      }
    }
    const page = spec.page && T.PAGE_BY ? T.PAGE_BY[spec.page] : null;
    if (page && page.ground === 'sea' && !pads.some((p) => p.kind === 'water')) {
      ok = false;
      why = 'a sea page without a water pad';
    }
    if (page && page.ground === 'land' && !pads.some((p) => p.kind === 'gap')) {
      ok = false;
      why = 'the land page without a gap';
    }
    check(
      "crossing: the spec's water, gap and rough nodes are pools, trenches and rough pads on the land; the sea page has a pool, the land page a trench",
      ok,
      tag,
      null,
      why,
    );
  }
}

/** The flood's sources and the step that takes each node, worked out here from the spec alone. */
function floodByHand(spec) {
  const nodes = Object.keys(spec.board.nodes)
    .map((k) => spec.board.nodes[k])
    .sort((a, b) => a.id - b.id);
  const by = {};
  nodes.forEach((n) => (by[n.id] = n));
  let src = nodes.filter((n) => n.hazard && !n.height).map((n) => n.id);
  const o = spec.hazardSpread.origin;
  if (o != null && by[o] && !by[o].height && !src.includes(o)) src.push(o);
  if (!src.length) {
    const st = (spec.starts || []).map((id) => by[id]).filter(Boolean);
    const mx = st.reduce((s, n) => s + n.x, 0) / st.length;
    const my = st.reduce((s, n) => s + n.y, 0) / st.length;
    let best = null;
    let bd = -1;
    for (const n of nodes) {
      if (n.height || (n.terrain && n.terrain !== 'rough' && n.terrain !== 'open')) continue;
      const d = Math.hypot(n.x - mx, n.y - my);
      if (d > bd + 1e-9) {
        bd = d;
        best = n;
      }
    }
    src = [best.id];
  }
  const d = {};
  src.forEach((id) => (d[id] = by[id].hazard ? 0 : 1)); // a source that is no hazard is dry until the first step
  let grew = true;
  while (grew) {
    grew = false;
    for (const [a, b] of spec.board.edges) {
      if (by[a].height || by[b].height) continue;
      for (const [u, v] of [
        [a, b],
        [b, a],
      ])
        if (d[u] != null && (d[v] == null || d[v] > d[u] + 1)) {
          d[v] = d[u] + 1;
          grew = true;
        }
    }
  }
  return { src: src.sort((a, b) => a - b), d, max: Math.max(...Object.values(d)) };
}

/* ───────────── one site ───────────── */
function checkSite(tag, spec, seed, opts) {
  opts = opts || {};
  const specBefore = JSON.stringify(spec);
  let site;
  try {
    site = Site.build(spec, { seed });
  } catch (e) {
    check('build does not throw', false, tag, null, e.message);
    return null;
  }
  check('build does not throw', true, tag);
  check('build leaves the spec as it was', JSON.stringify(spec) === specBefore, tag);
  const json = JSON.stringify(site);

  // plain data, stable through JSON, deterministic
  const bad = plain(site, 'site');
  check('site is plain data (no undefined, NaN, function or typed array)', !bad, tag, null, bad);
  check('site is JSON-round-trip stable', JSON.stringify(JSON.parse(json)) === json, tag, json.length);
  Site.forget(opts.keepNatural); // so the second build works everything out again
  check('build is deterministic for (spec, seed)', JSON.stringify(Site.build(clone(spec), { seed })) === json, tag);
  if (spec.seed == null) {
    const own = Object.assign(clone(spec), { seed });
    check('spec.seed is used before opts.seed', JSON.stringify(Site.build(own, { seed: seed + 1 })) === json, tag);
  }
  check('site.seed is the seed asked for', site.seed === seed >>> 0, tag);
  check('no warning from the generator', site.warn.length === 0, tag, null, site.warn.join('; '));

  // the world
  const world = Site.world(site);
  const H = world.H0;
  check(
    'world is { seed, H0, bands, water } on the 256 grid',
    world.seed === site.seed &&
      H instanceof Float32Array &&
      H.length === N * N &&
      world.bands.length === TL.NB &&
      world.water === site.water0,
    tag,
  );
  Site.forget(true); // the land is authored again; the natural land of the seed was made twice already
  check(
    'a site saved and loaded as JSON authors the same H0, bit for bit',
    sameGrid(H, Site.heights(JSON.parse(json))),
    tag,
  );
  let lo = Infinity;
  let hi = -Infinity;
  let err = 0;
  for (let i = 0; i < H.length; i++) {
    if (H[i] < lo) lo = H[i];
    if (H[i] > hi) hi = H[i];
    let s = 0;
    for (let j = 0; j < world.bands.length; j++) s += world.bands[j][i];
    err = Math.max(err, Math.abs(s - H[i]));
  }
  check('bands sum to H0 within 1e-5', err <= 1e-5, tag, err);
  check('H0 lies within 0..0.25', lo >= 0 && hi <= 0.25, tag, hi, 'from ' + lo + ' to ' + hi);

  const pads = padsOf(site);
  const nodes = Object.keys(spec.board.nodes)
    .map((k) => spec.board.nodes[k])
    .sort((a, b) => a.id - b.id);
  const flood = site.flood.max > 0;
  const R = 0.4 * K.SPACE;

  // 1. pads
  {
    const xs = nodes.map((n) => n.x);
    const ys = nodes.map((n) => n.y);
    const mx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const my = (Math.min(...ys) + Math.max(...ys)) / 2;
    let off = 0;
    for (const n of nodes) {
      const p = site.pads[n.id];
      if (!p) {
        off = 1;
        break;
      }
      off = Math.max(
        off,
        Math.abs(p.x - (0.5 + (n.x - mx) * K.SPACE)),
        Math.abs(p.z - (0.5 + (n.y - my) * K.SPACE)),
        Math.abs(p.r - R),
      );
    }
    check(
      'one pad a node at centre + (x - mid, y - mid) * SPACE, radius 0.4 SPACE',
      pads.length === nodes.length && off < 2e-6 && site.cx === 0.5 && site.cz === 0.5,
      tag,
      off,
    );
    check(
      "a pad carries its node's height flag and ground kind",
      nodes.every(
        (n) =>
          site.pads[n.id].height === !!n.height && site.pads[n.id].kind === (n.height ? 'open' : n.terrain || 'open'),
      ),
      tag,
    );
  }
  const set = new TL.DeepSet(world);
  set.frame(0);
  for (const p of pads) {
    const where = tag + ' ' + p.label;
    const h = disc(H, p.x, p.z, 0.6 * p.r);
    const range = Math.max(...h) - Math.min(...h);
    check('a pad is flat over its inner 60% (within 0.3 m)', range <= 0.003, where, range);
    const c = TL.bilinear(world.H0, p.x, p.z);
    check(
      "with a DeepSet on the world, bilinear(H0) at a pad centre is the pad's y within 0.2 m",
      Math.abs(c - p.y) <= 0.002,
      where,
      Math.abs(c - p.y),
    );
    const probe = p.y + 0.004;
    const viaField = probe - set.field(p.x, probe, p.z);
    check(
      "the DeepSet's field puts the ground at a pad centre at the pad's y within 0.2 m",
      Math.abs(viaField - p.y) <= 0.002,
      where,
      Math.abs(viaField - p.y),
    );
  }

  // 2. walk-neighbours join by walkable slopes
  for (const [a, b] of site.edges) {
    const pa = site.pads[a];
    const pb = site.pads[b];
    const where = tag + ' ' + pa.label + '-' + pb.label;
    const L = Math.hypot(pa.x - pb.x, pa.z - pb.z);
    const pr = profile(H, pa.x, pa.z, pb.x, pb.z, 0.005);
    const w = worstSlope(pr);
    if (walkable(pa) && walkable(pb)) {
      check(
        'walk edge: worst slope along the straight line, every 0.5 m, is under SLOPE_MAX',
        w < K.SLOPE_MAX,
        where,
        w,
      );
      check(
        'walk edge: rise over run between the two pads is under 0.35',
        Math.abs(pa.y - pb.y) / L < K.SLOPE_FREE,
        where,
        Math.abs(pa.y - pb.y) / L,
      );
      let grade = 0; // over 2 m, which looks through bumps and detail
      for (let i = 4; i < pr.h.length; i++) grade = Math.max(grade, Math.abs(pr.h[i] - pr.h[i - 4]) / (4 * pr.ds));
      if (pa.kind === 'open' && pb.kind === 'open')
        info('info: open walk edge, steepest 2 m stretch (rise over run)', grade, where);
      else info('info: walk edge with a rough end, steepest 2 m stretch (rise over run)', grade, where);
      const dip = Math.min(pa.y, pb.y) - Math.min(...pr.h);
      if (flood)
        check(
          'flood: the land between two walk-neighbours does not dip below the lower pad (30 cm of detail allowed)',
          dip <= 0.003,
          where,
          dip,
        );
    } else if (pa.kind === 'water' || pb.kind === 'water') {
      const other = pa.kind === 'water' ? pb : pa;
      if (other.kind === 'open')
        check("a water pad's shore to an open pad shelves gently (worst slope under 0.7)", w < 0.7, where, w, num(w));
      else if (other.kind === 'rough')
        check(
          "a water pad's shore to a rough pad can be waded and walked (worst slope under SLOPE_MAX)",
          w < K.SLOPE_MAX,
          where,
          w,
          num(w),
        );
    }
  }
  check(
    "site.edges are the board's walk edges between ground nodes",
    site.edges.length ===
      spec.board.edges.filter(([a, b]) => !spec.board.nodes[a].height && !spec.board.nodes[b].height).length,
    tag,
  );

  // 3. height pads
  const climbs = (spec.board.climb || []).concat(
    spec.board.edges.filter(([a, b]) => spec.board.nodes[a].height !== spec.board.nodes[b].height),
  );
  for (const p of pads.filter((q) => q.height)) {
    const where = tag + ' ' + p.label;
    const below = climbs.filter((e) => e.includes(p.id)).map((e) => site.pads[e[0] === p.id ? e[1] : e[0]]);
    const top = Math.max(...below.map((q) => q.y));
    if (below.length) {
      const over = p.y - top;
      const want = flood ? over >= K.LEDGE_H - 1e-6 : over >= K.LEDGE_H - 1e-6 && over <= K.LEDGE_H + 0.012;
      check(
        'a height pad stands LEDGE_H above the highest pad on its climb edges (more only if a nearer pad or a flood asks)',
        want,
        where,
        over,
      );
    }
    let minSteep = Infinity;
    let minDrop = Infinity;
    let sides = 0;
    for (let j = 0; j < 32; j++) {
      const a = (j / 32) * Math.PI * 2;
      const ex = p.x + Math.cos(a) * 1.6 * p.r;
      const ez = p.z + Math.sin(a) * 1.6 * p.r;
      // a bearing that runs into another height pad is inside one massif: the cliff is round the pair
      if (pads.some((q) => q.height && q !== p && Math.hypot(q.x - ex, q.z - ez) < 1.4 * q.r)) continue;
      const pr = profile(H, p.x + Math.cos(a) * 0.6 * p.r, p.z + Math.sin(a) * 0.6 * p.r, ex, ez, 0.001);
      minSteep = Math.min(minSteep, worstSlope(pr));
      minDrop = Math.min(minDrop, pr.h[0] - Math.min(...pr.h));
      sides++;
    }
    check(
      'a height pad is a cliff all round: steeper than SLOPE_MAX on each of 32 bearings (those into a touching height pad left out)',
      minSteep > K.SLOPE_MAX && sides >= 16,
      where,
      -minSteep,
      'gentlest side ' + num(minSteep) + ', ' + sides + ' bearings',
    );
    check(
      'a height pad drops a full ledge (LEDGE_H less 30 cm of detail) on each of those bearings',
      minDrop >= K.LEDGE_H - 0.003,
      where,
      -minDrop,
      'least drop ' + num(minDrop),
    );
  }
  {
    let ok = site.climbs.length === climbs.length;
    let worst = 0;
    for (const c of site.climbs) {
      const hp = site.pads[c.b];
      const lp = site.pads[c.a];
      if (!hp || !lp || !hp.height || lp.height) {
        ok = false;
        continue;
      }
      const onTop = Math.hypot(c.to.x - hp.x, c.to.z - hp.z) <= 0.78 * hp.r + 2e-6 && c.to.y === hp.y;
      const g = TL.bilinear(H, c.from.x, c.from.z);
      worst = Math.max(worst, Math.abs(g - c.from.y));
      const toward = Math.hypot(c.from.x - lp.x, c.from.z - lp.z) < Math.hypot(hp.x - lp.x, hp.z - lp.z);
      if (
        !onTop ||
        Math.abs(g - c.from.y) > 0.002 ||
        !toward ||
        !Site.inFence(site, c.from.x, c.from.z) ||
        !(c.rise > 0) ||
        !(c.len > 0) ||
        Math.abs(c.grade - c.rise / c.len) > 1e-4
      )
        ok = false;
    }
    check(
      "every climb edge has a ramp line: from the ground (its real height) up to the plateau's top",
      ok,
      tag,
      worst,
    );
  }

  // 4. the flood
  if (spec.hazardSpread) {
    const hand = floodByHand(spec);
    check(
      'flood: sources are the hazard nodes, the origin, or else the walkable node farthest from the starts',
      JSON.stringify(site.flood.sources) === JSON.stringify(hand.src),
      tag,
      null,
      JSON.stringify(site.flood.sources) + ' not ' + JSON.stringify(hand.src),
    );
    check(
      'flood: every ground pad records d, the step that takes it: walk edges from the nearest source, and one more if that source is no hazard node',
      pads.every((p) => (p.height ? p.d === undefined : p.d === (hand.d[p.id] != null ? hand.d[p.id] : hand.max + 2))),
      tag,
    );
    check(
      'flood: pad height is base + d * FLOOD_STEP',
      pads.every((p) => p.height || !walkable(p) || Math.abs(p.y - (site.flood.base + p.d * K.FLOOD_STEP)) < 2e-6),
      tag,
    );
    check(
      'flood: the water starts 0.3 of a step over the level of d 0, and the flood has max d + 1 steps',
      Math.abs(site.water0 - (site.flood.base + 0.3 * K.FLOOD_STEP)) < 2e-6 &&
        site.waterY === site.water0 &&
        site.flood.step === 0 &&
        site.flood.max === hand.max + 1,
      tag,
    );
    check('flood: on unless the spec says dormant', site.flood.on === !spec.hazardSpread.dormant, tag);
    const finalWater = site.water0 + site.flood.max * K.FLOOD_STEP;
    for (const p of pads.filter((q) => q.height))
      check(
        'flood: a height pad ends LEDGE_H or more above the final water',
        p.y - finalWater >= K.LEDGE_H - 2e-6,
        tag + ' ' + p.label,
        -(p.y - finalWater),
      );
    const live = clone(site);
    const fenceArea = (site.fence.x1 - site.fence.x0) * (site.fence.z1 - site.fence.z0);
    for (let k = 0; k <= site.flood.max; k++) {
      if (k > 0)
        check(
          'floodStep raises the water one FLOOD_STEP and counts it',
          Site.floodStep(live) === true &&
            live.flood.step === k &&
            Math.abs(live.waterY - (site.water0 + k * K.FLOOD_STEP)) < 2e-6,
          tag + ' step ' + k,
        );
      const wY = live.waterY;
      let exact = true;
      let ground = true;
      for (const p of pads) {
        if (p.height) {
          if (p.y < wY) exact = false;
          continue;
        }
        if (!walkable(p)) continue;
        const under = p.d <= k;
        if (p.y < wY !== under) exact = false;
        const h = disc(H, p.x, p.z, 0.6 * p.r);
        if (under ? Math.max(...h) >= wY : Math.min(...h) <= wY) ground = false;
      }
      check(
        'flood: after k steps exactly the pads with d <= k lie under the water (by pad.y)',
        exact,
        tag + ' step ' + k,
      );
      check("flood: the same on the real ground, over each pad's whole inner 60%", ground, tag + ' step ' + k);
      // water before its time: under water, more than 0.5 SPACE from every flooded pad, and on a dry pad's side
      let early = 0;
      let literal = 0;
      let outside = 0;
      const wet = pads.filter((p) => !p.height && p.d <= k);
      const dry = pads.filter((p) => !p.height && p.d > k); // the ground is shared out among the ground pads
      for (let iy = 0; iy < N; iy += 2)
        for (let ix = 0; ix < N; ix += 2) {
          if (H[iy * N + ix] >= wY) continue;
          const x = ix / N;
          const z = iy / N;
          let dw = Infinity;
          for (const p of wet) dw = Math.min(dw, Math.hypot(p.x - x, p.z - z));
          if (dw <= 0.5 * K.SPACE) continue;
          let dd = Infinity;
          for (const p of dry) dd = Math.min(dd, Math.hypot(p.x - x, p.z - z));
          const cellArea = 4 / (N * N);
          if (Site.inFence(site, x, z)) {
            literal += cellArea;
            if (dd < dw) early += cellArea;
          } else if (dd < dw) outside += cellArea;
        }
      check(
        "flood: water on a dry pad's side of the land, over 0.5 SPACE from every flooded pad, is under 5% of the fence area",
        early / fenceArea <= 0.05,
        tag + ' step ' + k,
        early / fenceArea,
      );
      check(
        'flood: nor does it come round outside the fence (same measure, beyond it)',
        outside / fenceArea <= 0.05,
        tag + ' step ' + k,
        outside / fenceArea,
      );
      info(
        'info: flood, ALL ground in the fence under water over 0.5 SPACE from every flooded pad, share of the fence area',
        literal / fenceArea,
      );
    }
    check(
      'floodStep stops after the last step',
      Site.floodStep(live) === false && live.flood.step === site.flood.max,
      tag,
    );
    check(
      'floodStep changes nothing but waterY and flood.step',
      JSON.stringify(Object.assign(clone(live), { waterY: site.waterY, flood: site.flood })) === json,
      tag,
    );
  } else {
    check(
      'no flood: flood is { step 0, on false, max 0 } and floodStep does nothing',
      site.flood.max === 0 && site.flood.on === false && Site.floodStep(clone(site)) === false,
      tag,
    );
    const wet = pads.filter((p) => p.kind === 'water');
    if (!wet.length) {
      const low = Math.min(...pads.map((p) => p.y));
      check(
        'no flood: the water plane lies 2 m or more below the lowest pad',
        low - site.waterY >= 0.02 - 1e-6,
        tag,
        -(low - site.waterY),
      );
    }
    for (const p of wet) {
      check(
        'a water pad lies 1.5 m under the water plane',
        Math.abs(site.waterY - p.y - 0.015) < 2e-6 && Math.max(...disc(H, p.x, p.z, 0.6 * p.r)) < site.waterY - 0.012,
        tag + ' ' + p.label,
      );
    }
    if (wet.length) {
      const dryLow = Math.min(...pads.filter((p) => walkable(p) || p.height).map((p) => p.y));
      check(
        'a site with water pads keeps every other pad above the water',
        dryLow > site.waterY,
        tag,
        -(dryLow - site.waterY),
      );
    }
  }

  // 5. scour, gaps, rough ground
  {
    const hz = nodes.filter((n) => n.hazard);
    const want = spec.hazardSpread ? [] : hz.map((n) => n.id);
    const got = site.scour.map((s) => s.node);
    let off = 0;
    for (const s of site.scour)
      off = Math.max(
        off,
        Math.abs(TL.bilinear(H, s.x, s.z) - s.y),
        Math.abs(s.r - K.SCOUR_R),
        Math.hypot(s.x - site.pads[s.node].x, s.z - site.pads[s.node].z),
      );
    check(
      'scour: one disc of SCOUR_R a hazard node that is not a flood source, with the ground height at its centre',
      JSON.stringify(got) === JSON.stringify(want) && off < 1e-6,
      tag,
      off,
    );
  }
  for (const p of pads.filter((q) => q.kind === 'gap')) {
    const where = tag + ' ' + p.label;
    check(
      'a gap pad is a trench 6 m deep',
      Math.abs(p.rimY - p.y - 0.06) < 2e-6 && Math.abs(TL.bilinear(H, p.x, p.z) - p.y) < 0.002,
      where,
    );
    // across it, on 16 bearings: the narrowest crossing, and the steepness of each wall
    let narrow = Infinity;
    let gentle = Infinity;
    for (let j = 0; j < 16; j++) {
      const a = (j / 16) * Math.PI;
      const pr = profile(
        H,
        p.x - Math.cos(a) * 2.2 * p.r,
        p.z - Math.sin(a) * 2.2 * p.r,
        p.x + Math.cos(a) * 2.2 * p.r,
        p.z + Math.sin(a) * 2.2 * p.r,
        0.001,
      );
      const mid = Math.floor((pr.h.length - 1) / 2);
      let l = mid;
      let r = mid;
      while (l > 0 && pr.h[l - 1] < p.rimY - 0.03) l--;
      while (r < pr.h.length - 1 && pr.h[r + 1] < p.rimY - 0.03) r++;
      // a line that never climbs out runs along a fissure, not across it: there is no wall that way
      const half = (from, to) => {
        let w = 0;
        let out = false;
        for (let i = Math.min(from, to) + 1; i <= Math.max(from, to); i++) {
          w = Math.max(w, Math.abs(pr.h[i] - pr.h[i - 1]) / pr.ds);
          if (pr.h[i] > p.rimY - 0.01) out = true;
        }
        return out ? w : Infinity;
      };
      const wa = half(0, mid);
      const wb = half(mid, pr.h.length - 1);
      if (wa < Infinity && wb < Infinity) narrow = Math.min(narrow, (r - l) * pr.ds);
      gentle = Math.min(gentle, wa, wb);
    }
    check(
      'a gap is 0.6 SPACE or more wide at half its depth, whichever way it is crossed',
      narrow >= 0.6 * K.SPACE,
      where,
      -narrow,
      'narrowest ' + num(narrow),
    );
    check(
      "a gap's sides are steeper than SLOPE_MAX, whichever way it is crossed",
      gentle > K.SLOPE_MAX,
      where,
      -gentle,
      'gentlest wall ' + num(gentle),
    );
  }
  if (pads.some((p) => p.kind === 'rough')) {
    // broken ground: the same site with its rough pads laid as open ground differs by the knobs and hollows alone
    const twin = clone(site);
    for (const k of Object.keys(twin.pads)) if (twin.pads[k].kind === 'rough') twin.pads[k].kind = 'open';
    const smoothH = Site.heights(twin);
    for (const p of pads.filter((q) => q.kind === 'rough')) {
      let lo2 = Infinity;
      let hi2 = -Infinity;
      let core = 0;
      for (let iy = Math.floor((p.z - 1.5 * p.r) * N); iy <= Math.ceil((p.z + 1.5 * p.r) * N); iy++)
        for (let ix = Math.floor((p.x - 1.5 * p.r) * N); ix <= Math.ceil((p.x + 1.5 * p.r) * N); ix++) {
          const d = Math.hypot(ix / N - p.x, iy / N - p.z);
          if (d > 1.5 * p.r) continue;
          const dv = H[iy * N + ix] - smoothH[iy * N + ix];
          if (d <= 0.6 * p.r) core = Math.max(core, Math.abs(dv));
          lo2 = Math.min(lo2, dv);
          hi2 = Math.max(hi2, dv);
        }
      const where = tag + ' ' + p.label;
      check(
        'a rough pad has broken ground round it: from its deepest hollow to its highest knob is 0.5 to 1 m',
        hi2 - lo2 >= 0.005 && hi2 - lo2 <= 0.0101,
        where,
        -(hi2 - lo2),
        num(hi2 - lo2),
      );
      info('info: rough pad, deepest hollow to highest knob, the largest (map units)', hi2 - lo2, where);
      check("a rough pad's inner 60% is left alone by the broken ground", core <= 1e-7, where, core);
    }
  }

  // 6. props
  {
    const ids = new Set(site.props.map((q) => q.id));
    let ok = ids.size === site.props.length;
    let why = ok ? '' : 'two props share an id';
    for (const q of site.props) {
      const p = site.pads[q.node];
      if (
        !p ||
        q.x !== p.x ||
        q.z !== p.z ||
        q.y !== p.y ||
        q.id !== q.kind + ':' + q.node ||
        !q.state ||
        typeof q.state !== 'object'
      ) {
        ok = false;
        why = q.id + ' is not on its pad';
      }
    }
    const need = (kind, id, test) => {
      const q = site.props.find((o) => o.kind === kind && o.node === id);
      if (!q || (test && !test(q))) {
        ok = false;
        why = 'no ' + kind + ' on node ' + id + (q ? ' with the right state' : '');
      }
    };
    for (const n of nodes) {
      const o = n.objective;
      if (!o) continue;
      need(o.kind, n.id, (q) =>
        o.kind === 'cache'
          ? q.state.real === o.real && q.real === undefined
          : o.kind === 'mark'
            ? q.state.el === o.el && q.state.veiled === o.veiled
            : o.kind === 'dock'
              ? q.r === site.pads[n.id].r
              : true,
      );
    }
    const ob = spec.objective || {};
    if (ob.kind === 'hold') need('beacon', ob.node);
    if (ob.kind === 'vault') {
      need('vault', ob.node);
      need('lever', ob.leverNode);
    }
    if (ob.kind === 'valve') need('valve', ob.node);
    if (ob.kind === 'find') ob.candidates.forEach((id) => need('cache', id, (q) => q.state.real === (id === ob.real)));
    if (ob.kind === 'salvage') ob.docks.forEach((id) => need('dock', id));
    const spawnNodes = new Set(nodes.filter((n) => n.spawn).map((n) => n.id));
    for (const w of spec.spawns || []) (w.nodes || []).forEach((id) => spawnNodes.add(id));
    spawnNodes.forEach((id) => need('burrow', id));
    const count = nodes.filter((n) => n.objective).length + spawnNodes.size;
    if (site.props.length !== count) {
      ok = false;
      why = site.props.length + ' props, ' + count + ' expected';
    }
    check(
      'props: one a node objective and one burrow a spawn node, each on its pad with a stable id and its state',
      ok,
      tag,
      null,
      why,
    );
  }

  // 7. fence, weather, the page
  {
    const f = site.fence;
    const xs = pads.map((p) => p.x);
    const zs = pads.map((p) => p.z);
    const c = (v) => Math.min(0.96, Math.max(0.04, v));
    const want = {
      x0: c(Math.min(...xs) - K.FENCE),
      z0: c(Math.min(...zs) - K.FENCE),
      x1: c(Math.max(...xs) + K.FENCE),
      z1: c(Math.max(...zs) + K.FENCE),
    };
    check(
      "fence is the pads' box grown by FENCE, inside 0.04..0.96",
      ['x0', 'z0', 'x1', 'z1'].every((k) => Math.abs(f[k] - want[k]) < 2e-6),
      tag,
    );
    check(
      'the fence contains every pad, edge to edge',
      pads.every((p) => p.x - p.r >= f.x0 && p.x + p.r <= f.x1 && p.z - p.r >= f.z0 && p.z + p.r <= f.z1),
      tag,
    );
    const cl = Site.clampFence(site, -1, 2);
    check(
      'inFence and clampFence agree with the fence',
      Site.inFence(site, 0.5, 0.5) &&
        !Site.inFence(site, f.x0 - 0.001, 0.5) &&
        cl.x === f.x0 &&
        cl.z === f.z1 &&
        Site.inFence(site, cl.x, cl.z),
      tag,
    );
    const pl = spec.place || {};
    const wind = pl.weather === 'wind' && pl.wind ? { dx: pl.wind > 0 ? 1 : -1, dz: 0 } : null;
    check(
      'weather: wind a unit vector east or west (or none), fog, gravity band and g, from spec.place',
      JSON.stringify(site.wind) === JSON.stringify(wind) &&
        site.fog === (pl.weather === 'fog') &&
        site.grav === (pl.gravity || 'normal') &&
        site.g === (typeof pl.g === 'number' ? pl.g : 1),
      tag,
    );
    const page = spec.page ? T.PAGE_BY[spec.page] : null;
    check(
      'the page id, its ground family and the title are recorded',
      site.page === (spec.page || null) &&
        site.ground === (page ? page.ground : 'land') &&
        site.title === (spec.title || null),
      tag,
    );
  }

  // starts and spawns
  if (spec.starts && spec.starts.length) {
    let ok = true;
    let why = '';
    const at = [];
    for (let i = 0; i < 5; i++) {
      const s = Site.startPos(site, spec, i);
      const p = site.pads[spec.starts[i % spec.starts.length]];
      if (!Site.inFence(site, s.x, s.z)) {
        ok = false;
        why = 'pilot ' + i + ' is outside the fence';
      }
      if (Math.hypot(s.x - p.x, s.z - p.z) > p.r) {
        ok = false;
        why = 'pilot ' + i + ' is off its start pad';
      }
      if (!(TL.bilinear(H, s.x, s.z) > site.water0)) {
        ok = false;
        why = 'pilot ' + i + ' starts under water';
      }
      for (const o of at)
        if (Math.hypot(o.x - s.x, o.z - s.z) < 3 * K.PILOT_R - 1e-9) {
          ok = false;
          why = 'two pilots start within 3 PILOT_R';
        }
      at.push(s);
    }
    check('starts: five pilots each on their start pad, dry at step 0, inside the fence, apart', ok, tag, null, why);
  }
  {
    let near = Infinity;
    let inPad = true;
    let fenced = true;
    for (const p of pads) {
      const at = [];
      for (let k = 0; k < 19; k++) {
        const s = Site.spawnPos(site, p.id, k);
        for (const o of at) near = Math.min(near, Math.hypot(o.x - s.x, o.z - s.z));
        if (k < 7 && Math.hypot(s.x - p.x, s.z - p.z) > p.r) inPad = false;
        if (!Site.inFence(site, s.x, s.z)) fenced = false;
        at.push(s);
      }
      const c = Site.spawnPos(site, p.id, 0);
      if (c.x !== p.x || c.z !== p.z) inPad = false;
    }
    check(
      'spawnPos: 19 units on any node never stand within 3 PILOT_R of each other',
      near >= 3 * K.PILOT_R - 1e-9,
      tag,
      -near,
      'nearest pair ' + num(near),
    );
    check(
      'spawnPos: the first is the centre, the first seven stand inside the pad, all inside the fence',
      inPad && fenced,
      tag,
    );
  }

  // queries
  {
    let ok = true;
    for (const p of pads) {
      if (Site.padOf(site, p.id) !== site.pads[p.id] || Site.nearestPad(site, p.x, p.z) !== p.id) ok = false;
      if (Site.kindAt(site, p.x, p.z) !== p.kind) ok = false;
    }
    check('padOf, nearestPad and kindAt answer for every pad centre', ok && Site.padOf(site, -99) === null, tag);
    for (const p of pads.filter((q) => q.height)) {
      // on the top a body is on the height pad; at the foot of the cliff (1.3 radii out) it is on the ground
      let onTop = true;
      let below = true;
      for (let j = 0; j < 16; j++) {
        const a = (j / 16) * Math.PI * 2;
        if (Site.nearestPad(site, p.x + Math.cos(a) * 0.75 * p.r, p.z + Math.sin(a) * 0.75 * p.r) !== p.id)
          onTop = false;
        const id = Site.nearestPad(site, p.x + Math.cos(a) * 1.3 * p.r, p.z + Math.sin(a) * 1.3 * p.r);
        if (
          site.pads[id].height &&
          !pads.some((q) => q.height && q !== p && Math.hypot(q.x - p.x, q.z - p.z) < 2.3 * p.r)
        )
          below = false;
      }
      check(
        'nearestPad: a height pad on its top, a ground pad at the foot of its cliff',
        onTop && below,
        tag + ' ' + p.label,
      );
    }
    {
      // a scour disc added in play is plain data wherever it is put, and lies on the ground it is put on
      const live = clone(site);
      const f = live.fence;
      const px = f.x0 + (f.x1 - f.x0) * 0.37;
      const pz = f.z0 + (f.z1 - f.z0) * 0.61;
      const at = Site.addScour(live, { x: px, z: pz });
      const on = Site.addScour(live, pads[0].id);
      const set = Site.addScour(live, { x: px, z: pz }, 0.1);
      const none = [Site.addScour(live, -99), Site.addScour(live, null), Site.addScour(live, { x: 'a', z: 0.5 })];
      const why =
        plain(live.scour, 'scour') ||
        (live.scour.length !== site.scour.length + 3 ? 'three discs asked for, ' + live.scour.length + ' kept' : '') ||
        (!at || at.node !== null || Math.abs(at.y - TL.bilinear(H, px, pz)) > 1e-6
          ? 'a point: not on its ground'
          : '') ||
        (!on || on.node !== pads[0].id || on.y !== pads[0].y ? 'a node: not at its pad' : '') ||
        (!set || set.y !== 0.1 ? 'a given height is not kept' : '') ||
        (none.some((d) => d !== null) ? 'a place that is no place gave a disc' : '') ||
        (JSON.stringify(clone(live.scour)) !== JSON.stringify(live.scour) ? 'not the same after JSON' : '');
      check(
        'addScour: a disc on a node or at a point is plain data on its ground; no place, no disc',
        !why,
        tag,
        null,
        why,
      );
    }
    if (pads.some((p) => p.kind === 'water' || p.kind === 'gap')) {
      // kindAt against the real land, on a grid inside the fence
      let water = 0;
      let waterDry = 0;
      let deep = 0;
      let deepMissed = 0;
      let gap = 0;
      let gapHigh = 0;
      const rim = Math.min(...pads.filter((p) => p.kind === 'gap').map((p) => p.rimY), Infinity);
      for (let iy = 1; iy < N; iy += 2)
        for (let ix = 1; ix < N; ix += 2) {
          const x = ix / N;
          const z = iy / N;
          if (!Site.inFence(site, x, z)) continue;
          const kind = Site.kindAt(site, x, z);
          const h = H[iy * N + ix];
          if (kind === 'water') {
            water++;
            if (h > site.water0 + 0.001) waterDry++;
          }
          if (kind === 'gap') {
            gap++;
            if (h > rim - 0.002) gapHigh++;
          }
          if (!flood && pads.some((p) => p.kind === 'water') && h < site.water0 - 0.006) {
            deep++;
            if (kind !== 'water' && kind !== 'gap') deepMissed++;
          }
        }
      if (water)
        check(
          'kindAt: ground it calls water is under the water plane (5% of it may be the shore)',
          waterDry / water <= 0.05,
          tag,
          waterDry / water,
        );
      if (deep)
        check(
          'kindAt: ground over 0.6 m under the water plane is called water (5% may be missed)',
          deepMissed / deep <= 0.05,
          tag,
          deepMissed / deep,
        );
      if (gap)
        check(
          'kindAt: ground it calls a gap is below the lip (5% of it may be the lip)',
          gapHigh / gap <= 0.05,
          tag,
          gapHigh / gap,
        );
    }
  }
  probe(tag, spec, site, H, opts.type);
  if (spec.hazardSpread) {
    // at step 0 the water stands on the hazard nodes and nowhere else: a flood yet to come has drowned nothing
    const wetNow = pads
      .filter((p) => !p.height && Math.max(...disc(H, p.x, p.z, 0.6 * p.r)) < site.water0)
      .map((p) => p.id);
    const hazards = nodes.filter((n) => n.hazard && !n.height).map((n) => n.id);
    check(
      'flood: at step 0 the pads under water are the hazard nodes and no others',
      JSON.stringify(wetNow) === JSON.stringify(hazards),
      tag,
      null,
      JSON.stringify(wetNow) + ' not ' + JSON.stringify(hazards),
    );
  }
  {
    // stray water inside the fence at the start: none where no hazard node stands in it, none on a dry site
    let under = 0;
    let least = Infinity;
    for (let iy = 0; iy < N; iy++)
      for (let ix = 0; ix < N; ix++) {
        if (!Site.inFence(site, ix / N, iy / N)) continue;
        const h = H[iy * N + ix];
        if (h < site.water0) under++;
        if (h - site.water0 < least) least = h - site.water0;
      }
    if (flood && !pads.some((p) => p.d === 0))
      check(
        'flood: with no hazard node, no ground inside the fence is under water before the first step',
        under === 0,
        tag,
        under,
      );
    if (!flood && !pads.some((p) => p.kind === 'water'))
      check(
        'no flood: no ground inside the fence lies under the water plane (1 m or more clear)',
        least >= 0.01,
        tag,
        -least,
      );
  }
  return { site, world };
}

/* ───────────── the cases ───────────── */
const t0 = process.hrtime.bigint();
console.log(
  'site.check: land engine ' +
    path.relative(path.join(__dirname, '..'), from.land) +
    ', sim files ' +
    from.sim.join(', '),
);

// the land engine's own bands, made by lf-site's copy of makeBands
{
  const w = TL.makeWorld(20261204);
  const mine = Site.bands(w.H0);
  check(
    "lf-site's makeBands gives the land engine's own bands, bit for bit",
    mine.length === w.bands.length && mine.every((b, j) => sameGrid(b, w.bands[j])),
    'seed 20261204',
  );
}

const files = fs
  .readdirSync(SAMPLES)
  .filter((f) => /^spec\..*\.json$/.test(f))
  .sort();
check('the 18 sample specs are there', files.length === 18, 'docs/samples', files.length);
let sites = 0;
const perSeed = {};
for (const f of files) {
  const name = f.replace(/^spec\./, '').replace(/\.json$/, '');
  if (WORDS.length && !WORDS.some((w) => name.includes(w))) continue;
  const j = JSON.parse(fs.readFileSync(path.join(SAMPLES, f), 'utf8'));
  let first = null;
  for (const seed of [j.seed].concat(EXTRA_SEEDS)) {
    // the five extra seeds are the same for every sample: their natural land is made once and kept
    const r = checkSite(name + ' seed ' + seed, j.spec, seed, { keepNatural: seed !== j.seed, type: j.archetype });
    sites++;
    if (!r) continue;
    if (!first) first = r;
    else {
      // another seed: the same board, another land
      const same =
        JSON.stringify(padsOf(r.site).map((p) => [p.x, p.z, p.kind, p.height])) ===
        JSON.stringify(padsOf(first.site).map((p) => [p.x, p.z, p.kind, p.height]));
      check(
        'another seed keeps the pads where they are and gives another land',
        same && !sameGrid(r.world.H0, first.world.H0),
        name + ' seed ' + seed,
      );
    }
    perSeed[name] = (perSeed[name] || 0) + 1;
  }
}

// a started mission is read like its spec (same board, place, objective; its own seed)
for (const f of fs.readdirSync(SAMPLES).filter((x) => /^mission\..*\.json$/.test(x))) {
  if (WORDS.length) continue;
  const m = JSON.parse(fs.readFileSync(path.join(SAMPLES, f), 'utf8'));
  let ok = true;
  let why = '';
  try {
    const site = Site.build(m);
    ok =
      site.seed === m.seed >>> 0 &&
      Object.keys(site.pads).length === Object.keys(m.board.nodes).length &&
      !plain(site, 'site');
  } catch (e) {
    ok = false;
    why = e.message;
  }
  check("a started mission builds a site too, on the mission's own seed", ok, f, null, why);
}

if (!QUICK && !WORDS.length) {
  // every page of the atlas under every mission that can be played on it, made by the engine itself
  let n = 0;
  const small = Object.keys(T.MISSIONS).filter((k) => !T.MISSIONS[k].big);
  const big = Object.keys(T.MISSIONS).filter((k) => T.MISSIONS[k].big);
  const cases = [];
  T.ATLAS.forEach((p, i) => small.forEach((type, k) => cases.push([type, p.id, 1 + ((i + k) % 3)])));
  T.BIG_ATLAS.forEach((p) => big.forEach((type) => [1, 2, 3].forEach((tier) => cases.push([type, p.id, tier]))));
  for (const [type, pageId, tier] of cases) {
    const run = T.newRun(1000 + n);
    const made = T.missionSpec(run, type, tier, pageId, null);
    checkSite('engine ' + type + ' on ' + pageId + ' tier ' + tier, made.spec, made.seed, { type });
    n++;
  }
  // boards without a page: the engine's own grids
  for (const type of small) {
    const spec = T.MISSIONS[type].gen(T.makeRng(500 + n), 2, T.TIDES.rising, null);
    spec.place = { gravity: 'normal', g: 1, weather: 'wind', wind: -1 };
    checkSite('engine ' + type + ' on a grid', spec, 500 + n, { type });
    n++;
  }
  // boards nobody has drawn yet: they must build, stay plain data and keep the land in range
  const odd = [];
  const delta = T.missionSpec(T.newRun(31), 'crossing', 2, 'delta', null).spec;
  odd.push([
    'a flood on the Reed Delta',
    Object.assign(clone(delta), { hazardSpread: { origin: delta.starts[0], everyRounds: 1, delayed: 0 } }),
  ]);
  const salt = T.missionSpec(T.newRun(32), 'crossing', 2, 'saltflat', null).spec;
  odd.push(['a flood on the Salt Flat', Object.assign(clone(salt), { hazardSpread: { everyRounds: 1, delayed: 0 } })]);
  const one = {
    board: {
      nodes: {
        1: {
          id: 1,
          x: 0,
          y: 0,
          zones: ['A'],
          height: false,
          spawn: false,
          hazard: false,
          objective: null,
          start: false,
          label: 'A1',
        },
      },
      edges: [],
      climb: [],
    },
    starts: [1],
    objective: { kind: 'kill' },
  };
  odd.push(['one node', one]);
  const tower = clone(one);
  tower.board.nodes[2] = Object.assign(clone(one.board.nodes[1]), { id: 2, x: 1, label: 'X1', height: true });
  tower.board.nodes[3] = Object.assign(clone(one.board.nodes[1]), { id: 3, x: 2, label: 'C1', terrain: 'water' });
  tower.board.nodes[4] = Object.assign(clone(one.board.nodes[1]), { id: 4, x: 2, y: 1, label: 'C2', terrain: 'gap' });
  tower.board.edges = [
    [1, 3],
    [3, 4],
  ];
  tower.board.climb = [[1, 2]];
  odd.push(['a ledge, a pool and a gap in four nodes', tower]);
  const wide = clone(one);
  for (let i = 2; i <= 14; i++) {
    wide.board.nodes[i] = Object.assign(clone(one.board.nodes[1]), { id: i, x: i - 1, label: 'N' + i });
    wide.board.edges.push([i - 1, i]);
  }
  wide.hazardSpread = { origin: 1 };
  wide.starts = [14];
  odd.push(['a flood fourteen spaces long (wider than the map)', wide]);
  for (const [name, spec] of odd) {
    let ok = true;
    let why = '';
    try {
      const site = Site.build(spec, { seed: 77 });
      const w = Site.world(site);
      let lo = Infinity;
      let hi = -Infinity;
      for (const v of w.H0) {
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      const bad = plain(site, 'site');
      if (bad || lo < 0 || hi > 0.25 || JSON.stringify(JSON.parse(JSON.stringify(site))) !== JSON.stringify(site)) {
        ok = false;
        why = bad || 'H0 ' + lo + '..' + hi;
      }
      const live = clone(site);
      let k = 0;
      while (Site.floodStep(live)) k++;
      if (k !== site.flood.max) ok = false;
      // the pads a pilot walks still flood in order
      for (let s = 0; s <= site.flood.max && site.flood.max > 0; s++) {
        const wY = site.water0 + s * K.FLOOD_STEP;
        for (const p of padsOf(site))
          if (walkable(p) && p.y < wY !== p.d <= s)
            ((ok = false), (why = 'pad ' + p.label + ' floods out of turn at step ' + s));
      }
    } catch (e) {
      ok = false;
      why = e.stack.split('\n').slice(0, 2).join(' ');
    }
    check('an odd board still builds: plain data, H0 in range, walkable pads flood in order', ok, name, null, why);
  }
  sites += n + odd.length;
}

/* ───────────── boards nobody would draw: made at random, they must still build ───────────── */
if (!WORDS.length) {
  let state = 99;
  const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
  const pick = (a) => a[Math.floor(next() * a.length)];
  const count = QUICK ? 40 : 200;
  const title = count + ' random boards: ';
  for (let it = 0; it < count; it++) {
    const cols = 1 + Math.floor(next() * 7);
    const rows = 1 + Math.floor(next() * 4);
    const gap = pick([1, 1.2, 1.3, 0.75]);
    const nodes = {};
    const at = {};
    let id = 1;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const n = {
          id,
          x: c * gap + (next() - 0.5) * 0.2,
          y: r * gap + (next() - 0.5) * 0.2,
          zones: ['A'],
          height: next() < 0.08,
          spawn: next() < 0.1,
          hazard: next() < 0.1,
          objective:
            next() < 0.2
              ? { kind: pick(['mark', 'crate', 'dock', 'cache', 'lever', 'valve', 'beacon', 'vault']), el: 'M' }
              : null,
          start: false,
          label: 'N' + id,
        };
        if (next() < 0.15) n.terrain = pick(['rough', 'water', 'gap', 'mud']);
        nodes[id] = n;
        at[c + ',' + r] = id++;
      }
    const edges = [];
    const climb = [];
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const a = at[c + ',' + r];
        if (c + 1 < cols && next() < 0.8) edges.push([a, at[c + 1 + ',' + r]]);
        if (r + 1 < rows && next() < 0.8) edges.push([a, at[c + ',' + (r + 1)]]);
        if (c + 1 < cols && r + 1 < rows && next() < 0.15) edges.push([a, at[c + 1 + ',' + (r + 1)]]);
      }
    for (let e = Math.floor(next() * 3); e > 0; e--) {
      const c = Math.floor(next() * cols);
      nodes[id] = {
        id,
        x: c * gap + next() - 0.5,
        y: -0.9 - (next() < 0.3 ? 0.8 : 0),
        zones: ['D'],
        height: true,
        spawn: false,
        hazard: next() < 0.2,
        objective: null,
        start: false,
        label: 'X' + id,
      };
      climb.push([at[c + ',0'], id]);
      if (cols > 1 && next() < 0.5) climb.push([at[((c + 1) % cols) + ',0'], id]);
      id++;
    }
    const ids = Object.keys(nodes).map(Number);
    const spec = {
      board: { nodes, edges, climb },
      objective: {
        kind: pick(['kill', 'hold', 'vault', 'find', 'salvage', 'valve', 'survey']),
        node: pick(ids),
        leverNode: pick(ids),
        candidates: [pick(ids), pick(ids)],
        real: pick(ids),
        docks: [pick(ids)],
      },
    };
    if (next() < 0.9) spec.starts = [pick(ids), pick(ids)];
    if (next() < 0.5)
      spec.place = {
        gravity: pick(['light', 'normal', 'heavy']),
        g: next() * 6,
        weather: pick(['calm', 'wind', 'fog']),
        wind: pick([-1, 0, 1]),
      };
    if (next() < 0.5) {
      spec.hazardSpread = { dormant: next() < 0.3, delayed: 1 };
      if (next() < 0.5) spec.hazardSpread.origin = pick(ids);
    }
    if (next() < 0.3) spec.spawns = [{ nodes: [pick(ids), 9999], every: 1 }];
    const tag = 'random board ' + it + ' (' + cols + ' by ' + rows + ')';
    const before = JSON.stringify(spec);
    let why = '';
    try {
      const site = Site.build(spec, { seed: 1 + (it % 8) }); // eight lands, so the natural land is made once each
      const json = JSON.stringify(site);
      const w = Site.world(site);
      let lo = Infinity;
      let hi = -Infinity;
      let nan = 0;
      for (const v of w.H0) {
        if (v !== v) nan++;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const bad = plain(site, 'site');
      if (JSON.stringify(spec) !== before) why = 'the spec was changed';
      else if (bad) why = bad;
      else if (JSON.stringify(JSON.parse(json)) !== json) why = 'the site is not stable through JSON';
      else if (nan || lo < 0 || hi > 0.25) why = 'H0 from ' + lo + ' to ' + hi + ', ' + nan + ' NaN';
      for (const p of padsOf(site))
        if (!(p.y >= 0 && p.y <= 0.25 && p.x - p.r >= 0 && p.x + p.r <= 1 && p.z - p.r >= 0 && p.z + p.r <= 1))
          why = 'pad ' + p.label + ' is off the map or out of range';
      for (const c of site.climbs)
        if (!(c.len > 0) || !Site.inFence(site, c.from.x, c.from.z))
          why = 'a ramp line has no length or starts outside the fence';
      for (let i = 0; i < 5; i++) {
        const p = Site.startPos(site, spec, i);
        if (!p || !Site.inFence(site, p.x, p.z)) why = 'pilot ' + i + ' has no place inside the fence';
      }
      for (let i = 0; i < 20; i++) {
        const x = next();
        const z = next();
        if (
          !['open', 'rough', 'water', 'gap'].includes(Site.kindAt(site, x, z)) ||
          !site.pads[Site.nearestPad(site, x, z)]
        )
          why = 'kindAt or nearestPad has no answer at ' + x + ', ' + z;
      }
      const live = JSON.parse(json);
      let steps = 0;
      while (Site.floodStep(live) && steps < 200) steps++;
      if (steps !== site.flood.max) why = 'floodStep took ' + steps + ' steps, flood.max is ' + site.flood.max;
      Site.forget(true);
      if (!why && !sameGrid(w.H0, Site.heights(JSON.parse(json)))) why = 'H0 differs after JSON';
    } catch (e) {
      why = e.stack.split('\n').slice(0, 2).join(' ');
    }
    check(
      title + 'each builds, stays plain data, keeps its land in range and its queries answered, and survives JSON',
      !why,
      tag,
      null,
      why,
    );
    sites++;
  }
}

/* ───────────── seeded specs for each archetype, started cold and timed ───────────── */
const digest = (world) => {
  const h = crypto.createHash('sha256');
  const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  h.update(bytes(world.H0));
  for (const b of world.bands) h.update(bytes(b));
  return h.digest('hex');
};
const kept = []; // a few sites for the fresh process below
{
  // the check's own generator of seeds: the same cases on every run
  let state = 20261204;
  const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
  const per = QUICK ? 8 : 40;
  const title = per + ' seeds an archetype: ';
  for (const type of Object.keys(T.MISSIONS)) {
    if (WORDS.length && !WORDS.some((w) => type.includes(w))) continue;
    const big = !!T.MISSIONS[type].big;
    const pages = (big ? T.BIG_ATLAS : T.ATLAS).map((p) => p.id);
    for (let i = 0; i < per; i++) {
      const seed = Math.floor(next() * 4294967296) >>> 0;
      const tier = 1 + Math.floor(next() * 3);
      const pageId = big || next() < 0.7 ? pages[Math.floor(next() * pages.length)] : null;
      const tide = next() < 0.5 ? 'rising' : 'flood';
      const tag = type + ' on ' + (pageId || 'a grid') + ' tier ' + tier + ' seed ' + seed;
      const spec = pageId
        ? T.missionSpec(T.newRun(seed), type, tier, pageId, null).spec
        : T.MISSIONS[type].gen(T.makeRng(seed), tier, T.TIDES[tide], null);
      Site.forget(); // cold: the natural land of the seed is made again
      const at = process.hrtime.bigint();
      let site = null;
      let world = null;
      let threw = '';
      try {
        site = Site.build(spec, { seed });
        world = Site.world(site);
      } catch (e) {
        threw = e.stack.split('\n').slice(0, 2).join(' ');
      }
      const ms = Number(process.hrtime.bigint() - at) / 1e6;
      sites++;
      check(title + 'build and world do not throw', !threw, tag, null, threw);
      if (threw) continue;
      check(title + 'build and world together take under 1.5 s, started cold (worst is in ms)', ms < 1500, tag, ms);
      let nan = 0;
      let lo = Infinity;
      let hi = -Infinity;
      for (const v of world.H0) {
        if (v !== v) nan++;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      for (const b of world.bands) for (const v of b) if (v !== v) nan++;
      check(
        title + 'H0 and the bands hold no NaN, and H0 lies within 0..0.25',
        nan === 0 && lo >= 0 && hi <= 0.25,
        tag,
        hi,
        nan + ' NaN, ' + lo + ' to ' + hi,
      );
      const bad = plain(site, 'site');
      check(
        title + 'the site is plain data and every pad lies on the map, inside the fence, at a height within 0..0.25',
        !bad &&
          padsOf(site).every(
            (p) =>
              p.x - p.r >= 0 &&
              p.x + p.r <= 1 &&
              p.z - p.r >= 0 &&
              p.z + p.r <= 1 &&
              p.y >= 0 &&
              p.y <= 0.25 &&
              Site.inFence(site, p.x, p.z),
          ),
        tag,
        null,
        bad,
      );
      check(title + 'no warning from the generator', site.warn.length === 0, tag, null, site.warn.join('; '));
      const want = digest(world);
      Site.forget(true);
      check(
        title + 'world() of the site after JSON gives the same H0 and bands, bit for bit',
        digest(Site.world(JSON.parse(JSON.stringify(site)))) === want,
        tag,
      );
      probe(tag, spec, site, world.H0, type);
      if (i < 2) kept.push({ tag, site: JSON.stringify(site), want, spec, seed });
    }
  }
}

/* ───────────── a fresh process with the land engine and lf-site.js alone ───────────── */
if (kept.length) {
  const child = `
    const fs = require('fs'), vm = require('vm'), crypto = require('crypto');
    for (const f of ${JSON.stringify([from.land, path.join(load.ROOT, 'game', 'lf-site.js')])})
      vm.runInThisContext(fs.readFileSync(f, 'utf8'), { filename: f });
    const input = JSON.parse(fs.readFileSync(0, 'utf8'));
    const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
    const out = input.sites.map((json) => {
      const w = LF.Site.world(JSON.parse(json));
      const h = crypto.createHash('sha256');
      h.update(bytes(w.H0));
      for (const b of w.bands) h.update(bytes(b));
      return h.digest('hex');
    });
    const built = JSON.stringify(LF.Site.build(input.spec, { seed: input.seed }));
    console.log(JSON.stringify({ T: typeof T, out, built }));
  `;
  // a spec on a land page builds the same site without the rules engine, but for the page's name
  const land = kept.find((k) => k.spec.page && T.PAGE_BY[k.spec.page].ground === 'land') || kept[0];
  const r = spawnSync(process.execPath, ['-e', child], {
    input: JSON.stringify({ sites: kept.map((k) => k.site), spec: land.spec, seed: land.seed }),
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  });
  let got = null;
  try {
    got = JSON.parse(r.stdout);
  } catch (e) {
    got = null;
  }
  check(
    'a fresh process loads the land engine and lf-site.js alone (no rules engine)',
    !!got && got.T === 'undefined',
    'child process',
    null,
    String(r.stderr || '').split('\n')[0],
  );
  if (got) {
    kept.forEach((k, i) =>
      check(
        'in that process, world() of a site saved as JSON gives the same H0 and bands, bit for bit',
        got.out[i] === k.want,
        k.tag,
      ),
    );
    const mine = JSON.parse(land.site);
    mine.pageName = null;
    check(
      "in that process, build() of a land page's spec gives the same site (but for the page's name)",
      got.built === JSON.stringify(mine),
      land.tag,
    );
  }
}

/* ───────────── the report ───────────── */
let failed = 0;
for (const [name, t] of tally) {
  if (t.info) {
    console.log(
      `info  ${name.replace(/^info: /, '')}: ${t.n} cases, largest ${num(t.worst)}${t.at ? ' (' + t.at + ')' : ''}`,
    );
    continue;
  }
  if (t.fails.length) {
    failed++;
    console.log(`FAIL  ${name}: ${t.fails.length} of ${t.n} cases`);
    for (const w of t.fails.slice(0, 6)) console.log('        ' + w);
    if (t.fails.length > 6) console.log(`        ... and ${t.fails.length - 6} more`);
  } else {
    const w = t.worst == null ? '' : t.worst < 0 ? `, least ${num(-t.worst)}` : `, worst ${num(t.worst)}`;
    console.log(`ok    ${name}: ${t.n} cases${w}`);
  }
}
const secs = Number(process.hrtime.bigint() - t0) / 1e9;
console.log(
  `${sites} sites, ${[...tally.values()].filter((t) => !t.info).length} assertions, ${failed} failed, ${secs.toFixed(1)} s`,
);
process.exit(failed ? 1 : 0);
