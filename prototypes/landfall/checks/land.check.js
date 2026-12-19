/* Checks for game/land.js (TL) and the parts of game/render.js (LFR) that need no browser.
     node prototypes/landfall/checks/land.check.js
   One line per check; exits 0 when all pass. The shader itself is checked in a browser by render-shot.js. */
'use strict';
const fs = require('fs'),
  path = require('path'),
  vm = require('vm');
const GAME = path.join(__dirname, '..', 'game');
require(path.join(GAME, 'land.js'));
require(path.join(GAME, 'render.js'));
const TL = globalThis.TL,
  LFR = globalThis.LFR;

let failed = 0;
function check(name, ok, detail) {
  if (!ok) failed++;
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail ? ': ' + detail : ''));
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
/* a fixed sequence of numbers in 0..1, so the checks are the same every run */
let seed = 12345;
const rnd = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};

const world = TL.makeWorld(11);
const fresh = () => {
  const s = new TL.DeepSet(world);
  s.frame(0);
  return s;
};
const cast = (s, id, x, z, r, p, dir, t0) => {
  const h = s.groundY(x, z);
  const res = s.cast(
    { s: TL.SPELL_IX[id], m: 0, x, y: z, h, dx: dir[0], dy: dir[1], dz: dir[2], r, p, tick: 0 },
    t0 || 0,
  );
  s.frame((t0 || 0) + 60);
  return { h, res };
};

/* ---- what land.js exports ---- */
check(
  'TL exports what a game needs',
  ['encodeIntent3', 'decodeIntent3'].every((k) => typeof TL[k] === 'function') &&
    TL.H_LO === -0.1 &&
    TL.H_SPAN === 0.6 &&
    typeof TL.CARVE === 'number',
  'encodeIntent3, decodeIntent3, H_LO ' + TL.H_LO + ', H_SPAN ' + TL.H_SPAN + ', CARVE ' + TL.CARVE,
);
check('R_MIN is 0.012 and R_MAX 0.2', TL.R_MIN === 0.012 && TL.R_MAX === 0.2, TL.R_MIN + ' .. ' + TL.R_MAX);
check(
  'DeepSet has topY, groundY and normal',
  ['topY', 'groundY', 'normal'].every((k) => typeof TL.DeepSet.prototype[k] === 'function'),
);

/* ---- groundY on untouched land ---- */
{
  const s = fresh();
  let worst = 0,
    worstHint = 0;
  for (let i = 0; i < 200; i++) {
    const x = 0.02 + 0.96 * rnd(),
      z = 0.02 + 0.96 * rnd(),
      h = TL.bilinear(world.H0, x, z);
    worst = Math.max(worst, Math.abs(s.groundY(x, z) - h));
    worstHint = Math.max(worstHint, Math.abs(s.groundY(x, z, h + (rnd() - 0.5) * 0.2) - h));
  }
  check(
    'groundY on untouched land equals the base height (no hint)',
    worst < 2e-5,
    'worst of 200 points off by ' + worst.toExponential(2),
  );
  check(
    'groundY on untouched land equals the base height (hint up to 0.1 above or below)',
    worstHint < 2e-5,
    'worst of 200 points off by ' + worstHint.toExponential(2),
  );
  check(
    'groundY with a NaN or null hint is topY',
    s.groundY(0.4, 0.6, NaN) === s.topY(0.4, 0.6) && s.groundY(0.4, 0.6, null) === s.topY(0.4, 0.6),
  );
  check(
    'groundY far outside the map reads the edge, as field() does',
    near(s.groundY(1.7, 0.5), s.groundY(1, 0.5), 1e-9),
  );
}

