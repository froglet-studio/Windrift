/* Landfall — the five pocket vehicles. Global LF (LF.Vehicles, LF.vehicleKind).

   Skiff, Wing, Crawler, Diver and Runner, from the engine's own data (T.VEHICLES: seats, speed, hull, ground,
   rider state, cards; T.TERRAIN; T.VEHICLE_AP), driven over the real land. docs/vehicles.md has the rules in
   words; this file is the hooks the core calls (docs/core.md):

     LF.Vehicles.can(m, cmd)      would a `board`, `leave` or `drive` command be carried out? Changes nothing.
     LF.Vehicles.board(m, cmd)    { t: 'board', uid, vid }       1 AP: into a vehicle within touch, a seat free
     LF.Vehicles.leave(m, cmd)    { t: 'leave', uid, vid?, tx?, tz? }   1 AP: out, onto ground beside it
     LF.Vehicles.drive(m, cmd)    { t: 'drive', uid, x, z }      steer (the same wish a `move` sets)
                                  { t: 'drive', uid, buy: true } buy a stretch now (1 AP), when buying is by hand
                                  { t: 'drive', uid, auto: false | true }   automatic buying off, or on again
     LF.Vehicles.tick(m)          every tick: vehicles move, float and fly; riders carry the vehicle's state
     LF.Vehicles.wreck(m, v)      hull 0: the wreck stays where it is, its riders are set down beside it

   The rest the core already does and this file only relies on: a rider's place follows v.lf, a rider's damage
   comes off the hull after Shields (LF.hurt), a hazard burns a vehicle once a beat, vehicle cards come back each
   beat, and vehicle cards are played through lf-play.js (the `vcard` command).

   State, all plain data. On a vehicle the core keeps v.lf = { x, z, y, yaw, speed }; this file adds
     v.lf.left   distance bought with AP and not yet driven (map units)
     v.lf.airY   how far the hull rides above the ground under it (v.lf.y is always that ground): a Skiff on the
                 water plane, a Diver just under it, a Wing in the air
     v.lf.why    why it is not moving though its driver steers ('' when it moves or nobody steers)
   and on a pilot, only while it is set, h.lf.noAuto = 1 (that pilot buys distance by hand).
   A wreck stays in m.vehicles with hull 0: it is never boarded, driven or in the way again.

   Sim rules: no DOM, no Math.random, no clock, nothing kept outside m but a cache of a pure function. */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const K = (LF.K = LF.K || {});
  const hyp = Math.hypot;
  const fin = (v) => typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity;
  const no = (why) => ({ ok: false, why });
  const st = (u) => u.states || {};
  const fill = (into, t) => {
    for (const k of Object.keys(t)) if (into[k] == null) into[k] = t[k];
    return into;
  };

  /* Map units (1 = 100 m). Filled only where missing, as the core's are. */
  fill(K, {
    VEHICLE_LEN: 0.02, // the length the ground is measured across: 2 m, whatever the vehicle
    ROUGH_Y: 0.002, // a bump or hollow deeper than this under a vehicle is broken ground
    DIVE_Y: 0.004, // a Diver runs this far under the surface
    WING_Y: K.HOVER_Y != null ? K.HOVER_Y : 0.008, // how high a Wing flies over ground or water
    WING_SINK: 0.0005, // a Wing loses at most this much height a tick when the ground falls away under it
    STEP_Y: K.PILOT_H != null ? K.PILOT_H : 0.018, // the most a pilot steps up or down getting in or out
    EXIT_GAP: 0.003, // the nearest a pilot is set down to a hull
    SETDOWN_STEP: 0.02, // a wreck's riders are looked a place in rings this far apart ...
    SETDOWN_MAX: 0.32, // ... out to here, then on the nearest pad that will do
  });
  /* The hull of each vehicle as a body: { r, h }. Riders take the radius of what they sit in. */
  LF.BODY = LF.BODY || {};
  fill(LF.BODY, {
    skiff: { r: 0.012, h: 0.008 },
    wing: { r: 0.008, h: 0.006 },
    crawler: { r: 0.013, h: 0.02 },
    diver: { r: 0.011, h: 0.006 },
    runner: { r: 0.008, h: 0.008 },
  });
  const PILOT = () => LF.BODY.hero || { r: 0.006, h: 0.018 };
  const sizeOf = (v) => LF.BODY[v.type] || { r: 0.01, h: 0.008 };

  const Veh = (LF.Vehicles = LF.Vehicles || {});
  const defOf = (v) => g.T.VEHICLE_BY[v.type] || null;
  const wrecked = (v) => !(v.hull > 0);
  const ridersOf = (m, v) => m.heroes.filter((h) => h.ride === v.uid);
  const vehicleOf = (m, h) => (h.ride != null && m.vehicles ? m.vehicles.find((v) => v.uid === h.ride) || null : null);
  const byUid = (m, vid) =>
    typeof vid === 'number' && m.vehicles ? m.vehicles.find((v) => v.uid === vid) || null : null;
  const deckY = (v) => v.lf.y + (v.lf.airY || 0);
  const AP = () => g.T.VEHICLE_AP || 1;
  const apWord = () => 'need ' + AP() + ' AP';
  const held = (m, v) => ridersOf(m, v).some((r) => g.T.isAnchored(r));
  const breakHidden = (m, h) => {
    // a pilot's own move breaks Hidden (the engine's moveEntity), unless it is the moving kind
    if (st(h).Hidden && !st(h).Hidden.canMove) {
      delete h.states.Hidden;
      g.T.fx(m, { t: 'reveal', ent: h.uid });
    }
  };

  /* ───────────────────────────── the ground, as it is now ─────────────────────────────
   * One answer for a place, whoever asks: 'water' | 'gap' | 'rough' | 'open' (the keys of T.TERRAIN), measured
   * on the land of this tick across K.VEHICLE_LEN, so that shaping changes it.
   *   water  the water plane stands more than wading depth (K.WADE_Y) over the ground
   *   gap    the surface (the ground, or the water over it) drops or climbs steeper than K.SLOPE_MAX over any
   *          quarter of that length, east-west or north-south
   *   rough  the site says so there, or the ground is broken: its middle stands more than K.ROUGH_Y above or
   *          below the straight line between two points either side of it (a bump or a hollow), and that bend
   *          is not the site's own: measured on what the casts have added to the land as it was made, it is
   *          more than K.ROUGH_Y too. So no ground the site made open is rough until something breaks it, and
   *          ground a cast has smoothed is not rough for having been bent before.
   *   open   otherwise */
  const AXES = [
    [1, 0],
    [0, 1],
  ];
  function probe(m, x, z, yHint) {
    const site = m.lf.site;
    const w = site.waterY;
    const y = LF.ground(m, x, z, yHint == null ? null : yHint);
    if (w - y > K.WADE_Y) return { kind: 'water', y };
    const c = Math.max(y, w);
    const D = K.VEHICLE_LEN / 2;
    const d = D / 2;
    const steep = K.SLOPE_MAX * d;
    const s = (a, k) => Math.max(LF.ground(m, x + a[0] * k, z + a[1] * k, y), w);
    // the same surface as the site made it, before any cast (what LF.ground answers while nothing is cast)
    const H0 = LF.rt(m).world.H0;
    const made = (px, pz) => Math.max(g.TL.bilinear(H0, px < 0 ? 0 : px > 1 ? 1 : px, pz < 0 ? 0 : pz > 1 ? 1 : pz), w);
    const c0 = made(x, z);
    const bent = (p, q, a, k) =>
      Math.abs((p + q) / 2 - c) > K.ROUGH_Y &&
      Math.abs((p - made(x + a[0] * k, z + a[1] * k) + q - made(x - a[0] * k, z - a[1] * k)) / 2 - (c - c0)) > K.ROUGH_Y;
    let rough = false;
    for (const a of AXES) {
      const p1 = s(a, d);
      const p2 = s(a, D);
      const q1 = s(a, -d);
      const q2 = s(a, -D);
      if (
        Math.abs(p1 - c) > steep ||
        Math.abs(p2 - p1) > steep ||
        Math.abs(q1 - c) > steep ||
        Math.abs(q2 - q1) > steep
      )
        return { kind: 'gap', y };
      if (!rough && (bent(p1, q1, a, d) || bent(p2, q2, a, D))) rough = true;
    }
    if (rough || LF.Site.kindAt(site, x, z) === 'rough') return { kind: 'rough', y };
    return { kind: 'open', y };
  }
  /** The ground at a place now: 'open' | 'rough' | 'water' | 'gap'. yHint: a height to find the ground near (a tunnel's floor). */
  Veh.kindAt = function (m, x, z, yHint) {
    return probe(m, x, z, yHint).kind;
  };

  /* What a vehicle is, from the engine's data alone: its mask is def.ground; one that takes every ground flies
     (def.height); one that crosses water and does not fly floats, and dives if water is all it crosses; one made
     for rough ground that does not fly climbs at full speed what walkers are taxed on. */
  function kindDef(def) {
    const all = Object.keys(g.T.TERRAIN).every((k) => def.ground.includes(k));
    const hover = !!def.height || all;
    const floats = !hover && def.ground.includes('water');
    return {
      id: def.id,
      hover,
      floats,
      dives: floats && def.ground.length === 1,
      climbs: !hover && def.ground.includes('rough'),
      /** May this vehicle stand at (x, z) on the land as it is now? */
      canGo(m, v, x, z) {
        return hover || def.ground.includes(probe(m, x, z, v && v.lf ? v.lf.y : null).kind);
      },
    };
  }
  function kindOf(m, v) {
    const table = LF.vehicleKinds || {};
    if (!table[v.type] && defOf(v) && typeof LF.vehicleKind === 'function') LF.vehicleKind(v.type, kindDef(defOf(v)));
    return (
      (LF.vehicleKinds || {})[v.type] || (typeof LF.lookup === 'function' ? LF.lookup(m, 'vehicleKind', v.type) : null)
    );
  }
  if (g.T && g.T.VEHICLES && typeof LF.vehicleKind === 'function')
    for (const def of g.T.VEHICLES) if (!LF.vehicleKind(def.id)) LF.vehicleKind(def.id, kindDef(def));
  /** May this vehicle stand at (x, z) now? */
  Veh.canGo = function (m, v, x, z) {
    const kd = kindOf(m, v);
    return !!kd && kd.canGo(m, v, x, z);
  };

  /* The ground under a vehicle. While the land is still it is a pure function of the place, the water and the
     land log, so the answer is kept (outside m: it is not state, and a copy works it out again the same). */
  const CACHE = new WeakMap();
  function standKind(m, v) {
    const L = v.lf;
    if (m.lf.tick <= m.lf.landUntil) return probe(m, L.x, L.z, L.y).kind;
    let c = CACHE.get(m);
    if (!c) CACHE.set(m, (c = {}));
    const key = L.x + '|' + L.z + '|' + L.y + '|' + m.lf.site.waterY + '|' + m.lf.casts.length + '|' + m.lf.landUntil;
    const e = c[v.uid];
    if (e && e.key === key) return e.kind;
    const kind = probe(m, L.x, L.z, L.y).kind;
    c[v.uid] = { key, kind };
    return kind;
  }

  /* ───────────────────────────── riding ───────────────────────────── */
  /* A rider has the vehicle's state for as long as it rides (Hover in a Wing, HazardImmune in a Crawler): the
     engine's private rideOn / rideOff. */
  function rideOn(h, def) {
    const s = def && def.ride;
    if (s && !h.states[s]) h.states[s] = { t: 99, ride: true };
  }
  function rideOff(h) {
    for (const k of Object.keys(h.states)) if (h.states[k] && h.states[k].ride) delete h.states[k];
    delete h.ride;
    h.lf.r = PILOT().r;
  }
  /** The next rider in squad order takes the controls (its own stale wish is dropped); nobody: it is parked. */
  function passControls(m, v) {
    const r = ridersOf(m, v).find((x) => !x.downed);
    v.driver = r ? r.uid : null;
    if (r) r.lf.vx = r.lf.vz = 0;
  }
  /** Set a pilot who is no longer riding on the ground at a spot. */
  function putDown(m, h, spot, yaw) {
    const l = h.lf;
    l.x = spot.x;
    l.z = spot.z;
    l.y = spot.y;
    l.airY = 0;
    l.fall = 0;
    l.act = null;
    l.vx = l.vz = 0; // what steered the vehicle (or a walk from before boarding) does not walk the pilot away
    if (fin(yaw)) l.yaw = yaw;
    const id = LF.Site.nearestPad(m.lf.site, l.x, l.z);
    if (id != null) h.pos = id;
  }
  const HAZ = { lf: { x: 0, z: 0, y: 0, airY: 0, fall: 0 } }; // a stand-in body for LF.onHazard
  /**
   * Could a pilot on foot stand at (x, z)? Inside the fence, on ground a walker crosses (T.TERRAIN's `foot`:
   * open or rough, so not water over wading depth and not a gap), clear of every other body. With `deck`, no
   * more than K.STEP_Y above or below it. Returns { x, z, y, hazard } or null.
   */
  function standSpot(m, x, z, deck, taken) {
    const site = m.lf.site;
    if (!LF.Site.inFence(site, x, z)) return null;
    const p = probe(m, x, z, deck);
    if (!(g.T.TERRAIN[p.kind] || {}).foot) return null;
    if (deck != null && Math.abs(p.y - deck) > K.STEP_Y) return null;
    const pr = PILOT().r;
    for (const u of LF.units(m))
      if (u.lf && u.ride == null && LF.standing(u) && hyp(u.lf.x - x, u.lf.z - z) < u.lf.r + pr) return null;
    for (const t of taken || []) if (hyp(t.x - x, t.z - z) < pr * 2.2) return null;
    HAZ.lf.x = x;
    HAZ.lf.z = z;
    HAZ.lf.y = p.y;
    return { x, z, y: p.y, hazard: LF.onHazard(m, HAZ) };
  }
  /* The sides a pilot gets out on, as turns from the vehicle's heading (beside it first, its ends last), and
     the turns tried either side of a point the command names. */
  const RAD = Math.PI / 180;
  const SIDES = [90, -90, 60, -60, 120, -120, 30, -30, 150, -150, 0, 180].map((a) => a * RAD);
  const ROUND = [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180].map((a) => a * RAD);
  /**
   * Where this rider would get out: a spot within touch reach of the hull that a pilot can stand on, no more
   * than a step above or below the deck. Without a point: the nearest ring first, the vehicle's sides before
   * its ends. With (tx, tz): the bearing nearest that point first, near before far. Clean ground before a
   * hazard, always. Null: nowhere to step.
   *
   * A vehicle that cannot drive because the land changed under it must never hold its pilot (who cannot shape
   * the land from a seat): from one, the pilot climbs out to ground within reach at any height, and failing
   * that steps out beside it onto whatever is there.
   */
  function exitSpot(m, v, c) {
    const s = exitNear(m, v, c, deckY(v));
    if (s || !stranded(m, v)) return s;
    return exitNear(m, v, c, null) || exitAnyhow(m, v);
  }
  /** Is this vehicle standing on ground it cannot cross (so that it cannot drive)? */
  function stranded(m, v) {
    const def = defOf(v);
    const kd = kindOf(m, v);
    return !!def && !!kd && !kd.hover && !def.ground.includes(standKind(m, v));
  }
  function exitAnyhow(m, v) {
    const L = v.lf;
    const d = sizeOf(v).r + PILOT().r + K.EXIT_GAP;
    const pr = PILOT().r;
    for (const turn of SIDES) {
      const a = (L.yaw || 0) + turn;
      const x = L.x + Math.cos(a) * d;
      const z = L.z + Math.sin(a) * d;
      if (!LF.Site.inFence(m.lf.site, x, z)) continue;
      if (
        LF.units(m).some((u) => u.lf && u.ride == null && LF.standing(u) && hyp(u.lf.x - x, u.lf.z - z) < u.lf.r + pr)
      )
        continue;
      return { x, z, y: LF.ground(m, x, z, L.y), yaw: a, hazard: false };
    }
    return null;
  }
  function exitNear(m, v, c, deck) {
    const L = v.lf;
    const base = sizeOf(v).r + PILOT().r;
    const gaps = [K.EXIT_GAP, K.MELEE / 2, K.MELEE];
    const aimed = !!c && fin(c.tx) && fin(c.tz) && hyp(c.tx - L.x, c.tz - L.z) > 1e-9;
    const from = aimed ? Math.atan2(c.tz - L.z, c.tx - L.x) : L.yaw || 0;
    const turns = aimed ? ROUND : SIDES;
    let spare = null;
    const at = (turn, gap) => {
      const a = from + turn;
      const s = standSpot(m, L.x + Math.cos(a) * (base + gap), L.z + Math.sin(a) * (base + gap), deck, null);
      if (s) s.yaw = a;
      if (s && s.hazard) spare = spare || s;
      return s && !s.hazard ? s : null;
    };
    if (aimed) {
      for (const turn of turns)
        for (const gap of gaps) {
          const s = at(turn, gap);
          if (s) return s;
        }
    } else
      for (const gap of gaps)
        for (const turn of turns) {
          const s = at(turn, gap);
          if (s) return s;
        }
    return spare;
  }
  /** Where a wreck's riders come down: beside it if they can stand there, else the nearest ground that will do. */
  function setDown(m, v, n) {
    const L = v.lf;
    const site = m.lf.site;
    const base = sizeOf(v).r + PILOT().r + K.EXIT_GAP;
    const out = [];
    const walk = (x, z) => {
      const k = LF.Site.kindAt(site, x, z);
      return k !== 'gap' && k !== 'water'; // not the floor of a trench or of a pool, even dry and level
    };
    for (let i = 0; i < n; i++) {
      let found = null;
      let spare = null;
      const turn = (i * Math.PI * 2) / Math.max(1, n);
      for (let ring = 0; !found && base + ring * K.SETDOWN_STEP <= K.SETDOWN_MAX; ring++) {
        const d = base + ring * K.SETDOWN_STEP;
        for (let j = 0; j < 16 && !found; j++) {
          const a = (L.yaw || 0) + Math.PI / 2 + turn + (j % 2 ? -1 : 1) * Math.ceil(j / 2) * (Math.PI / 8);
          const s = standSpot(m, L.x + Math.cos(a) * d, L.z + Math.sin(a) * d, null, out);
          if (!s) continue;
          if (!s.hazard && walk(s.x, s.z)) found = s;
          else if (!spare) spare = s;
        }
      }
      if (!found) {
        // further off than the rings: the nearest pad a pilot can stand on
        const pads = Object.keys(site.pads)
          .map((id) => site.pads[id])
          .sort((a, b) => hyp(a.x - L.x, a.z - L.z) - hyp(b.x - L.x, b.z - L.z) || a.id - b.id);
        for (const p of pads) {
          const s = standSpot(m, p.x, p.z, null, out);
          if (s && !s.hazard && walk(s.x, s.z)) {
            found = s;
            break;
          }
        }
      }
      // nowhere at all: where the vehicle stood (the pilot wades, or swims)
      if (!found && !spare) {
        const p = LF.Site.clampFence(site, L.x + Math.cos(turn) * 0.001 * i, L.z + Math.sin(turn) * 0.001 * i);
        spare = { x: p.x, z: p.z, y: LF.ground(m, p.x, p.z, L.y), hazard: false };
      }
      out.push(found || spare);
    }
    return out;
  }

  /* ───────────────────────────── board and leave ───────────────────────────── */
  function canBoard(m, h, c) {
    if (h.downed || h.rested) return no(h.downed ? 'downed' : 'resting');
    if (h.ride != null) return no('already inside');
    const v = byUid(m, c.vid);
    if (!v || !v.lf || !defOf(v)) return no('no such vehicle');
    if (wrecked(v)) return no('wrecked');
    // a pilot in the water is at its surface (the core walks a swimmer along the bed): a boat is boarded from there
    const feet = Math.max(h.lf.y, m.lf.site.waterY);
    if (
      hyp(h.lf.x - v.lf.x, h.lf.z - v.lf.z) - h.lf.r - sizeOf(v).r > K.MELEE ||
      Math.abs(deckY(v) - feet) > K.STEP_Y
    )
      return no('stand beside it');
    if (h.lf.act && (h.lf.act.k === 'dash' || h.lf.act.k === 'shoved')) return no('busy');
    if (g.T.isAnchored(h)) return no('Anchored');
    if (ridersOf(m, v).length >= defOf(v).seats) return no('no free seat');
    if (!g.T.canPay(h, AP())) return no(apWord());
    return { ok: true, vid: v.uid, drives: v.driver == null };
  }
  function canLeave(m, h, c) {
    const v = vehicleOf(m, h);
    if (!v || !v.lf) return no('not inside a vehicle');
    if (c.vid != null && c.vid !== v.uid) return no('not inside that vehicle');
    if (h.downed || h.rested) return no(h.downed ? 'downed' : 'resting');
    if (g.T.isAnchored(h)) return no('Anchored');
    if (!g.T.canPay(h, AP())) return no(apWord());
    const s = exitSpot(m, v, c);
    if (!s) return no('nowhere to step');
    return { ok: true, vid: v.uid, x: s.x, z: s.z, y: s.y, yaw: s.yaw };
  }
  /** { t: 'board', uid, vid }: 1 AP, into a vehicle within touch reach with a free seat. The first in drives. */
  Veh.board = function (m, c) {
    const T = g.T;
    const h = m.heroes.find((x) => x.uid === c.uid);
    const r = h ? canBoard(m, h, c) : no('no such pilot');
    if (!r.ok) return r;
    const v = byUid(m, r.vid);
    const def = defOf(v);
    T.pay(h, AP());
    if (h.lf.act && h.lf.act.k === 'channel')
      LF.emit(m, { t: 'channel', uid: h.uid, prop: h.lf.act.prop, on: false, done: false });
    breakHidden(m, h);
    h.ride = v.uid;
    if (v.driver == null) v.driver = h.uid;
    rideOn(h, def);
    const l = h.lf;
    l.x = v.lf.x;
    l.z = v.lf.z;
    l.y = v.lf.y;
    l.yaw = v.lf.yaw || 0;
    l.r = sizeOf(v).r;
    l.airY = 0;
    l.fall = 0;
    l.act = null;
    l.vx = l.vz = 0; // the walk that brought the pilot here is not a wish to drive: steering begins with a command
    h.pos = v.pos;
    T.say(m, `${h.name} gets into the ${def.name}${v.driver === h.uid ? ' and takes the controls' : ''}.`, 'hero');
    LF.emit(m, { t: 'board', uid: h.uid, vid: v.uid, driver: v.driver === h.uid });
    return { ok: true, vid: v.uid, driver: v.driver === h.uid };
  };
  /** { t: 'leave', uid, vid?, tx?, tz? }: 1 AP, out onto ground beside the vehicle. The controls pass on. */
  Veh.leave = function (m, c) {
    const T = g.T;
    const h = m.heroes.find((x) => x.uid === c.uid);
    const r = h ? canLeave(m, h, c) : no('no such pilot');
    if (!r.ok) return r;
    const v = byUid(m, r.vid);
    T.pay(h, AP());
    rideOff(h);
    putDown(m, h, r, r.yaw);
    if (v.driver === h.uid) passControls(m, v);
    breakHidden(m, h);
    T.say(m, `${h.name} gets out of the ${defOf(v).name}.`, 'hero');
    LF.emit(m, { t: 'leave', uid: h.uid, vid: v.uid, x: r.x, z: r.z });
    return { ok: true, vid: v.uid, x: r.x, z: r.z };
  };

  /* ───────────────────────────── driving ───────────────────────────── */
  /* Is something in the way at (x, z)? A foe, a decoy or another vehicle the move would bring nearer: a vehicle
     never drives through one (a pilot on foot it passes), and it can always back away. */
  function inTheWay(m, v, x, z) {
    const L = v.lf;
    const r = sizeOf(v).r;
    const hit = (p, pr) => {
      const now = hyp(p.x - x, p.z - z);
      return now < r + pr && now < hyp(p.x - L.x, p.z - L.z);
    };
    for (const e of m.enemies) if (e.alive && e.lf && hit(e.lf, e.lf.r)) return true;
    for (const d of m.decoys) if (d.lf && hit(d.lf, d.lf.r)) return true;
    for (const o of m.vehicles) if (o !== v && o.lf && !wrecked(o) && hit(o.lf, sizeOf(o).r)) return true;
    return false;
  }
  /* The share of its pace a vehicle keeps on the slope ahead: the walker's tax (full to K.SLOPE_FREE, K.CLIMB
     at K.SLOPE_MAX), measured on the surface, so water is level. None for one that flies or climbs. */
  function slopeTax(m, v, kd, dx, dz, pace) {
    if (kd.hover || kd.climbs) return 1;
    const L = v.lf;
    const w = m.lf.site.waterY;
    const run = Math.max(pace, K.PROBE || 0.004);
    const s = Math.abs(Math.max(LF.ground(m, L.x + dx * run, L.z + dz * run, L.y), w) - Math.max(L.y, w)) / run;
    if (s <= K.SLOPE_FREE) return 1;
    return s >= K.SLOPE_MAX ? K.CLIMB : 1 - ((1 - K.CLIMB) * (s - K.SLOPE_FREE)) / (K.SLOPE_MAX - K.SLOPE_FREE);
  }
  const WORD = { open: 'open ground', rough: 'rough ground', water: 'water', gap: 'a gap' };
  /* Distance in hand is none at all or more than a sliver, and a sliver is longer than the shortest step there
     is (1e-7): so what is left of a stretch can always be driven, and never jams the vehicle that holds it. */
  const SLIVER = 1e-6;
  const inHand = (v) => v.lf.left > SLIVER;
  /**
   * What one tick of steering along (wx, wz) would do, changing nothing:
   *   { ok: true, x, z, y, went, yaw, kind }   where the vehicle would be
   *   { ok: false, why }                        why it would not move ('' when nobody steers)
   * It does not look at the distance bought beyond capping the step by what is left.
   */
  function plan(m, v, d, wx, wz) {
    const L = v.lf;
    const def = defOf(v);
    const kd = kindOf(m, v);
    const w = hyp(wx, wz);
    if (!def || !kd || !d || !fin(wx) || !fin(wz) || !(w > 1e-6)) return no('');
    if (d.downed || d.rested) return no(d.downed ? 'downed' : 'resting');
    if (held(m, v)) return no('Anchored');
    // on ground it cannot cross (the land changed under it) the rule is the same as anywhere: a step must end on
    // ground it can cross. So it drives off the edge of such ground if that is a step away, and is stuck inside it.
    const here = kd.hover ? null : standKind(m, v);
    const stuck = !!here && !def.ground.includes(here);
    const dx = wx / w;
    const dz = wz / w;
    const pace = ((K.JOG * def.speed) / LF.HZ) * Math.min(1, w);
    const go = pace * slopeTax(m, v, kd, dx, dz, pace);
    const cap = inHand(v) ? L.left : Infinity;
    // straight on; failing that, the part of the wish that runs along whatever stops it
    const tries = [
      [dx, dz, go],
      [Math.sign(dx), 0, go * Math.abs(dx)],
      [0, Math.sign(dz), go * Math.abs(dz)],
    ];
    let why = '';
    for (const t of tries) {
      if (!(t[2] > 1e-7)) continue;
      const step = Math.min(t[2], cap); // no further than the distance in hand
      const to = LF.Site.clampFence(m.lf.site, L.x + t[0] * step, L.z + t[1] * step);
      const went = hyp(to.x - L.x, to.z - L.z);
      if (went < 1e-7) {
        why = why || 'the edge of the site';
        continue;
      }
      if (inTheWay(m, v, to.x, to.z)) {
        why = why || 'something is in the way';
        continue;
      }
      if (kd.hover)
        return {
          ok: true,
          x: to.x,
          z: to.z,
          y: LF.ground(m, to.x, to.z, L.y),
          went,
          yaw: Math.atan2(dz, dx),
          kind: null,
        };
      const p = probe(m, to.x, to.z, L.y);
      if (!def.ground.includes(p.kind)) {
        why = why || 'cannot cross ' + WORD[p.kind];
        continue;
      }
      return { ok: true, x: to.x, z: to.z, y: p.y, went, yaw: Math.atan2(dz, dx), kind: p.kind };
    }
    return no(stuck && /^cannot cross/.test(why) ? 'stuck on ' + WORD[here] : why || 'cannot move');
  }
  /** 1 AP buys `speed` spaces of travel, kept on the vehicle. */
  function buy(m, v, d) {
    const def = defOf(v);
    g.T.pay(d, AP());
    v.lf.left = def.speed * K.SPACE;
    g.T.say(
      m,
      `${d.name} drives the ${def.name} (${AP()} AP: ${def.speed} space${def.speed === 1 ? '' : 's'}).`,
      'hero',
    );
    LF.emit(m, { t: 'drive', uid: d.uid, vid: v.uid, ap: AP(), left: v.lf.left });
  }
  function canDrive(m, h, c) {
    if (typeof c.auto === 'boolean' && !c.buy && !fin(c.x) && !fin(c.z)) return h.downed ? no('downed') : { ok: true };
    const v = vehicleOf(m, h);
    if (!v || !v.lf || wrecked(v)) return no('not inside a vehicle');
    if (v.driver !== h.uid) return no('someone else is driving');
    if (h.downed) return no('downed');
    if ((c.x != null || c.z != null) && (!fin(c.x) || !fin(c.z))) return no('no direction');
    if (c.buy) {
      if (h.rested) return no('resting');
      if (inHand(v)) return no('distance in hand');
      if (held(m, v)) return no('Anchored');
      const wx = fin(c.x) ? c.x : h.lf.vx;
      const wz = fin(c.z) ? c.z : h.lf.vz;
      if (hyp(wx, wz) > 1e-6) {
        // nothing is bought while the way is shut
        const p = plan(m, v, h, wx, wz);
        if (!p.ok) return no(p.why || 'cannot move');
      } else if (stranded(m, v)) return no('stuck on ' + WORD[standKind(m, v)]);
      if (!g.T.canPay(h, AP())) return no(apWord());
    }
    return { ok: true, vid: v.uid, left: v.lf.left || 0 };
  }
  /**
   * { t: 'drive', uid, x, z }: the driver steers (the wish a `move` sets, length 0 to 1; 0, 0 stops).
   * { t: 'drive', uid, buy: true }: buy a stretch now, for 1 AP (with or without x, z).
   * { t: 'drive', uid, auto: false }: this pilot buys by hand from now on; `auto: true` gives it back.
   * The vehicle itself moves in the tick.
   */
  Veh.drive = function (m, c) {
    const h = m.heroes.find((x) => x.uid === c.uid);
    const r = h ? canDrive(m, h, c) : no('no such pilot');
    if (!r.ok) return r;
    if (typeof c.auto === 'boolean') {
      if (c.auto) delete h.lf.noAuto;
      else h.lf.noAuto = 1;
    }
    if (fin(c.x) && fin(c.z)) {
      const d = LF.V.norm(c.x, c.z); // a wish longer than 1 is a wish of 1, however long (the core's `move`)
      const k = Math.min(1, hyp(c.x, c.z));
      h.lf.vx = d.x * k;
      h.lf.vz = d.z * k;
    }
    if (c.buy) buy(m, vehicleOf(m, h), h);
    return r;
  };
  /** Would this `board`, `leave` or `drive` be carried out now? { ok, why }, changing nothing. */
  Veh.can = function (m, c) {
    const h = c && m && m.heroes ? m.heroes.find((x) => x.uid === c.uid) : null;
    if (!h || !h.lf) return no('no such pilot');
    if (c.t === 'board') return canBoard(m, h, c);
    if (c.t === 'leave') return canLeave(m, h, c);
    if (c.t === 'drive') return canDrive(m, h, c);
    return no('unknown command');
  };

  /* How far the hull rides over the ground under it. A Skiff floats on the water plane; a Diver runs just under
     it; a Wing with someone in it flies K.WING_Y over ground or water, rising at once and sinking slowly, so a
     trench is crossed, not followed; parked, it settles. A wreck lies on the ground. */
  function lift(m, v, kd, riders, was) {
    const L = v.lf;
    const w = m.lf.site.waterY;
    if (!kd || wrecked(v)) return 0;
    if (kd.dives) return Math.max(0, w - L.y - K.DIVE_Y);
    if (kd.floats) return Math.max(0, w - L.y);
    if (!kd.hover) return 0;
    const want = Math.max(L.y, w) + (riders ? K.WING_Y : 0);
    return Math.max(want, was - K.WING_SINK) - L.y;
  }
  /**
   * One tick of every vehicle, after pilots and foes have moved. A vehicle with a driver who steers moves at
   * K.JOG x its speed along the wish, over ground it may enter, and spends the distance it has bought; out of
   * distance, it buys the next stretch (1 AP) if the way is open, the driver can pay and buys automatically,
   * else it stops, and v.lf.why says why. Riders are kept in the vehicle's state and body.
   */
  Veh.tick = function (m) {
    const vs = m.vehicles;
    if (!vs || !vs.length) return;
    const T = g.T;
    for (const v of vs) {
      const L = v.lf;
      if (!L) continue;
      if (!fin(L.left) || !inHand(v)) L.left = 0;
      if (!fin(L.airY)) L.airY = 0;
      if (typeof L.why !== 'string') L.why = '';
      const def = defOf(v);
      if (!def || wrecked(v)) {
        L.speed = 0;
        continue;
      }
      const kd = kindOf(m, v);
      const riders = ridersOf(m, v);
      const r = sizeOf(v).r;
      for (const h of riders) {
        rideOn(h, def);
        if (h.lf.r !== r) h.lf.r = r;
      }
      if (!riders.some((h) => h.uid === v.driver && !h.downed)) {
        if (riders.length) passControls(m, v);
        else v.driver = null;
      }
      const d = v.driver != null ? riders.find((h) => h.uid === v.driver) : null;
      const was = L.y + L.airY;
      let went = 0;
      let why = '';
      if (d) {
        const p = plan(m, v, d, d.lf.vx, d.lf.vz);
        if (!p.ok) why = p.why;
        else {
          if (!inHand(v)) {
            if (d.lf.noAuto) why = 'out of distance';
            else if (!T.canPay(d, AP())) why = apWord();
            else buy(m, v, d);
          }
          if (inHand(v)) {
            went = Math.min(p.went, L.left);
            L.x = p.x;
            L.z = p.z;
            L.y = p.y;
            L.yaw = p.yaw;
            L.left = L.left - went > SLIVER ? L.left - went : 0;
            const id = LF.Site.nearestPad(m.lf.site, L.x, L.z);
            if (id != null) v.pos = id;
            for (const h of riders) breakHidden(m, h);
          }
        }
      }
      L.speed = went * LF.HZ;
      if (why !== L.why) {
        L.why = why;
        if (why && d) LF.emit(m, { t: 'no', uid: d.uid, why, cmd: 'drive' });
      }
      L.airY = lift(m, v, kd, riders.length, was);
    }
  };

  /**
   * Hull 0 (called by LF.hurt through LF.wreck): the vehicle is a wreck for the rest of the mission. It stays
   * where it is, on the ground; its riders lose the vehicle's state and are set down beside it on ground they
   * can stand on, or the nearest there is. Nothing repairs it.
   */
  Veh.wreck = function (m, v) {
    const T = g.T;
    const def = defOf(v);
    const riders = ridersOf(m, v);
    const spots = v.lf ? setDown(m, v, riders.length) : [];
    v.hull = 0;
    v.driver = null;
    if (v.lf) {
      v.lf.left = 0;
      v.lf.airY = 0;
      v.lf.speed = 0;
      v.lf.why = '';
    }
    m.stats.wrecks = (m.stats.wrecks || 0) + 1;
    T.say(m, `The ${def ? def.name : 'vehicle'} is wrecked!`, 'enemy');
    riders.forEach((h, i) => {
      rideOff(h);
      if (spots[i]) putDown(m, h, spots[i], v.lf ? Math.atan2(spots[i].z - v.lf.z, spots[i].x - v.lf.x) : null);
      h.lf.vx = h.lf.vz = 0;
      if (st(h).Hidden) {
        // being moved breaks Hidden, whatever kind it is (the engine's `forced` move)
        delete h.states.Hidden;
        T.fx(m, { t: 'reveal', ent: h.uid });
      }
      T.say(m, `${h.name} is thrown clear.`, 'enemy');
    });
    T.fx(m, { t: 'wreck', vehicle: v.uid, pos: v.pos });
  };

  /* ───────────────────────────── for the HUD, the view and the autopilot ───────────────────────────── */
  Veh.of = vehicleOf;
  Veh.riders = ridersOf;
  Veh.wrecked = wrecked;
  Veh.size = sizeOf;
  Veh.exitSpot = (m, h, c) => {
    const v = vehicleOf(m, h);
    return v && v.lf ? exitSpot(m, v, c || null) : null;
  };
  /** What steering this pilot's vehicle along (x, z) would do this tick: { ok, why, x, z, y, went, kind }. */
  Veh.probe = function (m, uid, x, z) {
    const h = m.heroes.find((u) => u.uid === uid);
    const v = h ? vehicleOf(m, h) : null;
    if (!v || !v.lf || wrecked(v)) return no('not inside a vehicle');
    if (v.driver !== h.uid) return no('someone else is driving');
    return plan(m, v, h, x, z);
  };
  /** A vehicle in words and numbers, for a label: what it is, who is in it, what it stands on, what it has left. */
  Veh.info = function (m, v) {
    const def = defOf(v);
    const kd = kindOf(m, v);
    const riders = ridersOf(m, v);
    const kind = v.lf ? standKind(m, v) : null;
    return {
      uid: v.uid,
      type: v.type,
      name: def ? def.name : v.type,
      wrecked: wrecked(v),
      hull: Math.max(0, v.hull),
      hullMax: def ? def.hull : 0,
      seats: def ? def.seats : 0,
      riders: riders.map((h) => h.uid),
      driver: v.driver,
      speed: def ? def.speed : 0,
      ground: def ? def.ground.slice() : [],
      rideState: (def && def.ride) || null,
      kind,
      canStand: !!def && !!kd && (kd.hover || def.ground.includes(kind)),
      left: (v.lf && v.lf.left) || 0,
      stretch: def ? def.speed * K.SPACE : 0,
      why: (v.lf && v.lf.why) || '',
      cards: def
        ? def.cards.map((c) => ({ id: c.id, n: c.n, ap: c.ap, seat: c.seat, used: (v.used || []).includes(c.id) }))
        : [],
    };
  };
})(typeof window !== 'undefined' ? window : global);
