/* ============================================================================
   TUMULT: LANDFALL — lf-dev.js (browser, development only)
   LF.Dev: helpers for working on the view when the sim is not all there. The page does not list this file;
   lf-main.js fetches it when lf-core.js is missing, or when the address has ?dev=1.

     LF.Dev.standIn(m, run)      put the engine's own started mission on the land: m.lf, every u.lf, v.lf
     LF.Dev.rt(m)                its runtime: { set, world, ev }
     LF.Dev.step(m, cmds)        a stand-in tick: walking, dashes, the beat's events, Shaper casts into the land
     LF.Dev.stage(m, what)       pose a mission for a still (checks/view-shot.js): see STAGES below

   The stand-in is NOT the game: nothing is paid, nothing is hurt, no rule is resolved. It exists so the
   camera, the shapes, the decals and the controls can be worked on before, and apart from, the core.
   stage() writes to the mission it is given, which no shipped file may do: it is for pictures only.
   ========================================================================== */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const K = (k) => LF.viewK(k);
  const HZ = () => LF.HZ || 30;
  const RT = new WeakMap();
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  /* the eight casts as the stand-in throws them: land spell, radius, power */
  const CASTS = {
    raise: ['raise', 0.02, 0.8],
    blast: ['blast', 0.02, 0.7],
    rift: ['rift', 0.057, 0.6],
    shatter: ['shatter', 0.04, 0.6],
    bore: ['bore', 0.016, 0.8],
    shove: ['shove', 0.04, 0.7],
    melt: ['melt', 0.04, 0.7],
    twist: ['twist', 0.04, 0.5],
  };

  function rt(m) {
    let r = RT.get(m);
    if (r) return r;
    const world = LF.Site.world(m.lf.site);
    const set = new g.TL.DeepSet(world);
    for (const c of m.lf.casts || []) set.cast(c, (c.tick || 0) / HZ());
    set.frame(m.lf.tick / HZ());
    r = { set, world, ev: [] };
    RT.set(m, r);
    return r;
  }
  const emit = (m, ev) => rt(m).ev.push(ev);
  /* the land of a mission, whoever holds it: the core's runtime when there is one */
  const land = (m) => (typeof LF.rt === 'function' && !m.lf.standIn ? LF.rt(m) : rt(m)).set;
  const sizeOf = (u) => {
    const b = LF.BODY && LF.BODY[u.kind === 'enemy' ? u.type : u.kind];
    if (b) return { r: b.r, h: b.h };
    if (u.kind === 'enemy') {
      const h = (LF.View && LF.View.FOE_H[u.type]) || 0.016;
      return { r: Math.max(0.005, h * 0.38), h };
    }
    return { r: K('PILOT_R'), h: K('PILOT_H') };
  };

  function standIn(m, run) {
    if (m.lf) return m;
    const T = g.T;
    const site = LF.Site.build(m, { seed: m.seed });
    const pref = (LF.App && LF.App.prefs) || {};
    m.lf = {
      v: 1,
      tick: 0,
      beatTicks: Math.round((pref.tempo || K('BEAT_S')) * HZ()),
      bt: 0,
      planted: false,
      site,
      casts: [],
      zones: [],
      nz: 0,
      fields: [],
      flags: {},
      warn: ['stand-in: lf-core.js is not loaded'],
      standIn: true,
    };
    const world = LF.Site.world(site);
    const H0 = (x, z) => g.TL.bilinear(world.H0, x, z);
    const count = {};
    const put = (u, yaw) => {
      const k = (count[u.pos] = (count[u.pos] || 0) + 1) - 1;
      const p = LF.Site.spawnPos(site, u.pos, k) || { x: site.cx, z: site.cz };
      const s = sizeOf(u);
      u.lf = { x: p.x, z: p.z, y: H0(p.x, p.z), yaw, vx: 0, vz: 0, act: null, r: s.r, h: s.h, airY: 0 };
    };
    (m.heroes || []).forEach((h) => put(h, 0));
    // the Proving Ground's five vehicles are named by its spec, which the engine's mission does not keep
    if (m.archetype === 'proving' && run && LF.Run && LF.Run.provingSpec && !(m.vehicles || []).length) {
      const spec = LF.Run.provingSpec(run);
      m.vehicles = [];
      (spec.park || []).forEach((type, i) => {
        const node = (spec.parkAt || [])[i];
        const def = T.VEHICLE_BY[type];
        if (def && node != null && site.pads[node])
          m.vehicles.push({ uid: ++m.uids, type, owner: null, pos: node, hull: def.hull, driver: null, used: [] });
      });
    }
    (m.vehicles || []).forEach((v) => {
      const rider = (m.heroes || []).find((h) => h.ride === v.uid);
      const pad = site.pads[v.pos] || { x: site.cx, z: site.cz };
      const p = rider ? rider.lf : pad;
      v.lf = { x: p.x, z: p.z, y: H0(p.x, p.z), yaw: 0, speed: 0 };
    });
    (m.enemies || []).forEach((e) => put(e, Math.PI));
    (m.decoys || []).forEach((d) => put(d, 0));
    rt(m);
    return m;
  }

  function nearestHero(m, e) {
    let best = null;
    let bd = Infinity;
    for (const h of m.heroes || []) {
      if (h.downed || !h.lf) continue;
      const d = Math.hypot(h.lf.x - e.lf.x, h.lf.z - e.lf.z);
      if (d < bd) {
        bd = d;
        best = h;
      }
    }
    return best;
  }
  function beatBegin(m) {
    const lf = m.lf;
    lf.bt = 0;
    lf.planted = false;
    lf.zones = [];
    for (const e of m.enemies || []) {
      if (!e.alive || !e.lf) continue;
      const h = nearestHero(m, e);
      const I =
        e.intent ||
        (e.intent = { key: 'strike', target: null, targetName: '', label: 'Strike', dmg: 2, kind: 'melee' });
      if (h) {
        I.target = h.uid;
        I.targetName = h.name;
        const far = I.kind === 'los' ? K('RANGE') * 0.6 : 0;
        I.lf = { goalX: h.lf.x, goalZ: h.lf.z, stop: far + e.lf.r + h.lf.r + 0.004 };
      } else delete I.lf;
    }
    emit(m, { t: 'beat', n: m.round });
    for (const h of m.heroes || []) if (!h.downed) emit(m, { t: 'roll', uid: h.uid, dice: (h.held || []).slice(0, 4) });
  }
  function plant(m) {
    const lf = m.lf;
    lf.planted = true;
    for (const e of m.enemies || []) {
      const I = e.intent;
      if (!e.alive || !e.lf || !I || I.target == null) continue;
      const h = (m.heroes || []).find((x) => x.uid === I.target);
      if (!h || !h.lf) continue;
      const d = Math.hypot(h.lf.x - e.lf.x, h.lf.z - e.lf.z) || 1;
      const ux = (h.lf.x - e.lf.x) / d;
      const uz = (h.lf.z - e.lf.z) / d;
      const z = { id: ++lf.nz, by: e.uid, kind: 'disc', x: 0, z: 0, r: 0, x2: 0, z2: 0, w: 0, at: lf.tick, live: true };
      if (I.kind === 'los') continue; // a shot follows its target: no zone on the ground
      if (I.kind === 'area') Object.assign(z, { x: e.lf.x, z: e.lf.z, r: K('AREA') });
      else if (d > K('MELEE') + e.lf.r + 0.05) continue;
      else
        Object.assign(z, {
          x: e.lf.x + ux * (e.lf.r + 0.012),
          z: e.lf.z + uz * (e.lf.r + 0.012),
          r: 0.016 + e.lf.r * 0.5,
        });
      z.x2 = z.x;
      z.z2 = z.z;
      lf.zones.push(z);
    }
    emit(m, { t: 'plant' });
  }
  function downbeat(m) {
    emit(m, { t: 'downbeat', n: m.round });
    for (const z of m.lf.zones) {
      const e = (m.enemies || []).find((x) => x.uid === z.by);
      for (const h of m.heroes || []) {
        if (!h.lf || h.downed) continue;
        if (Math.hypot(h.lf.x - z.x, h.lf.z - z.z) <= z.r + h.lf.r)
          emit(m, {
            t: 'hit',
            src: z.by,
            tgt: h.uid,
            n: (e && e.intent && e.intent.dmg) || 2,
            kind: 'melee',
            x: h.lf.x,
            y: h.lf.y + 0.01,
            z: h.lf.z,
          });
      }
    }
    m.round = (m.round | 0) + 1;
  }

  function walk(m, u, dx, dz, dist) {
    const site = m.lf.site;
    const set = rt(m).set;
    const p = LF.Site.clampFence(site, u.lf.x + dx * dist, u.lf.z + dz * dist);
    const y = set.groundY(p.x, p.z, u.lf.y);
    const rise = Math.abs(y - u.lf.y) / Math.max(1e-6, dist);
    // slopes tax: full speed up to 0.35, a fifth at 1.4 and past it
    const k = rise <= 0.35 ? 1 : rise >= 1.4 ? 0.2 : 1 - (0.8 * (rise - 0.35)) / 1.05;
    const q = LF.Site.clampFence(site, u.lf.x + dx * dist * k, u.lf.z + dz * dist * k);
    u.lf.x = q.x;
    u.lf.z = q.z;
    u.lf.y = set.groundY(q.x, q.z, u.lf.y);
  }
  function exec(m, c) {
    const h = (m.heroes || []).find((x) => x.uid === c.uid);
    if (!h || !h.lf) return;
    const T = g.T;
    if (c.t === 'move') {
      const l = Math.hypot(c.x, c.z);
      const k = l > 1 ? 1 / l : 1;
      h.lf.vx = c.x * k;
      h.lf.vz = c.z * k;
    } else if (c.t === 'look') h.lf.yaw = c.yaw;
    else if (c.t === 'dash') {
      const l = Math.hypot(c.x, c.z) || 1;
      h.lf.act = { k: 'dash', t: 0, n: K('DASH_TICKS'), dx: c.x / l, dz: c.z / l };
      emit(m, { t: 'dash', uid: h.uid, dx: c.x / l, dz: c.z / l });
    } else if (c.t === 'shape') {
      const def = CASTS[c.cast];
      if (!def) return emit(m, { t: 'no', uid: h.uid, why: 'no such cast' });
      const rec = {
        s: g.TL.SPELL_IX[def[0]],
        m: 0,
        x: clamp(c.tx, 0, 1),
        y: clamp(c.tz, 0, 1),
        h: c.ty,
        dx: c.dx,
        dy: def[0] === 'bore' ? c.dy : Math.min(c.dy, -0.2),
        dz: c.dz,
        r: def[1],
        p: def[2],
        tick: m.lf.tick,
      };
      m.lf.casts.push(rec);
      const set = rt(m).set;
      set.frame(rec.tick / HZ());
      set.cast(rec, rec.tick / HZ());
      emit(m, { t: 'land', cast: def[0], x: rec.x, y: rec.h, z: rec.y, r: rec.r });
    } else if (c.t === 'face' || c.t === 'basic' || c.t === 'gear' || c.t === 'vcard') {
      const card = c.card ? T.CARD[c.card] : null;
      emit(m, {
        t: 'play',
        uid: h.uid,
        card: c.card || null,
        face: c.face || 'P',
        name: card && card[c.face] ? card[c.face].n : c.key || '',
      });
      const tg = c.target != null ? (m.enemies || []).find((e) => e.uid === c.target) : null;
      if (tg && tg.lf)
        emit(m, {
          t: 'hit',
          src: h.uid,
          tgt: tg.uid,
          n: 2,
          kind: 'melee',
          x: tg.lf.x,
          y: tg.lf.y + tg.lf.h * 0.6,
          z: tg.lf.z,
        });
    } else if (c.t === 'interact') {
      const p = (m.lf.site.props || [])
        .filter((q) => q.kind !== 'burrow' && q.kind !== 'dock')
        .sort((a, b) => Math.hypot(a.x - h.lf.x, a.z - h.lf.z) - Math.hypot(b.x - h.lf.x, b.z - h.lf.z))[0];
      if (!p || Math.hypot(p.x - h.lf.x, p.z - h.lf.z) > 0.06)
        return emit(m, { t: 'no', uid: h.uid, why: 'nothing to use here' });
      h.lf.act = { k: 'channel', t: 0, n: K('INTERACT_TICKS'), prop: p.id };
    } else if (c.t === 'board') {
      const v = (m.vehicles || []).find((x) => x.uid === c.vid);
      if (!v || Math.hypot(v.lf.x - h.lf.x, v.lf.z - h.lf.z) > 0.06)
        return emit(m, { t: 'no', uid: h.uid, why: 'no vehicle in reach' });
      h.ride = v.uid;
      if (v.driver == null) v.driver = h.uid;
    } else if (c.t === 'leave') {
      const v = (m.vehicles || []).find((x) => x.uid === h.ride);
      delete h.ride;
      if (v && v.driver === h.uid) v.driver = null;
      h.lf.airY = 0;
    } else if (c.t === 'pick') T.setRollPick(h, [c.el]);
    return undefined;
  }
  function step(m, cmds) {
    const r = rt(m);
    const lf = m.lf;
    r.ev = [];
    if (m.over) return r.ev;
    r.set.frame(lf.tick / HZ());
    (cmds || []).forEach((c) => exec(m, c));
    const jog = K('JOG') / HZ();
    for (const h of m.heroes || []) {
      if (!h.lf || h.downed) continue;
      const v = h.ride != null ? (m.vehicles || []).find((x) => x.uid === h.ride) : null;
      const a = h.lf.act;
      if (v) {
        const wish = Math.hypot(h.lf.vx, h.lf.vz);
        if (v.driver === h.uid && wish > 1e-6) {
          const def = g.T.VEHICLE_BY[v.type] || { speed: 2 };
          const s = { lf: v.lf };
          v.lf.r = 0;
          walk(m, s, h.lf.vx / wish, h.lf.vz / wish, jog * def.speed);
          v.lf.yaw = Math.atan2(h.lf.vz, h.lf.vx);
        }
        Object.assign(h.lf, { x: v.lf.x, z: v.lf.z, y: v.lf.y, yaw: v.lf.yaw });
        continue;
      }
      if (a && a.k === 'dash') {
        walk(m, h, a.dx, a.dz, K('DASH_LEN') / a.n);
        if (++a.t >= a.n) h.lf.act = null;
        continue;
      }
      const wish = Math.hypot(h.lf.vx, h.lf.vz);
      if (a && a.k === 'channel') {
        if (wish > 1e-6) h.lf.act = null;
        else if (++a.t >= a.n) {
          h.lf.act = null;
          const p = (lf.site.props || []).find((q) => q.id === a.prop);
          if (p) {
            p.state = p.state || {};
            if (p.kind === 'cache') p.state.searched = true;
            else if (p.kind === 'mark') p.state.lit = true;
            else if (p.kind === 'crate') {
              p.state.carried = true;
              h.lf.carry = p.id;
            } else p.state.done = true;
            emit(m, { t: 'prop', id: p.id, state: p.state });
          }
          continue;
        } else continue;
      }
      if (wish > 1e-6) walk(m, h, h.lf.vx / wish, h.lf.vz / wish, jog * Math.min(1, wish));
      else if (r.set.ops.length) h.lf.y = r.set.groundY(h.lf.x, h.lf.z, h.lf.y);
    }
    const from = Math.round(K('MOVE_FROM') * lf.beatTicks);
    const to = Math.round(K('PLANT_AT') * lf.beatTicks);
    for (const e of m.enemies || []) {
      if (!e.alive || !e.lf) continue;
      const I = e.intent;
      if (lf.bt < from || lf.bt >= to || !I || !I.lf || !(e.speed > 0) || e.anchoredPerm) continue;
      const dx = I.lf.goalX - e.lf.x;
      const dz = I.lf.goalZ - e.lf.z;
      const d = Math.hypot(dx, dz);
      const left = d - (I.lf.stop || 0);
      if (left <= 1e-4) continue;
      e.lf.yaw = Math.atan2(dz, dx);
      walk(m, e, dx / d, dz / d, Math.min(left, (e.speed * K('SPACE')) / Math.max(1, to - from)));
    }
    lf.tick++;
    lf.bt++;
    if (!lf.planted && lf.bt >= to) plant(m);
    if (lf.bt >= lf.beatTicks) {
      downbeat(m);
      beatBegin(m);
    }
    return r.ev;
  }

  /** Replace the mission's foes with these arcs of them around the first pilot ({ r, at, span, types }). */
  function foes(m, arcs) {
    const T = g.T;
    const h = m.heroes[0].lf;
    const set = land(m);
    const f = m.lf.site.fence;
    m.enemies = [];
    arcs.forEach((arc) => {
      arc.types.forEach((type, i) => {
        const e = T.spawnEnemy(m, type, 2, null);
        const s = sizeOf(e);
        const a = arc.at + (arc.types.length > 1 ? (i / (arc.types.length - 1) - 0.5) * arc.span : 0);
        let x = h.x + Math.cos(a) * arc.r;
        let z = h.z + Math.sin(a) * arc.r;
        if (f) {
          x = Math.min(f.x1 - 0.01, Math.max(f.x0 + 0.01, x));
          z = Math.min(f.z1 - 0.01, Math.max(f.z0 + 0.01, z));
        }
        e.lf = {
          x,
          z,
          y: set.groundY(x, z),
          yaw: Math.atan2(h.z - z, h.x - x),
          vx: 0,
          vz: 0,
          act: null,
          r: s.r,
          h: s.h,
          airY: 0,
        };
        e.intent = null;
        if (e.states) delete e.states.Hidden;
        if (i === 3 && type !== 'heart') e.elite = true;
        if (!m.enemies.includes(e)) m.enemies.push(e); // the engine's spawnEnemy may have listed it already
      });
    });
    const heart = m.enemies.find((e) => e.type === 'heart');
    if (heart) heart.shield = 6;
  }

  /* Poses for stills. Each writes straight into the mission: for pictures only, never in play. */
  const STAGES = {
    /* a planted disc, a ring and a band in front of the first pilot, and a scour disc */
    zones(m) {
      const h = m.heroes[0].lf;
      const lf = m.lf;
      lf.planted = true;
      lf.bt = Math.round(lf.beatTicks * 0.9);
      lf.zones = [
        {
          id: 901,
          by: -1,
          kind: 'disc',
          x: h.x + 0.03,
          z: h.z + 0.012,
          r: 0.02,
          x2: 0,
          z2: 0,
          w: 0,
          at: lf.tick,
          live: true,
        },
        {
          id: 902,
          by: -1,
          kind: 'ring',
          x: h.x + 0.05,
          z: h.z - 0.03,
          r: 0.022,
          x2: 0,
          z2: 0,
          w: 0.006,
          at: lf.tick,
          live: true,
        },
        {
          id: 903,
          by: -1,
          kind: 'band',
          x: h.x + 0.08,
          z: h.z + 0.04,
          r: 0,
          x2: h.x + 0.02,
          z2: h.z + 0.05,
          w: 0.014,
          at: lf.tick,
          live: true,
        },
      ];
      LF.Site.addScour(lf.site, { x: h.x + 0.01, z: h.z - 0.05 });
    },
    /* states that show: a Shield, a Hidden pilot, a downed pilot, a carried crate */
    states(m) {
      const hs = m.heroes;
      const set = land(m);
      // the squad stands together, so one picture holds all three
      hs.slice(1).forEach((h, i) => {
        const x = hs[0].lf.x + 0.03;
        const z = hs[0].lf.z + (i ? -0.024 : 0.024);
        Object.assign(h.lf, { x, z, y: set.groundY(x, z), yaw: hs[0].lf.yaw || 0, vx: 0, vz: 0 });
      });
      hs[0].states.Shield = { v: 2, t: 2 };
      if (hs[1]) {
        hs[1].downed = true;
        hs[1].hp = 0;
      }
      if (hs[2]) hs[2].states.Hidden = { t: 2, canMove: true };
      hs[0].lf.carry = 'crate:dev';
    },
    /* every prop in its after state */
    propsDone(m) {
      const ob = m.objective || {};
      for (const p of m.lf.site.props || []) {
        p.state = p.state || {};
        if (p.kind === 'cache') p.state.searched = true;
        else if (p.kind === 'mark') {
          p.state.lit = true;
          p.state.veiled = false;
        } else p.state.done = true;
      }
      if (ob.leverNeed) ob.leverDone = ob.leverNeed;
      if (ob.kind === 'vault' || ob.kind === 'valve') ob.done = Math.max(1, (ob.need | 0) - 1);
      if (ob.kind === 'hold') ob.held = Math.ceil((ob.need | 0) / 2);
    },
    /* one of every prop kind in a row beside the first pilot, before (near row) and after (far row) */
    props(m) {
      const h = m.heroes[0].lf;
      const kinds = ['beacon', 'lever', 'vault', 'cache', 'valve', 'crate', 'mark', 'mark', 'burrow', 'dock'];
      const out = [];
      const set = land(m);
      kinds.forEach((kind, i) => {
        [0, 1].forEach((after) => {
          const x = h.x + 0.03 + after * 0.045;
          const z = h.z + (i - (kinds.length - 1) / 2) * 0.026;
          const state =
            kind === 'mark'
              ? { el: 'MCST'[i % 4], veiled: i === 7 && !after, lit: !!after }
              : kind === 'cache'
                ? { real: true, searched: !!after }
                : after
                  ? { done: true }
                  : {};
          out.push({ id: kind + ':dev' + i + after, kind, node: 0, x, z, y: set.groundY(x, z), state, r: 0.01 });
        });
      });
      m.lf.site.props = out;
      m.objective = { kind: 'free' };
    },
    /* all thirteen foes around the first pilot: more than the view's budget draws at full detail, so this is
       also the pose that shows what is simplified first */
    bestiary(m) {
      foes(m, [
        { r: 0.085, at: 0, span: 1.5, types: ['biter', 'lurker', 'stinger', 'kiter', 'rival', 'harrier'] },
        { r: 0.13, at: 0, span: 1.3, types: ['binder', 'tidecaller', 'brute', 'warden', 'spawner', 'bulwark'] },
        { r: 0.3, at: 0, span: 0, types: ['heart'] },
      ]);
    },
    /* the six small foes on an arc east of the first pilot, facing it; the fourth is an elite */
    foesSmall(m) {
      foes(m, [{ r: 0.075, at: 0, span: 1.5, types: ['biter', 'lurker', 'stinger', 'kiter', 'rival', 'harrier'] }]);
    },
    /* the six large foes on an arc, the Heart (its Shield up) beyond them */
    foesLarge(m) {
      foes(m, [
        { r: 0.11, at: 0, span: 1.5, types: ['binder', 'tidecaller', 'brute', 'warden', 'spawner', 'bulwark'] },
        { r: 0.26, at: 0, span: 0, types: ['heart'] },
      ]);
    },
    /* the five vehicles in a row, the first pilot riding the second */
    garage(m) {
      const h = m.heroes[0];
      const set = land(m);
      m.vehicles = ['skiff', 'wing', 'crawler', 'diver', 'runner'].map((type, i) => {
        const x = h.lf.x + 0.05;
        const z = h.lf.z + (i - 2) * 0.04;
        return {
          uid: ++m.uids,
          type,
          owner: null,
          pos: h.pos,
          hull: g.T.VEHICLE_BY[type].hull,
          driver: null,
          used: [],
          lf: { x, z, y: set.groundY(x, z), yaw: 0.4, speed: 0 },
        };
      });
      if (m.heroes[1]) {
        m.heroes[1].ride = m.vehicles[2].uid;
        m.vehicles[2].driver = m.heroes[1].uid;
        Object.assign(m.heroes[1].lf, { x: m.vehicles[2].lf.x, z: m.vehicles[2].lf.z, y: m.vehicles[2].lf.y });
      }
    },
  };
  function stage(m, what) {
    if (!STAGES[what]) return false;
    STAGES[what](m);
    if (LF.View && LF.View.resync) LF.View.resync(m); // the view draws bodies where they stood at the last tick
    return true;
  }

  LF.Dev = { standIn, rt, step, stage, STAGES, CASTS };
})(typeof window !== 'undefined' ? window : global);