/* ---- a blast lowers the ground, a raise lifts it ---- */
{
  const x = 0.62,
    z = 0.31;
  const a = fresh(),
    b = cast(a, 'blast', x, z, 0.04, 0.7, [0, -1, 0]),
    after = a.groundY(x, z, b.h);
  check(
    'after a blast the ground at the centre is lower',
    after < b.h - 0.005,
    b.h.toFixed(4) + ' -> ' + after.toFixed(4),
  );
  const c = fresh(),
    d = cast(c, 'raise', x, z, 0.04, 0.7, [0, -1, 0]),
    up = c.groundY(x, z, d.h);
  check(
    'after a raise the ground at the centre is higher',
    up > d.h + 0.005,
    d.h.toFixed(4) + ' -> ' + up.toFixed(4) + ' (no hint: ' + c.groundY(x, z).toFixed(4) + ')',
  );
  const e = fresh(),
    f = cast(e, 'blast', x, z, 0.012, 1, [0, -1, 0]),
    small = e.groundY(x, z, f.h);
  check(
    'the smallest blast (r 0.012) still makes a dent',
    small < f.h - 0.001 && f.res.bytes.length === 13,
    f.h.toFixed(4) + ' -> ' + small.toFixed(4),
  );
}

/* ---- the hint keeps a walker on its own floor ---- */
{
  /* bore level through the flank of the middle hill; stand inside the tunnel */
  const s = fresh(),
    x0 = 0.38,
    z0 = 0.5,
    h0 = s.groundY(x0, z0),
    r = 0.03;
  s.cast({ s: TL.SPELL_IX.bore, m: 0, x: x0, y: z0, h: h0 + 0.004, dx: 1, dy: 0, dz: 0, r, p: 0.5, tick: 0 }, 0);
  s.frame(60);
  let found = null;
  for (let k = 1; k < 12 && !found; k++) {
    const x = x0 + k * 0.012,
      top = s.topY(x, z0),
      yIn = h0 + 0.004;
    if (top > yIn + 0.02 && s.field(x, yIn, z0) > 0) found = { x, top, floor: s.groundY(x, z0, yIn), yIn };
  }
  check(
    'in a tunnel, groundY with a hint is the tunnel floor and without one the hilltop',
    !!found &&
      found.floor < found.yIn &&
      found.floor > found.yIn - 0.03 &&
      found.top > found.floor + 0.02 &&
      s.field(found.x, found.floor + 0.002, z0) > 0 &&
      s.field(found.x, found.floor - 0.002, z0) < 0,
    found
      ? 'floor ' + found.floor.toFixed(4) + ', hilltop ' + found.top.toFixed(4)
      : 'no tunnel under a roof was found',
  );
}

/* ---- normal() ---- */
{
  const s = fresh();
  cast(s, 'blast', 0.5, 0.5, 0.05, 0.8, [0.3, -0.9, 0.2]);
  cast(s, 'twist', 0.3, 0.3, 0.06, 0.2, [0, -1, 0]);
  let worst = 0,
    up = 0;
  for (let i = 0; i < 300; i++) {
    const x = rnd(),
      z = rnd(),
      y = i % 3 === 0 ? -0.015 + 0.3 * rnd() : s.groundY(x, z),
      n = s.normal(x, y, z);
    worst = Math.max(worst, Math.abs(Math.hypot(n[0], n[1], n[2]) - 1));
    if (i % 3 !== 0 && n[1] > 0) up++;
  }
  check('normal() is unit length', worst < 1e-9, 'worst of 300 points off by ' + worst.toExponential(2));
  check('normal() on the surface points up out of the ground', up === 200, up + ' of 200');
  const deep = s.normal(
    0.8,
    TL.bilinear(world.H0, 0.8, 0.8) - 0.03,
    0.8,
  ); /* more than K_IN down, the field is a constant */
  check(
    'normal() where the field is flat (deep in ground) is straight up',
    deep[0] === 0 && deep[1] === 1 && deep[2] === 0,
    JSON.stringify(deep),
  );
  const flat = fresh(),
    n = flat.normal(0.4, flat.groundY(0.4, 0.7), 0.7),
    e = 0.002;
  const gx = (TL.bilinear(world.H0, 0.4 + e, 0.7) - TL.bilinear(world.H0, 0.4 - e, 0.7)) / (2 * e),
    gz = (TL.bilinear(world.H0, 0.4, 0.7 + e) - TL.bilinear(world.H0, 0.4, 0.7 - e)) / (2 * e),
    l = Math.hypot(gx, 1, gz);
  check(
    "normal() on untouched land is the height map's normal",
    near(n[0], -gx / l, 0.03) && near(n[1], 1 / l, 0.03) && near(n[2], -gz / l, 0.03),
    JSON.stringify(n.map((v) => +v.toFixed(3))) +
      ' against ' +
      JSON.stringify([-gx / l, 1 / l, -gz / l].map((v) => +v.toFixed(3))),
  );
}

