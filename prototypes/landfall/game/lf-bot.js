/* Landfall — the autopilot. Global LF (LF.Bot).

   LF.Bot.cmds(m, uid) -> the commands that pilot issues this tick (often none). It flies every pilot the
   player does not, and every pilot in a headless run (LF.Bot.all(m, { all: true })).

   A readable heuristic, not a search. A pilot looks every Bot.TUNE.THINK ticks and decides, in this order:

     1. stay alive    leave planted ground a blow will land on by the shortest way (a Dash if a walk will not make
                      it, a Shield if it cannot leave); do not end the beat in a hazard
     2. a downed ally Rally them when beside them, else the nearest standing pilot goes to them
     3. the objective ask the mission (LF.objective(kind).goal(m, h) -> { x, z, r, use, why }), go there, Interact
     4. fight         one play a look, chosen by what its effects would do right now (Bot.worth): kill what can
                      be killed, strike what threatens most, mark before a big strike, heal the hurt, shield
                      against a shot that follows the pilot; never a face into nothing
     5. the land      Raise only: cover against a shooter with a line on the pilot, an island when the flood is a
                      step from its feet, a windbreak, a step where the objective is above. It never digs
     6. a vehicle     ride between posts, get out at a post, get back in when the next one is far

   and then the dice: spare AP goes on a Dash toward where it is going, spare etherions on Channel actions,
   dead dice back to the pool when the pool runs short, and the element die for the next roll is picked.

   Every command but `move` is asked of LF.can first, so the sim refuses almost nothing the bot sends.

   State: each pilot's small memory is plain data on its own record, h.lf.bot (docs/bot.md lists every field),
   so a mission copied through JSON carries on identically. Chance (which way to step round something it is
   stuck on) is drawn from T.stream(m.rngs, 'lf-bot'). No DOM, no Math.random, no clock. What is kept outside
   m is one cache of a pure function of the site (which pad is joined to which). */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const K = (LF.K = LF.K || {});
  const Bot = (LF.Bot = LF.Bot || {});
  const hyp = Math.hypot;
  const fin = (v) => typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity;
  const st = (u) => (u && u.states) || {};
  const num = (x, P, E) => {
    const v = typeof x === 'function' ? x(P || 0, E || 0) : x;
    return typeof v === 'number' ? (v === v ? v : 0) : v === true ? 1 : 0;
  };
  const yes = (x, P, E) => (typeof x === 'function' ? !!x(P || 0, E || 0) : !!x);
  const norm = (x, z) => {
    const l = hyp(x, z);
    return l > 1e-9 ? { x: x / l, z: z / l, l } : { x: 0, z: 0, l: 0 };
  };

  /* Every number the bot decides by. Lengths are map units (1 = 100 m), times are ticks. */
  const TUNE = (Bot.TUNE = Object.assign(
    {
      THINK: 4, // ticks between two looks; a pilot's looks are offset by its uid
      MARGIN: 0.004, // clear the edge of planted ground by this
      SLOW: 1.5, // allow this many times a flat jog's time to get somewhere
      EXIT_STEP: 0.004, // a way out of planted ground is looked for in steps of this,
      EXIT_MAX: 0.2, // no further than this,
      EXIT_WAYS: 16, // along this many bearings
      LEAVE_GOAL: 0.08, // a way out that leaves the place the objective wants a pilot counts as this much longer
      WET: 0.1, // and one that ends in a hazard as this much longer
      ARRIVE: 0.004, // near enough
      ROAM: 0.2, // a second pilot at a place one pilot can hold may go this far from it after a foe
      DMG: 2, // worth of a point of damage dealt, or kept off a pilot
      KILL: 6, // of a foe destroyed, on top of its vitality
      HEAL: 1.5, // of a point of vitality given back
      AP: 1, // cost of an AP,
      EL: 0.75, // of an etherion,
      CD: 0.25, // of each beat of cooldown past the first
      MIN: 0.75, // a play worth less than this, after its cost, is not made
      BANK: 4, // with this much AP to spare a pilot Dashes toward where it is going, clock or no clock
      KEEP: 1, // AP kept back from a Dash while a foe is close
      POOL: 4, // dice wanted in the pool when a beat ends
      LATE: 0.82, // the share of a beat after which the dice are put in order
      COVER_TICKS: 40, // a mound needs this long to stand
      COVER_OUT: 0.024, // how far from the pilot it is raised
      CAST_GAP: 45, // ticks between two casts by one pilot
      STUCK: 6, // looks without moving before it steps round
      SIDE_TICKS: 36, // how long it steps round for
      RIDE_FROM: 0.24, // a vehicle is worth boarding when the goal is further than this
      STEP_UP: 0.02, // a step is raised only for an objective at least this far above
    },
    Bot.TUNE || {},
  ));

  /* ───────────────────────────── memory ─────────────────────────────
   * h.lf.bot, plain data (docs/bot.md):
   *   v       1
   *   at      the tick of its next look
   *   why     what it is doing, in a few words (for a label; nothing reads it back)
   *   px, pz  where it stood at its last look
   *   still   looks in a row in which it meant to move and did not
   *   side    +1 or -1 while it steps round something, else 0; sideT: the tick that ends
   *   beat    the last beat whose dice it put in order
   *   cast    the tick of its last Shaper cast
   *   cov     the uid of the shooter its last mound was raised against; covBeat: the beat that was
   *   afoot   it does not board a vehicle again before this tick (the last one could not get through) */
  function mem(m, h) {
    let B = h.lf.bot;
    if (!B || B.v !== 1)
      B = h.lf.bot = { v: 1, at: m.lf.tick + (h.uid % TUNE.THINK), why: '', px: h.lf.x, pz: h.lf.z, still: 0, side: 0, sideT: 0, beat: 0, cast: -999, cov: null, covBeat: 0, afoot: 0 };
    return B;
  }
  const rng = (m) => {
    if (m.rngs['lf-bot'] == null) m.rngs['lf-bot'] = g.T.subSeed(m.seed, 'lf-bot');
    return g.T.stream(m.rngs, 'lf-bot');
  };

  /* ───────────────────────────── the objective's goal ───────────────────────────── */
  const nearestOf = (list, u) => {
    let best = null;
    let bd = Infinity;
    for (const p of list) {
      const q = p.lf || p;
      const d = hyp(q.x - u.lf.x, q.z - u.lf.z);
      if (d < bd - 1e-12) ((best = p), (bd = d));
    }
    return best;
  };
  /* Until an objective says where it wants a pilot: the props of its kind, on the site. */
  const PROP_OF = { hold: ['beacon'], valve: ['valve'], find: ['cache'], survey: ['mark'], vault: ['vault'], salvage: ['crate'] };
  const spent = (p) => {
    const s = p.state;
    if (s && typeof s === 'object') return !!(s.done || s.spent || s.taken || s.tagged || s.lit || s.gone || s.held || (s.searched && !s.real));
    return s === 'done' || s === 'spent' || s === 'taken' || s === 'gone';
  };
  function fallbackGoal(m, h) {
    const ob = m.objective;
    if (!ob) return null;
    const site = m.lf.site;
    if (ob.kind === 'kill') {
      const t = nearestOf(
        m.enemies.filter((e) => e.alive && e.lf && e.type === ob.target),
        h,
      );
      return t ? { x: t.lf.x, z: t.lf.z, r: 0, use: false, stay: false, why: 'hunt the ' + t.name, foe: t.uid } : null;
    }
    if (ob.kind === 'hold') {
      const b = site.props.find((p) => p.kind === 'beacon' && p.node === ob.node) || site.pads[ob.node];
      return b ? { x: b.x, z: b.z, r: K.HOLD_R, use: false, stay: true, why: 'hold the beacon', foe: null } : null;
    }
    let kinds = PROP_OF[ob.kind];
    if (!kinds) return null;
    if (ob.kind === 'salvage' && h.lf.carry) kinds = ['dock'];
    const props = site.props.filter((p) => kinds.includes(p.kind) && !spent(p));
    if (!props.length) return null;
    if (kinds[0] === 'dock') {
      const d = nearestOf(props, h);
      return { x: d.x, z: d.z, r: (d.r || K.HOLD_R * 0.4) * 0.6, use: false, stay: false, why: 'carry it to the dock', foe: null };
    }
    // pilots share the props out: in squad order each takes the nearest nobody has taken
    const taken = [];
    for (const a of m.heroes) {
      if (a.downed || !a.lf) continue;
      const free = props.filter((p) => !taken.includes(p.id));
      const p = nearestOf(free.length ? free : props, a);
      if (a === h) return { x: p.x, z: p.z, r: K.USE_R * 0.6, use: true, stay: false, why: 'work the ' + p.kind, foe: null };
      taken.push(p.id);
    }
    return null;
  }
  /**
   * Where the mission wants this pilot: { x, z, r, use, stay, why, foe } or null. The objective's own optional
   * hook answers when it has one (goal(m, h) -> { x, z, r, use, why }); else the site's props do. `use`: Interact
   * there. `stay`: a place to stand (no Interact). `foe`: the uid of a foe that is the goal.
   */
  function goalOf(m, h) {
    const ob = m.objective && typeof LF.objective === 'function' ? LF.objective(m.objective.kind) : null;
    if (ob && typeof ob.goal === 'function') {
      let gl = null;
      let ok = true;
      try {
        gl = ob.goal(m, h);
      } catch (err) {
        ok = false;
        LF.warn(m, 'bot: objective.goal threw: ' + ((err && err.message) || err));
      }
      if (ok) {
        if (!gl || !fin(gl.x) || !fin(gl.z)) return null;
        const use = !!gl.use;
        return {
          x: gl.x,
          z: gl.z,
          r: fin(gl.r) && gl.r > 0 ? gl.r : use ? K.USE_R * 0.6 : 0,
          use,
          stay: !use && fin(gl.r) && gl.r > 0 && gl.foe == null,
          why: typeof gl.why === 'string' && gl.why ? gl.why : 'the objective',
          foe: gl.foe != null ? gl.foe : null,
        };
      }
    }
    return fallbackGoal(m, h);
  }
  Bot.goal = goalOf;
  /**
   * The ground a pilot must stand on, before the wind, to be on a place it is asked to hold when the beat is
   * counted: the place itself, or in wind (which carries a body one space before the count) the part of it
   * that is still on it a space downwind. { x, z, r }.
   */
  function standOn(m, goal) {
    if (!goal.stay || !(m.place && m.place.weather === 'wind')) return goal;
    const w = m.lf.site.wind || { dx: (m.place.wind || 1) < 0 ? -1 : 1, dz: 0 };
    const s = Math.min(K.SPACE / 2, goal.r);
    return { x: goal.x - w.dx * s, z: goal.z - w.dz * s, r: Math.max(0, goal.r - s) };
  }

  /* ───────────────────────────── what the pilot sees ───────────────────────────── */
  const shieldOf = (u) => Math.max(st(u).Shield ? st(u).Shield.v || 0 : 0, u.kind === 'enemy' ? u.shield || 0 : 0);
  const seen = (e) => !st(e).Hidden || !!st(e).Located;
  const touch = (h) => K.MELEE + (st(h).Morph && st(h).Morph.reach ? K.SPACE : 0);
  const hazardProof = (u) => !!(st(u).HazardImmune || st(u).Hover || st(u).Weightless || st(u).Stasis);
  function sense(m, h, B) {
    const T = g.T;
    const L = m.lf;
    const S = { left: L.beatTicks - L.bt, jog: K.JOG / LF.HZ, planted: !!L.planted, range: L.site.fog ? K.FOG_RANGE : K.RANGE };
    S.ap = T.apValue(h);
    S.foes = [];
    S.gap = {};
    for (const e of m.enemies)
      if (e.alive && e.lf) {
        S.foes.push(e);
        S.gap[e.uid] = LF.gap(h, e);
      }
    S.foes.sort((a, b) => S.gap[a.uid] - S.gap[b.uid] || a.uid - b.uid);
    S.allies = m.heroes.filter((a) => a !== h && a.lf);
    // planted ground a blow will land on. A shot's line is not ground: the shot follows its target
    S.zones = [];
    if (L.planted)
      for (const z of L.zones) {
        if (!z.live) continue;
        const e = LF.unit(m, z.by);
        const I = e && e.intent;
        if (I && I.kind !== 'los') S.zones.push(z);
      }
    // shots that follow this pilot: in range, with a line, and not at a mound it raised this beat
    S.shots = [];
    if (!st(h).Hidden && !st(h).Stasis)
      for (const e of S.foes) {
        const I = e.intent;
        if (!I || I.kind !== 'los' || I.target !== h.uid || !(I.dmg > 0)) continue;
        if (B.covBeat === m.round && B.cov === e.uid) continue;
        if (S.gap[e.uid] > S.range || !LF.sees(m, e, h)) continue;
        S.shots.push(e);
      }
    S.blows = S.shots.map((e) => e.intent.dmg); // what will land on the pilot whatever it does now
    S.wet = LF.onHazard(m, h);
    S.hazard = S.wet && !hazardProof(h);
    S.goal = goalOf(m, h);
    return S;
  }
  const inZones = (zs, x, z, pad) => {
    for (const zn of zs) if (LF.inZone(zn, x, z, pad)) return true;
    return false;
  };
  /** Would a body standing at (x, z) be in a hazard? */
  function wetAt(m, x, z, yHint) {
    const s = m.lf.site;
    const flood = s.flood && (s.flood.max > 0 || (s.flood.sources || []).length);
    if (!flood && !s.scour.length) return false;
    const gy = LF.ground(m, x, z, yHint);
    if (flood && gy + K.WET < s.waterY) return true;
    for (const d of s.scour) if (hyp(x - d.x, z - d.z) <= d.r && gy < d.y + K.SCOUR_LIFT) return true;
    return false;
  }

  /* ───────────────────────────── 1. stay alive ───────────────────────────── */
  /**
   * The shortest way off planted ground: null when the pilot stands on none, { stuck: true } when there is no
   * way, else { x, z, dx, dz, s } (the place, the bearing, how far). Sixteen bearings are walked in small steps;
   * a foe's body in the way ends a bearing; a place off the ground the pilot is asked to hold (`keep`), or in a
   * hazard, counts as further.
   */
  function escape(m, h, S, keep) {
    const zs = S.zones;
    if (!zs.length) return null;
    const l = h.lf;
    const pad = l.r + TUNE.MARGIN;
    if (!inZones(zs, l.x, l.z, pad)) return null;
    const site = m.lf.site;
    let best = null;
    for (let i = 0; i < TUNE.EXIT_WAYS; i++) {
      const a = (i * 2 * Math.PI) / TUNE.EXIT_WAYS;
      const dx = Math.cos(a);
      const dz = Math.sin(a);
      for (let s = TUNE.EXIT_STEP; s <= TUNE.EXIT_MAX; s += TUNE.EXIT_STEP) {
        const x = l.x + dx * s;
        const z = l.z + dz * s;
        if (!LF.Site.inFence(site, x, z)) break;
        let hit = false;
        for (const e of S.foes) if (hyp(e.lf.x - x, e.lf.z - z) < e.lf.r + l.r) hit = true;
        if (hit) break;
        if (inZones(zs, x, z, pad)) continue;
        let cost = s;
        if (keep && hyp(x - keep.x, z - keep.z) > keep.r) cost += TUNE.LEAVE_GOAL;
        if (wetAt(m, x, z, l.y)) cost += TUNE.WET;
        if (!best || cost < best.cost - 1e-9) best = { x, z, dx, dz, s, cost };
        break;
      }
    }
    return best || { stuck: true };
  }
  /** The nearest place out of the hazard the pilot stands in: { x, z, s }, or null. */
  function dryPoint(m, h) {
    const site = m.lf.site;
    const l = h.lf;
    for (const d of site.scour) {
      const dd = hyp(l.x - d.x, l.z - d.z);
      if (dd > d.r) continue;
      const n = dd > 1e-6 ? norm(l.x - d.x, l.z - d.z) : { x: Math.cos(l.yaw), z: Math.sin(l.yaw) };
      const s = d.r - dd + l.r + TUNE.MARGIN;
      const p = LF.Site.clampFence(site, l.x + n.x * s, l.z + n.z * s);
      return { x: p.x, z: p.z, s };
    }
    // out of the flood: the nearest pad that is dry, one that stays dry through the next step first
    let best = null;
    for (const id of Object.keys(site.pads)) {
      const p = site.pads[id];
      if (p.kind === 'water' || p.kind === 'gap' || !(p.y > site.waterY + K.WET * 2)) continue;
      const s = hyp(p.x - l.x, p.z - l.z);
      const cost = s + (p.y > site.waterY + K.FLOOD_STEP ? 0 : 0.06);
      if (!best || cost < best.cost - 1e-12) best = { x: p.x, z: p.z, s, cost };
    }
    return best;
  }

  /* ───────────────────────────── 4. what a play is worth ───────────────────────────── */
  /** How much a foe matters beyond its vitality: what it means to do, what it is, how hurt it is. */
  function prio(m, e) {
    let v = 0;
    const I = e.intent;
    if (I && I.dmg > 0 && I.target != null) v += 0.25 * I.dmg;
    if (m.objective && m.objective.kind === 'kill' && m.objective.target === e.type) v += 2;
    if (e.type === 'spawner') v += 1.5;
    if (e.maxHp > 0) v += 1 - e.hp / e.maxHp;
    return v;
  }
  /** What the pilot's next strike of this kind gains from its own states and weapons. */
  function strikeBonus(h, kind) {
    const T = g.T;
    let v = 0;
    const emp = (st(h).Empower || []).find((x) => x.kind == null || x.kind === kind || (Array.isArray(x.kind) && x.kind.includes(kind)));
    if (emp) v += emp.v || 0;
    if (st(h).Morph) v += st(h).Morph.bonus || 0;
    if (kind !== 'area') v += T.weaponBonus(h, kind) || 0;
    if (st(h).Weak) v -= st(h).Weak.v || 0;
    return v;
  }
  const simOf = (e) => ({ hp: e.hp, sh: shieldOf(e), mark: st(e).Marked ? (st(e).Marked.next || 0) + (st(e).Marked.each || 0) : 0, dead: false });
  /** One blow on one foe, on a small copy of what matters (so a second effect of the same play sees the first). */
  function hit(m, h, e, sim, dmg, f, kind, P, E) {
    if (!e || sim.dead || st(e).Stasis) return 0;
    if (kind === 'los' && st(e).Hidden && !st(e).Located) return 0;
    const area = kind === 'area';
    const d = dmg + sim.mark + strikeBonus(h, kind);
    sim.mark = 0;
    const through = yes(f.pierce, P, E) || !!f.trueDmg || (area && e.type !== 'warden' && !e.boss && !(st(e).Shield && st(e).Shield.all));
    const eff = Math.max(0, d - (through ? 0 : sim.sh));
    if (eff <= 0) return 0;
    const done = Math.min(eff, sim.hp);
    sim.hp -= done;
    let v = done * TUNE.DMG + prio(m, e);
    if (sim.hp <= 0) {
      sim.dead = true;
      v += TUNE.KILL;
    }
    return v;
  }
  /** The blows that will land on an ally if nothing changes: the shots that follow them. */
  const shotsAt = (S, a) => S.foes.filter((e) => e.intent && e.intent.kind === 'los' && e.intent.target === a.uid && e.intent.dmg > 0).map((e) => e.intent.dmg);
  const condMet = (m, h, S, f, foe, sim, P, E) => {
    if (f.ifOnHazard && !S.wet) return false;
    if (f.ifE && E < f.ifE) return false;
    if (f.ifAnchored || f.ifAdjacent || f.ifFlanked || f.ifHpBelow != null) {
      if (!foe || (sim && sim.dead)) return false;
      if (f.ifAnchored && !g.T.isAnchored(foe)) return false;
      if (f.ifAdjacent && S.gap[foe.uid] > K.MELEE) return false;
      if (f.ifFlanked && !LF.flanked(m, foe)) return false;
      if (f.ifHpBelow != null && (sim ? sim.hp : foe.hp) >= num(f.ifHpBelow, P, E)) return false;
    }
    if (f.ifAir && !g.T.inAir(m, f.ifAir)) return false;
    return true;
  };
  /**
   * What a play would do right now, in points of about half a vitality: A = { def: { fx }, P, E, ap }, aimed
   * at a foe, a ground point or an ally. Each effect is read for its verb and its magnitude at the card's
   * levels; an effect with nobody to act on is worth nothing, and so is one whose verb is not built.
   */
  function worth(m, h, S, A, foe, pt, ally) {
    const T = g.T;
    const P = A.P;
    const E = A.E;
    const l = h.lf;
    let v = 0;
    const sim = foe ? simOf(foe) : null;
    const others = {}; // foes an area effect has already struck in this play
    const simFor = (e) => (e === foe ? sim : others[e.uid] || (others[e.uid] = simOf(e)));
    const standing = S.allies.filter((a) => !a.downed);
    for (const f of A.def.fx) {
      if (!LF.verb(f.v)) continue;
      const met = condMet(m, h, S, f, foe, sim, P, E);
      if (!met && f.elseVal == null) continue;
      const val = (key) => num(met ? f[key] : f.elseVal, P, E);
      const around = (r) => S.foes.filter((e) => S.gap[e.uid] <= r);
      const atPoint = (r) => (pt ? S.foes.filter((e) => hyp(e.lf.x - pt.x, e.lf.z - pt.z) <= r) : []);
      switch (f.v) {
        case 'strike': {
          const dmg = val('dmg');
          if (dmg <= 0) break;
          if (f.kind === 'area') for (const e of around(K.AREA)) v += hit(m, h, e, simFor(e), dmg, f, 'area', P, E);
          else if (f.kind === 'zone_all') for (const e of around(S.range)) v += hit(m, h, e, simFor(e), dmg, f, 'area', P, E);
          else if (f.kind === 'nodeArea') for (const e of atPoint(((f.radius != null ? num(f.radius, P, E) : 1) + 0.5) * K.SPACE)) v += hit(m, h, e, simFor(e), dmg, f, 'area', P, E);
          else if (f.nearest) {
            const e = S.foes.find((x) => S.gap[x.uid] <= S.range && seen(x));
            if (e) v += hit(m, h, e, simFor(e), dmg, f, f.kind, P, E);
          } else if (foe) v += hit(m, h, foe, sim, dmg, f, f.kind, P, E);
          break;
        }
        case 'execute':
          if (foe && !sim.dead && sim.hp <= num(f.threshold, P, E)) {
            v += sim.hp * TUNE.DMG + TUNE.KILL + prio(m, foe);
            sim.dead = true;
          }
          break;
        case 'stripShield':
          if (foe && sim.sh > 0) {
            const n = f.amount != null ? num(f.amount, P, E) : sim.sh;
            v += 0.5 * Math.min(n, sim.sh);
            sim.sh = Math.max(0, sim.sh - n);
          }
          break;
        case 'force': {
          const n = val('n');
          if (n <= 0) break;
          const list = f.area ? around((f.radius != null ? num(f.radius, P, E) : 1) * K.SPACE) : foe && !sim.dead ? [foe] : [];
          for (const e of list) if (!LF.unmoved(e)) v += 0.4 * n;
          break;
        }
        case 'weaken': {
          const n = num(f.val, P, E);
          if (n <= 0) break;
          const list = f.area === 'adj' ? around(K.MELEE) : f.area === 'radius' ? around(num(f.radius, P, E) * K.SPACE) : foe && !sim.dead ? [foe] : [];
          for (const e of list) {
            const I = e.intent;
            if (!I || !(I.dmg > 0) || st(e).Weak) continue;
            v += Math.min(n, I.dmg) * TUNE.DMG * (I.target != null ? 0.8 : 0.4);
          }
          break;
        }
        case 'anchor':
          if (f.who === 'self' || f.who === 'ally')
            v -= 2; // a pilot that cannot move cannot leave planted ground
          else if (foe && !sim.dead && !T.isAnchored(foe) && foe.speed > 0) {
            const I = foe.intent;
            // a foe that walks to its blow and has not planted yet: held short of its target, the blow finds nobody
            const t = I && I.target != null ? LF.unit(m, I.target) : null;
            v += !S.planted && I && I.dmg > 0 && I.kind !== 'los' && t && t.lf && LF.gap(foe, t) > K.MELEE * 1.5 ? I.dmg * 1.5 : 0.5;
          }
          break;
        case 'mark': {
          const list = f.area ? around(num(f.radius, P, E) * K.SPACE) : f.nearest ? S.foes.filter(seen).slice(0, 1) : foe && !sim.dead ? [foe] : [];
          const lasting = f.dur != null;
          const bonus = lasting ? num(f.n, P, E) : num(f.n, P, E) || 2;
          if (bonus <= 0) break;
          // a Mark is worth the strike that follows it: this pilot's, if it can still pay for one, else an ally's
          const follow = S.ap - A.ap >= 1 ? 1.2 : standing.length ? 0.5 : 0;
          for (const e of list) {
            const M = st(e).Marked;
            if (lasting ? M && M.each : M && M.next) continue;
            if (e.hp + shieldOf(e) <= (S.bigHit || 2)) continue; // it falls to a plain strike: strike it
            v += Math.min(bonus, e.hp) * TUNE.DMG * follow * (lasting ? 1.3 : 1);
          }
          break;
        }
        case 'heal': {
          const n = val('n');
          if (n <= 0) break;
          if (f.target === 'downedAdj') {
            if (S.allies.some((a) => a.downed && LF.gap(h, a) <= K.MELEE)) v += 12;
            break;
          }
          const list = f.party || f.target === 'ally' ? [h].concat(standing) : [h];
          for (const a of list) v += Math.min(n, a.maxHp - a.hp) * TUNE.HEAL;
          break;
        }
        case 'shield': {
          const amt = val('val');
          if (amt <= 0 || !S.planted) break; // defence waits for the plant, when what is coming is known
          const reach = f.allyRange != null ? num(f.allyRange, P, E) * K.SPACE : Infinity;
          const list = [h].concat(yes(f.party, P, E) || f.ally ? standing.filter((a) => LF.gap(h, a) <= reach) : []);
          for (const a of list) {
            const blows = a === h ? S.blows : shotsAt(S, a);
            const cur = a === h ? Math.max(shieldOf(a), st(a).Preempt ? st(a).Preempt.v || 0 : 0) : shieldOf(a);
            let kept = 0;
            if (f.next) kept = Math.min(amt, Math.max(0, Math.max(0, ...blows) - cur));
            else for (const b of blows) kept += Math.max(0, Math.min(b, amt) - Math.min(b, cur));
            v += kept * TUNE.DMG * (a === h ? 1 : 0.75);
          }
          break;
        }
        case 'thorns':
          // only a pilot who cannot get off planted ground stands to be struck in melee
          if (S.planted && S.stuck) v += num(f.val, P, E) * S.stuck * 1.5;
          break;
        case 'hidden': {
          // a shot cannot follow a pilot it cannot see; a Hidden that breaks on a step is no use to one who must step
          const dmg = S.shots.reduce((a, e) => a + e.intent.dmg, 0);
          if (S.planted && dmg > 0 && (yes(f.canMove, P, E) || !S.fleeing)) v += dmg * TUNE.DMG * 0.75;
          break;
        }
        case 'empower': {
          const n = num(f.val, P, E);
          if (n <= 0 || !S.foes.length || S.gap[S.foes[0].uid] > S.range) break;
          const many = num(f.uses, P, E) > 1 ? 1.5 : 1;
          if (f.target === 'ally' || yes(f.party, P, E)) {
            const list = ally ? [ally] : standing;
            v += n * 0.6 * many * list.length;
            if (yes(f.party, P, E) && S.ap - A.ap >= 1) v += n * 1.2;
          } else if (S.ap - A.ap >= 1 && !(st(h).Empower || []).length) v += n * 1.6 * many;
          break;
        }
        case 'reveal': {
          const r = ((f.radius != null ? num(f.radius, P, E) : 0) + 0.5 + T.boonSum(h, 'keen')) * K.SPACE;
          const cx = f.target && foe ? foe.lf.x : l.x;
          const cz = f.target && foe ? foe.lf.z : l.z;
          let n = 0;
          for (const e of S.foes) if (st(e).Hidden && !st(e).Located && hyp(e.lf.x - cx, e.lf.z - cz) <= r) n++;
          v += Math.min(2, n) * 3;
          const ob = m.objective;
          if (ob && ob.kind === 'find' && !ob.found && m.lf.site.props.some((p) => p.kind === 'cache' && !spent(p) && hyp(p.x - cx, p.z - cz) <= r)) v += 3;
          if (ob && ob.kind === 'survey' && m.lf.site.props.some((p) => p.kind === 'mark' && p.state && p.state.veiled && hyp(p.x - cx, p.z - cz) <= r)) v += 2;
          break;
        }
        case 'engine':
          if (!S.foes.length && !m.clock) break;
          if (f.kind === 'regen') v += Math.min(3, h.maxHp - h.hp) * 1;
          else if (f.kind === 'ap') v += 2.5;
          else v += 2;
          break;
        case 'wound': {
          const n = num(f.n, P, E);
          if (n <= 0) break;
          const list = f.area === 'nodeArea' ? atPoint(1.5 * K.SPACE) : foe && !sim.dead ? [foe] : [];
          for (const e of list) if (!(st(e).Wound && st(e).Wound.n >= n)) v += n * 1.6;
          break;
        }
        case 'field': {
          const r = ((f.radius != null ? num(f.radius, P, E) : 0) + 0.5) * K.SPACE;
          const c = f.remote != null && pt ? pt : l;
          for (const x of f.fx || []) {
            const n = num(x.n, P, E);
            if (x.kw === 'strike') v += S.foes.filter((e) => hyp(e.lf.x - c.x, e.lf.z - c.z) <= r).length * n * TUNE.DMG * 1.2;
            else if (x.kw === 'heal') for (const a of [h].concat(standing)) v += hyp(a.lf.x - c.x, a.lf.z - c.z) <= r ? Math.min(n, a.maxHp - a.hp) * TUNE.HEAL : 0;
            else if (x.kw === 'weaken') v += around(r).length * 0.8;
          }
          break;
        }
        case 'cleanse': {
          const list = yes(f.party, P, E) ? [h].concat(standing) : [h];
          for (const a of list) v += (st(a).Weak ? 2 : 0) + (st(a).Anchored && !a.anchoredPerm ? 2 : 0) + (st(a).Wound ? 2 : 0);
          break;
        }
        case 'rewind': {
          const dmg = S.blows.reduce((a, b) => a + b, 0);
          if (S.planted && dmg >= 3) v += Math.min(num(f.cap, P, E), dmg) * TUNE.HEAL;
          break;
        }
        case 'hazardImmune':
          // worth it when the beat will end with the pilot in a hazard it has no time to leave
          if (S.hazard && S.planted && S.noDry) v += T.RULES.HAZARD_DMG * TUNE.DMG;
          break;
        case 'haste': {
          const cooling = h.track.filter((t) => t.phase !== 'burnt').length;
          if (!f.clock && cooling >= 2) v += num(f.n, P, E) * Math.min(3, cooling) * 0.5;
          break;
        }
        case 'mint':
        case 'draw':
          // dice made when dice are short of what the objective or a Rally asks
          if (S.short && !f.target) v += num(f.n, P, E) * 1.5;
          break;
        default:
          break; // link, aim, guide, throw, interact, reroll, stasis, decoy, move, blink: never played for themselves
      }
    }
    return v;
  }
  Bot.worth = worth;

  /** Everything the pilot could pay for right now: trait faces, basics, gear abilities, vehicle cards. */
  function plays(m, h) {
    const T = g.T;
    const uid = h.uid;
    const riding = h.ride != null;
    const list = [];
    for (const cid of h.cards) {
      if (!T.inHand(h, cid)) continue;
      const card = T.CARD[cid];
      if (!card) continue;
      for (const fk of T.faceKeys(cid)) {
        const f = card[fk];
        if (!f || !Array.isArray(f.fx) || !T.faceAwake(h, cid, fk)) continue;
        if (riding && !T.isMountedFace(card, fk)) continue;
        const elt = f.elt || card.el;
        const eln = f.el || 0;
        if (!T.canPay(h, f.ap, elt, eln)) continue;
        list.push({ cmd: { t: 'face', uid, card: cid, face: fk }, def: f, name: f.n, P: T.heroP(h, cid), E: T.heroE(h, cid), ap: f.ap || 0, eln, cd: f.cd || 0 });
      }
    }
    if (riding) {
      const v = T.vehicleOf(m, h);
      const cards = v && T.vehicleDef(v) ? T.vehicleDef(v).cards : [];
      cards.forEach((vc, i) => {
        if ((vc.seat === 'driver' && v.driver !== uid) || (v.used || []).includes(vc.id)) return;
        if (!T.canPay(h, vc.ap, vc.el, vc.el ? 1 : 0)) return;
        list.push({ cmd: { t: 'vcard', uid, i }, def: vc, name: vc.n, P: 0, E: 0, ap: vc.ap || 0, eln: vc.el ? 1 : 0, cd: 0 });
      });
      return list;
    }
    const ap = T.apValue(h);
    for (const b of T.BASIC) {
      if (ap < b.ap || (b.el && !T.canPay(h, b.ap, b.el, 1))) continue;
      list.push({ cmd: { t: 'basic', uid, key: b.id }, def: b, name: b.n, P: 0, E: 0, ap: b.ap || 0, eln: b.el ? 1 : 0, cd: 0 });
    }
    (h.gear || []).forEach((gr, gi) => {
      const def = T.GEAR_BY[gr.id];
      if (!def) return;
      def.abilities.forEach((ab, ai) => {
        if (T.onGearCard(ab) || !T.canUseGear(m, h, gi, ai).ok) return; // one with a cooldown is a face of the gear's card, above
        list.push({ cmd: { t: 'gear', uid, gear: gi, i: ai }, def: ab, name: ab.n, P: 0, E: 0, ap: 0, eln: ab.omni || 0, cd: ab.cd || 0 });
      });
    });
    return list;
  }
  /** A play aimed every way that makes sense for its target flow: [{ v, cmd }]. */
  function aims(m, h, S, A) {
    const T = g.T;
    const def = A.def;
    const out = [];
    const add = (v, extra) => {
      if (v > 0) out.push({ v, cmd: extra ? Object.assign({}, A.cmd, extra) : A.cmd });
    };
    const at = (e) => ({ target: e.uid, tx: e.lf.x, tz: e.lf.z });
    const within = (reach, vis) => S.foes.filter((e) => S.gap[e.uid] <= reach && (!vis || seen(e)));
    const spaces = (n) => n * K.SPACE;
    switch (def.tgt || 'self') {
      case 'self':
      case 'party':
      case 'foe_adj_all':
      case 'foe_zone_all':
        add(worth(m, h, S, A, null, null, null));
        break;
      case 'foe_melee':
        for (const e of within(touch(h))) add(worth(m, h, S, A, e, null, null), at(e));
        break;
      case 'foe_r2':
      case 'foe_r3': {
        const rx = def.fx.find((x) => x.reach != null);
        const n = def.tgt === 'foe_r3' ? 3 : rx ? Math.max(2, num(rx.reach, A.P, A.E)) : 2;
        for (const e of within(spaces(n), true)) add(worth(m, h, S, A, e, null, null), at(e));
        break;
      }
      case 'foe_los':
        for (const e of within(S.range, true)) add(worth(m, h, S, A, e, null, null), at(e));
        break;
      case 'foe_any':
        for (const e of S.foes.filter(seen)) add(worth(m, h, S, A, e, null, null), at(e));
        break;
      case 'node_tele': {
        // a blink that ends beside a foe is a strike with a long reach; any other is a way to travel
        const tp = def.fx.find((x) => x.v === 'blink');
        if (!tp || tp.dest !== 'adjTarget') break;
        const n = num(tp.reach, A.P, A.E) + T.boonSum(h, 'blinkReach');
        for (const e of within(spaces(n), true)) add(worth(m, h, S, A, e, null, null), at(e));
        break;
      }
      case 'node_adj':
      case 'node_r2':
      case 'node_r3': {
        let n = def.tgt === 'node_r3' ? 3 : def.tgt === 'node_r2' ? 2 : 1;
        for (const x of def.fx) n = Math.max(n, x.remote != null ? num(x.remote, A.P, A.E) : 0, def.tgt === 'node_r2' && x.range != null ? num(x.range, A.P, A.E) : 0);
        for (const e of S.foes) if (LF.dist(h, e) <= spaces(n)) add(worth(m, h, S, A, null, { x: e.lf.x, z: e.lf.z }, null), { tx: e.lf.x, tz: e.lf.z });
        add(worth(m, h, S, A, null, { x: h.lf.x, z: h.lf.z }, null), { tx: h.lf.x, tz: h.lf.z });
        break;
      }
      case 'ally':
      case 'ally_adj':
        for (const a of S.allies) {
          if (a.downed || (def.tgt === 'ally_adj' && LF.gap(h, a) > K.MELEE)) continue;
          add(worth(m, h, S, A, null, null, a), { ally: a.uid });
        }
        break;
      default:
        break; // node_move, ally_move, ally_adj_move, ally_throw, foe_or_ally_adj: not played as a blow
    }
    return out;
  }
  /** The biggest single blow among what the pilot could play now (a Mark is for a foe that would survive it). */
  function bigHit(list) {
    let b = 0;
    for (const A of list) for (const f of A.def.fx) if (f.v === 'strike' && f.kind !== 'area' && LF.verb('strike')) b = Math.max(b, num(f.dmg, A.P, A.E));
    return b;
  }
  /**
   * The best play the pilot can make now and the sim would accept: { cmd, name, score }, or null. `budget` is
   * the AP it may spend (the rest is kept for an Interact or a Rally).
   */
  function bestPlay(m, h, S, budget) {
    const list = plays(m, h);
    if (!list.length) return null;
    S.bigHit = bigHit(list);
    const scored = [];
    for (const A of list) {
      if (A.ap > budget && A.ap > 0) continue;
      const cost = A.ap * TUNE.AP + A.eln * TUNE.EL + Math.max(0, A.cd - 1) * TUNE.CD;
      for (const a of aims(m, h, S, A)) if (a.v - cost >= TUNE.MIN) scored.push({ cmd: a.cmd, name: A.name, score: a.v - cost });
    }
    scored.sort((a, b) => b.score - a.score);
    for (let i = 0; i < scored.length && i < 4; i++) if (LF.can(m, scored[i].cmd).ok) return scored[i];
    return null;
  }
  Bot.plays = plays;

  /* ───────────────────────────── dice ───────────────────────────── */
  /** How many banked dice of an element no face in hand is waiting for. */
  function spare(h, el) {
    const T = g.T;
    let need = 0;
    for (const cid of h.cards) {
      const card = T.CARD[cid];
      if (!card || !T.inHand(h, cid)) continue;
      for (const fk of T.faceKeys(cid)) {
        const f = card[fk];
        if (f && T.isEthFace(fk) && T.faceAwake(h, cid, fk) && (f.elt || card.el) === el) need = Math.max(need, f.el || 0);
      }
    }
    return h.held.filter((x) => x === el).length - need;
  }
  /** Can the pilot pay an etherion of this element for the land without taking it from a face in hand? */
  const spareFor = (h, el) => spare(h, el) >= 1 || (!h.held.includes(el) && !(h.temp || []).includes(el) && g.T.omniCount(h) >= 2);
  /** Spare dice as 1 AP: two etherions nothing waits for, else a second Omni. A `channel` command, or null. */
  function asAP(m, h) {
    const T = g.T;
    const idle = [];
    const left = {};
    h.held.forEach((f, i) => {
      if (f === 'AP' || f === 'O') return;
      if (left[f] == null) left[f] = spare(h, f);
      if (left[f]-- > 0) idle.push(i);
    });
    let idx = idle.length >= 2 ? idle.slice(0, 2) : null;
    if (!idx && h.held.filter((f) => f === 'O').length >= 2) idx = [h.held.indexOf('O')];
    if (!idx) return null;
    const c = { t: 'channel', uid: h.uid, key: 'asAP', idx };
    return LF.can(m, c).ok ? c : null;
  }
  /**
   * Late in a beat: pick the element die for the next roll (as the tabletop's simulated players do,
   * T.autoRollPick, tried on a copy), then, while the pool is short, send a die nothing waits for back to it.
   */
  function dice(m, h, B) {
    const T = g.T;
    const uid = h.uid;
    if (B.beat !== m.round) {
      B.beat = m.round;
      const c = T.clone(Object.assign({}, h, { lf: null }));
      T.autoRollPick(m, c);
      const want = T.rollPickNow(c)[0];
      const have = T.rollPickNow(h)[0];
      if (want && want !== have && want !== 'plain') {
        const cmd = { t: 'pick', uid, el: want };
        if (LF.can(m, cmd).ok) return cmd;
      }
    }
    if (h.pool >= TUNE.POOL) return null;
    // an etherion no face in hand waits for (one Mass is kept for the land), then AP past eight
    const left = {};
    for (let i = 0; i < h.held.length; i++) {
      const f = h.held[i];
      if (f === 'AP' || f === 'O') continue;
      if (left[f] == null) left[f] = spare(h, f) - (f === 'M' ? 1 : 0);
      if (left[f]-- > 0) return { t: 'channel', uid, key: 'dump', i };
    }
    if (T.apValue(h) > 8) {
      const i = h.held.indexOf('AP');
      if (i >= 0) return { t: 'channel', uid, key: 'dump', i };
    }
    return null;
  }

  /* ───────────────────────────── the way there ───────────────────────────── */
  const NAV = new WeakMap(); // site -> which pad is joined to which: a pure function of the site, never state
  function navOf(site) {
    let n = NAV.get(site);
    if (!n) {
      n = {};
      const link = (a, b) => {
        (n[a] = n[a] || []).push(b);
        (n[b] = n[b] || []).push(a);
      };
      for (const e of site.edges || []) link(e[0], e[1]);
      for (const c of site.climbs || []) link(c.a, c.b);
      NAV.set(site, n);
    }
    return n;
  }
  const flooded = (site, p) => !!site.flood && site.flood.max > 0 && p.y + K.WET < site.waterY;
  /**
   * What a pad costs to cross, as a multiple of its length. A walker crosses anything, at a price; a vehicle
   * (`grounds`: the kinds of ground it drives over) crosses its own grounds only.
   */
  const padCost = (site, p, grounds) => {
    if (grounds) return grounds.includes(p.kind || 'open') ? 1 : Infinity;
    return p.kind === 'water' ? 4 : p.kind === 'gap' ? 5 : flooded(site, p) ? 2.5 : p.height ? 2 : 1;
  };
  /** Is the straight way between two points free of pools, trenches and flooded ground (or, for a vehicle, on its grounds)? */
  function clearWay(m, x0, z0, x1, z1, grounds) {
    const site = m.lf.site;
    const d = hyp(x1 - x0, z1 - z0);
    const n = Math.ceil(d / 0.02);
    const wet = !grounds && !!site.flood && site.flood.max > 0;
    for (let i = 1; i < n; i++) {
      const x = x0 + ((x1 - x0) * i) / n;
      const z = z0 + ((z1 - z0) * i) / n;
      const kind = LF.Site.kindAt(site, x, z);
      if (grounds ? !grounds.includes(kind) : kind === 'water' || kind === 'gap') return false;
      if (wet) {
        const p = site.pads[LF.Site.nearestPad(site, x, z)];
        if (p && flooded(site, p)) return false;
      }
    }
    return true;
  }
  /** The pads from a to b that cost least (Dijkstra over the site's walk and climb edges), or null when there is no way. */
  function padPath(site, a, b, grounds) {
    const nav = navOf(site);
    const dist = {};
    const prev = {};
    const done = {};
    dist[a] = 0;
    for (;;) {
      let u = null;
      for (const k of Object.keys(dist)) if (!done[k] && (u == null || dist[k] < dist[u])) u = k;
      if (u == null) return null;
      if (String(u) === String(b)) break;
      done[u] = true;
      const pu = site.pads[u];
      for (const v of nav[u] || []) {
        const pv = site.pads[v];
        if (!pv || done[v]) continue;
        const c = padCost(site, pv, grounds);
        if (c === Infinity) continue;
        const d = dist[u] + hyp(pv.x - pu.x, pv.z - pu.z) * c;
        if (dist[v] == null || d < dist[v]) ((dist[v] = d), (prev[v] = u));
      }
    }
    const path = [b];
    for (let k = b; String(k) !== String(a); ) {
      k = prev[k];
      if (k == null) return null;
      path.unshift(k);
    }
    return path;
  }
  /**
   * Where to head now to get from `from` to (x, z): straight there when the way is clean, else the furthest pad
   * of the cheapest way that a straight line reaches cleanly. null when a vehicle has no way there at all.
   */
  function waypoint(m, from, x, z, grounds) {
    const site = m.lf.site;
    if (hyp(x - from.x, z - from.z) < 0.03 || clearWay(m, from.x, from.z, x, z, grounds)) return { x, z };
    const a = LF.Site.nearestPad(site, from.x, from.z);
    const b = LF.Site.nearestPad(site, x, z);
    if (a == null || b == null || String(a) === String(b)) return { x, z };
    const path = padPath(site, a, b, grounds);
    if (!path) return grounds ? null : { x, z };
    for (let i = path.length - 1; i >= 1; i--) {
      const p = site.pads[path[i]];
      if (i === 1 || clearWay(m, from.x, from.z, p.x, p.z, grounds)) return { x: p.x, z: p.z };
    }
    return { x, z };
  }

  /**
   * Set the pilot's wish toward `dest` ({ x, z, stop }), or stop it. A wish is sent only when it changes. The
   * pilot does not walk onto planted ground it stands clear of, and steps round whatever it is stuck against.
   */
  function steer(m, h, B, S, dest, out, fleeing) {
    const l = h.lf;
    const send = (x, z) => {
      if (Math.abs(x - l.vx) > 0.02 || Math.abs(z - l.vz) > 0.02) out.push({ t: h.ride != null ? 'drive' : 'move', uid: h.uid, x, z });
    };
    // stuck? it meant to move at its last look, and has not
    const meant = hyp(l.vx, l.vz) > 0.05;
    const moved = hyp(l.x - B.px, l.z - B.pz);
    B.still = meant && moved < 0.0003 && !l.act ? B.still + 1 : 0;
    B.px = l.x;
    B.pz = l.z;
    if (B.still >= TUNE.STUCK) {
      B.side = rng(m)() < 0.5 ? 1 : -1;
      B.sideT = m.lf.tick + TUNE.SIDE_TICKS;
      B.still = 0;
    }
    if (B.side && m.lf.tick >= B.sideT) B.side = 0;
    if (!dest) return send(0, 0);
    const d = hyp(dest.x - l.x, dest.z - l.z) - (dest.stop || 0);
    if (d <= TUNE.ARRIVE) return send(0, 0);
    const wp = fleeing ? dest : waypoint(m, l, dest.x, dest.z, null);
    let n = norm(wp.x - l.x, wp.z - l.z);
    if (!n.l) return send(0, 0);
    if (B.side) {
      const a = B.side * 1.3;
      n = { x: n.x * Math.cos(a) - n.z * Math.sin(a), z: n.x * Math.sin(a) + n.z * Math.cos(a) };
    }
    // not onto planted ground it stands clear of
    if (!fleeing && S.zones.length) {
      const pad = l.r + TUNE.MARGIN;
      if (inZones(S.zones, l.x + n.x * 0.012, l.z + n.z * 0.012, pad) && !inZones(S.zones, l.x, l.z, pad)) return send(0, 0);
    }
    const pace = d < 0.01 ? Math.max(0.35, d / 0.01) : 1;
    send(n.x * pace, n.z * pace);
  }

  /* ───────────────────────────── 5. the land ───────────────────────────── */
  /** A Raise the pilot should cast now (a `shape` command), or null. The bot casts nothing else, so it never digs. */
  function shapeLand(m, h, B, S, goal, atGoal) {
    if (!LF.Shaper || typeof LF.Shaper.cast !== 'function' || h.ride != null) return null;
    if (m.lf.tick - B.cast < TUNE.CAST_GAP || !spareFor(h, 'M')) return null;
    const l = h.lf;
    const site = m.lf.site;
    const raise = (x, z, why, extra) => {
      const c = { t: 'shape', uid: h.uid, cast: 'raise', tx: x, tz: z };
      if (!LF.can(m, c).ok) return null;
      B.cast = m.lf.tick;
      B.why = why;
      if (extra) extra();
      return c;
    };
    // cover: a mound between the pilot and a shooter with a line on it, once the shooter has planted
    if (S.planted && S.left >= TUNE.COVER_TICKS && S.shots.length) {
      const e = S.shots.slice().sort((a, b) => b.intent.dmg - a.intent.dmg || a.uid - b.uid)[0];
      const cur = Math.max(shieldOf(h), st(h).Preempt ? st(h).Preempt.v || 0 : 0);
      const n = norm(e.lf.x - l.x, e.lf.z - l.z);
      if (e.intent.dmg > cur && n.l > TUNE.COVER_OUT * 2) {
        const c = raise(l.x + n.x * TUNE.COVER_OUT, l.z + n.z * TUNE.COVER_OUT, 'raise cover', () => ((B.cov = e.uid), (B.covBeat = m.round)));
        if (c) return c;
      }
    }
    const here = atGoal && goal && (goal.use || goal.stay);
    // an island: the flood is a step from its feet, and its work is here
    const hs = m.hazardSpread;
    if (here && hs && !hs.dormant && site.flood && site.flood.max > 0 && l.y - l.airY < site.waterY + K.FLOOD_STEP - K.WET && S.left >= TUNE.COVER_TICKS && !hazardProof(h)) {
      const c = raise(l.x, l.z, 'raise an island');
      if (c) return c;
    }
    // a windbreak: the wind would carry it off its work, and there is no standing upwind of it instead
    const small = here && (goal.use || goal.r < K.SPACE * 0.75);
    if (small && site.wind && m.place && m.place.weather === 'wind' && S.left >= TUNE.COVER_TICKS && !st(h).Shield && !LF.unmoved(h) && !LF.sheltered(m, h, site.wind)) {
      const c = raise(l.x - site.wind.dx * 0.03, l.z - site.wind.dz * 0.03, 'raise a windbreak');
      if (c) return c;
    }
    // a step: the objective is above, close, and the ground ahead is a climb
    if (goal && !atGoal) {
      const n = norm(goal.x - l.x, goal.z - l.z);
      if (n.l > 0.012 && n.l < 0.08) {
        const up = LF.ground(m, goal.x, goal.z, null) - l.y;
        const ahead = (LF.ground(m, l.x + n.x * 0.008, l.z + n.z * 0.008, l.y) - l.y) / 0.008;
        if (up > TUNE.STEP_UP && ahead > K.SLOPE_MAX * 0.7) {
          const c = raise(l.x, l.z, 'raise a step');
          if (c) return c;
        }
      }
    }
    return null;
  }

  /* ───────────────────────────── 6. a vehicle ───────────────────────────── */
  /** A pilot in a seat: play what a rider may, drive to the goal, get out at it (or when the way is shut). */
  function aboard(m, h, B, S) {
    const T = g.T;
    const out = [];
    const uid = h.uid;
    const l = h.lf;
    const v = T.vehicleOf(m, h);
    if (!v || !v.lf) return out;
    const goal = S.goal;
    const driver = v.driver === uid;
    const p = bestPlay(m, h, S, S.ap - 1); // one AP is always kept for the door
    if (p) {
      out.push(p.cmd);
      B.why = p.name;
    }
    const halt = () => {
      if (driver && (Math.abs(l.vx) > 0.02 || Math.abs(l.vz) > 0.02)) out.push({ t: 'drive', uid, x: 0, z: 0 });
    };
    if (!goal) {
      halt();
      return out;
    }
    const d = hyp(goal.x - v.lf.x, goal.z - v.lf.z);
    const near = l.r + (goal.use ? K.USE_R * 0.8 : Math.max(goal.r * 0.6, K.MELEE));
    const def = T.vehicleDef(v);
    const wp = driver ? waypoint(m, v.lf, goal.x, goal.z, def ? def.ground : null) : null;
    // the way is shut (the ground, a body, the fence), not merely unpaid for; or this vehicle has no way there
    const shut = driver && typeof v.lf.why === 'string' && v.lf.why !== '' && !/AP|distance/.test(v.lf.why);
    B.still = shut ? B.still + 1 : 0;
    const walk = driver && (!wp || B.still >= TUNE.STUCK);
    if (d <= near || walk) {
      const c = { t: 'leave', uid, tx: goal.x, tz: goal.z };
      if (LF.can(m, c).ok) {
        if (walk) B.afoot = m.lf.tick + 3 * m.lf.beatTicks;
        B.still = 0;
        halt();
        out.push(c);
        B.why = 'out: ' + goal.why;
        return out;
      }
      if (d <= near || !wp) {
        halt();
        return out;
      }
    }
    if (driver) {
      const n = norm(wp.x - v.lf.x, wp.z - v.lf.z);
      if (Math.abs(n.x - l.vx) > 0.02 || Math.abs(n.z - l.vz) > 0.02) {
        const c = { t: 'drive', uid, x: n.x, z: n.z };
        if (LF.can(m, c).ok) out.push(c);
      }
      if (!p) B.why = 'drive: ' + goal.why;
    }
    return out;
  }
  /** A vehicle worth walking to and boarding: not wrecked, a free seat, close by, and with a way to the goal. */
  function rideNear(m, h, goal) {
    const T = g.T;
    const V = LF.Vehicles;
    let best = null;
    let bd = 1.5 * K.SPACE;
    for (const v of m.vehicles || []) {
      if (!v.lf || (V.wrecked && V.wrecked(v))) continue;
      const def = T.VEHICLE_BY[v.type];
      if (!def || T.ridersOf(m, v).length >= def.seats) continue;
      const d = hyp(v.lf.x - h.lf.x, v.lf.z - h.lf.z);
      if (d < bd && waypoint(m, v.lf, goal.x, goal.z, def.ground)) ((best = v), (bd = d));
    }
    return best;
  }

  /* ───────────────────────────── one look ───────────────────────────── */
  /** The foe to walk at: close, dangerous, within reach of the ground the pilot is tied to. */
  function pickPrey(m, h, S, goal, tether) {
    let best = null;
    let bs = -Infinity;
    for (const e of S.foes) {
      if (goal && tether != null && hyp(e.lf.x - goal.x, e.lf.z - goal.z) > tether + K.MELEE + e.lf.r + h.lf.r) continue;
      let s = prio(m, e) - S.gap[e.uid] / K.SPACE;
      if (e.intent && e.intent.kind === 'los') s += 1.5; // a shooter never comes to the pilot
      if (goal && goal.foe === e.uid) s += 4;
      if (s > bs) ((best = e), (bs = s));
    }
    return best;
  }
  function think(m, h, B, S) {
    const T = g.T;
    const l = h.lf;
    const uid = h.uid;
    const out = [];
    const act = l.act;
    if (h.rested || (act && (act.k === 'dash' || act.k === 'shoved'))) return out; // carried: nothing to decide until it ends
    if (h.ride != null) return LF.Vehicles ? aboard(m, h, B, S) : out;
    const goal = S.goal;
    const dGoal = goal ? hyp(goal.x - l.x, goal.z - l.z) : Infinity;
    const atGoal = !!goal && dGoal <= goal.r;
    const home = goal && goal.stay ? standOn(m, goal) : null; // the ground to be on when the beat is counted
    const channel = act && act.k === 'channel' ? act.n - act.t : 0;
    let dest = null; // where to stand: { x, z, stop }
    let run = false; // worth a Dash
    let reserve = 0; // AP kept for an Interact or a Rally
    let fleeing = false;
    B.why = '';

    // 1. stay alive: off planted ground, by the shortest way
    const esc = escape(m, h, S, home);
    if (esc) {
      const zoneDmg = () => {
        const pad = l.r + TUNE.MARGIN;
        for (const z of S.zones) {
          if (!LF.inZone(z, l.x, l.z, pad)) continue;
          const e = LF.unit(m, z.by);
          if (e && e.intent && e.intent.dmg > 0) S.blows.push(e.intent.dmg);
        }
        S.stuck = S.blows.length - S.shots.length;
      };
      const need = esc.stuck || T.isAnchored(h) ? Infinity : (esc.s / S.jog) * TUNE.SLOW + TUNE.THINK;
      if (need === Infinity) zoneDmg();
      else if (channel && channel + need <= S.left) {
        B.why = 'finish, then step clear';
        return out;
      } else {
        fleeing = true;
        dest = { x: esc.x, z: esc.z, stop: 0 };
        B.why = 'step clear';
        if (need > S.left) {
          const c = { t: 'dash', uid, x: esc.dx, z: esc.dz };
          if (LF.can(m, c).ok) {
            out.push(c);
            B.why = 'dash clear';
            return out;
          }
          if (esc.s / S.jog > S.left) zoneDmg(); // it will not make it: take the blow as well as it can
        }
      }
    }
    S.fleeing = fleeing;
    // ... and not in a hazard when the beat ends: it bites at the downbeat only, so work goes on until then
    if (!fleeing && S.hazard) {
      const dry = dryPoint(m, h);
      const need = dry ? (dry.s / S.jog) * TUNE.SLOW + 2 * TUNE.THINK : Infinity;
      S.noDry = need > S.left;
      const working = atGoal && (goal.use || goal.stay);
      const leavesHold = working && home && dry && hyp(dry.x - home.x, dry.z - home.z) > home.r;
      if (dry && !channel && !S.noDry && !(leavesHold && h.hp > 9) && (!working || S.left <= need + 2 * TUNE.THINK)) {
        dest = { x: dry.x, z: dry.z, stop: 0 };
        fleeing = !working || S.left <= need + 2 * TUNE.THINK;
        B.why = 'out of the hazard';
      }
    }

    // 2. a downed ally: Rally when beside them; else the nearest standing pilot goes
    const fallen = S.allies.filter((a) => a.downed);
    if (fallen.length) {
      const c = { t: 'rally', uid };
      if (LF.can(m, c).ok) {
        out.push(c);
        B.why = 'rally';
        return out;
      }
      const a = nearestOf(fallen, h);
      const da = LF.dist(h, a);
      const nearer = m.heroes.some((o) => o !== h && !o.downed && o.lf && (LF.dist(o, a) < da - 1e-9 || (Math.abs(LF.dist(o, a) - da) <= 1e-9 && o.uid < uid)));
      if (!nearer) {
        reserve = T.RULES.RALLY_AP;
        S.short = S.ap < reserve;
        if (LF.gap(h, a) <= K.MELEE && S.short) {
          const c2 = asAP(m, h);
          if (c2) {
            out.push(c2);
            B.why = 'dice to AP, for a Rally';
            return out;
          }
        }
        if (!dest) {
          dest = { x: a.lf.x, z: a.lf.z, stop: l.r + a.lf.r + K.MELEE * 0.4 };
          run = true;
          B.why = 'to ' + a.name;
        }
      }
    }

    // 3. the objective: Interact at the goal
    if (goal && goal.use) {
      if (dGoal <= 3 * K.SPACE) reserve = Math.max(reserve, T.RULES.INTERACT_AP);
      if (atGoal && !fleeing && !channel) {
        const c = { t: 'interact', uid };
        const can = LF.can(m, c);
        if (can.ok) {
          out.push(c);
          B.why = goal.why;
          return out;
        }
        if (/AP/.test(can.why || '')) {
          S.short = true;
          const c2 = S.left > K.INTERACT_TICKS + 2 * TUNE.THINK ? asAP(m, h) : null;
          if (c2) {
            out.push(c2);
            B.why = 'dice to AP, for the objective';
            return out;
          }
        } else if (!dest && dGoal > TUNE.ARRIVE) dest = { x: goal.x, z: goal.z, stop: 0 }; // nearer still
      }
    }

    // where to stand: at the work; else at a foe within reach of the ground it is tied to; else at the goal
    if (!dest && !channel) {
      if (goal && goal.use) {
        if (!atGoal) {
          dest = { x: goal.x, z: goal.z, stop: goal.r * 0.5 };
          run = true;
          B.why = goal.why;
        }
      } else {
        // a place one pilot can hold: the first standing pilot stays in it, the others may go after a foe
        let tether = null;
        if (home) {
          const first = m.heroes.find((a) => !a.downed && a.lf);
          tether = first === h ? home.r * 0.85 : Math.max(home.r * 0.85, TUNE.ROAM);
        }
        const prey = pickPrey(m, h, S, home || goal, tether);
        if (prey) {
          const stop = l.r + prey.lf.r + K.MELEE * 0.45;
          let x = prey.lf.x;
          let z = prey.lf.z;
          let s = stop;
          if (home) {
            // the place beside the foe, brought back inside the tether
            const n = norm(l.x - x, l.z - z);
            x += n.x * stop;
            z += n.z * stop;
            const off = hyp(x - home.x, z - home.z);
            if (off > tether) ((x = home.x + ((x - home.x) * tether) / off), (z = home.z + ((z - home.z) * tether) / off));
            s = 0;
          }
          dest = { x, z, stop: s };
          run = !!(goal && goal.foe === prey.uid);
          B.why = 'at the ' + prey.name;
        } else if (goal) {
          const to = home || goal;
          if (hyp(to.x - l.x, to.z - l.z) > Math.max(to.r * 0.5, TUNE.ARRIVE)) {
            dest = { x: to.x, z: to.z, stop: to.r * 0.4 };
            run = dGoal > goal.r;
            B.why = goal.why;
          }
        }
      }
    }

    // a vehicle beside the pilot, when the goal is far
    if (LF.Vehicles && goal && !fleeing && !channel && (m.vehicles || []).length && m.lf.tick >= B.afoot && dGoal > TUNE.RIDE_FROM) {
      const v = rideNear(m, h, goal);
      if (v) {
        const c = { t: 'board', uid, vid: v.uid };
        if (S.ap >= 2 && LF.can(m, c).ok) {
          out.push(c);
          B.why = 'board';
          return out;
        }
        if (S.ap >= 2) dest = { x: v.lf.x, z: v.lf.z, stop: l.r + K.MELEE * 0.5 };
      }
    }

    // 5 (first, when a shot is coming and the shooter has planted): cover. 4. one play. 5. the land. Then the dice.
    const budget = S.ap - reserve;
    let c = S.planted && S.shots.length ? shapeLand(m, h, B, S, goal, atGoal) : null;
    if (!c) {
      const p = bestPlay(m, h, S, budget);
      if (p) {
        c = p.cmd;
        B.why = p.name;
      }
    }
    if (!c && !channel) c = shapeLand(m, h, B, S, goal, atGoal);
    if (!c && dest && !channel) {
      // spare AP is a Dash toward where it is going: always on a clock or for a rescue, else when the bank is full
      const far = hyp(dest.x - l.x, dest.z - l.z) - (dest.stop || 0);
      const close = S.foes.length && S.gap[S.foes[0].uid] <= 2 * K.SPACE ? TUNE.KEEP : 0;
      const want = fleeing ? false : (run && (m.clock || reserve || !goal || goal.foe != null) && budget >= 1 + close) || budget >= TUNE.BANK;
      if (want && far > K.DASH_LEN * 0.9) {
        const wp = waypoint(m, l, dest.x, dest.z, null);
        const n = norm(wp.x - l.x, wp.z - l.z);
        const d = { t: 'dash', uid, x: n.x, z: n.z };
        if (n.l && LF.can(m, d).ok) c = d;
      }
    }
    if (!c && m.lf.bt >= TUNE.LATE * m.lf.beatTicks) c = dice(m, h, B);
    if (c) out.push(c);
    if (c && c.t === 'dash') return out;
    if (!channel) steer(m, h, B, S, dest, out, fleeing);
    return out;
  }

  /**
   * The commands this pilot issues this tick: usually none (it looks every TUNE.THINK ticks), else at most one
   * act and one change of its move wish. Call it once a tick for each pilot it flies, before LF.step, and hand
   * what it returns to LF.step. It writes only its own memory (h.lf.bot); everything else it changes, it
   * changes through the commands it returns.
   */
  Bot.cmds = function (m, uid) {
    if (!m || !m.lf || m.over || !Array.isArray(m.heroes)) return [];
    const h = m.heroes.find((x) => x.uid === uid);
    if (!h || !h.lf) return [];
    const B = mem(m, h);
    if (m.lf.tick < B.at) return [];
    B.at = m.lf.tick + TUNE.THINK;
    if (h.downed) {
      B.why = 'down';
      return [];
    }
    return think(m, h, B, sense(m, h, B));
  };
  /** The commands of every pilot the player does not fly (opts.all: of every pilot), in squad order. */
  Bot.all = function (m, opts) {
    const out = [];
    if (!m || !m.lf || m.over) return out;
    const all = !!(opts && opts.all);
    for (const h of m.heroes) {
      if (!all && h.uid === m.lf.flown) continue;
      for (const c of Bot.cmds(m, h.uid)) out.push(c);
    }
    return out;
  };
  /** What a pilot's autopilot is doing, in a few words ('' when it has not looked yet). */
  Bot.why = function (m, uid) {
    const h = m && m.heroes ? m.heroes.find((x) => x.uid === uid) : null;
    return h && h.lf && h.lf.bot ? h.lf.bot.why : '';
  };
})(typeof window !== 'undefined' ? window : global);
