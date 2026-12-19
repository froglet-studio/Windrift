/* ============================================================================
   TUMULT: LANDFALL — lf-site.js (sim)
   The board becomes a site: a mission spec's graph board laid on the land.

     LF.Site.build(spec, opts) -> site      plain data, the m.lf.site of ARCHITECTURE.md
     LF.Site.world(site)       -> { seed, H0, bands, water }   the TL world, authored from the site alone
     LF.Site.heights(site)     -> Float32Array(65536)          the same H0 without the bands (maps, checks)
     padOf, nearestPad, kindAt, startPos, spawnPos, floodStep, inFence, clampFence, addScour

   Everything is written from the board's nodes and edges, never from a mission's name. No DOM, no clock,
   no library randomness: the only randomness is a hash of the site's seed kept inside this file, so the
   engine's streams are never drawn. docs/site.md describes every field and every number below.
   ========================================================================== */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const N = 256;
  const N2 = N * N;

  /* The constants of ARCHITECTURE.md, read from LF.K when lf-core.js is loaded; these are the same numbers. */
  const DEF = {
    SPACE: 0.08,
    PILOT_R: 0.006,
    SLOPE_FREE: 0.35,
    SLOPE_MAX: 1.4,
    LEDGE_H: 0.035,
    FLOOD_STEP: 0.012,
    SCOUR_R: 0.036,
    FENCE: 0.12,
  };
  const K = (k) => {
    const v = LF.K && LF.K[k];
    return typeof v === 'number' ? v : DEF[k];
  };

  /* The generator's own numbers. Lengths are map units (1 = 100 m) unless a comment says "of r" (pad radius). */
  const TUNE = {
    PAD_R: 0.4, // pad radius, in SPACE
    CORE: 0.62, // of r: a pad is level out to here (the contract asks for 0.6)
    TOP: 0.78, // of r: a plateau's flat top ends here ...
    FOOT: 1.22, // of r: ... and its cliff reaches the ground here
    APRON: 1.7, // of r: out to here the ground round a plateau is held LEDGE_H below its top
    APRON_END: 2.4, // of r: where that hold has faded out
    OVERLOOK: 3.1, // of r: a ground pad nearer than this to a plateau counts as overlooked by it
    BLUR: 4, // cells: box radius (three passes) that turns the pads' cells into joined slopes
    BASE: 0.07, // level of the pads of a site without a flood
    BASE_GAP: 0.1, // the same on a site with gaps, so a 6 m trench stays above height 0
    A_PAD: 0.008, // how far pad levels follow the natural land, either way
    GRADE: 0.18, // most rise over run planned between walk-neighbours (level difference / ground between cores)
    WATER_CLEAR: 0.022, // a dry site's water plane lies this far under its lowest pad
    WATER_LEVEL: 0.075, // the water plane of a site with water pads
    WATER_DEPTH: 0.015, // a water pad lies this far under the water plane
    SHORE: 0.004, // a pad beside water stands this far above it
    GAP_DEPTH: 0.06,
    GAP_FLOOR: 0.75, // of r: half-width of a trench floor (0.6 SPACE across)
    GAP_TOP: 1.06, // of r: half-width at the lip
    GAP_LEN: 0.55, // of r: half-length of a lone gap's trench
    FLOOD_BASE: 0.05, // level of a flood's d 0 (a pad wet from the start), lowered if the board needs the room
    FLOOD_TOP: 0.215, // no planned height above this
    RISE_FROM: 0.055, // outside the board the land of a flood site starts to rise this far out ...
    RISE_SLOPE: 0.3, // ... at this slope ...
    RISE_CAP: 2.5, // ... up to this many flood steps above the last pad's level
    A_ROLL: 0.004, // rolling ground between pads (times a unit-RMS field)
    D_PAD: 0.0002, // natural detail on pads, paths and plateaux (times a unit-RMS field)
    D_OPEN: 0.0005, // natural detail elsewhere inside the fence
    ROUGH_A: 0.005, // broken ground: knobs and hollows of up to this, either way
    ROUGH_CELL: 5, // cells: size of a bump
    ROUGH_IN: 0.62, // of r: broken ground starts here ...
    ROUGH_FULL: 1.05, // of r: ... is full here ...
    ROUGH_OUT: 1.5, // of r: ... and ends here (kindAt says 'rough' inside this)
    PATH_IN: 0.3, // of r: a path between walk-neighbours is free of rolling ground this far from its line ...
    PATH_OUT: 0.8, // of r: ... and rolling ground is back in full here
    BACK_FROM: 0.01, // outside the fence the backdrop relief fades in from here ...
    BACK_FULL: 0.11, // ... to here
    SLOT: 3.2, // in PILOT_R: distance between two units set down on one pad
    RAMP_RUN: 0.9, // in SPACE: how far past the cliff's foot a recorded ramp line starts, if no pad is nearer
    RAMP_MIN: 0.5, // in SPACE: a ramp line shorter than this is too steep to be the first choice
    RAMP_TURN: Math.PI / 12, // radians: the step a ramp line is turned by when the straight way is not clear
    RAMP_CLEAR: 0.25, // of r: a ramp line keeps this far off the foot of any other plateau
    RAMP_IN: 0.01, // a ramp line starts this far inside the fence
    Y_MIN: 0.0005,
    Y_MAX: 0.2495,
  };

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const r6 = (v) => Math.round(v * 1e6) / 1e6;
  const smooth = (a, b, x) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const lin = (a, b, x) => clamp((x - a) / (b - a), 0, 1);
  /* 0 below 0, then a ramp of slope 1 eased in over w. */
  const soft = (u, w) => (u <= 0 ? 0 : u < w ? (u * u) / (2 * w) : u - w / 2);
  function distSeg(px, pz, ax, az, bx, bz) {
    const vx = bx - ax;
    const vz = bz - az;
    const l2 = vx * vx + vz * vz;
    const t = l2 > 0 ? clamp(((px - ax) * vx + (pz - az) * vz) / l2, 0, 1) : 0;
    return Math.hypot(px - ax - vx * t, pz - az - vz * t);
  }

  /* ───────────── the site's own randomness: an integer hash of the seed ───────────── */
  function mix(a) {
    a |= 0;
    a = Math.imul(a ^ (a >>> 16), 0x85ebca6b);
    a = Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
    return (a ^ (a >>> 16)) >>> 0;
  }
  /** A number in 0..1 for (seed, a, b). */
  const rnd = (seed, a, b) =>
    mix(mix((seed ^ Math.imul(a | 0, 0x9e3779b1)) | 0) ^ Math.imul(b | 0, 0x7feb352d)) / 4294967296;
  function toSeed(s) {
    if (typeof s === 'number' && isFinite(s)) return Math.floor(Math.abs(s)) >>> 0;
    const str = String(s);
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return h >>> 0;
  }

  /* ───────────── grids ───────────── */
  function land() {
    const TL = g.TL;
    if (!TL || !TL.makeWorld || !TL.bilinear) throw new Error('lf-site: the land engine (TL) must be loaded first');
    if (TL.N !== N) throw new Error('lf-site: written for a ' + N + ' grid, the land engine has ' + TL.N);
    return TL;
  }
  /** Three box passes of radius rad, edges held: close to a Gaussian of sigma rad + 0.5 cells. */
  function blur(src, rad) {
    let a = new Float32Array(src);
    let b = new Float32Array(N2);
    const w = 2 * rad + 1;
    for (let pass = 0; pass < 3; pass++) {
      for (let y = 0; y < N; y++) {
        const o = y * N;
        let s = 0;
        for (let k = -rad; k <= rad; k++) s += a[o + clamp(k, 0, N - 1)];
        for (let x = 0; x < N; x++) {
          b[o + x] = s / w;
          s += a[o + Math.min(x + rad + 1, N - 1)] - a[o + Math.max(x - rad, 0)];
        }
      }
      for (let x = 0; x < N; x++) {
        let s = 0;
        for (let k = -rad; k <= rad; k++) s += b[clamp(k, 0, N - 1) * N + x];
        for (let y = 0; y < N; y++) {
          a[y * N + x] = s / w;
          s += b[Math.min(y + rad + 1, N - 1) * N + x] - b[Math.max(y - rad, 0) * N + x];
        }
      }
    }
    return a;
  }
  /* The natural land of a seed and what is taken from it, kept for the last few seeds. A cache of a pure
     function, not state: dropping it changes nothing. */
  const NAT = [];
  function natural(seed) {
    for (const e of NAT) if (e.seed === seed) return e;
    const H0 = land().makeWorld(seed).H0;
    const low = blur(H0, 16);
    const mid = blur(H0, 7);
    const fin = blur(H0, 1);
    const roll = new Float32Array(N2);
    const det = new Float32Array(N2);
    let sr = 0;
    let sd = 0;
    for (let i = 0; i < N2; i++) {
      roll[i] = mid[i] - low[i];
      det[i] = H0[i] - fin[i];
      sr += roll[i] * roll[i];
      sd += det[i] * det[i];
    }
    const kr = 1 / Math.sqrt(sr / N2 || 1);
    const kd = 1 / Math.sqrt(sd / N2 || 1);
    // unit RMS, and no spike past 2 (rolling ground) or 3 (detail) of it, so an amplitude is a promise
    for (let i = 0; i < N2; i++) {
      roll[i] = clamp(roll[i] * kr, -2, 2);
      det[i] = clamp(det[i] * kd, -3, 3);
    }
    const e = { seed, H0, low, roll, det };
    NAT.unshift(e);
    if (NAT.length > 8) NAT.pop();
    return e;
  }
  /** The six octave maps of a height grid, exactly as the land engine makes its own (core.js makeBands). */
  function makeBands(H0) {
    const TL = land();
    if (typeof TL.makeBands === 'function') return TL.makeBands(H0);
    const NB = TL.NB || 6;
    const re = new Float32Array(H0);
    const im = new Float32Array(N2);
    TL.fft2(re, im, false);
    const bands = [];
    for (let j = 0; j < NB; j++) {
      const br = new Float32Array(N2);
      const bi = new Float32Array(N2);
      for (let ky = 0; ky < N; ky++)
        for (let kx = 0; kx < N; kx++) {
          const k = Math.hypot(Math.min(kx, N - kx), Math.min(ky, N - ky));
          const t = Math.min(k < 1 ? 0 : Math.log2(k), NB - 1);
          const w = Math.max(0, 1 - Math.abs(t - j));
          if (w > 0) {
            const i = ky * N + kx;
            br[i] = re[i] * w;
            bi[i] = im[i] * w;
          }
        }
      TL.fft2(br, bi, true);
      bands.push(br);
    }
    return bands;
  }

  /* ───────────── reading a site ───────────── */
  const padList = (site) =>
    Object.keys(site.pads)
      .map((k) => site.pads[k])
      .sort((a, b) => a.id - b.id);
  const isFlood = (site) => !!(site.flood && site.flood.max > 0);
  /** The height the land is planned at where a pad stands: a gap's is its lip, not its floor. */
  const levelOf = (p) => (p.kind === 'gap' ? p.rimY : p.y);

  /**
   * Everything the land and the queries need about the pads, worked out once for each site object and kept
   * beside it (not in it): a site's pads and edges are never edited once it is built.
   */
  const LAYOUTS = new WeakMap();
  function layout(site) {
    let L = LAYOUTS.get(site.pads);
    if (!L) LAYOUTS.set(site.pads, (L = layoutOf(site)));
    return L;
  }
  function layoutOf(site) {
    const pads = padList(site);
    const ground = pads.filter((p) => !p.height);
    const high = pads.filter((p) => p.height);
    const segs = []; // every walk edge between two ground pads
    const paths = []; // those a pilot walks: neither end is water or a gap
    for (const [a, b] of site.edges) {
      const pa = site.pads[a];
      const pb = site.pads[b];
      if (!pa || !pb || pa.height || pb.height) continue;
      const s = {
        ax: pa.x,
        az: pa.z,
        bx: pb.x,
        bz: pb.z,
        x0: Math.min(pa.x, pb.x),
        x1: Math.max(pa.x, pb.x),
        z0: Math.min(pa.z, pb.z),
        z1: Math.max(pa.z, pb.z),
      };
      segs.push(s);
      if (pa.kind !== 'water' && pa.kind !== 'gap' && pb.kind !== 'water' && pb.kind !== 'gap') paths.push(s);
    }
    return { pads, ground, high, segs, paths, rough: ground.filter((p) => p.kind === 'rough') };
  }
  function nearestOf(list, x, z) {
    let best = null;
    let bd = Infinity;
    for (const p of list) {
      const d = (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    return best ? { pad: best, d: Math.sqrt(bd) } : null;
  }
  /** Distance from a point to the walk graph: the nearest ground pad's centre or walk edge. */
  function graphDist(L, x, z, dPad) {
    return segDist(L.segs, x, z, dPad);
  }
  /** Distance from a point to the nearest of some segments, or `cap` if none is nearer than that. */
  function segDist(segs, x, z, cap) {
    let d = cap;
    for (const s of segs) {
      // a segment whose box is further off than the best so far cannot be nearer
      if (x < s.x0 - d || x > s.x1 + d || z < s.z0 - d || z > s.z1 + d) continue;
      const e = distSeg(x, z, s.ax, s.az, s.bx, s.bz);
      if (e < d) d = e;
    }
    return d;
  }

  /* ───────────── the land ───────────── */
  /**
   * Broken ground, in -1..1: every ROUGH_CELL cells a knob or a hollow 0.6 to 1 high, joined smoothly, from the
   * site's own hash. Next-door ones differ by up to 2, so with ROUGH_A the steps are 0.6 to 1 m.
   */
  function bump(seed, ix, iy) {
    const cell = TUNE.ROUGH_CELL;
    const fx = ix / cell;
    const fy = iy / cell;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const u = tx * tx * (3 - 2 * tx);
    const w = ty * ty * (3 - 2 * ty);
    const at = (x, y) => {
      // knobs and hollows mostly take turns, so no patch of rough ground comes out smooth by chance
      const turn = ((x + y) & 1) === 0 ? 1 : -1;
      return (rnd(seed, x * 2 + 1, y * 2 + 77) < 0.3 ? -turn : turn) * (0.6 + 0.4 * rnd(seed, x * 2, y * 2 + 78));
    };
    const a = at(x0, y0);
    const b = at(x0 + 1, y0);
    const c = at(x0, y0 + 1);
    const d = at(x0 + 1, y0 + 1);
    const top = a + (b - a) * u;
    return top + (c + (d - c) * u - top) * w;
  }

  /**
   * The base height grid of a site: natural land, pulled to the pads. Reads only the site (seed, pads, edges,
   * gaps, fence, water0, flood.base and flood.max), so a saved mission gets the same land back.
   */
  function author(site) {
    land();
    const nat = natural(site.seed);
    const L = layoutOf(site); // worked out afresh: the land must follow the site as it is now
    const LEDGE = K('LEDGE_H');
    const FS = K('FLOOD_STEP');
    const flood = isFlood(site);
    const hasWater = L.ground.some((p) => p.kind === 'water');
    const upOnly = flood || hasWater; // nothing may dip under a water line that means something
    const W0 = site.water0;
    const fence = site.fence;
    const H = new Float32Array(N2);
    if (!L.ground.length) {
      // nothing to lay: the natural land, held inside the range every other site keeps
      for (let i = 0; i < N2; i++) H[i] = clamp(nat.H0[i], TUNE.Y_MIN, TUNE.Y_MAX);
      return H;
    }

    // 1. each cell takes the level of its nearest ground pad; a blur turns the cells' steps into slopes
    const V = new Float32Array(N2);
    const DN = new Float32Array(N2);
    const NI = new Uint16Array(N2);
    for (let iy = 0; iy < N; iy++)
      for (let ix = 0; ix < N; ix++) {
        const x = ix / N;
        const z = iy / N;
        let bi = 0;
        let bd = Infinity;
        for (let k = 0; k < L.ground.length; k++) {
          const p = L.ground[k];
          const d = (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z);
          if (d < bd) {
            bd = d;
            bi = k;
          }
        }
        const i = iy * N + ix;
        bd = Math.sqrt(bd);
        V[i] = levelOf(L.ground[bi]);
        DN[i] = bd;
        NI[i] = bi;
      }
    const VB = blur(V, TUNE.BLUR);

    // the backdrop outside the fence: the natural land at full relief, levelled to the board
    let ref = 0;
    let nRef = 0;
    let mean = 0;
    for (const p of L.ground) mean += levelOf(p);
    mean /= L.ground.length;
    const outOf = (x, z) =>
      Math.hypot(Math.max(fence.x0 - x, 0, x - fence.x1), Math.max(fence.z0 - z, 0, z - fence.z1));
    for (let iy = 0; iy < N; iy += 2)
      for (let ix = 0; ix < N; ix += 2) {
        const df = outOf(ix / N, iy / N);
        if (df > 0 && df < TUNE.BACK_FULL) {
          ref += nat.H0[iy * N + ix];
          nRef++;
        }
      }
    if (nRef) ref /= nRef;
    else for (let i = 0; i < N2; i += 7) ref += nat.H0[i] / Math.ceil(N2 / 7);
    const backLevel = mean + (site.ground === 'sea' ? -0.015 : site.ground === 'land' ? 0.015 : 0);
    const capY = flood ? site.flood.base + (site.flood.max + TUNE.RISE_CAP) * FS : 0;

    for (let iy = 0; iy < N; iy++)
      for (let ix = 0; ix < N; ix++) {
        const i = iy * N + ix;
        const x = ix / N;
        const z = iy / N;
        const pad = L.ground[NI[i]];
        const r = pad.r;
        const d = DN[i];
        // 2. the plan: joined slopes, and the pad itself exactly level
        let h = VB[i];
        h += (levelOf(pad) - h) * (1 - smooth(TUNE.CORE * r, r, d));
        // 3. outside the board a flood site rises away from the water, by the distance from the walk graph
        //    (only worked out where it can matter). A water pad at the board's edge is left open to the fence.
        if (flood && h < capY && d > TUNE.RISE_FROM)
          h = Math.min(capY, h + TUNE.RISE_SLOPE * soft(graphDist(L, x, z, d) - TUNE.RISE_FROM, 0.02));
        // 4. rolling ground between pads, kept off the pads and off the paths between walk-neighbours
        let open = smooth(0.9 * r, 1.7 * r, d);
        if (open > 0) open *= smooth(TUNE.PATH_IN * r, TUNE.PATH_OUT * r, segDist(L.paths, x, z, TUNE.PATH_OUT * r));
        let roll = nat.roll[i];
        if (upOnly) roll = Math.max(0, roll);
        let rho = open;
        if (hasWater && !flood) rho *= smooth(W0 - 0.001, W0 + 0.004, h);
        h += rho * TUNE.A_ROLL * roll;
        // 5. natural detail on top
        h += (TUNE.D_PAD + (TUNE.D_OPEN - TUNE.D_PAD) * open) * nat.det[i];
        // 6. broken ground round rough pads
        if (L.rough.length) {
          let env = 0;
          for (const p of L.rough) {
            const dr = Math.hypot(p.x - x, p.z - z);
            if (dr >= TUNE.ROUGH_OUT * p.r) continue;
            const e =
              smooth(TUNE.ROUGH_IN * p.r, TUNE.ROUGH_FULL * p.r, dr) *
              (1 - smooth(1.25 * p.r, TUNE.ROUGH_OUT * p.r, dr));
            if (e > env) env = e;
          }
          if (env > 0) {
            const b = bump(site.seed, ix, iy);
            h += env * TUNE.ROUGH_A * b; // either way, flood or not: a hollow among the knobs is at most a puddle
          }
        }
        // 7. plateaux: the ground round each is held a ledge below its top, then the tops stand up from it
        //    (two that touch make one massif with a notch between them, never a cut top)
        if (L.high.length) {
          for (const p of L.high) {
            const dh = Math.hypot(p.x - x, p.z - z);
            const lim = p.y - LEDGE;
            if (dh < TUNE.APRON_END * p.r && h > lim)
              h += (lim - h) * (1 - smooth(TUNE.APRON * p.r, TUNE.APRON_END * p.r, dh));
          }
          let up = 0;
          for (const p of L.high) {
            const dh = Math.hypot(p.x - x, p.z - z);
            if (dh >= TUNE.FOOT * p.r) continue;
            const top = p.y + TUNE.D_PAD * nat.det[i];
            up = Math.max(up, (top - h) * (1 - lin(TUNE.TOP * p.r, TUNE.FOOT * p.r, dh)));
          }
          h += up;
        }
        // 8. gaps: trenches cut straight down
        for (const c of site.gaps) {
          const vx = c.x2 - c.x1;
          const vz = c.z2 - c.z1;
          const l2 = vx * vx + vz * vz;
          const t = l2 > 0 ? clamp(((x - c.x1) * vx + (z - c.z1) * vz) / l2, 0, 1) : 0;
          const dc = Math.hypot(x - c.x1 - vx * t, z - c.z1 - vz * t);
          if (dc >= c.r) continue;
          const floor = c.y1 + (c.y2 - c.y1) * t;
          if (h > floor) h += (floor - h) * (1 - lin(c.rFloor, c.r, dc));
        }
        // 9. beyond the fence, the backdrop
        const df = outOf(x, z);
        if (df > TUNE.BACK_FROM) {
          const m = smooth(TUNE.BACK_FROM, TUNE.BACK_FULL, df);
          const back = backLevel + (nat.H0[i] - ref);
          h += m * (flood ? Math.max(0, back - h) : back - h);
        }
        H[i] = clamp(h, TUNE.Y_MIN, TUNE.Y_MAX);
      }
    return H;
  }

  /* ───────────── building a site from a spec ───────────── */
  const idsOf = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

  /** Flood sources and the flood step that takes each ground node (none where the flood cannot walk). */
  function floodPlan(spec, nodes, byId, adj) {
    const hs = spec.hazardSpread;
    const walk = (n) => n && !n.height;
    let src = nodes.filter((n) => walk(n) && n.hazard).map((n) => n.id);
    if (hs.origin != null && walk(byId[hs.origin]) && !src.includes(byId[hs.origin].id)) src.push(byId[hs.origin].id);
    if (!src.length) {
      // none named: the walkable node farthest from where the squad arrives
      const st = idsOf(spec.starts)
        .map((id) => byId[id])
        .filter(Boolean);
      const from = st.length ? st : nodes.filter(walk).slice(0, 1);
      let mx = 0;
      let my = 0;
      for (const n of from) {
        mx += n.x / from.length;
        my += n.y / from.length;
      }
      let best = null;
      let bd = -1;
      for (const n of nodes) {
        if (!walk(n) || (n.terrain && n.terrain !== 'open' && n.terrain !== 'rough')) continue;
        const d = Math.hypot(n.x - mx, n.y - my);
        if (d > bd + 1e-9) {
          bd = d;
          best = n;
        }
      }
      if (best) src = [best.id];
    }
    src.sort((a, b) => a - b);
    // d is the flood step that takes a node. A source that is a hazard node stands in the water from the
    // start (0), as it hurts from the start at the table. A source that is not one (the origin of a flood yet
    // to come, as under the Heart) is dry until the first step (1). Each walk edge from there is one more.
    const d = {};
    for (const id of src) d[id] = byId[id].hazard ? 0 : 1;
    for (let moved = true; moved; ) {
      moved = false;
      for (const n of nodes) {
        if (d[n.id] == null) continue;
        for (const o of adj[n.id] || [])
          if (walk(byId[o]) && (d[o] == null || d[o] > d[n.id] + 1)) {
            d[o] = d[n.id] + 1;
            moved = true;
          }
      }
    }
    let dMax = 0;
    for (const k of Object.keys(d)) if (d[k] > dMax) dMax = d[k];
    return { src, d, dMax };
  }

  const S = (LF.Site = LF.Site || {});
  S.TUNE = TUNE;

  S.build = function (spec, opts) {
    opts = opts || {};
    const SPACE = K('SPACE');
    const LEDGE = K('LEDGE_H');
    const FS = K('FLOOD_STEP');
    const seed = toSeed(spec.seed != null ? spec.seed : opts.seed != null ? opts.seed : 1);
    const board = spec.board;
    const nodes = Object.keys(board.nodes)
      .map((k) => board.nodes[k])
      .sort((a, b) => a.id - b.id);
    const byId = {};
    for (const n of nodes) byId[n.id] = n;
    const warn = [];
    // T.missionSpec returns the seed beside the spec, not in it: without one every mission would get one land
    if (spec.seed == null && opts.seed == null) warn.push('no seed given: the land is that of seed 1');

    // 1. pads: node (x, y) -> map (x, z); columns run west to east
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const n of nodes) {
      x0 = Math.min(x0, n.x);
      x1 = Math.max(x1, n.x);
      y0 = Math.min(y0, n.y);
      y1 = Math.max(y1, n.y);
    }
    const cx = 0.5;
    const cz = 0.5;
    const midX = (x0 + x1) / 2;
    const midY = (y0 + y1) / 2;
    const R = TUNE.PAD_R * SPACE;
    const pads = {};
    const starts = idsOf(spec.starts);
    const spawnIds = new Set();
    for (const n of nodes) if (n.spawn) spawnIds.add(n.id);
    for (const w of spec.spawns || []) for (const id of idsOf(w.nodes)) if (byId[id]) spawnIds.add(id);
    for (const n of nodes) {
      const kind = n.terrain && ['open', 'rough', 'water', 'gap'].includes(n.terrain) ? n.terrain : 'open';
      if (n.terrain && kind !== n.terrain)
        warn.push('unknown ground "' + n.terrain + '" on node ' + n.id + ': laid as open');
      pads[n.id] = {
        id: n.id,
        label: n.label || String(n.id),
        x: r6(cx + (n.x - midX) * SPACE),
        z: r6(cz + (n.y - midY) * SPACE),
        y: 0,
        r: r6(R),
        height: !!n.height,
        kind: n.height ? 'open' : kind,
        start: starts.includes(n.id),
        spawn: spawnIds.has(n.id),
        hazard: !!n.hazard,
      };
    }
    const lo = 0.04 + R;
    const hi = 0.96 - R;
    for (const n of nodes) {
      const p = pads[n.id];
      if (p.x < lo || p.x > hi || p.z < lo || p.z > hi) {
        warn.push('the board is wider than the map: pad ' + p.label + ' moved inside');
        p.x = r6(clamp(p.x, lo, hi));
        p.z = r6(clamp(p.z, lo, hi));
      }
    }

    // walk edges between ground nodes; anything that reaches a height node is a climb
    const edges = [];
    const climbPairs = [];
    const adj = {};
    const seen = new Set();
    const link = (a, b, climb) => {
      if (!byId[a] || !byId[b] || a === b) return;
      const ha = !!byId[a].height;
      const hb = !!byId[b].height;
      if (ha && hb) return;
      const key = (ha || hb ? 'c' : 'w') + Math.min(a, b) + '-' + Math.max(a, b);
      if (seen.has(key)) return;
      seen.add(key);
      if (ha || hb) climbPairs.push(ha ? [b, a] : [a, b]);
      else if (!climb) {
        edges.push([a, b]);
        (adj[a] = adj[a] || []).push(b);
        (adj[b] = adj[b] || []).push(a);
      }
    };
    for (const e of board.edges || []) link(e[0], e[1], false);
    for (const e of board.climb || []) link(e[0], e[1], true);
    for (const k of Object.keys(adj)) adj[k].sort((a, b) => a - b);

    const ground = nodes.filter((n) => !n.height).map((n) => pads[n.id]);
    const high = nodes.filter((n) => n.height).map((n) => pads[n.id]);
    const hasGap = ground.some((p) => p.kind === 'gap');
    const hasWater = ground.some((p) => p.kind === 'water');
    const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
    const level = {}; // planned level of each ground pad (a gap's lip)
    let water0;
    let flood = { step: 0, on: false, max: 0, base: 0, sources: [] };

    if (spec.hazardSpread && ground.length) {
      // 2a. a flood: levels step up with d, the flood step that takes each pad
      const fp = floodPlan(spec, nodes, byId, adj);
      const need = (fp.dMax + 1 + 0.3) * FS + LEDGE + (high.length ? 0 : -LEDGE);
      let base = Math.min(TUNE.FLOOD_BASE, TUNE.FLOOD_TOP - need);
      if (base < 0.012) {
        warn.push('the flood has more steps than the land has height: the last pads and plateaux are squeezed');
        base = 0.012;
      }
      for (const p of ground) {
        const d = fp.d[p.id] != null ? fp.d[p.id] : fp.dMax + 2; // out of the flood's walk: above its last step
        p.d = d;
        level[p.id] = base + d * FS;
      }
      water0 = base + 0.3 * FS;
      flood = { step: 0, on: !spec.hazardSpread.dormant, max: fp.dMax + 1, base: r6(base), sources: fp.src };
    } else if (ground.length) {
      // 2b. no flood: levels follow the natural land's broad shape, eased until walk-neighbours join gently
      const nat = natural(seed);
      const TL = land();
      const dev = ground.map((p) => TL.bilinear(nat.low, p.x, p.z));
      const m = dev.reduce((s, v) => s + v, 0) / dev.length;
      let top = 1e-6;
      for (let i = 0; i < dev.length; i++) {
        dev[i] -= m;
        top = Math.max(top, Math.abs(dev[i]));
      }
      const k = Math.min(TUNE.A_PAD / top, 1);
      const base = hasWater ? TUNE.WATER_LEVEL + TUNE.SHORE : hasGap ? TUNE.BASE_GAP : TUNE.BASE;
      const fixed = {};
      ground.forEach((p, i) => {
        level[p.id] = hasWater ? base + (dev[i] * k + TUNE.A_PAD) * 0.5 : base + dev[i] * k;
      });
      if (hasWater) {
        const wet = ground.filter((p) => p.kind === 'water');
        for (const p of ground) {
          if (p.kind === 'water') {
            level[p.id] = TUNE.WATER_LEVEL - TUNE.WATER_DEPTH;
            fixed[p.id] = true;
          } else if (wet.some((w) => dist(w, p) < 1.5 * SPACE || (adj[p.id] || []).includes(w.id))) {
            level[p.id] = TUNE.WATER_LEVEL + TUNE.SHORE; // a shore pad, so the bed shelves gently
            fixed[p.id] = true;
          }
        }
      }
      for (let it = 0; it < 80; it++) {
        let moved = false;
        for (const [a, b] of edges) {
          const pa = pads[a];
          const pb = pads[b];
          if (pa.kind === 'water' || pb.kind === 'water') continue;
          const L = dist(pa, pb);
          const lim = TUNE.GRADE * Math.max(L - 2 * TUNE.CORE * R, 0.3 * L);
          const over = Math.abs(level[a] - level[b]) - lim;
          if (over <= 1e-7) continue;
          const s = level[a] > level[b] ? 1 : -1;
          const fa = fixed[a] ? 0 : fixed[b] ? 1 : 0.5;
          const fb = fixed[b] ? 0 : fixed[a] ? 1 : 0.5;
          level[a] -= s * over * fa;
          level[b] += s * over * fb;
          moved = moved || fa + fb > 0;
        }
        if (!moved) break;
      }
      let low = Infinity;
      for (const p of ground) low = Math.min(low, p.kind === 'gap' ? level[p.id] - TUNE.GAP_DEPTH : level[p.id]);
      water0 = hasWater ? TUNE.WATER_LEVEL : Math.max(0.001, low - TUNE.WATER_CLEAR);
    } else {
      water0 = 0.001;
      warn.push('the board has no ground node');
    }
    for (const p of ground) {
      if (p.kind === 'gap') {
        p.rimY = r6(level[p.id]);
        p.y = r6(Math.max(TUNE.Y_MIN + 0.004, level[p.id] - TUNE.GAP_DEPTH));
      } else p.y = r6(level[p.id]);
    }

    // 3. height nodes: a ledge above the highest pad each overlooks, and above a flood's last step
    const finalWater = flood.max > 0 ? water0 + flood.max * FS : -Infinity;
    for (const p of high) {
      let ref = -Infinity;
      for (const [a, b] of climbPairs) if (b === p.id) ref = Math.max(ref, level[a]);
      for (const q of ground) if (dist(p, q) < TUNE.OVERLOOK * R) ref = Math.max(ref, level[q.id]);
      if (ref === -Infinity) {
        const near = nearestOf(ground, p.x, p.z);
        ref = near ? level[near.pad.id] : TUNE.BASE;
      }
      p.y = r6(Math.min(TUNE.Y_MAX - 0.002, Math.max(ref, finalWater) + LEDGE));
    }

    // gaps: one trench a gap pad, and one along each walk edge between two gap pads (a fissure)
    const gaps = [];
    for (const p of ground) {
      if (p.kind !== 'gap') continue;
      const joined = (adj[p.id] || []).some((o) => pads[o].kind === 'gap');
      // a lone gap lies across the squad's way west to east, turned a little by the seed
      const ang = Math.PI / 2 + (rnd(seed, p.id, 911) - 0.5) * 0.9;
      const len = joined ? 0 : TUNE.GAP_LEN * R;
      gaps.push({
        x1: r6(p.x - Math.cos(ang) * len),
        z1: r6(p.z - Math.sin(ang) * len),
        x2: r6(p.x + Math.cos(ang) * len),
        z2: r6(p.z + Math.sin(ang) * len),
        r: r6(TUNE.GAP_TOP * R),
        rFloor: r6(TUNE.GAP_FLOOR * R),
        y1: p.y,
        y2: p.y,
        node: p.id,
      });
    }
    for (const [a, b] of edges)
      if (pads[a].kind === 'gap' && pads[b].kind === 'gap')
        gaps.push({
          x1: pads[a].x,
          z1: pads[a].z,
          x2: pads[b].x,
          z2: pads[b].z,
          r: r6(TUNE.GAP_TOP * R),
          rFloor: r6(TUNE.GAP_FLOOR * R),
          y1: pads[a].y,
          y2: pads[b].y,
          node: a,
        });

    // 7. fence, weather, the page
    let fx0 = Infinity;
    let fx1 = -Infinity;
    let fz0 = Infinity;
    let fz1 = -Infinity;
    for (const n of nodes) {
      const p = pads[n.id];
      fx0 = Math.min(fx0, p.x);
      fx1 = Math.max(fx1, p.x);
      fz0 = Math.min(fz0, p.z);
      fz1 = Math.max(fz1, p.z);
    }
    const F = K('FENCE');
    const fence = {
      x0: r6(clamp(fx0 - F, 0.04, 0.96)),
      z0: r6(clamp(fz0 - F, 0.04, 0.96)),
      x1: r6(clamp(fx1 + F, 0.04, 0.96)),
      z1: r6(clamp(fz1 + F, 0.04, 0.96)),
    };
    const place = spec.place || {};
    const pageId = spec.page || board.page || null;
    const T = g.T;
    const page =
      pageId && T
        ? (T.PAGE_BY && T.PAGE_BY[pageId]) || (T.ATLAS || []).concat(T.BIG_ATLAS || []).find((q) => q.id === pageId)
        : null;
    const grounds = ['land', 'sea', 'air'];
    const groundOf = grounds.includes(spec.ground)
      ? spec.ground
      : page && grounds.includes(page.ground)
        ? page.ground
        : 'land';

    const site = {
      v: 1,
      seed,
      cx,
      cz,
      page: pageId,
      pageName: page ? page.name : null,
      title: spec.title || null,
      ground: groundOf,
      pads,
      edges,
      climbs: [],
      gaps,
      waterY: r6(water0),
      water0: r6(water0),
      flood,
      scour: [],
      fence,
      props: [],
      wind: place.weather === 'wind' && place.wind ? { dx: place.wind > 0 ? 1 : -1, dz: 0 } : null,
      fog: place.weather === 'fog',
      grav: ['light', 'normal', 'heavy'].includes(place.gravity) ? place.gravity : 'normal',
      g: typeof place.g === 'number' ? place.g : 1,
      warn,
    };

    // the land as authored, for the heights that are read off it
    const H0 = authored(site);
    const TL = land();
    const groundY = (x, z) => r6(TL.bilinear(H0, x, z));

    // 3b. for each climb, the line a raised ramp would follow: from the ground up to the rim of the flat top.
    //     Straight at the ground pad if that way is clear, else turned a step at a time to either side until
    //     the line and the walk to its foot keep off every other plateau, out of trenches and pools, and in
    //     the fence. It ends on the first ground pad it comes to, so it never buries a pad beyond its foot.
    const footOf = (p) => TUNE.FOOT * p.r;
    const roomTo = (v, u, lo, hi) => (u > 0 ? (hi - v) / u : u < 0 ? (lo - v) / u : Infinity);
    for (const [a, b] of climbPairs) {
      const pa = pads[a];
      const pb = pads[b];
      const th0 = Math.atan2(pa.z - pb.z, pa.x - pb.x);
      const rim = TUNE.TOP * pb.r;
      const turns = Math.floor(Math.PI / TUNE.RAMP_TURN);
      let line = null;
      let straight = null;
      for (let k = 0; k <= 2 * turns && !line; k++) {
        const th = th0 + ((k + 1) >> 1) * (k & 1 ? 1 : -1) * TUNE.RAMP_TURN;
        const ux = Math.cos(th);
        const uz = Math.sin(th);
        let end = footOf(pb) + TUNE.RAMP_RUN * SPACE; // measured from the plateau's centre
        for (const q of ground) {
          const t = (q.x - pb.x) * ux + (q.z - pb.z) * uz;
          if (t > rim && t < end && Math.abs((q.x - pb.x) * uz - (q.z - pb.z) * ux) < q.r) end = t;
        }
        end = Math.max(
          rim,
          Math.min(
            end,
            roomTo(pb.x, ux, fence.x0, fence.x1) - TUNE.RAMP_IN,
            roomTo(pb.z, uz, fence.z0, fence.z1) - TUNE.RAMP_IN,
          ),
        );
        const fx = pb.x + ux * end;
        const fz = pb.z + uz * end;
        const tx = pb.x + ux * rim;
        const tz = pb.z + uz * rim;
        let ok = end - rim >= TUNE.RAMP_MIN * SPACE;
        for (const o of high) {
          if (o === pb) continue;
          if (distSeg(o.x, o.z, tx, tz, fx, fz) < footOf(o) + TUNE.RAMP_CLEAR * o.r) ok = false; // the ramp
          if (distSeg(o.x, o.z, pa.x, pa.z, fx, fz) < footOf(o)) ok = false; // the walk to its foot
        }
        if (distSeg(pb.x, pb.z, pa.x, pa.z, fx, fz) < footOf(pb) - 1e-9) ok = false; // nor round its own cliff
        const holed = (kind) => (kind === 'water' || kind === 'gap') && kind !== pa.kind;
        for (let i = 0; i <= 8 && ok; i++) {
          const f = i / 8;
          if (holed(S.kindAt(site, tx + (fx - tx) * f, tz + (fz - tz) * f))) ok = false; // the ramp
          if (holed(S.kindAt(site, pa.x + (fx - pa.x) * f, pa.z + (fz - pa.z) * f))) ok = false; // the walk
        }
        const cand = { fx, fz, tx, tz, len: end - rim };
        if (k === 0) straight = cand;
        if (ok) line = cand;
      }
      if (!line) {
        line = straight;
        warn.push('no clear line for a ramp from ' + pa.label + ' up to ' + pb.label + ': it runs straight at the pad');
      }
      const from = { x: r6(line.fx), z: r6(line.fz) };
      from.y = groundY(from.x, from.z);
      const to = { x: r6(line.tx), z: r6(line.tz), y: pb.y };
      const len = Math.max(line.len, 1e-6);
      site.climbs.push({ a, b, from, to, len: r6(len), rise: r6(to.y - from.y), grade: r6((to.y - from.y) / len) });
    }

    // 5. scour: hazard nodes that are not a flood's sources, and any the spec lists itself
    const scourIds = [];
    if (!spec.hazardSpread) for (const n of nodes) if (n.hazard) scourIds.push(n.id);
    for (const id of idsOf(spec.scour).concat(idsOf(spec.hazards))) {
      const nid = id && typeof id === 'object' ? id.node : id;
      if (byId[nid] && !scourIds.includes(nid)) scourIds.push(nid);
    }
    for (const id of scourIds) {
      const p = pads[id];
      site.scour.push({ x: p.x, z: p.z, r: K('SCOUR_R'), y: groundY(p.x, p.z), node: id });
    }

    // 6. props: what stands on the nodes, what the objective names, and a burrow at each spawn node
    const props = site.props;
    const has = (kind, id) => props.some((q) => q.kind === kind && q.node === id);
    const put = (kind, id, state) => {
      const p = pads[id];
      if (!p || has(kind, id)) return;
      const prop = { id: kind + ':' + id, kind, node: id, x: p.x, z: p.z, y: p.y, state: state || {} };
      if (kind === 'dock') prop.r = p.r; // the pad itself is the dock
      props.push(prop);
    };
    for (const n of nodes) {
      const o = n.objective;
      if (!o || !o.kind) continue;
      const state = {};
      for (const k of Object.keys(o))
        if (k !== 'kind' && o[k] !== undefined && typeof o[k] !== 'function') state[k] = o[k];
      put(o.kind, n.id, JSON.parse(JSON.stringify(state)));
    }
    const ob = spec.objective || {};
    const named = {
      hold: { node: 'beacon' },
      vault: { node: 'vault', leverNode: 'lever' },
      valve: { node: 'valve' },
      find: { candidates: 'cache' },
      salvage: { docks: 'dock' },
    };
    const want = named[ob.kind] || {};
    for (const key of Object.keys(want))
      for (const id of idsOf(ob[key]))
        put(want[key], id, want[key] === 'cache' ? { real: id === ob.real, searched: false } : {});
    for (const n of nodes) if (spawnIds.has(n.id)) put('burrow', n.id, {});
    props.sort((a, b) => a.node - b.node || (a.kind === 'burrow') - (b.kind === 'burrow'));

    return site;
  };

  /* ───────────── the TL world ───────────── */
  /* The last grid authored, by everything it was authored from: build() and world() ask for the same land
     one after the other. A cache of a pure function; LF.Site.forget() empties it and the natural lands. */
  let LAST = null;
  function authored(site) {
    const f = site.flood || {};
    const sig = JSON.stringify([
      site.seed,
      site.ground,
      site.pads,
      site.edges,
      site.gaps,
      site.fence,
      site.water0,
      f.base,
      f.max,
    ]);
    if (!LAST || LAST.sig !== sig) LAST = { sig, H0: author(site) };
    return new Float32Array(LAST.H0);
  }
  S.forget = function (keepNatural) {
    LAST = null;
    if (!keepNatural) NAT.length = 0;
  };
  /** The base height grid alone (a fresh copy): what world() returns as H0. */
  S.heights = function (site) {
    return authored(site);
  };
  /** The land engine's world for a site: { seed, H0, bands, water }, the water as it stood at the start. */
  S.world = function (site) {
    const H0 = authored(site);
    return { seed: site.seed, H0, bands: makeBands(H0), water: site.water0 };
  };
  S.bands = makeBands;

  /* ───────────── queries ───────────── */
  S.padOf = function (site, nodeId) {
    return site.pads[nodeId] || null;
  };
  /** The pad a point belongs to: a height pad on it (inside its radius), else the nearest ground pad. */
  S.nearestPad = function (site, x, z) {
    const L = layout(site);
    // at the foot of a cliff a body stands on the ground, however near the plateau's middle is
    for (const p of L.high) if (Math.hypot(p.x - x, p.z - z) <= p.r) return p.id;
    const n = nearestOf(L.ground.length ? L.ground : L.pads, x, z);
    return n ? n.pad.id : null;
  };
  /** The ground a vehicle meets at a point, as authored: 'open' | 'rough' | 'water' | 'gap'. The flood is not ground. */
  S.kindAt = function (site, x, z) {
    for (const c of site.gaps) if (distSeg(x, z, c.x1, c.z1, c.x2, c.z2) < c.r) return 'gap';
    const L = layout(site);
    const n = nearestOf(L.ground, x, z);
    if (!n) return 'open';
    if (n.pad.kind === 'water') {
      // the water pad's share of the ground is its pool, out to the fence; a plateau standing in it is not
      for (const p of L.high) if (Math.hypot(p.x - x, p.z - z) < TUNE.FOOT * p.r) return 'open';
      return 'water';
    }
    for (const p of L.rough) if (Math.hypot(p.x - x, p.z - z) < TUNE.ROUGH_OUT * p.r) return 'rough';
    return 'open';
  };
  S.inFence = function (site, x, z) {
    const f = site.fence;
    return x >= f.x0 && x <= f.x1 && z >= f.z0 && z <= f.z1;
  };
  S.clampFence = function (site, x, z) {
    const f = site.fence;
    return { x: clamp(x, f.x0, f.x1), z: clamp(z, f.z0, f.z1) };
  };

  /* The k-th place on a six-sided spiral: 0 is the centre, 1..6 the first ring, 7..18 the second ... */
  function hexSlot(k) {
    if (k <= 0) return [0, 0];
    let ring = 1;
    while (3 * ring * (ring + 1) < k) ring++;
    let i = k - (3 * ring * (ring - 1) + 1);
    const dirs = [
      [-1, 1],
      [-1, 0],
      [0, -1],
      [1, -1],
      [1, 0],
      [0, 1],
    ];
    let a = ring;
    let b = 0;
    for (let side = 0; side < 6; side++) {
      const steps = Math.min(i, ring);
      a += dirs[side][0] * steps;
      b += dirs[side][1] * steps;
      i -= steps;
      if (i <= 0) break;
    }
    return [a, b];
  }
  /** Where the k-th unit set down on a node stands: the centre, then a ring inside the pad, then outward. */
  S.spawnPos = function (site, nodeId, k) {
    const p = site.pads[nodeId];
    if (!p) return null;
    const s = Math.max(TUNE.SLOT * K('PILOT_R'), TUNE.CORE * p.r * 0.96);
    const [a, b] = hexSlot(Math.max(0, k | 0));
    const lx = s * (a + b / 2);
    const lz = s * b * 0.8660254037844386;
    const th = rnd(site.seed, p.id, 4242) * Math.PI * 2;
    const c = Math.cos(th);
    const sn = Math.sin(th);
    return S.clampFence(site, r6(p.x + lx * c - lz * sn), r6(p.z + lx * sn + lz * c));
  };
  /** Where the i-th pilot begins: its start node (the engine's rule, starts[i % n]); sharers stand apart. */
  S.startPos = function (site, spec, i) {
    const starts = idsOf(spec && spec.starts);
    if (!starts.length) {
      const first = padList(site).find((p) => p.start) || padList(site)[0];
      return first ? S.spawnPos(site, first.id, i) : { x: site.cx, z: site.cz };
    }
    const node = starts[i % starts.length];
    let k = 0;
    for (let j = 0; j < i; j++) if (starts[j % starts.length] === node) k++;
    return S.spawnPos(site, node, k) || { x: site.cx, z: site.cz };
  };

  /** One flood step: the water rises FLOOD_STEP and the step is counted. False once the last step is taken. */
  S.floodStep = function (site) {
    const f = site.flood;
    if (!f || f.step >= f.max) return false;
    f.step++;
    site.waterY = r6(site.water0 + f.step * K('FLOOD_STEP'));
    return true;
  };
  /**
   * A scour disc added in play (a foe that fouls the ground): on a node, or at a point { x, z }. Its height is
   * the one given, else the pad's level on a node and the ground as authored at a point. Null for anything else.
   */
  S.addScour = function (site, at, y) {
    const onNode = !(at && typeof at === 'object');
    const p = onNode ? site.pads[at] : at;
    if (!p || typeof p.x !== 'number' || typeof p.z !== 'number' || !isFinite(p.x) || !isFinite(p.z)) return null;
    const given = typeof y === 'number' && isFinite(y);
    const disc = {
      x: p.x,
      z: p.z,
      r: K('SCOUR_R'),
      y: given ? y : onNode ? p.y : r6(land().bilinear(authored(site), p.x, p.z)),
      node: onNode ? p.id : null,
    };
    site.scour.push(disc);
    return disc;
  };
})(typeof window !== 'undefined' ? window : global);