/* ---- the 13-byte cast ---- */
{
  const it = (r) => ({
    s: 2,
    m: 1,
    x: 0.3712,
    y: 0.8121,
    h: 0.137,
    dx: 0.6,
    dy: -0.64,
    dz: 0.48,
    r,
    p: 0.4,
    tick: 777,
  });
  const lo = TL.decodeIntent3(TL.encodeIntent3(it(0.012)));
  check('the cast is 13 bytes', TL.encodeIntent3(it(0.05)).length === 13);
  check('r = 0.012 round-trips exactly', lo.r === 0.012, String(lo.r));
  let worst = 0;
  const step = (TL.R_MAX - TL.R_MIN) / 255;
  for (let r = 0.012; r <= 0.2; r += 0.0007)
    worst = Math.max(worst, Math.abs(TL.decodeIntent3(TL.encodeIntent3(it(r))).r - r));
  check(
    'every r from 0.012 to 0.2 round-trips to within half a step',
    worst <= step / 2 + 1e-12,
    'worst ' + worst.toExponential(2) + ', step ' + step.toExponential(2),
  );
  check(
    'r below 0.012 is clamped to 0.012, above 0.2 to 0.2',
    TL.decodeIntent3(TL.encodeIntent3(it(0.001))).r === 0.012 &&
      near(TL.decodeIntent3(TL.encodeIntent3(it(0.5))).r, 0.2, 1e-12),
  );
  const q = TL.decodeIntent3(TL.encodeIntent3(it(0.05)));
  check(
    'the rest of the cast survives the wire',
    q.s === 2 &&
      q.m === 1 &&
      q.tick === 777 &&
      near(q.x, 0.3712, 1e-5) &&
      near(q.y, 0.8121, 1e-5) &&
      near(q.h, 0.137, 1e-5) &&
      near(q.p, 0.4, 0.002) &&
      near(q.dx, 0.6, 0.02) &&
      near(q.dy, -0.64, 0.02) &&
      near(q.dz, 0.48, 0.02),
    JSON.stringify({
      x: +q.x.toFixed(4),
      y: +q.y.toFixed(4),
      h: +q.h.toFixed(4),
      p: +q.p.toFixed(3),
      d: [q.dx, q.dy, q.dz].map((v) => +v.toFixed(3)),
    }),
  );
  const s = fresh(),
    res = s.cast(it(0.012), 0);
  check(
    'DeepSet.cast keeps a radius of 0.012',
    res.bytes.length === 13 && s.ops[0].r === 0.012,
    'source r ' + s.ops[0].r,
  );
}

/* ---- the shader walks the same field: its constants come from TL ---- */
{
  const src = LFR.GLSL.march;
  const wants = (T) => ({
    DOG_FADE: 'smoothstep(0.0, ' + T.DOG_FADE + ', w)',
    K_IN: 'const float K_IN = ' + T.K_IN + ';',
    BED: 'y0 - (' + T.BED + '))',
    DEEP_K: 's < ' + T.DEEP_K + '; s++',
    TS: 'p.xz * ' + T.TS + '.0), ivec2(0), ivec2(' + (T.TS - 1) + '))',
  });
  const w = wants(TL);
  for (const k of Object.keys(w)) check('GLSL field() holds TL.' + k + ' = ' + TL[k], src.includes(w[k]), w[k]);
  /* and they are interpolated, not typed in: load render.js again beside a TL with other numbers */
  const fake = Object.assign({}, TL, { DOG_FADE: 0.37, K_IN: 0.021, BED: -0.03, DEEP_K: 41, TS: 8 });
  const box = vm.createContext({ TL: fake });
  vm.runInContext(fs.readFileSync(path.join(GAME, 'render.js'), 'utf8'), box);
  const w2 = wants(fake),
    src2 = box.LFR.GLSL.march;
  check(
    'the GLSL constants follow TL when TL changes',
    Object.keys(w2).every((k) => src2.includes(w2[k])) && !src2.includes(w.DOG_FADE) && !src2.includes(w.K_IN),
  );
  check(
    "the GLSL keeps the seven source types and the wave table's size",
    /ty == 0\b/.test(src) &&
      /ty == 5\b/.test(src) &&
      src.includes('/ ' + TL.WV.D + ';') &&
      src.includes(TL.WV.NR + '.0') &&
      src.includes(TL.WV.NT + '.0'),
  );
}

