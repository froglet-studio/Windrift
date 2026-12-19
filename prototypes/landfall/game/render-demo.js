/* Landfall renderer demo: everything render.js draws, in one scene. Browser only.
   A pilot jogs a loop over the land, creatures stand about, spells reshape the ground over the first twenty
   seconds, the water rises, and the camera takes three shots in turn: low behind the pilot, a middle orbit, high.
   Nothing here is random: the scene is a function of the seed and the time, so ?still=N is the same picture every
   time. The page reports through window.__lf = { done, error, ms, ... } for checks/render-shot.js. */
(function () {
  'use strict';
  const q = new URLSearchParams(location.search);
  const num = (k, d) => (q.has(k) && q.get(k) !== '' && isFinite(+q.get(k)) ? +q.get(k) : d);
  const still = q.has('still') ? num('still', 0) : null,
    fixedScale = q.has('scale') ? num('scale', 1) : null;
  const canvas = document.getElementById('c'),
    hud = document.getElementById('hud');
  const report = (window.__lf = { done: false, error: null });
  const fail = (e) => {
    report.error = String((e && e.message) || e);
    report.done = true;
    hud.textContent = 'Could not start: ' + report.error;
    console.error('render-demo: ' + report.error);
  };

  let R;
  try {
    R = LFR.Renderer(canvas, { half: num('half', 0) === 1, steps: num('steps', 0) });
  } catch (e) {
    fail(e);
    return;
  }
  if (!R) {
    fail('WebGL 2 is not available in this browser');
    return;
  }

  const TAU = Math.PI * 2,
    world = TL.makeWorld(num('seed', 11)),
    set = new TL.DeepSet(world);
  R.setWorld(world);
  const lookName = q.get('look') || 'dusk',
    look = LFR.LOOKS[lookName] || LFR.LOOKS.dusk;
  const stress = num('stress', 0) === 1; /* ?stress=1 fills every list to its cap */
  const hash = (n) => {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
  };

  /* ---- the stage: the flattest dry ring of land that has some water in sight ---- */
  const H0 = (x, z) => TL.bilinear(world.H0, x, z),
    LOOP = 0.06;
  let stage = { x: 0.5, z: 0.5 },
    bestScore = Infinity;
  for (let gz = 0.2; gz <= 0.8001; gz += 0.025)
    for (let gx = 0.2; gx <= 0.8001; gx += 0.025) {
      let lo = 1,
        hi = 0,
        wet = 0;
      for (let a = 0; a < 24; a++) {
        const h = H0(gx + LOOP * Math.cos((a * TAU) / 24), gz + LOOP * Math.sin((a * TAU) / 24));
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
        if (H0(gx + 0.16 * Math.cos((a * TAU) / 24), gz + 0.16 * Math.sin((a * TAU) / 24)) < world.water) wet++;
      }
      if (lo < world.water + 0.008) continue;
      const score = hi - lo + 0.004 * Math.abs(wet - 7);
      if (score < bestScore) {
        bestScore = score;
        stage = { x: gx, z: gz };
      }
    }
  const at = (ang, rad) => [stage.x + rad * Math.cos(ang), stage.z + rad * Math.sin(ang)];

  /* ---- spells, cast as the clock passes them: [time, spell, angle, radius from the stage, r, p, material, heading, dip] ---- */
  const S = TL.SPELL_IX,
    CASTS = [
      [1.5, S.blast, 0.7, 0.105, 0.03, 0.6, 0, 0.7, -1.2],
      [4.0, S.raise, 2.6, 0.11, 0.036, 0.7, 0, 0, -1.5],
      [6.5, S.rift, 4.4, 0.02, 0.04, 0.6, 0, 0.4, -0.6],
      [9.0, S.bore, 2.6, 0.06, 0.016, 0.55, 0, 2.6, 0.12],
      [11.0, S.quake, 0, 0, 0.06, 0.5, 2, 0, -1.5],
      [13.0, S.shatter, 3.5, 0.12, 0.05, 0.6, 0, 0, -1.5],
      [15.0, S.blast, 1.57, LOOP, 0.012, 1.0, 1, 1.57, -1.5],
      [17.0, S.shove, 5.5, 0.11, 0.04, 0.7, 2, 5.5, -0.3],
    ];
  let nCast = 0;
  const bursts = [];
  function castUpTo(t) {
    while (nCast < CASTS.length && CASTS[nCast][0] <= t) {
      const c = CASTS[nCast++],
        p = at(c[2], c[3]),
        cd = Math.cos(c[8]);
      set.frame(c[0]);
      const h = set.groundY(p[0], p[1]);
      set.cast(
        {
          s: c[1],
          m: c[6],
          x: p[0],
          y: p[1],
          h,
          dx: Math.cos(c[7]) * cd,
          dy: Math.sin(c[8]),
          dz: Math.sin(c[7]) * cd,
          r: c[4],
          p: c[5],
          tick: nCast,
        },
        c[0],
      );
      bursts.push({ t: c[0], x: p[0], y: h, z: p[1], r: c[4], col: TL.SPELLS[c[1]].col });
    }
  }

  /* ---- actors ---- */
  const prims = new Float32Array(LFR.MAX_PRIMS * LFR.PRIM_FLOATS),
    sprites = new Float32Array(LFR.MAX_PARTICLES * 8);
  const mem = {}; /* each actor's last height: the hint that keeps it on its own floor */
  const ground = (key, x, z) => (mem[key] = set.groundY(x, z, mem[key]));
  const PILOT = [0.93, 0.47, 0.2],
    JOG = 0.04;
  function pilotAt(t) {
    const a = (t * JOG) / LOOP,
      p = at(a, LOOP);
    return { x: p[0], z: p[1], y: ground('pilot', p[0], p[1]), yaw: a + Math.PI / 2, phase: (TAU * t * JOG) / 0.026 };
  }
  /* a six-legged crawler, 3 m long */
  function crawler(i, t) {
    const a = 2.2 - (t * 0.022) / 0.095,
      p = at(a, 0.095),
      yaw = a - Math.PI / 2,
      c = Math.cos(yaw),
      s = Math.sin(yaw),
      y = ground('crawler', p[0], p[1]);
    const col = [0.36, 0.2, 0.42],
      leg = [0.2, 0.11, 0.26],
      L = 0.011,
      hgt = 0.0085;
    i = LFR.capsule(
      prims,
      i,
      p[0] - c * L,
      y + hgt,
      p[1] - s * L,
      p[0] + c * L,
      y + hgt + 0.001,
      p[1] + s * L,
      0.006,
      col,
      0,
    );
    i = LFR.sphere(
      prims,
      i,
      p[0] + c * (L + 0.006),
      y + hgt + 0.002,
      p[1] + s * (L + 0.006),
      0.0045,
      [0.86, 0.36, 0.3],
      0.3,
    );
    for (let k = 0; k < 6; k++) {
      const side = k < 3 ? 1 : -1,
        along = ((k % 3) - 1) * 0.009,
        sw = Math.sin(t * 9 + k * 2.1) * 0.004;
      const hx = p[0] + c * along + s * side * 0.004,
        hz = p[1] + s * along - c * side * 0.004;
      const fx = p[0] + c * (along + sw) + s * side * 0.014,
        fz = p[1] + s * (along + sw) - c * side * 0.014;
      i = LFR.capsule(prims, i, hx, y + hgt, hz, fx, set.groundY(fx, fz, y) + 0.0012, fz, 0.0014, leg, 0);
    }
    return i;
  }
  /* a hulk, 8 m tall: the biggest foe a mission fields */
  function hulk(i, t) {
    const p = at(3.9, 0.125),
      y = ground('hulk', p[0], p[1]),
      yaw = 3.9 + Math.PI + 0.3 * Math.sin(t * 0.4),
      c = Math.cos(yaw),
      s = Math.sin(yaw);
    const col = [0.3, 0.34, 0.5],
      pale = [0.56, 0.6, 0.74],
      br = 0.004 * Math.sin(t * 1.3);
    const P = (f, d) => [p[0] + c * f + s * d, p[1] + s * f - c * d];
    for (const side of [1, -1]) {
      const a = P(0, side * 0.013),
        b = P(0.002, side * 0.016);
      i = LFR.capsule(prims, i, a[0], y + 0.034, a[1], b[0], y + 0.008, b[1], 0.008, col, 0);
    }
    i = LFR.capsule(prims, i, p[0], y + 0.036, p[1], p[0] + c * 0.004, y + 0.052 + br, p[1] + s * 0.004, 0.019, col, 0);
    const hd = P(0.012, 0);
    i = LFR.sphere(prims, i, hd[0], y + 0.073 + br, hd[1], 0.008, pale, 0);
    for (const side of [1, -1]) {
      const sh = P(0.004, side * 0.026),
        sw = 0.5 * Math.sin(t * 0.9 + side),
        el = P(0.004 + 0.018 * Math.sin(sw), side * 0.034);
      i = LFR.sphere(prims, i, sh[0], y + 0.06 + br, sh[1], 0.011, pale, 0);
      i = LFR.capsule(prims, i, sh[0], y + 0.058 + br, sh[1], el[0], y + 0.026, el[1], 0.0075, col, 0);
    }
    return i;
  }
  /* a drifter: a glowing core with motes about it, hovering. flags 2 makes the whole thing a ghost. */
  function drifter(i, t, key, ang, rad, col, flags) {
    const p = at(ang, rad),
      y = ground(key, p[0], p[1]) + 0.024 + 0.004 * Math.sin(t * 1.7 + ang);
    i = LFR.sphere(prims, i, p[0], y, p[1], 0.0085, col, 0.75 + flags);
    for (let k = 0; k < 4; k++) {
      const a = t * 1.6 + (k * TAU) / 4,
        b = 0.6 * Math.sin(t * 0.9 + k);
      i = LFR.sphere(
        prims,
        i,
        p[0] + 0.016 * Math.cos(a),
        y + 0.016 * b * 0.5,
        p[1] + 0.016 * Math.sin(a),
        0.003,
        [0.5 + 0.5 * col[0], 0.5 + 0.5 * col[1], 0.5 + 0.5 * col[2]],
        0.4 + flags,
      );
    }
    return { i, x: p[0], y, z: p[1] };
  }
  /* a serpent: a chain of spheres that follows the ground */
  function serpent(i, t) {
    const col = [0.24, 0.5, 0.44];
    for (let k = 0; k < 10; k++) {
      const a = 5.1 + t * 0.2 - k * 0.062,
        rad = 0.15 + 0.012 * Math.sin(a * 9 + t * 2),
        p = at(a, rad),
        r = 0.0055 * (1 - k * 0.07);
      i = LFR.sphere(
        prims,
        i,
        p[0],
        ground('snake' + k, p[0], p[1]) + r * 0.8 + (k === 0 ? 0.003 : 0),
        p[1],
        r,
        k === 0 ? [0.85, 0.72, 0.3] : col,
        0,
      );
    }
    return i;
  }
  /* mites: the smallest foes, 1 m */
  function mites(i, t) {
    for (let k = 0; k < 5; k++) {
      const a = 0.3 + k * 0.33 + 0.1 * Math.sin(t * 0.7 + k),
        p = at(a, 0.028 + 0.008 * Math.sin(t * 1.1 + k * 2)),
        hop = Math.abs(Math.sin(t * 5 + k * 1.3)) * 0.004;
      i = LFR.sphere(prims, i, p[0], ground('mite' + k, p[0], p[1]) + 0.004 + hop, p[1], 0.004, [0.8, 0.3, 0.42], 0);
      i = LFR.sphere(prims, i, p[0], mem['mite' + k] + 0.0085 + hop, p[1], 0.0022, [0.95, 0.8, 0.6], 0.2);
    }
    return i;
  }

  /* ---- one frame of the scene at time t ---- */
  let cam = null,
    nPrims = 0,
    nSprites = 0,
    decals = [],
    water = world.water;
  function scene(t) {
    castUpTo(t);
    if (set.frame(t) || !set.packed) {
      set.pack();
      R.setLand(set);
    }
    water = world.water + Math.min(0.012, t * 0.0004);

    const pl = pilotAt(t);
    let i = LFR.figure(prims, 0, [pl.x, pl.y, pl.z], pl.yaw, 0.018, PILOT, { phase: pl.phase, stride: 0.9 });
    i = crawler(i, t);
    i = hulk(i, t);
    const d1 = drifter(i, t, 'drift1', 1.2, 0.075, [1.0, 0.72, 0.3], 0);
    i = d1.i;
    const d2 = drifter(i, t, 'drift2', 5.0, 0.045, [0.55, 0.8, 1.0], 2);
    i = d2.i;
    i = serpent(i, t);
    i = mites(i, t);
    /* a second pilot, Hidden, casting */
    const gp = at(4.6, 0.085),
      gy = ground('ghost', gp[0], gp[1]);
    i = LFR.figure(prims, i, [gp[0], gy, gp[1]], 4.6 + Math.PI, 0.018, [0.35, 0.75, 0.85], {
      flags: 2,
      armUp: 0.5 + 0.5 * Math.sin(t * 1.2),
      crouch: 0.2,
    });
    if (stress)
      for (let k = 0; i < LFR.MAX_PRIMS; k++) {
        /* fill the list: posts and balls on a spiral */
        const p = at(k * 0.7, 0.03 + k * 0.0035),
          y = ground('post' + k, p[0], p[1]),
          col = [0.5 + 0.4 * hash(k), 0.5 + 0.4 * hash(k + 9), 0.6];
        i =
          k % 2
            ? LFR.sphere(prims, i, p[0], y + 0.004, p[1], 0.004, col, 0)
            : LFR.capsule(prims, i, p[0], y, p[1], p[0], y + 0.012, p[1], 0.002, col, 0);
      }
    nPrims = Math.min(i, num('prims', i));

    /* every kind of decal */
    const D = LFR.DECAL,
      hk = at(3.9, 0.125),
      tg = at(3.9, 0.045),
      b0 = at(0.2, 0.09),
      b1 = at(1.0, 0.13),
      c0 = at(5.6, 0.04),
      c1 = at(5.9, 0.12),
      f0 = at(2.0, 0.1);
    decals = [
      { type: D.RING, x: pl.x, z: pl.z, r: 0.012, w: 0.0016, col: [1.0, 0.86, 0.55], a: 0.85 },
      { type: D.DISC, x: tg[0], z: tg[1], r: 0.026, w: 0.002, col: [1.0, 0.28, 0.22], a: 0.8, pulse: true },
      { type: D.FILL, x: f0[0], z: f0[1], r: 0.022, w: 0.0018, t: (t / 3) % 1, col: [1.0, 0.62, 0.2], a: 0.85 },
      { type: D.BAND, x: b0[0], z: b0[1], x2: b1[0], z2: b1[1], w: 0.012, col: [0.95, 0.35, 0.6], a: 0.8 },
      { type: D.ARROW, x: hk[0], z: hk[1], x2: tg[0], z2: tg[1], w: 0.012, col: [1.0, 0.4, 0.25], a: 0.8 },
      { type: D.CHEVRON, x: c0[0], z: c0[1], x2: c1[0], z2: c1[1], w: 0.014, col: [0.45, 0.92, 0.86], a: 0.85 },
      { type: D.RING, x: d2.x, z: d2.z, r: 0.02, w: 0.0012, col: [0.55, 0.8, 1.0], a: 0.6, pulse: true },
    ];

    if (stress)
      while (decals.length < LFR.MAX_DECALS) {
        const k = decals.length,
          p = at(k * 0.9, 0.04 + 0.004 * k);
        decals.push({
          type: k % 6,
          x: p[0],
          z: p[1],
          x2: p[0] + 0.02,
          z2: p[1] + 0.012,
          r: 0.008,
          w: k % 6 > 2 ? 0.006 : 0.0015,
          t: 0.5,
          col: [0.6 + 0.4 * hash(k), 0.9, 0.5 + 0.5 * hash(k + 3)],
          a: 0.8,
          pulse: k % 2 === 0,
        });
      }

    /* sprites: motes rising from the lit drifter, and a burst of sparks at each cast */
    let n = 0;
    const put = (x, y, z, size, col, a) => {
      if (n >= LFR.MAX_PARTICLES) return;
      const k = n++ * 8;
      sprites[k] = x;
      sprites[k + 1] = y;
      sprites[k + 2] = z;
      sprites[k + 3] = size;
      sprites[k + 4] = col[0];
      sprites[k + 5] = col[1];
      sprites[k + 6] = col[2];
      sprites[k + 7] = a;
    };
    for (let k = 0; k < 40; k++) {
      const life = (t * 0.45 + hash(k)) % 1,
        a = hash(k + 50) * TAU,
        rr = 0.004 + 0.012 * hash(k + 90) * life;
      put(
        d1.x + rr * Math.cos(a),
        d1.y + life * 0.035,
        d1.z + rr * Math.sin(a),
        0.004 * (1 - life),
        [1.0, 0.7, 0.3],
        0.55 * (1 - life),
      );
    }
    for (const b of bursts) {
      const age = t - b.t;
      if (age < 0 || age > 1.4) continue;
      for (let k = 0; k < 60; k++) {
        const a = hash(k + b.t * 7) * TAU,
          up = 0.05 + 0.1 * hash(k + 200 + b.t),
          out = (0.4 + hash(k + 400)) * b.r * 1.6;
        put(
          b.x + Math.cos(a) * out * age,
          b.y + up * age - 0.09 * age * age,
          b.z + Math.sin(a) * out * age,
          0.005 * (1 - age / 1.4),
          b.col,
          0.9 * (1 - age / 1.4),
        );
      }
    }
    if (stress)
      for (let k = 0; n < LFR.MAX_PARTICLES; k++)
        put(
          stage.x + (hash(k) - 0.5) * 0.3,
          pl.y + hash(k + 0.5) * 0.08,
          stage.z + (hash(k + 0.25) - 0.5) * 0.3,
          0.002,
          [0.5, 0.6, 0.9],
          0.5,
        );
    nSprites = n;

    /* three shots, eight seconds each: low behind the pilot, a middle orbit, a high one */
    const shot = Math.floor(t / 8) % 3,
      aspect = canvas.width / Math.max(1, canvas.height);
    let yaw = [pl.yaw - 0.35, 0.9 + t * 0.12, 2.2 + t * 0.08][shot],
      pitch = [0.1, 0.36, 0.78][shot],
      dist = [0.085, 0.17, 0.34][shot];
    yaw = num('yaw', yaw);
    pitch = num('pitch', pitch);
    dist = num('dist', dist);
    cam = LFR.followCam([pl.x, pl.y + 0.014, pl.z], yaw, pitch, dist, set, aspect, num('fov', 0.9), water);
    return {
      cam,
      time: t,
      water,
      look,
      prims,
      nPrims,
      decals,
      particles: sprites,
      nParticles: nSprites,
      scale: 1,
      shadows: num('shadows', 1) !== 0,
    };
  }

  /* ---- still: one frame at a fixed time, timed, then reported ---- */
  if (still !== null) {
    try {
      R.resize();
      const f = scene(still);
      f.scale = fixedScale === null ? 1 : fixedScale;
      if (!R.draw(f)) throw new Error('draw returned false');
      R.finish(); /* the first frame pays for compiling; time the second */
      const t0 = performance.now();
      R.draw(f);
      const px = R.readPixels(),
        ms = performance.now() - t0;
      let black = 0,
        sum = 0,
        lo = 255,
        hi = 0;
      for (let k = 0; k < px.length; k += 4) {
        const v = px[k] + px[k + 1] + px[k + 2];
        if (v === 0) black++;
        sum += v;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const pp = LFR.project(f.cam, [f.cam.eye[0] + f.cam.f[0], f.cam.eye[1] + f.cam.f[1], f.cam.eye[2] + f.cam.f[2]]);
      Object.assign(report, {
        ms,
        gpu: R.gpuName(),
        floatLinear: R.floatLinear,
        width: canvas.width,
        height: canvas.height,
        scale: f.scale,
        nPrims,
        nDecals: decals.length,
        nSprites,
        sources: set.ops.length,
        black,
        mean: sum / (px.length / 4) / 3,
        lo: lo / 3,
        hi: hi / 3,
        eye: f.cam.eye,
        centre: [pp.x, pp.y],
        done: true,
      });
      hud.textContent = ms.toFixed(0) + ' ms  still ' + still + ' s';
    } catch (e) {
      fail(e);
    }
    return;
  }

  /* ---- live: the clock runs, and the buffer shrinks until a frame fits ---- */
  let scale = fixedScale === null ? 0.7 : fixedScale,
    slow = 0,
    last = performance.now(),
    ema = 16,
    t0 = last,
    frames = 0;
  function frame(now) {
    if (report.error) return;
    requestAnimationFrame(frame);
    const dt = now - last;
    last = now;
    ema += (dt - ema) * 0.1;
    if (fixedScale === null) {
      if (dt > 30) {
        if (++slow > 2) {
          scale = Math.max(0.3, scale * 0.86);
          slow = 0;
        }
      } else {
        slow = 0;
        if (dt < 19) scale = Math.min(1, scale * 1.03);
      }
    }
    try {
      R.resize();
      const f = scene((now - t0) / 1000);
      f.scale = scale;
      if (scale <= 0.4) f.shadows = false;
      if (!R.draw(f)) throw new Error('draw returned false');
    } catch (e) {
      fail(e);
      return;
    }
    if (++frames % 10 === 0)
      hud.textContent =
        ema.toFixed(1) +
        ' ms a frame   scale ' +
        scale.toFixed(2) +
        '   ' +
        Math.round(canvas.width * scale) +
        ' x ' +
        Math.round(canvas.height * scale) +
        '\n' +
        nPrims +
        ' primitives   ' +
        decals.length +
        ' decals   ' +
        nSprites +
        ' sprites   ' +
        set.ops.length +
        ' sources\n' +
        R.gpuName();
  }
  requestAnimationFrame(frame);
})();
