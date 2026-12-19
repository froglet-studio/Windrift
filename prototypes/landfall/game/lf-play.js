/* Landfall — playing things. Global LF (LF.aim, LF.Play).

   One pipeline for the four things a pilot can play:
     { t: 'face',  uid, card, face }     a trait face (and a gear card's face: card 'gear~<id>', face 'P' | 'P2')
     { t: 'basic', uid, key }            one of the twelve basic actions (T.BASIC)
     { t: 'gear',  uid, gear, i }        a gear ability: its card's face if it has a cooldown, else from the gear
     { t: 'vcard', uid, i }              a card of the vehicle the pilot sits in
   each with the cursor it was aimed with: tx, tz, ty (a ground point), target (a unit's uid), ally, choice.

   LF.aim says what the cursor would hit; the gate is the engine's own checks plus that aim; the cost and the
   track are the engine's (T.pay, T.commit); then each effect of the recipe goes to its verb in the registry
   with a ctx built here. A verb that is not written yet is skipped with a note in m.lf.warn, never a throw.

   This file holds no verbs (lf-verbs.js) and decides nothing about foes. docs/core.md walks through a play. */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const K = LF.K;
  const hyp = Math.hypot;
  const num = (x, P, E) => (typeof x === 'function' ? x(P || 0, E || 0) : x == null ? 0 : x);
  const bool = (x, P, E) => (typeof x === 'function' ? !!x(P || 0, E || 0) : !!x);
  const no = (why) => ({ ok: false, why });
  const fin = (v) => typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity;
  const st = (u) => u.states || {};
  const seen = (e) => !st(e).Hidden || !!st(e).Located; // a Hidden foe cannot be picked unless Located
  /** o[k] only if o itself holds k: 'constructor' or 'toString' name no card, no basic, no gear. */
  const own = (o, k) =>
    o != null && (typeof k === 'string' || typeof k === 'number') && Object.prototype.hasOwnProperty.call(o, k)
      ? o[k]
      : undefined;
  /** The face of a card by its key, if the card has that face (T.faceKeys): never another field of the card. */
  const faceOf = (T, cardId, fk) => {
    const card = own(T.CARD, cardId);
    return card && typeof fk === 'string' && T.faceKeys(cardId).includes(fk) && card[fk] && Array.isArray(card[fk].fx)
      ? card[fk]
      : null;
  };

  /* ───────────────────────────── what is being played ───────────────────────────── */
  /**
   * Turn a command into one description of the play, and run the engine's own gate on it (everything but
   * the aim): { ok, why, A } with
   *   A = { kind: 'face' | 'basic' | 'gear' | 'vcard', h, name, tgt, fxs, P, E, ap, elt, eln,
   *         def (the face, basic, ability or vehicle card), card, cardId, fk, gi, ai, v }
   */
  function action(m, c) {
    const T = g.T;
    const h = m.heroes.find((x) => x.uid === c.uid);
    if (!h || !h.lf) return no('no such pilot');
    if (h.downed || h.rested) return no(h.downed ? 'downed' : 'resting');
    let t = c.t;
    let cardId = c.card;
    let fk = c.face;
    let gi = -1;
    let ai = -1;
    if (t === 'gear') {
      gi = typeof c.gear === 'number' ? c.gear : (h.gear || []).findIndex((x) => x.id === c.gear);
      const gr = (h.gear || [])[gi];
      const def = gr ? own(T.GEAR_BY, gr.id) : null;
      ai = c.i === 1 ? 1 : c.i === 0 || c.i == null ? 0 : -1; // a piece of gear has two abilities: 0 (the default) and 1
      const ab = def ? def.abilities[ai] : null;
      if (!ab) return no('no such gear');
      if (T.onGearCard(ab)) {
        // an ability with a cooldown is a face of the gear's one card
        t = 'face';
        cardId = T.gearCardId(gr.id);
        fk = T.GEAR_FACES[def.abilities.filter(T.onGearCard).indexOf(ab)];
      } else {
        const can = T.canUseGear(m, h, gi, ai);
        if (!can.ok) return no(can.why || 'cannot use it');
        return {
          ok: true,
          A: {
            kind: 'gear',
            h,
            name: ab.n,
            tgt: ab.tgt,
            fxs: ab.fx,
            P: 0,
            E: 0,
            ap: 0,
            elt: 'O',
            eln: ab.omni || 0,
            def: ab,
            card: null,
            cardId: null,
            fk: null,
            gi,
            ai,
            v: null,
          },
        };
      }
    }
    if (t === 'face') {
      const card = own(T.CARD, cardId);
      const face = faceOf(T, cardId, fk);
      if (!face) return no('no such face');
      if (!h.cards.includes(cardId)) return no('not in your kit');
      if (!T.inHand(h, cardId)) return no('on track');
      if (!T.faceAwake(h, cardId, fk)) return no('needs E ' + T.faceNeedE(cardId, fk));
      if (h.ride != null && !T.isMountedFace(card, fk)) return no('not Mounted: get out first');
      const elt = face.elt || card.el;
      const eln = face.el || 0;
      if (!T.canPay(h, face.ap, elt, eln)) return no('cannot pay');
      return {
        ok: true,
        A: {
          kind: 'face',
          h,
          name: face.n,
          tgt: face.tgt,
          fxs: face.fx,
          P: T.heroP(h, cardId),
          E: T.heroE(h, cardId),
          ap: face.ap,
          elt,
          eln,
          def: face,
          card,
          cardId,
          fk,
          gi: -1,
          ai: -1,
          v: null,
        },
      };
    }
    if (t === 'basic') {
      const b = own(T.BASIC_BY, c.key);
      if (!b) return no('unknown action');
      if (h.ride != null) return no('inside a vehicle: its cards, or a Mounted face');
      if (T.apValue(h) < b.ap) return no('need ' + b.ap + ' AP');
      if (b.el && !T.canPay(h, b.ap, b.el, 1)) return no('needs ' + b.el + ' (or Omni)');
      return {
        ok: true,
        A: {
          kind: 'basic',
          h,
          name: b.n,
          tgt: b.tgt,
          fxs: b.fx,
          P: 0,
          E: 0,
          ap: b.ap,
          elt: b.el || null,
          eln: b.el ? 1 : 0,
          def: b,
          card: null,
          cardId: null,
          fk: null,
          gi: -1,
          ai: -1,
          v: null,
        },
      };
    }
    if (t === 'vcard') {
      const v = T.vehicleOf(m, h);
      if (!v) return no('not inside a vehicle');
      const cards = T.vehicleDef(v).cards;
      const vc = typeof c.i === 'number' ? cards[c.i] : cards.find((x) => x.id === c.i);
      if (!vc) return no('not this vehicle');
      if (vc.seat === 'driver' && v.driver !== h.uid) return no("the driver's");
      if (v.used.includes(vc.id)) return no('once a beat');
      if (!T.canPay(h, vc.ap, vc.el, vc.el ? 1 : 0)) return no('need ' + vc.ap + ' AP');
      return {
        ok: true,
        A: {
          kind: 'vcard',
          h,
          name: vc.n,
          tgt: vc.tgt,
          fxs: vc.fx,
          P: 0,
          E: 0,
          ap: vc.ap,
          elt: vc.el || null,
          eln: vc.el ? 1 : 0,
          def: vc,
          card: null,
          cardId: null,
          fk: null,
          gi: -1,
          ai: -1,
          v,
        },
      };
    }
    return no('unknown command');
  }

  /* ───────────────────────────── aim ───────────────────────────── */
  const cursorOf = (c) => ({
    x: fin(c.tx) ? c.tx : fin(c.x) ? c.x : null,
    z: fin(c.tz) ? c.tz : fin(c.z) ? c.z : null,
    y: fin(c.ty) ? c.ty : fin(c.y) ? c.y : null,
    target: c.target != null ? c.target : null,
    ally: c.ally != null ? c.ally : null,
  });
  /**
   * Pick one of `list` (units in reach) for a cursor. A unit that is named is that unit or nobody: a play never
   * lands on someone other than the one it named. With no name: the one nearest the cursor within 1.5 spaces of
   * it, else the nearest in front of the pilot, else the nearest of all.
   */
  function pickUnit(h, list, cur, named) {
    if (named != null) return list.find((x) => x.uid === named) || null;
    if (!list.length) return null;
    const by = (f) => list.slice().sort((a, b) => f(a) - f(b) || a.uid - b.uid);
    if (cur.x != null && cur.z != null) {
      const d = (u) => hyp(u.lf.x - cur.x, u.lf.z - cur.z);
      const u = by(d)[0];
      if (d(u) <= 1.5 * K.SPACE) return u;
    }
    const fx = Math.cos(h.lf.yaw);
    const fz = Math.sin(h.lf.yaw);
    const near = by((u) => LF.dist(h, u));
    return near.find((u) => (u.lf.x - h.lf.x) * fx + (u.lf.z - h.lf.z) * fz >= 0) || near[0];
  }
  /** A ground point for the cursor, no further than `reach` from (ox, oz), inside the fence. */
  function pointWithin(m, ox, oz, reach, cur, h) {
    let x = cur.x;
    let z = cur.z;
    if (x == null || z == null) {
      // no cursor: straight ahead of the pilot, at full reach
      x = ox + Math.cos(h.lf.yaw) * reach;
      z = oz + Math.sin(h.lf.yaw) * reach;
    }
    const d = hyp(x - ox, z - oz);
    if (d > reach && d > 0) {
      x = ox + ((x - ox) * reach) / d;
      z = oz + ((z - oz) * reach) / d;
    }
    const p = LF.Site.clampFence(m.lf.site, x, z);
    return { x: p.x, z: p.z, y: LF.ground(m, p.x, p.z, cur.y != null ? cur.y : h.lf.y) };
  }
  const here = (m, h, extra) =>
    Object.assign(
      { ok: true, why: null, target: null, ally: null, x: h.lf.x, z: h.lf.z, y: h.lf.y, reach: 0, zone: null },
      extra || {},
    );
  const miss = (why, reach) => ({
    ok: false,
    why,
    target: null,
    ally: null,
    x: null,
    z: null,
    y: null,
    reach: reach || 0,
    zone: null,
  });
  const at = (u, reach, extra) =>
    Object.assign(
      { ok: true, why: null, target: u.uid, ally: null, x: u.lf.x, z: u.lf.z, y: u.lf.y, reach, zone: null },
      extra || {},
    );
  /** The reach of touch for this pilot: K.MELEE beyond the two radii (a reaching form adds a space). */
  const touch = (h) => K.MELEE + (st(h).Morph && st(h).Morph.reach ? K.SPACE : 0);
  /** How far a pilot's line of sight carries here. */
  const range = (m) => (m.lf.site.fog ? K.FOG_RANGE : K.RANGE);

  /**
   * Resolve a target flow against the cursor, in land distances.
   *   what    a command ({ t: 'face', card, face } ...), or { tgt, fxs, P, E } directly
   *   cursor  { x, z, y, target, ally } (or a command's tx, tz, ty, target, ally)
   * Returns { ok, why, target, ally, x, z, y, reach, zone }: the unit (uid) and the ground point the play
   * would land on, the reach it was measured against, and the ground it would cover (a disc, for the view).
   * A ground point further than the reach is brought back to the reach; a unit out of reach is refused.
   */
  LF.aim = function (m, uid, what, cursor) {
    const T = g.T;
    const h = m.heroes.find((x) => x.uid === uid);
    if (!h || !h.lf) return miss('no such pilot');
    let A = what;
    if (what && what.t) {
      const r = action(m, Object.assign({}, what, { uid }));
      // an unaffordable or cooling play can still be aimed, so the HUD can show where it would land
      A = r.A || describe(m, h, what);
      if (!A) return miss(r.why || 'unknown action');
    }
    if (!A || !A.tgt) return here(m, h);
    const cur = cursorOf(cursor || {});
    const { tgt, fxs, P, E } = A;
    const foes = T.liveEnemies(m).filter((e) => e.lf);
    const allies = m.heroes.filter((a) => a !== h && !a.downed && a.lf);
    // the ally a play names: `ally`, or `target` when that is a pilot (a click on an ally)
    const namedAlly =
      cur.ally != null
        ? cur.ally
        : cur.target != null && m.heroes.some((a) => a.uid === cur.target)
          ? cur.target
          : null;
    const pickAlly = (list) => pickUnit(h, list, cur, namedAlly);
    const foe = (list, reach, why) => {
      const u = pickUnit(h, list, cur, cur.target);
      if (u) return at(u, reach);
      // a foe was named and cannot be had: say so, whoever else is in reach
      if (cur.target != null && list.length)
        return miss(foes.some((e) => e.uid === cur.target) ? 'out of reach' : 'no such target', reach);
      return miss(foes.length ? why || 'out of reach' : 'no target', reach);
    };
    switch (tgt) {
      case 'self':
      case 'party':
        return here(m, h);
      case 'foe_adj_all':
      case 'foe_zone_all':
        return here(m, h, {
          reach: tgt === 'foe_adj_all' ? K.AREA : range(m),
          zone: { kind: 'disc', x: h.lf.x, z: h.lf.z, r: h.lf.r + (tgt === 'foe_adj_all' ? K.AREA : range(m)) },
        });
      case 'ally': {
        const a = pickAlly(allies);
        return a ? at(a, 0, { target: null, ally: a.uid }) : miss('no ally standing');
      }
      case 'ally_adj': {
        if (!allies.length) return miss('no ally standing', K.MELEE);
        const a = pickAlly(allies.filter((x) => LF.gap(h, x) <= K.MELEE));
        return a ? at(a, K.MELEE, { target: null, ally: a.uid }) : miss('your ally must be beside you', K.MELEE);
      }
      case 'ally_move':
      case 'ally_adj_move': {
        if (!allies.length) return miss('no ally standing');
        const a = pickAlly(tgt === 'ally_adj_move' ? allies.filter((x) => LF.gap(h, x) <= K.MELEE) : allies);
        if (!a) return miss('your ally must be beside you', K.MELEE);
        const rl = fxs.find((x) => x.v === 'guide');
        const reach = (T.isAnchored(a) ? 0 : rl ? num(rl.n, P, E) : 0) * K.SPACE;
        const p = pointWithin(m, a.lf.x, a.lf.z, reach, cur, a);
        return { ok: true, why: null, target: null, ally: a.uid, x: p.x, z: p.z, y: p.y, reach, zone: null };
      }
      case 'ally_throw': {
        if (!allies.length) return miss('no ally standing');
        const a = pickAlly(allies.filter((x) => LF.gap(h, x) <= K.MELEE));
        if (!a) return miss('your ally must be beside you', K.MELEE);
        if (T.isAnchored(a)) return miss('your ally is Anchored');
        const tw = fxs.find((x) => x.v === 'throw');
        const reach = (tw ? num(tw.reach, P, E) : 1) * K.SPACE;
        const p = pointWithin(m, h.lf.x, h.lf.z, reach, cur, h);
        if (tw && !tw.height && p.y - h.lf.y > K.LEDGE_H) return miss('too high', reach);
        return { ok: true, why: null, target: null, ally: a.uid, x: p.x, z: p.z, y: p.y, reach, zone: null };
      }
      case 'foe_melee':
        // touch does not need to see: a Hidden foe within reach can be struck, as on the board
        return foe(
          foes.filter((e) => LF.gap(h, e) <= touch(h)),
          touch(h),
        );
      case 'foe_r2':
      case 'foe_r3': {
        const rx = fxs.find((x) => x.reach != null);
        const n = tgt === 'foe_r3' ? 3 : rx ? Math.max(2, num(rx.reach, P, E)) : 2;
        const near = foes.filter((e) => LF.gap(h, e) <= n * K.SPACE);
        return foe(near.filter(seen), n * K.SPACE, near.length ? 'hidden' : 'out of reach');
      }
      case 'foe_los': {
        const near = foes.filter((e) => LF.gap(h, e) <= range(m));
        const clear = near.filter((e) => LF.sees(m, h, e));
        return foe(
          clear.filter(seen),
          range(m),
          clear.length ? 'hidden' : near.length ? 'no line of sight' : 'out of reach',
        );
      }
      case 'foe_any':
        return foe(foes.filter(seen), 2, 'hidden'); // anywhere on the map
      case 'foe_or_ally_adj': {
        const list = foes.filter((e) => LF.gap(h, e) <= K.MELEE).concat(allies.filter((a) => LF.gap(h, a) <= K.MELEE));
        if (allies.length && fxs.some((x) => x.target === 'chosenAlly')) list.push(h);
        const u = pickUnit(h, list, cur, cur.target);
        if (!u) return miss('no one beside you', K.MELEE);
        return at(u, K.MELEE, u.kind === 'hero' && u !== h ? { ally: u.uid } : null);
      }
      case 'node_adj':
      case 'node_move':
      case 'node_r2':
      case 'node_r3':
      case 'node_tele': {
        let n = 1;
        if (tgt === 'node_move') {
          const mv = fxs.find((x) => x.v === 'move');
          if (T.isAnchored(h)) return miss('Anchored');
          n = mv ? num(mv.n, P, E) : 1;
        } else if (tgt === 'node_r2')
          n = Math.max(
            2,
            ...fxs.map((x) => (x.remote != null ? num(x.remote, P, E) : x.range != null ? num(x.range, P, E) : 0)),
          );
        else if (tgt === 'node_r3') n = Math.max(3, ...fxs.map((x) => (x.remote != null ? num(x.remote, P, E) : 0)));
        else if (tgt === 'node_tele') {
          const tp = fxs.find((x) => x.v === 'blink');
          n = (tp ? num(tp.reach, P, E) : 1) + T.boonSum(h, 'blinkReach');
          if (tp && tp.dest === 'adjTarget') {
            const near = foes.filter((e) => LF.gap(h, e) <= n * K.SPACE);
            return foe(near.filter(seen), n * K.SPACE, near.length ? 'hidden' : 'out of reach');
          }
          const p = pointWithin(m, h.lf.x, h.lf.z, n * K.SPACE, cur, h);
          if (tp && !tp.height && p.y - h.lf.y > K.LEDGE_H) return miss('too high', n * K.SPACE);
          return {
            ok: true,
            why: null,
            target: null,
            ally: null,
            x: p.x,
            z: p.z,
            y: p.y,
            reach: n * K.SPACE,
            zone: null,
          };
        }
        const reach = n * K.SPACE;
        const p = pointWithin(m, h.lf.x, h.lf.z, reach, cur, h);
        const area = fxs.find((x) => x.v === 'strike' && x.kind === 'nodeArea');
        const zone = area
          ? { kind: 'disc', x: p.x, z: p.z, r: ((area.radius != null ? num(area.radius, P, E) : 1) + 0.5) * K.SPACE }
          : null;
        return { ok: true, why: null, target: null, ally: null, x: p.x, z: p.z, y: p.y, reach, zone };
      }
      default:
        return here(m, h);
    }
  };
  /* The play a command names, without the gate (so that it can be aimed while it cannot be paid for). */
  function describe(m, h, c) {
    const T = g.T;
    if (c.t === 'face') {
      const face = faceOf(T, c.card, c.face);
      return face ? { tgt: face.tgt, fxs: face.fx, P: T.heroP(h, c.card), E: T.heroE(h, c.card) } : null;
    }
    if (c.t === 'basic') {
      const b = own(T.BASIC_BY, c.key);
      return b ? { tgt: b.tgt, fxs: b.fx, P: 0, E: 0 } : null;
    }
    if (c.t === 'gear') {
      const gi = typeof c.gear === 'number' ? c.gear : (h.gear || []).findIndex((x) => x.id === c.gear);
      const gr = (h.gear || [])[gi];
      const def = gr ? own(T.GEAR_BY, gr.id) : null;
      const ab = def ? def.abilities[c.i === 1 ? 1 : c.i === 0 || c.i == null ? 0 : -1] : null;
      return ab ? { tgt: ab.tgt, fxs: ab.fx, P: 0, E: 0 } : null;
    }
    if (c.t === 'vcard') {
      const v = T.vehicleOf(m, h);
      const cards = v ? T.vehicleDef(v).cards : [];
      const vc = typeof c.i === 'number' ? cards[c.i] : cards.find((x) => x.id === c.i);
      return vc ? { tgt: vc.tgt, fxs: vc.fx, P: 0, E: 0 } : null;
    }
    return null;
  }

  /* ───────────────────────────── the verbs' ctx ───────────────────────────── */
  /** Two or more standing units of the other side within touch of u (the land's Flanked). */
  LF.flanked = function (m, u) {
    const T = g.T;
    const others = u.kind === 'enemy' ? T.liveHeroes(m).concat(m.decoys) : T.liveEnemies(m);
    return others.filter((o) => o.lf && LF.gap(u, o) <= K.MELEE).length >= 2;
  };
  /* The conditions that gate an effect (T.applyEffect's condOk), judged on the land. */
  function condOk(ctx, f) {
    const T = g.T;
    const { m, src, P, E } = ctx;
    if (f.ifOnHazard && !LF.onHazard(m, src)) return false;
    if (f.ifE && E < f.ifE) return false;
    if (f.ifAnchored || f.ifAdjacent || f.ifFlanked || f.ifHpBelow != null) {
      const t = ctx.target || ctx.last;
      if (!t || !LF.standing(t)) return false;
      if (f.ifAnchored && !T.isAnchored(t)) return false;
      if (f.ifAdjacent && LF.gap(src, t) > K.MELEE) return false;
      if (f.ifFlanked && !LF.flanked(m, t)) return false;
      if (f.ifHpBelow != null && t.hp >= num(f.ifHpBelow, P, E)) return false;
    }
    // last, so the element in the air is spent only when everything else holds (once a play)
    if (f.ifAir) {
      if (ctx.drewAir[f.ifAir]) return true;
      const got = T.inAir(m, f.ifAir);
      if (!got) return false;
      m.air[got] = 0;
      ctx.drewAir[f.ifAir] = got;
      T.say(m, `It draws on the ${T.ETHERIONS[got].name} in the air.`, 'sys');
    }
    return true;
  }
  const POINT = /^(node_|ally_move|ally_adj_move|ally_throw)/;
  const COND = ['ifOnHazard', 'ifE', 'ifAnchored', 'ifAdjacent', 'ifFlanked', 'ifHpBelow', 'ifAir', 'elseVal'];
  /**
   * What a verb is called with: LF.verb(name, (ctx, fx) => { ... }).
   *   m, src           the mission and the unit that acts (a pilot)
   *   face, card, fk   what is played (face: the face, basic, ability or vehicle card; card and fk for a trait)
   *   kind             'face' | 'basic' | 'gear' | 'vcard'
   *   P, E             the card's levels (0 for basics, gear and vehicle cards)
   *   tx, tz, ty       the ground point aimed at (the pilot's own place, or the target's, when the play
   *                    chooses none); flow: the play's target flow; point: true when it chooses a ground point
   *   target, ally     the unit aimed at and the ally chosen (units, or null); last: the unit the previous
   *                    effect of this play touched
   *   choice           'push' | 'pull' for a face that asks
   *   met              did this effect's condition hold? (false only when the effect carries `elseVal`)
   *   mag(x)           a magnitude: x(P, E) if it is a function, else x (0 for none)
   *   flag(x)          the same for a yes/no
   *   val(fx, key)     mag(fx[key]) when the condition held, mag(fx.elseVal) when it did not
   *   each(list, fn)   call fn(unit) for every unit of the list still standing, noting it as `last`
   *   engine(fx, o)    hand the effect to T.applyEffect for one named recipient: o = { as, target, ally } are
   *                    units; only for verbs engine-mission-api.md lists as right with one recipient
   *   run(fx)          run another effect (an `onKill`, a `then`) through the registry
   */
  function makeCtx(m, src, A, aim) {
    const T = g.T;
    const ctx = {
      m,
      src,
      face: A.def,
      card: A.card,
      fk: A.fk,
      kind: A.kind,
      P: A.P,
      E: A.E,
      tx: aim.x != null ? aim.x : src.lf.x,
      tz: aim.z != null ? aim.z : src.lf.z,
      ty: aim.y != null ? aim.y : src.lf.y,
      flow: A.tgt || 'self',
      point: POINT.test(A.tgt || ''), // does this play choose a ground point?
      target: aim.target != null ? LF.unit(m, aim.target) : null,
      ally: aim.ally != null ? LF.unit(m, aim.ally) : null,
      choice: aim.choice || null,
      last: null,
      met: true,
      drewAir: {},
      pendingFreeMove: 0,
      pendingReroll: 0,
    };
    ctx.mag = (x) => num(x, ctx.P, ctx.E);
    ctx.flag = (x) => bool(x, ctx.P, ctx.E);
    ctx.val = (fx, key) => num(ctx.met ? fx[key] : fx.elseVal, ctx.P, ctx.E);
    ctx.each = (list, fn) => {
      for (const u of list) {
        if (m.over) break;
        if (!u || !u.lf || !LF.standing(u)) continue;
        fn(u);
        ctx.last = u;
      }
    };
    ctx.engine = (fx, o) => {
      o = o || {};
      const f = {};
      // a copy of every array or object in the recipe: what the engine stores in a state is then the mission's own
      const copy = (v) =>
        Array.isArray(v)
          ? v.map(copy)
          : v && typeof v === 'object'
            ? Object.fromEntries(Object.entries(v).map(([a, b]) => [a, copy(b)]))
            : v;
      for (const k of Object.keys(fx)) if (!COND.includes(k)) f[k] = copy(fx[k]);
      if (!ctx.met) for (const k of ['dmg', 'n', 'val']) if (f[k] != null) f[k] = fx.elseVal;
      const tgt = o.target !== undefined ? o.target : ctx.target;
      const al = o.ally !== undefined ? o.ally : ctx.ally;
      const ec = { P: ctx.P, E: ctx.E, lastTarget: ctx.last, choice: ctx.choice };
      if (ctx.card) ((ec.card = ctx.card), (ec.faceKey = ctx.fk));
      if (tgt) ec.target = tgt.uid;
      if (al) ec.ally = al.uid;
      T.applyEffect(m, o.as || src, f, ec);
      if (ec.pendingFreeMove) ctx.pendingFreeMove += ec.pendingFreeMove;
      if (ec.pendingReroll) ctx.pendingReroll = Math.max(ctx.pendingReroll, ec.pendingReroll);
      LF.drain(m);
    };
    ctx.run = (fx) => runOne(ctx, fx);
    return ctx;
  }
  function runOne(ctx, f) {
    const m = ctx.m;
    const was = ctx.met;
    ctx.met = condOk(ctx, f);
    if (ctx.met || f.elseVal != null) {
      const verb = LF.lookup(m, 'verb', f.v);
      if (verb) {
        if (LF.STRICT) verb(ctx, f);
        else
          try {
            verb(ctx, f);
          } catch (err) {
            LF.warn(m, 'verb:' + f.v + ' threw: ' + (err && err.message)); // one broken verb never ends a mission
          }
      }
      if (LF.Shaper && typeof LF.Shaper.mark === 'function') LF.Shaper.mark(ctx, f);
    }
    ctx.met = was;
  }
  function runAll(ctx, fxs) {
    for (const f of fxs) {
      if (ctx.m.over) break;
      runOne(ctx, f);
    }
    LF.drain(ctx.m);
  }

  /* ───────────────────────────── the pipeline ───────────────────────────── */
  function gate(m, c) {
    const r = action(m, c);
    if (!r.ok) return r;
    const aim = LF.aim(m, c.uid, r.A, c);
    if (!aim.ok) return { ok: false, why: aim.why || 'no valid target', A: r.A, aim };
    aim.choice = c.choice || null;
    return { ok: true, A: r.A, aim };
  }
  const Play = (LF.Play = LF.Play || {});
  Play.action = action;
  /** Could this play be made now, at this cursor? { ok, why, aim } and nothing changes. */
  Play.can = function (m, c) {
    const r = gate(m, c);
    return r.ok ? { ok: true, aim: r.aim } : { ok: false, why: r.why, aim: r.aim || null };
  };
  /** Make the play: the engine takes the cost and commits the card, then each effect goes to its verb. */
  Play.exec = function (m, c) {
    const T = g.T;
    const r = gate(m, c);
    if (!r.ok) return { ok: false, why: r.why };
    const { A, aim } = r;
    const h = A.h;
    if (A.kind === 'face') {
      const face = A.def;
      T.pay(h, A.ap, A.elt, A.eln);
      T.say(
        m,
        `${h.name} plays ${A.card.name} — ${face.n}${T.isEthFace(A.fk) ? ' (' + T.ETHERIONS[A.elt].name + ')' : ''}.`,
        'hero',
      );
      const how = T.commit(h, A.cardId, face.dur || 0, face.cd || 0, face.n);
      if (face.burn) {
        // Burn: the card leaves the track until the mission ends
        h.track = h.track.filter((t) => t.card !== A.cardId);
        h.track.push({ card: A.cardId, phase: 'burnt', left: 0, cd: 0, note: 'burnt' });
        T.say(m, `(${A.card.name} is burnt: it is gone until the mission ends.)`, 'sys');
      } else if (how === 'free') T.say(m, `(${A.card.name} does not go to the track.)`, 'sys');
    } else if (A.kind === 'basic') {
      T.pay(h, A.ap, A.elt, A.eln);
      T.say(m, `${h.name}: ${A.name} (${A.ap} AP${A.elt ? ' + ' + A.elt + ', channelled' : ''}).`, 'hero');
    } else if (A.kind === 'gear') {
      if (A.eln) T.pay(h, 0, 'O', A.eln);
      h.gear[A.gi].cds[A.ai] = A.def.cd;
      T.say(m, `${h.name} uses ${T.GEAR_BY[h.gear[A.gi].id].name} — ${A.name} (${T.gearCostText(A.def)}).`, 'hero');
    } else {
      T.pay(h, A.ap, A.elt, A.eln);
      A.v.used.push(A.def.id);
      T.say(m, `${h.name}: ${T.vehicleDef(A.v).name} — ${A.name} (${A.ap} AP).`, 'hero');
    }
    LF.emit(m, {
      t: 'play',
      uid: h.uid,
      kind: A.kind,
      card: A.cardId,
      face: A.fk,
      name: A.name,
      x: aim.x,
      y: aim.y,
      z: aim.z,
      target: aim.target,
    });
    if (fin(aim.x) && (aim.x !== h.lf.x || aim.z !== h.lf.z)) h.lf.yaw = Math.atan2(aim.z - h.lf.z, aim.x - h.lf.x);
    const ctx = makeCtx(m, h, A, aim);
    if (A.kind === 'face' && A.def.dusk) {
      // Dusk: the face is placed now and lands at the downbeat, after the foes; what it needs is kept as data
      (m.dusk = m.dusk || []).push({
        uid: h.uid,
        card: A.cardId,
        face: A.fk,
        P: A.P,
        E: A.E,
        node: null,
        lf: { x: aim.x, z: aim.z, y: aim.y, target: aim.target, ally: aim.ally, choice: aim.choice },
      });
      T.say(m, `${h.name} waits for dusk.`, 'hero');
    } else runAll(ctx, A.fxs);
    // Resonance: an Ethereal face leaves its element in the air, after it has drawn on what was there
    if (A.kind === 'face' && T.isEthFace(A.fk) && T.AIR_ELS.includes(A.elt)) T.leaveInAir(m, A.elt);
    if (ctx.pendingFreeMove) h.freeMove = (h.freeMove || 0) + ctx.pendingFreeMove; // free Dashes, this beat
    if (ctx.pendingReroll) h.lf.reroll = ctx.pendingReroll; // spent with the `reroll` channel command
    T.checkEnd(m);
    LF.drain(m);
    return { ok: true, aim };
  };
  /** A dusk face lands (called by the downbeat for each entry of m.dusk, in the order they were placed). */
  Play.dusk = function (m, d) {
    const T = g.T;
    const h = m.heroes.find((x) => x.uid === d.uid);
    const card = own(T.CARD, d.card);
    if (!h || !h.lf || !card || !faceOf(T, d.card, d.face)) return;
    T.say(m, `At dusk, ${h.name}'s ${card[d.face].n} lands.`, 'hero');
    const A = {
      kind: 'face',
      h,
      name: card[d.face].n,
      tgt: card[d.face].tgt,
      fxs: card[d.face].fx,
      P: d.P,
      E: d.E,
      def: card[d.face],
      card,
      cardId: d.card,
      fk: d.face,
    };
    runAll(makeCtx(m, h, A, d.lf || {}), A.fxs);
  };
})(typeof window !== 'undefined' ? window : global);