/* ---- the renderer's budget, read from the shader text ---- */
{
  const size = { float: 1, int: 1, vec2: 1, vec3: 1, vec4: 1, mat4: 4 };
  let vectors = 0,
    samplers = 0;
  const unknown = [];
  LFR.GLSL.march.replace(/uniform\s+(?:highp\s+)?(\w+)\s+(\w+)\s*(\[\s*(\d+)\s*\])?\s*;/g, (m, type, name, arr, n) => {
    if (type === 'sampler2D') samplers++;
    else if (size[type]) vectors += size[type] * (n ? +n : 1);
    else unknown.push(type);
    return m;
  });
  check(
    'the scene shader needs ' + vectors + ' uniform vectors and ' + samplers + ' textures',
    unknown.length === 0 && vectors <= 64 && samplers === 6,
    'WebGL 2 promises at least 224 vectors and 16 textures',
  );
  check('Renderer returns null without WebGL 2', LFR.Renderer({ getContext: () => null }) === null);
  check(
    'the dusk look names every colour the shader asks for',
    [
      'sunDir',
      'sun',
      'ambient',
      'skyTop',
      'skyMid',
      'skyHorizon',
      'skyGlow',
      'fog',
      'rock',
      'cutDark',
      'cutLight',
      'spoil',
      'bed',
      'waterShallow',
      'waterDeep',
    ].every((k) => LFR.LOOKS.dusk[k].length === 3) &&
      LFR.LOOKS.dusk.land.length === 5 &&
      ['sunSize', 'fogDensity', 'fogStart', 'fogSky', 'contour', 'grain', 'exposure'].every(
        (k) => typeof LFR.LOOKS.dusk[k] === 'number',
      ) &&
      LFR.look({ contour: 0 }).contour === 0 &&
      LFR.look().sun === LFR.LOOKS.dusk.sun,
  );
}

