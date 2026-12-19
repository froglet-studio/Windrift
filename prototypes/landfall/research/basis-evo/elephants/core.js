/* Elephants and people: the learning core, shared by the page and the Node check. Global EP. */
(function (g) {
  'use strict';
  const TAU = Math.PI * 2;
  const M = 24, NM = 2 * M + 1; // harmonics -M..M; index m + M; a_0 is held at 0 (atoms have zero mean)
  // Outlines, drawn by hand on a 2 x 2 box, y up, traced counter-clockwise.
  const ELEPHANT = [[0.5,0.5],[0.1,0.62],[-0.2,0.6],[-0.4,0.72],[-0.62,0.64],[-0.76,0.42],[-0.86,0.1],[-0.93,-0.25],
    [-1.0,-0.5],[-0.93,-0.64],[-0.8,-0.56],[-0.76,-0.3],[-0.7,-0.06],[-0.58,0.02],[-0.44,-0.06],[-0.38,-0.22],
    [-0.38,-0.66],[-0.1,-0.66],[-0.1,-0.4],[0.14,-0.42],[0.24,-0.44],[0.24,-0.66],[0.52,-0.66],[0.56,-0.3],[0.66,-0.02],
    [0.7,0.16],[0.92,-0.06],[0.95,0.04],[0.72,0.32],[0.62,0.45]];
  const PERSON = [[0,0.95],[-0.2,0.88],[-0.28,0.7],[-0.2,0.52],[-0.35,0.48],[-0.85,0.38],[-0.92,0.25],[-0.85,0.12],
    [-0.35,0.2],[-0.32,-0.2],[-0.5,-0.85],[-0.42,-0.98],[-0.15,-0.95],[0,-0.45],[0.15,-0.95],[0.42,-0.98],[0.5,-0.85],
    [0.32,-0.2],[0.35,0.2],[0.85,0.12],[0.92,0.25],[0.85,0.38],[0.35,0.48],[0.2,0.52],[0.28,0.7],[0.2,0.88]];

  /* n points evenly spaced along a closed polygon, centred on its arc-length centroid, scaled to radius ~0.95. */
  function resample(poly, n) {
    const L = [], P = poly.concat([poly[0]]);
    let tot = 0;
    for (let i = 0; i < poly.length; i++) { const d = Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]); L.push(d); tot += d; }
    const out = [];
    let seg = 0, acc = 0;
    for (let j = 0; j < n; j++) {
      const s = (j / n) * tot;
      while (acc + L[seg] < s) { acc += L[seg]; seg++; }
      const f = (s - acc) / L[seg];
      out.push([P[seg][0] + f * (P[seg + 1][0] - P[seg][0]), P[seg][1] + f * (P[seg + 1][1] - P[seg][1])]);
    }
    let cx = 0, cy = 0;
    for (const p of out) { cx += p[0]; cy += p[1]; }
    cx /= n; cy /= n;
    let r = 0;
    for (const p of out) { p[0] -= cx; p[1] -= cy; r = Math.max(r, Math.hypot(p[0], p[1])); }
    for (const p of out) { p[0] *= 0.95 / r; p[1] *= 0.95 / r; }
    return out;
  }

  const S = 256; // samples of a learned curve
  const CT = new Float64Array(NM * S), ST = new Float64Array(NM * S);
  for (let m = -M; m <= M; m++) for (let j = 0; j < S; j++) { CT[(m + M) * S + j] = Math.cos(m * TAU * j / S); ST[(m + M) * S + j] = Math.sin(m * TAU * j / S); }

  function circle(r) { const a = { re: new Float64Array(NM), im: new Float64Array(NM) }; a.re[M + 1] = r; return a; }
  function curve(a, out) {
    out = out || { x: new Float64Array(S), y: new Float64Array(S) };
    out.x.fill(0); out.y.fill(0);
    for (let m = -M; m <= M; m++) {
      const ar = a.re[m + M], ai = a.im[m + M];
      if (!ar && !ai) continue;
      const o = (m + M) * S;
      for (let j = 0; j < S; j++) { const c = CT[o + j], s = ST[o + j]; out.x[j] += ar * c - ai * s; out.y[j] += ar * s + ai * c; }
    }
    return out;
  }
  /* The certificate pieces of one shape: D = min |a1 +- a-1|, T = sum over |m| >= 2 of |a_m|. */
  function cert(a) {
    const r1 = a.re[M + 1], i1 = a.im[M + 1], r2 = a.re[M - 1], i2 = a.im[M - 1];
    const dp = Math.hypot(r1 + r2, i1 + i2), dm = Math.hypot(r1 - r2, i1 - i2);
    let T = 0;
    for (let m = -M; m <= M; m++) if (Math.abs(m) >= 2) T += Math.hypot(a.re[m + M], a.im[m + M]);
    return { D: Math.min(dp, dm), plus: dp <= dm, T };
  }
  /* Joint certificate for elephants and people sharing one lattice (odd |k| elephants, even |k| people):
     Q = sum over |m| >= 2 of max(|aE_m|, |aP_m|) must stay below min(DE, DP). Returns Q / min(DE, DP). */
  function jointQ(aE, aP) {
    let Q = 0;
    for (let m = -M; m <= M; m++) if (Math.abs(m) >= 2) Q += Math.max(Math.hypot(aE.re[m + M], aE.im[m + M]), Math.hypot(aP.re[m + M], aP.im[m + M]));
    return Q;
  }
  function jointRatio(aE, aP) { return jointQ(aE, aP) / Math.min(cert(aE).D, cert(aP).D); }

  function adamState() { return { mr: new Float64Array(NM), mi: new Float64Array(NM), vr: new Float64Array(NM), vi: new Float64Array(NM), t: 0 }; }

  /* One training step on both shapes. opts: { rho, lam, beta, lr }. Returns the loss parts. */
  function makeTrainer(targets) {
    const st = [adamState(), adamState()], cv = [curve(circle(0)), curve(circle(0))];
    // each outline's own Fourier series when traced at constant speed: the "correspondence" pull
    const four = targets.map((Q) => dft(Q.map((q) => q[0]), Q.map((q) => q[1]), M));
    const gx = new Float64Array(S), gy = new Float64Array(S);
    function shapeGrad(a, k, Q, gr, gi) {
      const c = curve(a, cv[k]);
      gx.fill(0); gy.fill(0);
      let L = 0;
      const nq = Q.length;
      for (let j = 0; j < S; j++) { // every point of the curve near the outline
        let best = 1e9, bi = 0;
        for (let i = 0; i < nq; i++) { const dx = c.x[j] - Q[i][0], dy = c.y[j] - Q[i][1], d = dx * dx + dy * dy; if (d < best) { best = d; bi = i; } }
        L += best / S; gx[j] += 2 * (c.x[j] - Q[bi][0]) / S; gy[j] += 2 * (c.y[j] - Q[bi][1]) / S;
      }
      for (let i = 0; i < nq; i++) { // every point of the outline near the curve
        let best = 1e9, bj = 0;
        for (let j = 0; j < S; j++) { const dx = c.x[j] - Q[i][0], dy = c.y[j] - Q[i][1], d = dx * dx + dy * dy; if (d < best) { best = d; bj = j; } }
        L += best / nq; gx[bj] += 2 * (c.x[bj] - Q[i][0]) / nq; gy[bj] += 2 * (c.y[bj] - Q[i][1]) / nq;
      }
      for (let m = -M; m <= M; m++) { // dL/da_m = sum_j g_j conj(e^{i m t_j})
        if (m === 0) continue;
        const o = (m + M) * S;
        let sr = 0, si = 0;
        for (let j = 0; j < S; j++) { const c0 = CT[o + j], s0 = ST[o + j]; sr += gx[j] * c0 + gy[j] * s0; si += gy[j] * c0 - gx[j] * s0; }
        gr[m + M] = sr; gi[m + M] = si;
      }
      return L;
    }
    return function step(A, opts) {
      const grads = A.map(() => ({ r: new Float64Array(NM), i: new Float64Array(NM) }));
      const Ls = A.map((a, k) => shapeGrad(a, k, targets[k], grads[k].r, grads[k].i));
      const Cs = A.map((a, k) => { // correspondence: sum |a_m - c_m|^2 (Parseval: mean squared distance at matching t)
        let L = 0;
        const c = four[k], w = opts.wc;
        for (let m = -M; m <= M; m++) {
          if (m === 0) continue;
          const dr = a.re[m + M] - c.re[m + M], di = a.im[m + M] - c.im[m + M];
          L += dr * dr + di * di;
          grads[k].r[m + M] = grads[k].r[m + M] * opts.wch + 2 * w * dr; grads[k].i[m + M] = grads[k].i[m + M] * opts.wch + 2 * w * di;
        }
        return L;
      });
      // basis penalty on the joint certificate ratio q = sum_m max(|aE_m|, |aP_m|) / min(DE, DP)
      const c = A.map(cert), Q = jointQ(A[0], A[1]), di = c[0].D <= c[1].D ? 0 : 1, D = c[di].D, q = Q / D;
      const over = Math.max(0, q - opts.rho), pen = opts.lam * over * over;
      if (over > 0) {
        const k0 = 2 * opts.lam * over;
        for (let m = -M; m <= M; m++) {
          if (Math.abs(m) < 2) continue;
          const nE = Math.hypot(A[0].re[m + M], A[0].im[m + M]), nP = Math.hypot(A[1].re[m + M], A[1].im[m + M]);
          const k = nE >= nP ? 0 : 1, a = A[k], n = Math.max(nE, nP) || 1e-12;
          grads[k].r[m + M] += (k0 / D) * a.re[m + M] / n; grads[k].i[m + M] += (k0 / D) * a.im[m + M] / n;
        }
        const a = A[di], s = c[di].plus ? 1 : -1;
        const wr = a.re[M + 1] + s * a.re[M - 1], wi = a.im[M + 1] + s * a.im[M - 1], wn = Math.hypot(wr, wi) || 1e-12;
        const f = -k0 * Q / (D * D);
        grads[di].r[M + 1] += f * wr / wn; grads[di].i[M + 1] += f * wi / wn;
        grads[di].r[M - 1] += f * s * wr / wn; grads[di].i[M - 1] += f * s * wi / wn;
      }
      for (let k = 0; k < A.length; k++) { // smoothness, then Adam
        const a = A[k], gk = grads[k], s = st[k];
        s.t++;
        const b1 = 0.9, b2 = 0.999, lr = opts.lr;
        for (let m = -M; m <= M; m++) {
          if (m === 0) continue;
          const x = m + M;
          gk.r[x] += 2 * opts.beta * m * m * a.re[x]; gk.i[x] += 2 * opts.beta * m * m * a.im[x];
          s.mr[x] = b1 * s.mr[x] + (1 - b1) * gk.r[x]; s.mi[x] = b1 * s.mi[x] + (1 - b1) * gk.i[x];
          s.vr[x] = b2 * s.vr[x] + (1 - b2) * gk.r[x] ** 2; s.vi[x] = b2 * s.vi[x] + (1 - b2) * gk.i[x] ** 2;
          const c1 = 1 - b1 ** s.t, c2 = 1 - b2 ** s.t;
          a.re[x] -= lr * (s.mr[x] / c1) / (Math.sqrt(s.vr[x] / c2) + 1e-9);
          a.im[x] -= lr * (s.mi[x] / c1) / (Math.sqrt(s.vi[x] / c2) + 1e-9);
        }
      }
      return { shapeE: Ls[0], shapeP: Ls[1], corrE: Cs[0], corrP: Cs[1], q, pen };
    };
  }

  /* The elephant transform. c: target Fourier coefficients as {re, im} indexed n + N for |n| <= N.
     shapeOf(k) -> the coefficient set of atom k (k != 0). Solves sum_k b_k psi_k(k t) = target exactly on |n| <= N by
     walking up |n|: what smaller atoms already put at n and -n is subtracted, then a 2 x 2 system at (n, -n). */
  function transform(c, N, shapeOf) {
    const br = new Float64Array(2 * N + 1), bi = new Float64Array(2 * N + 1);
    for (let n = 1; n <= N; n++) {
      const rr = [0, 0], ri = [0, 0];
      [n, -n].forEach((f, side) => {
        for (let k = -(n - 1); k <= n - 1; k++) { // atoms with |k| < n whose harmonic m = f / k lands on f
          if (k === 0 || f % k !== 0) continue;
          const m = f / k;
          if (Math.abs(m) > M) continue;
          const a = shapeOf(k), ar = a.re[m + M], ai = a.im[m + M], xr = br[k + N], xi = bi[k + N];
          rr[side] += ar * xr - ai * xi; ri[side] += ar * xi + ai * xr;
        }
      });
      const aP = shapeOf(n), aN = shapeOf(-n);
      // [ aP_1   aN_-1 ] [b_n ]   [c_n  - r_n ]
      // [ aP_-1  aN_1  ] [b_-n] = [c_-n - r_-n]
      const A11 = [aP.re[M + 1], aP.im[M + 1]], A12 = [aN.re[M - 1], aN.im[M - 1]];
      const A21 = [aP.re[M - 1], aP.im[M - 1]], A22 = [aN.re[M + 1], aN.im[M + 1]];
      const y1 = [c.re[n + N] - rr[0], c.im[n + N] - ri[0]], y2 = [c.re[-n + N] - rr[1], c.im[-n + N] - ri[1]];
      const mul = (p, q) => [p[0] * q[0] - p[1] * q[1], p[0] * q[1] + p[1] * q[0]];
      const sub = (p, q) => [p[0] - q[0], p[1] - q[1]];
      const div = (p, q) => { const d = q[0] * q[0] + q[1] * q[1] || 1e-30; return [(p[0] * q[0] + p[1] * q[1]) / d, (p[1] * q[0] - p[0] * q[1]) / d]; };
      const det = sub(mul(A11, A22), mul(A12, A21));
      const x1 = div(sub(mul(y1, A22), mul(A12, y2)), det), x2 = div(sub(mul(A11, y2), mul(A21, y1)), det);
      br[n + N] = x1[0]; bi[n + N] = x1[1]; br[-n + N] = x2[0]; bi[-n + N] = x2[1];
    }
    return { re: br, im: bi };
  }

  /* Fourier coefficients |n| <= N of a closed curve given as T samples (x, y). */
  function dft(xs, ys, N) {
    const T = xs.length, re = new Float64Array(2 * N + 1), im = new Float64Array(2 * N + 1);
    for (let n = -N; n <= N; n++) {
      let sr = 0, si = 0;
      for (let j = 0; j < T; j++) { const t = -n * TAU * j / T, c = Math.cos(t), s = Math.sin(t); sr += xs[j] * c - ys[j] * s; si += xs[j] * s + ys[j] * c; }
      re[n + N] = sr / T; im[n + N] = si / T;
    }
    return { re, im };
  }

  g.EP = { TAU, M, NM, S, ELEPHANT, PERSON, resample, circle, curve, cert, jointQ, jointRatio, makeTrainer, transform, dft };
})(typeof window !== 'undefined' ? window : globalThis);
