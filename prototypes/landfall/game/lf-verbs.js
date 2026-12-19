/* Landfall — verbs. Global LF.

   Every verb the trait cards, basics, gear and vehicle cards use (docs/samples/verbs-needed.md). Who a verb
   reaches is settled here, on the land; what it does to each one it reaches is the engine's own T.applyEffect,
   handed one recipient at a time (engine-mission-api.md, "Right as they are"). A verb that is missing is skipped
   at play time and named once in m.lf.warn ('verb:<name>').

   A verb is one effect of a recipe, carried out on the land:

     LF.verb('name', (ctx, fx) => { ... })

   fx is the effect as the card data has it ({ v: 'strike', kind: 'melee', dmg: (P, E) => 3 + P, ... }).
   ctx is built by lf-play.js (its makeCtx documents every field): m, src, P, E, the aim (tx, tz, ty, target,
   ally), and helpers: ctx.mag(x) for a magnitude, ctx.flag(x) for a yes/no, ctx.val(fx, key) for a magnitude
   that falls back to fx.elseVal when the effect's condition did not hold, ctx.each(list, fn) to visit units
   still standing, ctx.engine(fx, o) to hand a board-free effect to the engine for one named recipient.

   Rules for a verb:
     - distances are the land's: LF.gap(a, b) <= LF.K.MELEE is "beside", n spaces is n * LF.K.SPACE;
     - damage goes through LF.hurt, pushes and pulls through LF.shoveUnit, land through LF.castLand;
     - conditions (ifAdjacent, ifAir ...) are already judged when the verb is called: do not test them again;
     - no DOM, no Math.random, nothing stored outside m. */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const K = LF.K;

  const foes = (m) => g.T.liveEnemies(m).filter((e) => e.lf);

  /* strike: damage. kind 'melee' | 'los' | 'any' strike the target; 'area' every foe within a space of the
     striker; 'nodeArea' every foe around the ground point; 'zone_all' every foe in sight. The numbers, Shield,
     Marks, Empower and weapons are all T.damage's, behind LF.hurt.
     Not yet: stripShield, revealTarget, a striking form's own push (Morph). */
  LF.verb('strike', (ctx, fx) => {
    const { m, src } = ctx;
    const dmg = ctx.val(fx, 'dmg');
    if (dmg <= 0) return;
    const opt = {
      kind: fx.kind === 'zone_all' || fx.kind === 'nodeArea' ? 'area' : fx.kind,
      pierce: ctx.flag(fx.pierce),
      trueDmg: !!fx.trueDmg,
      strike: true,
      label: ctx.card ? `uses ${ctx.face.n} on` : 'hits',
    };
    const range = m.lf.site.fog ? K.FOG_RANGE : K.RANGE;
    let list;
    if (fx.kind === 'area') list = foes(m).filter((e) => LF.gap(src, e) <= K.AREA);
    else if (fx.kind === 'zone_all') list = foes(m).filter((e) => LF.gap(src, e) <= range && LF.sees(m, src, e));
    else if (fx.kind === 'nodeArea') {
      const r = ((fx.radius != null ? ctx.mag(fx.radius) : 1) + 0.5) * K.SPACE;
      list = LF.near(m, ctx.tx, ctx.tz, r, (u) => u.kind === 'enemy');
    } else if (fx.nearest) {
      list = LF.near(
        m,
        src.lf.x,
        src.lf.z,
        2,
        (u) => u.kind === 'enemy' && (fx.kind !== 'los' || LF.sees(m, src, u)),
      ).slice(0, 1);
    } else list = [ctx.target];
    ctx.each(list, (t) => {
      // a shot along a line is stopped by the land, whoever it was aimed at
      if (fx.kind === 'los' && !LF.sees(m, src, t)) {
        g.T.say(m, `${src.name}'s shot hits the ground short of ${t.name}.`);
        LF.emit(m, { t: 'miss', tgt: t.uid });
        return;
      }
      LF.hurt(m, src, t, dmg, opt);
      if (fx.onKill && t.kind === 'enemy' && !t.alive) ctx.run(fx.onKill);
    });
  });

  /* shield: who it reaches is settled here, on the land; what a Shield is stays the engine's (its numbers, the
     `next` form, a pilot's shieldBonus), called once for each pilot it reaches. */
  LF.verb('shield', (ctx, fx) => {
    const { m, src } = ctx;
    let list = [src];
    if (fx.next ? ctx.flag(fx.party) : fx.party || fx.ally) {
      const reach = !fx.next && fx.allyRange != null ? ctx.mag(fx.allyRange) * K.SPACE : Infinity;
      list = g.T.liveHeroes(m).filter((h) => h === src || LF.gap(src, h) <= reach);
    }
    const own = Object.assign({}, fx, { party: false, ally: false, allyRange: null });
    ctx.each(list, (h) => ctx.engine(own, { as: h }));
  });

  /* move: the pilot runs up to n spaces toward the ground point (or toward the target, stopping beside it).
     A free move with no point to go to becomes free Dashes this beat.
     Not yet: trample, carryAlly, exact. */
  LF.verb('move', (ctx, fx) => {
    const { m, src } = ctx;
    const n = ctx.mag(fx.n);
    if (n <= 0) return;
    if (g.T.isAnchored(src)) {
      g.T.say(m, `${src.name} is Anchored and cannot move.`, 'sys');
      return;
    }
    let x = ctx.tx;
    let z = ctx.tz;
    let stop = 0;
    if (fx.toward && ctx.target) {
      x = ctx.target.lf.x;
      z = ctx.target.lf.z;
      stop = src.lf.r + ctx.target.lf.r + 0.002;
    } else if (!ctx.point) {
      if (fx.free) ctx.pendingFreeMove += n;
      return;
    }
    const d = Math.hypot(x - src.lf.x, z - src.lf.z) - stop;
    if (d > 0) LF.dashBody(m, src, x - src.lf.x, z - src.lf.z, Math.min(n * K.SPACE, d), { free: ctx.flag(fx.climb) });
  });

  /* force: push the target away from the pilot or pull it toward them, n spaces. With `area`, every foe
     within `radius` spaces. Who holds, how far gravity carries it and what it costs them is LF.shoveUnit's. */
  LF.verb('force', (ctx, fx) => {
    const { m, src } = ctx;
    const n = ctx.mag(fx.n);
    if (n <= 0) return;
    const r = (fx.radius != null ? ctx.mag(fx.radius) : 1) * K.SPACE;
    const list = fx.area ? foes(m).filter((e) => LF.gap(src, e) <= r) : [ctx.target || ctx.last];
    const pull = fx.kind === 'choose' ? ctx.choice !== 'push' : fx.kind === 'pull';
    ctx.each(list, (t) => {
      if (t.kind !== 'enemy') return;
      let dx = t.lf.x - src.lf.x;
      let dz = t.lf.z - src.lf.z;
      if (!dx && !dz) ((dx = Math.cos(src.lf.yaw)), (dz = Math.sin(src.lf.yaw)));
      const moved = LF.shoveUnit(m, t, pull ? -dx : dx, pull ? -dz : dz, n, src, { pull });
      if (moved) g.T.say(m, `${t.name} is ${pull ? 'dragged' : 'knocked back'} ${moved}.`, 'hero');
    });
  });

  /* ───────────────────────────── who a verb reaches, on the land ───────────────────────────── */
  const T = () => g.T;
  const hyp = Math.hypot;
  /** within n spaces of a point: the engine's graph distance n, as the land's reveal counts it */
  const within = (u, x, z, n) => hyp(u.lf.x - x, u.lf.z - z) <= (n + 0.5) * K.SPACE;
  const beside = (a, b) => LF.gap(a, b) <= K.MELEE;
  const heroes = (m) =>
    T()
      .liveHeroes(m)
      .filter((h) => h.lf);
  /** the recipe without the keys that made the engine look on the graph */
  const strip = (fx, keys) => {
    const f = Object.assign({}, fx);
    for (const k of keys) delete f[k];
    return f;
  };
  /** the ally a play means: the chosen one, else the nearest other pilot standing */
  function allyOf(ctx) {
    if (ctx.ally && LF.standing(ctx.ally)) return ctx.ally;
    const { m, src } = ctx;
    return (
      heroes(m)
        .filter((h) => h !== src && !h.downed)
        .sort((a, b) => LF.dist(src, a) - LF.dist(src, b) || a.uid - b.uid)[0] || null
    );
  }
  /** the foe a play means: the target, else the one the last effect touched */
  const foeOf = (ctx) => {
    const t = ctx.target || ctx.last;
    return t && t.kind === 'enemy' && t.alive ? t : null;
  };
  const nearestFoe = (m, src, filter) =>
    foes(m)
      .filter((e) => !filter || filter(e))
      .sort((a, b) => LF.dist(src, a) - LF.dist(src, b) || a.uid - b.uid)[0] || null;
  /** set a body down at (x, z) at once: a blink, a throw. The fence holds; it lands on the floor nearest it. */
  function teleport(m, u, x, z) {
    const p = LF.Site.clampFence(m.lf.site, x, z);
    u.lf.x = p.x;
    u.lf.z = p.z;
    u.lf.y = LF.ground(m, p.x, p.z, null) + (u.lf.airY || 0);
    u.lf.vx = 0;
    u.lf.vz = 0;
    if (u.lf.act && u.lf.act.k !== 'board') u.lf.act = null;
    const id = LF.Site.nearestPad(m.lf.site, p.x, p.z);
    if (id != null) u.pos = id;
  }

  /* Verbs the engine does right with one recipient: passed on as they are (the ally made explicit). */
  const AS_IS = [
    'empower',
    'thorns',
    'stasis',
    'hover',
    'hazardImmune',
    'morph',
    'rest',
    'engine',
    'rewind',
    'draw',
    'reroll',
    'mint',
    'haste',
    'fix',
  ];
  for (const v of AS_IS)
    LF.verb(v, (ctx, fx) => {
      // a squad-wide one is handed over once for each pilot standing, so no two pilots share one state
      if (fx.party) {
        const one = strip(fx, ['party']);
        for (const h of heroes(ctx.m)) if (!h.downed) ctx.engine(one, { as: h });
        return;
      }
      ctx.engine(fx, { ally: allyOf(ctx) });
    });

  /* execute, stripShield: on the foe aimed at (or the one the last effect touched). */
  for (const v of ['execute', 'stripShield'])
    LF.verb(v, (ctx, fx) => {
      const t = foeOf(ctx);
      if (t) ctx.engine(fx, { target: t });
    });

  /* heal: self, the squad, an ally; `downedAdj` raises a downed pilot within touch. */
  LF.verb('heal', (ctx, fx) => {
    const { m, src } = ctx;
    if (fx.target === 'downedAdj') {
      const t = m.heroes
        .filter((h) => h !== src && h.downed && h.lf && beside(src, h))
        .sort((a, b) => LF.dist(src, a) - LF.dist(src, b))[0];
      if (!t) return void T().say(m, 'No downed ally beside you.', 'sys');
      ctx.engine(Object.assign(strip(fx, ['target']), { target: 'ally' }), { ally: t });
      return;
    }
    if (fx.target === 'chosenAlly') return ctx.engine(fx, { target: ctx.ally || ctx.target || src });
    ctx.engine(fx, { ally: allyOf(ctx) });
  });

  /* cleanse: states as the engine does; `field` clears foes' Fields and scour within that many spaces. */
  LF.verb('cleanse', (ctx, fx) => {
    const { m, src } = ctx;
    if (fx.field != null) {
      const n = ctx.mag(fx.field);
      m.fields = m.fields.filter((f) => {
        if (f.side === 'hero') return true;
        const c = f.lf && f.lf.x != null ? f.lf : null;
        return !(c && hyp(c.x - src.lf.x, c.z - src.lf.z) <= (n + 0.5) * K.SPACE);
      });
      T().say(m, `${src.name} cleanses the ground nearby.`, 'hero');
      if (fx.ward == null && !fx.states) return;
    }
    ctx.engine(strip(fx, ['field']));
  });

  /* hidden: self; with `party`, every pilot within `radius` spaces. */
  LF.verb('hidden', (ctx, fx) => {
    const { m, src } = ctx;
    if (!fx.party) return ctx.engine(fx);
    const r = ctx.mag(fx.radius);
    const one = strip(fx, ['party', 'radius']);
    for (const h of heroes(m))
      if (!h.downed && (h === src || within(h, src.lf.x, src.lf.z, r))) ctx.engine(one, { as: h });
  });

  /* anchor: self, a foe, an ally (within touch when `adjacent`), or whoever was aimed at (`who: 'target'`). */
  LF.verb('anchor', (ctx, fx) => {
    const { src } = ctx;
    if (fx.who === 'ally') {
      const a = allyOf(ctx);
      if (!a || (fx.adjacent && !beside(src, a))) return;
      return ctx.engine(strip(fx, ['adjacent']), { ally: a });
    }
    if (fx.who === 'target') {
      const t = ctx.target || ctx.ally;
      if (t) ctx.engine(Object.assign({}, fx, { who: t.kind === 'enemy' ? 'foe' : 'ally' }), { target: t, ally: t });
      return;
    }
    if (fx.who === 'self') return ctx.engine(fx);
    const t = foeOf(ctx);
    if (t) ctx.engine(fx, { target: t });
  });

  /* weaken: the foe aimed at, or by area: `adj` (beside you), `zone` (in sight and range), `radius`, `adjParty`
     (beside any pilot), `all`. */
  LF.verb('weaken', (ctx, fx) => {
    const { m, src } = ctx;
    const range = m.lf.site.fog ? K.FOG_RANGE : K.RANGE;
    let list;
    if (fx.area === 'adj') list = foes(m).filter((e) => beside(src, e));
    else if (fx.area === 'zone') list = foes(m).filter((e) => LF.gap(src, e) <= range && LF.sees(m, src, e));
    else if (fx.area === 'radius') list = foes(m).filter((e) => within(e, src.lf.x, src.lf.z, ctx.mag(fx.radius)));
    else if (fx.area === 'adjParty') list = foes(m).filter((e) => heroes(m).some((h) => !h.downed && beside(h, e)));
    else if (fx.area === 'all') list = foes(m);
    else list = [foeOf(ctx)].filter(Boolean);
    const one = strip(fx, ['area', 'radius']);
    ctx.each(list, (e) => ctx.engine(one, { target: e }));
  });

  /* mark: the foe aimed at; `nearest` (the nearest foe you can see); `area` (every foe within `radius`). */
  LF.verb('mark', (ctx, fx) => {
    const { m, src } = ctx;
    let list;
    if (fx.area) list = foes(m).filter((e) => within(e, src.lf.x, src.lf.z, ctx.mag(fx.radius)));
    else if (fx.nearest) list = [nearestFoe(m, src, (e) => !e.states.Hidden && LF.sees(m, src, e))].filter(Boolean);
    else list = [foeOf(ctx)].filter(Boolean);
    const one = strip(fx, ['area', 'radius', 'nearest']);
    ctx.each(list, (e) => ctx.engine(one, { target: e }));
  });

  /* reveal: within `radius` spaces of you (LF.reveal: Hidden foes are shown and Located, caches and veiled marks
     are sighted); on one foe (`target`, `nearest`), it is Located for `dur`. */
  LF.verb('reveal', (ctx, fx) => {
    const { m, src } = ctx;
    if (fx.target || fx.nearest) {
      const t = fx.nearest ? nearestFoe(m, src) : foeOf(ctx);
      if (t) ctx.engine(Object.assign(strip(fx, ['nearest']), { target: true }), { target: t });
      return;
    }
    const dur = ctx.mag(fx.dur) || 1;
    LF.reveal(m, src, src.lf.x, src.lf.z, ctx.mag(fx.radius), dur);
    LF.emit(m, {
      t: 'fx',
      fx: { t: 'pulse', uid: src.uid, x: src.lf.x, z: src.lf.z, r: (ctx.mag(fx.radius) + 0.5) * K.SPACE },
    });
    const ob = m.objective;
    if (fx.hintObjective && ob && ob.kind === 'find' && !ob.found) {
      const p = m.lf.site.props.find((q) => q.kind === 'cache' && q.state.real);
      if (p)
        T().say(
          m,
          `The UV trail says the real cache is ${Math.round(hyp(p.x - src.lf.x, p.z - src.lf.z) / K.SPACE)} spaces away.`,
          'sys',
        );
    }
  });

  /* wound: the foe aimed at; `area: 'nodeArea'`, every foe within `radius` of the ground point. */
  LF.verb('wound', (ctx, fx) => {
    const { m } = ctx;
    const list =
      fx.area === 'nodeArea'
        ? LF.near(
            m,
            ctx.tx,
            ctx.tz,
            ((fx.radius != null ? ctx.mag(fx.radius) : 1) + 0.5) * K.SPACE,
            (u) => u.kind === 'enemy' && u.alive,
          )
        : [ctx.target || ctx.last].filter(Boolean);
    const one = strip(fx, ['area', 'radius']);
    ctx.each(list, (t) => ctx.engine(one, { target: t }));
  });

  /* link: the target and the nearest other of its side within `within` spaces of it. */
  LF.verb('link', (ctx, fx) => {
    const { m } = ctx;
    const t = ctx.target;
    if (!t || !LF.standing(t)) return;
    const kin = (t.kind === 'enemy' ? foes(m) : heroes(m).filter((h) => !h.downed))
      .filter((u) => u !== t && within(u, t.lf.x, t.lf.z, ctx.mag(fx.within) || 1))
      .sort((a, b) => LF.dist(t, a) - LF.dist(t, b) || a.uid - b.uid)[0];
    if (!kin) return void T().say(m, `Nothing near ${t.name} to Link it to.`, 'sys');
    T().linkUnits(m, t, kin, ctx.mag(fx.dur) || 1);
  });

  /* aim: the foe read (and the foes within `radius` of it) has its blow Aimed: it lands on the ground its target
     stands on now (lf-foes.js honours intent.lf.aim). */
  LF.verb('aim', (ctx, fx) => {
    const { m, src } = ctx;
    const t = foeOf(ctx);
    if (!t) return;
    const r = ctx.mag(fx.radius) || 0;
    const list = [t].concat(r > 0 ? foes(m).filter((e) => e !== t && within(e, t.lf.x, t.lf.z, r)) : []);
    let n = 0;
    for (const e of list) {
      const I = e.intent;
      if (!I || I.target == null || !I.lf || I.lf.aim || (I.kind !== 'melee' && I.kind !== 'los')) continue;
      const v = LF.unit(m, I.target);
      if (!v || !v.lf) continue;
      I.lf.aim = { x: v.lf.x, z: v.lf.z };
      I.label = I.label + ' (aimed)';
      n++;
    }
    T().say(
      m,
      n ? `${src.name} reads ${n === 1 ? t.name : n + ' foes'}: the blow is Aimed.` : `${t.name} has nothing to aim.`,
      'hero',
    );
  });

  /* field: around the pilot (`around`), or on the ground point within `remote` spaces (radius 0: a trap). */
  LF.verb('field', (ctx, fx) => {
    const { m, src } = ctx;
    const around = !!fx.around;
    const radius = ctx.mag(fx.radius) || 0;
    let at = null;
    if (!around) {
      at = { x: ctx.tx, z: ctx.tz };
      if (fx.remote != null && hyp(at.x - src.lf.x, at.z - src.lf.z) > (ctx.mag(fx.remote) + 0.5) * K.SPACE)
        return void T().say(m, 'Too far to set.', 'sys');
    }
    const rec = {
      around: around ? src.uid : null,
      radius,
      ring: !!fx.ring,
      on: fx.on || 'end',
      trips: fx.trips != null ? ctx.mag(fx.trips) : null,
      t: fx.dur != null ? ctx.mag(fx.dur) + T().boonSum(src, 'fieldDur') : null,
      owner: src.uid,
      side: 'hero',
      label: fx.label || null,
      fx: fx.fx
        .map((x) => {
          const o = { kw: x.kw, n: ctx.mag(x.n) || 0, t: x.t != null ? ctx.mag(x.t) : 1 };
          if (x.pierce) o.pierce = true;
          if (x.if) o.if = x.if;
          return o;
        })
        .filter((x) => (['strike', 'weaken', 'pull', 'push', 'heal'].includes(x.kw) ? x.n > 0 : x.t > 0)),
    };
    LF.field(m, rec, at);
    const c = at || { x: src.lf.x, z: src.lf.z };
    if (rec.fx.some((x) => x.kw === 'reveal')) LF.reveal(m, src, c.x, c.z, radius, 1);
    T().say(m, `${src.name} lays a Field${around ? ' around themself' : ''}.`, 'hero');
    T().fx(m, { t: 'trapSet', x: c.x, z: c.z });
  });

  /* blink: to the ground point within `reach` spaces (beside the target with `dest: 'adjTarget'`), over anything;
     Anchored holds. `carryAlly` brings a pilot beside you along. */
  LF.verb('blink', (ctx, fx) => {
    const { m, src } = ctx;
    if (src.kind !== 'hero') return;
    if (T().isAnchored(src)) return void T().say(m, `${src.name} is Anchored — no blinking out.`, 'sys');
    const reach = (ctx.mag(fx.reach) + T().boonSum(src, 'blinkReach') + 0.5) * K.SPACE;
    let x = ctx.tx;
    let z = ctx.tz;
    if (fx.dest === 'adjTarget') {
      const t = ctx.target;
      if (!t || !t.lf) return;
      const d = LF.V.norm(src.lf.x - t.lf.x, src.lf.z - t.lf.z);
      const off = t.lf.r + src.lf.r + K.MELEE * 0.5;
      x = t.lf.x + (d.l ? d.x : 1) * off;
      z = t.lf.z + (d.l ? d.z : 0) * off;
    }
    const d = hyp(x - src.lf.x, z - src.lf.z);
    if (d > reach) {
      // brought back to the reach, as an aim is
      x = src.lf.x + ((x - src.lf.x) * reach) / d;
      z = src.lf.z + ((z - src.lf.z) * reach) / d;
    }
    const a = ctx.flag(fx.carryAlly)
      ? heroes(m).find((h) => h !== src && !h.downed && beside(src, h) && !T().isAnchored(h))
      : null;
    const from = { x: src.lf.x, z: src.lf.z };
    teleport(m, src, x, z);
    if (a) teleport(m, a, x + (a.lf.x - from.x), z + (a.lf.z - from.z));
    LF.emit(m, { t: 'fx', fx: { t: 'blink', uid: src.uid, x: from.x, z: from.z, x2: src.lf.x, z2: src.lf.z } });
    T().say(m, `${src.name} blinks${a ? ', carrying ' + a.name : ''}.`, 'hero');
  });

  /* throw: an ally beside you lands on the ground point within `reach` spaces. */
  LF.verb('throw', (ctx, fx) => {
    const { m, src } = ctx;
    const a = allyOf(ctx);
    if (!a || a.downed || !beside(src, a)) return void T().say(m, 'Nobody beside you to throw.', 'sys');
    if (T().isAnchored(a)) return void T().say(m, `${a.name} is Anchored and cannot be thrown.`, 'sys');
    const reach = (ctx.mag(fx.reach) + 0.5) * K.SPACE;
    let x = ctx.tx;
    let z = ctx.tz;
    const d = hyp(x - src.lf.x, z - src.lf.z);
    if (d > reach) ((x = src.lf.x + ((x - src.lf.x) * reach) / d), (z = src.lf.z + ((z - src.lf.z) * reach) / d));
    teleport(m, a, x, z);
    T().say(m, `${src.name} throws ${a.name}.`, 'hero');
  });

  /* guide: an ally runs up to n spaces to the ground point, at once (a dash, the slope taxing it). */
  LF.verb('guide', (ctx, fx) => {
    const { m } = ctx;
    const a = allyOf(ctx);
    if (!a || a.downed) return;
    if (T().isAnchored(a)) return void T().say(m, `${a.name} is Anchored.`, 'sys');
    const d = hyp(ctx.tx - a.lf.x, ctx.tz - a.lf.z);
    if (d < 1e-4) return void T().say(m, `${a.name} holds their ground.`, 'hero');
    LF.dashBody(m, a, ctx.tx - a.lf.x, ctx.tz - a.lf.z, Math.min(ctx.mag(fx.n) * K.SPACE, d), {});
    T().say(m, `${ctx.src.name} sends ${a.name} on.`, 'hero');
  });

  /* interact: work the prop nearest the ground point, within `range` spaces, from where you stand (the cost was
     the face's). */
  LF.verb('interact', (ctx, fx) => {
    const { m, src } = ctx;
    const ob = LF.objectiveOf(m);
    if (!ob || !ob.interact) return;
    const range = (ctx.mag(fx.range) + 0.5) * K.SPACE;
    const p = m.lf.site.props
      .filter((q) => hyp(q.x - src.lf.x, q.z - src.lf.z) <= range && (!ob.usable || ob.usable(m, src, q)))
      .sort((a, b) => hyp(a.x - ctx.tx, a.z - ctx.tz) - hyp(b.x - ctx.tx, b.z - ctx.tz))[0];
    if (!p) return void T().say(m, 'Nothing to work within reach.', 'sys');
    if (ob.interact(m, src, p)) LF.emit(m, { t: 'prop', id: p.id, state: p.state });
    else T().say(m, 'Nothing to do there.', 'sys');
  });

  /* decoy: a decoy on the ground point (or where the pilot stands, `here`), for `dur` beats. */
  LF.verb('decoy', (ctx, fx) => {
    const { m, src } = ctx;
    const x = fx.here ? src.lf.x : ctx.tx;
    const z = fx.here ? src.lf.z : ctx.tz;
    const d = {
      kind: 'decoy',
      uid: ++m.uids,
      name: 'decoy',
      pos: src.pos,
      hp: 6,
      t: ctx.mag(fx.dur) || 1,
      owner: src.uid,
      strike: ctx.mag(fx.strike),
      states: {},
    };
    m.decoys.push(d);
    LF.place(m, d, x, z, src.lf.yaw, src.lf.y);
    T().say(m, `${src.name} leaves a decoy.`, 'hero');
    LF.emit(m, { t: 'spawn', uid: d.uid, x: d.lf.x, y: d.lf.y, z: d.lf.z });
  });

  /* spring: every Field within `radius` spaces of you springs now on whoever stands in it (and again at the
     round end, as ever); every Wound there bites now. */
  LF.verb('spring', (ctx, fx) => {
    const { m, src } = ctx;
    const r = ctx.mag(fx.radius);
    const near = (u) => u.lf && within(u, src.lf.x, src.lf.z, r);
    T().say(m, `${src.name} sets everything within ${r} springing.`, 'hero');
    const units = () => heroes(m).concat(foes(m)).filter(near);
    for (const f of m.fields.slice())
      for (const u of units()) {
        if (f.trips != null && f.trips <= 0) break;
        if (LF.inField(m, f, u) && LF.springField(m, f, u, false))
          LF.emit(m, { t: 'trap', uid: u.uid, x: u.lf.x, z: u.lf.z });
      }
    m.fields = m.fields.filter((f) => f.trips == null || f.trips > 0);
    for (const u of units()) {
      const w = u.states.Wound;
      if (!w || !(w.v > 0)) continue;
      const owner = w.owner != null ? LF.unit(m, w.owner) : null;
      LF.hurt(m, owner && owner.kind === 'hero' ? owner : null, u, w.v, {
        kind: 'true',
        trueDmg: true,
        label: 'bleeds for',
      });
    }
  });

  /* swap: trade places with an ally; with `foe`, with the foe aimed at within `reach` spaces (at least 2).
     Anchored or unmovable, it holds. */
  LF.verb('swap', (ctx, fx) => {
    const { m, src } = ctx;
    const o = fx.foe ? foeOf(ctx) : allyOf(ctx);
    if (!o || !o.lf || (o.kind === 'hero' && o.downed)) return;
    if (fx.foe && LF.gap(src, o) > Math.max(2, ctx.mag(fx.reach)) * K.SPACE)
      return void T().say(m, 'Out of reach.', 'sys');
    if (T().isAnchored(src) || T().isAnchored(o) || o.states.Hover || o.states.Weightless || o.ride != null)
      return void T().say(m, 'It holds fast.', 'sys');
    const a = { x: src.lf.x, z: src.lf.z };
    teleport(m, src, o.lf.x, o.lf.z);
    teleport(m, o, a.x, a.z);
    if (o.kind === 'enemy' && o.states.Hidden) delete o.states.Hidden;
    T().say(m, `${src.name} and ${o.name} trade places.`, 'hero');
    ctx.last = o;
  });

  /* hold: lock on to a foe within touch for `dur` beats; while it lasts, where you walk it is dragged
     (LF.moveBody). */
  LF.verb('hold', (ctx, fx) => {
    const { m, src } = ctx;
    const t = foeOf(ctx);
    if (!t || !beside(src, t)) return;
    const d = ctx.mag(fx.dur);
    src.states.Holding = { uid: t.uid, t: d };
    t.states.Held = { by: src.uid, t: d };
    T().say(m, `${src.name} locks on to ${t.name}.`, 'hero');
  });
})(typeof window !== 'undefined' ? window : global);
