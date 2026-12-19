/* Landfall — the mission core. Global LF.

   A mission is the engine's own mission object `m` (T.startMission) with one added key, `m.lf`, and one on
   every unit, `u.lf`. This file sites it on the land, steps it at LF.HZ ticks a second, turns the tabletop
   round into a beat, moves bodies over the land, and is the one door to T.damage (LF.hurt) and to the land
   itself (LF.castLand). Faces are played by lf-play.js; verbs, foe policies and objectives register
   themselves (LF.verb, LF.policy, LF.objective) and are reached only through the registries.

   Sim rules: no DOM, no Math.random, no clock. Everything decided here is decided from `m` alone, so
   JSON.parse(JSON.stringify(m)) then LF.attach(m) carries on exactly. What is not state (the DeepSet, this
   tick's events) is kept outside `m`, in LF.rt(m).

   docs/core.md describes all of it; docs/ARCHITECTURE.md is the contract. */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  let T = g.T;
  let TL = g.TL;

  LF.HZ = 30;
  LF.SIM_FILES = [
    'lf-core.js',
    'lf-site.js',
    'lf-play.js',
    'lf-verbs.js',
    'lf-foes.js',
    'lf-objectives.js',
    'lf-vehicles.js',
    'lf-shaper.js',
    'lf-bot.js',
    'lf-run.js',
  ];

  /* Map units: 1 = 100 m. The first block is ARCHITECTURE.md's; the second is this file's own. */
  const K = (LF.K = LF.K || {});
  const defaults = (into, ...tables) => {
    for (const t of tables) for (const k of Object.keys(t)) if (into[k] == null) into[k] = t[k];
    return into;
  };
  defaults(
    K,
    {
      SPACE: 0.08,
      JOG: 0.04, // map units a second
      DASH_LEN: 0.1,
      DASH_TICKS: 8,
      MELEE: 0.036, // touch reach, beyond the two bodies' radii
      RANGE: 0.256,
      FOG_RANGE: 0.16,
      AREA: 0.08,
      BEAT_S: 6,
      MOVE_FROM: 0.1,
      PLANT_AT: 0.65,
      PILOT_H: 0.018,
      PILOT_R: 0.006,
      STEP_UP: 0.004, // a body within this of the ground stands on it; further above, it falls
      SLOPE_FREE: 0.35,
      SLOPE_MAX: 1.4,
      CLIMB: 0.2,
      LEDGE_H: 0.035,
      FLOOD_STEP: 0.012,
      SCOUR_R: 0.036,
      FENCE: 0.12,
      INTERACT_TICKS: 45,
      SIGHT: 0.08,
      HOLD_R: 0.08,
      WIND_SHELTER: 0.12,
      EYE: 0.014,
    },
    {
      PROBE: 0.004, // a slope is measured over the step, or this, whichever is longer
      STRIDE: 0.006, // a body moves in strides of this at most (a Dash or a shove is several a tick)
      FLOOR: 0.002, // a floor has this much air over it and this much ground under it (LF.ground)
      WADE_Y: 0.005, // water deeper than 0.5 m: WADE of the speed
      SWIM_Y: 0.015, // deeper than 1.5 m: SWIM of the speed
      WADE: 0.6,
      SWIM: 0.3,
      FALL: 0.004, // a body in the air drops this far a tick (no fall damage)
      HOVER_Y: 0.008, // how high a Hovering body floats
      SHOVE_TICKS: 6, // a push or pull is carried out over this many ticks (at once on the downbeat)
      SEP: 0.5, // how much of an overlap two bodies give back a tick
      USE_R: 0.048, // an Interact reaches a prop this far from the body's edge
      WET: 0.001, // feet this far under the flood are in it
      SCOUR_LIFT: 0.01, // a scour disc raised this far is clean ground
      SIGHT_STEP: 0.004, // a line of sight is marched in steps of this
      LOG_MAX: 400, // m.log keeps its newest lines
    },
  );

  /* Body sizes by foe type: { r, h }. lf-foes.js may replace or extend the table. */
  LF.BODY = defaults(LF.BODY || {}, {
    hero: { r: K.PILOT_R, h: K.PILOT_H },
    decoy: { r: K.PILOT_R, h: K.PILOT_H },
    pet: { r: 0.004, h: 0.008 },
    biter: { r: 0.005, h: 0.01 },
    stinger: { r: 0.005, h: 0.014 },
    brute: { r: 0.009, h: 0.024 },
    kiter: { r: 0.005, h: 0.016 },
    warden: { r: 0.01, h: 0.026 },
    lurker: { r: 0.006, h: 0.012 },
    binder: { r: 0.007, h: 0.018 },
    spawner: { r: 0.012, h: 0.02 },
    bulwark: { r: 0.012, h: 0.03 },
    harrier: { r: 0.006, h: 0.018 },
    tidecaller: { r: 0.008, h: 0.022 },
    rival: { r: K.PILOT_R, h: K.PILOT_H },
    heart: { r: 0.03, h: 0.08 },
  });

  /* ───────────────────────────── registries ─────────────────────────────
   * LF.verb(name, fn), LF.policy(name, def), LF.objective(kind, def), LF.vehicleKind(id, def),
   * LF.screen(name, def): each sets an entry (or, with one argument, reads it). Every one is guarded, so
   * whichever file loads first makes it and the others add to the same table. */
  /** o[k] if o itself holds k (a name such as 'constructor' finds nothing), else undefined. */
  const own = (o, k) =>
    o != null && (typeof k === 'string' || typeof k === 'number') && Object.prototype.hasOwnProperty.call(o, k)
      ? o[k]
      : undefined;
  LF.own = own;
  function registry(fn, table) {
    const store = (LF[table] = LF[table] || {});
    if (typeof LF[fn] !== 'function')
      LF[fn] = function (name, def) {
        if (def !== undefined) store[name] = def;
        return own(store, name) || null;
      };
  }
  registry('verb', 'verbs');
  registry('policy', 'policies');
  registry('objective', 'objectives');
  registry('vehicleKind', 'vehicleKinds');
  registry('screen', 'screens');
  const TABLE = {
    verb: 'verbs',
    policy: 'policies',
    objective: 'objectives',
    vehicleKind: 'vehicleKinds',
    screen: 'screens',
  };

  /** A soft error, written once in m.lf.warn. */
  LF.warn = function (m, text) {
    if (m && m.lf && !m.lf.warn.includes(text)) m.lf.warn.push(text);
  };
  /** Read a registry for a mission: the entry, or null with 'what:name' noted once in m.lf.warn. Never throws. */
  LF.lookup = function (m, what, name) {
    const def = own(LF[own(TABLE, what)], name);
    if (def) return def;
    LF.warn(m, what + ':' + name);
    return null;
  };

  /* ───────────────────────────── small vector helpers ───────────────────────────── */
  const hyp = Math.hypot;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const P = (a) => (a && a.lf ? a.lf : a); // a unit's place, or a plain { x, z }
  const fin = (v) => typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity;
  LF.V = {
    len: (x, z) => hyp(x, z),
    norm(x, z) {
      let l = hyp(x, z);
      if (!(l > 1e-12)) return { x: 0, z: 0, l: 0 }; // too short to be a direction, or not a number
      if (l === Infinity) {
        // too long to measure: scale it down first, so a huge vector still has a direction
        if (!fin(x) || !fin(z)) return { x: 0, z: 0, l: 0 };
        const s = Math.max(Math.abs(x), Math.abs(z));
        ((x /= s), (z /= s), (l = hyp(x, z)));
      }
      return { x: x / l, z: z / l, l };
    },
    clamp,
    /** Distance from a point to the segment a-b. */
    seg(px, pz, ax, az, bx, bz) {
      const dx = bx - ax;
      const dz = bz - az;
      const l2 = dx * dx + dz * dz;
      const t = l2 > 0 ? clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1) : 0;
      return hyp(px - ax - dx * t, pz - az - dz * t);
    },
  };
  /** Distance over the map between two units or points (centres). */
  LF.dist = function (a, b) {
    const p = P(a);
    const q = P(b);
    return hyp(p.x - q.x, p.z - q.z);
  };
  /** The gap between two bodies: the distance less both radii (a point has none). Melee is gap <= K.MELEE. */
  LF.gap = function (a, b) {
    return LF.dist(a, b) - ((a && a.lf && a.lf.r) || 0) - ((b && b.lf && b.lf.r) || 0);
  };
  const standing = (u) =>
    !!u && (u.kind === 'enemy' ? u.alive : u.kind === 'pet' ? !u.dead : u.kind === 'hero' ? !u.downed : true);
  LF.standing = standing;
  const st = (u) => u.states || {};
  /** Not moved by anything: Anchored, hovering, or riding (the engine's forceImmune). A decoy never moves. */
  const unmoved = (u) => u.kind === 'decoy' || T.isAnchored(u) || !!st(u).Hover || !!st(u).Weightless || u.ride != null;
  LF.unmoved = unmoved;
  const hazardImmune = (u) => !!(st(u).HazardImmune || st(u).Hover || st(u).Weightless || st(u).Stasis);

  /** Every body in play: pilots (downed too), living foes, decoys, living pets. */
  LF.units = function (m) {
    return m.heroes.concat(
      m.enemies.filter((e) => e.alive),
      m.decoys,
      (m.pets || []).filter((p) => !p.dead),
    );
  };
  LF.unit = function (m, uid) {
    return (
      m.heroes.find((u) => u.uid === uid) ||
      m.enemies.find((u) => u.uid === uid) ||
      m.decoys.find((u) => u.uid === uid) ||
      (m.pets || []).find((u) => u.uid === uid) ||
      null
    );
  };
  /** Bodies whose centre is within r of (x, z), nearest first (then by uid). `filter(u)` narrows them. */
  LF.near = function (m, x, z, r, filter) {
    const out = [];
    for (const u of LF.units(m)) {
      if (!u.lf) continue;
      const d = hyp(u.lf.x - x, u.lf.z - z);
      if (d <= r && (!filter || filter(u))) out.push([d, u]);
    }
    return out.sort((a, b) => a[0] - b[0] || a[1].uid - b[1].uid).map((e) => e[1]);
  };
  /** Where a line of sight leaves a unit: [x, y, z]. */
  LF.eye = function (u) {
    return [u.lf.x, u.lf.y + Math.min(K.EYE, u.lf.h * 0.8), u.lf.z];
  };

  /* ───────────────────────────── the runtime, outside m ───────────────────────────── */
  const RT = new WeakMap();
  const intentOf = (c) => ({
    s: c.s,
    m: c.m,
    x: c.x,
    y: c.y,
    h: c.h,
    dx: c.dx,
    dy: c.dy,
    dz: c.dz,
    r: c.r,
    p: c.p,
    tick: c.tick,
  });
  /**
   * Rebuild what is not state: the land (the site's world, then every cast of m.lf.casts replayed at its own
   * tick) and an empty event list. Call it after a load or a copy; LF.rt(m) does so when it has to.
   * rt = { set, world, ev, live, down }: the TL.DeepSet, as of tick m.lf.tick; the TL world (read only: copies
   * of a mission share it); this tick's events; whether the land is still moving (m.lf.tick <=
   * m.lf.landUntil); whether the downbeat is running.
   * Nobody else may call rt.set.frame or rt.set.cast: the land's clock is the mission's ticks.
   */
  let WORLD = null;
  /* The land's world for a site. The last one built is kept: a world is a pure function of the site's land and
     nobody writes to one, so a copy of a mission (a save loaded, a look-ahead) shares it instead of paying for
     its bands again. The key is the land itself: the same seed, water and base heights, number for number. */
  function worldOf(site) {
    const w = WORLD;
    if (w && w.seed === site.seed && w.water === site.water0) {
      const H0 = LF.Site.heights(site);
      let same = w.H0.length === H0.length;
      for (let i = 0; same && i < H0.length; i++) same = w.H0[i] === H0[i];
      if (same) return w;
    }
    return (WORLD = LF.Site.world(site));
  }
  LF.attach = function (m) {
    T = g.T;
    TL = g.TL;
    if (!m || !m.lf) throw new Error('LF.attach: not a Landfall mission (no m.lf)');
    const world = worldOf(m.lf.site);
    const set = new TL.DeepSet(world);
    for (const c of m.lf.casts) {
      set.frame(c.tick / LF.HZ);
      set.cast(intentOf(c), c.tick / LF.HZ);
    }
    set.frame(m.lf.tick / LF.HZ);
    const rt = { set, world, ev: [], live: m.lf.tick <= m.lf.landUntil, down: false };
    RT.set(m, rt);
    return rt;
  };
  LF.rt = function (m) {
    return RT.get(m) || LF.attach(m);
  };
  /** Add an event for the view, the HUD and the sound. The sim never reads one back. */
  LF.emit = function (m, ev) {
    LF.rt(m).ev.push(ev);
    return ev;
  };

  /* ───────────────────────────── the land ───────────────────────────── */
  /**
   * Height of the ground at (x, z) nearest to yHint (the height a body stood at last: it keeps a walker on a
   * tunnel floor). Without a hint, the highest ground there.
   */
  LF.ground = function (m, x, z, yHint) {
    const rt = LF.rt(m);
    if (!rt.set.ops.length) return TL.bilinear(rt.world.H0, clamp(x, 0, 1), clamp(z, 0, 1));
    const set = rt.set;
    let y = set.groundY(x, z, yHint);
    if (yHint == null || yHint !== yHint) return y;
    // The land engine answers with the nearest change from ground to air, however thin. A floor is more than
    // that: K.FLOOR of air over it and K.FLOOR of ground under it. Without the first the body is buried (a
    // pocket closing over it, the sliver left at bedrock under a filled shaft) and its floor is the next one
    // up; without the second it stands on a film, and its floor is the next one down.
    const F = K.FLOOR;
    if (set.field(x, y + F, z) < 0) {
      for (let n = 0; n < 4 && set.field(x, y + F, z) < 0; n++) {
        let b = y + F;
        let a = b + F;
        for (let k = 0; k < 400 && a < 0.6 && set.field(x, a, z) < 0; k++) ((b = a), (a += F));
        for (let k = 0; k < 12; k++) {
          const mid = 0.5 * (a + b);
          if (set.field(x, mid, z) < 0) b = mid;
          else a = mid;
        }
        y = 0.5 * (a + b);
      }
    } else if (set.field(x, y - F, z) >= 0) {
      for (let n = 0; n < 4 && set.field(x, y - F, z) >= 0; n++) {
        let a = y - F;
        let b = a - F;
        for (let k = 0; k < 400 && b > TL.BED - F && set.field(x, b, z) >= 0; k++) ((a = b), (b -= F));
        for (let k = 0; k < 12; k++) {
          const mid = 0.5 * (a + b);
          if (set.field(x, mid, z) < 0) b = mid;
          else a = mid;
        }
        y = 0.5 * (a + b);
      }
    }
    return y;
  };
  /** A clear line over the land between two points (eye to eye): the field is marched every K.SIGHT_STEP. */
  LF.sight = function (m, ax, ay, az, bx, by, bz) {
    const set = LF.rt(m).set;
    const d = hyp(bx - ax, by - ay, bz - az);
    const n = Math.ceil(d / K.SIGHT_STEP);
    for (let i = 1; i < n; i++) {
      const t = i / n;
      if (set.field(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t) < 0) return false;
    }
    return true;
  };
  /** Can a see b over the land? Eye to eye; range is the caller's business. */
  LF.sees = function (m, a, b) {
    const p = LF.eye(a);
    const q = LF.eye(b);
    return LF.sight(m, p[0], p[1], p[2], q[0], q[1], q[2]);
  };
  /**
   * The one way to change the land. `c` is in Landfall's axes (x east, z north, y up):
   *   { cast: 'raise' | 'blast' | 'rift' | 'melt' | 'shatter' | 'twist' | 'quake' | 'shove' | 'bore',
   *     x, z,            where (map units)
   *     y,               height of the cast's centre; default: the ground there
   *     r,               radius, 0.012..0.2 (the wire's range)
   *     p,               power 0..1 (default 0.5)
   *     dx, dy, dz,      the bolt's direction, for rift, shove, bore and blast (default: straight down)
   *     mat }            0 rock (default), 1 sand, 2 mud
   * It is stored in m.lf.casts as the land engine's own 13-byte intent ({ s, m, x, y: z, h: y, dx, dy, dz,
   * r, p, tick }: TL calls the second map axis y and the height h) and cast into the DeepSet at this tick.
   * Returns the stored record, or null: for an unknown cast (with a warning), and once the mission is over
   * (nothing moves then, the land included).
   */
  LF.castLand = function (m, c) {
    const rt = LF.rt(m);
    if (m.over || !c) return null;
    const s = typeof c.cast === 'number' ? c.cast : TL.SPELL_IX[c.cast];
    if (s == null || !TL.SPELLS[s] || !fin(c.x) || !fin(c.z)) {
      LF.warn(m, 'cast:' + c.cast);
      return null;
    }
    const y = fin(c.y) ? c.y : LF.ground(m, c.x, c.z, null);
    let dx = fin(c.dx) ? c.dx : 0;
    let dy = fin(c.dy) ? c.dy : 0;
    let dz = fin(c.dz) ? c.dz : 0;
    const l = hyp(dx, dy, dz);
    if (l < 1e-9) ((dx = 0), (dy = -1), (dz = 0));
    else ((dx /= l), (dy /= l), (dz /= l));
    const rec = {
      s,
      m: c.mat | 0,
      x: clamp(c.x, 0, 1),
      y: clamp(c.z, 0, 1),
      h: y,
      dx,
      dy,
      dz,
      r: clamp(fin(c.r) ? c.r : 0.03, TL.R_MIN, TL.R_MAX),
      p: clamp(fin(c.p) ? c.p : 0.5, 0, 1),
      tick: m.lf.tick,
    };
    m.lf.casts.push(rec);
    const t0 = rec.tick / LF.HZ;
    rt.set.frame(t0);
    rt.set.cast(intentOf(rec), t0);
    rt.set.frame(t0);
    // how long the land moves is written in the mission, so that a copy re-settles its bodies on the same ticks
    let end = t0;
    for (const o of rt.set.ops) if (!o.done) end = Math.max(end, o.t0 + o.life);
    m.lf.landUntil = Math.max(m.lf.landUntil, Math.ceil(end * LF.HZ) + 2);
    rt.live = true;
    LF.emit(m, { t: 'land', cast: TL.SPELLS[s].id, x: rec.x, y: rec.h, z: rec.y, r: rec.r });
    return rec;
  };
  /** Is this unit standing in a hazard: under the flood's water, or in a scour disc not since raised? */
  LF.onHazard = function (m, u) {
    const s = m.lf.site;
    const l = u.lf;
    if (!l) return false;
    const gy = u.ride != null || l.airY > 0 || l.fall ? LF.ground(m, l.x, l.z, l.y) : l.y;
    if (s.flood && (s.flood.max > 0 || (s.flood.sources || []).length) && gy + K.WET < s.waterY) return true;
    for (const d of s.scour) if (hyp(l.x - d.x, l.z - d.z) <= d.r && gy < d.y + K.SCOUR_LIFT) return true;
    return false;
  };
  /** Does land stand within K.WIND_SHELTER upwind of this unit, at body height? */
  LF.sheltered = function (m, u, wind) {
    const y = u.lf.y + u.lf.h * 0.5;
    return !LF.sight(m, u.lf.x, y, u.lf.z, u.lf.x - wind.dx * K.WIND_SHELTER, y, u.lf.z - wind.dz * K.WIND_SHELTER);
  };

  /* ───────────────────────────── bodies on the land ───────────────────────────── */
  /**
   * Put a body on the ground under it. It follows ground within STEP_UP below it and any ground that has risen
   * over its feet; with the ground further below, it is in the air (fall = 1) and `drop` takes it down.
   */
  function snap(m, u) {
    const l = u.lf;
    const air = st(u).Hover || st(u).Weightless ? K.HOVER_Y : 0;
    const gy = LF.ground(m, l.x, l.z, l.y - l.airY);
    if (air > 0) {
      l.airY = air;
      l.y = gy + air;
      l.fall = 0;
      return;
    }
    l.airY = 0;
    if (l.y - gy > K.STEP_UP) l.fall = 1;
    else {
      l.y = gy;
      l.fall = 0;
    }
  }
  /** A body in the air falls K.FALL a tick until it stands (no fall damage). */
  function drop(m, u) {
    const l = u.lf;
    const gy = LF.ground(m, l.x, l.z, l.y);
    l.y = Math.max(gy, l.y - K.FALL);
    l.fall = l.y > gy ? 1 : 0;
  }
  const pin = (m, u) => {
    const id = LF.Site.nearestPad(m.lf.site, u.lf.x, u.lf.z);
    if (id != null) u.pos = id;
  };
  /**
   * Walk a body `dist` along the unit direction (dx, dz) over the land. The slope ahead taxes the step (full
   * speed up to SLOPE_FREE, CLIMB of it at SLOPE_MAX and steeper), water slows it, the fence stops it. Returns
   * how far it went. opt: { free } no slope tax (climbing, hovering); { shove } a forced move: no tax and no
   * wading, but it slides along ground steeper than SLOPE_MAX instead of going through it.
   */
  LF.moveBody = function (m, u, dx, dz, dist, opt) {
    opt = opt || {};
    if (!u || !u.lf || !(dist > 0)) return 0;
    const d = LF.V.norm(dx, dz);
    if (!d.l) return 0;
    // in strides of K.STRIDE at most, each judged where it lands: nothing thinner than a stride is stepped through
    let left = Math.min(dist, 2);
    let moved = 0;
    while (left > 1e-12) {
      const part = Math.min(left, K.STRIDE);
      left -= part;
      const went = stride(m, u, d.x, d.z, part, opt);
      if (!(went > 0)) break; // the fence, or ground too steep to be shoved up
      moved += went;
    }
    if (moved > 0) pin(m, u);
    // a pilot Holding a foe (the `hold` verb) drags it along the way it walks; Anchored, it holds fast
    const hd = moved > 0 && !opt.shove && u.states && u.states.Holding;
    if (hd) {
      const t = LF.unit(m, hd.uid);
      if (t && t.lf && standing(t) && !unmoved(t)) LF.moveBody(m, t, d.x, d.z, moved, { shove: true });
    }
    return moved;
  };
  function stride(m, u, dx, dz, dist, opt) {
    const l = u.lf;
    const site = m.lf.site;
    const flying = l.airY > 0 || l.fall;
    const base = l.y - l.airY;
    const run = Math.max(dist, K.PROBE);
    let go = dist;
    if (opt.shove) {
      if (!flying) {
        const rise = LF.ground(m, l.x + dx * run, l.z + dz * run, base) - base;
        if (rise / run > K.SLOPE_MAX) {
          // steep ground ahead: keep the part of the push that runs along it
          const e = K.PROBE;
          const gx = LF.ground(m, l.x + e, l.z, base) - LF.ground(m, l.x - e, l.z, base);
          const gz = LF.ground(m, l.x, l.z + e, base) - LF.ground(m, l.x, l.z - e, base);
          const gl = hyp(gx, gz);
          if (gl < 1e-9) return 0;
          const dot = (dx * gx + dz * gz) / gl;
          const tx = dx - (dot * gx) / gl;
          const tz = dz - (dot * gz) / gl;
          const tl = hyp(tx, tz);
          if (tl < 0.2) return 0;
          dx = tx / tl;
          dz = tz / tl;
          go = dist * tl;
          const again = LF.ground(m, l.x + dx * run, l.z + dz * run, base) - base;
          if (again / run > K.SLOPE_MAX) return 0;
        }
      }
    } else {
      if (!opt.free && !flying) {
        const s = Math.abs(LF.ground(m, l.x + dx * run, l.z + dz * run, base) - base) / run;
        if (s > K.SLOPE_FREE)
          go *= s >= K.SLOPE_MAX ? K.CLIMB : 1 - ((1 - K.CLIMB) * (s - K.SLOPE_FREE)) / (K.SLOPE_MAX - K.SLOPE_FREE);
      }
      if (!flying) {
        const deep = site.waterY - base;
        if (deep > K.SWIM_Y) go *= K.SWIM;
        else if (deep > K.WADE_Y) go *= K.WADE;
      }
    }
    const to = LF.Site.clampFence(site, l.x + dx * go, l.z + dz * go);
    const moved = hyp(to.x - l.x, to.z - l.z);
    if (moved < 1e-9) return 0;
    l.x = to.x;
    l.z = to.z;
    snap(m, u);
    return moved;
  }

  /**
   * Send a pilot on a quick run of `dist` along (dx, dz): the 'dash' act, which the Dash command and a face's
   * Move both are. The run is carried out over the next ticks at the Dash's pace, the slope taxing it unless
   * opt.free (a climb). A move of its own breaks the pilot's Hidden.
   */
  LF.dashBody = function (m, u, dx, dz, dist, opt) {
    const d = LF.V.norm(dx, dz);
    if (!u || !u.lf || !d.l || !(dist > 0)) return false;
    const n = Math.max(1, Math.ceil((dist * K.DASH_TICKS) / K.DASH_LEN - 1e-9));
    if (u.lf.act && u.lf.act.k === 'channel')
      LF.emit(m, { t: 'channel', uid: u.uid, prop: u.lf.act.prop, on: false, done: false });
    u.lf.act = { k: 'dash', t: 0, n, dx: d.x, dz: d.z, per: dist / n, free: opt && opt.free ? 1 : 0 };
    u.lf.yaw = Math.atan2(d.z, d.x);
    if (u.states && u.states.Hidden && !u.states.Hidden.canMove) {
      delete u.states.Hidden;
      T.fx(m, { t: 'reveal', ent: u.uid });
    }
    return true;
  };

  /* A push or pull under way: u.lf.act = { k: 'shoved', t, n, dx, dz, per, want, moved, src, hurt, crash }. */
  function shoveTick(m, u) {
    const a = u.lf.act;
    if (unmoved(u)) {
      // held since the push began (Anchored, hovering, aboard): it stops where it is, and nothing crashes
      a.crash = 0;
      shoveEnd(m, u);
      return false;
    }
    const before = { x: u.lf.x, z: u.lf.z };
    const step = Math.min(a.per, a.want - a.moved);
    const went = step > 0 ? LF.moveBody(m, u, a.dx, a.dz, step, { shove: true }) : 0;
    a.moved += went;
    a.t++;
    // the fence, a wall of ground, or the end of the push: it is over
    if (a.t >= a.n || went < step * 0.2 || a.moved >= a.want - 1e-9) shoveEnd(m, u);
    return went > 0 || before.x !== u.lf.x || before.z !== u.lf.z;
  }
  function shoveEnd(m, u) {
    const a = u.lf.act;
    u.lf.act = null;
    if (!standing(u)) return;
    const src = a.src != null ? LF.unit(m, a.src) : null;
    const spaces = Math.round(a.moved / K.SPACE);
    // heavy gravity: every space of a push or pull hurts (the engine's `landed`)
    if (a.hurt && spaces > 0)
      LF.hurt(m, src && src.kind === 'hero' ? src : null, u, spaces, {
        kind: 'true',
        trueDmg: true,
        label: 'slams down for',
      });
    // a push by a crashing form that is stopped short (the engine's `crash`, for the pushed unit)
    if (a.crash && a.moved < a.want - K.SPACE * 0.25 && standing(u))
      LF.hurt(m, src, u, a.crash, { kind: 'true', trueDmg: true, label: 'crashes for' });
  }
  function startShove(m, u, dx, dz, dist, o) {
    const n = Math.max(1, K.SHOVE_TICKS);
    const from = { x: u.lf.x, z: u.lf.z };
    if (u.lf.act && u.lf.act.k === 'channel')
      LF.emit(m, { t: 'channel', uid: u.uid, prop: u.lf.act.prop, on: false, done: false });
    u.lf.act = {
      k: 'shoved',
      t: 0,
      n,
      dx,
      dz,
      per: dist / n,
      want: dist,
      moved: 0,
      src: o.src != null ? o.src : null,
      hurt: o.hurt ? 1 : 0,
      crash: o.crash || 0,
    };
    LF.emit(m, { t: 'shove', uid: u.uid, x: from.x, z: from.z, dx, dz, dist, wind: !!o.wind });
    // on the downbeat a shove is carried out at once: the round end that follows reads where units stand
    if (LF.rt(m).down) while (u.lf.act && u.lf.act.k === 'shoved') shoveTick(m, u);
  }
  /**
   * Push or pull a unit `spaces` along the unit direction (dx, dz), as the engine's pushAway / pullToward do
   * on the graph. Anchored, hovering and riding units hold; a pilot with a `noPull` hook is not pulled; a
   * Linked partner goes the same way; light gravity adds a space, heavy gravity deals 1 true damage a space
   * moved; being moved breaks Hidden. `src` is the unit that shoves (or null). opt: { pull } stop beside the
   * source. Returns the spaces begun (0: it held). The move itself is the short 'shoved' act.
   */
  LF.shoveUnit = function (m, u, dx, dz, spaces, src, opt) {
    opt = opt || {};
    if (!u || !u.lf || !(spaces > 0) || !standing(u) || u.kind === 'decoy') return 0;
    if (!opt.viaLink) {
      const o = T.linkedTo(m, u);
      if (o) {
        const r = LF.shoveUnit(m, u, dx, dz, spaces, src, Object.assign({}, opt, { viaLink: true }));
        if (standing(o) && o.lf) LF.shoveUnit(m, o, dx, dz, spaces, src, Object.assign({}, opt, { viaLink: true }));
        return r;
      }
    }
    if (unmoved(u) || (opt.pull && u.kind === 'hero' && T.boonVals(u, 'noPull').length)) {
      T.say(m, `${u.name} holds fast.`);
      return 0;
    }
    const d = LF.V.norm(dx, dz);
    if (!d.l) return 0;
    const grav = (m.place && m.place.gravity) || 'normal';
    const n = spaces + (grav === 'light' ? 1 : 0);
    let dist = n * K.SPACE;
    if (opt.pull && src && src.lf) dist = Math.min(dist, Math.max(0, LF.gap(u, src) - 0.002));
    if (!(dist > 0)) return 0;
    if (st(u).Hidden) {
      delete u.states.Hidden; // breakHidden (private in the engine): being moved breaks Hidden
      T.fx(m, { t: 'reveal', ent: u.uid });
    }
    const crash = src && src.states && src.states.Morph && !opt.pull ? src.states.Morph.crash || 0 : 0;
    startShove(m, u, d.x, d.z, dist, { src: src ? src.uid : null, hurt: grav === 'heavy', crash });
    return n;
  };

  /* ───────────────────────────── the one door to T.damage ─────────────────────────────
   * T.damage is called as it is. The four things in it that read the board are lifted out of the unit before
   * the call and done on the land after it (docs/engine-mission-api.md): the Thorns push, the Preempt step
   * away, a rider's hull (and the wreck), a carried crate. The door refuses the dead and the downed, which
   * T.damage would strike again. opt is T.damage's: { kind, pierce, trueDmg, strike, label, ambush, ... }. */
  const BIG = 1e9;
  LF.hurt = function (m, src, tgt, n, opt) {
    opt = opt || {};
    if (!tgt || !tgt.lf || (!(n > 0) && !opt.forceZero)) return 0;
    if (!standing(tgt) || (tgt.kind === 'decoy' && !m.decoys.includes(tgt))) return 0;
    if (src && src.kind === 'enemy' && !src.alive) return 0; // nor does a dead foe land a blow
    const kind = opt.kind || 'melee';
    const linked = tgt.kind === 'decoy' ? null : T.linkedTo(m, tgt);
    const lifted = [tgt].concat(linked ? [linked] : []).map((u) => {
      const o = { u, step: 0, crate: 0, hull: null, hullWas: 0, up: u.kind === 'hero' && !u.downed };
      const pre = u.states && u.states.Preempt;
      if (pre && pre.reposition) ((o.step = pre.reposition), delete pre.reposition);
      if (u.kind === 'hero' && u.carrying) ((o.crate = u.carrying), (u.carrying = 0));
      if (u.kind === 'hero' && u.ride != null) {
        o.hull = T.vehicleOf(m, u);
        if (o.hull && o.hull.hull < BIG / 2) ((o.hullWas = o.hull.hull), (o.hull.hull = BIG));
        else o.hull = null; // the other rider of the same vehicle already lifted it
      }
      return o;
    });
    let kb = 0;
    const th = tgt.states && tgt.states.Thorns;
    if (th && th.next && th.push && kind === 'melee' && src && src.kind === 'enemy') ((kb = th.push), delete th.push);

    const dealt = T.damage(m, src || null, tgt, n, opt);

    if (kb) {
      const now = tgt.states.Thorns;
      if (now && now.next)
        now.push = kb; // the blow never reached the Thorns (Stasis, a miss): they wait
      else if (src.alive && src.hp > 0 && src.lf)
        LF.shoveUnit(m, src, src.lf.x - tgt.lf.x, src.lf.z - tgt.lf.z, kb, tgt);
    }
    for (const o of lifted) {
      const u = o.u;
      if (o.step) {
        if (u.states.Preempt)
          u.states.Preempt.reposition = o.step; // not spent: the blow was fully blunted
        else if (u.kind === 'hero' && !u.downed && u.ride == null && src && src.lf && !unmoved(u)) {
          const d = LF.V.norm(u.lf.x - src.lf.x, u.lf.z - src.lf.z);
          if (d.l) startShove(m, u, d.x, d.z, o.step * K.SPACE, { src: null });
        }
      }
      if (o.crate && !u.downed) u.carrying = o.crate;
      if (o.hull) {
        const took = BIG - o.hull.hull; // T.hitHull has said so itself (a `hull` fx)
        o.hull.hull = Math.max(0, o.hullWas - took);
        if (o.hull.hull === 0) LF.wreck(m, o.hull);
      }
    }
    // T.damage's own events, with who struck whom (a blow returned to the striker is the target's)
    const by = {};
    if (src) for (const o of lifted) by[o.u.uid] = src.uid;
    if (src && by[src.uid] == null) by[src.uid] = tgt.uid;
    drain(m, by);
    sweepZones(m);
    // a pilot who went down: the objective may have something to say (a carried crate falls, a free site sets
    // the pilot back up)
    const ob = objectiveOf(m);
    for (const o of lifted)
      if (o.up && o.u.downed) {
        o.u.lf.act = null;
        o.u.lf.vx = o.u.lf.vz = 0;
        if (ob && ob.down) ob.down(m, o.u);
      }
    return dealt;
  };
  /** A vehicle at hull 0: gone, its riders set down where it stood (T.wreck without the graph). */
  LF.wreck = function (m, v) {
    if (LF.Vehicles && typeof LF.Vehicles.wreck === 'function') return LF.Vehicles.wreck(m, v);
    const riders = T.ridersOf(m, v);
    m.vehicles = m.vehicles.filter((x) => x !== v);
    m.stats.wrecks = (m.stats.wrecks || 0) + 1;
    T.say(m, `The ${T.vehicleDef(v).name} is wrecked!`, 'enemy');
    riders.forEach((r, i) => {
      for (const k of Object.keys(r.states)) if (r.states[k] && r.states[k].ride) delete r.states[k]; // rideOff
      delete r.ride;
      const a = (i * Math.PI * 2) / Math.max(1, riders.length);
      const to = LF.Site.clampFence(
        m.lf.site,
        v.lf.x + Math.cos(a) * r.lf.r * 2 * (riders.length > 1 ? 1 : 0),
        v.lf.z + Math.sin(a) * r.lf.r * 2 * (riders.length > 1 ? 1 : 0),
      );
      r.lf.x = to.x;
      r.lf.z = to.z;
      r.lf.airY = 0;
      snap(m, r);
      pin(m, r);
      T.say(m, `${r.name} is thrown clear.`, 'enemy');
    });
    T.fx(m, { t: 'wreck', vehicle: v.uid, pos: null });
  };

  /* The engine's own events (m.fx) become Landfall's, placed by uid, and m.fx is emptied. */
  function drain(m, by) {
    if (!m.fx.length) return;
    const at = (uid) => {
      const u = LF.unit(m, uid);
      return u && u.lf ? { x: u.lf.x, y: u.lf.y + u.lf.h * 0.6, z: u.lf.z } : { x: 0, y: 0, z: 0 };
    };
    for (const f of m.fx) {
      if (f.t === 'dmg') {
        const p = at(f.ent);
        LF.emit(m, {
          t: 'hit',
          src: by && by[f.ent] != null ? by[f.ent] : null,
          tgt: f.ent,
          n: f.amount,
          kind: f.kind || 'true',
          x: p.x,
          y: p.y,
          z: p.z,
        });
      } else if (f.t === 'shielded') LF.emit(m, { t: 'shielded', uid: f.ent, n: f.blocked });
      else if (f.t === 'miss') LF.emit(m, { t: 'miss', tgt: f.ent });
      else if (f.t === 'heal') LF.emit(m, { t: 'heal', uid: f.ent, n: f.amount });
      else if (f.t === 'revive') LF.emit(m, { t: 'up', uid: f.ent });
      else if (f.t === 'down') LF.emit(m, { t: 'down', uid: f.ent });
      else if (f.t === 'death') LF.emit(m, { t: 'die', uid: f.ent });
      else if (f.t === 'state') LF.emit(m, { t: 'state', uid: f.ent, k: f.name, on: true });
      else if (f.t === 'reveal') LF.emit(m, { t: 'state', uid: f.ent, k: 'Hidden', on: false });
      else if (f.t === 'roll')
        LF.emit(m, { t: 'roll', uid: f.hero, dice: f.faces.slice(), kinds: (f.kinds || []).slice() });
      else if (f.t === 'over') {
        if (m.won) m.lost = false; // won and lost at once (the last pilot falls as the Heart dies) is won
        LF.emit(m, { t: m.won ? 'win' : 'lose' });
      } else if (f.t === 'round' || f.t === 'play') continue;
      else LF.emit(m, { t: 'fx', fx: f });
    }
    m.fx.length = 0;
  }
  LF.drain = drain;

  /* ───────────────────────────── telegraph zones ───────────────────────────── */
  /** Lock a ground zone for a foe's blow: kind 'disc' (x, z, r), 'band' (x, z to x2, z2, width w) or 'ring' (r, w). */
  LF.zone = function (m, by, kind, o) {
    const z = {
      id: ++m.lf.nz,
      by,
      kind,
      x: o.x,
      z: o.z,
      r: o.r || 0,
      x2: o.x2 == null ? o.x : o.x2,
      z2: o.z2 == null ? o.z : o.z2,
      w: o.w || 0,
      at: m.lf.tick,
      live: true,
    };
    m.lf.zones.push(z);
    return z;
  };
  LF.zoneOf = (m, id) => m.lf.zones.find((z) => z.id === id) || null;
  /** The zone of a foe that no longer stands is dead ground: it stays in the list, not live, until the beat ends. */
  function sweepZones(m) {
    for (const z of m.lf.zones)
      if (z.live) {
        const by = LF.unit(m, z.by);
        if (!by || by.kind !== 'enemy' || !by.alive) z.live = false;
      }
  }
  /** Does a body of radius `pad` at (x, z) touch the zone? */
  LF.inZone = function (zone, x, z, pad) {
    pad = pad || 0;
    if (zone.kind === 'band') return LF.V.seg(x, z, zone.x, zone.z, zone.x2, zone.z2) <= zone.w / 2 + pad;
    const d = hyp(x - zone.x, z - zone.z);
    if (zone.kind === 'ring') return Math.abs(d - zone.r) <= zone.w / 2 + pad;
    return d <= zone.r + pad;
  };

  /* ───────────────────────────── Fields, on the land ─────────────────────────────
   * The record is the engine's, in m.fields. A Field placed on the ground carries lf: { x, z }; one that
   * follows a pilot (`around`) needs nothing more. f.lf.in lists who stood in it last tick, so that
   * "on enter" means crossing its edge. Reach: (radius + 0.5) spaces from its centre. LF.field lays one. */
  function fieldCentre(m, f) {
    if (f.around != null) {
      const u = m.heroes.find((h) => h.uid === f.around);
      return u && !u.downed && u.lf ? u.lf : null;
    }
    return f.lf && fin(f.lf.x) && fin(f.lf.z) ? f.lf : null;
  }
  function inField(f, c, u) {
    if (!u.lf) return false;
    if (f.ring && f.around === u.uid) return false;
    // a Field on the ground covers its space and `radius` more; one around a pilot reaches `radius` (1 at least)
    const spaces = f.around != null ? f.radius || 1 : f.radius || 0;
    return hyp(u.lf.x - c.x, u.lf.z - c.z) <= (spaces + 0.5) * K.SPACE;
  }
  /**
   * Lay a Field on the land: the engine's record ({ around, radius, ring, on, trips, t, owner, side, label, fx })
   * with its place, pushed to m.fields. `at` is { x, z } for one on the ground, or null for one `around` a pilot.
   */
  LF.field = function (m, rec, at) {
    const f = Object.assign(
      {
        nodes: null,
        around: null,
        radius: 0,
        ring: false,
        on: 'end',
        trips: null,
        t: null,
        owner: null,
        side: 'hero',
        label: null,
        fx: [],
      },
      rec,
    );
    f.lf = { x: at ? at.x : null, z: at ? at.z : null, in: null };
    m.fields.push(f);
    return f;
  };
  LF.inField = function (m, f, u) {
    const c = fieldCentre(m, f);
    return !!c && inField(f, c, u);
  };
  const FIELD_HELPS = { hidden: true, heal: true };
  /** Spring one Field on one unit (the engine's springField). `late`: a round-end trip, whose states last a round more. */
  function springField(m, f, u, late) {
    if (st(u).Hover || st(u).Weightless || (u.kind === 'enemy' && !u.alive)) return false;
    const down = u.kind === 'hero' && u.downed;
    const owner = f.owner != null ? m.heroes.find((h) => h.uid === f.owner) || null : null;
    let hit = false;
    for (const x of f.fx) {
      const foe = (u.kind === 'enemy') === (f.side !== 'enemy');
      if (x.kw === 'reveal' || (FIELD_HELPS[x.kw] ? foe : !foe) || (down && x.kw !== 'heal')) continue;
      if (x.if === 'anchored' && (!T.isAnchored(u) || u.anchoredPerm)) continue;
      const t = (x.t || 1) + (late ? 1 : 0);
      if (!hit && !FIELD_HELPS[x.kw])
        T.say(
          m,
          `${u.name} is caught in ${owner ? owner.name + "'s" : 'a'} Field.`,
          u.kind === 'enemy' ? 'hero' : 'enemy',
        );
      hit = true;
      if (x.kw === 'strike')
        LF.hurt(m, owner, u, x.n, {
          kind: x.pierce ? 'true' : 'area',
          trueDmg: !!x.pierce,
          label: f.label || 'is struck by the Field for',
        });
      else if (x.kw === 'weaken') {
        if (!st(u).StatusImmune) {
          const cur = u.states.Weak;
          u.states.Weak = { v: Math.max(x.n, cur ? cur.v : 0), t: Math.max(t, cur ? cur.t : 0) };
          T.fx(m, { t: 'state', ent: u.uid, name: 'Weak' });
        }
      } else if (x.kw === 'anchor') T.anchorEnt(m, u, t);
      else if (x.kw === 'mark') T.markUnit(m, u, { next: x.n || 2 });
      else if (x.kw === 'hidden') {
        const s = u.states.Hidden;
        u.states.Hidden = { t: Math.max(t, s ? s.t : 0), canMove: !!(s && s.canMove) };
        T.fx(m, { t: 'state', ent: u.uid, name: 'Hidden' });
      } else if (x.kw === 'heal') T.healUnit(m, u, x.n);
      else if ((x.kw === 'pull' || x.kw === 'push') && owner && owner.lf) {
        const n = x.n + T.boonSum(owner, 'fieldForce');
        const sign = x.kw === 'pull' ? -1 : 1;
        LF.shoveUnit(m, u, sign * (u.lf.x - owner.lf.x), sign * (u.lf.z - owner.lf.z), n, owner, {
          pull: x.kw === 'pull',
        });
      }
      if (u.kind === 'enemy' ? !u.alive : u.downed) break;
    }
    if (hit && f.trips != null) f.trips--;
    return hit;
  }
  LF.springField = springField;
  function fieldsEnter(m) {
    if (!m.fields.length) return;
    let spent = false;
    const units = m.heroes.concat(m.enemies.filter((e) => e.alive));
    for (const f of m.fields) {
      const c = fieldCentre(m, f);
      // the tick a Field is laid, whoever stands in it is noted, not sprung: "on enter" means crossing its edge
      const first = !f.lf || !f.lf.in;
      if (!f.lf) f.lf = { x: null, z: null, in: null };
      const now = [];
      if (c)
        for (const u of units) {
          if (!inField(f, c, u)) continue;
          now.push(u.uid);
          if (first || f.on !== 'enter' || f.lf.in.includes(u.uid) || (f.trips != null && f.trips <= 0)) continue;
          if (springField(m, f, u, false)) {
            LF.emit(m, { t: 'trap', uid: u.uid, x: c.x, z: c.z });
            if (f.trips != null && f.trips <= 0) spent = true;
          }
        }
      f.lf.in = now;
    }
    if (spent) m.fields = m.fields.filter((f) => f.trips == null || f.trips > 0);
  }
  /**
   * Reveal on the land: foes within `radius` spaces of (x, z) lose Hidden and are Located for `dur` (the
   * engine's revealArea; a pilot's `keen` adds a space). The objective hears of it (caches, veiled marks).
   */
  LF.reveal = function (m, actor, x, z, radius, dur) {
    if (actor && actor.kind === 'hero') radius += T.boonSum(actor, 'keen');
    const r = (radius + 0.5) * K.SPACE;
    for (const e of m.enemies) {
      if (!e.alive || !e.lf || hyp(e.lf.x - x, e.lf.z - z) > r) continue;
      if (e.states.Hidden) {
        delete e.states.Hidden;
        T.fx(m, { t: 'reveal', ent: e.uid });
      }
      const cur = e.states.Located;
      e.states.Located = Object.assign({}, cur || {}, { t: Math.max(dur || 1, cur ? cur.t : 0) });
      T.fx(m, { t: 'state', ent: e.uid, name: 'Located' });
    }
    const ob = objectiveOf(m);
    if (ob && ob.reveal) ob.reveal(m, x, z, r, actor);
  };
  function fieldsAtRoundEnd(m) {
    for (const f of m.fields) {
      const c = fieldCentre(m, f);
      if (!c) continue;
      const owner = f.owner != null ? m.heroes.find((h) => h.uid === f.owner) || null : null;
      if (owner && f.fx.some((x) => x.kw === 'reveal')) LF.reveal(m, owner, c.x, c.z, f.radius || 0, 2);
      if (f.on !== 'end') continue;
      for (const u of m.heroes.concat(m.enemies.filter((e) => e.alive))) {
        if (f.trips != null && f.trips <= 0) break;
        if (inField(f, c, u)) springField(m, f, u, true);
      }
    }
    m.fields = m.fields.filter((f) => f.trips == null || f.trips > 0);
  }

  /* ───────────────────────────── the objective and the policies ───────────────────────────── */
  function objectiveOf(m) {
    return m.objective ? LF.lookup(m, 'objective', m.objective.kind) : null;
  }
  LF.objectiveOf = objectiveOf;
  /** A foe's policy: its own, else the catch-all registered as '*' (a missing one is still noted, once). */
  function policyOf(m, e) {
    const name = (T.ENEMIES[e.type] || {}).policy || e.type;
    return LF.lookup(m, 'policy', name) || own(LF.policies, '*') || null;
  }
  LF.policyOf = policyOf;

  /* ───────────────────────────── a mission begins ───────────────────────────── */
  function body(u, x, z, yaw) {
    const b = LF.BODY[u.kind === 'enemy' ? u.type : u.kind] || LF.BODY.hero;
    u.lf = { x, z, y: 0, yaw, vx: 0, vz: 0, act: null, r: b.r, h: b.h, airY: 0, fall: 0 };
    return u.lf;
  }
  function place(m, u, p, yaw, yHint) {
    const l = body(u, p.x, p.z, yaw);
    l.y = LF.ground(m, l.x, l.z, yHint == null ? null : yHint);
    if (st(u).Hover || st(u).Weightless) ((l.airY = K.HOVER_Y), (l.y += l.airY));
    pin(m, u);
  }
  /**
   * Set a unit the engine has just made (T.spawnEnemy, a decoy) on the land at (x, z): it gets its u.lf, stands on
   * the ground there (nearest yHint, if given) and its pos is pinned. Returns the unit.
   */
  LF.place = function (m, u, x, z, yaw, yHint) {
    const p = LF.Site.clampFence(m.lf.site, x, z);
    place(m, u, p, yaw || 0, yHint);
    return u;
  };
  /** The k-th free place on a pad: counts the bodies already standing on it. */
  function slotOn(m, node) {
    const site = m.lf.site;
    const pad = site.pads[node];
    if (!pad) return { x: site.cx, z: site.cz, y: null };
    const k = LF.units(m).filter((u) => u.lf && hyp(u.lf.x - pad.x, u.lf.z - pad.z) <= pad.r * 1.3).length;
    const p = LF.Site.spawnPos(site, node, k) || { x: pad.x, z: pad.z };
    return { x: p.x, z: p.z, y: pad.y };
  }
  /**
   * The engine's mission, sited. opts: { archetype, tier, seed } (what T.startMission is given), { beatS } the
   * length of a beat in seconds (default K.BEAT_S), { flown } the uid of the pilot the player flies.
   * It builds the site from the spec, starts the engine's mission (whose first dice roll is kept), throws
   * away what round 1 decided on the graph (intents, the senses' Marks and reveals), sets every unit on the
   * land, parks the Proving Ground's vehicles, and begins beat 1.
   */
  LF.newMission = function (run, spec, opts) {
    T = g.T;
    TL = g.TL;
    opts = opts || {};
    const archetype = opts.archetype || (spec.proving ? 'proving' : spec.archetype || 'mission');
    const tier = opts.tier || spec.tier || 1;
    const seed = opts.seed != null ? opts.seed : spec.seed != null ? spec.seed : 1;
    const site = LF.Site.build(spec, { seed });
    const m = T.startMission(run, spec, archetype, tier, seed);
    const beatS = fin(opts.beatS) && opts.beatS > 0 ? opts.beatS : K.BEAT_S;
    m.lf = {
      v: 1,
      tick: 0,
      beatTicks: Math.max(10, Math.round(beatS * LF.HZ)),
      bt: 0,
      planted: false,
      site,
      casts: [],
      landUntil: -1,
      zones: [],
      nz: 0,
      flags: {},
      warn: [],
      flown: null,
      proving: !!spec.proving,
    };
    m.pets = []; // pets are not fielded (DESIGN.md 12.10)
    // round 1's senses ran on the graph: undo them, the land does them again below
    for (const e of m.enemies) {
      delete e.states.Marked;
      if (T.ENEMIES[e.type].hidden && !e.states.Hidden) e.states.Hidden = { t: 99, canMove: true };
      e.intent = null;
    }
    // pilots, then their vehicles, then the foes on their nodes
    m.heroes.forEach((h, i) => place(m, h, LF.Site.startPos(site, spec, i), 0, (site.pads[h.pos] || {}).y));
    if (spec.park) {
      m.vehicles = m.vehicles || [];
      spec.park.forEach((type, i) => {
        const node = (spec.parkAt || [])[i];
        const def = T.VEHICLE_BY[type];
        if (!def || node == null || !site.pads[node]) return;
        m.vehicles.push({ uid: ++m.uids, type, owner: null, pos: node, hull: def.hull, driver: null, used: [] });
      });
    }
    for (const v of m.vehicles || []) {
      const rider = m.heroes.find((h) => h.ride === v.uid);
      const pad = site.pads[v.pos];
      const p = rider ? rider.lf : pad || { x: site.cx, z: site.cz };
      v.lf = { x: p.x, z: p.z, y: LF.ground(m, p.x, p.z, pad ? pad.y : null), yaw: 0, speed: 0 };
    }
    for (const e of m.enemies) {
      const p = slotOn(m, e.pos);
      place(m, e, p, Math.PI, p.y);
    }
    for (const d of m.decoys) {
      const p = slotOn(m, d.pos);
      place(m, d, p, 0, p.y);
    }
    m.lf.flown =
      opts.flown != null && m.heroes.some((h) => h.uid === opts.flown)
        ? opts.flown
        : m.heroes[0]
          ? m.heroes[0].uid
          : null;
    LF.attach(m);
    m.fx.length = 0;
    const ob = objectiveOf(m);
    if (ob && ob.setup) ob.setup(m);
    landClock(m);
    beatBegin(m, true);
    return m;
  };
  /* On the land a carry is a walk there and back, which the board's clock counted as one move each way. A squad of
     fewer than three has fewer hands to share the round trips, so a mission whose whole work is carrying or
     travelling gives it beats more for each pilot short of three (two a pilot for Salvage, one for Survey and the Crossing) (from playtests: a pilot alone, or a pair, ran
     out of beats on every tier 3 Salvage however well it played). */
  const LAND_CLOCK = { salvage: 2, survey: 1 };
  function landClock(m) {
    const ob = m.objective || {};
    const per = LAND_CLOCK[ob.kind];
    if (!per || !m.clock || m.clock.onZero !== 'lose') return;
    const short = Math.max(0, 3 - (m.heroes || []).length);
    if (!short) return;
    m.clock.value += per * short;
    m.lf.clockPlus = per * short; // what the land added to the board's clock, so a check can take it off again
  }

  /* ───────────────────────────── the beat ───────────────────────────── */
  function senses(m, h) {
    // the two instincts T.heroTurnStart resolves on the board, on the land: keen and spot
    if (T.boonVals(h, 'keen').length)
      for (const e of m.enemies)
        if (e.alive && e.states.Hidden && LF.gap(h, e) <= K.MELEE) {
          delete e.states.Hidden;
          T.say(m, `${e.name} is revealed (keen sense).`);
          T.fx(m, { t: 'reveal', ent: e.uid });
        }
    for (const r of T.boonVals(h, 'spot')) {
      const near = m.enemies
        .filter((e) => e.alive && !e.states.Hidden && LF.gap(h, e) <= r * K.SPACE)
        .sort((a, b) => LF.dist(h, a) - LF.dist(h, b) || a.uid - b.uid)[0];
      if (near && !(near.states.Marked && near.states.Marked.next)) T.markUnit(m, near, { next: 2 });
    }
  }
  function chooseIntent(m, e, first) {
    if (!first && e.hy && e.hy.cd > 0) e.hy.cd--; // a hybrid card cools a beat at a time
    if (e.states.Fixed && e.states.Fixed.intent) {
      e.intent = JSON.parse(JSON.stringify(e.states.Fixed.intent));
      return;
    }
    const pol = policyOf(m, e);
    let I = pol && pol.choose ? pol.choose(m, e) || null : null;
    // a hybrid foe's card, when lf-foes.js knows how to play one
    if (LF.Foes && typeof LF.Foes.hybrid === 'function') I = LF.Foes.hybrid(m, e, I) || I;
    if (I && !I.lf) I.lf = { goalX: e.lf.x, goalZ: e.lf.z, stop: 0, zone: null };
    e.intent = I;
  }
  /** A beat begins (T.beginRound on the land). `first`: beat 1, which T.startMission has already begun. */
  function beatBegin(m, first) {
    const L = m.lf;
    const site = L.site;
    L.bt = 0;
    L.planted = false;
    L.zones = [];
    if (!first) {
      m.round += 1;
      if (m.vehicles) m.vehicles.forEach((v) => (v.used = []));
      m.phase = 'hero';
      T.say(m, `— Beat ${m.round} —`, 'sys');
      // waves: the engine's own draws from its own stream, set down on the land
      for (const sp of m.spawns) {
        if (m.round < sp.startRound) continue;
        if (m.enemies.filter((e) => e.alive && e.spawned).length >= sp.max) continue;
        const foes = T.stream(m.rngs, 'foes');
        const nodes = foes.shuffle(sp.nodes);
        if (!nodes.length) continue;
        const count = m.tier >= 2 && m.round % 2 === 0 ? 2 : 1;
        for (let i = 0; i < count && i < nodes.length; i++) {
          const e = T.spawnEnemy(m, foes.pick(sp.pool), m.tier, nodes[i]);
          e.spawned = true;
          m.spawnedCount++;
          const p = slotOn(m, nodes[i]);
          place(m, e, p, Math.PI, p.y);
          T.say(m, `A ${e.name} emerges from the burrow.`, 'enemy');
          LF.emit(m, { t: 'spawn', uid: e.uid, x: e.lf.x, y: e.lf.y, z: e.lf.z });
        }
      }
      for (const e of m.enemies.slice()) {
        if (!e.alive || !e.spawnEvery) continue;
        e.spawnCounter++;
        if (e.spawnCounter < e.spawnEvery) continue;
        e.spawnCounter = 0;
        const b = T.spawnEnemy(m, T.ENEMIES[e.type].spawns, Math.max(1, m.tier - 1), e.pos);
        // beside its parent, on the side of the nearest pilot
        const t = T.liveHeroes(m).sort((a, c) => LF.dist(e, a) - LF.dist(e, c) || a.uid - c.uid)[0];
        const d = t ? LF.V.norm(t.lf.x - e.lf.x, t.lf.z - e.lf.z) : { x: -1, z: 0, l: 1 };
        const off = e.lf.r + (LF.BODY[b.type] || LF.BODY.hero).r + 0.002;
        const to = LF.Site.clampFence(site, e.lf.x + (d.l ? d.x : -1) * off, e.lf.z + (d.l ? d.z : 0) * off);
        place(m, b, to, Math.PI, e.lf.y);
        T.say(m, `${e.name} spawns a ${b.name}.`, 'enemy');
        LF.emit(m, { t: 'spawn', uid: b.uid, x: b.lf.x, y: b.lf.y, z: b.lf.z });
      }
    }
    for (const e of m.enemies) if (e.alive) chooseIntent(m, e, first);
    for (const h of m.heroes) {
      if (first) {
        if (!h.downed) {
          senses(m, h);
          LF.emit(m, { t: 'roll', uid: h.uid, dice: h.held.slice(), kinds: (h.heldDie || []).slice() });
        }
        continue;
      }
      h.rested = false;
      h.freeMove = 0;
      h.roundFlags = { struck: false };
      if (h.downed) continue;
      // T.heroTurnStart on a view of the mission that holds no foes, so its two board lines find nothing:
      // the track slides, round-start passives and Engines fire, the dice are rolled
      T.heroTurnStart(Object.assign({}, m, { enemies: [] }), h);
      senses(m, h);
    }
    for (const h of m.heroes) delete h.rolledAhead;
    LF.emit(m, { t: 'beat', n: m.round });
    drain(m);
  }
  function plant(m) {
    m.lf.planted = true;
    for (const e of m.enemies) {
      if (!e.alive || !e.intent) continue;
      const pol = policyOf(m, e);
      if (pol && pol.plant) pol.plant(m, e);
    }
    LF.emit(m, { t: 'plant' });
  }
  /** The private `tick` of T.roundEnd, line for line. */
  function tickStates(ent) {
    const s = ent.states;
    for (const k of Object.keys(s)) {
      const v = s[k];
      if (k === 'Engines') {
        s[k] = v.filter((x) => --x.t > 0);
        if (!s[k].length) delete s[k];
      } else if (k === 'Marked' && typeof v.t === 'number') {
        if (--v.t <= 0) {
          delete v.each;
          delete v.t;
          if (!v.next) delete s[k];
        }
      } else if (k === 'Empower' || k === 'Freecast') {
        s[k] = v.filter((x) => x.t == null || --x.t > 0);
        if (!s[k].length) delete s[k];
      } else if (v && typeof v.t === 'number' && v.t < 90) {
        v.t--;
        if (v.t <= 0) delete s[k];
      }
    }
  }
  /** Wardens' shields return; the Heart's shield gutters without Spawners; its second phase (engine lines). */
  LF.foesRoundEnd = function (m) {
    for (const e of m.enemies)
      if (e.alive && e.baseShield && e.shield < e.baseShield && e.type === 'warden') e.shield = e.baseShield;
    for (const e of T.liveEnemies(m))
      if (e.boss && e.shield > 0 && !m.enemies.some((x) => x.type === 'spawner' && x.alive)) {
        e.shield = 0;
        e.baseShield = 0;
        T.say(m, "With its Spawners gone, the Heart's shield gutters out.", 'sys');
        T.fx(m, { t: 'state', ent: e.uid, name: 'Shield' });
      }
    for (const e of T.liveEnemies(m))
      if (e.boss && e.phase === 1 && e.hp <= e.maxHp / 2) {
        e.phase = 2;
        e.shield = 0;
        e.baseShield = 0;
        T.say(m, 'THE HEART CRACKS. The Vault begins to drown: four beats.', 'sys');
        m.clock = { value: 4, label: 'Rounds until the Vault drowns', onZero: 'lose' };
        if (m.hazardSpread) m.hazardSpread.dormant = false;
        m.enemies
          .filter((x) => x.type === 'spawner' && x.alive)
          .forEach((x) => {
            x.alive = false;
            x.intent = null;
            T.say(m, `${x.name} collapses.`, 'sys');
            LF.emit(m, { t: 'die', uid: x.uid });
          });
        T.fx(m, { t: 'phase2' });
      }
  };
  /** T.roundEnd in the engine's order, every board-bound step done on the land. */
  function roundEnd(m) {
    const site = m.lf.site;
    m.phase = 'end';
    // 1. dusk faces land, in the order they were placed
    const dusk = m.dusk || [];
    m.dusk = [];
    if (LF.Play && typeof LF.Play.dusk === 'function')
      for (const d of dusk) {
        if (m.over) break;
        LF.Play.dusk(m, d);
      }
    // 2. decoys with a strike hit one foe beside them, once
    for (const d of m.decoys.slice()) {
      if (!d.strike || !d.lf) continue;
      const foe = m.enemies.find((e) => e.alive && LF.gap(d, e) <= K.MELEE);
      if (!foe) continue;
      T.say(m, `The duplicate lashes out at ${foe.name}.`, 'hero');
      LF.hurt(m, m.heroes.find((h) => h.uid === d.owner) || null, foe, d.strike, { kind: 'melee', label: 'strikes' });
      d.strike = 0;
    }
    // 3. wind: every unheld, unsheltered unit goes 1 space downwind (before hazards: it can blow you into one)
    if (m.place && m.place.weather === 'wind') {
      const w = site.wind || { dx: (m.place.wind || 1) < 0 ? -1 : 1, dz: 0 };
      const along = (u) => u.lf.x * w.dx + u.lf.z * w.dz;
      const units = T.liveHeroes(m)
        .concat(T.liveEnemies(m))
        .filter((u) => !u.boss && !unmoved(u) && !u.states.Shield)
        .sort((a, b) => along(b) - along(a) || a.uid - b.uid);
      const moved = [];
      for (const u of units) {
        if (LF.sheltered(m, u, w)) continue;
        if (u.states.Hidden) {
          delete u.states.Hidden;
          T.fx(m, { t: 'reveal', ent: u.uid });
        }
        startShove(m, u, w.dx, w.dz, K.SPACE, { wind: true });
        moved.push(u.uid);
      }
      if (moved.length)
        T.say(m, `The wind drives ${moved.map((id) => LF.unit(m, id).name).join(', ')} downwind.`, 'enemy');
      LF.emit(m, { t: 'wind', dx: w.dx, dz: w.dz, moved });
    }
    // 4. hazards: 3 true to whoever ends the beat in one (a vehicle once, however many ride in it)
    const hulls = [];
    for (const h of T.liveHeroes(m)) {
      if (!LF.onHazard(m, h) || hazardImmune(h)) continue;
      if (h.ride != null) {
        if (hulls.includes(h.ride)) continue;
        hulls.push(h.ride);
      }
      T.say(m, `${h.name} is caught in the hazard.`, 'enemy');
      const soft = Math.max(0, T.RULES.HAZARD_DMG - T.boonSum(h, 'hazardSoft'));
      m.stats.hazardDmg += LF.hurt(m, null, h, soft, { kind: 'true', trueDmg: true, label: 'floods over' });
    }
    for (const p of T.livePets(m))
      if (p.lf && LF.onHazard(m, p) && !hazardImmune(p))
        LF.hurt(m, null, p, T.RULES.HAZARD_DMG, { kind: 'true', trueDmg: true, label: 'floods over' });
    for (const e of T.liveEnemies(m))
      if (!e.boss && LF.onHazard(m, e) && !hazardImmune(e))
        LF.hurt(m, null, e, T.RULES.HAZARD_DMG, { kind: 'true', trueDmg: true, label: 'floods over' });
    // 5. Fields spring on whoever ends the beat in them
    fieldsAtRoundEnd(m);
    // 6. Resonance fades
    if (m.air) for (const k of T.AIR_ELS) if (m.air[k] > 0) m.air[k]--;
    // 7. Wounds bite, then drop
    for (const u of T.liveEnemies(m).concat(T.liveHeroes(m), T.livePets(m))) {
      const w = u.states.Wound;
      if (!w) continue;
      const owner = LF.unit(m, w.owner);
      const from = owner && owner.kind !== 'decoy' && (owner.kind !== 'enemy' || owner.alive) ? owner : null;
      LF.hurt(m, from, u, w.n, { kind: 'true', trueDmg: true, label: `(${w.kind || 'wound'}) wounds` });
      if (w.heal && owner && owner.kind === 'hero' && !owner.downed)
        owner.hp = Math.min(owner.maxHp, owner.hp + w.heal);
      if (w.stay > 0) w.stay--;
      else w.n--;
      if (w.n <= 0 && u.states.Wound === w) delete u.states.Wound;
    }
    // 8. Rewind
    for (const h of T.liveHeroes(m)) {
      const rw = h.states.Rewind;
      if (!rw) continue;
      const back = Math.min(rw.cap, rw.hp - h.hp);
      if (back > 0) {
        h.hp = Math.min(h.maxHp, h.hp + back);
        T.say(m, `${h.name} recovers ${back} of what the beat took.`, 'hero');
      }
      delete h.states.Rewind;
    }
    // 9. the objective's downbeat (a hold counts the beat)
    const ob = objectiveOf(m);
    if (ob && ob.downbeat) ob.downbeat(m);
    // 10. the clock, not on a winning beat
    if (m.clock && !m.won) {
      m.clock.value -= 1;
      if (m.clock.value <= 0 && m.clock.onZero === 'lose') {
        m.lost = true;
        T.say(m, 'The clock runs out.', 'sys');
      }
    }
    // 11. the flood: held back, or one step up
    if (m.hazardSpread && !m.hazardSpread.dormant && !m.won) {
      if (site.flood) site.flood.on = true;
      if (m.hazardSpread.delayed > 0) {
        m.hazardSpread.delayed--;
        T.say(m, 'The flood is held back this beat.', 'sys');
      } else if (LF.Site.floodStep(site)) {
        T.say(m, 'The flood rises.', 'enemy');
        LF.emit(m, { t: 'flood', y: site.waterY, step: site.flood.step });
      }
    }
    // 12. states tick on every pilot, living pet and living foe
    m.heroes.forEach(tickStates);
    T.livePets(m).forEach(tickStates);
    m.enemies.filter((e) => e.alive).forEach(tickStates);
    // 13. Fields and decoys age
    m.fields = m.fields.filter((f) => f.t == null || --f.t > 0);
    m.decoys = m.decoys.filter((d) => --d.t > 0);
    // 14. Wardens and the Heart
    if (LF.Foes && typeof LF.Foes.roundEnd === 'function') LF.Foes.roundEnd(m);
    else LF.foesRoundEnd(m);
    // 15. won or lost
    T.checkEnd(m);
  }
  function downbeat(m) {
    const rt = LF.rt(m);
    LF.emit(m, { t: 'downbeat', n: m.round });
    m.phase = 'enemy';
    for (const h of m.heroes) {
      h.temp = []; // minted dice evaporate (T.finishRound)
      h.freeMove = 0;
    }
    rt.down = true;
    for (const u of LF.units(m)) while (u.lf && u.lf.act && u.lf.act.k === 'shoved') shoveTick(m, u); // shoves under way land now
    for (const e of m.enemies.slice()) {
      if (!e.alive || m.over) continue;
      const I = e.intent;
      if (!I) continue;
      const ab = T.enemyAbility(e, I.key);
      if (ab) {
        if (I.hy && e.hy) e.hy.cd = ab.cdr; // the hybrid card goes away for its face's cooldown and a beat more
        e.lastKey = I.key;
        e.bracedRecently = false;
      }
      const pol = policyOf(m, e);
      if (pol && pol.resolve) pol.resolve(m, e);
      e.intent = null;
      T.checkEnd(m);
    }
    for (const z of m.lf.zones) z.live = false;
    if (!m.over) roundEnd(m);
    rt.down = false;
    drain(m);
  }

  /* ───────────────────────────── commands ───────────────────────────── */
  const no = (why) => ({ ok: false, why });
  const OK = { ok: true };
  const hook = (ns, fn) => (LF[ns] && typeof LF[ns][fn] === 'function' ? LF[ns][fn] : null);
  const breakOwnHidden = (m, h) => {
    if (h.states.Hidden && !h.states.Hidden.canMove) {
      delete h.states.Hidden;
      T.fx(m, { t: 'reveal', ent: h.uid });
    }
  };
  /** The prop an Interact would work: the nearest the objective says is usable, within K.USE_R of the body. */
  function usableProp(m, h) {
    const ob = objectiveOf(m);
    if (!ob || !ob.interact) return null;
    let best = null;
    let bd = Infinity;
    for (const p of m.lf.site.props) {
      const d = hyp(p.x - h.lf.x, p.z - h.lf.z) - h.lf.r;
      if (d > K.USE_R || d >= bd) continue;
      if (ob.usable ? !ob.usable(m, h, p) : p.kind === 'burrow') continue;
      best = p;
      bd = d;
    }
    return best;
  }
  const interactCost = (m, h, prop) => {
    const ob = objectiveOf(m);
    const c = ob && ob.cost ? ob.cost(m, h, prop) : null;
    return c || { ap: T.RULES.INTERACT_AP, elt: null, eln: 0 };
  };
  const downedNear = (m, h, uid) =>
    m.heroes
      .filter((a) => a !== h && a.downed && a.lf && (uid == null || a.uid === uid) && LF.gap(h, a) <= K.MELEE)
      .sort((a, b) => LF.dist(h, a) - LF.dist(h, b) || a.uid - b.uid)[0] || null;

  /* Each command: can(m, h, c) -> { ok, why } changing nothing; run(m, h, c) does it. */
  const CMD = {
    move: {
      can: (m, h, c) => (h.downed ? no('downed') : !fin(c.x) || !fin(c.z) ? no('no direction') : OK),
      run(m, h, c) {
        const d = LF.V.norm(c.x, c.z);
        const k = Math.min(1, hyp(c.x, c.z)); // a wish longer than 1 is a wish of 1
        h.lf.vx = d.x * k;
        h.lf.vz = d.z * k;
      },
    },
    look: {
      can: (m, h, c) => (h.downed ? no('downed') : !fin(c.yaw) ? no('no direction') : OK),
      run(m, h, c) {
        h.lf.yaw = c.yaw;
      },
    },
    dash: {
      can(m, h, c) {
        if (h.downed || h.rested) return no(h.downed ? 'downed' : 'resting');
        if (h.ride != null) return no('inside a vehicle');
        if (T.isAnchored(h)) return no('Anchored');
        if (!fin(c.x) || !fin(c.z) || !LF.V.norm(c.x, c.z).l) return no('no direction');
        if (h.lf.act && (h.lf.act.k === 'dash' || h.lf.act.k === 'shoved')) return no('busy');
        if (!(h.freeMove > 0) && !T.canPay(h, T.RULES.MOVE_AP)) return no('need ' + T.RULES.MOVE_AP + ' AP');
        return OK;
      },
      run(m, h, c) {
        if (h.freeMove > 0) h.freeMove--;
        else T.pay(h, T.RULES.MOVE_AP);
        LF.dashBody(m, h, c.x, c.z, K.DASH_LEN, null);
        LF.emit(m, { t: 'dash', uid: h.uid, dx: h.lf.act.dx, dz: h.lf.act.dz });
      },
    },
    interact: {
      can(m, h) {
        if (h.downed || h.rested) return no(h.downed ? 'downed' : 'resting');
        if (h.ride != null) return no('get out first');
        if (h.lf.act) return no('busy');
        const prop = usableProp(m, h);
        if (!prop) return no('nothing to use here');
        const c = interactCost(m, h, prop);
        if (!T.canPay(h, c.ap || 0, c.elt, c.eln || 0))
          return no(c.eln ? 'needs ' + c.elt + ' (or Omni)' : 'need ' + c.ap + ' AP');
        return { ok: true, prop: prop.id };
      },
      run(m, h) {
        const prop = usableProp(m, h);
        h.lf.vx = h.lf.vz = 0;
        h.lf.act = { k: 'channel', t: 0, n: K.INTERACT_TICKS, prop: prop.id };
        LF.emit(m, { t: 'channel', uid: h.uid, prop: prop.id, on: true, done: false });
      },
    },
    rally: {
      can(m, h, c) {
        if (h.downed || h.rested) return no(h.downed ? 'downed' : 'resting');
        if (h.ride != null) return no('get out first');
        if (!m.heroes.some((a) => a !== h && a.downed)) return no('no downed ally');
        const ally = downedNear(m, h, c.target);
        if (!ally) return no('not beside them');
        if (T.apValue(h) < T.RULES.RALLY_AP) return no('need ' + T.RULES.RALLY_AP + ' AP');
        return { ok: true, target: ally.uid };
      },
      run(m, h, c) {
        const ally = downedNear(m, h, c.target);
        T.pay(h, T.RULES.RALLY_AP);
        ally.downed = false;
        ally.hp = T.RULES.RALLY_HP;
        T.say(m, `${h.name} rallies ${ally.name} back to their feet (${T.RULES.RALLY_HP}).`, 'sys');
        T.fx(m, { t: 'revive', ent: ally.uid });
        T.checkEnd(m);
      },
    },
    pick: {
      can: (m, h, c) => (T.diceSet(h).includes(c.el) && c.el !== 'plain' ? OK : no('not one of your dice')),
      run(m, h, c) {
        T.setRollPick(h, [c.el]);
      },
    },
    /* The dice Channel actions, by the engine's own names: valve, asAP { idx: [i] | [i, j] }, dump { i },
       reroll { idx } (only what a face's reroll has granted: h.lf.reroll). None costs AP. */
    channel: {
      can(m, h, c) {
        if (h.downed) return no('downed');
        if (c.key === 'valve')
          return ['M', 'C', 'S', 'T'].every((f) => h.held.includes(f)) ? OK : no('needs one each of M, C, S and T');
        if (c.key === 'asAP')
          return Array.isArray(c.idx) && T.canSpendAsAP(h, c.idx) ? OK : no('needs a banked Omni or two etherions');
        if (c.key === 'dump') return Number.isInteger(c.i) && c.i >= 0 && c.i < h.held.length ? OK : no('no such die');
        if (c.key === 'reroll') {
          const ok = Array.isArray(c.idx) && c.idx.length > 0 && c.idx.length <= (h.lf.reroll || 0);
          return ok && c.idx.every((i) => Number.isInteger(i) && i >= 0 && i < h.held.length)
            ? OK
            : no('no reroll to spend');
        }
        return no('unknown dice action');
      },
      run(m, h, c) {
        if (c.key === 'valve') T.valve(m, h);
        else if (c.key === 'asAP') T.spendAsAP(m, h, c.idx);
        else if (c.key === 'dump') T.dump(m, h, c.i);
        else if (c.key === 'reroll') {
          T.rerollHeld(m, h, c.idx);
          delete h.lf.reroll;
        }
      },
    },
  };
  /* What other files carry out: [namespace, can, run]. Without the file, the command is refused: 'not built'. */
  const HANDED = {
    face: ['Play', 'can', 'exec'],
    basic: ['Play', 'can', 'exec'],
    gear: ['Play', 'can', 'exec'],
    vcard: ['Play', 'can', 'exec'],
    shape: ['Shaper', 'can', 'cast'],
    board: ['Vehicles', 'can', 'board'],
    leave: ['Vehicles', 'can', 'leave'],
    drive: ['Vehicles', 'can', 'drive'],
  };
  function check(m, c) {
    if (!c || typeof c !== 'object') return no('not a command');
    if (!m || !m.lf) return no('not a Landfall mission');
    if (m.over) return no('the mission is over');
    const h = m.heroes.find((x) => x.uid === c.uid);
    if (!h || !h.lf) return no('no such pilot');
    const mine = own(CMD, c.t);
    if (mine) return mine.can(m, h, c);
    const H = own(HANDED, c.t);
    if (!H) return no('unknown command');
    if (!hook(H[0], H[2])) return no('not built');
    const can = hook(H[0], H[1]);
    return can ? can(m, c) || no('refused') : OK;
  }
  /** Would this command be carried out now? { ok, why }, changing nothing. */
  LF.can = function (m, c) {
    return check(m, c);
  };
  /** Carry out one command now. A refusal emits { t: 'no', uid, why } and changes nothing. */
  LF.exec = function (m, c) {
    let r = check(m, c);
    if (r.ok) {
      const h = m.heroes.find((x) => x.uid === c.uid);
      if (own(CMD, c.t)) CMD[c.t].run(m, h, c);
      else {
        const out = hook(HANDED[c.t][0], HANDED[c.t][2])(m, c);
        if (out && out.ok === false) r = out;
      }
    }
    if (!r.ok)
      LF.emit(m, {
        t: 'no',
        uid: c && typeof c.uid === 'number' ? c.uid : null,
        why: r.why || 'refused',
        cmd: c && typeof c.t === 'string' ? c.t : null,
      });
    else {
      drain(m);
      sweepZones(m);
    }
    return r;
  };

  /* ───────────────────────────── the tick ───────────────────────────── */
  function endChannel(m, h, done) {
    const a = h.lf.act;
    h.lf.act = null;
    LF.emit(m, { t: 'channel', uid: h.uid, prop: a.prop, on: false, done: !!done });
  }
  function finishInteract(m, h) {
    const a = h.lf.act;
    const prop = m.lf.site.props.find((p) => p.id === a.prop) || null;
    const ob = objectiveOf(m);
    // the channel's last event says whether the work was done: `done` is false when it came to nothing
    if (!prop || !ob || !ob.interact) return endChannel(m, h, false);
    const c = interactCost(m, h, prop);
    if (!T.canPay(h, c.ap || 0, c.elt, c.eln || 0)) {
      endChannel(m, h, false);
      LF.emit(m, {
        t: 'no',
        uid: h.uid,
        why: c.eln ? 'needs ' + c.elt + ' (or Omni)' : 'need ' + (c.ap || 0) + ' AP',
        cmd: 'interact',
      });
      return;
    }
    h.lf.act = null; // the pilot's hands are free while the objective does its part
    if (!ob.interact(m, h, prop)) {
      LF.emit(m, { t: 'channel', uid: h.uid, prop: a.prop, on: false, done: false });
      LF.emit(m, { t: 'no', uid: h.uid, why: 'nothing to do', cmd: 'interact' });
      return;
    }
    LF.emit(m, { t: 'channel', uid: h.uid, prop: a.prop, on: false, done: true });
    T.pay(h, c.ap || 0, c.elt, c.eln || 0); // the cost is taken when the channel completes
    LF.emit(m, { t: 'prop', id: prop.id, state: prop.state });
    T.checkEnd(m);
  }
  function moveBodies(m) {
    const L = m.lf;
    const eased = [];
    const ease = (u) => {
      if (!eased.includes(u)) eased.push(u);
    };
    for (const h of m.heroes) {
      const l = h.lf;
      if (h.downed || h.ride != null) continue;
      const a = l.act;
      if (a && a.k === 'shoved') {
        shoveTick(m, h);
        continue;
      }
      if (a && a.k === 'dash') {
        if (!T.isAnchored(h)) LF.moveBody(m, h, a.dx, a.dz, a.per, { free: !!a.free || l.airY > 0 });
        if (++a.t >= a.n) l.act = null;
        continue;
      }
      const wish = hyp(l.vx, l.vz);
      if (a && a.k === 'channel') {
        if (wish > 1e-6)
          endChannel(m, h, false); // moving cancels it; the progress is not kept
        else {
          if (++a.t >= a.n) finishInteract(m, h);
          continue;
        }
      }
      if (wish > 1e-6 && !T.isAnchored(h)) {
        const free = l.airY > 0 || !!(h.states.Morph && h.states.Morph.climb);
        const went = LF.moveBody(m, h, l.vx, l.vz, (K.JOG / LF.HZ) * Math.min(1, wish), { free });
        if (went > 0) breakOwnHidden(m, h);
      }
    }
    // foes walk toward their goal in the move window: speed spaces of it, the slope taxing the rest
    const from = Math.round(K.MOVE_FROM * L.beatTicks);
    const to = Math.round(K.PLANT_AT * L.beatTicks);
    const window = L.bt >= from && L.bt < to && !L.planted;
    for (const e of m.enemies) {
      if (!e.alive || !e.lf) continue;
      const a = e.lf.act;
      if (a && a.k === 'shoved') {
        shoveTick(m, e);
        continue;
      }
      const I = e.intent;
      if (!window || !I || !I.lf || !(e.speed > 0) || T.isAnchored(e)) continue;
      const pol = policyOf(m, e);
      if (pol && pol.steer) pol.steer(m, e);
      const d = LF.V.norm(I.lf.goalX - e.lf.x, I.lf.goalZ - e.lf.z);
      const left = d.l - (I.lf.stop || 0);
      if (left <= 1e-4) continue;
      e.lf.yaw = Math.atan2(d.z, d.x);
      LF.moveBody(m, e, d.x, d.z, Math.min(left, (e.speed * K.SPACE) / Math.max(1, to - from)), {
        free: e.lf.airY > 0,
      });
    }
    for (const u of (m.pets || []).filter((p) => !p.dead && p.lf))
      if (u.lf.act && u.lf.act.k === 'shoved') shoveTick(m, u);
    const vt = hook('Vehicles', 'tick');
    if (vt) vt(m);
    for (const h of m.heroes) {
      if (h.ride == null) continue;
      const v = T.vehicleOf(m, h);
      if (!v || !v.lf) continue;
      if (h.lf.x !== v.lf.x || h.lf.z !== v.lf.z || h.lf.y !== v.lf.y) {
        h.lf.x = v.lf.x;
        h.lf.z = v.lf.z;
        h.lf.y = v.lf.y;
        h.lf.yaw = v.lf.yaw;
        pin(m, h);
      }
    }
    // soft separation: two bodies that overlap give back part of the overlap, each by its share
    const bodies = LF.units(m).filter((u) => u.lf && standing(u) && u.ride == null && u.kind !== 'pet');
    for (let i = 0; i < bodies.length; i++)
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i];
        const b = bodies[j];
        const over = a.lf.r + b.lf.r - hyp(a.lf.x - b.lf.x, a.lf.z - b.lf.z);
        if (over <= 1e-9) continue;
        const fa = unmoved(a) ? 0 : 1;
        const fb = unmoved(b) ? 0 : 1;
        if (!fa && !fb) continue;
        let d = LF.V.norm(b.lf.x - a.lf.x, b.lf.z - a.lf.z);
        if (!d.l) d = { x: a.uid < b.uid ? 1 : -1, z: 0, l: 1 };
        const push = over * K.SEP;
        const site = L.site;
        if (fa) {
          const p = LF.Site.clampFence(
            site,
            a.lf.x - (d.x * push * fa) / (fa + fb),
            a.lf.z - (d.z * push * fa) / (fa + fb),
          );
          a.lf.x = p.x;
          a.lf.z = p.z;
          ease(a);
        }
        if (fb) {
          const p = LF.Site.clampFence(
            site,
            b.lf.x + (d.x * push * fb) / (fa + fb),
            b.lf.z + (d.z * push * fb) / (fa + fb),
          );
          b.lf.x = p.x;
          b.lf.z = p.z;
          ease(b);
        }
      }
    // a body the separation moved, or one that began or stopped hovering, finds its ground; one in the air falls a step
    for (const u of LF.units(m)) {
      if (!u.lf || u.ride != null) continue;
      const hov = !!(st(u).Hover || st(u).Weightless);
      if (eased.includes(u) || hov !== u.lf.airY > 0) {
        snap(m, u);
        if (eased.includes(u)) pin(m, u);
      }
      if (u.lf.fall) drop(m, u);
    }
  }
  /** The land has moved a tick: every body rides it, or is left in the air; parked vehicles and riders too. */
  function landMoved(m) {
    for (const u of LF.units(m)) if (u.lf && u.ride == null) snap(m, u);
    for (const v of m.vehicles || []) {
      if (!v.lf) continue;
      v.lf.y = LF.ground(m, v.lf.x, v.lf.z, v.lf.y);
      for (const r of T.ridersOf(m, v)) if (r.lf) r.lf.y = v.lf.y;
    }
  }
  /**
   * Advance one tick. In order: (1) commands; (2) bodies move; (3) proximity rules (Fields on enter, the
   * objective's tick); (4) at K.PLANT_AT of the beat, foes plant; (5) at its end, the downbeat (foes resolve,
   * then the round end in the engine's order) and, unless the mission is over, the next beat start;
   * (6) the objective's check and the engine's. Nothing moves once m.over is set.
   */
  LF.step = function (m, cmds) {
    const rt = LF.rt(m);
    const L = m.lf;
    rt.ev = [];
    if (m.over) return rt.ev;
    const said = m.log.length;
    if (cmds) for (const c of cmds) LF.exec(m, c);
    moveBodies(m);
    fieldsEnter(m);
    const ob = objectiveOf(m);
    if (ob && ob.tick) ob.tick(m);
    L.tick++;
    L.bt++;
    if (!L.planted && L.bt >= Math.round(K.PLANT_AT * L.beatTicks)) plant(m);
    if (L.bt >= L.beatTicks) {
      downbeat(m);
      if (!m.over) beatBegin(m, false);
    }
    if (!m.over) {
      if (ob && ob.check) ob.check(m);
      T.checkEnd(m);
    }
    drain(m);
    sweepZones(m);
    // the land is always as of the tick the mission is at, for whoever reads it between steps
    rt.live = L.tick <= L.landUntil;
    if (rt.live) {
      rt.set.frame(L.tick / LF.HZ);
      landMoved(m);
    }
    // what the engine said this tick, for the HUD's log; m.log keeps its newest lines
    for (let i = said; i < m.log.length; i++) LF.emit(m, { t: 'say', text: m.log[i].text, tone: m.log[i].who });
    if (m.log.length > K.LOG_MAX) m.log.splice(0, m.log.length - K.LOG_MAX);
    return rt.ev;
  };
})(typeof window !== 'undefined' ? window : global);
