/* ============================================================================
   TUMULT: LANDFALL — lf-view.js (browser)
   LF.View: the mission as a picture. It turns the sim's state into what render.js draws (96 primitives,
   32 decals, sprites, one camera) and never writes to the mission.

     LF.View.init(canvas) -> bool        make the renderer; false (and LF.View.error) without WebGL 2
     LF.View.setMission(m)               take the world and the land of this mission; aim the camera
     LF.View.events(list, m)             one sim tick has passed: its events, and where everything now stands
     LF.View.frame(m, alpha, ui) -> stats  build the scene between the last two ticks and draw it
     LF.View.project(x, y, z) -> { x, y, behind }   a map point in CSS px over the canvas
     LF.View.pick(sx, sy) -> { ok, x, y, z }        the ground under a point of the canvas (CSS px)
     LF.View.turn(dYaw, dPitch), zoomBy(d), setCam({ yaw, pitch, zoom }), yaw()      the camera
     LF.View.clear()                     forget the mission (the screen was left)

   What is drawn for what, the budgets and how to add a shape: docs/view.md.
   Nothing here feeds the sim. The one random generator below is for sparks and motes only.
   ========================================================================== */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const angDiff = (a, b) => {
    let d = (b - a) % TAU;
    if (d > Math.PI) d -= TAU;
    if (d < -Math.PI) d += TAU;
    return d;
  };
  const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];

  /* The constants of ARCHITECTURE.md, read from LF.K when lf-core.js is loaded; these are the same numbers. */
  const DEF_K = {
    SPACE: 0.08,
    JOG: 0.04,
    DASH_LEN: 0.1,
    DASH_TICKS: 8,
    MELEE: 0.036,
    RANGE: 0.256,
    FOG_RANGE: 0.16,
    AREA: 0.08,
    BEAT_S: 6,
    MOVE_FROM: 0.1,
    PLANT_AT: 0.65,
    PILOT_H: 0.018,
    PILOT_R: 0.006,
    FLOOD_STEP: 0.012,
    SCOUR_R: 0.036,
    FENCE: 0.12,
    INTERACT_TICKS: 45,
    SIGHT: 0.08,
    HOLD_R: 0.08,
    EYE: 0.014,
  };
  const K = (k) => (LF.K && typeof LF.K[k] === 'number' ? LF.K[k] : DEF_K[k]);
  const HZ = () => LF.HZ || 30;
  LF.viewK = K; // lf-input.js, lf-main.js and lf-dev.js read the same numbers

  /* A small generator for sparks and motes. Cosmetic only: nothing drawn from it reaches the sim. */
  let rs = 0x2f6e2b1;
  const rnd = () => {
    rs ^= rs << 13;
    rs ^= rs >>> 17;
    rs ^= rs << 5;
    return (rs >>> 0) / 4294967296;
  };

  /* ───────────────────────────── colours ───────────────────────────── */
  /* A seat's colour, squad order. None is an etherion hue at full strength: those mean etherions only. */
  const PILOT_COLS = [
    [0.96, 0.54, 0.2], // ember
    [0.44, 0.8, 0.42], // leaf
    [0.94, 0.9, 0.8], // bone
    [0.5, 0.6, 0.88], // slate
    [0.92, 0.6, 0.76], // rose
  ];
  const EL = {
    M: [0.88, 0.33, 0.24],
    C: [0.95, 0.76, 0.31],
    S: [0.37, 0.78, 0.85],
    T: [0.69, 0.49, 0.94],
    O: [0.93, 0.95, 0.97],
    AP: [0.59, 0.65, 0.73],
  };
  const CAST_EL = {
    raise: 'M',
    blast: 'M',
    rift: 'C',
    shatter: 'C',
    bore: 'S',
    shove: 'S',
    melt: 'T',
    twist: 'T',
    quake: 'M',
  };
  const WHITE = [1, 1, 1];
  const HELMET = [0.92, 0.94, 0.97];
  const VISOR = [0.45, 0.95, 1.0];
  const C_FOE = [0.86, 0.36, 0.5]; // the tabletop's foe rose
  const C_FOE_DARK = [0.4, 0.17, 0.3];
  const SELF_LIT = 0.16; // how much of its own colour a pilot or a foe shows unlit, so shade never hides whose it is
  const C_FOE_PALE = [1.0, 0.72, 0.68];
  const C_FOE_GLOW = [1.0, 0.32, 0.44];
  const C_THREAT = [0.98, 0.28, 0.52]; // a foe's zone on the ground: the HUD's foe rose, stronger
  const C_REACH = [0.72, 0.94, 0.42]; // in reach
  const C_FAR = [0.74, 0.78, 0.86]; // out of reach
  const C_FLOWN = [1.0, 0.9, 0.62];
  const C_SCOUR = [1.0, 0.55, 0.1];
  const C_FENCE = [0.62, 0.72, 0.88];
  const C_BEACON = [0.62, 0.96, 0.8];
  const C_DOCK = [0.8, 0.71, 0.54];
  const C_FIELD = [0.78, 0.9, 0.6];
  const C_SHIELD = [0.8, 0.9, 1.0];
  const C_METAL = [0.42, 0.46, 0.54];
  const C_SAND = [0.8, 0.71, 0.54];
  const C_CLAY = [0.75, 0.54, 0.43];
  const C_DECOY = [0.66, 0.71, 0.77];
  /* a foe's body is a dark carapace in its kind's rose; its eyes and crest (the pale parts) glow */
  const CHITIN = [0.13, 0.09, 0.13];
  const FOE_TINT_BASE = {
    biter: C_FOE,
    stinger: [0.76, 0.36, 0.62],
    brute: [0.62, 0.25, 0.35],
    kiter: [0.88, 0.48, 0.5],
    warden: [0.52, 0.38, 0.52],
    lurker: [0.44, 0.24, 0.4],
    binder: [0.8, 0.4, 0.64],
    spawner: [0.48, 0.21, 0.31],
    bulwark: [0.58, 0.32, 0.44],
    harrier: [0.92, 0.52, 0.58],
    tidecaller: [0.62, 0.38, 0.64],
    rival: [0.8, 0.26, 0.4],
    heart: [0.84, 0.2, 0.36],
  };
  const FOE_TINT = {};
  Object.keys(FOE_TINT_BASE).forEach((k) => {
    const c = FOE_TINT_BASE[k];
    FOE_TINT[k] = [0, 1, 2].map((i) => c[i] * 0.58 + CHITIN[i] * 0.42);
  });
  /* Standing height of each foe kind, map units (1 = 100 m), when the sim gives none in u.lf.h. */
  const FOE_H = {
    biter: 0.01,
    stinger: 0.016,
    brute: 0.028,
    kiter: 0.019,
    warden: 0.024,
    lurker: 0.008,
    binder: 0.02,
    spawner: 0.022,
    bulwark: 0.032,
    harrier: 0.02,
    tidecaller: 0.026,
    rival: 0.018,
    heart: 0.08,
  };
  const VEH_COL = {
    skiff: C_SAND,
    wing: [0.86, 0.89, 0.93],
    crawler: C_CLAY,
    diver: [0.5, 0.61, 0.75],
    runner: [0.56, 0.67, 0.5],
  };

  /* ───────────────────────────── looks ───────────────────────────── */
  function makeLooks() {
    const L = g.LFR.look;
    return {
      /* land: ochre rock, hard shadow, heat */
      land: L({
        sunDir: [-0.6, 0.5, 0.36],
        sun: [1.4, 1.0, 0.66],
        ambient: [0.28, 0.34, 0.6],
        skyTop: [0.08, 0.15, 0.36],
        skyMid: [0.3, 0.38, 0.58],
        skyHorizon: [0.78, 0.6, 0.48],
        skyGlow: [1.05, 0.74, 0.42],
        fog: [0.6, 0.48, 0.4],
        fogDensity: 0.5,
        fogStart: 0.08,
        fogSky: 0.7,
        land: [
          [0.72, 0.6, 0.42],
          [0.6, 0.45, 0.27],
          [0.66, 0.43, 0.25],
          [0.55, 0.31, 0.23],
          [0.82, 0.72, 0.6],
        ],
        contour: 0.26,
        exposure: 1.0,
      }),
      /* sea: slate water, spray, a long horizon */
      sea: L({
        sunDir: [-0.5, 0.5, 0.5],
        sun: [1.12, 1.02, 0.88],
        ambient: [0.28, 0.38, 0.56],
        skyTop: [0.1, 0.2, 0.36],
        skyMid: [0.34, 0.45, 0.58],
        skyHorizon: [0.68, 0.76, 0.8],
        skyGlow: [0.95, 0.88, 0.76],
        fog: [0.5, 0.6, 0.68],
        fogDensity: 0.5,
        fogStart: 0.08,
        fogSky: 0.6,
        land: [
          [0.68, 0.66, 0.52],
          [0.3, 0.44, 0.36],
          [0.38, 0.48, 0.4],
          [0.4, 0.42, 0.47],
          [0.78, 0.82, 0.84],
        ],
        rock: [0.38, 0.39, 0.44],
        cutDark: [0.16, 0.19, 0.24],
        cutLight: [0.4, 0.44, 0.48],
        spoil: [0.7, 0.72, 0.68],
        waterShallow: [0.18, 0.42, 0.5],
        waterDeep: [0.04, 0.13, 0.26],
        contour: 0.26,
        exposure: 1.0,
      }),
      /* air: thin blue, cold stone and moss, bright rim light */
      air: L({
        sunDir: [-0.52, 0.54, 0.34],
        sun: [1.26, 1.1, 0.9],
        ambient: [0.28, 0.4, 0.7],
        skyTop: [0.08, 0.22, 0.58],
        skyMid: [0.28, 0.48, 0.8],
        skyHorizon: [0.7, 0.8, 0.92],
        skyGlow: [0.98, 0.92, 0.8],
        sunSize: 0.03,
        fog: [0.62, 0.74, 0.9],
        fogDensity: 0.42,
        fogStart: 0.08,
        fogSky: 0.6,
        land: [
          [0.7, 0.66, 0.54],
          [0.36, 0.5, 0.34],
          [0.47, 0.52, 0.38],
          [0.47, 0.44, 0.43],
          [0.9, 0.92, 0.95],
        ],
        rock: [0.42, 0.4, 0.42],
        cutDark: [0.18, 0.18, 0.24],
        cutLight: [0.46, 0.44, 0.44],
        spoil: [0.72, 0.7, 0.64],
        waterShallow: [0.22, 0.56, 0.6],
        waterDeep: [0.05, 0.18, 0.34],
        contour: 0.26,
        exposure: 0.98,
      }),
      /* the Proving Ground: calm, even light, long sight */
      calm: L({
        sunDir: [-0.34, 0.7, 0.42],
        sun: [1.08, 1.02, 0.92],
        ambient: [0.36, 0.44, 0.6],
        skyTop: [0.14, 0.3, 0.6],
        skyMid: [0.38, 0.56, 0.8],
        skyHorizon: [0.74, 0.82, 0.9],
        skyGlow: [0.9, 0.9, 0.86],
        sunSize: 0.03,
        fog: [0.7, 0.78, 0.88],
        fogDensity: 0.26,
        fogStart: 0.12,
        fogSky: 0.6,
        land: [
          [0.74, 0.68, 0.5],
          [0.42, 0.56, 0.36],
          [0.56, 0.56, 0.38],
          [0.54, 0.44, 0.36],
          [0.88, 0.86, 0.82],
        ],
        waterShallow: [0.22, 0.56, 0.6],
        waterDeep: [0.05, 0.18, 0.34],
        contour: 0.3,
        exposure: 1.0,
      }),
    };
  }
  let LOOKS = null;
  /** The look of a site: its ground family, then the weather. Fog is a thicker, nearer haze. */
  function lookFor(site, proving) {
    if (!LOOKS) LOOKS = makeLooks();
    let base = proving ? LOOKS.calm : LOOKS[site.ground] || LOOKS.land;
    if (site.fog) {
      const grey = [0.62, 0.66, 0.7];
      base = Object.assign({}, base, {
        fog: mix(base.fog, grey, 0.6),
        fogDensity: 9,
        fogStart: 0.02,
        fogSky: 0.15,
        sun: mul(base.sun, 0.72),
        ambient: mul(base.ambient, 1.12),
        skyTop: mix(base.skyTop, grey, 0.6),
        skyMid: mix(base.skyMid, grey, 0.7),
        skyHorizon: mix(base.skyHorizon, grey, 0.8),
        skyGlow: mix(base.skyGlow, grey, 0.7),
      });
    }
    return base;
  }

  /* ───────────────────────────── state of the view ───────────────────────────── */
  let R = null; // the LFR renderer
  let canvas = null;
  let prims = null;
  let sprites = null;
  let n = 0; // next free primitive while a scene is built
  let cur = null; // { m, set, world, own, look, site, proving }
  const tracks = new Map(); // uid -> where a body was at the last two ticks, and how it is posed
  const propY = new Map(); // prop id -> ground height under it
  let landUntil = 0; // a land of the view's own is repacked until this time (s), after a cast
  let landFirst = true; // the land has not been handed to the renderer yet
  let landSeen = -1;
  let waterY = null; // the water plane as drawn (eased toward the site's)
  let lastTime = 0; // wall clock of the last frame, s
  let clock = 0; // the view's own clock, s (runs with the sim's speed)
  let cam = null; // the camera of the last frame
  const camS = {
    yaw: 0,
    pitch: 0,
    zoom: 0.24,
    sYaw: 0,
    sPitch: 0,
    sZoom: 0.24,
    boom: 0.1,
    tx: 0.5,
    ty: 0.1,
    tz: 0.5,
    has: false,
    shake: 0,
  };
  const stats = { prims: 0, decals: 0, sprites: 0, dropped: 0, lowered: 0, ms: 0, drawn: false, packs: 0 };
  const reduced = () => {
    try {
      return !!(g.matchMedia && g.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  };

  /* ───────────────────────────── particles ───────────────────────────── */
  const MAXP = 900;
  const P = {
    n: 0,
    x: [],
    y: [],
    z: [],
    vx: [],
    vy: [],
    vz: [],
    age: [],
    life: [],
    size: [],
    r: [],
    g: [],
    b: [],
    a: [],
    grav: [],
    drag: [],
  };
  function spark(x, y, z, vx, vy, vz, life, size, col, a, grav, drag) {
    let i = P.n;
    if (i >= MAXP) i = Math.floor(rnd() * MAXP);
    else P.n++;
    P.x[i] = x;
    P.y[i] = y;
    P.z[i] = z;
    P.vx[i] = vx;
    P.vy[i] = vy;
    P.vz[i] = vz;
    P.age[i] = 0;
    P.life[i] = life;
    P.size[i] = size;
    P.r[i] = col[0];
    P.g[i] = col[1];
    P.b[i] = col[2];
    P.a[i] = a;
    P.grav[i] = grav == null ? 0.12 : grav;
    P.drag[i] = drag == null ? 1.5 : drag;
  }
  /** A burst about a point: count sparks thrown outward and upward. */
  function burst(x, y, z, count, col, o) {
    o = o || {};
    const sp = o.speed == null ? 0.05 : o.speed;
    const up = o.up == null ? 0.04 : o.up;
    for (let i = 0; i < count; i++) {
      const a = rnd() * TAU;
      const s = sp * (0.35 + 0.65 * rnd());
      spark(
        x + (o.spread || 0) * (rnd() - 0.5),
        y + (o.lift || 0) * rnd(),
        z + (o.spread || 0) * (rnd() - 0.5),
        Math.cos(a) * s,
        up * (0.3 + 0.7 * rnd()),
        Math.sin(a) * s,
        (o.life || 0.7) * (0.6 + 0.4 * rnd()),
        (o.size || 0.004) * (0.6 + 0.6 * rnd()),
        col,
        o.a == null ? 0.9 : o.a,
        o.grav,
        o.drag,
      );
    }
  }
  function stepParticles(dt) {
    let i = 0;
    while (i < P.n) {
      P.age[i] += dt;
      if (P.age[i] >= P.life[i]) {
        const j = --P.n;
        for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'age', 'life', 'size', 'r', 'g', 'b', 'a', 'grav', 'drag'])
          P[k][i] = P[k][j];
        continue;
      }
      const d = Math.exp(-P.drag[i] * dt);
      P.vx[i] *= d;
      P.vy[i] = P.vy[i] * d - P.grav[i] * dt;
      P.vz[i] *= d;
      P.x[i] += P.vx[i] * dt;
      P.y[i] += P.vy[i] * dt;
      P.z[i] += P.vz[i] * dt;
      i++;
    }
  }
  /* wind motes: a fixed set that drifts through a box about the camera's target and wraps */
  const MOTES = 56;
  const motes = [];
  for (let i = 0; i < MOTES; i++) motes.push({ x: rnd(), y: rnd(), z: rnd(), p: rnd() * TAU });
  let gust = 0;

  /* ───────────────────────────── the land and the world ───────────────────────────── */
  function landNow(m) {
    return m.lf.tick / HZ();
  }
  function setMission(m) {
    clear();
    if (!m || !m.lf || !m.lf.site) return false;
    const site = m.lf.site;
    let rt = typeof LF.rt === 'function' ? LF.rt(m) : null;
    if (!rt && LF.Dev && LF.Dev.rt) rt = LF.Dev.rt(m);
    let set = rt && rt.set;
    let world = rt && rt.world;
    let own = false;
    if (!set && g.TL && LF.Site) {
      // no runtime to borrow: hold a land of our own, built from the site and the cast log
      world = LF.Site.world(site);
      set = new g.TL.DeepSet(world);
      (m.lf.casts || []).forEach((c) => set.cast(c, (c.tick || 0) / HZ()));
      own = true;
    }
    if (!set) return false;
    if (!world) world = set.w;
    cur = {
      m,
      set,
      world,
      own,
      site,
      proving: !!(m.lf.proving || m.proving || m.archetype === 'proving'),
      look: null,
      casts: (m.lf.casts || []).length,
    };
    cur.look = g.LFR ? lookFor(site, cur.proving) : null;
    if (R) R.setWorld(world);
    landSeen = -1;
    landUntil = 0;
    landFirst = true; // pack on the first frame
    waterY = site.waterY;
    // behind the squad, looking into the site
    const h = (m.heroes || [])[0];
    const hx = h && h.lf ? h.lf.x : site.cx;
    const hz = h && h.lf ? h.lf.z : site.cz;
    const yaw = Math.hypot(site.cx - hx, site.cz - hz) > 0.01 ? Math.atan2(site.cz - hz, site.cx - hx) : 0;
    Object.assign(camS, {
      yaw,
      sYaw: yaw,
      pitch: 0,
      sPitch: 0,
      zoom: 0.24,
      sZoom: 0.24,
      boom: 0.1,
      has: false,
      shake: 0,
    });
    sync(m, true);
    return true;
  }
  function clear() {
    cur = null;
    tracks.clear();
    propY.clear();
    P.n = 0;
    cam = null;
    stats.drawn = false;
    stats.packs = 0;
  }
  function groundAt(x, z, hint) {
    return cur.set.groundY(x, z, hint);
  }

  /* ───────────────────────────── where bodies are, tick to tick ───────────────────────────── */
  function bodies(m) {
    const out = [];
    (m.heroes || []).forEach((u) => u.lf && out.push(u));
    (m.enemies || []).forEach((u) => u.lf && u.alive !== false && out.push(u));
    (m.decoys || []).forEach((u) => u.lf && out.push(u));
    (m.pets || []).forEach((u) => u.lf && !u.dead && out.push(u));
    (m.vehicles || []).forEach((v) => v.lf && out.push(v));
    return out;
  }
  /**
   * Where a body's underside is. A pilot's, a foe's or a decoy's `lf.y` is its feet, hover included (`airY` is
   * how much of that is air: docs/core.md). A vehicle's `lf.y` is the ground under it and `airY` its lift over
   * that (lf-vehicles.js): a Skiff on the water, a Wing in the air.
   */
  const feetY = (u) => u.lf.y + (u.kind ? 0 : u.lf.airY || 0);
  function sync(m, force) {
    const tick = m.lf.tick;
    if (!force && tick === landSeen) return;
    landSeen = tick;
    const live = new Set();
    for (const u of bodies(m)) {
      const p = u.lf;
      const y = feetY(u);
      let t = tracks.get(u.uid);
      if (!t) {
        t = {
          x: p.x,
          y,
          z: p.z,
          yaw: p.yaw || 0,
          px: p.x,
          py: y,
          pz: p.z,
          pyaw: p.yaw || 0,
          phase: rnd() * TAU,
          speed: 0,
          cast: 0,
          hit: 0,
          born: clock,
        };
        tracks.set(u.uid, t);
      } else {
        t.px = t.x;
        t.py = t.y;
        t.pz = t.z;
        t.pyaw = t.yaw;
        t.x = p.x;
        t.y = y;
        t.z = p.z;
        t.yaw = p.yaw || 0;
        const d = Math.hypot(t.x - t.px, t.z - t.pz);
        if (d > 0.03) {
          // a blink, not a walk: do not slide across the map
          t.px = t.x;
          t.py = t.y;
          t.pz = t.z;
          t.pyaw = t.yaw;
          t.speed = 0;
        } else {
          t.speed = lerp(t.speed, d * HZ(), 0.4);
          t.phase += (TAU * d) / 0.026;
        }
      }
      live.add(u.uid);
    }
    for (const uid of tracks.keys()) if (!live.has(uid)) tracks.delete(uid);
  }
  /** A body's place between the last two ticks. */
  function at(u, alpha) {
    const t = tracks.get(u.uid);
    if (!t) return { x: u.lf.x, y: feetY(u), z: u.lf.z, yaw: u.lf.yaw || 0, t: null };
    return {
      x: lerp(t.px, t.x, alpha),
      y: lerp(t.py, t.y, alpha),
      z: lerp(t.pz, t.z, alpha),
      yaw: t.pyaw + angDiff(t.pyaw, t.yaw) * alpha,
      t,
    };
  }
  const unitOf = (m, uid) => {
    if (uid == null) return null;
    if (typeof LF.unit === 'function') {
      const u = LF.unit(m, uid);
      if (u) return u;
    }
    return (
      (m.heroes || []).find((u) => u.uid === uid) ||
      (m.enemies || []).find((u) => u.uid === uid) ||
      (m.decoys || []).find((u) => u.uid === uid) ||
      (m.vehicles || []).find((u) => u.uid === uid) ||
      null
    );
  };
  const isHero = (u) => !!u && u.kind === 'hero';
  const isHidden = (u) => !!(u && u.states && u.states.Hidden);

  /* ───────────────────────────── events ───────────────────────────── */
  function posOf(m, ev, uidKey) {
    if (typeof ev.x === 'number' && typeof ev.z === 'number')
      return [ev.x, typeof ev.y === 'number' ? ev.y : groundAt(ev.x, ev.z), ev.z];
    const u = unitOf(m, ev[uidKey || 'uid']);
    if (u && u.lf) return [u.lf.x, feetY(u) + 0.6 * (u.lf.h || K('PILOT_H')), u.lf.z];
    return null;
  }
  const faceEl = (v) => (v && typeof v === 'object' ? v.face || v.f || v.el || 'AP' : v) || 'AP';
  function events(list, m) {
    if (!cur || cur.m !== m) return;
    sync(m);
    for (const ev of list || []) {
      const k = ev.t;
      if (k === 'hit') {
        const p = posOf(m, ev, 'tgt');
        const tg = unitOf(m, ev.tgt);
        const amt = Math.max(0, ev.n | 0);
        const t = tg && tracks.get(tg.uid);
        if (t) t.hit = clock;
        if (p) {
          if (amt <= 0) burst(p[0], p[1], p[2], 8, C_SHIELD, { speed: 0.03, up: 0.02, life: 0.35, size: 0.003 });
          else
            burst(p[0], p[1], p[2], Math.min(40, 6 + amt * 4), isHero(tg) ? [1, 0.6, 0.64] : [1, 0.86, 0.6], {
              speed: 0.03 + 0.008 * amt,
              up: 0.05,
              life: 0.5 + 0.04 * amt,
              size: 0.003 + 0.0005 * amt,
            });
        }
        // a heavy blow on a pilot at the downbeat shakes the camera
        if (amt >= 5 && isHero(tg) && !reduced()) camS.shake = Math.max(camS.shake, Math.min(1, amt / 8));
      } else if (k === 'shielded') {
        // a Shield took the blow: a pale puff, no flash
        const p = posOf(m, ev);
        if (p)
          burst(p[0], p[1], p[2], 8 + Math.min(12, (ev.n | 0) * 2), C_SHIELD, {
            speed: 0.03,
            up: 0.02,
            life: 0.4,
            size: 0.003,
          });
      } else if (k === 'shove' || k === 'dash' || k === 'trap') {
        // dust where a body was thrown from, kicked off or caught
        const p = posOf(m, ev);
        if (p)
          burst(
            p[0],
            typeof ev.x === 'number' ? p[1] + 0.003 : p[1] - 0.008,
            p[2],
            k === 'trap' ? 14 : 8,
            k === 'trap' ? C_THREAT : [0.78, 0.72, 0.6],
            { speed: 0.02, up: 0.015, life: 0.5, size: 0.0035, a: 0.5, spread: 0.004 },
          );
      } else if (k === 'miss') {
        const p = posOf(m, ev, 'tgt');
        if (p)
          burst(p[0], p[1], p[2], 7, [0.7, 0.72, 0.78], { speed: 0.025, up: 0.015, life: 0.4, size: 0.003, a: 0.5 });
      } else if (k === 'heal') {
        const p = posOf(m, ev, ev.tgt != null ? 'tgt' : 'uid');
        if (p)
          burst(p[0], p[1] - 0.006, p[2], 14, [0.5, 0.86, 0.56], {
            speed: 0.012,
            up: 0.045,
            life: 0.9,
            size: 0.003,
            grav: -0.01,
            spread: 0.008,
          });
      } else if (k === 'state') {
        const p = posOf(m, ev);
        if (p && ev.on !== false) {
          if (ev.k === 'Shield' || ev.k === 'Preempt') ring(p[0], p[1], p[2], 0.012, C_SHIELD, 16);
          else if (ev.k === 'Hidden')
            burst(p[0], p[1], p[2], 10, [0.6, 0.64, 0.7], { speed: 0.02, up: 0.01, life: 0.5, a: 0.45 });
        }
      } else if (k === 'play') {
        const t = tracks.get(ev.uid);
        if (t) t.cast = clock;
        const p = posOf(m, ev);
        const card = ev.card && g.T && g.T.CARD ? g.T.CARD[ev.card] : null;
        const eth = ev.face && ev.face !== 'P' && ev.face !== 'P2';
        if (p) {
          if (eth && card && EL[card.el]) ring(p[0], p[1], p[2], 0.01, EL[card.el], 18);
          else burst(p[0], p[1], p[2], 5, [0.9, 0.9, 0.86], { speed: 0.02, up: 0.02, life: 0.3, size: 0.0025, a: 0.6 });
        }
      } else if (k === 'land') {
        landUntil = Math.max(landUntil, landNow(m) + 8);
        const col = EL[CAST_EL[ev.cast]] || [0.85, 0.75, 0.6];
        const y = typeof ev.y === 'number' ? ev.y : groundAt(ev.x, ev.z);
        const r = ev.r || 0.02;
        burst(ev.x, y + 0.002, ev.z, 26, col, { speed: r * 2.2, up: 0.07, life: 0.9, size: 0.004, spread: r });
        burst(ev.x, y + 0.002, ev.z, 16, [0.78, 0.68, 0.54], {
          speed: r * 1.4,
          up: 0.04,
          life: 1.2,
          size: 0.006,
          a: 0.4,
          spread: r * 1.4,
        });
        propY.clear(); // the ground under a prop may have moved
      } else if (k === 'roll') {
        const p = posOf(m, ev);
        const dice = ev.dice || ev.faces || [];
        if (p)
          dice.forEach((d, i) => {
            const a = ((i - (dice.length - 1) / 2) * 0.5 + Math.PI / 2) % TAU;
            const col = EL[faceEl(d)] || EL.AP;
            // a fan over the head, each die apart from the next: 0.36 m sparks that end about 0.7 m apart
            spark(
              p[0],
              p[1] + 0.008,
              p[2],
              Math.cos(a + camS.sYaw - Math.PI / 2) * 0.03,
              0.05,
              Math.sin(a + camS.sYaw - Math.PI / 2) * 0.03,
              1.3,
              0.0036,
              col,
              1,
              0.07,
              2.2,
            );
          });
      } else if (k === 'spawn') {
        const p = posOf(m, ev);
        if (p)
          burst(p[0], p[1] - 0.004, p[2], 20, C_FOE, { speed: 0.02, up: 0.06, life: 0.8, size: 0.004, spread: 0.01 });
      } else if (k === 'down') {
        const p = posOf(m, ev);
        if (p) burst(p[0], p[1], p[2], 16, [0.5, 0.52, 0.6], { speed: 0.03, up: 0.01, life: 0.8, a: 0.6 });
      } else if (k === 'up') {
        const p = posOf(m, ev);
        if (p)
          burst(p[0], p[1] - 0.008, p[2], 22, [1, 0.95, 0.8], {
            speed: 0.01,
            up: 0.07,
            life: 0.9,
            grav: -0.02,
            spread: 0.008,
          });
      } else if (k === 'die') {
        const p = posOf(m, ev);
        if (p) burst(p[0], p[1], p[2], 26, C_FOE_GLOW, { speed: 0.05, up: 0.05, life: 0.8, size: 0.0045 });
      } else if (k === 'prop') {
        const pr = (cur.site.props || []).find((q) => q.id === ev.id);
        if (pr)
          burst(pr.x, groundAt(pr.x, pr.z, pr.y) + 0.012, pr.z, 14, [1, 0.94, 0.76], {
            speed: 0.02,
            up: 0.04,
            life: 0.7,
            size: 0.003,
          });
      } else if (k === 'wind') {
        gust = 1;
      } else if (k === 'win') {
        const h = (m.heroes || []).find((u) => !u.downed && u.lf);
        if (h)
          burst(h.lf.x, h.lf.y + 0.02, h.lf.z, 60, [1, 0.94, 0.7], {
            speed: 0.04,
            up: 0.12,
            life: 1.6,
            size: 0.004,
            spread: 0.01,
          });
      }
    }
  }
  function ring(x, y, z, r, col, count) {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU;
      spark(
        x + Math.cos(a) * r * 0.4,
        y,
        z + Math.sin(a) * r * 0.4,
        Math.cos(a) * r * 2.4,
        0.012,
        Math.sin(a) * r * 2.4,
        0.55,
        0.0036,
        col,
        0.9,
        0.0,
        3,
      );
    }
  }

  /* ───────────────────────────── building with primitives ───────────────────────────── */
  /** A body's own frame: f forward, h up, d to its right. fl0 is added to every flag (2 = a ghost). */
  function local(x, y, z, yaw, fl0, base, lit) {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    fl0 = fl0 || 0;
    base = base || 0;
    // base: a little of every part's own colour unlit, so a body in shade keeps its colour (a part that asks
    // for a ghost itself, such as a Shield's shell, is left as it is). lit: one colour (a foe's pale eyes and
    // crest) that glows wherever a part is drawn in it
    const flag0 = (fl) => ((fl || 0) >= 2 ? fl : Math.min(0.99, (fl || 0) + base) + fl0);
    let want = null;
    const flag = (fl) => (want && want === lit && (fl || 0) < 2 ? Math.max(flag0(fl), 0.72 + fl0) : flag0(fl));
    return {
      x,
      y,
      z,
      sph(f, h, d, r, col, fl) {
        want = col;
        n = g.LFR.sphere(prims, n, x + c * f + s * d, y + h, z + s * f - c * d, r, col, flag(fl));
      },
      cap(f1, h1, d1, f2, h2, d2, r, col, fl) {
        want = col;
        n = g.LFR.capsule(
          prims,
          n,
          x + c * f1 + s * d1,
          y + h1,
          z + s * f1 - c * d1,
          x + c * f2 + s * d2,
          y + h2,
          z + s * f2 - c * d2,
          r,
          col,
          flag(fl),
        );
      },
    };
  }

  /* The thirteen foes. Each: [primitives at full detail, primitives when reduced], and draw(L, H, col, o):
     L the body's frame, H its standing height, col its colour, o { t, ph, st, wind, lod, e, dark, pale }.
     ph is the walk phase, st the stride 0..1, wind the wind-up of a planted blow 0..1. */
  const FOES = {
    /* small and low: a head-first runner on four short legs */
    biter: {
      cost: [3, 2],
      draw(L, H, col, o) {
        const hop = Math.abs(Math.sin(o.ph)) * 0.18 * H * o.st + o.wind * 0.25 * H;
        L.cap(-0.5 * H, 0.42 * H + hop, 0, 0.35 * H, 0.5 * H + hop, 0, 0.34 * H, col);
        L.sph(0.82 * H, 0.56 * H + hop + o.wind * 0.2 * H, 0, 0.3 * H, o.pale);
        if (o.lod > 1) L.cap(-0.8 * H, 0.5 * H + hop, 0, -1.2 * H, 0.85 * H + hop, 0, 0.1 * H, o.dark);
      },
    },
    /* thin, with a tail arched over its back to a lit sting */
    stinger: {
      cost: [5, 2],
      draw(L, H, col, o) {
        const sw = Math.sin(o.t * 2.2) * 0.08 * H;
        const reach = o.wind * 0.5 * H;
        L.cap(-0.05 * H, 0.26 * H, 0, 0.1 * H, 0.66 * H, 0, 0.15 * H, col);
        if (o.lod > 1) L.sph(0.2 * H, 0.84 * H, 0, 0.14 * H, o.pale);
        L.cap(-0.12 * H, 0.3 * H, 0, -0.62 * H, 0.9 * H, sw, 0.07 * H, o.dark);
        if (o.lod > 1) {
          L.cap(-0.62 * H, 0.9 * H, sw, -0.1 * H + reach, 1.28 * H, sw * 0.5, 0.06 * H, o.dark);
          L.sph(0.02 * H + reach, 1.24 * H - o.wind * 0.2 * H, sw * 0.5, 0.1 * H, C_FOE_GLOW, 0.8);
        }
      },
    },
    /* broad: a wide yoke of shoulders over a barrel, small head, heavy arms */
    brute: {
      cost: [7, 2],
      draw(L, H, col, o) {
        const sw = Math.sin(o.ph) * 0.14 * H * o.st;
        const up = o.wind * 0.5 * H;
        L.sph(0, 0.44 * H, 0, 0.3 * H, col);
        L.cap(0.04 * H, 0.74 * H, -0.36 * H, 0.04 * H, 0.74 * H, 0.36 * H, 0.2 * H, col);
        if (o.lod < 2) return;
        L.sph(0.16 * H, 0.96 * H, 0, 0.11 * H, o.pale);
        L.cap(0.04 * H, 0.72 * H, 0.52 * H, 0.2 * H + sw, 0.26 * H + up * 1.6, 0.56 * H, 0.13 * H, o.dark);
        L.cap(0.04 * H, 0.72 * H, -0.52 * H, 0.2 * H - sw, 0.26 * H + up * 1.6, -0.56 * H, 0.13 * H, o.dark);
        L.cap(0, 0.3 * H, 0.2 * H, sw, 0.1 * H, 0.22 * H, 0.11 * H, o.dark);
        L.cap(0, 0.3 * H, -0.2 * H, -sw, 0.1 * H, -0.22 * H, 0.11 * H, o.dark);
      },
    },
    /* lean and tall, with a long launcher held out in front */
    kiter: {
      cost: [6, 2],
      draw(L, H, col, o) {
        const sw = Math.sin(o.ph) * 0.2 * H * o.st;
        L.cap(0, 0.48 * H, 0, 0.06 * H, 0.8 * H, 0, 0.1 * H, col);
        L.cap(0.1 * H, 0.72 * H, 0.12 * H, 0.78 * H, 0.78 * H + o.wind * 0.1 * H, 0.12 * H, 0.04 * H, o.pale);
        if (o.lod < 2) return;
        L.sph(0.1 * H, 0.94 * H, 0, 0.09 * H, o.pale);
        L.sph(0.82 * H, 0.78 * H + o.wind * 0.1 * H, 0.12 * H, 0.06 * H + 0.04 * H * o.wind, C_FOE_GLOW, 0.85);
        L.cap(0, 0.48 * H, 0.08 * H, sw, 0.05 * H, 0.1 * H, 0.05 * H, o.dark);
        L.cap(0, 0.48 * H, -0.08 * H, -sw, 0.05 * H, -0.1 * H, 0.05 * H, o.dark);
      },
    },
    /* a squat tower on two buttresses, a lamp on top */
    warden: {
      cost: [4, 2],
      draw(L, H, col, o) {
        L.cap(0, 0.32 * H, 0, 0, 0.66 * H, 0, 0.32 * H, col);
        L.sph(0, 1.0 * H, 0, 0.17 * H + 0.03 * H * Math.sin(o.t * 3), C_FOE_PALE, 0.7);
        if (o.lod < 2) return;
        L.cap(0, 0.06 * H, 0.5 * H, 0, 0.56 * H, 0.22 * H, 0.1 * H, o.dark);
        L.cap(0, 0.06 * H, -0.5 * H, 0, 0.56 * H, -0.22 * H, 0.1 * H, o.dark);
      },
    },
    /* flat: a wide low body hugging the ground, two lit eyes */
    lurker: {
      cost: [4, 1],
      draw(L, H, col, o) {
        const b = 0.06 * H * Math.sin(o.t * 2.5);
        L.cap(0, 0.3 * H + b, -0.62 * H, 0, 0.3 * H + b, 0.62 * H, 0.3 * H, col);
        if (o.lod < 2) return;
        L.cap(-0.8 * H, 0.24 * H, 0, 0.42 * H, 0.3 * H + b, 0, 0.24 * H, o.dark);
        L.sph(0.56 * H, 0.5 * H + b, 0.26 * H, 0.11 * H, C_FOE_GLOW, 0.9);
        L.sph(0.56 * H, 0.5 * H + b, -0.26 * H, 0.11 * H, C_FOE_GLOW, 0.9);
      },
    },
    /* a bulb on a stem with four long arms that wave */
    binder: {
      cost: [6, 2],
      draw(L, H, col, o) {
        L.cap(0, 0.1 * H, 0, 0, 0.5 * H, 0, 0.12 * H, o.dark);
        L.sph(0, 0.68 * H, 0, 0.23 * H, col);
        if (o.lod < 2) return;
        for (let k = 0; k < 4; k++) {
          const a = (k * TAU) / 4 + 0.5 + 0.25 * Math.sin(o.t * 1.3 + k);
          const lift = 0.9 * H + 0.16 * H * Math.sin(o.t * 2.1 + k * 1.7) - o.wind * 0.3 * H;
          const out = 0.78 * H + o.wind * 0.3 * H;
          L.cap(
            Math.cos(a) * 0.18 * H,
            0.72 * H,
            Math.sin(a) * 0.18 * H,
            Math.cos(a) * out,
            lift,
            Math.sin(a) * out,
            0.055 * H,
            o.pale,
          );
        }
      },
    },
    /* a mound structure: a dome sunk in the ground, a vent that glows, eggs at its foot */
    spawner: {
      cost: [5, 2],
      draw(L, H, col, o) {
        const pulse = 0.5 + 0.5 * Math.sin(o.t * 2.4);
        L.sph(0, 0.08 * H, 0, 0.72 * H, col);
        L.sph(0, 1.0 * H, 0, 0.13 * H + 0.05 * H * pulse, C_FOE_GLOW, 0.9);
        if (o.lod < 2) return;
        L.cap(0, 0.6 * H, 0, 0, 0.92 * H, 0, 0.17 * H, o.dark);
        L.sph(0.62 * H, 0.14 * H, 0.42 * H, 0.2 * H, o.pale);
        L.sph(-0.3 * H, 0.14 * H, -0.7 * H, 0.18 * H, o.pale);
      },
    },
    /* an elite: a boulder of a body behind a wide plate carried in front */
    bulwark: {
      cost: [7, 2],
      draw(L, H, col, o) {
        const sw = Math.sin(o.ph) * 0.1 * H * o.st;
        const px = 0.4 * H + o.wind * 0.12 * H;
        L.sph(0, 0.5 * H, 0, 0.36 * H, col);
        L.cap(px, 0.36 * H, -0.36 * H, px, 0.36 * H, 0.36 * H, 0.15 * H, o.pale);
        if (o.lod < 2) return;
        L.cap(px, 0.64 * H, -0.36 * H, px, 0.64 * H, 0.36 * H, 0.15 * H, o.pale);
        L.sph(0.06 * H, 0.92 * H, 0, 0.11 * H, o.dark);
        L.cap(0, 0.3 * H, 0.2 * H, sw, 0.1 * H, 0.22 * H, 0.12 * H, o.dark);
        L.cap(0, 0.3 * H, -0.2 * H, -sw, 0.1 * H, -0.22 * H, 0.12 * H, o.dark);
        L.cap(0.5 * H, 0.82 * H, 0, 0.62 * H, 1.02 * H, 0, 0.06 * H, o.pale);
      },
    },
    /* an elite: off the ground, a dart of a body between two long swept wings */
    harrier: {
      cost: [5, 2],
      draw(L, H, col, o) {
        const bob = 0.5 * H + 0.08 * H * Math.sin(o.t * 2.6);
        const flap = 0.3 * H * Math.sin(o.t * 5) + o.wind * 0.3 * H;
        L.cap(-0.34 * H, bob + 0.3 * H, 0, 0.36 * H, bob + 0.42 * H - o.wind * 0.2 * H, 0, 0.12 * H, col);
        L.cap(0.1 * H, bob + 0.4 * H, 0, -0.5 * H, bob + 0.66 * H + flap, 0.95 * H, 0.075 * H, o.pale);
        if (o.lod < 2) return;
        L.cap(0.1 * H, bob + 0.4 * H, 0, -0.5 * H, bob + 0.66 * H + flap, -0.95 * H, 0.075 * H, o.pale);
        L.sph(0.52 * H, bob + 0.44 * H - o.wind * 0.2 * H, 0, 0.09 * H, C_FOE_GLOW, 0.7);
        L.cap(-0.34 * H, bob + 0.3 * H, 0, -0.8 * H, bob + 0.2 * H, 0, 0.04 * H, o.dark);
      },
    },
    /* an elite: a robed cone with a tall staff and a lit orb */
    tidecaller: {
      cost: [5, 2],
      draw(L, H, col, o) {
        L.sph(0, 0.26 * H, 0, 0.3 * H, col);
        L.sph(0, 0.58 * H, 0, 0.21 * H, col);
        if (o.lod < 2) return;
        L.sph(0.03 * H, 0.86 * H, 0, 0.12 * H, o.pale);
        L.cap(0.2 * H, 0.02 * H, 0.36 * H, 0.2 * H, 1.12 * H, 0.36 * H, 0.035 * H, o.dark);
        L.sph(0.2 * H, 1.2 * H + o.wind * 0.1 * H, 0.36 * H, 0.09 * H + 0.05 * H * o.wind, [0.7, 0.9, 1.0], 0.9);
      },
    },
    /* the Heart: a large lit core that beats, on four roots, a crown of two lobes */
    heart: {
      cost: [8, 4],
      draw(L, H, col, o) {
        const e = o.e;
        const beat = 0.5 + 0.5 * Math.sin(o.t * (e.phase === 2 ? 5.2 : 3.2));
        const r = 0.27 * H * (1 + 0.07 * beat);
        const core = e.phase === 2 ? [1.0, 0.36, 0.3] : col;
        L.sph(0, 0.52 * H, 0, r, core, 0.35 + 0.35 * beat);
        for (let k = 0; k < (o.lod > 1 ? 4 : 3); k++) {
          const a = (k * TAU) / (o.lod > 1 ? 4 : 3) + 0.4;
          L.cap(
            Math.cos(a) * 0.16 * H,
            0.38 * H,
            Math.sin(a) * 0.16 * H,
            Math.cos(a) * 0.5 * H,
            0.02 * H,
            Math.sin(a) * 0.5 * H,
            0.065 * H,
            o.dark,
          );
        }
        if (o.lod < 2) return;
        L.sph(0.1 * H, 0.86 * H, 0.12 * H, 0.12 * H, o.pale);
        L.sph(-0.12 * H, 0.84 * H, -0.1 * H, 0.1 * H, o.pale);
        L.sph(0.24 * H, 0.56 * H, 0, 0.07 * H, C_FOE_PALE, 0.9);
      },
    },
  };

  /* The five pocket vehicles. seats: where a rider sits, [f, h, d]. draw(L, col, o). */
  const VEHICLES = {
    /* a long open boat with a swivel gun at the prow */
    skiff: {
      cost: [3, 2],
      seats: [
        [-0.006, 0.006, 0],
        [0.003, 0.006, 0],
      ],
      draw(L, col, o) {
        L.cap(-0.013, 0.004, 0, 0.012, 0.0045, 0, 0.0052, col);
        L.sph(0.017, 0.0062, 0, 0.0034, mul(col, 0.75));
        if (o.lod > 1) L.cap(0.011, 0.009, 0, 0.018, 0.0125, 0, 0.0011, C_METAL);
      },
    },
    /* a flyer: a short body under one long wing, 3 m up */
    wing: {
      cost: [3, 2],
      seats: [[0.001, 0.003, 0]],
      draw(L, col, o) {
        L.cap(-0.007, 0.001, 0, 0.007, 0.0016, 0, 0.0034, col);
        L.cap(-0.001, 0.0046, -0.017, -0.001, 0.0046, 0.017, 0.0014, mul(col, 0.85));
        if (o.lod > 1) L.cap(-0.007, 0.001, 0, -0.012, 0.0062, 0, 0.0011, mul(col, 0.7));
      },
    },
    /* the big one: a fat hull on two axles, a long gun on top */
    crawler: {
      cost: [4, 2],
      seats: [
        [-0.008, 0.016, 0],
        [0, 0.016, 0.003],
        [0.007, 0.016, -0.003],
      ],
      draw(L, col, o) {
        L.cap(-0.011, 0.0095, 0, 0.011, 0.0095, 0, 0.0082, col);
        L.cap(0.009, 0.0042, -0.0105, 0.009, 0.0042, 0.0105, 0.0042, C_METAL);
        if (o.lod < 2) return;
        L.cap(-0.009, 0.0042, -0.0105, -0.009, 0.0042, 0.0105, 0.0042, C_METAL);
        L.cap(0.004, 0.018, 0, 0.024, 0.0205, 0, 0.0013, C_METAL);
      },
    },
    /* a boat that sits low in the water: a hull awash, a dome, a fin */
    diver: {
      cost: [3, 2],
      seats: [
        [-0.003, 0.004, 0],
        [0.005, 0.004, 0],
      ],
      draw(L, col, o) {
        L.cap(-0.012, 0.0005, 0, 0.012, 0.0005, 0, 0.005, col);
        L.sph(0.002, 0.0048, 0, 0.004, [0.72, 0.86, 0.92], 0.2);
        if (o.lod > 1) L.cap(-0.012, 0.003, 0, -0.015, 0.0095, 0, 0.0011, mul(col, 0.7));
      },
    },
    /* small and quick: a slim frame between two wheels */
    runner: {
      cost: [3, 2],
      seats: [[-0.001, 0.0065, 0]],
      draw(L, col, o) {
        L.cap(-0.006, 0.0052, 0, 0.007, 0.0045, 0, 0.0026, col);
        L.sph(0.0085, 0.0036, 0, 0.0036, C_METAL);
        if (o.lod > 1) L.sph(-0.0085, 0.0036, 0, 0.0036, C_METAL);
      },
    },
  };

  /* Every prop kind of site.md. cost: [full, reduced]; drop: may be left out when the budget is short.
     draw(L, p, o): p the prop, o { t, lod, m, st } with st the prop's state as the view reads it. */
  const propDone = (m, p) => {
    const s = p.state || {};
    const ob = m.objective || {};
    if (p.kind === 'lever')
      return !!(s.done === true || s.pulled || s.on || (ob.leverNeed && ob.leverDone >= ob.leverNeed));
    if (p.kind === 'vault' || p.kind === 'valve')
      return !!(s.done === true || s.open || (ob.need && ob.done >= ob.need));
    if (p.kind === 'cache') return !!s.searched;
    if (p.kind === 'mark') return !!(s.lit || s.done || s.tagged);
    if (p.kind === 'crate') return !!(s.delivered || s.done);
    return false;
  };
  const PROPS = {
    /* a tall post with a lit head: the ground it holds is drawn as a ring */
    beacon: {
      cost: [2, 2],
      draw(L, p, o) {
        L.cap(0, 0, 0, 0, 0.03, 0, 0.0022, C_METAL);
        // lit brighter once a beat has been held at it
        const held = p.state === 'held' || o.done;
        L.sph(
          0,
          0.035,
          0,
          (held ? 0.0058 : 0.0046) + 0.0008 * Math.sin(o.t * 3),
          held ? mix(C_BEACON, WHITE, 0.35) : C_BEACON,
          held ? 0.98 : 0.8,
        );
      },
    },
    /* a lever: the arm leans back before it is thrown and forward, lit, after */
    lever: {
      cost: [3, 2],
      draw(L, p, o) {
        const a = o.done ? 0.7 : -0.7;
        L.sph(0, 0.002, 0, 0.0052, C_METAL);
        L.cap(
          0,
          0.004,
          0,
          Math.sin(a) * 0.014,
          0.004 + Math.cos(a) * 0.014,
          0,
          0.0014,
          o.done ? C_REACH : C_SAND,
          o.done ? 0.5 : 0,
        );
        if (o.lod > 1)
          L.sph(
            Math.sin(a) * 0.016,
            0.004 + Math.cos(a) * 0.016,
            0,
            0.0028,
            o.done ? C_REACH : C_SAND,
            o.done ? 0.8 : 0,
          );
      },
    },
    /* the vault: a strongbox on its ledge with three seals that go dark as they break */
    vault: {
      cost: [5, 2],
      draw(L, p, o) {
        const ob = o.m.objective || {};
        const broken = ob.kind === 'vault' ? ob.done | 0 : 0;
        L.cap(0, 0.011, -0.008, 0, 0.011, 0.008, 0.011, [0.36, 0.38, 0.46]);
        L.sph(0, 0.024, 0, 0.005, o.done ? C_REACH : C_SAND, o.done ? 0.9 : 0.15);
        if (o.lod < 2) return;
        for (let k = 0; k < 3; k++)
          L.sph(
            -0.0105,
            0.011,
            (k - 1) * 0.0075,
            0.0026,
            k < broken ? [0.2, 0.2, 0.24] : [1, 0.94, 0.76],
            k < broken ? 0 : 0.85,
          );
      },
    },
    /* a cache: a chest, its lid thrown back once it has been searched */
    cache: {
      cost: [2, 1],
      draw(L, p, o) {
        const st = p.state || {};
        const real = o.done && st.real;
        L.cap(0, 0.004, -0.004, 0, 0.004, 0.004, 0.0046, o.done && !real ? mul(C_CLAY, 0.55) : C_CLAY);
        if (o.lod < 2) return;
        if (o.done) L.sph(-0.0065, 0.0052, 0, 0.0036, real ? [1, 0.94, 0.76] : mul(C_SAND, 0.6), real ? 0.9 : 0);
        else L.cap(0, 0.0086, -0.004, 0, 0.0086, 0.004, 0.0026, C_SAND);
      },
    },
    /* a valve: a standpipe with a wheel that turns a quarter each channel */
    valve: {
      cost: [3, 2],
      draw(L, p, o) {
        const ob = o.m.objective || {};
        const turns = ob.kind === 'valve' ? ob.done | 0 : 0;
        const a = turns * 0.785 + (o.done ? o.t * 2 : 0);
        L.cap(0, 0, 0, 0, 0.016, 0, 0.0038, [0.46, 0.54, 0.64]);
        L.cap(
          Math.cos(a) * 0.008,
          0.019,
          Math.sin(a) * 0.008,
          -Math.cos(a) * 0.008,
          0.019,
          -Math.sin(a) * 0.008,
          0.0017,
          o.done ? C_REACH : C_SAND,
          o.done ? 0.6 : 0,
        );
        if (o.lod > 1)
          L.cap(
            -Math.sin(a) * 0.008,
            0.019,
            Math.cos(a) * 0.008,
            Math.sin(a) * 0.008,
            0.019,
            -Math.cos(a) * 0.008,
            0.0017,
            o.done ? C_REACH : C_SAND,
            o.done ? 0.6 : 0,
          );
      },
    },
    /* a crate on the ground (a carried one rides its carrier's back; a delivered one is gone) */
    crate: {
      cost: [1, 1],
      draw(L) {
        L.cap(0, 0.0046, -0.0022, 0, 0.0046, 0.0022, 0.0046, C_SAND);
      },
    },
    /* a mark: a signal post. Lit: its lamp burns in its element's colour. Unlit: the lamp is dull.
       Veiled: the whole post is a ghost and tells no element. */
    mark: {
      cost: [2, 1],
      draw(L, p, o) {
        const st = p.state || {};
        const veiled = !!st.veiled && !o.done;
        const el = EL[st.el] || EL.O;
        const lamp = veiled ? [0.7, 0.72, 0.76] : o.done ? el : mix(el, [0.4, 0.42, 0.46], 0.55);
        const fl = veiled ? 2 : 0;
        if (o.lod > 1) L.cap(0, 0, 0, 0, 0.02, 0, 0.0014, C_METAL, fl);
        L.sph(0, 0.0235, 0, o.done ? 0.0044 + 0.0006 * Math.sin(o.t * 4) : 0.0036, lamp, (o.done ? 0.92 : 0) + fl);
      },
    },
    /* a burrow: a dark mound with a darker mouth, where foes arrive */
    burrow: {
      cost: [2, 1],
      drop: true,
      draw(L, p, o) {
        L.sph(0, -0.004, 0, 0.011, [0.3, 0.2, 0.24]);
        if (o.lod > 1) L.sph(0.006, 0.002, 0, 0.0056, [0.1, 0.06, 0.1]);
      },
    },
  };

  /* ───────────────────────────── the scene ───────────────────────────── */
  function shieldOf(u) {
    const s = u.states || {};
    return (u.shield | 0) + (s.Shield ? s.Shield.v | 0 || 1 : 0) + (s.Preempt ? 1 : 0);
  }
  /** Is a Hidden foe to be shown at all: Located, or within touch reach of a standing pilot. */
  function foeSeen(m, e) {
    if (!isHidden(e)) return true;
    if (e.states.Located) return true;
    const reach = K('MELEE') + (e.lf.r || 0.008) + K('PILOT_R');
    return (m.heroes || []).some((h) => !h.downed && h.lf && Math.hypot(h.lf.x - e.lf.x, h.lf.z - e.lf.z) <= reach);
  }
  function plantedWind(m) {
    const lf = m.lf;
    const f = lf.beatTicks ? lf.bt / lf.beatTicks : 0;
    return lf.planted ? clamp((f - K('PLANT_AT')) / (1 - K('PLANT_AT')), 0, 1) : 0;
  }

  function collect(m, alpha, ui, focus) {
    const items = [];
    const site = cur.site;
    const dist = (x, z) => Math.hypot(x - focus[0], z - focus[2]);
    const wind = plantedWind(m);
    const flown = ui ? ui.flown : null;
    const heroes = m.heroes || [];
    const vehicles = m.vehicles || [];
    const rideOf = (h) => (h.ride != null ? vehicles.find((v) => v.uid === h.ride) : null);

    /* pilots */
    heroes.forEach((h, seat) => {
      if (!h.lf) return;
      if (rideOf(h)) return; // drawn as a rider on its vehicle
      const p = at(h, alpha);
      const col = PILOT_COLS[seat % PILOT_COLS.length];
      const H = h.lf.h || K('PILOT_H');
      const ghost = isHidden(h) ? 2 : 0;
      const t = p.t || {};
      const flash = clock - (t.hit || -9) < 0.16;
      const carry = !!(h.lf.carry || h.carrying);
      const sh = shieldOf(h) > 0;
      items.push({
        imp: h.uid === flown ? 1000 : 900,
        cost: [(h.downed ? 4 : 10) + (carry ? 1 : 0) + (sh ? 1 : 0), h.downed ? 2 : 8],
        draw(lod) {
          const c = flash ? mix(col, WHITE, 0.6) : col;
          if (h.downed) {
            const L = local(p.x, p.y, p.z, p.yaw, ghost, SELF_LIT);
            const dim = mul(c, 0.55);
            L.cap(-0.36 * H, 0.11 * H, 0, 0.26 * H, 0.12 * H, 0, 0.11 * H, dim);
            L.sph(0.48 * H, 0.11 * H, 0.04 * H, 0.09 * H, mul(c, 0.8));
            if (lod > 1) {
              L.cap(-0.36 * H, 0.08 * H, 0.06 * H, -0.8 * H, 0.06 * H, 0.16 * H, 0.055 * H, mul(dim, 0.7));
              L.cap(0.2 * H, 0.08 * H, -0.1 * H, 0.42 * H, 0.05 * H, -0.36 * H, 0.045 * H, dim);
            }
            return;
          }
          const act = h.lf.act && h.lf.act.k;
          const casting = clamp(1 - (clock - (t.cast || -9)) / 0.45, 0, 1);
          const stride = clamp((t.speed || 0) / K('JOG'), 0, 1.15);
          n = g.LFR.figure(prims, n, [p.x, p.y, p.z], p.yaw, H, c, {
            phase: t.phase || 0,
            stride: act === 'dash' ? 1.2 : stride,
            lean: act === 'dash' ? 0.35 : 0,
            crouch: act === 'channel' || act === 'board' ? 0.4 : 0,
            armUp: act === 'cast' || act === 'channel' ? 1 : casting,
            flags: ghost + (flash ? 0.5 : SELF_LIT),
            head: mix(c, HELMET, 0.78),
          });
          if (lod < 2) return;
          const L = local(p.x, p.y, p.z, p.yaw, ghost, SELF_LIT);
          // a lit visor on the helmet and a pack on the back, leaning as the figure leans (render.js figure)
          const lean = (act === 'dash' ? 0.35 : 0) + 0.2 * (act === 'dash' ? 1.2 : stride) + 0.25 * (act === 'channel' || act === 'board' ? 0.4 : 0);
          const sl = Math.sin(lean);
          const cl = Math.cos(lean);
          const bob = H * 0.0; // the figure lifts its lower foot to the ground; the head sits near 0.95 H standing
          L.sph(sl * 0.43 * H + 0.06 * H, 0.5 * H + cl * 0.43 * H + 0.03 * H + bob, 0, 0.052 * H, VISOR, 0.9);
          L.cap(sl * 0.12 * H - 0.12 * H, 0.5 * H + cl * 0.12 * H, 0, sl * 0.32 * H - 0.12 * H, 0.5 * H + cl * 0.32 * H, 0, 0.075 * H, mul(c, 0.42));
          if (carry) L.cap(-0.2 * H, 0.64 * H, -0.07 * H, -0.2 * H, 0.64 * H, 0.07 * H, 0.13 * H, C_SAND);
          if (sh) L.sph(0, 0.52 * H, 0, 0.64 * H, C_SHIELD, 2.2);
        },
      });
    });

    /* foes */
    (m.enemies || []).forEach((e) => {
      if (!e.lf || e.alive === false) return;
      if (!foeSeen(m, e)) return;
      const p = at(e, alpha);
      const t = p.t || {};
      const H = (e.lf.h || FOE_H[e.type] || 0.016) * (e.elite && e.type !== 'rival' ? 1.0 : 1);
      const ghost = isHidden(e) ? 2 : 0;
      const def = FOES[e.type];
      const flash = clock - (t.hit || -9) < 0.16;
      let col = FOE_TINT[e.type] || C_FOE;
      if (ghost) col = mul(col, 0.7);
      if (flash) col = mix(col, WHITE, 0.65);
      const sh = shieldOf(e) > 0;
      const mine = e.intent && e.intent.target === flown;
      const hasZone = (m.lf.zones || []).some((z) => z.by === e.uid);
      const full = (e.type === 'rival' ? 8 : def ? def.cost[0] : 2) + (e.elite ? 1 : 0) + (sh ? 1 : 0);
      const low = e.type === 'rival' ? 8 : def ? def.cost[1] : 1;
      items.push({
        imp: (e.type === 'heart' ? 860 : e.elite ? 640 : 520) + (mine ? 80 : 0) - 400 * dist(p.x, p.z),
        cost: [full, low],
        draw(lod) {
          const pale = mix(col, C_FOE_PALE, 0.75);
          const L = local(p.x, p.y, p.z, p.yaw, ghost, SELF_LIT, pale);
          const o = {
            t: clock + e.uid * 0.7,
            ph: t.phase || 0,
            st: clamp((t.speed || 0) / K('JOG'), 0, 1),
            wind: hasZone || (e.intent && m.lf.planted) ? wind : 0,
            lod,
            e,
            dark: mix(col, C_FOE_DARK, 0.7),
            pale,
          };
          if (e.type === 'rival') {
            n = g.LFR.figure(prims, n, [p.x, p.y, p.z], p.yaw, H, col, {
              phase: o.ph,
              stride: o.st,
              armUp: o.wind,
              flags: ghost + SELF_LIT,
              head: C_FOE_PALE,
            });
          } else if (def) def.draw(L, H, col, o);
          else {
            L.cap(0, 0.3 * H, 0, 0, 0.7 * H, 0, 0.26 * H, col);
            if (lod > 1) L.sph(0, 0.98 * H, 0, 0.16 * H, o.pale);
          }
          if (lod < 2) return;
          // an elite carries a lit crest over its head
          if (e.elite)
            L.sph(
              0,
              (e.type === 'harrier' ? 1.6 : 1.12) * H + 0.0026 + 0.0006 * Math.sin(clock * 3 + e.uid),
              0,
              0.0015,
              [1, 0.96, 0.84],
              0.95,
            );
          if (sh)
            L.sph(
              0,
              0.52 * H,
              0,
              e.type === 'heart' ? 0.42 * H : Math.max(0.62 * H, (e.lf.r || 0) * 1.5),
              C_SHIELD,
              2.2,
            );
        },
      });
    });

    /* decoys: a pale stand-in figure */
    (m.decoys || []).forEach((d) => {
      if (!d.lf) return;
      const p = at(d, alpha);
      const H = d.lf.h || K('PILOT_H');
      items.push({
        imp: 400 - 400 * dist(p.x, p.z),
        cost: [3, 2],
        drop: true,
        draw(lod) {
          const L = local(p.x, p.y, p.z, p.yaw, 2);
          L.cap(0, 0.3 * H, 0, 0, 0.66 * H, 0, 0.14 * H, C_DECOY);
          L.sph(0, 0.9 * H, 0, 0.1 * H, C_DECOY, 0.3);
          if (lod > 1) L.cap(0, 0.02 * H, 0, 0, 0.3 * H, 0, 0.08 * H, mul(C_DECOY, 0.7));
        },
      });
    });

    /* vehicles, with whoever rides them */
    vehicles.forEach((v) => {
      if (!v.lf) return;
      const def = VEHICLES[v.type];
      if (!def) return;
      const p = at(v, alpha);
      const wreck = (v.hull | 0) <= 0 || v.wrecked;
      const riders = heroes.map((h, seat) => ({ h, seat })).filter((r) => r.h.ride === v.uid);
      const flownIn = riders.some((r) => r.h.uid === flown);
      const col = wreck ? [0.2, 0.2, 0.22] : VEH_COL[v.type] || C_SAND;
      const lift = v.type === 'wing' && !wreck && !v.lf.airY ? (riders.length ? 0.03 : 0.004) : 0;
      items.push({
        imp: (riders.length ? 880 : 460) + (flownIn ? 100 : 0) - 300 * dist(p.x, p.z),
        cost: [def.cost[0] + riders.length * 2, def.cost[1] + riders.length],
        draw(lod) {
          const L = local(p.x, p.y + lift, p.z, p.yaw + (wreck ? 0.6 : 0), 0);
          def.draw(L, col, { lod, t: clock });
          riders.forEach((r, k) => {
            const s = def.seats[k % def.seats.length];
            const c = PILOT_COLS[r.seat % PILOT_COLS.length];
            const H = K('PILOT_H');
            L.cap(s[0], s[1], s[2], s[0] + 0.0008, s[1] + 0.3 * H, s[2], 0.11 * H, c);
            if (lod > 1) L.sph(s[0] + 0.0012, s[1] + 0.5 * H, s[2], 0.09 * H, mix(c, WHITE, 0.45));
          });
        },
      });
    });

    /* props */
    const carried = {};
    heroes.forEach((h) => h.lf && h.lf.carry && typeof h.lf.carry === 'string' && (carried[h.lf.carry] = true));
    const ob = m.objective || {};
    (site.props || []).forEach((p) => {
      const def = PROPS[p.kind];
      if (!def) return; // a dock is a ground zone: a decal, below
      const st = p.state || {};
      if (p.kind === 'crate' && (carried[p.id] || st.carried || st.by != null || st.delivered || st.gone)) return;
      let y = propY.get(p.id);
      if (y == null) {
        y = groundAt(p.x, p.z, p.y);
        propY.set(p.id, y);
      }
      const goal = p.kind !== 'burrow';
      items.push({
        imp: (goal ? 600 : 220) - 320 * dist(p.x, p.z),
        cost: def.cost,
        drop: !!def.drop,
        draw(lod) {
          def.draw(local(p.x, y, p.z, 0, 0), p, { t: clock + p.x * 40, lod, m, done: propDone(m, p), ob });
        },
      });
    });
    return items;
  }

  /** Fit the scene into the primitive budget: first lower detail, then leave out, least important first. */
  function fit(items, budget) {
    let total = 0;
    for (const it of items) {
      it.lod = 2;
      total += it.cost[0];
    }
    stats.lowered = 0;
    stats.dropped = 0;
    if (total <= budget) return total;
    const order = items.slice().sort((a, b) => a.imp - b.imp);
    for (const it of order) {
      if (total <= budget) break;
      if (it.cost[1] < it.cost[0]) {
        total -= it.cost[0] - it.cost[1];
        it.lod = 1;
        stats.lowered++;
      }
    }
    for (const it of order) {
      if (total <= budget) break;
      if (it.drop) {
        total -= it.cost[it.lod === 2 ? 0 : 1];
        it.lod = 0;
        stats.dropped++;
      }
    }
    // still over: the far, plain foes go too (never a pilot, the Heart, an elite or a goal)
    for (const it of order) {
      if (total <= budget) break;
      if (it.lod > 0 && it.imp < 520) {
        total -= it.cost[it.lod === 2 ? 0 : 1];
        it.lod = 0;
        stats.dropped++;
      }
    }
    return total;
  }

  /* ───────────────────────────── decals ───────────────────────────── */
  function buildDecals(m, alpha, ui, focus, zoom) {
    const D = g.LFR.DECAL;
    const out = [];
    const site = cur.site;
    const lf = m.lf;
    const add = (pri, d) => {
      d.pri = pri;
      out.push(d);
    };
    const beatF = lf.beatTicks ? clamp((lf.bt + alpha) / lf.beatTicks, 0, 1) : 0;
    const near = beatF > 0.85; // the downbeat is close
    const dist = (x, z) => Math.hypot(x - focus[0], z - focus[2]);
    const flown = ui ? unitOf(m, ui.flown) : null;
    const fp = flown && flown.lf ? at(flown, alpha) : null;
    const tac = smooth(0.55, 0.95, zoom); // how far out toward the tactical view the camera is
    const big = 1 + 1.6 * tac; // rings grow with the distance, so they stay readable

    /* the flown pilot's ring, and thinner rings for the others */
    (m.heroes || []).forEach((h, seat) => {
      if (!h.lf) return;
      const p = at(h, alpha);
      const mine = flown && h.uid === flown.uid;
      const v = h.ride != null ? (m.vehicles || []).find((x) => x.uid === h.ride) : null;
      const r = (v ? 0.022 : 0.0105) * big;
      if (mine) add(100, { type: D.RING, x: p.x, z: p.z, r, w: 0.0018 * big, col: C_FLOWN, a: 0.95 });
      else
        add(30 - dist(p.x, p.z), {
          type: D.RING,
          x: p.x,
          z: p.z,
          r: r * 0.9,
          w: 0.0011 * big,
          col: PILOT_COLS[seat % PILOT_COLS.length],
          a: h.downed ? 0.9 : 0.6 + 0.3 * tac,
          pulse: !!h.downed,
        });
    });
    /* from the tactical view a body is a few pixels: every foe in sight gets a mark on the ground, as on a map */
    if (tac > 0.05) {
      (m.enemies || []).forEach((e) => {
        if (!e.lf || e.alive === false || !foeSeen(m, e)) return;
        const p = at(e, alpha);
        add(26 - dist(p.x, p.z) + (e.elite || e.type === 'heart' ? 3 : 0), {
          type: D.DISC,
          x: p.x,
          z: p.z,
          r: (e.lf.r || 0.008) + 0.007 * tac,
          w: 0.002,
          col: C_THREAT,
          a: 0.75 * tac,
        });
      });
    }

    /* the armed action: how far it reaches, and what the click would take */
    const aim = ui && ui.aim;
    if (ui && ui.armed && fp) {
      const ok = !!(aim && aim.ok);
      const col = ok ? C_REACH : C_FAR;
      const reach = aim && typeof aim.reach === 'number' && isFinite(aim.reach) ? aim.reach : 0;
      if (reach > 0.001 && reach < 1.5)
        add(96, { type: D.RING, x: fp.x, z: fp.z, r: reach, w: 0.0022, col, a: ok ? 0.85 : 0.6 });
      let tx = null;
      let tz = null;
      let tr = 0.008;
      const tu = aim && aim.target != null ? unitOf(m, aim.target) : null;
      if (tu && tu.lf) {
        const q = at(tu, alpha);
        tx = q.x;
        tz = q.z;
        tr = (tu.lf.r || 0.008) + 0.006;
      } else if (aim && typeof aim.x === 'number') {
        tx = aim.x;
        tz = aim.z;
      } else if (ui.cursor && ui.cursor.ok) {
        tx = ui.cursor.x;
        tz = ui.cursor.z;
      }
      const zone = aim && aim.zone;
      if (zone && typeof zone.x === 'number') {
        if (zone.kind === 'band')
          add(97, { type: D.BAND, x: zone.x, z: zone.z, x2: zone.x2, z2: zone.z2, w: zone.w || 0.01, col, a: 0.55 });
        else
          add(97, {
            type: zone.kind === 'ring' ? D.RING : D.DISC,
            x: zone.x,
            z: zone.z,
            r: zone.r || 0.02,
            w: 0.0016,
            col,
            a: 0.5,
          });
      }
      if (tx != null) {
        add(98, { type: D.RING, x: tx, z: tz, r: tr, w: 0.002, col, a: 0.95, pulse: ok });
        if (ui.armed.kind === 'shape' && fp)
          add(95, { type: D.ARROW, x: fp.x, z: fp.z, x2: tx, z2: tz, w: 0.004, col, a: 0.45 });
      }
    }

    /* foe zones: planted ones are solid and throb as the downbeat nears */
    const zoned = {};
    (lf.zones || []).forEach((z) => {
      if (z.live === false) return;
      zoned[z.by] = true;
      const solid = !!lf.planted;
      const a = solid ? (near ? 0.95 : 0.8) : 0.5;
      const pri = (solid ? 90 : 60) - dist(z.x, z.z) * 10;
      if (z.kind === 'band')
        add(pri, {
          type: D.BAND,
          x: z.x,
          z: z.z,
          x2: z.x2,
          z2: z.z2,
          w: z.w || 0.012,
          col: C_THREAT,
          a,
          pulse: solid && near,
        });
      else if (!solid || z.kind === 'ring')
        add(pri, {
          type: D.RING,
          x: z.x,
          z: z.z,
          r: z.r || 0.02,
          w: z.kind === 'ring' ? z.w || 0.006 : 0.0014,
          col: C_THREAT,
          a,
          pulse: solid && near,
        });
      else
        add(pri, {
          type: D.FILL,
          x: z.x,
          z: z.z,
          r: z.r || 0.02,
          w: 0.0022,
          t: smooth(K('PLANT_AT'), 1, beatF),
          col: C_THREAT,
          a: near ? 0.72 : 0.58,
          pulse: near,
        });
    });

    /* intents not yet planted: a thin ring where the foe is heading, a band from a shooter to its target */
    (m.enemies || []).forEach((e) => {
      if (!e.lf || e.alive === false || !e.intent) return;
      if (!foeSeen(m, e)) return;
      const it = e.intent;
      const p = at(e, alpha);
      const pri = 50 + (flown && it.target === flown.uid ? 12 : 0) - dist(p.x, p.z) * 20;
      const tg = it.target != null ? unitOf(m, it.target) : null;
      if (it.kind === 'los' && tg && tg.lf) {
        // a shot follows its target to the downbeat: the band stays on whoever it is aimed at
        const q = at(tg, alpha);
        add(pri + (lf.planted ? 30 : 0), {
          type: D.CHEVRON,
          x: p.x,
          z: p.z,
          x2: q.x,
          z2: q.z,
          w: 0.0055,
          col: C_THREAT,
          a: lf.planted ? 0.85 : 0.5,
        });
      } else if (!lf.planted && !zoned[e.uid] && it.lf && typeof it.lf.goalX === 'number') {
        // (an intent's lf.zone is the id of a zone in m.lf.zones, drawn above; here there is none yet)
        const zr = it.kind === 'area' ? K('AREA') : 0.014;
        if (it.kind === 'melee' || it.kind === 'area' || it.kind === 'teleStrike')
          add(pri, { type: D.RING, x: it.lf.goalX, z: it.lf.goalZ, r: zr, w: 0.0012, col: C_THREAT, a: 0.55 });
      }
    });

    /* scour, Fields, the beacon's hold, docks */
    (site.scour || []).forEach((s) =>
      add(40 - dist(s.x, s.z) * 10, {
        type: D.DISC,
        x: s.x,
        z: s.z,
        r: s.r || K('SCOUR_R'),
        w: 0.002,
        col: C_SCOUR,
        a: 0.6,
      }),
    );
    /* Fields: the engine's m.fields, centred on a pilot (around) or on the ground (f.lf), reach radius + 0.5 spaces */
    (m.fields || []).forEach((f) => {
      let c = null;
      if (f.around != null) {
        const u = unitOf(m, f.around);
        if (u && u.lf && !u.downed) c = at(u, alpha);
      } else if (f.lf && typeof f.lf.x === 'number') c = f.lf;
      if (!c) return;
      const r = ((f.radius || 0) + 0.5) * K('SPACE');
      add(45 - dist(c.x, c.z) * 10, {
        type: f.ring ? D.RING : D.DISC,
        x: c.x,
        z: c.z,
        r,
        w: f.ring ? 0.004 : 0.0016,
        col: f.side === 'enemy' ? C_THREAT : C_FIELD,
        a: 0.4,
      });
    });
    const ob = m.objective || {};
    (site.props || []).forEach((p) => {
      if (p.kind === 'beacon') {
        const t = ob.kind === 'hold' && ob.need ? clamp((ob.held | 0) / ob.need, 0, 1) : 0;
        add(70, {
          type: D.FILL,
          x: p.x,
          z: p.z,
          r: K('HOLD_R'),
          w: 0.002,
          t: t * 0.999 + 0.001,
          col: C_BEACON,
          a: 0.55,
        });
      } else if (p.kind === 'dock') {
        const pad = site.pads && site.pads[p.node];
        add(42 - dist(p.x, p.z) * 10, {
          type: D.DISC,
          x: p.x,
          z: p.z,
          r: p.r || (pad && pad.r) || 0.03,
          w: 0.0022,
          col: C_DOCK,
          a: 0.5,
        });
      } else if (p.kind === 'mark' && !propDone(m, p) && dist(p.x, p.z) < 0.3) {
        add(20 - dist(p.x, p.z) * 30, {
          type: D.RING,
          x: p.x,
          z: p.z,
          r: 0.009,
          w: 0.001,
          col: [0.9, 0.9, 0.86],
          a: 0.4,
        });
      }
    });

    /* the fence, where the camera is near it (all of it from the tactical view) */
    const f = site.fence;
    if (f) {
      const edges = [
        [f.x0, f.z0, f.x1, f.z0, Math.abs(focus[2] - f.z0)],
        [f.x1, f.z0, f.x1, f.z1, Math.abs(focus[0] - f.x1)],
        [f.x1, f.z1, f.x0, f.z1, Math.abs(focus[2] - f.z1)],
        [f.x0, f.z1, f.x0, f.z0, Math.abs(focus[0] - f.x0)],
      ];
      for (const e of edges)
        if (zoom > 0.62 || e[4] < 0.2)
          add(35 - e[4] * 20, {
            type: D.BAND,
            x: e[0],
            z: e[1],
            x2: e[2],
            z2: e[3],
            w: zoom > 0.62 ? 0.006 : 0.003,
            col: C_FENCE,
            a: zoom > 0.62 ? 0.7 : 0.5,
          });
    }

    out.sort((a, b) => b.pri - a.pri);
    const max = g.LFR.MAX_DECALS || 32;
    stats.decalsCut = Math.max(0, out.length - max);
    if (out.length > max) out.length = max;
    out.reverse(); // the renderer paints later decals over earlier ones: the most important go last
    return out;
  }

  /* ───────────────────────────── the camera ───────────────────────────── */
  const Z_NEAR = 0.06;
  const LOOK_UNDER = 0.14; // how far under the pilot the camera looks, as a share of half the screen's height
  function tacticalDist(site, yaw, pitch, aspect, tanf) {
    const f = site.fence;
    const hw = f ? (f.x1 - f.x0) / 2 + 0.03 : 0.3;
    const hd = f ? (f.z1 - f.z0) / 2 + 0.03 : 0.25;
    const c = Math.abs(Math.cos(yaw));
    const s = Math.abs(Math.sin(yaw));
    const across = hw * s + hd * c; // half-extent along the camera's right
    const along = hw * c + hd * s; // and along its forward, on the ground
    const sp = Math.sin(pitch);
    const cp = Math.cos(pitch);
    // the far edge is further and the near edge nearer than the boom: fit both
    const dv = (along * sp) / tanf + along * cp;
    const dh = across / (tanf * aspect) + along * cp;
    return clamp(Math.max(dv, dh) * 1.06, 0.3, 2.6);
  }
  function camera(m, alpha, ui, dt) {
    const site = cur.site;
    const k = 1 - Math.exp(-dt * 10);
    camS.sYaw += angDiff(camS.sYaw, camS.yaw) * k;
    camS.sPitch = lerp(camS.sPitch, camS.pitch, k);
    camS.sZoom = lerp(camS.sZoom, camS.zoom, k);
    const z = camS.sZoom;
    const aspect = canvas.width / Math.max(1, canvas.height);
    const fov = 0.9;
    const tanf = Math.tan(fov / 2);
    const pitch = clamp(lerp(0.2, 1.12, Math.pow(z, 1.25)) + camS.sPitch, -0.08, 1.4);
    const far = tacticalDist(site, camS.sYaw, Math.max(pitch, 0.9), aspect, tanf);
    const want = Math.exp(lerp(Math.log(Z_NEAR), Math.log(far), z));
    // what it looks at: the flown pilot's chest; from high up, the site's centre
    const flown = ui ? unitOf(m, ui.flown) : null;
    let tx = site.cx;
    let tz = site.cz;
    let ty = null;
    if (flown && flown.lf) {
      const v = flown.ride != null ? (m.vehicles || []).find((x) => x.uid === flown.ride) : null;
      const p = at(v && v.lf ? v : flown, alpha);
      tx = p.x;
      tz = p.z;
      ty = p.y + K('EYE') + (v && v.type === 'wing' && !v.lf.airY ? 0.03 : 0);
    }
    const w = smooth(0.66, 0.97, z);
    if (w > 0) {
      const f = site.fence;
      const cx = f ? (f.x0 + f.x1) / 2 : site.cx;
      const cz = f ? (f.z0 + f.z1) / 2 : site.cz;
      const cy = groundAt(cx, cz) + 0.01;
      tx = lerp(tx, cx, w);
      tz = lerp(tz, cz, w);
      ty = ty == null ? cy : lerp(ty, cy, w);
    }
    if (ty == null) ty = groundAt(tx, tz) + K('EYE');
    if (!camS.has) {
      camS.tx = tx;
      camS.ty = ty;
      camS.tz = tz;
      camS.boom = want;
      camS.has = true;
    }
    const kt = 1 - Math.exp(-dt * 14);
    camS.tx = lerp(camS.tx, tx, kt);
    camS.ty = lerp(camS.ty, ty, 1 - Math.exp(-dt * 8));
    camS.tz = lerp(camS.tz, tz, kt);
    let sx = 0;
    let sy = 0;
    if (camS.shake > 0.01) {
      sx = (rnd() - 0.5) * 0.004 * camS.shake;
      sy = (rnd() - 0.5) * 0.004 * camS.shake;
      camS.shake *= Math.exp(-dt * 9);
    } else camS.shake = 0;
    /* The kit bar and the track take the bottom of the screen, so the camera looks a little under the pilot:
       the pilot stands at about 43% of the height, clear of them. From the tactical view the shift is gone. */
    const drop = LOOK_UNDER * (1 - w) * want * tanf;
    const cy0 = Math.cos(camS.sYaw);
    const sy0 = Math.sin(camS.sYaw);
    const target = [
      camS.tx + sx - cy0 * Math.sin(pitch) * drop,
      Math.max(camS.ty - Math.cos(pitch) * drop, groundAt(camS.tx, camS.tz) + 0.003) + sy,
      camS.tz - sy0 * Math.sin(pitch) * drop,
    ];
    let c = g.LFR.followCam(target, camS.sYaw, pitch, want, cur.set, aspect, fov, waterY);
    // a boom the land shortened lengthens again slowly; shortening is at once (followCam keeps it out of the ground)
    if (c.dist < camS.boom) camS.boom = c.dist;
    else camS.boom = Math.min(c.dist, camS.boom + (c.dist - camS.boom) * (1 - Math.exp(-dt * 5)) + 1e-5);
    if (camS.boom < c.dist - 0.002)
      c = g.LFR.followCam(target, camS.sYaw, pitch, camS.boom, cur.set, aspect, fov, waterY);
    c.zoom = z;
    c.want = want;
    return c;
  }

  /* ───────────────────────────── a frame ───────────────────────────── */
  function writeSprites(m, dt, focus) {
    const S = sprites;
    let k = 0;
    const cap = g.LFR.MAX_PARTICLES;
    for (let i = 0; i < P.n && k < cap; i++) {
      const f = 1 - P.age[i] / P.life[i];
      const o = k++ * 8;
      S[o] = P.x[i];
      S[o + 1] = P.y[i];
      S[o + 2] = P.z[i];
      S[o + 3] = P.size[i] * (0.5 + 0.5 * f);
      S[o + 4] = P.r[i];
      S[o + 5] = P.g[i];
      S[o + 6] = P.b[i];
      S[o + 7] = P.a[i] * Math.min(1, f * 2.2);
    }
    /* the wind's direction as drifting motes (a still site has a few, hanging) */
    const site = cur.site;
    const wind = site.wind;
    const box = 0.2;
    const sp = wind ? 0.05 + 0.1 * gust : 0.004;
    const dx = wind ? wind.dx : 0.6;
    const dz = wind ? wind.dz : 0.3;
    const count = wind ? MOTES : site.fog ? 40 : 14;
    const eye = cam && cam.eye ? cam.eye : null;
    gust *= Math.exp(-dt * 1.2);
    for (let i = 0; i < count && k < cap; i++) {
      const q = motes[i];
      q.x = (q.x + (dx * sp * dt) / box + 1) % 1;
      q.z = (q.z + (dz * sp * dt) / box + 1) % 1;
      q.p += dt * 1.3;
      const x = focus[0] + (q.x - 0.5) * box;
      const z = focus[2] + (q.z - 0.5) * box;
      const y = focus[1] - 0.006 + q.y * 0.04 + 0.002 * Math.sin(q.p);
      const edge = Math.min(q.x, 1 - q.x, q.z, 1 - q.z) * 6;
      // a mote close to the eye would fill the screen as a pale blob: it fades out before it gets there
      const far = eye ? Math.hypot(x - eye[0], y - eye[1], z - eye[2]) : 1;
      const near = clamp((far - 0.04) / 0.05, 0, 1);
      const o = k++ * 8;
      S[o] = x;
      S[o + 1] = y;
      S[o + 2] = z;
      S[o + 3] = wind ? 0.0018 : 0.0014;
      S[o + 4] = 0.9;
      S[o + 5] = 0.92;
      S[o + 6] = 0.95;
      S[o + 7] = (wind ? 0.26 : 0.1) * clamp(edge, 0, 1) * near;
    }
    return k;
  }

  function frame(m, alpha, ui, opts) {
    stats.drawn = false;
    if (!R || !cur || cur.m !== m || !m.lf) return stats;
    opts = opts || {};
    const now = g.performance.now() / 1000;
    const real = clamp(now - (lastTime || now), 0, 0.25);
    lastTime = now;
    const speed = ui && ui.paused ? 0 : ui && typeof ui.speed === 'number' ? ui.speed : 1;
    const dt = opts.dt != null ? opts.dt : real * speed;
    clock += dt;
    sync(m);
    R.resize();

    /* the land: packed again while a cast settles, and whenever the sim's log has grown */
    const set = cur.set;
    const t = landNow(m);
    if (cur.own && m.lf.casts && m.lf.casts.length > cur.casts) {
      for (let i = cur.casts; i < m.lf.casts.length; i++) set.cast(m.lf.casts[i], (m.lf.casts[i].tick || 0) / HZ());
      landUntil = Math.max(landUntil, t + 8);
    }
    if (m.lf.casts) cur.casts = m.lf.casts.length;
    // A borrowed land belongs to the sim: only the core frames it, at the mission's ticks (docs/core.md), and
    // its frame() clears `packed` when anything moved. The view packs what it finds and never moves the clock.
    // A land of the view's own (no runtime to borrow) is framed here.
    const moving = cur.own ? set.frame(t) : false;
    if (moving || !set.packed || landFirst || (cur.own && landUntil > t)) {
      set.pack();
      R.setLand(set);
      landFirst = false;
      stats.packs++;
    }

    /* the water plane: eased up when a flood step raises it */
    const wy = cur.site.waterY;
    if (waterY == null || Math.abs(wy - waterY) < 1e-5) waterY = wy;
    else waterY = lerp(waterY, wy, 1 - Math.exp(-real * Math.max(speed, 0.2) * 1.6));

    cam = camera(m, alpha, ui, opts.dt != null ? 1 : real);
    const focus = [camS.tx, camS.ty, camS.tz];

    n = 0;
    const items = collect(m, alpha, ui, focus);
    fit(items, g.LFR.MAX_PRIMS);
    for (const it of items) if (it.lod > 0) it.draw(it.lod);
    const decals = buildDecals(m, alpha, ui, focus, cam.zoom);
    stepParticles(dt);
    const nSprites = writeSprites(m, dt, focus);

    /* fog thins as the camera climbs, so the tactical view stays a map */
    let look = cur.look;
    const thin = clamp(0.1 / Math.max(cam.dist, 0.02), cur.site.fog ? 0.06 : 0.3, 1);
    if (thin < 0.999) look = Object.assign({}, look, { fogDensity: look.fogDensity * thin });

    const scale = opts.scale || 1;
    const t0 = g.performance.now();
    stats.drawn = R.draw({
      cam,
      time: clock,
      water: waterY,
      look,
      prims,
      nPrims: n,
      decals,
      particles: sprites,
      nParticles: nSprites,
      scale,
      shadows: scale >= 0.4,
    });
    stats.ms = g.performance.now() - t0;
    stats.prims = n;
    stats.decals = decals.length;
    stats.sprites = nSprites;
    stats.items = items.length;
    return stats;
  }

  /* ───────────────────────────── the seam's two questions ───────────────────────────── */
  function project(x, y, z) {
    if (!cam || !canvas) return { x: 0, y: 0, behind: true };
    const p = g.LFR.project(cam, [x, y, z]);
    return {
      x: p.x * (canvas.clientWidth || canvas.width),
      y: p.y * (canvas.clientHeight || canvas.height),
      behind: p.behind,
      depth: p.depth,
    };
  }
  function pick(sx, sy) {
    if (!cam || !cur || !canvas) return { ok: false, x: 0, y: 0, z: 0 };
    const w = canvas.clientWidth || canvas.width;
    const h = canvas.clientHeight || canvas.height;
    const ray = g.LFR.pickRay(cam, sx / Math.max(1, w), sy / Math.max(1, h));
    const o = ray.o;
    const d = ray.d;
    const hit = cur.set.pick(o[0], o[1], o[2], d[0], d[1], d[2]);
    if (hit) return { ok: true, x: hit.x, y: hit.h, z: hit.y };
    // the sky, or the water beyond the land: where the ray meets the level the camera looks at
    if (d[1] < -1e-4) {
      const s = (camS.ty - o[1]) / d[1];
      if (s > 0 && s < 6) return { ok: false, x: o[0] + d[0] * s, y: camS.ty, z: o[2] + d[2] * s };
    }
    return { ok: false, x: camS.tx, y: camS.ty, z: camS.tz };
  }

  function init(cv) {
    View.error = '';
    canvas = cv || (g.document && g.document.getElementById('lf-canvas'));
    if (!canvas) {
      View.error = 'There is no canvas to draw on.';
      return false;
    }
    if (R) return true;
    if (!g.LFR || !g.TL) {
      View.error = 'The renderer (render.js) or the land engine (land.js) did not load.';
      return false;
    }
    try {
      R = g.LFR.Renderer(canvas);
    } catch (e) {
      R = null;
      View.error = 'This device could not build the scene: ' + String((e && e.message) || e);
      return false;
    }
    if (!R) {
      View.error = 'This browser has no WebGL 2, which the mission needs to draw its land. The menus still work.';
      return false;
    }
    prims = new Float32Array(g.LFR.MAX_PRIMS * g.LFR.PRIM_FLOATS);
    sprites = new Float32Array(g.LFR.MAX_PARTICLES * 8);
    return true;
  }

  const View = (LF.View = {
    error: '',
    stats,
    init,
    setMission,
    clear,
    events,
    frame,
    project,
    pick,
    /** Turn and tilt (radians). The tilt is kept inside its limits. */
    turn(dYaw, dPitch) {
      camS.yaw += dYaw || 0;
      camS.pitch = clamp(camS.pitch + (dPitch || 0), -0.3, 0.5);
    },
    /** Zoom: 0 is the close chase view, 1 the high tactical view. */
    zoomBy(d) {
      camS.zoom = clamp(camS.zoom + d, 0, 1);
    },
    setCam(o) {
      if (!o) return;
      if (typeof o.yaw === 'number') camS.yaw = o.yaw;
      if (typeof o.pitch === 'number') camS.pitch = clamp(o.pitch, -0.3, 0.5);
      if (typeof o.zoom === 'number') camS.zoom = clamp(o.zoom, 0, 1);
      if (o.snap) {
        camS.sYaw = camS.yaw;
        camS.sPitch = camS.pitch;
        camS.sZoom = camS.zoom;
        camS.has = false;
      }
    },
    /** The way the camera faces on the ground, radians (0 = east, growing toward north). */
    yaw() {
      return camS.sYaw;
    },
    zoom() {
      return camS.zoom;
    },
    cam() {
      return cam;
    },
    /** Take every body's place afresh, with no slide from where it was (a save was loaded, a pose was set). */
    resync(m) {
      if (!cur || cur.m !== m) return;
      tracks.clear();
      sync(m, true);
    },
    renderer() {
      return R;
    },
    ready() {
      return !!(R && cur);
    },
    /** For the debug overlay and the checks. */
    landCasts() {
      return cur && cur.set ? cur.set.ops.length : 0;
    },
    burst,
    FOE_H,
    PILOT_COLS,
    FOES,
    VEHICLES,
    PROPS,
    EL,
  });
})(typeof window !== 'undefined' ? window : global);
