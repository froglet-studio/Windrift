/* Landfall's land: the deep-field terrain engine. Global TL.

   WHERE IT CAME FROM. A copy of the Landforge prototype's core.js (the "deep field" terrain exhibit: four 2D
   dictionaries of terrain primitives, and a fifth, DeepSet, that keeps the land as the zero surface of a 3D field).
   The game uses makeWorld, DeepSet and the 13-byte cast; the 2D sets are carried along untouched and unused.

   WHAT CHANGED from that file, and nothing else:
   1. R_MIN, the smallest spell radius on the wire, is 0.012 (was 0.03), so a spell can be pilot-sized. The cast is
      still 13 bytes: the radius byte now covers 0.012..0.2 in steps of 0.00074 (was 0.00067).
   2. TL also exports encodeIntent3, decodeIntent3, H_LO, H_SPAN and CARVE.
   3. DeepSet has three new methods, all read-only: topY(x, z), groundY(x, z, yHint) and normal(x, y, z).

   No DOM here, so the same file runs under Node for checks. Everything is deterministic for a seed. */
(function (g) {
  'use strict';
  const N = 256, N2 = N * N, MASK = N - 1, TAU = Math.PI * 2, NB = 6;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

  /* ------------------------------------------------------------------ FFT */
  const COS = new Float64Array(N / 2), SIN = new Float64Array(N / 2), REV = new Uint16Array(N);
  for (let i = 0; i < N / 2; i++) { COS[i] = Math.cos(TAU * i / N); SIN[i] = Math.sin(TAU * i / N); }
  for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < 8; b++) if (i & (1 << b)) r |= 1 << (7 - b); REV[i] = r; }
  const LR = new Float64Array(N), LI = new Float64Array(N);
  function fftLine(inv) {
    for (let i = 0; i < N; i++) {
      const j = REV[i];
      if (j > i) { let t = LR[i]; LR[i] = LR[j]; LR[j] = t; t = LI[i]; LI[i] = LI[j]; LI[j] = t; }
    }
    for (let len = 2; len <= N; len <<= 1) {
      const half = len >> 1, step = N / len;
      for (let i = 0; i < N; i += len) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = COS[k], wi = inv ? SIN[k] : -SIN[k];
          const a = i + j, b = a + half;
          const xr = LR[b] * wr - LI[b] * wi, xi = LR[b] * wi + LI[b] * wr;
          LR[b] = LR[a] - xr; LI[b] = LI[a] - xi; LR[a] += xr; LI[a] += xi;
        }
      }
    }
  }
  function fft2(re, im, inv) {
    for (let y = 0; y < N; y++) {
      const o = y * N;
      for (let x = 0; x < N; x++) { LR[x] = re[o + x]; LI[x] = im[o + x]; }
      fftLine(inv);
      for (let x = 0; x < N; x++) { re[o + x] = LR[x]; im[o + x] = LI[x]; }
    }
    for (let x = 0; x < N; x++) {
      for (let y = 0; y < N; y++) { LR[y] = re[y * N + x]; LI[y] = im[y * N + x]; }
      fftLine(inv);
      for (let y = 0; y < N; y++) { re[y * N + x] = LR[y]; im[y * N + x] = LI[y]; }
    }
    if (inv) { const s = 1 / N2; for (let i = 0; i < N2; i++) { re[i] *= s; im[i] *= s; } }
  }
  /* The independent half of a real signal's spectrum: its position in this list is what goes on the wire. */
  const FH = [], FW = [];
  for (let ky = 0; ky <= N / 2; ky++) {
    const edge = ky === 0 || ky === N / 2;
    const kxMax = edge ? N / 2 : N - 1;
    for (let kx = 0; kx <= kxMax; kx++) {
      FH.push(ky * N + kx);
      FW.push(edge && (kx === 0 || kx === N / 2) ? 1 : 2);
    }
  }
  const mirror = (k) => (((N - (k >> 8)) & MASK) << 8) | ((N - (k & MASK)) & MASK);

  /* -------------------------------------------- CDF 9/7 wavelets, periodic */
  const WL = 6;
  const WA = -1.586134342059924, WB = -0.052980118572961, WG = 0.882911075530934, WD = 0.443506852043971, WK = 1.1496043988602418;
  const WX = new Float64Array(N), WT = new Float64Array(N);
  function w97f(n) {
    const x = WX, t = WT; let i;
    for (i = 1; i < n; i += 2) x[i] += WA * (x[i - 1] + x[(i + 1) % n]);
    for (i = 0; i < n; i += 2) x[i] += WB * (x[(i - 1 + n) % n] + x[i + 1]);
    for (i = 1; i < n; i += 2) x[i] += WG * (x[i - 1] + x[(i + 1) % n]);
    for (i = 0; i < n; i += 2) x[i] += WD * (x[(i - 1 + n) % n] + x[i + 1]);
    const h = n >> 1;
    for (i = 0; i < h; i++) { t[i] = x[2 * i] * WK; t[h + i] = x[2 * i + 1] / WK; }
    for (i = 0; i < n; i++) x[i] = t[i];
  }
  function w97i(n) {
    const x = WX, t = WT, h = n >> 1; let i;
    for (i = 0; i < h; i++) { t[2 * i] = x[i] / WK; t[2 * i + 1] = x[h + i] * WK; }
    for (i = 0; i < n; i++) x[i] = t[i];
    for (i = 0; i < n; i += 2) x[i] -= WD * (x[(i - 1 + n) % n] + x[i + 1]);
    for (i = 1; i < n; i += 2) x[i] -= WG * (x[i - 1] + x[(i + 1) % n]);
    for (i = 0; i < n; i += 2) x[i] -= WB * (x[(i - 1 + n) % n] + x[i + 1]);
    for (i = 1; i < n; i += 2) x[i] -= WA * (x[i - 1] + x[(i + 1) % n]);
  }
  function wave2f(a) {
    for (let l = 0; l < WL; l++) {
      const n = N >> l;
      for (let y = 0; y < n; y++) { const o = y * N; for (let x = 0; x < n; x++) WX[x] = a[o + x]; w97f(n); for (let x = 0; x < n; x++) a[o + x] = WX[x]; }
      for (let x = 0; x < n; x++) { for (let y = 0; y < n; y++) WX[y] = a[y * N + x]; w97f(n); for (let y = 0; y < n; y++) a[y * N + x] = WX[y]; }
    }
    return a;
  }
  function wave2i(a) {
    for (let l = WL - 1; l >= 0; l--) {
      const n = N >> l;
      for (let x = 0; x < n; x++) { for (let y = 0; y < n; y++) WX[y] = a[y * N + x]; w97i(n); for (let y = 0; y < n; y++) a[y * N + x] = WX[y]; }
      for (let y = 0; y < n; y++) { const o = y * N; for (let x = 0; x < n; x++) WX[x] = a[o + x]; w97i(n); for (let x = 0; x < n; x++) a[o + x] = WX[x]; }
    }
    return a;
  }

  /* ------------------------------------------------------- the landscape */
  function hash2(ix, iy, s) {
    let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(s, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function pnoise(x, y, per, s) {
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const gr = (ix, iy, dx, dy) => {
      const a = hash2(((ix % per) + per) % per, ((iy % per) + per) % per, s) * TAU;
      return Math.cos(a) * dx + Math.sin(a) * dy;
    };
    const a = gr(x0, y0, fx, fy), b = gr(x0 + 1, y0, fx - 1, fy), c = gr(x0, y0 + 1, fx, fy - 1), d = gr(x0 + 1, y0 + 1, fx - 1, fy - 1);
    const top = a + (b - a) * u, bot = c + (d - c) * u;
    return (top + (bot - top) * v) * 1.5;
  }
  function makeTerrain(seed) {
    const H = new Float32Array(N2);
    let lo = Infinity, hi = -Infinity;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N;
      const wx = u + 0.045 * pnoise(u * 3, v * 3, 3, seed + 11), wy = v + 0.045 * pnoise(u * 3, v * 3, 3, seed + 12);
      const low = 0.6 * pnoise(u * 2, v * 2, 2, seed + 1) + 0.4 * pnoise(wx * 4, wy * 4, 4, seed + 2);
      let amp = 1, sum = 0, norm = 0, prev = 1;
      for (let o = 0; o < 5; o++) {
        const f = 4 << o;
        let n = 1 - Math.abs(pnoise(wx * f, wy * f, f, seed + 20 + o));
        n *= n; sum += n * amp * prev; norm += amp; prev = clamp(n * 1.5, 0, 1); amp *= 0.5;
      }
      const ridged = sum / norm;
      const cx = u - 0.5, cy = v - 0.5;
      const hill = Math.exp(-(cx * cx + cy * cy) / (2 * 0.12 * 0.12));
      const m = clamp(0.45 + 0.55 * low + 0.6 * hill, 0, 1.3);
      const h = 0.05 * low + 0.17 * ridged * m * m + 0.075 * hill;
      H[y * N + x] = h; if (h < lo) lo = h; if (h > hi) hi = h;
    }
    const s = 0.25 / (hi - lo);
    for (let i = 0; i < N2; i++) H[i] = (H[i] - lo) * s;
    return H;
  }
  function makeBands(H0) {
    const re = Float32Array.from(H0), im = new Float32Array(N2);
    fft2(re, im, false);
    const bands = [];
    for (let j = 0; j < NB; j++) {
      const br = new Float32Array(N2), bi = new Float32Array(N2);
      for (let ky = 0; ky < N; ky++) for (let kx = 0; kx < N; kx++) {
        const k = Math.hypot(Math.min(kx, N - kx), Math.min(ky, N - ky));
        const t = Math.min(k < 1 ? 0 : Math.log2(k), NB - 1);
        const w = Math.max(0, 1 - Math.abs(t - j));
        if (w > 0) { const i = ky * N + kx; br[i] = re[i] * w; bi[i] = im[i] * w; }
      }
      fft2(br, bi, true);
      bands.push(br);
    }
    return bands;
  }
  function makeWorld(seed) {
    const H0 = makeTerrain(seed);
    const sorted = Float32Array.from(H0).sort();
    return { seed, H0, bands: makeBands(H0), water: sorted[Math.floor(N2 * 0.2)] };
  }
  function bilinear(a, x, y) {
    const fx = clamp(x * N, 0, N - 1.001), fy = clamp(y * N, 0, N - 1.001);
    const x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0, i = y0 * N + x0;
    const p = a[i] + (a[i + 1] - a[i]) * tx, q = a[i + N] + (a[i + N + 1] - a[i + N]) * tx;
    return p + (q - p) * ty;
  }

  /* ------------------------------------------------- spells and materials */
  const SPELLS = [
    { id: 'blast', name: 'Blast', gist: 'Blow a crater. The spoil lands on the rim.', col: [1.0, 0.48, 0.22] },
    { id: 'raise', name: 'Upheave', gist: 'Pull the ground up like a sheet.', col: [0.62, 0.86, 0.5] },
    { id: 'rift', name: 'Rift', gist: 'Cut a trench along the line of the bolt.', col: [0.92, 0.36, 0.5], ang: true },
    { id: 'melt', name: 'Melt', gist: 'Soften everything fine inside the circle.', col: [1.0, 0.8, 0.4] },
    { id: 'shatter', name: 'Shatter', gist: 'Sharpen the ground into crags.', col: [0.72, 0.78, 1.0] },
    { id: 'twist', name: 'Twist', gist: 'Turn the land about the strike.', col: [0.76, 0.56, 1.0] },
    { id: 'quake', name: 'Quake', gist: 'Send a ring wave through the ground.', col: [0.45, 0.9, 0.86] },
    { id: 'shove', name: 'Shove', gist: 'Push the ground along the line of the bolt.', col: [0.98, 0.66, 0.78], ang: true },
    { id: 'bore', name: 'Bore', gist: 'Drive a tunnel along the bolt. Needs a field with depth.', col: [0.86, 0.86, 0.92], ang: true },
  ];
  const SPELL_IX = {}; SPELLS.forEach((s, i) => (SPELL_IX[s.id] = i));
  const MATS = [
    { id: 'rock', name: 'Rock', onset: 0.09, over: 0, decay: 1, freq: 0, slump: 0, slumpT: 1, eject: 0.8, waveAmp: 0.2, waveC: 0.46, waveDamp: 2.4, waveW: 0.34, packet: 0 },
    { id: 'sand', name: 'Sand', onset: 0.15, over: 0, decay: 1, freq: 0, slump: 0.16, slumpT: 1.3, eject: 1.0, waveAmp: 0.05, waveC: 0.3, waveDamp: 5.5, waveW: 0.4, packet: 0 },
    { id: 'mud', name: 'Mud', onset: 0.13, over: 0.42, decay: 2.1, freq: 10.5, slump: 0.045, slumpT: 2.4, eject: 0.95, waveAmp: 0.3, waveC: 0.2, waveDamp: 1.35, waveW: 0.42, packet: 1 },
  ];
  const onset = (m, t) => (t <= 0 ? 0 : 1 - Math.exp(-t / m.onset) + (m.over ? m.over * Math.exp(-m.decay * t) * Math.sin(m.freq * t) : 0));
  const R_MIN = 0.012, R_MAX = 0.2;       /* Landfall: was 0.03 */

  /* A cast as it crosses the wire: 9 bytes, 10 when the spell has a heading. */
  function encodeIntent(it) {
    const sp = SPELLS[it.s], n = sp.ang ? 10 : 9, b = new Uint8Array(n), dv = new DataView(b.buffer);
    b[0] = it.s | (it.m << 4);
    dv.setUint16(1, Math.round(clamp(it.x, 0, 1) * 65535), true);
    dv.setUint16(3, Math.round(clamp(it.y, 0, 1) * 65535), true);
    b[5] = Math.round(clamp((it.r - R_MIN) / (R_MAX - R_MIN), 0, 1) * 255);
    b[6] = Math.round(clamp(it.p, 0, 1) * 255);
    dv.setUint16(7, Math.round((it.tick || 0)) & 0xffff, true);
    if (sp.ang) b[9] = Math.round((((it.a % TAU) + TAU) % TAU) / TAU * 256) & 255;
    return b;
  }
  function decodeIntent(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), s = b[0] & 15;
    return {
      s, m: b[0] >> 4, x: dv.getUint16(1, true) / 65535, y: dv.getUint16(3, true) / 65535,
      r: R_MIN + (b[5] / 255) * (R_MAX - R_MIN), p: b[6] / 255, tick: dv.getUint16(7, true),
      a: SPELLS[s].ang ? (b[9] / 256) * TAU : 0,
    };
  }

  /* ---------------------------------------------------- shapes, shared */
  const SUP = { crater: 3.0, pull: 2.4, rift: 2.6, twist: 1.6, gain: 1.5, shove: 2.0 };
  const shoveReach = (r, p) => r * (0.2 + 0.45 * p);
  const NOFORM = { bore: 'A height field stores one height for each place, so it has nowhere to put a tunnel.', quake: 'A travelling wave changes thousands of wavelet coefficients every frame.' };
  const noForm = (id) => ({ mode: 'none', bytes: new Uint8Array(0), touched: 0, err: null, msEnc: 0, msApply: 0, why: NOFORM[id] });
  const craterDepth = (r, p) => r * (0.22 + 0.5 * p);
  function craterK(o, r, p, mat, slumpVar, gain) {
    const D = craterDepth(r, p), s1 = 0.42 * r * (0.42 * r), s2 = 0.72 * r * (0.72 * r);
    const v1 = s1 + 2 * slumpVar, v2 = s2 + 2 * slumpVar;
    o.a1 = -D * gain * (s1 / v1); o.i1 = 0.5 / v1;
    o.a2 = D * mat.eject * (s1 / s2) * gain * (s2 / v2); o.i2 = 0.5 / v2;
    return o;
  }
  function riftK(o, r, p, mat, slumpVar, gain, ang) {
    const D = r * (0.2 + 0.42 * p), s1 = 0.13 * r * (0.13 * r), s2 = 0.3 * r * (0.3 * r), su = 0.75 * r * (0.75 * r);
    const v1 = s1 + 2 * slumpVar, v2 = s2 + 2 * slumpVar;
    o.cs = Math.cos(ang); o.sn = Math.sin(ang); o.iu = 0.5 / su;
    o.a1 = -D * gain * Math.sqrt(s1 / v1); o.i1 = 0.5 / v1;
    o.a2 = D * mat.eject * Math.sqrt(s1 / s2) * gain * Math.sqrt(s2 / v2); o.i2 = 0.5 / v2;
    return o;
  }
  const pullHeight = (r, p) => r * (0.3 + 0.6 * p);
  const twistAngle = (p) => 0.6 + 2.0 * p;
  const meltLog = (j, p) => -(0.3 + 0.7 * p) * 4 * Math.pow((1 << j) / 16, 2);
  const SHAT = [0, 0, 0.3, 0.9, 1.3, 1.3];
  const shatterLog = (j, p) => (0.3 + 0.7 * p) * SHAT[j];
  const bandOf = (sigma) => clamp(Math.round(Math.log2(0.22 / sigma)), 0, NB - 1);
  function bbox(x, y, R) {
    return [clamp(Math.floor((x - R) * N), 0, N - 1), clamp(Math.floor((y - R) * N), 0, N - 1),
      clamp(Math.ceil((x + R) * N), 0, N - 1), clamp(Math.ceil((y + R) * N), 0, N - 1)];
  }
  function blurWindow(H, x0, y0, x1, y1, sig) {
    const rad = Math.ceil(3 * sig), w = x1 - x0 + 1, h = y1 - y0 + 1, k = new Float32Array(2 * rad + 1);
    let ks = 0; for (let i = -rad; i <= rad; i++) { k[i + rad] = Math.exp(-i * i / (2 * sig * sig)); ks += k[i + rad]; }
    for (let i = 0; i < k.length; i++) k[i] /= ks;
    const hh = h + 2 * rad, tmp = new Float32Array(w * hh), out = new Float32Array(w * h);
    for (let j = 0; j < hh; j++) {
      const yy = clamp(y0 - rad + j, 0, N - 1) * N;
      for (let i = 0; i < w; i++) {
        let s = 0; for (let q = -rad; q <= rad; q++) s += k[q + rad] * H[yy + clamp(x0 + i + q, 0, N - 1)];
        tmp[j * w + i] = s;
      }
    }
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      let s = 0; for (let q = 0; q <= 2 * rad; q++) s += k[q] * tmp[(j + q) * w + i];
      out[j * w + i] = s;
    }
    return out;
  }
  /* What the spell means, written straight onto a height grid: the target a fixed basis has to project. */
  function refDelta(H, it) {
    const id = SPELLS[it.s].id, d = new Float32Array(N2), mat = MATS[0];
    let bb = null;
    if (id === 'blast') {
      const k = craterK({}, it.r, it.p, mat, 0, 1), R = SUP.crater * it.r, R2 = R * R; bb = bbox(it.x, it.y, R);
      for (let y = bb[1]; y <= bb[3]; y++) for (let x = bb[0]; x <= bb[2]; x++) {
        const dx = x / N - it.x, dy = y / N - it.y, d2 = dx * dx + dy * dy;
        if (d2 < R2) d[y * N + x] = k.a1 * Math.exp(-d2 * k.i1) + k.a2 * Math.exp(-d2 * k.i2);
      }
    } else if (id === 'raise') {
      const R = SUP.pull * it.r, R2 = R * R, A = pullHeight(it.r, it.p), ic2 = 1 / (0.36 * it.r * it.r); bb = bbox(it.x, it.y, R);
      for (let y = bb[1]; y <= bb[3]; y++) for (let x = bb[0]; x <= bb[2]; x++) {
        const dx = x / N - it.x, dy = y / N - it.y, d2 = dx * dx + dy * dy;
        if (d2 < R2) { const w = 1 - d2 / R2, b = 1 + d2 * ic2; d[y * N + x] = A * w * w / (b * Math.sqrt(b)); }
      }
    } else if (id === 'rift') {
      const k = riftK({}, it.r, it.p, mat, 0, 1, it.a), R = SUP.rift * it.r, R2 = R * R; bb = bbox(it.x, it.y, R);
      for (let y = bb[1]; y <= bb[3]; y++) for (let x = bb[0]; x <= bb[2]; x++) {
        const dx = x / N - it.x, dy = y / N - it.y, d2 = dx * dx + dy * dy;
        if (d2 < R2) {
          const u = dx * k.cs + dy * k.sn, v = -dx * k.sn + dy * k.cs, w = 1 - d2 / R2;
          d[y * N + x] = Math.exp(-u * u * k.iu) * (k.a1 * Math.exp(-v * v * k.i1) + k.a2 * Math.exp(-v * v * k.i2)) * w * w;
        }
      }
    } else if (id === 'melt' || id === 'shatter') {
      const R = SUP.gain * it.r, R2 = R * R; bb = bbox(it.x, it.y, R);
      const melt = id === 'melt', sig = melt ? 2 + 5 * it.p : 2.5, amt = melt ? 1 : 1.2 + 2.6 * it.p;
      const bl = blurWindow(H, bb[0], bb[1], bb[2], bb[3], sig), w = bb[2] - bb[0] + 1;
      for (let y = bb[1]; y <= bb[3]; y++) for (let x = bb[0]; x <= bb[2]; x++) {
        const dx = x / N - it.x, dy = y / N - it.y, d2 = dx * dx + dy * dy;
        if (d2 < R2) {
          const m = (1 - d2 / R2) * (1 - d2 / R2), i = y * N + x, b = bl[(y - bb[1]) * w + (x - bb[0])];
          d[i] = melt ? m * (b - H[i]) : m * amt * (H[i] - b);
        }
      }
    } else if (id === 'twist') {
      const R = SUP.twist * it.r, R2 = R * R, th = twistAngle(it.p); bb = bbox(it.x, it.y, R);
      for (let y = bb[1]; y <= bb[3]; y++) for (let x = bb[0]; x <= bb[2]; x++) {
        const dx = x / N - it.x, dy = y / N - it.y, d2 = dx * dx + dy * dy;
        if (d2 < R2) {
          const w = 1 - d2 / R2, a = -th * w * w, c = Math.cos(a), s = Math.sin(a);
          d[y * N + x] = bilinear(H, it.x + dx * c - dy * s, it.y + dx * s + dy * c) - H[y * N + x];
        }
      }
    } else if (id === 'shove') {
      const R = SUP.shove * it.r, R2 = R * R, U = shoveReach(it.r, it.p), cs = Math.cos(it.a), sn = Math.sin(it.a); bb = bbox(it.x, it.y, R);
      for (let y = bb[1]; y <= bb[3]; y++) for (let x = bb[0]; x <= bb[2]; x++) {
        const dx = x / N - it.x, dy = y / N - it.y, d2 = dx * dx + dy * dy;
        if (d2 < R2) { const w = 1 - d2 / R2, k = U * w * w; d[y * N + x] = bilinear(H, x / N - k * cs, y / N - k * sn) - H[y * N + x]; }
      }
    } else return null;
    return { d, bb };
  }
  /* The exact ring wave. Start the 2D wave equation from a Gaussian bump of width s and the answer is
     u(r, t) = U(r / s, c t / s): one universal profile for every size and speed. It has no closed form,
     so it is tabulated once from its Hankel integral and then only looked up. */
  function besselJ0(x) {
    const ax = Math.abs(x);
    if (ax < 8) {
      const y = x * x;
      return (57568490574.0 + y * (-13362590354.0 + y * (651619640.7 + y * (-11214424.18 + y * (77392.33017 + y * -184.9052456))))) /
        (57568490411.0 + y * (1029532985.0 + y * (9494680.718 + y * (59272.64853 + y * (267.8532712 + y)))));
    }
    const z = 8 / ax, y = z * z, xx = ax - 0.785398164;
    const p = 1 + y * (-0.1098628627e-2 + y * (0.2734510407e-4 + y * (-0.2073370639e-5 + y * 0.2093887211e-6)));
    const q = -0.1562499995e-1 + y * (0.1430488765e-3 + y * (-0.6911147651e-5 + y * (0.7621095161e-6 - y * 0.934935152e-7)));
    return Math.sqrt(0.636619772 / ax) * (Math.cos(xx) * p - z * Math.sin(xx) * q);
  }
  const WV = { D: 0.2, NR: 136, NT: 103, tab: null };
  function waveTable() {
    if (WV.tab) return WV.tab;
    const nk = 520, dk = 6.5 / nk, NR = WV.NR, NT = WV.NT, tab = new Float32Array(NR * NT), J = new Float64Array(NR), C = new Float64Array(NT);
    for (let k = 0; k < nk; k++) {
      const kk = (k + 0.5) * dk, w = kk * Math.exp(-0.5 * kk * kk) * dk;
      for (let i = 0; i < NR; i++) J[i] = besselJ0(kk * i * WV.D) * w;
      for (let j = 0; j < NT; j++) C[j] = Math.cos(kk * j * WV.D);
      for (let j = 0; j < NT; j++) { const c = C[j], o = j * NR; for (let i = 0; i < NR; i++) tab[o + i] += J[i] * c; }
    }
    return (WV.tab = tab);
  }
  function waveU(rho, tau) {
    const tab = WV.tab || waveTable(), fr = rho / WV.D, ft = tau / WV.D;
    if (fr >= WV.NR - 1 || ft >= WV.NT - 1 || ft < 0) return 0;
    const i = fr | 0, j = ft | 0, tx = fr - i, ty = ft - j, o = j * WV.NR + i;
    const p = tab[o] + (tab[o + 1] - tab[o]) * tx, q = tab[o + WV.NR] + (tab[o + WV.NR + 1] - tab[o + WV.NR]) * tx;
    return p + (q - p) * ty;
  }
  /* Every source is the same record, so the evaluator's inner loop stays fast. */
  function mkOp(type, x, y, r, p, mat, t0, R, life) {
    return { type, x, y, h: 0, r, p, mat, t0, life, R2: R * R, iR2: R > 0 ? 1 / (R * R) : 0, done: false, dead: false, transient: false,
      band: 0, a1: 0, i1: 0, a2: 0, i2: 0, cs: 1, sn: 0, iu: 0, a: 0, ic2: 0, ang: 0, melt: false, lg: null, th: 0,
      sig: 0, amp: 0, c: 0, damp: 0, tc: 0, ax: 0, ay: 0, az: 0, L: 0, ys: 1, eps2: 0, sub: 0 };
  }
  function waveSpec(x, y, sig, amp, mat, t0) {
    const o = mkOp(T_WAVE, x, y, 0, 0, mat, t0, 0, Math.min(4.6 / mat.waveDamp, 19.5 * sig / mat.waveC));
    o.sig = sig; o.amp = amp; o.c = mat.waveC; o.damp = mat.waveDamp; o.transient = true;
    return o;
  }
  function prepWave(o, tau) {
    const t = Math.max(tau, 0); o.tc = o.c * t / o.sig;
    const R = o.sig * (o.tc + 5.5); o.R2 = R * R; o.iR2 = 1 / o.R2;
    o.a = tau <= 0 ? 0 : o.amp * Math.exp(-o.damp * t) * (1 - Math.exp(-t / 0.05)) * clamp((o.life - t) / (0.3 * o.life), 0, 1);
  }
  const quakeWave = (it, mat, t0) => waveSpec(it.x, it.y, it.r * 0.42, 0.012 + 0.034 * it.p, mat, t0);
  function addWave(disp, o) {
    if (o.a === 0) return;
    const bb = bbox(o.x, o.y, Math.sqrt(o.R2)), is = 1 / o.sig;
    for (let y = bb[1]; y <= bb[3]; y++) for (let x = bb[0]; x <= bb[2]; x++) {
      const dx = x / N - o.x, dy = y / N - o.y, d2 = dx * dx + dy * dy;
      if (d2 < o.R2) disp[y * N + x] += o.a * waveU(Math.sqrt(d2) * is, o.tc);
    }
  }

  /* --------------------------------------------- sparse selection, codecs */
  function selectTop(e, E, eps, kmax) {
    if (!(E > 0)) return new Uint32Array(0);
    const M = e.length, sorted = Float32Array.from(e).sort(), target = (1 - eps * eps) * E;
    let acc = 0, i = M - 1, k = 0;
    while (i >= 0 && acc < target && k < kmax) { acc += sorted[i]; i--; k++; }
    const thr = sorted[i + 1], out = new Uint32Array(k); let n = 0;
    for (let j = 0; j < M && n < k; j++) if (e[j] >= thr) out[n++] = j;
    return out.subarray(0, n);
  }
  const rms = (a, b) => { let s = 0, t = 0; for (let i = 0; i < N2; i++) { const v = a[i] - b[i]; s += v * v; t += b[i] * b[i]; } return t > 0 ? Math.sqrt(s / t) : 0; };

  /* Shared by the three sets that keep a settled grid and fade each change in. */
  class GridSet {
    constructor(world) {
      this.w = world; this.H = Float32Array.from(world.H0); this.disp = Float32Array.from(world.H0);
      this.fades = []; this.waves = []; this.pending = true; this.last = null;
    }
    activate() { this.pending = true; }
    fade(d, bb, t0) { this.fades.push({ d, bb, t0, dur: 0.32 }); if (this.fades.length > 4) this.fades.shift(); this.pending = true; }
    extra() { return false; }
    frame(now) {
      this.fades = this.fades.filter((f) => now < f.t0 + f.dur);
      this.waves = this.waves.filter((o) => now < o.t0 + o.life);
      const live = this.fades.length > 0 || this.waves.length > 0 || this.extraLive(now);
      if (!live && !this.pending) return false;
      this.disp.set(this.H);
      for (const f of this.fades) {
        const k = 1 - ease((now - f.t0) / f.dur), b = f.bb, d = f.d, D = this.disp;
        for (let y = b[1]; y <= b[3]; y++) { const o = y * N; for (let x = b[0]; x <= b[2]; x++) D[o + x] -= k * d[o + x]; }
      }
      for (const o of this.waves) { prepWave(o, now - o.t0); addWave(this.disp, o); }
      this.extra(now);
      this.pending = live;
      return true;
    }
    extraLive() { return false; }
  }
  const FULL = [0, 0, N - 1, N - 1];

  /* ============================================================ 1. Fourier */
  class FourierSet extends GridSet {
    constructor(world) {
      super(world);
      this.re = Float32Array.from(world.H0); this.im = new Float32Array(N2); fft2(this.re, this.im, false);
      this.quakes = []; this.qre = new Float32Array(N2); this.qim = new Float32Array(N2);
    }
    supports(id) { return id === 'quake' ? 'native' : id === 'bore' ? 'none' : 'projected'; }
    cast(it, t0, eps) {
      const id = SPELLS[it.s].id, tA = clock();
      if (id === 'bore') return noForm(id);
      if (id === 'quake') {
        const bytes = encodeIntent(it), q = decodeIntent(bytes), tB = clock();
        const sig = q.r * 0.45, A = 0.012 + 0.03 * q.p, c = 0.34, kc = Math.ceil(3.4 / (TAU * sig));
        const idx = [], ar = [], ai = [], om = [];
        for (let ky = -kc; ky <= kc; ky++) for (let kx = -kc; kx <= kc; kx++) {
          const k = Math.hypot(kx, ky); if (k > kc) continue;
          const amp = A * TAU * sig * sig * N2 * Math.exp(-0.5 * (TAU * k * sig) * (TAU * k * sig)), ph = -TAU * (kx * q.x + ky * q.y);
          idx.push(((ky + N) & MASK) * N + ((kx + N) & MASK)); ar.push(amp * Math.cos(ph)); ai.push(amp * Math.sin(ph)); om.push(TAU * c * k);
        }
        this.quakes.push({ t0, life: 3.6, idx, ar, ai, om });
        this.last = { idx: Uint32Array.from(idx) };
        return { mode: 'native', bytes, touched: idx.length, unit: 'modes set ringing', msEnc: tB - tA, msApply: clock() - tB, err: null };
      }
      const ref = refDelta(this.H, it);
      const re = Float32Array.from(ref.d), im = new Float32Array(N2); fft2(re, im, false);
      const M = FH.length, e = new Float32Array(M); let E = 0;
      for (let i = 0; i < M; i++) { const k = FH[i], v = (re[k] * re[k] + im[k] * im[k]) * FW[i]; e[i] = v; E += v; }
      const keep = selectTop(e, E, eps, 6000), K = keep.length;
      let scale = 0; for (let i = 0; i < K; i++) { const k = FH[keep[i]]; scale = Math.max(scale, Math.abs(re[k]), Math.abs(im[k])); }
      const bytes = new Uint8Array(7 + 6 * K), dv = new DataView(bytes.buffer);
      bytes[0] = 0x80; dv.setUint16(1, K, true); dv.setFloat32(3, scale, true);
      for (let i = 0; i < K; i++) {
        const k = FH[keep[i]], o = 7 + 6 * i;
        dv.setUint16(o, keep[i], true); dv.setInt16(o + 2, Math.round(re[k] / scale * 32767), true); dv.setInt16(o + 4, Math.round(im[k] / scale * 32767), true);
      }
      const tB = clock();
      /* receiver */
      const rv = new DataView(bytes.buffer), n = rv.getUint16(1, true), sc = rv.getFloat32(3, true) / 32767;
      const dre = new Float32Array(N2), dim = new Float32Array(N2), touched = new Uint32Array(n);
      for (let i = 0; i < n; i++) {
        const o = 7 + 6 * i, k = FH[rv.getUint16(o, true)], vr = rv.getInt16(o + 2, true) * sc, vi = rv.getInt16(o + 4, true) * sc, m = mirror(k);
        touched[i] = k;
        if (m === k) { dre[k] += vr; this.re[k] += vr; }
        else { dre[k] += vr; dim[k] += vi; dre[m] += vr; dim[m] -= vi; this.re[k] += vr; this.im[k] += vi; this.re[m] += vr; this.im[m] -= vi; }
      }
      fft2(dre, dim, true);
      for (let i = 0; i < N2; i++) this.H[i] += dre[i];
      this.fade(dre, FULL, t0); this.last = { idx: touched };
      return { mode: 'projected', bytes, touched: n, unit: 'modes', msEnc: tB - tA, msApply: clock() - tB, err: rms(dre, ref.d), bb: ref.bb };
    }
    extraLive(now) { this.quakes = this.quakes.filter((q) => now < q.t0 + q.life); return this.quakes.length > 0; }
    extra(now) {
      if (!this.quakes.length) return;
      const qr = this.qre, qi = this.qim; qr.fill(0); qi.fill(0);
      for (const q of this.quakes) {
        const tau = now - q.t0; if (tau <= 0) continue;
        const env = Math.exp(-1.0 * tau) * (1 - Math.exp(-tau / 0.06)) * clamp((q.life - tau) / 0.8, 0, 1);
        for (let i = 0; i < q.idx.length; i++) { const f = Math.cos(q.om[i] * tau) * env, k = q.idx[i]; qr[k] += q.ar[i] * f; qi[k] += q.ai[i] * f; }
      }
      fft2(qr, qi, true);
      for (let i = 0; i < N2; i++) this.disp[i] += qr[i];
    }
    get count() { return N2; }
  }

  /* =========================================================== 2. Wavelets */
  class WaveletSet extends GridSet {
    constructor(world) { super(world); this.W = wave2f(Float32Array.from(world.H0)); }
    supports(id) { return id === 'quake' || id === 'bore' ? 'none' : id === 'melt' || id === 'shatter' ? 'native' : 'projected'; }
    cast(it, t0, eps) {
      const id = SPELLS[it.s].id, tA = clock();
      if (id === 'quake' || id === 'bore') return noForm(id);
      if (id === 'melt' || id === 'shatter') {
        const bytes = encodeIntent(it), q = decodeIntent(bytes), tB = clock();
        const R = SUP.gain * q.r, R2 = R * R, dW = new Float32Array(N2), idx = [];
        for (let l = 1; l <= WL; l++) {
          const n = N >> l, sc = (1 << l) / N, j = clamp(7 - l, 0, NB - 1), lg = id === 'melt' ? meltLog(j, q.p) : shatterLog(j, q.p);
          if (lg === 0) continue;
          const i0 = clamp(Math.floor((q.x - R) / sc - 1), 0, n - 1), i1 = clamp(Math.ceil((q.x + R) / sc), 0, n - 1);
          const j0 = clamp(Math.floor((q.y - R) / sc - 1), 0, n - 1), j1 = clamp(Math.ceil((q.y + R) / sc), 0, n - 1);
          for (let b = 1; b < 4; b++) {
            const ox = b & 1 ? n : 0, oy = b & 2 ? n : 0;
            for (let cy = j0; cy <= j1; cy++) for (let cx = i0; cx <= i1; cx++) {
              const dx = (cx + 0.5) * sc - q.x, dy = (cy + 0.5) * sc - q.y, d2 = dx * dx + dy * dy;
              if (d2 >= R2) continue;
              const m = (1 - d2 / R2) * (1 - d2 / R2), k = (oy + cy) * N + ox + cx;
              dW[k] = this.W[k] * (Math.exp(m * lg) - 1); idx.push(k);
            }
          }
        }
        for (let i = 0; i < idx.length; i++) this.W[idx[i]] += dW[idx[i]];
        wave2i(dW);
        for (let i = 0; i < N2; i++) this.H[i] += dW[i];
        this.fade(dW, FULL, t0); this.last = { idx: Uint32Array.from(idx) };
        return { mode: 'native', bytes, touched: idx.length, unit: 'coefficients scaled in place', msEnc: tB - tA, msApply: clock() - tB, err: null };
      }
      const ref = refDelta(this.H, it), w = wave2f(Float32Array.from(ref.d));
      const e = new Float32Array(N2); let E = 0; for (let i = 0; i < N2; i++) { e[i] = w[i] * w[i]; E += e[i]; }
      let keep, tryEps = eps;
      for (let pass = 0; pass < 4; pass++) {
        keep = selectTop(e, E, tryEps, 6000);
        const t = new Float32Array(N2); for (let i = 0; i < keep.length; i++) t[keep[i]] = w[keep[i]];
        if (rms(wave2i(t), ref.d) <= eps * 1.1 || keep.length >= 6000) break;
        tryEps *= 0.6;
      }
      const K = keep.length;
      let scale = 0; for (let i = 0; i < K; i++) scale = Math.max(scale, Math.abs(w[keep[i]]));
      const bytes = new Uint8Array(7 + 4 * K), dv = new DataView(bytes.buffer);
      bytes[0] = 0x81; dv.setUint16(1, K, true); dv.setFloat32(3, scale, true);
      for (let i = 0; i < K; i++) { dv.setUint16(7 + 4 * i, keep[i], true); dv.setInt16(9 + 4 * i, Math.round(w[keep[i]] / scale * 32767), true); }
      const tB = clock();
      const rv = new DataView(bytes.buffer), n = rv.getUint16(1, true), sc = rv.getFloat32(3, true) / 32767, dW = new Float32Array(N2), touched = new Uint32Array(n);
      for (let i = 0; i < n; i++) { const k = rv.getUint16(7 + 4 * i, true), v = rv.getInt16(9 + 4 * i, true) * sc; dW[k] = v; this.W[k] += v; touched[i] = k; }
      wave2i(dW);
      for (let i = 0; i < N2; i++) this.H[i] += dW[i];
      this.fade(dW, FULL, t0); this.last = { idx: touched };
      return { mode: 'projected', bytes, touched: n, unit: 'coefficients', msEnc: tB - tA, msApply: clock() - tB, err: rms(dW, ref.d), bb: ref.bb };
    }
    get count() { return N2; }
  }

  /* ======================================================== 3. Splat atoms */
  const MP_SIG = [1.2, 2.2, 4, 7, 12, 20];
  const MP_K = MP_SIG.map((s) => { const r = Math.ceil(3 * s), k = new Float32Array(2 * r + 1); for (let i = -r; i <= r; i++) k[i + r] = Math.exp(-i * i / (2 * s * s)); return { r, k }; });
  function matchingPursuit(d, bb, eps, kmax) {
    const w = bb[2] - bb[0] + 1, h = bb[3] - bb[1] + 1, res = new Float32Array(w * h);
    let E0 = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = d[(bb[1] + y) * N + bb[0] + x]; res[y * w + x] = v; E0 += v * v; }
    const atoms = []; let E = E0; const stop = eps * eps * E0;
    while (E > stop && atoms.length < kmax) {
      let best = 0, bi = 0; for (let i = 0; i < res.length; i++) { const a = Math.abs(res[i]); if (a > best) { best = a; bi = i; } }
      if (best === 0) break;
      const px = bi % w, py = (bi / w) | 0; let bg = 0, bs = 0, ba = 0;
      for (let s = 0; s < MP_K.length; s++) {
        const { r, k } = MP_K[s]; let num = 0, den = 0;
        const y0 = Math.max(0, py - r), y1 = Math.min(h - 1, py + r), x0 = Math.max(0, px - r), x1 = Math.min(w - 1, px + r);
        for (let y = y0; y <= y1; y++) { const ky = k[y - py + r]; for (let x = x0; x <= x1; x++) { const gv = ky * k[x - px + r]; num += res[y * w + x] * gv; den += gv * gv; } }
        const gain = num * num / den; if (gain > bg) { bg = gain; bs = s; ba = num / den; }
      }
      const { r, k } = MP_K[bs];
      const y0 = Math.max(0, py - r), y1 = Math.min(h - 1, py + r), x0 = Math.max(0, px - r), x1 = Math.min(w - 1, px + r);
      for (let y = y0; y <= y1; y++) { const ky = k[y - py + r]; for (let x = x0; x <= x1; x++) res[y * w + x] -= ba * ky * k[x - px + r]; }
      E -= bg; atoms.push({ x: bb[0] + px, y: bb[1] + py, s: bs, a: ba });
      if ((atoms.length & 31) === 0) { E = 0; for (let i = 0; i < res.length; i++) E += res[i] * res[i]; }
    }
    return atoms;
  }
  class SplatSet extends GridSet {
    constructor(world) { super(world); this.atoms = []; }
    supports(id) { return id === 'bore' ? 'none' : id === 'melt' || id === 'shatter' || id === 'twist' || id === 'shove' ? 'projected' : 'native'; }
    cast(it, t0, eps) {
      const id = SPELLS[it.s].id, tA = clock();
      if (id === 'bore') return noForm(id);
      if (this.supports(id) === 'native') {
        const bytes = encodeIntent(it), q = decodeIntent(bytes), tB = clock();
        if (id === 'quake') this.waves.push(quakeWave(q, MATS[0], t0));
        else { const ref = refDelta(this.H, q); for (let i = 0; i < N2; i++) this.H[i] += ref.d[i]; this.fade(ref.d, ref.bb, t0); }
        this.atoms.push({ kind: id, x: q.x, y: q.y, r: q.r, a: q.a, n: 1 }); this.last = { from: this.atoms.length - 1 };
        this.pending = true;
        return { mode: 'native', bytes, touched: 1, unit: 'atom added', msEnc: tB - tA, msApply: clock() - tB, err: null };
      }
      const ref = refDelta(this.H, it), found = matchingPursuit(ref.d, ref.bb, eps, 400), K = found.length;
      let scale = 0; for (const a of found) scale = Math.max(scale, Math.abs(a.a));
      const bytes = new Uint8Array(7 + 5 * K), dv = new DataView(bytes.buffer);
      bytes[0] = 0x82; dv.setUint16(1, K, true); dv.setFloat32(3, scale, true);
      found.forEach((a, i) => { const o = 7 + 5 * i; bytes[o] = a.x; bytes[o + 1] = a.y; bytes[o + 2] = a.s; dv.setInt16(o + 3, Math.round(a.a / (scale || 1) * 32767), true); });
      const tB = clock();
      const rv = new DataView(bytes.buffer), n = rv.getUint16(1, true), sc = rv.getFloat32(3, true) / 32767, dH = new Float32Array(N2), from = this.atoms.length;
      for (let i = 0; i < n; i++) {
        const o = 7 + 5 * i, px = bytes[o], py = bytes[o + 1], s = bytes[o + 2], a = rv.getInt16(o + 3, true) * sc, { r, k } = MP_K[s];
        for (let y = Math.max(0, py - r); y <= Math.min(N - 1, py + r); y++) { const ky = a * k[y - py + r]; for (let x = Math.max(0, px - r); x <= Math.min(N - 1, px + r); x++) dH[y * N + x] += ky * k[x - px + r]; }
        if (this.atoms.length < 6000) this.atoms.push({ kind: 'fit', x: px / N, y: py / N, r: MP_SIG[s] / N, sign: a });
      }
      for (let i = 0; i < N2; i++) this.H[i] += dH[i];
      this.fade(dH, FULL, t0); this.last = { from };
      return { mode: 'projected', bytes, touched: n, unit: 'atoms fitted', msEnc: tB - tA, msApply: clock() - tB, err: rms(dH, ref.d), bb: ref.bb };
    }
    get count() { return this.atoms.length; }
  }

  /* ====================================================== 4. Green's atoms */
  const T_DOG = 0, T_PULL = 1, T_RIFT = 2, T_WAVE = 3, T_GAIN = 4, T_TWIST = 5, T_SHOVE = 6, SETTLED = 1e4, TS = 16;
  class GreenSet {
    constructor(world) {
      this.w = world; this.disp = Float32Array.from(world.H0); this.ops = []; this.full = true; this.g = new Float64Array(NB);
      this.atoms = []; this.last = null; this.tiles = new Uint8Array(TS * TS); this.list = [];
      this.H0 = world.H0; this.B = world.bands; this.baked = 0;
    }
    supports(id) { return id === 'bore' ? 'none' : 'native'; }
    activate() { this.full = true; }
    cast(it, t0) {
      if (SPELLS[it.s].id === 'bore') return noForm('bore');
      const tA = clock(), bytes = encodeIntent(it), q = decodeIntent(bytes), tB = clock();
      const id = SPELLS[q.s].id, mat = MATS[q.m] || MATS[0], r = q.r;
      const settle = Math.max(6 * mat.onset, mat.slump ? 5 * mat.slumpT : 0, mat.over ? 4.6 / mat.decay : 0);
      const op = (type, R, life) => { const o = mkOp(type, q.x, q.y, r, q.p, mat, t0, R, life); this.ops.push(o); return o; };
      if (id === 'blast') {
        op(T_DOG, SUP.crater * r, settle).band = bandOf(0.42 * r);
        this.ops.push(waveSpec(q.x, q.y, r * mat.waveW, -craterDepth(r, q.p) * mat.waveAmp * 1.6, mat, t0));
      } else if (id === 'raise') {
        const o = op(T_PULL, SUP.pull * r, Math.max(13 * mat.onset, mat.over ? 4.6 / mat.decay : 0, mat.slump ? 5 * mat.slumpT : 0));
        o.ic2 = 1 / (0.36 * r * r); o.band = bandOf(0.6 * r);
        this.ops.push(waveSpec(q.x, q.y, r * mat.waveW, pullHeight(r, q.p) * mat.waveAmp * 0.6, mat, t0));
      } else if (id === 'rift') {
        const o = op(T_RIFT, SUP.rift * r, settle); o.ang = q.a; o.band = bandOf(0.2 * r);
      } else if (id === 'melt' || id === 'shatter') {
        const o = op(T_GAIN, SUP.gain * r, id === 'melt' ? 3.6 : 0.6); o.melt = id === 'melt'; o.lg = new Float64Array(NB);
      } else if (id === 'twist') op(T_TWIST, SUP.twist * r, mat.over ? 4.6 / mat.decay : 1.0);
      else if (id === 'shove') { const o = op(T_SHOVE, SUP.shove * r, mat.over ? 4.6 / mat.decay : 0.8); o.cs = Math.cos(q.a); o.sn = Math.sin(q.a); }
      else if (id === 'quake') this.ops.push(quakeWave(q, mat, t0));
      this.atoms.push({ kind: id, x: q.x, y: q.y, r, a: q.a }); this.last = { from: this.atoms.length - 1 };
      return { mode: 'native', bytes, touched: 1, unit: id === 'blast' ? 'source (crater and ring)' : 'source added', msEnc: tB - tA, msApply: clock() - tB, err: null };
    }
    prep(o, tau) {
      const m = o.mat, t = Math.max(tau, 0);
      switch (o.type) {
        case T_DOG: craterK(o, o.r, o.p, m, m.slump * o.r * o.r * (1 - Math.exp(-t / m.slumpT)), onset(m, tau)); break;
        case T_RIFT: riftK(o, o.r, o.p, m, 0.12 * m.slump * o.r * o.r * (1 - Math.exp(-t / m.slumpT)), onset(m, tau), o.ang); break;
        case T_PULL: {
          const on = 1 - Math.exp(-t / (m.onset * 2.2)) + (m.over ? m.over * Math.exp(-m.decay * t) * Math.sin(m.freq * 0.7 * t) : 0);
          o.a = pullHeight(o.r, o.p) * on * (1 - (m.slump ? 1.4 * m.slump * (1 - Math.exp(-t / m.slumpT)) : 0)); break;
        }
        case T_GAIN: {
          const f = o.melt ? 1 - Math.exp(-t / 0.7) : ease(tau / 0.5);
          for (let j = 0; j < NB; j++) o.lg[j] = f * (o.melt ? meltLog(j, o.p) : shatterLog(j, o.p)); break;
        }
        case T_TWIST: o.th = twistAngle(o.p) * (ease(t / 0.9) + (m.over ? 0.3 * m.over * Math.exp(-m.decay * t) * Math.sin(m.freq * 0.6 * t) : 0)); break;
        case T_SHOVE: o.th = shoveReach(o.r, o.p) * (ease(t / 0.6) + (m.over ? 0.3 * m.over * Math.exp(-m.decay * t) * Math.sin(m.freq * 0.6 * t) : 0)); break;
        case T_WAVE: prepWave(o, tau); break;
      }
    }
    /* The landscape at one point: walk the sources newest first. A twist moves the point,
       a gain rescales the octaves of everything older, an additive source just adds. */
    evalAt(x, y, ix, iy, ops, n) {
      const g = this.g; let sum = 0, gained = false, warped = false;
      for (let i = 0; i < n; i++) {
        const o = ops[i], dx = x - o.x, dy = y - o.y, d2 = dx * dx + dy * dy;
        if (d2 >= o.R2) continue;
        switch (o.type) {
          case T_DOG: { const v = o.a1 * Math.exp(-d2 * o.i1) + o.a2 * Math.exp(-d2 * o.i2); sum += gained ? v * g[o.band] : v; break; }
          case T_PULL: { const w = 1 - d2 * o.iR2, b = 1 + d2 * o.ic2, v = o.a * w * w / (b * Math.sqrt(b)); sum += gained ? v * g[o.band] : v; break; }
          case T_RIFT: {
            const u = dx * o.cs + dy * o.sn, v = -dx * o.sn + dy * o.cs, w = 1 - d2 * o.iR2;
            const val = Math.exp(-u * u * o.iu) * (o.a1 * Math.exp(-v * v * o.i1) + o.a2 * Math.exp(-v * v * o.i2)) * w * w;
            sum += gained ? val * g[o.band] : val; break;
          }
          case T_WAVE: if (o.a !== 0) sum += o.a * waveU(Math.sqrt(d2) / o.sig, o.tc); break;
          case T_SHOVE: { const w = 1 - d2 * o.iR2, k = o.th * w * w; x -= k * o.cs; y -= k * o.sn; warped = true; break; }
          case T_GAIN: {
            const w = 1 - d2 * o.iR2, m = w * w, lg = o.lg;
            if (!gained) { g.fill(1); gained = true; }
            for (let j = 1; j < NB; j++) if (lg[j] !== 0) g[j] *= Math.exp(m * lg[j]);
            break;
          }
          case T_TWIST: { const w = 1 - d2 * o.iR2, a = -o.th * w * w, c = Math.cos(a), s = Math.sin(a); x = o.x + dx * c - dy * s; y = o.y + dx * s + dy * c; warped = true; break; }
        }
      }
      if (!gained) return sum + (warped ? bilinear(this.H0, x, y) : this.H0[iy * N + ix]);
      const B = this.B;
      if (!warped) { const i = iy * N + ix; for (let j = 0; j < NB; j++) sum += g[j] * B[j][i]; return sum; }
      for (let j = 0; j < NB; j++) sum += g[j] * bilinear(B[j], x, y);
      return sum;
    }
    frame(now) {
      const tiles = this.tiles; let any = this.full, dead = false;
      if (this.full) tiles.fill(1);
      for (const o of this.ops) {
        if (o.done) continue;
        const tau = now - o.t0;
        if (tau >= o.life) { this.prep(o, SETTLED); o.done = true; if (o.transient) { o.dead = true; dead = true; } }
        else this.prep(o, tau);
        if (!this.full) {
          const R = Math.sqrt(o.R2), x0 = clamp(Math.floor((o.x - R) * TS), 0, TS - 1), x1 = clamp(Math.floor((o.x + R) * TS), 0, TS - 1);
          const y0 = clamp(Math.floor((o.y - R) * TS), 0, TS - 1), y1 = clamp(Math.floor((o.y + R) * TS), 0, TS - 1);
          for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) tiles[ty * TS + tx] = 1;
          any = true;
        }
      }
      if (dead) this.ops = this.ops.filter((o) => !o.dead);
      this.full = false;
      if (!any) { if (this.bake()) this.full = true; return false; }
      const D = this.disp, ops = this.ops, list = this.list, px = N / TS;
      for (let ty = 0; ty < TS; ty++) for (let tx = 0; tx < TS; tx++) {
        if (!tiles[ty * TS + tx]) continue;
        tiles[ty * TS + tx] = 0;
        /* Sources that can reach this tile, newest first. A twist can pull a sample from anywhere in its disc, so it widens the search. */
        let ax = tx / TS, ay = ty / TS, bx = (tx + 1) / TS, by = (ty + 1) / TS, n = 0;
        for (let i = ops.length - 1; i >= 0; i--) {
          const o = ops[i], cx = o.x < ax ? ax : o.x > bx ? bx : o.x, cy = o.y < ay ? ay : o.y > by ? by : o.y;
          const dx = o.x - cx, dy = o.y - cy;
          if (dx * dx + dy * dy >= o.R2) continue;
          list[n++] = o;
          if (o.type === T_TWIST || o.type === T_SHOVE) { const R = Math.sqrt(o.R2); ax = Math.min(ax, o.x - R); ay = Math.min(ay, o.y - R); bx = Math.max(bx, o.x + R); by = Math.max(by, o.y + R); }
        }
        for (let y = ty * px; y < (ty + 1) * px; y++) { const row = y * N, fy = y / N; for (let x = tx * px; x < (tx + 1) * px; x++) D[row + x] = this.evalAt(x / N, fy, x, y, list, n); }
      }
      return true;
    }
    /* Compaction: once the oldest sources have settled, fold them into the octave grids and forget them.
       Their effect is kept; what is lost is the ability to evaluate them at any resolution. */
    bake() {
      const K = 32, ops = this.ops;
      if (ops.length < 72) return false;
      for (let i = 0; i < K; i++) if (!ops[i].done) return false;
      const list = ops.slice(0, K).reverse(), g = this.g, B = this.B, acc = new Float64Array(NB);
      const nb = []; for (let j = 0; j < NB; j++) nb.push(new Float32Array(N2));
      for (let iy = 0; iy < N; iy++) for (let ix = 0; ix < N; ix++) {
        let x = ix / N, y = iy / N, warped = false; g.fill(1); acc.fill(0);
        for (let i = 0; i < K; i++) {
          const o = list[i], dx = x - o.x, dy = y - o.y, d2 = dx * dx + dy * dy;
          if (d2 >= o.R2) continue;
          if (o.type === T_DOG) acc[o.band] += g[o.band] * (o.a1 * Math.exp(-d2 * o.i1) + o.a2 * Math.exp(-d2 * o.i2));
          else if (o.type === T_PULL) { const w = 1 - d2 * o.iR2, b = 1 + d2 * o.ic2; acc[o.band] += g[o.band] * o.a * w * w / (b * Math.sqrt(b)); }
          else if (o.type === T_RIFT) { const u = dx * o.cs + dy * o.sn, v = -dx * o.sn + dy * o.cs, w = 1 - d2 * o.iR2; acc[o.band] += g[o.band] * Math.exp(-u * u * o.iu) * (o.a1 * Math.exp(-v * v * o.i1) + o.a2 * Math.exp(-v * v * o.i2)) * w * w; }
          else if (o.type === T_GAIN) { const w = 1 - d2 * o.iR2, m = w * w; for (let j = 1; j < NB; j++) g[j] *= Math.exp(m * o.lg[j]); }
          else if (o.type === T_TWIST) { const w = 1 - d2 * o.iR2, a = -o.th * w * w, c = Math.cos(a), s = Math.sin(a); x = o.x + dx * c - dy * s; y = o.y + dx * s + dy * c; warped = true; }
          else if (o.type === T_SHOVE) { const w = 1 - d2 * o.iR2, k = o.th * w * w; x -= k * o.cs; y -= k * o.sn; warped = true; }
        }
        const i = iy * N + ix;
        for (let j = 0; j < NB; j++) nb[j][i] = acc[j] + g[j] * (warped ? bilinear(B[j], x, y) : B[j][i]);
      }
      const h = new Float32Array(N2); for (let j = 0; j < NB; j++) { const b = nb[j]; for (let i = 0; i < N2; i++) h[i] += b[i]; }
      this.B = nb; this.H0 = h; this.ops = ops.slice(K); this.baked += K;
      return true;
    }
    get count() { return this.ops.length + this.baked; }
  }

  /* ============================================ 5. Green's atoms in a deep field */
  /* The same sources one dimension up. The land is the zero surface of a field f(x, height, y): positive in air,
     negative in ground. Additive sources add to f, so a blast can hollow a cliff sideways and a bore can leave a
     tunnel. Nothing is stored on a grid except the untouched land's six octave maps. */
  /* A crater's source is cut off at its reach, where its wide rim still has some height left. It fades to nothing over the
     last fifth of the reach (w = 1 - d2/R2 below DOG_FADE), so it ends without a step and is itself everywhere else. */
  const DOG_FADE = 0.36;
  const K_IN = 0.02, D_DOG = 0, D_PULL = 1, D_LINE = 2, D_WAVE = 3, D_GAIN = 4, D_TWIST = 5, D_SHOVE = 6;
  const DEEP_MAX = 256, DEEP_K = 40, DEEP_W = 5, CARVE = 2.184, H_LO = -0.1, H_SPAN = 0.6, BED = -0.02;
  function encodeIntent3(it) {
    const b = new Uint8Array(13), dv = new DataView(b.buffer);
    b[0] = it.s | (it.m << 4);
    dv.setUint16(1, Math.round(clamp(it.x, 0, 1) * 65535), true);
    dv.setUint16(3, Math.round(clamp(it.y, 0, 1) * 65535), true);
    dv.setUint16(5, Math.round(clamp((it.h - H_LO) / H_SPAN, 0, 1) * 65535), true);
    b[7] = Math.round(clamp((it.r - R_MIN) / (R_MAX - R_MIN), 0, 1) * 255);
    b[8] = Math.round(clamp(it.p, 0, 1) * 255);
    dv.setUint16(9, Math.round(it.tick || 0) & 0xffff, true);
    /* the bolt's direction on an octahedron, one byte a side */
    let x = it.dx, y = it.dz, z = it.dy; const n = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1; x /= n; y /= n; z /= n;
    if (z < 0) { const ox = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1), oy = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1); x = ox; y = oy; }
    b[11] = Math.round((x * 0.5 + 0.5) * 255); b[12] = Math.round((y * 0.5 + 0.5) * 255);
    return b;
  }
  function decodeIntent3(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let ex = b[11] / 255 * 2 - 1, ey = b[12] / 255 * 2 - 1, ez = 1 - Math.abs(ex) - Math.abs(ey);
    const t = Math.max(-ez, 0); ex += ex >= 0 ? -t : t; ey += ey >= 0 ? -t : t;
    const l = Math.hypot(ex, ey, ez) || 1;
    return { s: b[0] & 15, m: b[0] >> 4, x: dv.getUint16(1, true) / 65535, y: dv.getUint16(3, true) / 65535, h: H_LO + dv.getUint16(5, true) / 65535 * H_SPAN,
      r: R_MIN + (b[7] / 255) * (R_MAX - R_MIN), p: b[8] / 255, tick: dv.getUint16(9, true), dx: ex / l, dz: ey / l, dy: ez / l };
  }
  /* Where settled sources go when they leave the list: a grid of whole numbers over the map's volume. Fourteen
     channels: what the folded sources add in each of six octave bands, the log of what they multiply bands 1 to 5 by,
     and how far they move the point. bake.js writes it; field() below reads it after the live sources. */
  const ST_QD = 1e-5, ST_QL = 1e-3, ST_QP = 2e-5, ST_CH = 17;
  class DeepStore {
    constructor(res, top) {
      this.res = res || 128; this.top = top || 0.5; this.y0 = BED;
      this.nx = this.res + 1; this.nz = this.res + 1; this.ny = Math.ceil((this.top - BED) * this.res) + 2; this.n = this.nx * this.ny * this.nz;
      this.bx = (this.nx + 7) >> 3; this.by = (this.ny + 7) >> 3; this.bz = (this.nz + 7) >> 3;
      this.occ = new Uint8Array(this.bx * this.by * this.bz);      /* per 8-cell block: 1 added, 2 gained, 4 moved */
      this.ch = new Array(ST_CH).fill(null); this.folded = 0; this.clamped = 0; this.rest = false; this.cubic = 2;
    }
    /* the six additive channels are 32-bit: hundreds of carves in one place sum far past what 16 bits hold at this step */
    chan(c) { return this.ch[c] || (this.ch[c] = c < 6 ? new Int32Array(this.n) : new Int16Array(this.n)); }
    quant(c) { return c < 6 ? ST_QD : c < 11 ? ST_QL : ST_QP; }
  }
  class DeepSet {
    constructor(world) {
      this.w = world; this.disp = world.H0; this.ops = []; this.atoms = []; this.last = null; this.full = true; this.g = new Float64Array(NB);
      this.data = new Float32Array(DEEP_MAX * DEEP_W * 4); this.tiles = new Float32Array(TS * TS * DEEP_K); this.packed = false; this.deep = true; this.dropped = 0;
      this.max = DEEP_MAX; this.store = null; this.useIndex = false; this.idx = null; this.idxDirty = true;
    }
    supports() { return 'native'; }
    activate() { this.full = true; }
    cast(it, t0) {
      const tA = clock(), bytes = encodeIntent3(it), q = decodeIntent3(bytes), tB = clock();
      const id = SPELLS[q.s].id, mat = MATS[q.m] || MATS[0], r = q.r;
      const settle = Math.max(6 * mat.onset, mat.slump ? 5 * mat.slumpT : 0, mat.over ? 4.6 / mat.decay : 0);
      const op = (type, R, life, x, h, y) => { const o = mkOp(type, x == null ? q.x : x, y == null ? q.y : y, r, q.p, mat, t0, R, life); o.h = h == null ? q.h : h; this.ops.push(o); return o; };
      const hd = Math.hypot(q.dx, q.dz) || 1, hx = q.dx / hd, hz = q.dz / hd;
      const wave = (sig, amp) => { const o = waveSpec(q.x, q.y, sig, amp, mat, t0); o.type = D_WAVE; o.h = q.h; this.ops.push(o); };
      if (id === 'blast') {
        const qs = r * (0.6 + 0.5 * q.p), back = 0.4 * qs;
        const o = op(D_DOG, 3.2 * r, settle, q.x - q.dx * back, q.h - q.dy * back, q.y - q.dz * back); o.sub = qs; o.band = bandOf(0.42 * r);
        wave(r * mat.waveW, -craterDepth(r, q.p) * mat.waveAmp * 1.6);
      } else if (id === 'raise') {
        const o = op(D_PULL, SUP.pull * r, Math.max(13 * mat.onset, mat.over ? 4.6 / mat.decay : 0, mat.slump ? 5 * mat.slumpT : 0)); o.ic2 = 1 / (0.36 * r * r); o.band = bandOf(0.6 * r);
        wave(r * mat.waveW, pullHeight(r, q.p) * mat.waveAmp * 0.6);
      } else if (id === 'rift') {
        const o = op(D_LINE, 2.6 * r, settle); o.ax = hx; o.ay = 0; o.az = hz; o.L = 1.05 * r; o.sub = 0.2 * r * (0.7 + 0.6 * q.p); o.ys = 1 / (2.4 + 2.6 * q.p); o.amp = CARVE; o.a = 0.05; o.band = bandOf(0.2 * r);
      } else if (id === 'bore') {
        const len = r * (3 + 4 * q.p), half = len / 2 + 0.25 * r, mid = half - 0.5 * r;
        const o = op(D_LINE, half + 1.6 * r, settle, q.x + q.dx * mid, q.h + q.dy * mid, q.y + q.dz * mid);
        o.ax = q.dx; o.ay = q.dy; o.az = q.dz; o.L = half; o.sub = r * (0.38 + 0.3 * q.p); o.ys = 1; o.amp = 3.5; o.a = 0; o.band = bandOf(0.4 * r);
      } else if (id === 'melt' || id === 'shatter') {
        const o = op(D_GAIN, SUP.gain * r, id === 'melt' ? 3.6 : 0.6); o.melt = id === 'melt'; o.lg = new Float64Array(NB);
      } else if (id === 'twist') op(D_TWIST, SUP.twist * r, mat.over ? 4.6 / mat.decay : 1.0);
      else if (id === 'shove') { const o = op(D_SHOVE, 2.4 * r, mat.over ? 4.6 / mat.decay : 0.8); o.ax = q.dx; o.ay = q.dy; o.az = q.dz; o.eps2 = 0.64 * r * r; }
      else if (id === 'quake') wave(r * 0.42, 0.012 + 0.034 * q.p);
      if (this.ops.length > this.max) { const cut = this.ops.length - this.max; this.ops.splice(0, cut); this.dropped += cut; }
      this.idxDirty = true;
      this.atoms.push({ kind: id, x: q.x, y: q.y, r, a: Math.atan2(q.dz, q.dx) }); this.last = { from: this.atoms.length - 1 }; this.full = true;
      return { mode: 'native', bytes, touched: 1, unit: id === 'blast' ? 'source (hollow and ring)' : 'source added', msEnc: tB - tA, msApply: clock() - tB, err: null };
    }
    prep(o, tau) {
      const m = o.mat, t = Math.max(tau, 0), r = o.r, sl = m.slump * r * r * (1 - Math.exp(-t / m.slumpT));
      switch (o.type) {
        case D_DOG: {
          const s1 = (o.sub / 1.25) ** 2, s2 = (1.15 * o.sub) ** 2, v1 = s1 + 2 * sl, v2 = s2 + 2 * sl, on = onset(m, tau);
          o.a1 = CARVE * K_IN * on * Math.pow(s1 / v1, 1.5); o.i1 = 0.5 / v1;
          o.a2 = -r * (0.1 + 0.16 * o.p) * m.eject * on * Math.pow(s2 / v2, 1.5); o.i2 = 0.5 / v2;
          break;
        }
        case D_LINE: {
          const s1 = (o.sub / 1.25) ** 2, s2 = (2.3 * o.sub) ** 2, v1 = s1 + 0.3 * sl, v2 = s2 + 0.3 * sl, on = onset(m, tau);
          o.a1 = o.amp * K_IN * on * Math.sqrt(s1 / v1); o.i1 = 0.5 / v1; o.a2 = -r * o.a * m.eject * on; o.i2 = 0.5 / v2; break;
        }
        case D_PULL: {
          const on = 1 - Math.exp(-t / (m.onset * 2.2)) + (m.over ? m.over * Math.exp(-m.decay * t) * Math.sin(m.freq * 0.7 * t) : 0);
          o.a1 = pullHeight(r, o.p) * on * (1 - (m.slump ? 1.4 * m.slump * (1 - Math.exp(-t / m.slumpT)) : 0)); break;
        }
        case D_GAIN: { const f = o.melt ? 1 - Math.exp(-t / 0.7) : ease(tau / 0.5); for (let j = 0; j < NB; j++) o.lg[j] = f * (o.melt ? meltLog(j, o.p) : shatterLog(j, o.p)); break; }
        case D_TWIST: o.th = twistAngle(o.p) * (ease(t / 0.9) + (m.over ? 0.3 * m.over * Math.exp(-m.decay * t) * Math.sin(m.freq * 0.6 * t) : 0)); break;
        case D_SHOVE: o.th = shoveReach(r, o.p) * (ease(t / 0.6) + (m.over ? 0.3 * m.over * Math.exp(-m.decay * t) * Math.sin(m.freq * 0.6 * t) : 0)); break;
        case D_WAVE: prepWave(o, tau); break;
      }
    }
    /* f at a point, in map coordinates. The shader in render.js is the walk over the live sources again, line for line;
       the store that folded sources go into is read here only, so a folded land is not drawn by the shader yet. */
    field(px, py, pz) {
      const ops = this.ops, g = this.g; let add = 0, gained = false; const y0 = py;
      /* the land ends at the map's sides: a point outside reads the land at the nearest edge, as the store does */
      px = px < 0 ? 0 : px > 1 ? 1 : px; pz = pz < 0 ? 0 : pz > 1 ? 1 : pz;
      let list = null, n = ops.length;
      if (this.useIndex) {
        if (this.idxDirty) this.reindex();
        const tx = px <= 0 ? 0 : px >= 1 ? TS - 1 : (px * TS) | 0, tz = pz <= 0 ? 0 : pz >= 1 ? TS - 1 : (pz * TS) | 0;
        list = this.idx[tz * TS + tx]; n = list.length;
      }
      for (let k = 0; k < n; k++) {
        const o = list ? ops[list[k]] : ops[n - 1 - k], dx = px - o.x, dy = o.type === D_WAVE ? 0 : py - o.h, dz = pz - o.y, d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= o.R2) continue;
        const gb = gained ? g[o.band] : 1;
        switch (o.type) {
          case D_DOG: { const w = 1 - d2 / o.R2, u = w / DOG_FADE; add += gb * (o.a1 * Math.exp(-d2 * o.i1) + o.a2 * Math.exp(-d2 * o.i2)) * (u < 1 ? u * u * (3 - 2 * u) : 1); break; }
          case D_PULL: { const w = 1 - d2 * o.iR2, b = 1 + d2 * o.ic2; add -= gb * o.a1 * w * w / (b * Math.sqrt(b)); break; }
          case D_LINE: {
            const t = clamp(dx * o.ax + dy * o.ay + dz * o.az, -o.L, o.L), qx = dx - o.ax * t, qy = (dy - o.ay * t) * o.ys, qz = dz - o.az * t, q2 = qx * qx + qy * qy + qz * qz, w = 1 - d2 * o.iR2;
            add += gb * (o.a1 * Math.exp(-q2 * o.i1) + o.a2 * Math.exp(-q2 * o.i2)) * w * w; break;
          }
          case D_WAVE: if (o.a !== 0) add -= o.a * waveU(Math.sqrt(d2) / o.sig, o.tc); break;
          case D_GAIN: { const w = 1 - d2 * o.iR2, m = w * w; if (!gained) { g.fill(1); gained = true; } for (let j = 1; j < NB; j++) g[j] *= Math.exp(m * o.lg[j]); break; }
          case D_TWIST: { const w = 1 - d2 * o.iR2, a = -o.th * w * w, c = Math.cos(a), s = Math.sin(a); px = o.x + dx * c - dz * s; pz = o.y + dx * s + dz * c; px = px < 0 ? 0 : px > 1 ? 1 : px; pz = pz < 0 ? 0 : pz > 1 ? 1 : pz; break; }
          case D_SHOVE: {
            const re2 = d2 + o.eps2, re = Math.sqrt(re2), e = Math.sqrt(o.eps2), k1 = e * (0.5 / re + 0.5 * o.eps2 / (re2 * re)), k2 = e * 0.5 / (re2 * re);
            const w = 1 - d2 * o.iR2, u = o.th * w * w, dt = dx * o.ax + dy * o.ay + dz * o.az;
            px -= u * (k1 * o.ax + k2 * dt * dx); py -= u * (k1 * o.ay + k2 * dt * dy); pz -= u * (k1 * o.az + k2 * dt * dz);
            /* a warp never reads older land from outside the map or below bedrock: the point stops at the edge */
            px = px < 0 ? 0 : px > 1 ? 1 : px; pz = pz < 0 ? 0 : pz > 1 ? 1 : pz; if (py < BED) py = BED; break;
          }
        }
      }
      /* then everything that was folded away, read from the store at the point the live sources left us at */
      const S = this.store;
      if (S !== null && S.rest && py < S.top) {
        const r = S.res, nx = S.nx, nxy = nx * S.ny, ch = S.ch;
        let fx = clamp(px * r, 0, nx - 1.001), fy = clamp((py - S.y0) * r, 0, S.ny - 1.001), fz = clamp(pz * r, 0, S.nz - 1.001);
        let ix = fx | 0, iy = fy | 0, iz = fz | 0, m = S.occ[((iz >> 3) * S.by + (iy >> 3)) * S.bx + (ix >> 3)];
        if (m & 4) {
          const tx = fx - ix, ty = fy - iy, tz = fz - iz, sx = 1 - tx, sy = 1 - ty, sz = 1 - tz, i0 = ix + nx * iy + nxy * iz;
          const w0 = sx * sy * sz, w1 = tx * sy * sz, w2 = sx * ty * sz, w3 = tx * ty * sz, w4 = sx * sy * tz, w5 = tx * sy * tz, w6 = sx * ty * tz, w7 = tx * ty * tz;
          const i1 = i0 + 1, i2 = i0 + nx, i3 = i2 + 1, i4 = i0 + nxy, i5 = i4 + 1, i6 = i4 + nx, i7 = i6 + 1, cx = ch[11], cy = ch[12], cz = ch[13];
          if (cx !== null) px += ST_QP * (cx[i0] * w0 + cx[i1] * w1 + cx[i2] * w2 + cx[i3] * w3 + cx[i4] * w4 + cx[i5] * w5 + cx[i6] * w6 + cx[i7] * w7);
          if (cy !== null) py += ST_QP * (cy[i0] * w0 + cy[i1] * w1 + cy[i2] * w2 + cy[i3] * w3 + cy[i4] * w4 + cy[i5] * w5 + cy[i6] * w6 + cy[i7] * w7);
          if (cz !== null) pz += ST_QP * (cz[i0] * w0 + cz[i1] * w1 + cz[i2] * w2 + cz[i3] * w3 + cz[i4] * w4 + cz[i5] * w5 + cz[i6] * w6 + cz[i7] * w7);
          fx = clamp(px * r, 0, nx - 1.001); fy = clamp((py - S.y0) * r, 0, S.ny - 1.001); fz = clamp(pz * r, 0, S.nz - 1.001);
          ix = fx | 0; iy = fy | 0; iz = fz | 0; m = S.occ[((iz >> 3) * S.by + (iy >> 3)) * S.bx + (ix >> 3)];
        }
        if (m & 3) {
          const tx = fx - ix, ty = fy - iy, tz = fz - iz, sx = 1 - tx, sy = 1 - ty, sz = 1 - tz, i0 = ix + nx * iy + nxy * iz;
          const w0 = sx * sy * sz, w1 = tx * sy * sz, w2 = sx * ty * sz, w3 = tx * ty * sz, w4 = sx * sy * tz, w5 = tx * sy * tz, w6 = sx * ty * tz, w7 = tx * ty * tz;
          const i1 = i0 + 1, i2 = i0 + nx, i3 = i2 + 1, i4 = i0 + nxy, i5 = i4 + 1, i6 = i4 + nx, i7 = i6 + 1;
          if (m & 1) for (let b = 0; b < 6; b++) { const c = ch[b]; if (c !== null) add += (gained ? g[b] : 1) * ST_QD * (c[i0] * w0 + c[i1] * w1 + c[i2] * w2 + c[i3] * w3 + c[i4] * w4 + c[i5] * w5 + c[i6] * w6 + c[i7] * w7); }
          if (m & 2) { if (!gained) { g.fill(1); gained = true; } for (let j = 1; j < NB; j++) { const c = ch[5 + j]; if (c !== null) g[j] *= Math.exp(ST_QL * (c[i0] * w0 + c[i1] * w1 + c[i2] * w2 + c[i3] * w3 + c[i4] * w4 + c[i5] * w5 + c[i6] * w6 + c[i7] * w7)); } }
        }
      } else if (S !== null && py < S.top) {
        const r = S.res, fx = clamp(px * r, 0, S.nx - 1.001), fy = clamp((py - S.y0) * r, 0, S.ny - 1.001), fz = clamp(pz * r, 0, S.nz - 1.001);
        const ix = fx | 0, iy = fy | 0, iz = fz | 0, m = S.occ[((iz >> 3) * S.by + (iy >> 3)) * S.bx + (ix >> 3)];
        if (m !== 0) {
          const tx = fx - ix, ty = fy - iy, tz = fz - iz, sx = 1 - tx, sy = 1 - ty, sz = 1 - tz, nx = S.nx, nxy = nx * S.ny, i0 = ix + nx * iy + nxy * iz, ch = S.ch;
          const w0 = sx * sy * sz, w1 = tx * sy * sz, w2 = sx * ty * sz, w3 = tx * ty * sz, w4 = sx * sy * tz, w5 = tx * sy * tz, w6 = sx * ty * tz, w7 = tx * ty * tz;
          const i1 = i0 + 1, i2 = i0 + nx, i3 = i2 + 1, i4 = i0 + nxy, i5 = i4 + 1, i6 = i4 + nx, i7 = i6 + 1;
          if (m & 1) for (let b = 0; b < 6; b++) { const c = ch[b]; if (c !== null) add += (gained ? g[b] : 1) * ST_QD * (c[i0] * w0 + c[i1] * w1 + c[i2] * w2 + c[i3] * w3 + c[i4] * w4 + c[i5] * w5 + c[i6] * w6 + c[i7] * w7); }
          if (m & 2) { if (!gained) { g.fill(1); gained = true; } for (let j = 1; j < NB; j++) { const c = ch[5 + j]; if (c !== null) g[j] *= Math.exp(ST_QL * (c[i0] * w0 + c[i1] * w1 + c[i2] * w2 + c[i3] * w3 + c[i4] * w4 + c[i5] * w5 + c[i6] * w6 + c[i7] * w7)); } }
          if (m & 4) {
            const cx = ch[11], cy = ch[12], cz = ch[13];
            if (cx !== null) px += ST_QP * (cx[i0] * w0 + cx[i1] * w1 + cx[i2] * w2 + cx[i3] * w3 + cx[i4] * w4 + cx[i5] * w5 + cx[i6] * w6 + cx[i7] * w7);
            if (cy !== null) py += ST_QP * (cy[i0] * w0 + cy[i1] * w1 + cy[i2] * w2 + cy[i3] * w3 + cy[i4] * w4 + cy[i5] * w5 + cy[i6] * w6 + cy[i7] * w7);
            if (cz !== null) pz += ST_QP * (cz[i0] * w0 + cz[i1] * w1 + cz[i2] * w2 + cz[i3] * w3 + cz[i4] * w4 + cz[i5] * w5 + cz[i6] * w6 + cz[i7] * w7);
          }
        }
      }
      let h;
      if (gained) { h = 0; const B = this.w.bands; for (let j = 0; j < NB; j++) h += g[j] * bilinear(B[j], px, pz); } else h = bilinear(this.w.H0, px, pz);
      /* bedrock: below it nothing carves, so a bore cannot fall out of the bottom of the world */
      return Math.min(Math.max(py - h, -K_IN) + add, y0 - BED);
    }
    /* For each of the 256 map tiles, the sources that can reach it, newest first. The same lists pack() hands the GPU, without the cap. */
    reindex() {
      const ops = this.ops, n = ops.length, idx = this.idx || (this.idx = new Array(TS * TS));
      let most = 0, sum = 0;
      for (let ty = 0; ty < TS; ty++) for (let tx = 0; tx < TS; tx++) {
        let ax = tx / TS, ay = ty / TS, bx = (tx + 1) / TS, by = (ty + 1) / TS; const l = [];
        for (let i = n - 1; i >= 0; i--) {
          const o = ops[i], cx = o.x < ax ? ax : o.x > bx ? bx : o.x, cy = o.y < ay ? ay : o.y > by ? by : o.y, dx = o.x - cx, dy = o.y - cy;
          if (dx * dx + dy * dy >= o.R2) continue;
          l.push(i);
          if (o.type === D_TWIST || o.type === D_SHOVE) { const R = Math.sqrt(o.R2); ax = Math.min(ax, o.x - R); ay = Math.min(ay, o.y - R); bx = Math.max(bx, o.x + R); by = Math.max(by, o.y + R); }
        }
        idx[ty * TS + tx] = l; sum += l.length; if (l.length > most) most = l.length;
      }
      this.idxDirty = false; this.tileMost = most; this.tileMean = sum / (TS * TS);
    }
    /* first point where a ray meets the land: origin and direction in map coordinates */
    pick(ox, oy, oz, dx, dy, dz) {
      let t = 0.05, f = 1, tp = t;
      for (let i = 0; i < 400 && t < 6; i++) {
        const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
        if (x < 0 || x > 1 || z < 0 || z > 1 || y > 0.6) { if (y < -0.04) return null; tp = t; t += 0.02; continue; }
        f = this.field(x, y, z);
        if (f < 0) { let a = tp, b = t; for (let k = 0; k < 8; k++) { const m = 0.5 * (a + b); if (this.field(ox + dx * m, oy + dy * m, oz + dz * m) < 0) b = m; else a = m; } return { x: ox + dx * a, h: oy + dy * a, y: oz + dz * a }; }
        tp = t; t += clamp(f * 0.5, 0.0012, 0.03);
      }
      return null;
    }
    frame(now) {
      let any = this.full, dead = false;
      for (const o of this.ops) {
        if (o.done) continue;
        const tau = now - o.t0;
        if (tau >= o.life) { this.prep(o, SETTLED); o.done = true; if (o.transient) { o.dead = true; dead = true; } } else this.prep(o, tau);
        any = true;
      }
      if (dead) this.ops = this.ops.filter((o) => !o.dead);
      this.full = false;
      if (any) { this.packed = false; this.idxDirty = true; }
      return any;
    }
    /* Hand the sources to the GPU: one row of numbers each, and for each of 256 map tiles the list of sources that can reach it. */
    pack() {
      const ops = this.ops, n = ops.length, D = this.data, Tl = this.tiles;
      for (let i = 0; i < n; i++) {
        const o = ops[i], k = i * DEEP_W * 4;
        D[k] = o.x; D[k + 1] = o.h; D[k + 2] = o.y; D[k + 3] = o.R2;
        D[k + 4] = o.type; D[k + 5] = o.band; D[k + 6] = o.a1; D[k + 7] = o.i1;
        D[k + 8] = o.a2; D[k + 9] = o.i2; D[k + 10] = o.L; D[k + 11] = o.ys;
        D[k + 12] = o.ax; D[k + 13] = o.ay; D[k + 14] = o.az; D[k + 15] = o.th;
        if (o.type === D_PULL) D[k + 7] = o.ic2;
        else if (o.type === D_WAVE) { D[k + 6] = o.a; D[k + 7] = 1 / o.sig; D[k + 15] = o.tc; }
        else if (o.type === D_GAIN) { D[k + 16] = o.lg[1]; D[k + 17] = o.lg[2]; D[k + 18] = o.lg[3]; D[k + 19] = o.lg[4]; D[k + 8] = o.lg[5]; }
        else if (o.type === D_SHOVE) D[k + 9] = o.eps2;
      }
      let over = 0;
      for (let ty = 0; ty < TS; ty++) for (let tx = 0; tx < TS; tx++) {
        let ax = tx / TS, ay = ty / TS, bx = (tx + 1) / TS, by = (ty + 1) / TS, c = 0; const base = (ty * TS + tx) * DEEP_K;
        for (let i = n - 1; i >= 0; i--) {
          const o = ops[i], cx = o.x < ax ? ax : o.x > bx ? bx : o.x, cy = o.y < ay ? ay : o.y > by ? by : o.y, dx = o.x - cx, dy = o.y - cy;
          if (dx * dx + dy * dy >= o.R2) continue;
          if (c >= DEEP_K) { over++; break; }
          Tl[base + c++] = i;
          if (o.type === D_TWIST || o.type === D_SHOVE) { const R = Math.sqrt(o.R2); ax = Math.min(ax, o.x - R); ay = Math.min(ay, o.y - R); bx = Math.max(bx, o.x + R); by = Math.max(by, o.y + R); }
        }
        if (c < DEEP_K) Tl[base + c] = -1;
      }
      this.crowded = over; this.packed = true;
    }
    get count() { return this.ops.length + this.dropped; }

    /* ---- Landfall additions: read-only questions a game asks of the land. Call frame(now) first, as for field(). ---- */
    /* The height of the highest ground above map point (x, z); BED where there is none. */
    topY(x, z) {
      let y = 0.56, f = this.field(x, y, z), yp = y, n = 0;
      if (f <= 0) return y;
      while (f > 0 && y > BED - 0.002 && n++ < 600) { yp = y; const st = f * 0.5; y -= st < 0.002 ? 0.002 : st > 0.008 ? 0.008 : st; f = this.field(x, y, z); }
      if (f > 0) return BED;
      let a = yp, b = y; for (let k = 0; k < 14; k++) { const m = 0.5 * (a + b); if (this.field(x, m, z) < 0) b = m; else a = m; }
      return 0.5 * (a + b);
    }
    /* The height of the ground surface (air above, ground below) nearest to yHint at map point (x, z). It looks up and
       down from the hint in steps of 0.002 for the nearest place where field() goes from ground below to air above,
       then bisects. Something standing on the land passes the height it stood at last tick, and so stays on the floor
       of a tunnel instead of jumping to the hilltop over it. Without a hint (null, undefined, NaN) it is topY(x, z). */
    groundY(x, z, yHint) {
      if (yHint == null || yHint !== yHint) return this.topY(x, z);
      const ST = 0.002, TOP = 0.6, LOW = BED - 2 * ST;
      let yu = yHint, yd = yHint, a, b;
      const f0 = this.field(x, yHint, z);
      let fu = f0, fd = f0, found = false;
      for (let n = 0; n < 400; n++) {
        const goUp = yu < TOP, goDown = yd > LOW;
        if (!goUp && !goDown) break;
        if (goDown) { const y = yd - ST, f = this.field(x, y, z); if (fd >= 0 && f < 0) { a = yd; b = y; found = true; break; } yd = y; fd = f; }
        if (goUp) { const y = yu + ST, f = this.field(x, y, z); if (fu < 0 && f >= 0) { a = y; b = yu; found = true; break; } yu = y; fu = f; }
      }
      if (!found) return f0 < 0 ? TOP : BED;
      /* a is in air, b is in ground */
      for (let k = 0; k < 12; k++) { const m = 0.5 * (a + b); if (this.field(x, m, z) < 0) b = m; else a = m; }
      return 0.5 * (a + b);
    }
    /* Unit gradient of the field at a point: on the surface this is the land's normal, pointing into the air. Four taps,
       as the shader takes it. Where the field is flat (deep in untouched ground it is a constant -K_IN) it returns
       straight up, so pushing something out "along the normal" always moves it. Returns [nx, ny, nz]; ny is vertical. */
    normal(x, y, z) {
      const e = 0.0011;
      const a = this.field(x + e, y - e, z - e), b = this.field(x - e, y - e, z + e), c = this.field(x - e, y + e, z - e), d = this.field(x + e, y + e, z + e);
      const gx = a - b - c + d, gy = -a - b + c + d, gz = -a + b - c + d, l = Math.hypot(gx, gy, gz);
      return l > 1e-9 ? [gx / l, gy / l, gz / l] : [0, 1, 0];
    }
  }

  const SETS = [
    { id: 'fourier', name: 'Fourier modes', cls: FourierSet, order: 'in any order',
      gist: 'Whole-map waves, one coefficient per grid frequency. The JPEG idea.',
      coef: 'A coefficient is the size and phase of one wave that spans the map.' },
    { id: 'wavelet', name: 'Wavelets', cls: WaveletSet, order: 'in any order for sums, in the order sent for gains',
      gist: 'Waves that also have a place and a size (CDF 9/7, the JPEG 2000 basis).',
      coef: 'A coefficient is one ripple at one place and one of six sizes.' },
    { id: 'splat', name: 'Splat atoms', cls: SplatSet, order: 'in any order',
      gist: 'Bumps, craters, trenches and rings added anywhere at any size.',
      coef: 'A coefficient is one shape: where, how wide, how tall.' },
    { id: 'green', name: "Green's atoms", cls: GreenSet, order: 'in the order sent',
      gist: 'Sources whose response is a closed-form solution: slump, ripple, twist, octave gain.',
      coef: 'A coefficient is one source: where, when, how strong, in what material.' },
    { id: 'deep', name: 'Deep field', cls: DeepSet, order: 'in the order sent',
      gist: "Green's atoms acting on a 3D field, drawn by ray marching. Cliffs can be undercut and bored.",
      coef: 'A coefficient is one source placed in space. The land is where the field they sum to crosses zero.' },
  ];

  g.TL = { DeepSet, DeepStore, ST_QD, ST_QL, ST_QP, ST_CH, DOG_FADE, D: { DOG: D_DOG, PULL: D_PULL, LINE: D_LINE, WAVE: D_WAVE, GAIN: D_GAIN, TWIST: D_TWIST, SHOVE: D_SHOVE }, SETTLED, BED, waveU, waveTable, WV, besselJ0, TS, DEEP_MAX, DEEP_K, DEEP_W, K_IN, N, N2, NB, WL, TAU, clamp, ease, clock, fft2, wave2f, wave2i, makeWorld, bilinear, SPELLS, SPELL_IX, MATS, SETS, SUP,
    encodeIntent, decodeIntent, refDelta, bbox, R_MIN, R_MAX, FH, MP_SIG,
    /* Landfall: what a game needs that Landforge kept to itself */
    encodeIntent3, decodeIntent3, H_LO, H_SPAN, CARVE };
})(typeof window !== 'undefined' ? window : globalThis);
