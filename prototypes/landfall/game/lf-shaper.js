/* Landfall — the Shaper. Global LF (LF.Shaper).

   Every pilot carries eight casts that reshape the land, two for each element (DESIGN.md §4). A cast costs one
   banked etherion of its element (Omni pays for any), reaches 2.5 spaces from the caster with no line of sight
   needed, deals no damage, and is instant. This file is also where card faces and foes leave marks on the
   land. docs/shaper.md has the measured shape of everything here.

   The hooks the core calls (docs/core.md):

     LF.Shaper.can(m, cmd)    would this `shape` command be carried out? { ok, why }, changing nothing
     LF.Shaper.cast(m, cmd)   carry it out: { t: 'shape', uid, cast, tx, ty, tz, dx, dy, dz }
     LF.Shaper.mark(ctx, fx)  after each effect of a play (lf-play.js): the mark that effect leaves, if any

   and what the other files read:

     LF.Shaper.CASTS                         the eight casts, as data (name, element, key, price, reach, text)
     LF.Shaper.aim(m, uid, cast, cursor)     where a cast would land, in LF.aim's shape, for the view and HUD
     LF.Shaper.foeMark(m, foe, intent, x, z) for lf-foes.js to call when a foe's blow lands at (x, z)
     LF.Shaper.shake(m, x, z)                the Heart's second phase shakes the site (foeMark calls it once)

   Rules kept here: the land changes only through LF.castLand, units are pushed only through LF.shoveUnit, the
   price is taken by the engine's own T.canPay / T.pay, and nothing here deals damage. The land engine's
   DeepStore is never used. State is plain data in m: m.lf.shaper = { beat, marks, skipped, shook } (made by the
   first mark) and the once-only notice m.lf.flags.landForgets.

   Sim rules: no DOM, no Math.random, no clock; nothing here needs chance, so it draws from no stream. */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const K = (LF.K = LF.K || {});
  const Shaper = (LF.Shaper = LF.Shaper || {});
  const hyp = Math.hypot;
  const fin = (v) => typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const no = (why) => ({ ok: false, why });
  const OK = { ok: true, why: null };
  const SPACE = () => (fin(K.SPACE) ? K.SPACE : 0.08);

  /* ───────────────────────────── the numbers ───────────────────────────── */
  /* Map units (1 = 100 m). Every number below was tuned by measuring the land it makes (docs/shaper.md,
     checks/shaper.check.js): r and p are LF.castLand's radius and strength, `lift` moves the cast's centre
     above (+) or below (-) the ground, which is what makes a mound tall and narrow and a crater steep. */
  Shaper.REACH = 2.5; // spaces from the caster to the point of a cast
  Shaper.MARKS_A_BEAT = 4; // marks left by faces and foes in one beat, all pilots and foes together
  Shaper.CROWD = 32; // a mark is not left on a map tile that already has this many sources (the GPU reads 40)
  Shaper.LAND = {
    raise: { r: 0.036, p: 0.8, lift: 0.02 },
    blast: { r: 0.02, p: 0.4, lift: -0.0192 },
    rift: { r: 0.05, p: 0.2, ahead: 0.06 }, // centred `ahead` along the aim, so the trench starts at the point
    shatter: { cracks: 3, r: 0.022, p: 0, out: 0.02, gain: { r: 0.07, p: 0.15 } },
    bore: { r: 0.0222, p: 0.25, lift: 0.011, probe: 0.005, ahead: 0.015 }, // level; a wall is looked for every `probe`, `ahead` of the walker
    shove: { r: 0.15, p: 1, within: 1, spaces: 1 }, // whoever stands within `within` spaces goes `spaces`
    melt: { r: 0.08, p: 1 },
    twist: { r: 0.091, p: 0.098 }, // inside the gentle limit: strength at most 0.1 over a radius of at least 0.09
  };

  /** The eight casts. `key` is the key that arms it, with Shift for the second cast of an element. */
  const cast = (id, n, el, key, shift, txt, zone) => ({
    cast: id,
    n,
    name: n,
    el,
    key,
    shift,
    keys: (shift ? 'Shift ' : '') + key,
    price: { el, n: 1 },
    reach: Shaper.REACH,
    txt,
    zone,
    land: Shaper.LAND[id],
  });
  Shaper.CASTS = [
    cast(
      'raise',
      'Raise',
      'M',
      'Z',
      false,
      'A mound 3 m across and 2.5 m high at the point: it blocks sight between two standing pilots, breaks the wind, and lifts whoever stands there.',
      { kind: 'disc', r: 0.018 },
    ),
    cast(
      'blast',
      'Blast',
      'M',
      'Z',
      true,
      'A crater 4 m across and nearly 3 m deep at the point: whoever stands there drops in, and crossing it costs a walker about 2 seconds.',
      { kind: 'disc', r: 0.031 },
    ),
    cast(
      'rift',
      'Rift',
      'C',
      'X',
      false,
      'A trench 12 m long, 3 m wide and 2 m deep, from the point along your aim: crossing it costs a walker about 2 seconds.',
      { kind: 'band', len: 0.124, w: 0.032 },
    ),
    cast(
      'shatter',
      'Shatter',
      'C',
      'X',
      true,
      'Breaks the ground within half a space of the point into cracks a metre deep: crossing it costs a walker about a second, and marks already there grow rougher.',
      { kind: 'disc', r: 0.045 },
    ),
    cast(
      'bore',
      'Bore',
      'S',
      'C',
      false,
      'A level tunnel 10 m long along your aim, through anything. It opens at the foot of the first wall between you and the point, or at the point if the way is clear.',
      { kind: 'band', len: 0.094, w: 0.025 },
    ),
    cast(
      'shove',
      'Shove',
      'S',
      'C',
      true,
      'Slides the ground along your aim, and everyone within 1 space of the point goes 1 space with it. The Anchored hold.',
      { kind: 'disc', r: 0.08 },
    ),
    cast(
      'melt',
      'Melt',
      'T',
      'V',
      false,
      'Smooths the land within 1 space of the point back toward its untouched shape: mounds sink, craters and trenches fill.',
      { kind: 'disc', r: 0.08 },
    ),
    cast(
      'twist',
      'Twist',
      'T',
      'V',
      true,
      'Turns the ground about the point, and whoever stands on it, anticlockwise seen from above: an eighth of a turn at the point, less further out, nothing past 14 m.',
      { kind: 'disc', r: 0.145 },
    ),
  ];
  const BY = {};
  for (const c of Shaper.CASTS) BY[c.cast] = c;
  const castOf = (name) =>
    typeof name === 'string' && Object.prototype.hasOwnProperty.call(BY, name) ? BY[name] : null;
  Shaper.castOf = castOf;

  /* Marks: what a face's effect or a foe's blow leaves. A small table from the verb to a shape, and from the
     element paid to how the shape is cut. Sizes are castLand's r and p. */
  Shaper.MARKS = {
    crater: { cast: 'blast', r: 0.012, per: 0.0015, rMax: 0.03, p: 0.3, lift: 0, min: 3 }, // r grows with each point of damage
    groove: { cast: 'rift', r: 0.02, per: 0.004, rMax: 0.03, p: 0, min: 2 }, // r grows with each space past `min`
    berm: { cast: 'raise', r: 0.016, p: 0.4, lift: 0.004, out: 0.02, threat: 4 }, // `out` from the pilot, toward a foe within `threat` spaces
    slam: { cast: 'blast', r: 0.02, p: 0.4, lift: -0.006 },
    pit: { cast: 'blast', r: 0.03, p: 0.5, lift: -0.012 },
    wall: { cast: 'raise', r: 0.024, p: 0.5, lift: 0.008, out: 0.014 },
    quake: { cast: 'quake', r: 0.12, p: 0.6 },
    shake: { cast: 'quake', r: 0.2, p: 1 },
  };
  /* The element paid: Mass cuts bigger, Charge sharper, Space wider and shallower, Time smaller and in sand
     (which slumps soft). `none` is a Physical face or a plain basic. */
  Shaper.MARK_EL = {
    M: { size: 1.25, p: 0, mat: 0 },
    C: { size: 1, p: 0.2, mat: 0 },
    S: { size: 1.15, p: -0.15, mat: 0 },
    T: { size: 0.85, p: 0, mat: 1 },
    none: { size: 1, p: 0, mat: 0 },
  };
  /* verb -> mark. A strike marks only when it is an area blow; blink (and every verb not named) leaves nothing. */
  Shaper.FACE_MARKS = { strike: 'crater', force: 'groove', shield: 'berm', ward: 'berm', brace: 'berm', blink: null };
  /* '<foe type>.<ability key>' -> mark. Every other blow is too small to mark the land. */
  Shaper.FOE_MARKS = {
    'brute.slam': 'slam',
    'bulwark.quake': 'quake',
    'bulwark.brace': 'wall',
    'warden.brace': 'wall',
    'heart.crush': 'pit',
  };

  /* ───────────────────────────── helpers ───────────────────────────── */
  const heroOf = (m, uid) => (m && m.heroes ? m.heroes.find((h) => h.uid === uid) || null : null);
  const groundAt = (m, x, z, hint) => LF.ground(m, x, z, fin(hint) ? hint : null);
  /** The horizontal unit heading of a cast: the command's aim, else from the caster to the point, else its facing. */
  function heading(h, c, x, z) {
    let dx = fin(c.dx) ? c.dx : 0;
    let dz = fin(c.dz) ? c.dz : 0;
    let l = hyp(dx, dz);
    if (l < 1e-6) {
      dx = x - h.lf.x;
      dz = z - h.lf.z;
      l = hyp(dx, dz);
    }
    if (l < 1e-6) {
      const yaw = fin(h.lf.yaw) ? h.lf.yaw : 0;
      dx = Math.cos(yaw);
      dz = Math.sin(yaw);
      l = 1;
    }
    return { x: dx / l, z: dz / l };
  }
  /** The radius and strength the land engine keeps of a cast (the wire rounds both). */
  function wire(r, p) {
    const TL = g.TL;
    const lo = TL && fin(TL.R_MIN) ? TL.R_MIN : 0.012;
    const hi = TL && fin(TL.R_MAX) ? TL.R_MAX : 0.2;
    return {
      r: lo + (Math.round(clamp((r - lo) / (hi - lo), 0, 1) * 255) / 255) * (hi - lo),
      p: Math.round(clamp(p, 0, 1) * 255) / 255,
    };
  }
  /**
   * How far the land turns (radians, anticlockwise seen from above: +x toward +z) at distance d from the centre
   * of a Twist. The land engine's own shape: full strength at the centre, nothing past 1.6 radii.
   */
  Shaper.turnAt = function (d) {
    const q = wire(Shaper.LAND.twist.r, Shaper.LAND.twist.p);
    const sup = g.TL && g.TL.SUP && fin(g.TL.SUP.twist) ? g.TL.SUP.twist : 1.6;
    const R = sup * q.r;
    const w = 1 - (d * d) / (R * R);
    return w > 0 ? (0.6 + 2.0 * q.p) * w * w : 0;
  };
  /** Bodies a cast can move: standing, on the land, within r of (x, z); lowest uid first. */
  function standingNear(m, x, z, r) {
    return LF.units(m)
      .filter((u) => u.lf && LF.standing(u) && hyp(u.lf.x - x, u.lf.z - z) <= r)
      .sort((a, b) => a.uid - b.uid);
  }
  /** A cast is not a blow: a move it starts hurts no one, whatever the gravity or the caster's form. */
  function gentle(u, dist) {
    const a = u && u.lf ? u.lf.act : null;
    if (!a || a.k !== 'shoved' || a.t !== 0) return;
    a.hurt = 0;
    a.crash = 0;
    if (fin(dist)) {
      a.want = dist;
      a.per = dist / Math.max(1, a.n);
    }
  }
  /** Once a mission: the list of sources is full, and from now on the oldest heal as new ones are made. */
  function forget(m) {
    const set = LF.rt(m).set;
    if (!set || !(set.dropped > 0)) return;
    const flags = m.lf.flags || (m.lf.flags = {});
    if (flags.landForgets) return;
    flags.landForgets = 1;
    const max = fin(set.max) ? set.max : 256;
    g.T.say(m, `The land holds ${max} marks. From now on each new one lets the oldest heal over.`, 'sys');
  }
  /** castLand, with `lift` over the ground at the point. Returns the record, or null. */
  function land(m, id, x, z, y, r, p, more) {
    return LF.castLand(m, Object.assign({ cast: id, x, z, y, r, p }, more || {}));
  }

  /* ───────────────────────────── a cast ───────────────────────────── */
  /** Everything `can` and `cast` agree on: { ok, why, h, C, x, z }. Changes nothing. */
  function judge(m, c) {
    if (!c || typeof c !== 'object') return no('not a command');
    if (!m || !m.lf) return no('not a Landfall mission');
    const C = castOf(c.cast);
    if (!C) return no('unknown cast');
    const h = heroOf(m, c.uid);
    if (!h || !h.lf) return no('no such pilot');
    if (h.downed) return no('downed');
    if (h.ride != null) return no('inside a vehicle');
    if (!fin(c.tx) || !fin(c.tz)) return no('no ground point');
    if (c.tx < 0 || c.tx > 1 || c.tz < 0 || c.tz > 1) return no('off the map');
    if (hyp(c.tx - h.lf.x, c.tz - h.lf.z) > Shaper.REACH * SPACE() + 1e-9) return no('out of reach');
    if (!g.T.canPay(h, 0, C.el, 1)) return no('needs ' + C.el + ' (or Omni)');
    return { ok: true, why: null, h, C, x: c.tx, z: c.tz };
  }
  Shaper.can = function (m, c) {
    const j = judge(m, c);
    return j.ok ? OK : no(j.why);
  };

  /**
   * Where a Bore opens. Walking from the caster toward the point, the first wall met is where the tunnel goes
   * in, at the level of the ground in front of it; with no wall on the way it opens at the point itself. A wall
   * is ground that stands more than eye height above the walker a metre and a half ahead.
   */
  function boreMouth(m, h, x, z, hintY) {
    const L = Shaper.LAND.bore;
    const d = hyp(x - h.lf.x, z - h.lf.z);
    const far = { x, z, y: groundAt(m, x, z, hintY) };
    if (d < L.probe) return far;
    const ux = (x - h.lf.x) / d;
    const uz = (z - h.lf.z) / d;
    const eye = fin(K.EYE) ? K.EYE : 0.014;
    let py = groundAt(m, h.lf.x, h.lf.z, h.lf.y);
    for (let s = 0; s <= d + 1e-9; s += L.probe) {
      const qx = h.lf.x + ux * s;
      const qz = h.lf.z + uz * s;
      py = groundAt(m, qx, qz, py);
      if (groundAt(m, qx + ux * L.ahead, qz + uz * L.ahead, null) - py > eye) return { x: qx, z: qz, y: py };
    }
    return far;
  }

  const DO = {
    raise(m, h, c, x, z, y) {
      const L = Shaper.LAND.raise;
      land(m, 'raise', x, z, y + L.lift, L.r, L.p);
    },
    blast(m, h, c, x, z, y) {
      const L = Shaper.LAND.blast;
      land(m, 'blast', x, z, y + L.lift, L.r, L.p);
    },
    rift(m, h, c, x, z, y, d) {
      const L = Shaper.LAND.rift;
      const cx = x + d.x * L.ahead;
      const cz = z + d.z * L.ahead;
      land(m, 'rift', cx, cz, groundAt(m, cx, cz, y), L.r, L.p, { dx: d.x, dy: 0, dz: d.z });
    },
    shatter(m, h, c, x, z, y, d) {
      const L = Shaper.LAND.shatter;
      const a0 = Math.atan2(d.z, d.x);
      // cracks from the point, the first along the aim; then the land engine's own roughening over them
      for (let k = 0; k < L.cracks; k++) {
        const a = a0 + (k * 2 * Math.PI) / L.cracks;
        const ux = Math.cos(a);
        const uz = Math.sin(a);
        const cx = x + ux * L.out;
        const cz = z + uz * L.out;
        land(m, 'rift', cx, cz, groundAt(m, cx, cz, y), L.r, L.p, { dx: ux, dy: 0, dz: uz });
      }
      land(m, 'shatter', x, z, y, L.gain.r, L.gain.p);
    },
    bore(m, h, c, x, z, y, d) {
      const L = Shaper.LAND.bore;
      const at = boreMouth(m, h, x, z, c.ty);
      land(m, 'bore', at.x, at.z, at.y + L.lift, L.r, L.p, { dx: d.x, dy: 0, dz: d.z });
    },
    shove(m, h, c, x, z, y, d) {
      const L = Shaper.LAND.shove;
      const T = g.T;
      // who stands there is read before the ground moves
      const list = standingNear(m, x, z, L.within * SPACE());
      land(m, 'shove', x, z, y, L.r, L.p, { dx: d.x, dy: 0, dz: d.z });
      const done = {};
      for (const u of list) {
        if (done[u.uid] || !LF.standing(u)) continue;
        // hovering and riding bodies are not on the ground; the Anchored are, and hold (the core says so)
        if (LF.unmoved(u) && !T.isAnchored(u)) continue;
        const o = T.linkedTo(m, u);
        LF.shoveUnit(m, u, d.x, d.z, L.spaces, h);
        gentle(u);
        done[u.uid] = 1;
        if (o) {
          gentle(o);
          done[o.uid] = 1;
        }
      }
    },
    melt(m, h, c, x, z, y) {
      const L = Shaper.LAND.melt;
      land(m, 'melt', x, z, y, L.r, L.p);
    },
    twist(m, h, c, x, z, y) {
      const L = Shaper.LAND.twist;
      const T = g.T;
      const q = wire(L.r, L.p);
      const sup = g.TL && g.TL.SUP && fin(g.TL.SUP.twist) ? g.TL.SUP.twist : 1.6;
      const list = standingNear(m, x, z, sup * q.r);
      land(m, 'twist', x, z, y, L.r, L.p);
      const done = {};
      for (const u of list) {
        if (done[u.uid] || !LF.standing(u)) continue;
        if (LF.unmoved(u) && !T.isAnchored(u)) continue;
        const ox = u.lf.x - x;
        const oz = u.lf.z - z;
        // the land turns by this much where the unit stands (its height above or below the centre counts)
        const a = Shaper.turnAt(hyp(ox, oz, u.lf.y - (u.lf.airY || 0) - y));
        const nx = ox * Math.cos(a) - oz * Math.sin(a);
        const nz = ox * Math.sin(a) + oz * Math.cos(a);
        const chord = hyp(nx - ox, nz - oz);
        if (chord < 1e-5) {
          // at the very centre the unit only turns where it stands
          if (a > 0 && !T.isAnchored(u) && fin(u.lf.yaw)) u.lf.yaw += a;
          continue;
        }
        const o = T.linkedTo(m, u);
        const went = LF.shoveUnit(m, u, nx - ox, nz - oz, chord / SPACE(), h);
        gentle(u, chord);
        done[u.uid] = 1;
        if (went && fin(u.lf.yaw)) u.lf.yaw += a;
        if (o) {
          gentle(o, chord);
          done[o.uid] = 1;
        }
      }
    },
  };

  /** Carry out a `shape` command. The price is taken first, by the engine; the cast is instant. */
  Shaper.cast = function (m, c) {
    const j = judge(m, c);
    if (!j.ok) return no(j.why);
    const { h, C, x, z } = j;
    const T = g.T;
    const y = groundAt(m, x, z, fin(c.ty) ? c.ty : null);
    const d = heading(h, c, x, z);
    T.pay(h, 0, C.el, 1);
    DO[C.cast](m, h, c, x, z, y, d);
    T.say(m, `${h.name} casts ${C.n}.`, 'hero');
    LF.emit(m, {
      t: 'play',
      uid: h.uid,
      kind: 'shape',
      card: null,
      face: null,
      name: C.n,
      cast: C.cast,
      el: C.el,
      x,
      y,
      z,
      target: null,
    });
    forget(m);
    return { ok: true, why: null };
  };

  /**
   * Where a cast would land, for the view and the HUD: LF.aim's shape, { ok, why, target, ally, x, z, y, reach,
   * zone }. `cursor` is { x, z, y }; without one the point is a space ahead of the pilot. The point and the
   * ground it would cover are given even when the cast is refused, so the reason can be drawn where it applies.
   */
  Shaper.aim = function (m, uid, name, cursor) {
    const out = {
      ok: false,
      why: null,
      target: null,
      ally: null,
      x: null,
      z: null,
      y: null,
      reach: Shaper.REACH * SPACE(),
      zone: null,
    };
    const h = heroOf(m, uid);
    const C = castOf(name);
    if (!m || !m.lf || !h || !h.lf) return Object.assign(out, { why: 'no such pilot' });
    if (!C) return Object.assign(out, { why: 'unknown cast' });
    const cur = cursor || {};
    const yaw = fin(h.lf.yaw) ? h.lf.yaw : 0;
    let x = fin(cur.x) ? cur.x : fin(cur.tx) ? cur.tx : h.lf.x + Math.cos(yaw) * SPACE();
    let z = fin(cur.z) ? cur.z : fin(cur.tz) ? cur.tz : h.lf.z + Math.sin(yaw) * SPACE();
    const hint = fin(cur.y) ? cur.y : fin(cur.ty) ? cur.ty : null;
    const cmd = { t: 'shape', uid, cast: C.cast, tx: x, tz: z, ty: hint };
    const j = judge(m, cmd);
    out.ok = j.ok;
    out.why = j.ok ? null : j.why;
    if (x < 0 || x > 1 || z < 0 || z > 1) return out;
    const d = heading(h, cmd, x, z);
    let y = groundAt(m, x, z, hint);
    if (C.cast === 'bore') {
      const at = boreMouth(m, h, x, z, hint);
      x = at.x;
      z = at.z;
      y = at.y;
    }
    out.x = x;
    out.z = z;
    out.y = y;
    out.zone =
      C.zone.kind === 'band'
        ? { kind: 'band', x, z, x2: x + d.x * C.zone.len, z2: z + d.z * C.zone.len, w: C.zone.w }
        : { kind: 'disc', x, z, r: C.zone.r };
    return out;
  };

  /* ───────────────────────────── marks ───────────────────────────── */
  function state(m) {
    const S = m.lf.shaper || (m.lf.shaper = { beat: m.round | 0, marks: 0, skipped: 0, shook: 0 });
    if (S.beat !== (m.round | 0)) {
      S.beat = m.round | 0;
      S.marks = 0;
    }
    return S;
  }
  /** The most sources any map tile under a disc already carries, by the land engine's own index. */
  Shaper.crowdAt = function (m, x, z, r) {
    const TL = g.TL;
    const set = LF.rt(m).set;
    if (!set || typeof set.reindex !== 'function' || !TL || !fin(TL.TS)) return 0;
    if (set.idxDirty || !set.idx) set.reindex();
    const TS = TL.TS;
    const t = (v) => clamp(Math.floor(v * TS), 0, TS - 1);
    let most = 0;
    for (let tz = t(z - r); tz <= t(z + r); tz++)
      for (let tx = t(x - r); tx <= t(x + r); tx++) {
        const l = set.idx[tz * TS + tx];
        if (l && l.length > most) most = l.length;
      }
    return most;
  };
  /**
   * Leave one mark, if the budget allows: no more than MARKS_A_BEAT in a beat, and none on a tile that is
   * already crowded. Returns true when the land was changed.
   */
  function leave(m, kind, x, z, o) {
    const M = Shaper.MARKS[kind];
    if (!M || !fin(x) || !fin(z) || x < 0 || x > 1 || z < 0 || z > 1) return false;
    o = o || {};
    const E = Shaper.MARK_EL[o.el] || Shaper.MARK_EL.none;
    const TL = g.TL;
    const r = clamp((fin(o.r) ? o.r : M.r) * E.size, TL.R_MIN, fin(M.rMax) ? M.rMax * E.size : TL.R_MAX);
    const p = clamp(M.p + E.p, 0, 1);
    const S = state(m);
    if (S.marks >= Shaper.MARKS_A_BEAT || Shaper.crowdAt(m, x, z, 3.2 * r) >= Shaper.CROWD) {
      S.skipped++;
      return false;
    }
    const y = groundAt(m, x, z, o.y) + (M.lift || 0);
    const rec = land(m, M.cast, x, z, y, r, p, { mat: E.mat, dx: o.dx, dy: fin(o.dx) ? 0 : undefined, dz: o.dz });
    if (!rec) return false;
    S.marks++;
    forget(m);
    return true;
  }
  /** The nearest standing unit of the other side within `reach`, or null. */
  function threatTo(m, u, reach) {
    const T = g.T;
    const others = u.kind === 'enemy' ? T.liveHeroes(m).concat(m.decoys || []) : T.liveEnemies(m);
    let best = null;
    let bd = Infinity;
    for (const o of others) {
      if (!o.lf || !LF.standing(o)) continue;
      const d = hyp(o.lf.x - u.lf.x, o.lf.z - u.lf.z);
      if (d <= reach && (d < bd || (d === bd && best && o.uid < best.uid))) {
        best = o;
        bd = d;
      }
    }
    return best;
  }
  /** A bank of earth beside a unit, on the side its nearest threat is on. Nothing without a threat near. */
  function bank(m, kind, u, o) {
    const M = Shaper.MARKS[kind];
    const t = threatTo(m, u, (M.threat || 6) * SPACE());
    if (!t) return false;
    const d = hyp(t.lf.x - u.lf.x, t.lf.z - u.lf.z);
    if (d < 1e-6) return false;
    const out = Math.min(u.lf.r + M.out, d * 0.5);
    return leave(
      m,
      kind,
      u.lf.x + ((t.lf.x - u.lf.x) / d) * out,
      u.lf.z + ((t.lf.z - u.lf.z) / d) * out,
      Object.assign({ y: u.lf.y }, o || {}),
    );
  }
  /** The Heart's second phase shakes the site: a wave through the land that leaves nothing behind. Once. */
  Shaper.shake = function (m, x, z) {
    if (!m || !m.lf) return false;
    const S = state(m);
    if (S.shook) return false;
    if (!leave(m, 'shake', x, z, {})) return false;
    S.shook = 1;
    g.T.say(m, 'The whole site shakes.', 'sys');
    return true;
  };
  function shakeIfPhase(m) {
    const S = m.lf.shaper;
    if (S && S.shook) return;
    const e = (m.enemies || []).find((b) => b.boss && b.alive && b.lf && b.phase >= 2);
    if (e) Shaper.shake(m, e.lf.x, e.lf.z);
  }
  /** The element a play paid: an Ethereal face's card, or a basic channelled through an element. */
  function elOf(ctx) {
    const pick = (v) => (typeof v === 'string' && v.length && Shaper.MARK_EL[v[0]] && v[0] !== 'n' ? v[0] : null);
    const f = ctx.face ? pick(ctx.face.el) : null;
    if (f) return f;
    const card = typeof ctx.card === 'string' ? g.T.CARD && g.T.CARD[ctx.card] : ctx.card;
    return ctx.fk && ctx.fk !== 'P' && ctx.fk !== 'P2' && card ? pick(card.el) : null;
  }
  const amount = (ctx, fx, key) => {
    const v = typeof ctx.val === 'function' ? ctx.val(fx, key) : typeof fx[key] === 'number' ? fx[key] : 0;
    return fin(v) ? v : 0;
  };
  function faceMark(ctx, fx) {
    const m = ctx.m;
    const src = ctx.src;
    if (!m || !m.lf || !src || !src.lf || !fx || m.over) return;
    shakeIfPhase(m);
    const kind = Object.prototype.hasOwnProperty.call(Shaper.FACE_MARKS, fx.v) ? Shaper.FACE_MARKS[fx.v] : null;
    if (!kind) return;
    const el = elOf(ctx);
    const M = Shaper.MARKS[kind];
    if (kind === 'crater') {
      // an area blow craters the ground it lands on, wider for more damage; a blow on one foe leaves nothing
      const dmg = amount(ctx, fx, 'dmg');
      if (dmg < M.min) return;
      const r = M.r + M.per * dmg;
      if (fx.kind === 'area') leave(m, kind, src.lf.x, src.lf.z, { el, r, y: src.lf.y });
      else if (fx.kind === 'nodeArea' && fin(ctx.tx) && fin(ctx.tz))
        leave(m, kind, ctx.tx, ctx.tz, { el, r, y: ctx.ty });
    } else if (kind === 'groove') {
      // a push or pull of 2 or more spaces ploughs the first metres of the way the unit goes
      const n = amount(ctx, fx, 'n');
      const t = fx.area ? ctx.last : ctx.target || ctx.last;
      const a = t && t.lf ? t.lf.act : null;
      if (n < M.min || !a || a.k !== 'shoved' || !fin(a.dx) || !fin(a.dz)) return;
      const r = Math.min(M.rMax, M.r + M.per * (n - M.min));
      const q = wire(r * (Shaper.MARK_EL[el] || Shaper.MARK_EL.none).size, 0);
      leave(m, kind, t.lf.x + a.dx * 1.05 * q.r, t.lf.z + a.dz * 1.05 * q.r, { el, r, y: t.lf.y, dx: a.dx, dz: a.dz });
    } else if (kind === 'berm') bank(m, kind, src, { el });
  }
  /**
   * Called by lf-play.js after each effect of a play. It never throws into a play: a fault is noted once in
   * m.lf.warn (and thrown under LF.STRICT, as a verb's is).
   */
  Shaper.mark = function (ctx, fx) {
    if (!ctx || !fx) return;
    if (LF.STRICT) return void faceMark(ctx, fx);
    try {
      faceMark(ctx, fx);
    } catch (err) {
      if (ctx.m && ctx.m.lf && typeof LF.warn === 'function')
        LF.warn(ctx.m, 'shaper:mark threw: ' + (err && err.message));
    }
  };
  function foeMarkOf(m, e, I, x, z) {
    if (!m || !m.lf || m.over) return false;
    shakeIfPhase(m);
    if (!e || !e.lf) return false;
    const key = I && typeof I === 'object' ? I.key : I;
    if (key === 'phase2') return Shaper.shake(m, e.lf.x, e.lf.z);
    const name = e.type + '.' + key;
    const kind = Object.prototype.hasOwnProperty.call(Shaper.FOE_MARKS, name) ? Shaper.FOE_MARKS[name] : null;
    if (!kind) return false;
    if (kind === 'wall') return bank(m, kind, e, {});
    const px = fin(x) ? x : e.lf.x;
    const pz = fin(z) ? z : e.lf.z;
    return leave(m, kind, px, pz, { y: e.lf.y });
  }
  /**
   * For lf-foes.js, when a foe's blow lands: foe, its intent (or the ability's key), and the ground it landed
   * on (the planted zone's centre; the foe's own place when left out). Returns true when it marked the land.
   * `{ key: 'phase2' }` is the Heart's second phase; it is also noticed here by itself, once.
   */
  Shaper.foeMark = function (m, e, I, x, z) {
    if (LF.STRICT) return foeMarkOf(m, e, I, x, z);
    try {
      return foeMarkOf(m, e, I, x, z);
    } catch (err) {
      if (m && m.lf && typeof LF.warn === 'function') LF.warn(m, 'shaper:foeMark threw: ' + (err && err.message));
      return false;
    }
  };
})(typeof window !== 'undefined' ? window : global);