/* ---- the camera and the figure (render.js without a browser) ---- */
{
  const s = fresh();
  cast(s, 'raise', 0.5, 0.42, 0.06, 0.9, [0, -1, 0]);
  cast(s, 'bore', 0.4, 0.5, 0.03, 0.6, [1, 0, 0]);
  let worst = Infinity,
    wet = Infinity,
    offCentre = 0;
  for (let i = 0; i < 400; i++) {
    const x = 0.05 + 0.9 * rnd(),
      z = 0.05 + 0.9 * rnd(),
      y = s.groundY(x, z) + 0.014;
    const c = LFR.followCam(
      [x, y, z],
      rnd() * 6.283,
      -0.3 + 1.6 * rnd(),
      0.03 + 0.4 * rnd(),
      s,
      16 / 9,
      0.9,
      world.water,
    );
    worst = Math.min(worst, s.field(c.eye[0], c.eye[1], c.eye[2]));
    wet = Math.min(wet, c.eye[1] - world.water);
    const p = LFR.project(c, [x, y, z]);
    offCentre = Math.max(offCentre, Math.abs(p.x - 0.5), Math.abs(p.y - 0.5));
  }
  /* and with the target lying on the ground itself, or just under it */
  let worstOn = Infinity,
    shortest = Infinity;
  for (let i = 0; i < 200; i++) {
    const x = 0.05 + 0.9 * rnd(),
      z = 0.05 + 0.9 * rnd(),
      y = s.groundY(x, z) - (i % 2 ? 0.002 : 0),
      d = 0.05 + 0.3 * rnd();
    const c = LFR.followCam([x, y, z], rnd() * 6.283, 0.5 + 0.6 * rnd(), d, s, 16 / 9, 0.9);
    worstOn = Math.min(worstOn, s.field(c.eye[0], c.eye[1], c.eye[2]));
    shortest = Math.min(shortest, c.dist / d);
  }
  check(
    'followCam with its target on the ground still stands clear of it',
    worstOn >= 0.0039,
    'lowest field() at the eye over 200 cameras: ' +
      worstOn.toFixed(5) +
      '; shortest boom ' +
      (shortest * 100).toFixed(0) +
      '% of the one asked for',
  );
  check(
    'followCam never ends up inside the ground',
    worst >= 0.0039,
    'lowest field() at the eye over 400 cameras: ' + worst.toFixed(5),
  );
  check('followCam stays above the water it is given', wet >= 0.0039, 'lowest eye is ' + wet.toFixed(5) + ' above it');
  check(
    'followCam keeps the target at the middle of the screen',
    offCentre < 1e-9,
    'worst ' + offCentre.toExponential(2),
  );
  const c = LFR.followCam([0.5, 0.3, 0.5], Math.PI / 2, 0.3, 0.2, null, 2, 0.9);
  check(
    'looking north, east is on the right and up is up',
    LFR.project(c, [0.55, 0.3, 0.5]).x > 0.5 && LFR.project(c, [0.5, 0.33, 0.5]).y < 0.5 && c.eye[2] < 0.5,
    'eye ' + JSON.stringify(c.eye.map((v) => +v.toFixed(3))) + ', r ' + JSON.stringify(c.r.map((v) => +v.toFixed(3))),
  );
  check(
    'a camera has eye, f, r, u, tanf, aspect and a 16-number vp',
    ['eye', 'f', 'r', 'u'].every((k) => c[k].length === 3) &&
      near(c.tanf, Math.tan(0.45), 1e-12) &&
      c.aspect === 2 &&
      c.vp instanceof Float32Array &&
      c.vp.length === 16,
  );
  let worstRay = 0,
    worstVp = 0;
  for (let i = 0; i < 100; i++) {
    const sx = rnd(),
      sy = rnd(),
      ray = LFR.pickRay(c, sx, sy),
      k = 0.05 + rnd(),
      pt = [ray.o[0] + ray.d[0] * k, ray.o[1] + ray.d[1] * k, ray.o[2] + ray.d[2] * k],
      p = LFR.project(c, pt);
    worstRay = Math.max(
      worstRay,
      Math.abs(p.x - sx),
      Math.abs(p.y - sy),
      Math.abs(Math.hypot(ray.d[0], ray.d[1], ray.d[2]) - 1),
    );
    const v = c.vp,
      cw = v[3] * pt[0] + v[7] * pt[1] + v[11] * pt[2] + v[15],
      cx = (v[0] * pt[0] + v[4] * pt[1] + v[8] * pt[2] + v[12]) / cw,
      cy = (v[1] * pt[0] + v[5] * pt[1] + v[9] * pt[2] + v[13]) / cw;
    worstVp = Math.max(worstVp, Math.abs(cx * 0.5 + 0.5 - sx), Math.abs(0.5 - cy * 0.5 - sy));
  }
  check('pickRay and project undo each other', worstRay < 1e-9, 'worst ' + worstRay.toExponential(2));
  check('the vp matrix agrees with project', worstVp < 1e-5, 'worst ' + worstVp.toExponential(2));
  check(
    'project marks a point behind the eye',
    LFR.project(c, [0.5, 0.3, -2]).behind === true && LFR.project(c, [0.5, 0.3, 0.5]).behind === false,
  );

  const out = new Float32Array(LFR.MAX_PRIMS * LFR.PRIM_FLOATS);
  let lowWorst = 0,
    tallest = 0,
    ok8 = true;
  for (let i = 0; i < 60; i++) {
    const pos = [rnd(), rnd() * 0.2, rnd()],
      next = LFR.figure(out, 3, pos, rnd() * 6.283, 0.018, [0.9, 0.4, 0.2], {
        phase: rnd() * 6.283,
        stride: rnd(),
        crouch: i % 4 === 0 ? rnd() : 0,
        armUp: rnd(),
      });
    ok8 = ok8 && next === 3 + LFR.FIGURE_PRIMS;
    let lo = Infinity,
      hi = -Infinity;
    for (let k = 3; k < next; k++) {
      const o = k * 12;
      lo = Math.min(lo, out[o + 1] - out[o + 3], out[o + 5] - out[o + 3]);
      hi = Math.max(hi, out[o + 1] + out[o + 3], out[o + 5] + out[o + 3]);
    }
    lowWorst = Math.max(lowWorst, Math.abs(lo - pos[1]));
    tallest = Math.max(tallest, hi - pos[1]);
  }
  check('figure writes 8 primitives and returns the next free one', ok8 && LFR.FIGURE_PRIMS === 8);
  check(
    "a figure's lowest foot rests on pos.y, whatever the pose",
    lowWorst < 1e-6,
    'worst ' + lowWorst.toExponential(2),
  );
  check(
    'a figure of scale 0.018 is about 0.018 tall',
    tallest > 0.0165 && tallest < 0.0195,
    'tallest of 60 poses ' + tallest.toFixed(4),
  );
  check(
    'figure, sphere and capsule write nothing when the array is full',
    LFR.figure(out, LFR.MAX_PRIMS - 7, [0, 0, 0], 0, 0.018, [1, 1, 1]) === LFR.MAX_PRIMS - 7 &&
      LFR.sphere(out, LFR.MAX_PRIMS, 0, 0, 0, 1, [1, 1, 1]) === LFR.MAX_PRIMS &&
      LFR.capsule(out, LFR.MAX_PRIMS, 0, 0, 0, 1, 1, 1, 1, [1, 1, 1]) === LFR.MAX_PRIMS,
  );
  const one = new Float32Array(24);
  LFR.sphere(one, 0, 1, 2, 3, 0.5, [0.1, 0.2, 0.3], 2.5);
  LFR.capsule(one, 1, 1, 2, 3, 4, 5, 6, 0.5, [0.1, 0.2, 0.3], 0.25);
  check(
    'a primitive is 12 floats: a, radius, b, kind, colour, flags',
    one[3] === 0.5 &&
      one[7] === 0 &&
      one[11] === 2.5 &&
      one[12 + 4] === 4 &&
      one[12 + 7] === 1 &&
      near(one[12 + 11], 0.25, 1e-7) &&
      LFR.PRIM_FLOATS === 12 &&
      LFR.MAX_PRIMS === 96 &&
      LFR.MAX_DECALS === 32,
  );
}

/* ---- house rules ---- */
{
  const strip = (f) => fs.readFileSync(path.join(GAME, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  check(
    'no Math.random in land.js, render.js or the demo',
    !/Math\.random/.test(strip('land.js') + strip('render.js') + strip('render-demo.js')),
  );
  check(
    'land.js and render.js load without a DOM',
    typeof globalThis.window === 'undefined' && !!TL.DeepSet && typeof LFR.Renderer === 'function',
  );
  const s1 = fresh(),
    s2 = fresh();
  cast(s1, 'blast', 0.3, 0.3, 0.05, 0.5, [0, -1, 0]);
  cast(s2, 'blast', 0.3, 0.3, 0.05, 0.5, [0, -1, 0]);
  check(
    'the land is the same land twice',
    s1.groundY(0.31, 0.3) === s2.groundY(0.31, 0.3) && s1.field(0.3, 0.05, 0.31) === s2.field(0.3, 0.05, 0.31),
  );
}

console.log(failed ? failed + ' check(s) FAILED' : 'all land checks passed');
process.exit(failed ? 1 : 0);
