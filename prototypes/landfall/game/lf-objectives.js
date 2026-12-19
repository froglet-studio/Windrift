/* Landfall — objectives. Global LF.

   Every kind the engine deals out: 'hold' (the Swarm's beacon), 'kill' (an elite, the Heart), 'vault' (seals
   on a ledge, and a lever that drops a real ramp), 'find' (the hidden cache), 'valve' (the Cascade),
   'salvage' (crates carried to the near edge), 'survey' (marks, and the Crossing's signal posts); and 'free'
   (the Proving Ground, which nothing ends). Each says where it wants a pilot (goal), which the autopilot reads.

   An objective is what the mission asks, on the land. Its state is the engine's own m.objective (plain data:
   add to it what the land needs). The core calls it at fixed points of the tick:

     LF.objective('kind', {
       setup(m)                    once, when the mission is sited
       tick(m)                     every tick, after bodies have moved (sightings, docks, things walked onto)
       downbeat(m)                 at the round end, where the engine counts a hold (after Wounds, before the clock)
       interact(m, h, prop) -> bool   a pilot's Interact channel has completed on this prop: do the work and
                                   return true (the core then takes the cost), or false if there was nothing to do
       check(m)                    every tick, last: set m.won or m.lost; T.checkEnd turns that into m.over
       hud(m) -> [lines]           what the HUD shows, most important first
       // optional:
       usable(m, h, prop) -> bool  may this pilot work this prop now? (default: any prop but a burrow)
       cost(m, h, prop) -> { ap, elt, eln }   what the Interact costs (default: T.RULES.INTERACT_AP)
       down(m, h)                  a pilot has just gone down (LF.hurt calls it)
       reveal(m, x, z, r, by)      a reveal swept this ground (LF.reveal calls it)
     })

   Props are the site's (m.lf.site.props: { id: 'kind:node', kind, node, x, z, y, state }); `state` is the
   objective's to change. No DOM, no Math.random, nothing stored outside m. */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const K = LF.K;

  /** The site's prop of this kind (on this node, if given). */
  const prop = (m, kind, node) =>
    m.lf.site.props.find((p) => p.kind === kind && (node == null || p.node === node)) || null;

  /* hold: a pilot standing within K.HOLD_R of the beacon at the downbeat counts the beat. */
  const beacon = (m) => prop(m, 'beacon', m.objective.node) || m.lf.site.pads[m.objective.node];
  const holders = (m) => {
    const b = beacon(m);
    return b ? g.T.liveHeroes(m).filter((h) => Math.hypot(h.lf.x - b.x, h.lf.z - b.z) <= K.HOLD_R + h.lf.r) : [];
  };
  LF.objective('hold', {
    setup(m) {
      const b = prop(m, 'beacon', m.objective.node);
      if (b) b.state = 'idle';
    },
    tick() {},
    downbeat(m) {
      const ob = m.objective;
      const b = prop(m, 'beacon', ob.node);
      if (!holders(m).length) {
        g.T.say(m, 'No pilot near the beacon: the beat does not count.', 'sys');
        return;
      }
      ob.held++;
      g.T.say(m, `The beacon holds (${ob.held}/${ob.need}).`, 'sys');
      if (b) {
        b.state = 'held';
        LF.emit(m, { t: 'prop', id: b.id, state: b.state, n: ob.held });
      }
      if (ob.held >= ob.need) {
        m.won = true;
        g.T.say(m, 'The Terminal logs the way through. Held!', 'sys');
      }
    },
    interact: () => false,
    usable: () => false,
    check() {},
    hud(m) {
      const ob = m.objective;
      return [
        `Hold the beacon: ${ob.held}/${ob.need}`,
        holders(m).length ? 'A pilot is at the beacon.' : 'No pilot at the beacon.',
      ];
    },
  });

  /* kill: the mission is won when no foe of the target type stands. */
  LF.objective('kill', {
    setup() {},
    tick() {},
    downbeat() {},
    interact: () => false,
    usable: () => false,
    check(m) {
      if (!g.T.liveEnemies(m).some((e) => e.type === m.objective.target)) m.won = true;
    },
    hud(m) {
      const t = g.T.liveEnemies(m).find((e) => e.type === m.objective.target);
      return [
        m.objective.text || 'Destroy the target',
        t ? `${t.name}: ${t.hp}/${t.maxHp}${t.shield ? ' (Shield ' + t.shield + ')' : ''}` : 'Destroyed.',
      ];
    },
  });

  /* free: nothing to win and nothing to lose. A pilot who goes down gets up again at once. */
  LF.objective('free', {
    setup() {},
    tick() {},
    downbeat() {},
    interact: () => false,
    usable: () => false,
    check() {},
    down(m, h) {
      h.downed = false;
      h.hp = g.T.RULES.RALLY_HP;
      g.T.say(m, `${h.name} gets back up (${h.hp}).`, 'sys');
      g.T.fx(m, { t: 'revive', ent: h.uid });
    },
    hud: (m) => [m.objective.text || 'The Proving Ground: nothing to win, nothing to lose.'],
  });

  /* ───────────────────────────── shared by the props' objectives ───────────────────────────── */
  const T = () => g.T;
  const hyp = Math.hypot;
  const props = (m, kind) => m.lf.site.props.filter((p) => p.kind === kind);
  const near = (h, p) => hyp(h.lf.x - p.x, h.lf.z - p.z);
  const says = (m, p) => LF.emit(m, { t: 'prop', id: p.id, state: p.state });
  /** Pilots share props out: in squad order each takes the nearest nobody has taken. */
  function share(m, h, list) {
    if (!list.length) return null;
    const taken = [];
    for (const a of m.heroes) {
      if (a.downed || !a.lf) continue;
      const free = list.filter((p) => !taken.includes(p.id));
      const p = (free.length ? free : list).slice().sort((x, y) => near(a, x) - near(a, y))[0];
      if (a === h) return p;
      taken.push(p.id);
    }
    return null;
  }
  const work = (p, why) => (p ? { x: p.x, z: p.z, r: K.USE_R * 0.6, use: true, why } : null);
  /** On top of a ledge prop: the body stands at most a ledge's height below it. */
  const upOn = (h, p) => h.lf.y - h.lf.airY >= p.y - K.LEDGE_H;
  const quiet = { setup() {}, tick() {}, downbeat() {}, check() {} };

  /* vault: break every seal on the ledge (Interact up there), or crank the lever leverNeed times first and a ramp
     rises along the climb to the ledge (the site's recorded ramp line), so anyone walks up. Slopes never block:
     a pilot can also climb, blink, be thrown or raise their own ground to it. */
  function ramp(m) {
    const ob = m.objective;
    const site = m.lf.site;
    // the climb up to the ledge; if it starts on another height pad (a ledge on a ledge), the climb up to that
    // one too, and so on down to the ground
    const lines = [];
    const seen = [ob.node];
    for (let at = ob.node, k = 0; at != null && k < 4; k++) {
      const c = (site.climbs || []).find((q) => (q.a === at || q.b === at) && !seen.includes(q.a === at ? q.b : q.a));
      if (!c) break;
      lines.push(c);
      const next = c.a === at ? c.b : c.a;
      seen.push(next);
      at = site.pads[next] && site.pads[next].height ? next : null;
    }
    for (const c of lines) {
      const n = Math.max(2, Math.ceil(c.len / 0.012));
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const x = c.from.x + (c.to.x - c.from.x) * t;
        const z = c.from.z + (c.to.z - c.from.z) * t;
        const y = c.from.y + (c.to.y - c.from.y) * t;
        if (LF.ground(m, x, z, y) >= y - 0.002) continue; // already that high
        LF.castLand(m, { cast: 'raise', x, z, y, r: 0.022, p: 0.85 });
      }
    }
    return lines.length > 0;
  }
  LF.objective(
    'vault',
    Object.assign({}, quiet, {
      usable(m, h, p) {
        const ob = m.objective;
        if (p.kind === 'lever') return ob.leverDone < ob.leverNeed;
        return p.kind === 'vault' && ob.done < (ob.need || 1) && upOn(h, p);
      },
      interact(m, h, p) {
        const ob = m.objective;
        if (p.kind === 'lever') {
          if (ob.leverDone >= ob.leverNeed) return false;
          ob.leverDone++;
          p.state.n = ob.leverDone;
          T().say(m, `${h.name} cranks the winch (${ob.leverDone}/${ob.leverNeed}).`, 'sys');
          if (ob.leverDone >= ob.leverNeed) {
            p.state.done = true;
            ramp(m);
            T().say(m, 'A ramp rises to the ledge: anyone can walk up now.', 'sys');
            T().fx(m, { t: 'ramp' });
          }
          says(m, p);
          return true;
        }
        if (p.kind !== 'vault' || !upOn(h, p)) return false;
        ob.done = (ob.done || 0) + 1;
        p.state.n = ob.done;
        T().say(m, `${h.name} breaks a seal (${ob.done}/${ob.need || 1}).`, 'sys');
        if (ob.done >= (ob.need || 1)) {
          p.state.done = true;
          m.won = true;
          T().say(m, 'The vault opens.', 'sys');
        }
        says(m, p);
        return true;
      },
      goal(m, h) {
        const ob = m.objective;
        const v = props(m, 'vault')[0];
        const lever = props(m, 'lever')[0];
        // the first pilot goes for the seals; the others crank the lever until the ramp is down
        const first = m.heroes.find((a) => !a.downed && a.lf) === h;
        if (!first && lever && ob.leverDone < ob.leverNeed) return work(lever, 'crank the lever');
        return work(v, 'break the seals');
      },
      hud(m) {
        const ob = m.objective;
        return [
          { label: 'Seals broken', have: ob.done || 0, need: ob.need || 1 },
          { label: 'Lever cranked (raises a ramp)', have: ob.leverDone, need: ob.leverNeed },
        ];
      },
    }),
  );

  /* find: three caches, one real. Sight a cache (stand within K.SIGHT of it, or sweep it with a reveal) or search
     it on foot (an Interact: a decoy is shown up for what it is); then dig the real one out (need Interacts). */
  function sight(m, p) {
    const ob = m.objective;
    if (p.state.searched) return;
    p.state.searched = true;
    if (p.state.real) {
      ob.found = true;
      if (m.stats.foundRound == null) m.stats.foundRound = m.round;
      T().say(m, 'The real cache is found.', 'sys');
    } else T().say(m, 'A decoy cache: nothing but sand.', 'sys');
    says(m, p);
  }
  LF.objective(
    'find',
    Object.assign({}, quiet, {
      tick(m) {
        for (const h of T().liveHeroes(m))
          if (h.lf) for (const p of props(m, 'cache')) if (!p.state.searched && near(h, p) <= K.SIGHT) sight(m, p);
      },
      reveal(m, x, z, r) {
        for (const p of props(m, 'cache')) if (hyp(p.x - x, p.z - z) <= r) sight(m, p);
      },
      usable: (m, h, p) => p.kind === 'cache' && !(p.state.searched && !p.state.real),
      interact(m, h, p) {
        const ob = m.objective;
        if (p.kind !== 'cache') return false;
        sight(m, p);
        if (!p.state.real) return true;
        ob.done = (ob.done || 0) + 1;
        p.state.n = ob.done;
        T().say(m, `${h.name} digs at the cache (${ob.done}/${ob.need || 1}).`, 'sys');
        if (ob.done >= (ob.need || 1)) {
          ob.extracted = true;
          p.state.done = true;
          m.won = true;
          T().say(m, 'The cache is out.', 'sys');
        }
        says(m, p);
        return true;
      },
      goal(m, h) {
        const real = props(m, 'cache').find((p) => p.state.real && p.state.searched);
        if (real) return work(real, 'dig out the cache');
        return work(
          share(
            m,
            h,
            props(m, 'cache').filter((p) => !p.state.searched),
          ),
          'search a cache',
        );
      },
      hud(m) {
        const ob = m.objective;
        return [
          { label: ob.found ? 'The real cache is found' : 'Find the real cache', done: !!ob.found },
          { label: 'Dug out', have: ob.done || 0, need: ob.need || 1 },
        ];
      },
    }),
  );

  /* valve: channel the valve need times before the flood takes the site. */
  LF.objective(
    'valve',
    Object.assign({}, quiet, {
      usable: (m, h, p) => p.kind === 'valve' && m.objective.done < m.objective.need,
      interact(m, h, p) {
        const ob = m.objective;
        if (p.kind !== 'valve' || ob.done >= ob.need) return false;
        ob.done++;
        p.state.n = ob.done;
        T().say(m, `${h.name} channels the valve (${ob.done}/${ob.need}).`, 'sys');
        if (ob.done >= ob.need) {
          p.state.done = true;
          m.won = true;
          T().say(m, 'The flood stops.', 'sys');
          if (m.lf.site.flood) m.lf.site.flood.on = false;
        }
        says(m, p);
        return true;
      },
      goal: (m) => work(props(m, 'valve')[0], 'channel the valve'),
      hud: (m) => [{ label: 'Valve channelled', have: m.objective.done, need: m.objective.need }],
    }),
  );

  /* salvage: pick a crate up (an Interact beside it; one at a time), carry it, and it is delivered the moment its
     carrier stands in a dock (the near edge). A pilot who goes down drops it where they fell. h.lf.carry is the
     crate's prop id; the engine's h.carrying is not used. */
  const crateOf = (m, h) => (h.lf && h.lf.carry ? m.lf.site.props.find((p) => p.id === h.lf.carry) || null : null);
  LF.objective(
    'salvage',
    Object.assign({}, quiet, {
      tick(m) {
        const ob = m.objective;
        if (m.won) return;
        for (const h of T().liveHeroes(m)) {
          const c = crateOf(m, h);
          if (!c || h.ride != null) continue;
          const dock = props(m, 'dock').find((d) => near(h, d) <= (d.r || K.HOLD_R) + h.lf.r);
          if (!dock) continue;
          delete h.lf.carry;
          c.state.taken = false;
          c.state.gone = true;
          ob.done++;
          T().say(m, `${h.name} sets a crate down safe (${ob.done}/${ob.need}).`, 'sys');
          says(m, c);
          if (ob.done >= ob.need) {
            m.won = true;
            T().say(m, 'The salvage is out.', 'sys');
          }
        }
      },
      usable: (m, h, p) => p.kind === 'crate' && !h.lf.carry && !p.state.taken && !p.state.gone,
      interact(m, h, p) {
        if (p.kind !== 'crate' || h.lf.carry || p.state.taken || p.state.gone) return false;
        h.lf.carry = p.id;
        p.state.taken = true;
        T().say(m, `${h.name} shoulders a crate.`, 'sys');
        says(m, p);
        return true;
      },
      down(m, h) {
        const c = crateOf(m, h);
        if (!c) return;
        delete h.lf.carry;
        c.state.taken = false;
        c.x = h.lf.x;
        c.z = h.lf.z;
        c.y = LF.ground(m, h.lf.x, h.lf.z, h.lf.y);
        T().say(m, `${h.name} drops the crate.`, 'sys');
        says(m, c);
      },
      goal(m, h) {
        if (h.lf.carry) {
          const d = props(m, 'dock').sort((a, b) => near(h, a) - near(h, b))[0];
          return d ? { x: d.x, z: d.z, r: (d.r || K.HOLD_R) * 0.6, use: false, why: 'carry it to the dock' } : null;
        }
        const carried = m.heroes.filter((a) => a.lf && a.lf.carry).map((a) => a.lf.carry);
        return work(
          share(
            m,
            h,
            props(m, 'crate').filter((p) => !p.state.taken && !p.state.gone && !carried.includes(p.id)),
          ),
          'pick up a crate',
        );
      },
      hud: (m) => [
        { label: 'Crates brought in (of ' + m.objective.total + ')', have: m.objective.done, need: m.objective.need },
      ],
    }),
  );

  /* survey: tag need of the marks, standing on one: 2 AP, or a die of the mark's element (Omni pays). A veiled
     mark must be sighted first: from within K.SIGHT, or by a reveal. The Crossing's signal posts are marks. */
  function unveil(m, p) {
    if (!p.state.veiled) return;
    p.state.veiled = false;
    T().say(m, 'A veiled mark is sighted.', 'sys');
    says(m, p);
  }
  LF.objective(
    'survey',
    Object.assign({}, quiet, {
      tick(m) {
        for (const h of T().liveHeroes(m))
          if (h.lf) for (const p of props(m, 'mark')) if (p.state.veiled && near(h, p) <= K.SIGHT) unveil(m, p);
      },
      reveal(m, x, z, r) {
        for (const p of props(m, 'mark')) if (p.state.veiled && hyp(p.x - x, p.z - z) <= r) unveil(m, p);
      },
      usable: (m, h, p) =>
        p.kind === 'mark' && !p.state.veiled && !p.state.tagged && m.objective.done < m.objective.need,
      cost(m, h, p) {
        // the engine's T.markPay: AP first, else a die of the mark's element
        if (T().apValue(h) >= T().RULES.INTERACT_AP) return { ap: T().RULES.INTERACT_AP };
        return p.state.el ? { ap: 0, elt: p.state.el, eln: 1 } : { ap: T().RULES.INTERACT_AP };
      },
      interact(m, h, p) {
        const ob = m.objective;
        if (p.kind !== 'mark' || p.state.veiled || p.state.tagged) return false;
        p.state.tagged = true;
        ob.done++;
        T().say(
          m,
          `${h.name} ${m.archetype === 'crossing' ? 'lights a signal post' : 'tags a survey mark'} (${ob.done}/${ob.need}).`,
          'sys',
        );
        if (ob.done >= ob.need) {
          m.won = true;
          T().say(
            m,
            m.archetype === 'crossing' ? 'The signal line is lit.' : 'The survey is done before nightfall.',
            'sys',
          );
        }
        says(m, p);
        return true;
      },
      goal(m, h) {
        const open = props(m, 'mark').filter((p) => !p.state.tagged);
        const seen = open.filter((p) => !p.state.veiled);
        return work(share(m, h, seen.length ? seen : open), seen.length ? 'tag a mark' : 'sight a veiled mark');
      },
      hud(m) {
        const ob = m.objective;
        return [
          {
            label: (m.archetype === 'crossing' ? 'Signal posts lit' : 'Marks tagged') + ' (of ' + ob.total + ')',
            have: ob.done,
            need: ob.need,
          },
        ];
      },
    }),
  );
})(typeof window !== 'undefined' ? window : global);
