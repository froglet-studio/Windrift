/* Landfall — foes. Global LF.

   Every role of the bestiary (T.ENEMIES[type].policy), ported from src/engine/ai.js as the same decision trees
   over distances on the land instead of edges on the graph, and every hybrid card's face (LF.Foes.hybrid). A
   foe whose policy is missing is named once in m.lf.warn ('policy:<name>') and plays as a rusher ('*').

   A policy is how one kind of foe spends a beat. The core calls it four times:

     LF.policy('name', {
       choose(m, e)  -> intent    beat start. The engine's intent shape ({ key, target, targetName, label, dmg,
                                  kind }) plus lf: { goalX, goalZ, stop, zone, aim }: where it means to walk,
                                  how far short of it to stop, (after the plant) the id of its zone, and the
                                  ground an Aimed blow lands on. Plain data.
       steer(m, e)                optional, every tick of the move window: move the goal (a rusher chases).
       plant(m, e)                at K.PLANT_AT: lock the ground the blow will land on (LF.zone).
       resolve(m, e)              the downbeat: land the blow. Melee, aimed and area blows land on the planted
                                  ground and hit whoever stands there; only a shot along a line tracks its
                                  target, and the land stops it.
     })

   Only `choose` differs from role to role. Steering, planting and resolving go by the kind of the ability the
   intent names (melee, los, area, brace, ward, mend, veil, hide, move, summon, teleStrike), whether it is the
   role's own or a face of the foe's hybrid card, so the two share one set of rules.

   Adjacent = within K.MELEE (body to body); in zone = within range (K.RANGE, K.FOG_RANGE in fog) with a line
   over the land; "within its speed and a step" = (speed + 1) spaces. One telegraphed move per foe per beat. No
   DOM, no Math.random, nothing stored outside m. */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const K = LF.K;
  const Foes = (LF.Foes = LF.Foes || {});
  const T = () => g.T;

  /* ───────────────────────────── who a foe may go for ───────────────────────────── */
  /** Pilots standing, and decoys. */
  const candidates = (m) =>
    T()
      .liveHeroes(m)
      .concat(m.decoys)
      .filter((c) => c.lf);
  const byNear = (e) => (a, b) =>
    LF.dist(e, a) - LF.dist(e, b) || (b.kind === 'decoy') - (a.kind === 'decoy') || a.uid - b.uid;
  const byLow = (a, b) => a.hp - b.hp || a.uid - b.uid;
  /** The nearest of them over the land (a decoy wins a tie, then the lower uid). */
  function nearest(m, e, filter) {
    return (
      candidates(m)
        .filter((c) => !filter || filter(c))
        .sort(byNear(e))[0] || null
    );
  }
  const range = (m) => (m.lf.site.fog ? K.FOG_RANGE : K.RANGE);
  const hidden = (c) => (c.kind === 'hero' || c.kind === 'pet') && !!c.states.Hidden;
  /** Can this foe shoot at c now: within range, a clear line over the land, and not a Hidden pilot? */
  const inSight = (m, e, c) => LF.gap(e, c) <= range(m) && !hidden(c) && LF.sees(m, e, c);
  const zoneTargets = (m, e) => candidates(m).filter((c) => inSight(m, e, c));
  const adjacent = (m, e) => candidates(m).filter((c) => LF.gap(e, c) <= K.MELEE);
  const heroesAdjacent = (m, e) =>
    T()
      .liveHeroes(m)
      .filter((h) => h.lf && LF.gap(e, h) <= K.MELEE);
  const lowestHero = (m) =>
    T()
      .liveHeroes(m)
      .filter((h) => h.lf)
      .sort(byLow)[0] || null;
  const reachSoon = (e, t) => LF.gap(e, t) <= ((e.speed || 0) + 1) * K.SPACE;
  const canMove = (e) => (e.speed || 0) > 0 && !T().isAnchored(e);
  Foes.candidates = candidates;
  Foes.inSight = inSight;

  /** An intent in the engine's shape, with the land's part. `key` may be a hybrid face's ('hy:P2'). */
  function intent(e, key, t, extra, lf) {
    const ab = T().enemyAbility(e, key);
    return {
      key,
      target: t ? t.uid : null,
      targetName: t ? t.name : null,
      label: `${ab.n}${t ? ' → ' + t.name : ''}${extra ? ' ' + extra : ''}`,
      dmg: ab.dmg ? T().enemyDmg(e, ab) : 0,
      kind: ab.kind,
      lf: Object.assign({ goalX: e.lf.x, goalZ: e.lf.z, stop: 0, zone: null, aim: null }, lf || {}),
    };
  }
  const dmgOf = (e, key) => {
    const ab = T().enemyAbility(e, key);
    return ab && ab.dmg ? T().enemyDmg(e, ab) : 0;
  };
  /** The goal of a foe that walks up to touch t. */
  const close = (e, t) => ({ goalX: t.lf.x, goalZ: t.lf.z, stop: e.lf.r + t.lf.r + K.MELEE * 0.4 });
  const targetOf = (m, I) => {
    const t = I && I.target != null ? LF.unit(m, I.target) : null;
    return t && t.lf && LF.standing(t) && candidates(m).includes(t) ? t : null;
  };

  /**
   * One blow of a foe's ability on one unit (the engine's `hit`): the damage through LF.hurt, then what the
   * ability does to a pilot still standing (push, Anchor, Weaken) and to the foe (heal). A blow can land on a
   * foe too (an Aimed or area blow on whoever stands there): it takes the damage and nothing else.
   */
  Foes.hit = function (m, e, ab, t, opt) {
    const o = Object.assign(
      { kind: ab.kind === 'area' ? 'area' : ab.kind === 'los' ? 'los' : 'melee', label: `uses ${ab.n} on` },
      opt || {},
    );
    // a pilot outside time is no target (the engine drops it before the blow): nothing of the ability reaches it
    const out = !!(t.states && t.states.Stasis);
    const dealt = LF.hurt(m, e, t, T().enemyDmg(e, ab), o);
    if (t.kind === 'hero' && !t.downed && !out) {
      if (ab.push && e.alive) LF.shoveUnit(m, t, t.lf.x - e.lf.x, t.lf.z - e.lf.z, ab.push, e);
      if (ab.anchor && !t.states.StatusImmune) {
        T().anchorEnt(m, t, ab.anchor);
        T().say(m, `${t.name} is Anchored for ${ab.anchor}.`, 'enemy');
      }
      if (ab.weaken && !t.states.StatusImmune) {
        const cur = t.states.Weak;
        t.states.Weak = { v: Math.max(ab.weaken, cur ? cur.v : 0), t: 1 };
        T().fx(m, { t: 'state', ent: t.uid, name: 'Weak' });
      }
    }
    if (ab.heal && dealt > 0 && e.alive) {
      e.hp = Math.min(e.maxHp, e.hp + ab.heal);
      T().linkHeal(m, e, ab.heal);
    }
    return dealt;
  };
  /** The land remembers the heaviest blows (lf-shaper.js: the Brute's Slam craters, the Quake sends a wave). */
  function mark(m, e, I, x, z) {
    if (LF.Shaper && typeof LF.Shaper.foeMark === 'function') LF.Shaper.foeMark(m, e, I, x, z);
  }
  function miss(m, e, I, x, z, why) {
    T().say(m, why, 'enemy');
    LF.emit(m, { t: 'miss', src: e.uid, tgt: I.target, x, z });
  }

  /* ───────────────────────────── by the kind of the ability ───────────────────────────── */
  const BITE_R = K.MELEE * 0.75; // a planted melee disc: a jog carries a pilot out of it before the downbeat
  const AIM_R = K.MELEE * 0.9; // the ground an Aimed blow lands on
  const WALKS = { melee: 1, area: 1, move: 1, teleStrike: 0 };

  /** Every tick of the move window: chase, get a line, hold, or back off, by the kind of the ability. */
  function steer(m, e) {
    const I = e.intent;
    const t = targetOf(m, I);
    if (I.lf.retreat) {
      const near = heroesAdjacent(m, e)
        .concat(
          T()
            .liveHeroes(m)
            .filter((h) => h.lf && LF.gap(e, h) <= K.SPACE),
        )
        .sort(byNear(e))[0];
      if (near) {
        const d = LF.V.norm(e.lf.x - near.lf.x, e.lf.z - near.lf.z);
        if (d.l) ((I.lf.goalX = e.lf.x + d.x * K.SPACE), (I.lf.goalZ = e.lf.z + d.z * K.SPACE), (I.lf.stop = 0));
        return;
      }
      I.lf.retreat = false; // backed off far enough: now it looks for its line
    }
    if (!t) return;
    if (I.kind === 'los') {
      const here = inSight(m, e, t);
      I.lf.goalX = here ? e.lf.x : t.lf.x;
      I.lf.goalZ = here ? e.lf.z : t.lf.z;
      I.lf.stop = here ? 0 : K.SPACE;
    } else if (WALKS[I.kind] && !I.lf.aim) Object.assign(I.lf, close(e, t));
  }
  /** At K.PLANT_AT: the ground the blow will land on, shown to the players. */
  function plant(m, e) {
    const I = e.intent;
    const ab = T().enemyAbility(e, I.key);
    if (!ab) return;
    const t = targetOf(m, I);
    if (ab.kind === 'melee') {
      if (I.lf.aim) {
        I.lf.zone = LF.zone(m, e.uid, 'disc', { x: I.lf.aim.x, z: I.lf.aim.z, r: AIM_R }).id;
        return;
      }
      if (!t) return;
      if (ab.aimed || ab.pull) {
        // an Aimed blow (the Brute's Slam) lands on the ground its target stands on now; a dragging blow (the
        // Heart's Crush) on the ground in front of it, where it means to drag its target
        const at = ab.aimed ? { x: t.lf.x, z: t.lf.z } : null;
        if (at) {
          I.lf.aim = at;
          I.lf.zone = LF.zone(m, e.uid, 'disc', { x: at.x, z: at.z, r: AIM_R }).id;
          return;
        }
      }
      const d = LF.V.norm(t.lf.x - e.lf.x, t.lf.z - e.lf.z);
      const dx = d.l ? d.x : Math.cos(e.lf.yaw);
      const dz = d.l ? d.z : Math.sin(e.lf.yaw);
      const off = e.lf.r + BITE_R;
      I.lf.zone = LF.zone(m, e.uid, 'disc', { x: e.lf.x + dx * off, z: e.lf.z + dz * off, r: BITE_R }).id;
    } else if (ab.kind === 'area') {
      I.lf.zone = LF.zone(m, e.uid, 'disc', { x: e.lf.x, z: e.lf.z, r: e.lf.r + K.AREA }).id;
    } else if (ab.kind === 'los') {
      // the telegraph is the line to the target as it stands now; the shot itself follows the target
      const at = I.lf.aim || (t ? { x: t.lf.x, z: t.lf.z } : null);
      if (at)
        I.lf.zone = LF.zone(m, e.uid, 'band', {
          x: e.lf.x,
          z: e.lf.z,
          x2: at.x,
          z2: at.z,
          w: (t ? t.lf.r : K.PILOT_R) * 2,
        }).id;
    } else if (ab.kind === 'teleStrike' && t) {
      // it will phase in beside its target: the ground around the target as it stands now is where it lands
      I.lf.aim = { x: t.lf.x, z: t.lf.z };
      I.lf.zone = LF.zone(m, e.uid, 'ring', {
        x: t.lf.x,
        z: t.lf.z,
        r: t.lf.r + e.lf.r + K.MELEE * 0.5,
        w: K.MELEE,
      }).id;
    }
  }
  /** Who stands on a planted zone: the one it meant first, else the one nearest its centre. `all`: foes too. */
  function onZone(m, e, zone, I, all) {
    const pool = candidates(m).concat(
      all
        ? T()
            .liveEnemies(m)
            .filter((x) => x !== e && x.lf)
        : [],
    );
    const inIt = pool.filter((c) => LF.inZone(zone, c.lf.x, c.lf.z, c.lf.r));
    return (
      inIt.find((c) => c.uid === I.target) ||
      inIt.sort((a, b) => LF.dist(zone, a) - LF.dist(zone, b) || a.uid - b.uid)[0] ||
      null
    );
  }
  /** Place a body beside a point, on the side facing `from`, on the ground there. */
  function setBeside(m, u, x, z, from, gap) {
    const d = LF.V.norm(from.x - x, from.z - z);
    const p = LF.Site.clampFence(m.lf.site, x + (d.l ? d.x : 1) * gap, z + (d.l ? d.z : 0) * gap);
    u.lf.x = p.x;
    u.lf.z = p.z;
    u.lf.y = LF.ground(m, p.x, p.z, null) + (u.lf.airY || 0);
    u.lf.act = null;
    const id = LF.Site.nearestPad(m.lf.site, p.x, p.z);
    if (id != null) u.pos = id;
  }
  /** A Biter called up beside a foe (the Heart's Call the Swarm, a summon). */
  function summon(m, e) {
    const b = T().spawnEnemy(m, 'biter', Math.max(1, m.tier - 1), e.pos);
    const t = T()
      .liveHeroes(m)
      .filter((h) => h.lf)
      .sort(byNear(e))[0];
    const r = (LF.BODY.biter || LF.BODY.hero).r;
    LF.place(m, b, e.lf.x, e.lf.z, Math.PI, e.lf.y);
    setBeside(m, b, e.lf.x, e.lf.z, t ? t.lf : { x: e.lf.x - 1, z: e.lf.z }, e.lf.r + r + 0.002);
    T().say(m, `${e.name} calls the tide: a Biter rises.`, 'enemy');
    LF.emit(m, { t: 'spawn', uid: b.uid, x: b.lf.x, y: b.lf.y, z: b.lf.z });
  }
  /** The downbeat: the ability lands. */
  function resolve(m, e) {
    const I = e.intent;
    const ab = T().enemyAbility(e, I.key);
    if (!ab) return;
    const st = e.states;
    const zone = I.lf.zone != null ? LF.zoneOf(m, I.lf.zone) : null;
    const wasHidden = !!st.Hidden;
    switch (ab.kind) {
      case 'melee': {
        if (!zone) return;
        // a dragging blow pulls its target in first, then falls on the ground in front
        if (ab.pull) {
          const t = targetOf(m, I);
          if (t && t.kind === 'hero' && !LF.inZone(zone, t.lf.x, t.lf.z, t.lf.r) && inSight(m, e, t))
            LF.shoveUnit(m, t, e.lf.x - t.lf.x, e.lf.z - t.lf.z, ab.pull, e, { pull: true });
        }
        const v = onZone(m, e, zone, I, !!I.lf.aim);
        if (!v) return miss(m, e, I, zone.x, zone.z, `${e.name}'s ${ab.n} falls on empty ground.`);
        if (ab.ambush && wasHidden) T().say(m, `${e.name} erupts from hiding!`, 'enemy');
        Foes.hit(m, e, ab, v, { ambush: !!ab.ambush && wasHidden });
        if (wasHidden) delete st.Hidden;
        mark(m, e, I, zone.x, zone.z);
        return;
      }
      case 'area': {
        if (!zone) return;
        const all = candidates(m).filter((c) => LF.inZone(zone, c.lf.x, c.lf.z, c.lf.r));
        if (!all.length) T().say(m, `${e.name}'s ${ab.n} shakes empty ground.`, 'enemy');
        for (const c of all) if (e.alive) Foes.hit(m, e, ab, c);
        mark(m, e, I, e.lf.x, e.lf.z);
        return;
      }
      case 'los': {
        if (I.lf.aim) {
          // Aimed: the shot lands on the ground read at the plant, on whoever stands there then
          const a = I.lf.aim;
          const z = { kind: 'disc', x: a.x, z: a.z, r: AIM_R };
          const v = onZone(m, e, z, I, true);
          const [ex, ey, ez] = LF.eye(e);
          if (!v || !LF.sight(m, ex, ey, ez, v.lf.x, v.lf.y + v.lf.h * 0.6, v.lf.z))
            return miss(m, e, I, a.x, a.z, `${e.name}'s ${ab.n} strikes empty ground.`);
          if (ab.pull && v.kind === 'hero')
            LF.shoveUnit(m, v, e.lf.x - v.lf.x, e.lf.z - v.lf.z, ab.pull, e, { pull: true });
          Foes.hit(m, e, ab, v);
          return;
        }
        const t = targetOf(m, I);
        if (!t) return;
        if (!inSight(m, e, t)) return miss(m, e, I, t.lf.x, t.lf.z, `${e.name} has no line to ${t.name}.`);
        if (ab.pull && t.kind === 'hero')
          LF.shoveUnit(m, t, e.lf.x - t.lf.x, e.lf.z - t.lf.z, ab.pull, e, { pull: true });
        Foes.hit(m, e, ab, t);
        if (wasHidden) delete st.Hidden;
        return;
      }
      case 'teleStrike': {
        const t = targetOf(m, I);
        if (!t) return;
        if (!canMove(e)) {
          if (LF.gap(e, t) > K.MELEE) return void T().say(m, `${e.name} cannot phase — it is held.`, 'enemy');
        } else if (LF.gap(e, t) <= ((ab.reach || 0) + 1) * K.SPACE) {
          const from = { x: e.lf.x, z: e.lf.z };
          setBeside(m, e, t.lf.x, t.lf.z, from, t.lf.r + e.lf.r + K.MELEE * 0.3);
          T().say(m, `${e.name} phases in beside ${t.name}.`, 'enemy');
          LF.emit(m, { t: 'fx', fx: { t: 'blink', uid: e.uid, x: from.x, z: from.z, x2: e.lf.x, z2: e.lf.z } });
        }
        if (e.alive && LF.gap(e, t) <= K.MELEE) {
          Foes.hit(m, e, ab, t);
          if (st.Hidden) delete st.Hidden;
          e.readyLance = false;
        } else T().say(m, `${e.name}'s lance finds nothing.`, 'enemy');
        return;
      }
      case 'brace': {
        if (e.baseShield) e.shield = Math.max(e.shield, e.baseShield);
        else st.Shield = { v: 2, t: 2, all: true };
        e.bracedRecently = true;
        T().say(m, `${e.name} braces.`, 'enemy');
        T().fx(m, { t: 'state', ent: e.uid, name: 'Shield' });
        mark(m, e, I, e.lf.x, e.lf.z);
        return;
      }
      case 'ward':
        st.Shield = { v: ab.ward, t: 2, all: true };
        T().say(m, `${e.name} uses ${ab.n}: Shield ${ab.ward}.`, 'enemy');
        T().fx(m, { t: 'state', ent: e.uid, name: 'Shield' });
        return;
      case 'mend':
        e.hp = Math.min(e.maxHp, e.hp + ab.heal);
        T().say(m, `${e.name} uses ${ab.n}: heals ${ab.heal}.`, 'enemy');
        T().fx(m, { t: 'heal', ent: e.uid, amount: ab.heal });
        return;
      case 'veil':
        if (st.Located) return void T().say(m, `${e.name} cannot hide: it is Located.`, 'enemy');
        st.Hidden = { t: 2 };
        T().say(m, `${e.name} uses ${ab.n} and is gone from sight.`, 'enemy');
        T().fx(m, { t: 'state', ent: e.uid, name: 'Hidden' });
        return;
      case 'hide':
        e.readyLance = true;
        if (st.Located) return void T().say(m, `${e.name} is Located and cannot fade; it readies its lance.`, 'enemy');
        st.Hidden = { t: 99, canMove: true };
        T().say(m, `${e.name} fades from sight.`, 'enemy');
        T().fx(m, { t: 'state', ent: e.uid, name: 'Hidden' });
        return;
      case 'summon':
        if (e.type !== 'spawner') summon(m, e); // a Spawner's brood comes at the beat start (lf-core.js)
        return;
      default:
        return; // 'move': the walk was the whole of it
    }
  }
  /** A policy from its `choose`: steering, planting and resolving are shared. */
  function role(choose) {
    return { choose, steer, plant, resolve };
  }

  /* ───────────────────────────── the roles ───────────────────────────── */
  LF.policy(
    'rush',
    role((m, e) => {
      const t = nearest(m, e);
      return t ? intent(e, 'bite', t, `(${dmgOf(e, 'bite')})`, close(e, t)) : null;
    }),
  );
  LF.policy(
    'shooter',
    role((m, e) => {
      const lt = zoneTargets(m, e).sort(byLow);
      const t = lt[0] || nearest(m, e);
      if (!t) return null;
      return intent(
        e,
        'sting',
        t,
        `(${dmgOf(e, 'sting')} zone)`,
        lt.length ? {} : { goalX: t.lf.x, goalZ: t.lf.z, stop: K.SPACE },
      );
    }),
  );
  LF.policy(
    'brute',
    role((m, e) => {
      const adj = adjacent(m, e).sort(byLow);
      const t = adj[0] || lowestHero(m) || nearest(m, e);
      return t ? intent(e, 'slam', t, `(${dmgOf(e, 'slam')}, push 1, aimed)`, close(e, t)) : null;
    }),
  );
  LF.policy(
    'kiter',
    role((m, e) => {
      const adj = heroesAdjacent(m, e);
      const lt = zoneTargets(m, e).sort(byNear(e));
      const t = lt[0] || nearest(m, e);
      if (!t) return null;
      const back = adj.length > 0 && canMove(e);
      return intent(
        e,
        'shot',
        t,
        `(${dmgOf(e, 'shot')} zone${back ? ', after retreating' : ''})`,
        back ? { retreat: true } : lt.length ? {} : { goalX: t.lf.x, goalZ: t.lf.z, stop: K.SPACE },
      );
    }),
  );
  LF.policy(
    'guardian',
    role((m, e) => {
      const adj = adjacent(m, e).sort(byLow);
      return adj.length
        ? intent(e, 'cleave', adj[0], `(${dmgOf(e, 'cleave')})`)
        : intent(e, 'brace', null, '(restores Shield)');
    }),
  );
  LF.policy(
    'lurker',
    role((m, e) => {
      const t = nearest(m, e);
      if (!t) return null;
      const h = !!e.states.Hidden;
      if (reachSoon(e, t))
        return intent(e, 'ambush', t, `(${dmgOf(e, 'ambush')}${h ? ', from Hidden' : ''})`, close(e, t));
      return intent(e, 'creep', t, h ? '(closing, Hidden)' : '(closing)', close(e, t));
    }),
  );
  LF.policy(
    'binder',
    role((m, e) => {
      const lt = zoneTargets(m, e).filter((c) => c.kind === 'hero' && !T().isAnchored(c));
      const adj = adjacent(m, e);
      if (lt.length) return intent(e, 'bind', lt[0], `(${dmgOf(e, 'bind')}, roots 2)`);
      if (adj.length) return intent(e, 'drain', adj[0], `(${dmgOf(e, 'drain')}, heals 2)`);
      const t = nearest(m, e);
      return t ? intent(e, 'drain', t, `(${dmgOf(e, 'drain')}, closing)`, close(e, t)) : null;
    }),
  );
  LF.policy(
    'spawner',
    role((m, e) => intent(e, 'spawn', null, `(next in ${Math.max(0, (e.spawnEvery || 0) - (e.spawnCounter || 0))})`)),
  );
  LF.policy(
    'bulwark',
    role((m, e) => {
      const adj = T()
        .liveHeroes(m)
        .filter((h) => h.lf && LF.gap(e, h) <= K.AREA);
      if (adj.length >= 2) return intent(e, 'quake', null, `(${dmgOf(e, 'quake')} to all beside it)`);
      if (e.hp < e.maxHp / 2 && !e.bracedRecently) return intent(e, 'brace', null, '(restores Shield)');
      const near = heroesAdjacent(m, e).sort(byLow);
      const t = near[0] || lowestHero(m) || nearest(m, e);
      return t ? intent(e, 'crush', t, `(${dmgOf(e, 'crush')})`, close(e, t)) : null;
    }),
  );
  LF.policy(
    'harrier',
    role((m, e) => {
      const ab = T().enemyAbility(e, 'lance');
      if (e.states.Hidden || e.readyLance) {
        const hs = T()
          .liveHeroes(m)
          .filter((h) => h.lf && LF.gap(e, h) <= ((ab.reach || 0) + 1) * K.SPACE)
          .sort(byLow);
        const t = hs[0] || lowestHero(m);
        if (!t) return null;
        const lf = hs.length ? {} : close(e, t); // out of reach: it walks in until it can phase
        return intent(
          e,
          'lance',
          t,
          `(${canMove(e) ? 'phases beside' : 'held — only if beside'}, ${dmgOf(e, 'lance')})`,
          lf,
        );
      }
      return intent(e, 'fade', null, e.states.Located ? '(Located — cannot hide; readies its lance)' : '(goes Hidden)');
    }),
  );
  LF.policy(
    'tidecaller',
    role((m, e) => {
      const lt = zoneTargets(m, e).filter((c) => c.kind === 'hero');
      const t = lt[0] || nearest(m, e);
      if (!t) return null;
      const walk = lt.length ? {} : { goalX: t.lf.x, goalZ: t.lf.z, stop: K.SPACE };
      if (e.lastKey !== 'undertow') return intent(e, 'undertow', t, `(pulls 2, ${dmgOf(e, 'undertow')})`, walk);
      return intent(e, 'surge', t, `(${dmgOf(e, 'surge')} zone, Weakens)`, walk);
    }),
  );
  LF.policy(
    'rival',
    role((m, e) => {
      const adj = adjacent(m, e).sort(byLow);
      const lt = zoneTargets(m, e).sort(byLow);
      if (adj.length) return intent(e, 'blade', adj[0], `(${dmgOf(e, 'blade')})`);
      if (lt.length) return intent(e, 'shot', lt[0], `(${dmgOf(e, 'shot')} zone)`);
      const t = nearest(m, e);
      return t ? intent(e, 'blade', t, `(${dmgOf(e, 'blade')}, closing)`, close(e, t)) : null;
    }),
  );
  LF.policy(
    'heart',
    role((m, e) => {
      if (e.phase === 1) {
        const lt = zoneTargets(m, e)
          .filter((c) => c.kind === 'hero')
          .sort(byLow);
        const biters = T()
          .liveEnemies(m)
          .filter((x) => x.type === 'biter').length;
        if (lt.length) return intent(e, 'lance', lt[0], `(${dmgOf(e, 'lance')} zone)`);
        if (biters < 2) return intent(e, 'call', null, '(calls a Biter)');
        return intent(e, 'lance', null, '(no line — waits)');
      }
      const adj = heroesAdjacent(m, e).sort(byLow);
      if (adj.length) return intent(e, 'crush', adj[0], `(${dmgOf(e, 'crush')})`);
      const lt = zoneTargets(m, e).filter((c) => c.kind === 'hero');
      const t = lt[0] || lowestHero(m);
      return t ? intent(e, 'crush', t, `(drags 2, then ${dmgOf(e, 'crush')})`) : null;
    }),
  );
  /* every foe with no policy of its own: a rusher with its first damaging ability */
  LF.policy(
    '*',
    role((m, e) => {
      const A = T().ENEMIES[e.type].abilities;
      const key =
        Object.keys(A).find((k) => A[k].dmg && (A[k].kind === 'melee' || A[k].kind === 'area')) ||
        Object.keys(A).find((k) => A[k].dmg);
      const t = nearest(m, e);
      return key && t ? intent(e, key, t, `(${dmgOf(e, key)})`, close(e, t)) : null;
    }),
  );

  /**
   * A hybrid foe's intent (src/engine/hybrids.js, the engine's hybridIntent on the land): with its card back in
   * hand, the first of its faces, Ethereal first, that has something to do now. An attack needs a target it can
   * reach this beat (a melee one within its speed and a step, a zone one in sight, an area one beside it); a
   * ward wants a pilot beside it or a wound, a mend a wound of at least what it heals, a veil a line to it. Null
   * when none fits: the role's own intent stands.
   */
  Foes.hybrid = function (m, e, base) {
    if (!e.hy || e.hy.cd > 0 || !e.lf) return null;
    // a face on itself waits for a beat its role has no blow to land, or for a foe at half its vitality
    const busy = base && base.target != null && ['melee', 'los', 'area', 'teleStrike'].includes(base.kind);
    const selfOk = !busy || e.hp <= e.maxHp / 2;
    for (const { key, ab } of T().foeHybridFaces(e)) {
      let t = null;
      let ok = false;
      let lf = {};
      if (ab.kind === 'melee') {
        const adj = adjacent(m, e).sort(byLow);
        t = adj[0] || (T().isAnchored(e) ? null : nearest(m, e));
        ok = !!t && (adj.length > 0 || reachSoon(e, t));
        if (t) lf = close(e, t);
      } else if (ab.kind === 'los') {
        t = zoneTargets(m, e).sort(byLow)[0] || null;
        ok = !!t;
      } else if (ab.kind === 'area') ok = adjacent(m, e).length > 0;
      else if (!selfOk) ok = false;
      else if (ab.kind === 'ward') ok = !e.states.Shield && (heroesAdjacent(m, e).length > 0 || e.hp < e.maxHp * 0.75);
      else if (ab.kind === 'mend') ok = e.maxHp - e.hp >= ab.heal;
      else if (ab.kind === 'veil') ok = !e.states.Hidden && zoneTargets(m, e).length > 0;
      if (!ok) continue;
      const extra =
        ab.kind === 'ward'
          ? `(Shield ${ab.ward})`
          : ab.kind === 'mend'
            ? `(heals ${ab.heal})`
            : ab.kind === 'veil'
              ? '(goes Hidden)'
              : `(${ab.dmg}${ab.kind === 'los' ? ' zone' : ab.kind === 'area' ? ' to all beside it' : ''}${ab.push ? ', push ' + ab.push : ''}${ab.pull ? ', pull ' + ab.pull : ''}${ab.anchor ? ', roots ' + ab.anchor : ''}${ab.weaken ? ', Weaken ' + ab.weaken : ''}${ab.heal ? ', heals ' + ab.heal : ''})`;
      const I = intent(e, key, t, extra, lf);
      I.hy = true;
      I.dmg = ab.dmg || 0;
      return I;
    }
    return null;
  };
})(typeof window !== 'undefined' ? window : global);
