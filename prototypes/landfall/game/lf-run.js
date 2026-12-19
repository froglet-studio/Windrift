/* ============================================================================
   TUMULT: LANDFALL — lf-run.js (sim)
   LF.Run: the driver around the real run layer (docs/engine-run-api.md).

   A screen never calls a T.* run function: it calls LF.Run and reads the plain "view" objects it returns.
   Every string that comes from the engine goes through LF.Run.text first, so a round reads "beat", a hero
   "pilot", and a line written for a pair is phrased for the squad that is really flying.

     start(opts) -> run                      squad, route, wind; the Tide Map is open
     phase(run)  -> map | garage | briefing | mission | reward | haven | event | summary
     map, choices, preview, choose           the route
     garage, pickVehicle, setOut             vehicles before a Crossing
     briefing, beginMission, endMission      one mission, in and out (the mission itself is not played here)
     reward, takeTrait, skipTrait            after a mission
     squad, pilot, upgrade, swapIn           points, the kit and the reserve, the dice
     haven, rest, repair, buyGear, sellGear  havens
     event, resolveEvent, eventTake ...      events
     finish                                  leave a reward, a haven or an event
     summary                                 how it ended
     serialize, deserialize                  the save
     skirmish, proving                       one mission of any kind; the Proving Ground
     fake                                    a faked mission result, for the checks and the placeholder screen

   What Landfall adds to the run is one plain key, run.lf = { v, mode, flown, brief, path, evWho }:
     mode   'run' | 'skirmish' | 'proving'
     flown  the seat the player flies (an event's cost lands there)
     brief  { type, tier } while a mission stop is chosen but not begun (the briefing), else null
     path   the stops the squad chose, in order (a row jumped by a shortcut is marked done by the engine, but
            it was never visited: the map and the summary tell the two apart by this list)
     evWho  the seat that took the event being read, so its result can name the pilot

   No DOM, no clock, no Math.random(). Loads in Node after game/tumult-engine.js.
   ========================================================================== */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const E = () => g.T; // the engine, read when called: this file may be loaded before it in a check

  /* ───────────────────────────── words ───────────────────────────── */
  const NUM = ['no', 'one', 'two', 'three', 'four', 'five'];
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const same = (from, to) => (from.charAt(0) === from.charAt(0).toUpperCase() ? cap(to) : to);
  /* words after which "round" is a count of time, not "around" */
  const COUNTED = /^(this|every|each|the|a|per|next|last|one|that|of|at|in|as|same|whole|first|second|\d+)$/i;

  /**
   * An engine string in Landfall's words. `who` is the run, a squad size, or nothing (a pair).
   * A round is a beat; a hero is a pilot; a node is a space; lines written for two pilots follow the squad.
   */
  function text(s, who) {
    if (s == null) return '';
    s = String(s);
    let n = typeof who === 'number' ? who : who && who.heroes ? who.heroes.length : 2;
    n = Math.max(1, Math.min(5, n | 0 || 2));
    const many = NUM[n];

    // lines the engine wrote for a pair
    s = s.replace(/\bSquad of two\b/g, 'Squad of ' + many);
    s = s.replace(/\bTwo pilots registered\b/g, n === 1 ? 'One pilot registered' : cap(many) + ' pilots registered');
    s = s.replace(/\bBoth pilots standing\b/g, n === 1 ? 'Pilot standing' : n === 2 ? 'Both pilots standing' : 'All ' + many + ' pilots standing');
    s = s.replace(/, both come away sharper \(\+2 UP each\)/g, n === 1 ? ' and comes away sharper (+2 UP)' : n === 2 ? ', both come away sharper (+2 UP each)' : ', all ' + many + ' come away sharper (+2 UP each)');
    s = s.replace(/\bTwo pilots can split up, and foes here\b/g, n === 1 ? 'Foes here' : cap(many) + ' pilots can split up, and foes here');
    s = s.replace(/\bEach player has brought a vehicle\b/g, n === 1 ? 'Your pilot has brought a vehicle' : 'Each pilot has brought a vehicle');
    s = s.replace(/\bRespec a hero\b/g, n === 1 ? 'Take back your pilot’s upgrade points' : 'Take back one pilot’s upgrade points');
    if (n === 1) {
      s = s.replace(/\bOne hero\b/g, 'Your pilot').replace(/\bone hero\b/g, 'your pilot').replace(/\bA hero could\b/g, 'Your pilot could');
    }
    // fixed blurbs that do not follow the numbers of the mission (engine-run-api.md 3.4)
    s = s.replace(/\bTwo channels at the valve stop it\./g, 'Channels at the valve stop it.');
    s = s.replace(/Elites reward a boon — if you leave standing\./g, 'It pays 1 more upgrade point and 4 more omnicrystals, if you leave standing.');
    s = s.replace(/\bspawn-nodes\b/g, 'spawn points');
    // the tabletop's shorthand for omnicrystals and upgrade points, spelled out
    s = s.replace(/\b1 ◇/g, '1 omnicrystal').replace(/(\d) ?◇/g, '$1 omnicrystals').replace(/◇/g, 'omnicrystals');
    s = s.replace(/\bEvery UP returns\b/g, 'Every upgrade point returns');
    s = s.replace(/\b(?:hp|HP)\b/g, 'vitality');
    // the board is a site on the land
    s = s.replace(/\b(the|whole) board\b/g, '$1 site');
    s = s.replace(/\b1 UP\b/g, '1 upgrade point').replace(/(\d) UP\b/g, '$1 upgrade points');

    // "round" meaning circular or around, not a count of time: a round is a beat only after a word that counts
    // one ("this round", "each round", "at round end", "3 rounds"); "all the way round" and "a trail round" are not
    s = s.replace(/\b(a|the) round (threshing|floor|table|hill|pool|tower|stone|hut|pit)\b/gi, '$1 circular $2');
    s = s.replace(/\b(way|head|tail|trail) round\b/gi, '$1 around');
    s = s.replace(/([A-Za-z0-9’']+)(\s+)round\b(?!-)/g, (all, prev, sp) => (COUNTED.test(prev) ? all : prev + sp + 'around'));
    // a round is a beat
    s = s.replace(/\bROUNDS\b/g, 'BEATS').replace(/\bROUND\b/g, 'BEAT');
    s = s.replace(/\b([Rr])ounds\b/g, (all, r) => same(r, 'beats'));
    s = s.replace(/\b([Rr])ound\b/g, (all, r) => same(r, 'beat'));
    // every pilot's turn is the beat
    s = s.replace(/\buntil your next turn\b/gi, (all) => same(all, 'until the next beat'));
    s = s.replace(/\bas your turn begins\b/gi, (all) => same(all, 'as each beat begins'));
    s = s.replace(/\byour next turn\b/gi, (all) => same(all, 'the next beat'));
    s = s.replace(/\b(this|next|each|every|their|per|its)(\s+)turn\b(?!-)/gi, '$1$2beat');
    s = s.replace(/\b(\d+|two|three|four|their)(\s+)turns\b/gi, '$1$2beats');
    // pilots, squads, clades, spaces
    s = s.replace(/\b([Hh])eroes\b/g, (all, h) => same(h, 'pilots'));
    s = s.replace(/\b([Hh])ero\b/g, (all, h) => same(h, 'pilot'));
    s = s.replace(/\b(the|all|your|whole) party\b/gi, '$1 squad');
    s = s.replace(/\bParty strikes\b/g, 'The squad strikes').replace(/\bparty (strikes?|members?)\b/g, 'squad $1');
    // the foes act at the downbeat; a foe is never an "enemy"
    s = s.replace(/\bthrough the next enemy phase\b/g, 'through the next downbeat').replace(/\benemy phase\b/g, 'downbeat');
    s = s.replace(/\b([Ee])nemies\b/g, (all, c) => same(c, 'foes')).replace(/\b([Ee])nemy\b/g, (all, c) => same(c, 'foe'));
    s = s.replace(/\bat the start of their beats\b/g, 'at the start of each beat');
    s = s.replace(/\b([Bb])loodlines\b/g, (all, b) => same(b, 'clades'));
    s = s.replace(/\b([Bb])loodline\b/g, (all, b) => same(b, 'clade'));
    s = s.replace(/\btheir species\b/g, 'their clades').replace(/\bspecies\b/g, 'clade');
    s = s.replace(/\bheight nodes\b/g, 'high ground');
    s = s.replace(/\b([Nn])odes\b/g, (all, c) => same(c, 'spaces'));
    s = s.replace(/\b([Nn])ode\b(?! of the Heart)/g, (all, c) => same(c, 'space'));
    // one of a thing is one
    s = s.replace(/(^|[^\d.])1 (extra )?(beat|space|column)s\b/g, '$11 $2$3');
    return s;
  }

  /* The word a player reads for each kind of stop, and one line of what it asks. */
  const STOPS = {
    swarm: { word: 'Swarm', line: 'Hold a beacon while foes pour in.' },
    vault: { word: 'Vault', line: 'Break the seals on a ledge before the water reaches it.' },
    hidden: { word: 'The Sought', line: 'Find the real cache and dig it out.' },
    cascade: { word: 'Cascade', line: 'Channel the valve before the flood covers the site.' },
    salvage: { word: 'Salvage', line: 'Carry crates back to the near edge ahead of the water.' },
    survey: { word: 'Survey', line: 'Tag survey marks across the site before night.' },
    crossing: { word: 'Crossing', line: 'Light signal posts across wide country. Each pilot brings a pocket vehicle.' },
    elite: { word: 'Elite', line: 'Destroy an elite foe and its escort.' },
    boss: { word: 'The Heart', line: 'The end of the route.' },
    haven: { word: 'Haven', line: 'Rest once, repair, and buy gear.' },
    event: { word: 'Event', line: 'A choice on the road.' },
    proving: { word: 'Proving Ground', line: 'No clock and no objective: walk, drive, dig and fight.' },
  };
  const ARCHETYPES = ['swarm', 'vault', 'hidden', 'cascade', 'salvage', 'survey', 'crossing', 'elite', 'boss'];
  const ORDINARY = ['swarm', 'vault', 'hidden', 'cascade', 'salvage', 'survey'];
  const TIDE_ID = { rising: 'rising', steady: 'rising', flood: 'flood', gale: 'flood' };
  const PLAY_NOW = ['cavitt', 'ossa'];
  const isMission = (type) => type === 'proving' || !!E().MISSIONS[type];

  /* ───────────────────────────── the squad ───────────────────────────── */
  function squadIds(squad) {
    const T = E();
    const ids = squad == null || squad === 'playnow' ? PLAY_NOW.slice() : [].concat(squad);
    const out = [];
    ids.forEach((id) => {
      const pb = typeof id === 'number' ? T.PREBUILTS[id] : T.PREBUILTS.find((p) => p.id === id);
      if (pb && !out.includes(pb.id)) out.push(pb.id);
    });
    if (!out.length) throw new Error('LF.Run: a squad needs 1 to 3 of the pre-made pilots: ' + T.PREBUILTS.map((p) => p.id).join(', '));
    return out.slice(0, 3);
  }
  const newLf = (modeName, brief, path) => ({ v: 1, mode: modeName, flown: 0, brief: brief || null, path: path || [], evWho: null });
  const lf = (run) => run.lf || (run.lf = newLf('run'));
  /** The stops the squad has chosen, in order. A save from before the list was kept has none: every done stop then. */
  function pathOf(run) {
    const l = run.lf;
    if (l && Array.isArray(l.path)) return l.path;
    return Object.keys(run.map.all)
      .map((id) => run.map.all[id])
      .filter((nd) => nd.done || nd.id === run.nodeId)
      .sort((a, b) => a.row - b.row)
      .map((nd) => nd.id);
  }
  const pilotAt = (run, i) => (Number.isInteger(i) && i >= 0 && i < run.heroes.length ? run.heroes[i] : null);

  /** A run in the draft: the squad made, awake, at one seat with one purse (one player flies every pilot). */
  function draft(seed, squad, tide, route) {
    const T = E();
    const ids = squadIds(squad);
    const run = T.newRun(seed == null ? 1 : seed >>> 0);
    run.tide = TIDE_ID[tide] || 'rising';
    run.party = T.newParty(1);
    run.party.owner = ids.map(() => 0);
    T.setLength(run, route === 'short' ? 'short' : 'full');
    ids.forEach((id) => {
      const h = T.heroFromPrebuilt(run, T.PREBUILTS.find((p) => p.id === id));
      T.awaken(h); // two Ethereal faces awake, at least
      run.heroes.push(h);
    });
    return run;
  }

  /**
   * A new expedition. opts: { squad: 'playnow' | [ids of T.PREBUILTS, 1 to 3], seed, route: 'full' | 'short',
   * tide: 'rising' (Steady wind) | 'flood' (Gale) }. The seed is the caller's: this file reads no clock.
   */
  function start(opts) {
    opts = opts || {};
    const T = E();
    const run = draft(opts.seed, opts.squad, opts.tide, opts.route);
    T.startMap(run);
    run.lf = newLf('run');
    ensureCrossing(run);
    return run;
  }

  /* ───────────────────────────── the route ───────────────────────────── */
  /** Every stop that can still be reached from where the squad is. */
  function reachable(run) {
    const seen = {};
    const todo = [];
    const cur = run.nodeId != null ? run.map.all[run.nodeId] : null;
    if (phase(run) === 'map') run.available.forEach((id) => todo.push(id));
    else if (cur) todo.push(cur.id);
    else run.map.rows[0].forEach((id) => todo.push(id));
    while (todo.length) {
      const id = todo.pop();
      if (seen[id]) continue;
      seen[id] = true;
      run.map.all[id].next.forEach((x) => todo.push(x));
    }
    return seen;
  }
  /**
   * Every run's map holds a Crossing the route can reach. If the generated map has none, one ordinary mission
   * stop of the middle rows becomes one: the row nearest the middle first, then the lowest column. Returns the
   * id of the stop that was changed, or null when the map already had a Crossing.
   */
  function ensureCrossing(run) {
    const all = run.map.all;
    const seen = reachable(run);
    if (Object.keys(seen).some((id) => all[id].type === 'crossing')) return null;
    const rows = run.map.rows;
    const mid = (rows.length - 1) / 2;
    const order = [];
    for (let r = 1; r < rows.length - 1; r++) order.push(r);
    order.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid) || a - b);
    for (const r of order) {
      const ids = rows[r].slice().sort((a, b) => all[a].col - all[b].col);
      for (const id of ids) {
        if (!seen[id] || all[id].done || !ORDINARY.includes(all[id].type)) continue;
        all[id].type = 'crossing';
        lf(run).madeCrossing = +id;
        return +id;
      }
    }
    return null;
  }

  function phase(run) {
    if (!run) return 'none';
    if (run.over || run.phase === 'summary') return 'summary';
    if (run.mission) return 'mission';
    if (run.lf && run.lf.brief) return 'briefing';
    if (run.garage) return 'garage'; // a skirmish's garage too, where the engine's own phase never says so
    return run.phase;
  }
  const mode = (run) => (run && run.lf && run.lf.mode) || 'run';

  function placeView(spec) {
    const T = E();
    const page = T.PAGE_BY[spec.page] || null;
    const pl = spec.place || { gravity: 'normal', g: 1, weather: 'calm', wind: 0 };
    const band = T.GRAVITY.find((b) => b.id === pl.gravity) || { name: 'Gravity', text: '' };
    const sky = T.WEATHER[pl.weather] || { name: 'Calm', text: '' };
    return {
      page: spec.page || null,
      name: page ? page.name : '',
      blurb: page ? text(page.blurb) : '',
      ground: page ? page.ground : null,
      big: !!(page && page.big),
      gravity: pl.gravity,
      g: pl.g,
      gravityName: pl.gravity === 'normal' || band.name === 'Gravity' ? 'Normal gravity' : band.name,
      gravityText: text(band.text),
      weather: pl.weather,
      weatherName: sky.name,
      weatherText: text(sky.text),
      wind: pl.wind || 0,
      windText: pl.weather !== 'wind' ? '' : pl.wind > 0 ? 'It blows east, toward the far edge.' : 'It blows west, toward where you arrive.',
    };
  }
  function foeList(run, spec, type, tier) {
    const T = E();
    const count = {};
    const order = [];
    spec.enemies.forEach((e) => {
      if (!count[e.type]) order.push(e.type);
      count[e.type] = (count[e.type] || 0) + 1;
    });
    const ex = T.expeditionOf(run);
    return order.map((k) => {
      const d = T.ENEMIES[k];
      return {
        type: k,
        n: count[k],
        name: type === 'boss' && k === 'heart' && ex ? ex.threatDef.foe : d.name,
        hp: Math.round((T.foeHp(d.hp[Math.max(0, Math.min(2, tier - 1))]) * (spec.foeHp || 100)) / 100),
        role: d.role || '',
        elite: !!d.elite,
        boss: !!d.boss,
      };
    });
  }
  /** A mission spec as the briefing a player reads. Every string is already in Landfall's words. */
  function specView(run, spec, type, tier, extra) {
    const T = E();
    const n = run.heroes.length;
    const stop = STOPS[type] || { word: type, line: '' };
    const v = {
      kind: 'mission',
      type,
      word: stop.word,
      line: stop.line,
      tier,
      title: spec.title,
      blurb: text(spec.blurb, n),
      goal: spec.objective.kind,
      objective: text(spec.objective.text, n),
      fight: spec.objective.kind === 'kill',
      clock: spec.clock ? { value: spec.clock.value, label: text(spec.clock.label, n) } : null,
      bonus: (spec.bonus || []).map((b) => ({ id: b.id, text: text(b.text, n), achieved: b.achieved == null ? null : !!b.achieved })),
      place: placeView(spec),
      foes: foeList(run, spec, type, tier),
      spawns: (spec.spawns || []).map((s) => {
        const kinds = [];
        s.pool.forEach((k) => !kinds.includes(T.ENEMIES[k].name) && kinds.push(T.ENEMIES[k].name));
        return {
          every: s.every || 1,
          from: s.startRound || 1,
          max: s.max,
          kinds,
          text: `More arrive from beat ${s.startRound || 1}, ${(s.every || 1) === 1 ? 'every beat' : 'every ' + (s.every || 1) + ' beats'}, up to ${s.max} at once: ${kinds.join(', ')}.`,
        };
      }),
      elite: type === 'elite',
      boss: type === 'boss',
      proving: type === 'proving',
      vehicles: null,
      scale: { foeHp: spec.foeHp || 100, foeLv: spec.foeLv || 0 },
    };
    if (spec.vehicles) {
      // a vehicle with none of its own ground on this site is left behind (a Diver where there is no water)
      const kinds = {};
      Object.keys(spec.board.nodes).forEach((id) => (kinds[spec.board.nodes[id].terrain || 'open'] = true));
      v.vehicles = spec.vehicles.map((id, i) => ({ pilot: run.heroes[i] ? run.heroes[i].name : '', id, name: T.VEHICLE_BY[id].name, usable: T.VEHICLE_BY[id].ground.some((k) => kinds[k]) }));
    }
    if (spec.park) v.park = spec.park.map((id) => ({ id, name: T.VEHICLE_BY[id].name }));
    return Object.assign(v, extra || {});
  }
  /** What a stop holds, before it is chosen (T.previewStop): a briefing for a mission, a line for the rest. */
  function preview(run, nodeId) {
    const T = E();
    const node = run.map.all[nodeId];
    const pv = T.previewStop(run, nodeId);
    if (!T.MISSIONS[pv.type]) {
      const stop = STOPS[pv.type] || { word: pv.type, line: '' };
      return { kind: pv.type, type: pv.type, word: stop.word, line: stop.line, tier: node.tier, id: +nodeId };
    }
    const { spec } = T.missionSpec(run, pv.type, node.tier, null, nodeId);
    return specView(run, spec, pv.type, node.tier, { id: +nodeId, becameElite: !!pv.elite });
  }
  /** The Tide Map as rows of stops with their links, legs and where the squad is. */
  function map(run) {
    const T = E();
    const seen = reachable(run);
    const open = phase(run) === 'map' ? run.available.slice() : [];
    const ex = T.expeditionOf(run);
    const path = pathOf(run);
    const rows = run.map.rows.map((ids, r) =>
      ids.map((id) => {
        const nd = run.map.all[id];
        const owed = run.nextElite && ORDINARY.includes(nd.type) && open.includes(id);
        const type = owed ? 'elite' : nd.type;
        const page = nd.page && isMission(nd.type) ? T.PAGE_BY[nd.page] : null;
        return {
          id: nd.id,
          row: r,
          col: nd.col,
          type,
          word: (STOPS[type] || { word: type }).word,
          tier: nd.tier,
          // done is a stop the squad played; a row jumped by a shortcut is marked done by the engine, never visited
          done: !!nd.done && path.includes(nd.id),
          skipped: !!nd.done && !path.includes(nd.id),
          current: run.nodeId === nd.id,
          open: open.includes(nd.id),
          reachable: !!seen[nd.id],
          next: nd.next.slice(),
          g: nd.g == null ? null : nd.g,
          place: page && !(T.MISSIONS[type] && T.MISSIONS[type].big) ? page.name : '',
        };
      }),
    );
    const links = [];
    Object.keys(run.map.all).forEach((id) => {
      const nd = run.map.all[id];
      nd.next.forEach((to) => links.push({ from: nd.id, to, live: (nd.done || run.nodeId === nd.id || !!seen[nd.id]) && !!seen[to], walked: path.indexOf(nd.id) >= 0 && path[path.indexOf(nd.id) + 1] === to }));
    });
    const legs = [];
    run.map.rows.forEach((ids, r) => {
      const act = T.actOf(r, run.map);
      if (!legs[act]) legs[act] = { name: run.map.actNames[act] || '', ground: ex && ex.legs[act] ? ex.legs[act].ground : '', from: r, to: r, tier: act + 1 };
      legs[act].to = r;
    });
    return {
      rows,
      links,
      legs: legs.filter(Boolean),
      current: run.nodeId,
      open,
      length: run.length,
      tide: run.tide,
      tideName: T.TIDES[run.tide].n,
      nextElite: !!run.nextElite,
      skipNext: !!run.skipNext,
      lifeline: run.lifeline,
    };
  }
  /** The stops that can be chosen now, each with its preview. */
  function choices(run) {
    if (phase(run) !== 'map') return [];
    return run.available.map((id) => ({ id, preview: preview(run, id) }));
  }
  /**
   * Choose a stop. A haven, an event and the Crossing's garage open at once; any other mission waits at its
   * briefing (nothing is launched until beginMission), so the engine's own launch is done here by hand.
   */
  function choose(run, nodeId) {
    const T = E();
    if (phase(run) !== 'map') return { ok: false, why: 'The squad is not on the route.' };
    nodeId = +nodeId;
    if (!run.available.includes(nodeId)) return { ok: false, why: 'That stop cannot be reached from here.' };
    const pv = T.previewStop(run, nodeId);
    if (T.MISSIONS[pv.type] && !T.MISSIONS[pv.type].big) {
      if (!T.squadReady(run)) return { ok: false, why: 'A pilot is missing from the squad.' };
      const node = run.map.all[nodeId];
      run.nodeId = nodeId;
      run.map.current = nodeId;
      if (pv.elite) {
        // the run owed an Elite: this stop is one now, as T.chooseNode would make it
        node.type = 'elite';
        run.nextElite = false;
      }
      lf(run).brief = { type: pv.type, tier: node.tier };
      pathOf(run).push(nodeId);
      return { ok: true, type: pv.type, phase: 'briefing' };
    }
    const r = T.chooseNode(run, nodeId);
    if (!r.ok) return { ok: false, why: text(r.why || 'That stop cannot be chosen.') };
    lf(run).evWho = null;
    pathOf(run).push(nodeId);
    return { ok: true, type: r.type, phase: phase(run) };
  }

  /* ───────────────────────────── the garage ───────────────────────────── */
  function vehicleView(v) {
    const T = E();
    return {
      id: v.id,
      name: v.name,
      seats: v.seats,
      speed: v.speed,
      hull: v.hull,
      ground: v.ground.map((k) => T.TERRAIN[k].name),
      groundKeys: v.ground.slice(),
      rider: v.ride === 'Hover' ? 'Its rider hovers: it flies over everything, high ground included.' : v.ride === 'HazardImmune' ? 'Sealed: hazards do not hurt its riders.' : '',
      blurb: text(v.blurb),
      cards: v.cards.map((c) => ({ n: c.n, ap: c.ap, seat: c.seat, txt: text(c.txt) })),
    };
  }
  const vehicles = () => E().VEHICLES.map(vehicleView);
  /** The garage before a Crossing: the page, its ground, each pilot's vehicle (picked, else the page's suggestion). */
  function garage(run) {
    const T = E();
    if (!run.garage) return null;
    const pageId = T.garagePage(run);
    const page = T.PAGE_BY[pageId];
    const { spec } = T.missionSpec(run, run.garage.type, run.garage.tier);
    const ground = { open: 0, rough: 0, water: 0, gap: 0 };
    Object.keys(spec.board.nodes).forEach((id) => {
      const nd = spec.board.nodes[id];
      ground[nd.terrain || 'open']++;
    });
    const chosen = T.vehiclePicks(run, pageId);
    const noGarage = Object.assign({}, run, { garage: null });
    const suggested = T.vehiclePicks(noGarage, pageId);
    return {
      type: run.garage.type,
      tier: run.garage.tier,
      page: pageId,
      name: page.name,
      blurb: text(page.blurb),
      ground: Object.keys(ground).map((k) => ({ key: k, name: T.TERRAIN[k].name, n: ground[k], text: text(T.TERRAIN[k].txt || 'Anything crosses it.') })),
      pilots: run.heroes.map((h, i) => ({ i, name: h.name, picked: run.garage.picks[i] || null, suggested: suggested[i], vehicle: chosen[i] })),
      // a vehicle with no ground of its own on this page cannot be set down (a Diver where there is no water)
      vehicles: vehicles().map((v) => Object.assign(v, { usable: v.groundKeys.some((k) => ground[k] > 0) })),
      set: !!(run.lf && run.lf.brief),
    };
  }
  function pickVehicle(run, i, vehicleId) {
    const T = E();
    if (!run.garage || run.mission) return { ok: false, why: 'There is no garage open.' };
    if (!run.heroes[+i] || !T.VEHICLE_BY[vehicleId]) return { ok: false, why: 'There is no such vehicle.' };
    if (lf(run).brief) return { ok: false, why: 'The squad has set out. Go back to the garage to change vehicles.' };
    run.garage.picks[+i] = vehicleId; // as T.pickVehicle does; done here so a skirmish's garage works too
    return { ok: true };
  }
  /** Leave the garage for the briefing. The picks stay on the run until the mission begins, so they reach it. */
  function setOut(run) {
    const T = E();
    if (!run.garage || run.mission) return { ok: false, why: 'There is no garage open.' };
    run.garage.picks = T.vehiclePicks(run, T.garagePage(run)); // an unpicked seat takes the page's suggestion
    lf(run).brief = { type: run.garage.type, tier: run.garage.tier };
    return { ok: true, phase: 'briefing' };
  }
  /** From a Crossing's briefing back to its garage. */
  function backToGarage(run) {
    if (!run.garage || run.mission) return { ok: false, why: 'There is no garage to go back to.' };
    lf(run).brief = null;
    return { ok: true, phase: 'garage' };
  }

  /* ───────────────────────────── one mission ───────────────────────────── */
  function pendingSpec(run) {
    const T = E();
    const b = run.lf && run.lf.brief;
    if (!b) return null;
    if (b.type === 'proving') return { spec: provingSpec(run), seed: T.subSeed(run.seed, 'proving'), type: 'proving', tier: 1 };
    const r = T.missionSpec(run, b.type, b.tier);
    return { spec: r.spec, seed: r.seed, type: b.type, tier: b.tier };
  }
  /**
   * The briefing of the mission that is chosen (or being played): title, blurb, objective, clock, bonus goals,
   * the place (gravity, weather), foes by kind and count, tier, and the vehicles of a Crossing.
   */
  function briefing(run) {
    const T = E();
    const m = run.mission;
    if (m) {
      const type = m.archetype;
      const spec = type === 'proving' ? provingSpec(run) : T.missionSpec(run, type, m.tier).spec;
      const v = specView(run, spec, type, m.tier, { begun: true, canGarage: false });
      // what the mission holds now, where it differs from the spec it was made from
      v.title = m.title || v.title;
      if (m.vehicles && m.vehicles.length && !spec.park)
        v.vehicles = m.vehicles.filter((x) => x.owner != null).map((x) => ({ pilot: run.heroes[x.owner] ? run.heroes[x.owner].name : '', id: x.type, name: T.VEHICLE_BY[x.type].name, usable: true }));
      return v;
    }
    const p = pendingSpec(run);
    if (!p) return null;
    return specView(run, p.spec, p.type, p.tier, { begun: false, canGarage: !!run.garage });
  }
  /**
   * Begin the chosen mission and return it. This is T.launchMission by hand (engine-run-api.md 2.4), so the
   * mission can be Landfall's: LF.newMission(run, spec, opts) when lf-core.js provides it, else the engine's own
   * T.startMission. opts are passed on to LF.newMission with { archetype, tier, seed } added.
   */
  function beginMission(run, opts) {
    const T = E();
    if (run.mission) return run.mission;
    const p = pendingSpec(run);
    if (!p) throw new Error('LF.Run.beginMission: no mission is chosen (phase ' + phase(run) + ')');
    T.settlePurses(run);
    if (run.garage) delete run.garage; // the picks are in the spec now
    run.launched++;
    const o = Object.assign({}, opts || {}, { archetype: p.type, tier: p.tier, seed: p.seed });
    let m = null;
    Run.launchedWith = 'T.startMission';
    if (typeof LF.newMission === 'function') {
      try {
        m = LF.newMission(run, p.spec, o);
        Run.launchedWith = 'LF.newMission';
      } catch (err) {
        // the sim is still being written: play goes on with the engine's own mission, and the check says so
        Run.launchError = String((err && err.stack) || err);
        m = null;
      }
    }
    if (!m) m = T.startMission(run, p.spec, p.type, p.tier, p.seed);
    run.mission = m;
    const ex = T.expeditionOf(run);
    if (p.type === 'boss' && ex && ex.threatDef) m.enemies.filter((e) => e.type === 'heart').forEach((e) => (e.name = ex.threatDef.foe));
    run.phase = 'mission';
    lf(run).brief = null;
    return m;
  }
  /**
   * The mission is over: hand it back to the run. `m` is run.mission as the sim left it (won, round, stats.kills
   * and bonus[].achieved set); `out`, when given, sets them first: { won, beats, kills, bonus: { id: true } }.
   * Rewards are made, then applied (the order the run layer needs); a loss with someone standing spends the
   * Lifeline, a wipe or a lost Heart ends the expedition. Returns the phase that follows.
   */
  function endMission(run, m, out) {
    const T = E();
    m = m || run.mission;
    if (!m || run.mission !== m) return phase(run);
    if (out) {
      m.won = !!out.won;
      if (out.beats != null) m.round = out.beats;
      if (out.kills != null) m.stats.kills = out.kills;
      m.bonus.forEach((b) => (b.achieved = !!(out.bonus && out.bonus[b.id])));
    }
    m.won = !!m.won;
    m.lost = !m.won;
    m.over = true;
    m.phase = 'over';
    if (!(m.round >= 1)) m.round = 1;
    if (!m.stats) m.stats = { kills: 0 };
    if (!(m.stats.kills >= 0)) m.stats.kills = 0;
    // a pilot with nothing left is down: the run tells a wipe from a clock loss by `downed` alone
    m.heroes.forEach((h) => {
      if (!(h.hp > 0)) {
        h.hp = 0;
        h.downed = true;
      }
    });
    (m.bonus || []).forEach((b) => {
      // the Heart's "every pilot standing" is true for a squad of any size (the engine tests for exactly two)
      if (b.id === 'both') b.achieved = m.heroes.every((h) => !h.downed && h.hp > 0);
      b.achieved = !!m.won && !!b.achieved;
    });
    // the land the squad stood on is gone with the mission: where each pilot stood is not part of the run
    run.heroes.forEach((h) => {
      delete h.lf;
    });
    if (mode(run) === 'proving') {
      // the Proving Ground pays nothing and records nothing
      run.mission = null;
      run.phase = 'summary';
      run.over = true;
      return 'summary';
    }
    T.missionRewards(run, m); // always first: it makes run.lastReward
    T.applyMissionResult(run); // -> reward (won, or lost with the Lifeline) | summary
    if (mode(run) === 'skirmish') {
      run.over = true;
      run.won = !!m.won;
      run.phase = 'summary';
    }
    return phase(run);
  }
  /**
   * A faked result on the mission in play, for the checks and the placeholder mission screen. It sets only the
   * fields the run layer reads (engine-run-api.md section 4). kind: 'won-all' | 'won-none' | 'lost-clock' | 'wiped'.
   */
  function fake(run, kind) {
    const m = run.mission;
    if (!m) return null;
    const won = kind === 'won-all' || kind === 'won-none';
    m.won = won;
    m.round = Math.max(1, m.round | 0) + (won ? 4 : 6);
    m.stats.kills = won ? m.enemies.length : Math.floor(m.enemies.length / 2);
    m.bonus.forEach((b) => (b.achieved = kind === 'won-all'));
    if (kind === 'lost-clock') {
      if (m.clock) m.clock.value = 0;
      m.heroes.forEach((h) => {
        h.hp = Math.max(1, Math.min(h.hp, Math.ceil(h.maxHp / 2)));
        h.downed = false;
      });
    }
    if (kind === 'wiped')
      m.heroes.forEach((h) => {
        h.hp = 0;
        h.downed = true;
      });
    return m;
  }

  /* ───────────────────────────── cards, pilots, dice ───────────────────────────── */
  const elName = (k) => (E().ETHERIONS[k] ? E().ETHERIONS[k].name : k);
  /** One card as a pilot holds it: both faces with cost, cooldown, duration and text at the pilot's P and E. */
  function cardView(h, cardId, n) {
    const T = E();
    const c = T.CARD[cardId];
    if (!c) return { id: cardId, name: cardId, kind: 'unknown', faces: [], p: 0, e: 0 };
    const up = (h && h.up && h.up[cardId]) || [0, 0];
    const P = up[0];
    const Ev = up[1];
    const kind = c.gear ? 'gear' : c.pet ? 'pet' : 'trait';
    const keys = T.faceKeys ? T.faceKeys(cardId) : c.faces || ['P', 'E'];
    const faces = keys
      .filter((k) => c[k])
      .map((k) => {
        const f = c[k];
        const eth = T.isEthFace ? T.isEthFace(k) : k === 'E';
        const el = f.elt || c.el;
        const awake = !eth || (h ? T.faceAwake(h, cardId, k) : Ev >= T.RULES.ETHEREAL_MIN_E);
        // a face still asleep reads as it will at E 1, the level that awakens it (at E 0 its numbers are not real)
        const atE = awake || kind !== 'trait' ? Ev : Math.max(Ev, T.RULES.ETHEREAL_MIN_E);
        return {
          key: k,
          ethereal: eth,
          n: f.n,
          ap: f.ap || 0,
          el: f.el || 0,
          elKey: el,
          elName: elName(el),
          cd: f.cd || 0,
          dur: f.dur || 0,
          txt: text(typeof f.txt === 'function' ? f.txt(P, atE) : f.txt || '', n),
          awake,
          atE,
        };
      });
    const clade = c.sp && T.SPECIES[c.sp] ? T.SPECIES[c.sp].name : kind === 'gear' ? 'Gear' : '';
    return {
      id: cardId,
      name: c.name,
      kind,
      el: c.el,
      elName: elName(c.el),
      clade,
      sig: c.sig || 0,
      flavor: text(c.flavor || '', n),
      p: P,
      e: Ev,
      pCap: kind === 'gear' ? 0 : T.RULES.P_CAP,
      eCap: kind === 'gear' ? 0 : T.RULES.E_CAP,
      awake: Ev >= T.RULES.ETHEREAL_MIN_E,
      faces,
    };
  }
  /** Which dice a pilot's fifteen are, and what faces each kind carries. */
  function diceView(h) {
    const T = E();
    const set = T.diceSet(h);
    const count = {};
    set.forEach((k) => (count[k] = (count[k] || 0) + 1));
    const order = ['plain', 'M', 'C', 'S', 'T', 'eth'];
    const kinds = order
      .filter((k) => count[k])
      .map((k) => {
        const d = T.DICE[k];
        const faces = k === 'plain' ? T.RULES.FACES : d.faces;
        const tally = {};
        faces.forEach((f) => (tally[f] = (tally[f] || 0) + 1));
        return { key: k, name: d.n, sides: d.sides, n: count[k], faces: ['M', 'C', 'S', 'T', 'O', 'AP'].filter((f) => tally[f]).map((f) => ({ f, n: tally[f] })) };
      });
    return { total: set.length, roll: T.RULES.ROLL, kinds, elements: ['M', 'C', 'S', 'T'].filter((k) => count[k]) };
  }
  function gearView(g, gi) {
    const T = E();
    const d = T.GEAR_BY[g.id || g];
    return {
      gi: gi == null ? null : gi,
      id: d.id,
      name: d.name,
      price: d.price,
      sell: Math.floor(d.price / 2),
      desc: text(d.desc),
      passive: d.passive ? text(d.passive.txt) : '',
      abilities: (d.abilities || []).map((ab) => ({ n: ab.n, cost: ab.omni ? ab.omni + ' Omni' : 'free', cd: ab.cd || 0, txt: text(typeof ab.txt === 'function' ? ab.txt(0, 0) : ab.txt || '') })),
      card: !!d.card,
    };
  }
  function pilotView(run, i) {
    const T = E();
    const h = run.heroes[i];
    if (!h) return null;
    const n = run.heroes.length;
    return {
      i,
      id: h.id,
      name: h.name,
      title: h.title,
      clades: h.species.map((k) => (T.SPECIES[k] ? T.SPECIES[k].name : k)),
      hp: h.hp,
      maxHp: h.maxHp,
      downed: !!h.downed,
      up: h.upUnspent || 0,
      crystals: run.purses ? T.crystalsFor(run, i) : 0,
      flown: (run.lf ? run.lf.flown : 0) === i,
      gear: (h.gear || []).map((x, gi) => gearView(x, gi)),
      gearSlots: T.RULES.GEAR_SLOTS,
      cards: h.cards.map((id) => cardView(h, id, n)),
      reserve: (h.reserve || []).map((id) => cardView(h, id, n)),
      maxCards: T.RULES.MAX_CARDS,
      dice: diceView(h),
      instincts: T.instinctsOf ? T.instinctsOf(h).map((x) => ({ name: x.name, clade: T.SPECIES[x.clade] ? T.SPECIES[x.clade].name : x.clade, txt: text(x.txt, n) })) : [],
      stats: { dmgDealt: h.stats.dmgDealt || 0, dmgTaken: h.stats.dmgTaken || 0, kills: h.stats.kills || 0 },
    };
  }
  const squad = (run) => run.heroes.map((h, i) => pilotView(run, i));
  /** The three lanes of the route by gravity: lane 0 is the heavy one (column 0 of each row). */
  const lanes = () => E().LANE_GRAVITY.map((l, i) => ({ lane: i, min: l.min, max: l.max, band: E().gravityBand((l.min + l.max) / 2) }));
  const crystals = (run) => (run.purses ? E().totalCrystals(run) : run.crystals || 0);
  /** The six pre-made pilots as the choose-squad screen shows them: kit and dice as they set out. */
  function prebuilts() {
    const T = E();
    return T.PREBUILTS.map((pb) => {
      const run = draft(1, [pb.id]);
      run.purses = [0];
      const v = pilotView(run, 0);
      return Object.assign(v, { id: pb.id, role: pb.role, line: text(pb.line, 1), blurb: text(pb.blurb, 1), playNow: PLAY_NOW.includes(pb.id) });
    });
  }
  const canTrain = (run) => !run.mission && !run.over;
  /** Spend one upgrade point on a card's P or E (an E of 1 awakens its Ethereal face). */
  function upgrade(run, i, cardId, which) {
    const T = E();
    const h = pilotAt(run, +i);
    if (!h) return { ok: false, why: 'No such pilot.' };
    if (!canTrain(run)) return { ok: false, why: 'Points are spent between missions.' };
    // the engine would put a point on any card id it is given: only a card this pilot holds can be trained
    if (!T.CARD[cardId] || !T.holds(h, cardId)) return { ok: false, why: 'That pilot does not hold that card.' };
    if (T.CARD[cardId].gear) return { ok: false, why: 'A gear card is bought as it is and never trained.' };
    const r = T.adjustUp(h, cardId, which === 'E' ? 'E' : 'P', 1);
    if (r.ok) return r;
    return { ok: false, why: r.why === 'cap' ? 'That is as far as it goes (3).' : r.why === 'no UP' ? 'No upgrade points left.' : 'That cannot be upgraded.' };
  }
  /** The kit cards that could step out for this reserve card. */
  function swapOuts(run, i, reserveId) {
    const h = pilotAt(run, +i);
    return h ? E().loadOuts(h, reserveId) : [];
  }
  /** Bring a reserve card into the kit, in place of `outId` (or into a free place when the kit has one). */
  function swapIn(run, i, reserveId, outId) {
    const T = E();
    if (!canTrain(run)) return { ok: false, why: 'The kit is set for this mission.' };
    const r = T.changeLoadout(run, i, reserveId, outId || null);
    return r.ok ? r : { ok: false, why: cap(text(r.why || 'that swap is not allowed')) + '.' };
  }
  function setFlown(run, i) {
    if (!pilotAt(run, +i)) return false;
    lf(run).flown = +i;
    return true;
  }
  const flown = (run) => Math.max(0, Math.min(run.heroes.length - 1, (run.lf && run.lf.flown) | 0));

  /* ───────────────────────────── reward ───────────────────────────── */
  function reward(run) {
    const T = E();
    const rw = run.lastReward;
    if (!rw) return null;
    const n = run.heroes.length;
    return {
      title: rw.title,
      won: !!rw.won,
      lifeline: !!rw.lifeline,
      lifelinesLeft: run.lifeline,
      beats: rw.rounds,
      kills: rw.kills,
      up: rw.up,
      crystals: rw.crystals,
      bonus: (rw.bonus || []).map((b) => ({ id: b.id, text: text(b.text, n), achieved: !!b.achieved })),
      pilots: run.heroes.map((h, i) => ({
        i,
        name: h.name,
        picked: !!rw.picked[i],
        kitFull: h.cards.length >= T.RULES.MAX_CARDS,
        offers: (rw.offers[i] || []).map((id) => Object.assign(cardView(h, id, n), { drops: T.isSwapOffer(run, i, id) ? T.swapDrops(h, id) : [] })),
      })),
      settled: T.rewardSettled(rw),
      skipPays: 2,
    };
  }
  /** Take an offered trait. With nine in the kit it waits in reserve, or flies now in place of `dropId`. */
  function takeTrait(run, i, cardId, dropId) {
    const T = E();
    if (phase(run) !== 'reward') return { ok: false, why: 'There is no reward to take.' };
    if (!pilotAt(run, +i)) return { ok: false, why: 'No such pilot.' };
    const r = T.takeOfferedCard(run, cardId, +i, dropId || undefined);
    return r.ok ? r : { ok: false, why: cap(text(r.why || 'that trait cannot be taken')) + '.' };
  }
  /** Pass on the offer for 2 omnicrystals. */
  function skipTrait(run, i) {
    const T = E();
    if (phase(run) !== 'reward') return { ok: false, why: 'There is no reward to pass on.' };
    if (!pilotAt(run, +i)) return { ok: false, why: 'No such pilot.' };
    const r = T.skipOfferedCard(run, +i);
    return r.ok ? r : { ok: false, why: cap(text(r.why || 'already chosen')) + '.' };
  }

  /* ───────────────────────────── haven ───────────────────────────── */
  function haven(run) {
    const T = E();
    const hv = run.haven;
    if (!hv || phase(run) !== 'haven') return null;
    return {
      rested: !!hv.healed,
      repairCost: 3,
      crystals: crystals(run),
      hurt: run.heroes.some((h) => h.hp < h.maxHp),
      gear: hv.gear.map((id) => Object.assign(gearView(id), { note: text(T.gearCardNote(T.GEAR_BY[id])) })),
      bought: hv.bought.slice(),
      // hv.pet is the engine's stray: pets are not fielded in this prototype, so it is never offered
    };
  }
  /** The free rest, once a haven: each pilot heals half of what it is missing, rounded up. */
  function rest(run) {
    const T = E();
    if (phase(run) !== 'haven') return { ok: false, why: 'The squad is not at a haven.' };
    if (run.haven.healed) return { ok: false, why: 'The squad has already rested here.' };
    if (!run.heroes.some((h) => h.hp < h.maxHp)) return { ok: false, why: 'Every pilot is at full vitality.' };
    return T.havenRest(run, false);
  }
  /** Full vitality for 3 omnicrystals. */
  function repair(run) {
    const T = E();
    if (phase(run) !== 'haven') return { ok: false, why: 'The squad is not at a haven.' };
    // the engine takes the 3 omnicrystals whether or not anyone is hurt
    if (!run.heroes.some((h) => h.hp < h.maxHp)) return { ok: false, why: 'Every pilot is at full vitality.' };
    const r = T.havenRest(run, true);
    return r.ok ? r : { ok: false, why: 'A repair costs 3 omnicrystals.' };
  }
  function buyGear(run, i, gearId) {
    const T = E();
    if (phase(run) !== 'haven') return { ok: false, why: 'Gear is bought at a haven.' };
    if (!pilotAt(run, +i)) return { ok: false, why: 'No such pilot.' };
    if (!run.haven.gear.includes(gearId)) return { ok: false, why: 'That is not for sale here.' };
    const r = T.buyGear(run, gearId, +i);
    if (r.ok) return r;
    return { ok: false, why: /slots/.test(r.why || '') ? 'A pilot carries 2 pieces of gear at most.' : 'Not enough omnicrystals.' };
  }
  function sellGear(run, i, gi) {
    const T = E();
    if (!canTrain(run)) return { ok: false, why: 'Gear is sold between missions.' };
    const h = pilotAt(run, +i);
    if (!h || !h.gear[+gi]) return { ok: false, why: 'No such gear.' };
    T.sellGear(run, +i, +gi);
    return { ok: true };
  }

  /* ───────────────────────────── event ───────────────────────────── */
  function event(run) {
    const T = E();
    const ev = run.event;
    if (!ev || phase(run) !== 'event') return null;
    const n = run.heroes.length;
    const fl = flown(run);
    const fu = ev.followup;
    // what the choice did to "one pilot" it did to the pilot who took it: the result says who
    const who = run.lf && run.lf.evWho != null ? run.heroes[run.lf.evWho] : null;
    const named = (s) => (who ? s.replace(/\b(?:one|your) pilot\b/gi, who.name) : s);
    let follow = null;
    if (fu) {
      follow = { kind: fu.kind, done: !!fu.done || fu.kind === 'respec' };
      if (fu.kind === 'cardPick') {
        follow.offer = fu.offer.map((id) => ({
          card: cardView(null, id, n),
          takers: run.heroes.map((h, i) => ({ i, name: h.name, ok: T.canAddCard(h, id).ok })).filter((x) => x.ok),
        }));
      }
      if (fu.kind === 'tradeCard') {
        const h = run.heroes[fu.heroIdx];
        follow.pilot = { i: fu.heroIdx, name: h.name };
        follow.cards = h.cards.filter((id) => !T.isKinless(id)).map((id) => cardView(h, id, n));
        follow.gained = fu.gained ? cardView(h, fu.gained, n) : null;
        follow.dropped = fu.dropped ? cardView(h, fu.dropped, n) : null;
      }
      if (fu.kind === 'respec') follow.pilot = { name: fu.hero };
    }
    return {
      id: ev.def.id,
      title: ev.def.title,
      text: text(ev.def.text, n),
      flown: { i: fl, name: run.heroes[fl].name },
      crystals: crystals(run),
      options: ev.def.options.map((o, i) => {
        const cost = (o.cost && o.cost.crystals) || 0;
        return { i, label: text(o.label, n), cost, can: crystals(run) >= cost, onePilot: !!(o.fx && (o.fx.damageOne || o.fx.respec || o.fx.tradeCard)) };
      }),
      resolved: !!ev.resolved,
      result: ev.resolved ? named(text(ev.result, n)) : '',
      followup: follow,
      canLeave: !!ev.resolved && (!follow || follow.done),
    };
  }
  /** Take an option. What it does to "one pilot" lands on the pilot the player flies. */
  function resolveEvent(run, optIdx) {
    const T = E();
    if (phase(run) !== 'event') return { ok: false, why: 'There is no event here.' };
    if (run.event.resolved) return { ok: false, why: 'The choice is made.' };
    const opt = run.event.def.options[optIdx];
    if (!opt) return { ok: false, why: 'No such choice.' };
    const fl = flown(run);
    const r = T.resolveEvent(run, +optIdx, fl);
    if (!r.ok) return { ok: false, why: 'Not enough omnicrystals.' };
    lf(run).evWho = opt.fx && (opt.fx.damageOne || opt.fx.respec || opt.fx.tradeCard) ? fl : null;
    return { ok: true };
  }
  const followOf = (run, kind) => (phase(run) === 'event' && run.event.followup && run.event.followup.kind === kind && !run.event.followup.done ? run.event.followup : null);
  /** An event's offered trait, taken by pilot i. */
  function eventTake(run, i, cardId) {
    const T = E();
    const fu = followOf(run, 'cardPick');
    if (!fu || !fu.offer.includes(cardId)) return { ok: false, why: 'That trait is not on offer.' };
    if (!pilotAt(run, +i)) return { ok: false, why: 'No such pilot.' };
    const r = T.addCard(run.heroes[+i], cardId);
    if (!r.ok) return { ok: false, why: 'That pilot cannot take it.' };
    fu.done = true;
    fu.taken = cardId;
    return { ok: true };
  }
  /** Leave an event's offer or trade untaken. */
  function eventPass(run) {
    const fu = phase(run) === 'event' && run.event.followup;
    if (!fu || fu.done) return { ok: false, why: 'There is nothing to pass on.' };
    fu.done = true;
    return { ok: true };
  }
  /** An event's trade: `dropId` goes to the reserve, a new trait of the same clade takes its place. */
  function eventTrade(run, dropId) {
    const T = E();
    const fu = followOf(run, 'tradeCard');
    if (!fu) return { ok: false, why: 'There is no trade open.' };
    const got = T.tradeCard(run, fu.heroIdx, dropId);
    if (!got) return { ok: false, why: 'Nothing can take that trait’s place.' };
    fu.done = true;
    fu.dropped = dropId;
    fu.gained = got;
    return { ok: true, gained: got };
  }

  /* ───────────────────────────── moving on, and the end ───────────────────────────── */
  /** Leave a reward, a haven or an event. Guarded, because T.finishNode is not. */
  function finish(run) {
    const T = E();
    const ph = phase(run);
    if (ph === 'reward') {
      if (!T.rewardSettled(run.lastReward)) return { ok: false, why: 'A pilot has not taken or passed on its offer.' };
    } else if (ph === 'event') {
      const fu = run.event.followup;
      if (!run.event.resolved) return { ok: false, why: 'Make the choice first.' };
      if (fu && fu.kind !== 'respec' && !fu.done) return { ok: false, why: 'Settle the offer first.' };
    } else if (ph !== 'haven') return { ok: false, why: 'There is nothing to leave.' };
    T.finishNode(run);
    return { ok: true, phase: phase(run) };
  }
  /** How the expedition (or the single mission) ended, and what happened at each stop. */
  function summary(run) {
    const T = E();
    const n = run.heroes.length;
    const ex = T.expeditionOf(run);
    const hist = run.history.slice();
    const stops = [];
    // the stops the squad chose, in order: a row jumped by a shortcut is not one of them
    const visited = pathOf(run).map((id) => run.map.all[id]);
    const entry = (nd, h) => ({
      row: nd ? nd.row : null,
      type: nd ? nd.type : h.archetype,
      word: (STOPS[nd ? nd.type : h.archetype] || { word: '' }).word,
      title: h ? h.title : (STOPS[nd.type] || { word: nd.type }).word,
      mission: !!h,
      won: h ? !!h.won : null,
      beats: h ? h.rounds : null,
      kills: h ? h.kills : null,
      foe: h ? h.foe || '' : '',
      close: h ? !!h.close : false,
    });
    visited.forEach((nd) => {
      const played = isMission(nd.type) ? hist.shift() || null : null;
      // a mission stop with no result is one that was chosen and never played: it is not a line
      if (played || !isMission(nd.type)) stops.push(entry(nd, played));
    });
    hist.forEach((h) => stops.push(entry(null, h)));
    return {
      mode: mode(run),
      won: !!run.won,
      over: !!run.over,
      wiped: !!run.stats.wiped,
      lifelineUsed: !!run.stats.lifelineUsed,
      threat: ex ? T.threatTitle(run) : '',
      missions: run.stats.missions,
      kills: run.stats.kills,
      beats: run.stats.rounds,
      crystals: crystals(run),
      stops,
      pilots: squad(run),
      last: run.history.length ? run.history[run.history.length - 1] : null,
      closing: text(run.story && run.story.log.length ? (run.story.log[run.story.log.length - 1].lines[0] || {}).text || '' : '', n),
    };
  }
  /** The expedition's wrapper: who sent it, what waits at the end, the three legs, and the newest passage. */
  function expedition(run) {
    const T = E();
    const ex = T.expeditionOf(run);
    const n = run.heroes.length;
    const p = T.currentPassage(run);
    return {
      patron: ex ? ex.patronDef.title : '',
      domain: ex ? ex.domain : '',
      brief: ex ? text(ex.patronDef.brief.replace(/\{THREAT\}/g, T.threatName(run)), n) : '',
      threat: ex ? T.threatTitle(run) : '',
      threatLook: ex ? text(ex.threatDef.look, n) : '',
      heart: ex ? ex.threatDef.foe : 'The Heart',
      legs: ex ? ex.legs.map((l, i) => ({ name: l.name, ground: l.ground, tier: i + 1 })) : [],
      route: run.length,
      stops: run.map ? run.map.rows.length : 0,
      tide: run.tide,
      tideName: T.TIDES[run.tide].n,
      tideText: text(T.TIDES[run.tide].txt, n),
      passage: p
        ? {
            title: text(p.title, n),
            kind: p.kind,
            lines: p.lines.map((l) => ({ who: l.who === 'terminal' ? 'terminal' : 'pilot', name: l.who === 'terminal' ? 'Terminal' : run.heroes[l.who] ? run.heroes[l.who].name : '', text: text(l.text, n) })),
          }
        : null,
    };
  }

  /* ───────────────────────────── saving ───────────────────────────── */
  const serialize = (run) => E().serializeRun(run);
  /** Read a save back. The mission, if one is in play, is run.mission; LF.attach(run.mission) rebuilds its land. */
  function deserialize(json) {
    let run;
    try {
      run = E().deserializeRun(json);
    } catch (err) {
      // the engine's own refusal (a newer save), or a parse that left nothing its migrations could read
      const why = String((err && err.message) || err);
      const e = new Error('LF.Run.deserialize: this save is not a run that can be played (' + why + ')');
      e.newer = /newer version/.test(why); // a later game wrote it: it is not broken, and must not be thrown away
      throw e;
    }
    const why = notARun(run);
    if (why) throw new Error('LF.Run.deserialize: this save is not a run that can be played (' + why + ')');
    const l = lf(run);
    if (!Array.isArray(l.path)) l.path = pathOf(Object.assign({}, run, { lf: null }));
    if (l.evWho === undefined) l.evWho = null;
    if (!pilotAt(run, l.flown | 0)) l.flown = 0;
    if (l.brief && !(l.brief.type === 'proving' || E().MISSIONS[l.brief.type])) l.brief = null;
    return run;
  }
  /** Why a parsed save cannot be played, or '' when it can. The engine only parses: it does not look. */
  function notARun(run) {
    const T = E();
    const arr = Array.isArray;
    if (!run || typeof run !== 'object') return 'nothing in it';
    if (!['map', 'garage', 'mission', 'reward', 'haven', 'event', 'summary'].includes(run.phase)) return 'no phase this game has';
    if (run.phase === 'mission' && !run.mission) return 'no mission';
    if (run.phase === 'garage' && !run.garage) return 'no garage';
    if (!arr(run.heroes) || run.heroes.length < 1 || run.heroes.length > 5) return 'no squad';
    if (!run.heroes.every((h) => h && arr(h.cards) && h.up && typeof h.up === 'object' && h.maxHp > 0 && arr(h.species) && arr(h.gear) && h.stats)) return 'a pilot is incomplete';
    if (!run.heroes.every((h) => h.cards.concat(h.reserve || []).every((id) => T.CARD[id]))) return 'a card this game does not have';
    if (!run.map || !arr(run.map.rows) || !run.map.rows.length || !run.map.all) return 'no map';
    if (!run.map.rows.every((row) => arr(row) && row.every((id) => run.map.all[id] && arr(run.map.all[id].next)))) return 'a broken map';
    if (!arr(run.purses) || !run.purses.length || !arr(run.available) || !arr(run.history) || !run.stats || !run.party || !arr(run.party.owner)) return 'no purse, route or record';
    if (!run.available.every((id) => run.map.all[id])) return 'a stop that is not on the map';
    if (run.nodeId != null && !run.map.all[run.nodeId]) return 'a stop that is not on the map';
    if (!T.TIDES[run.tide] || !T.LENGTHS[run.length]) return 'no wind or route length';
    if (run.phase === 'reward' && !(run.lastReward && arr(run.lastReward.offers) && arr(run.lastReward.picked))) return 'no reward';
    if (run.phase === 'haven' && !(run.haven && arr(run.haven.gear))) return 'no haven';
    if (run.phase === 'event' && !(run.event && run.event.def && arr(run.event.def.options))) return 'no event';
    if (run.garage && !arr(run.garage.picks)) return 'no garage';
    if (run.mission && !(arr(run.mission.enemies) && arr(run.mission.bonus) && arr(run.mission.purses) && run.mission.stats)) return 'a broken mission';
    return '';
  }

  /* ───────────────────────────── one mission on its own ───────────────────────────── */
  /** A run that stands at one stop of its own map, with the squad kitted for `tier` (as T.quickMission does). */
  function standing(type, tier, squadIn, seed, modeName, kit) {
    const T = E();
    const run = draft(seed, squadIn);
    if (kit !== 'start') {
      T.addProgression(run, tier); // six points a tier, gear from tier 2, a seventh card at tier 3
      run.heroes.forEach((h) => (h.setOut = T.pilotPower(h))); // the kit is what it brings, not growth on the road
    } else run.crystals = 12;
    T.startMap(run);
    const node = run.map.all[run.map.rows[0][0]];
    if (type !== 'proving') node.type = type;
    node.tier = tier;
    run.nodeId = run.map.current = node.id;
    run.available = [];
    run.lf = newLf(modeName, { type, tier }, [node.id]);
    return run;
  }
  /**
   * One mission of any archetype at tier 1 to 3, scaled for the squad by the real generators.
   * Returns { run, spec, seed }: `run` stands at the briefing, so LF.Run.briefing(run) and
   * LF.Run.beginMission(run) work as on an expedition, and endMission leads to the summary.
   * opts: { kit: 'tier' (default) | 'start', vehicles: [ids] for a Crossing }.
   */
  function skirmish(archetype, tier, squadIn, seed, opts) {
    const T = E();
    opts = opts || {};
    if (!ARCHETYPES.includes(archetype)) throw new Error('LF.Run.skirmish: no such mission: ' + archetype);
    tier = Math.max(1, Math.min(3, tier | 0 || 1));
    const run = standing(archetype, tier, squadIn, seed, 'skirmish', opts.kit);
    if (T.MISSIONS[archetype].big) {
      // the garage of a mission on its own: the picks given, else the page's suggestions
      run.garage = { type: archetype, tier, picks: run.heroes.map((h, i) => (opts.vehicles && T.VEHICLE_BY[opts.vehicles[i]] ? opts.vehicles[i] : null)) };
      run.garage.picks = T.vehiclePicks(run, T.missionSpec(run, archetype, tier).spec.page);
    }
    const r = T.missionSpec(run, archetype, tier);
    return { run, spec: r.spec, seed: r.seed };
  }
  /**
   * The Proving Ground's spec, built on the engine's big sea page (water, reeds and open ground): no clock,
   * objective { kind: 'free' }, proving: true, three training foes at tier 1, and all five vehicles parked by
   * the start for anyone to board (`park`, with a space each in `parkAt`).
   */
  function provingSpec(run) {
    const T = E();
    const page = T.BIG_ATLAS.find((p) => p.ground === 'sea') || T.BIG_ATLAS[0];
    const board = T.pageBoard(page);
    const cells = Object.keys(board.at)
      .map((k) => ({ c: +k.split(',')[0], r: +k.split(',')[1], id: board.at[k] }))
      .sort((a, b) => a.c - b.c || a.r - b.r);
    const ground = (id) => board.nodes[id].terrain || 'open';
    const onFoot = (id) => !board.nodes[id].height && !board.nodes[id].hazard && T.TERRAIN[ground(id)].foot;
    const taken = {};
    const take = (id) => ((taken[id] = true), id);
    // the squad arrives at the near edge, middle rows first
    const near = [board.at['0,1'], board.at['0,2'], board.at['0,0'], board.at['0,3']].filter(onFoot);
    const starts = near.slice(0, Math.max(2, run.heroes.length)).map(take);
    starts.forEach((id) => (board.nodes[id].start = true));
    // vehicles by the start: the pickiest first, each on the nearest free space it can stand on
    const park = ['skiff', 'wing', 'crawler', 'diver', 'runner'];
    const parkAt = park.map(() => null);
    park
      .map((id, i) => ({ id, i, grounds: T.VEHICLE_BY[id].ground }))
      .sort((a, b) => a.grounds.length - b.grounds.length || a.i - b.i)
      .forEach((v) => {
        const spot = cells.find((x) => !taken[x.id] && v.grounds.includes(ground(x.id)));
        if (spot) parkAt[v.i] = take(spot.id);
      });
    // three training foes on open ground further in, one a column
    const enemies = [];
    ['biter', 'stinger', 'brute'].forEach((type, i) => {
      const spot = cells.find((x) => x.c >= 3 + i && !taken[x.id] && ground(x.id) === 'open' && onFoot(x.id));
      if (spot) enemies.push({ type, node: take(spot.id) });
    });
    return {
      board,
      starts,
      enemies,
      objective: { kind: 'free', text: 'No objective. Walk, drive, dig and fight for as long as you like.' },
      clock: null,
      spawns: [],
      bonus: [],
      proving: true,
      park,
      parkAt,
      page: page.id,
      place: { gravity: T.gravityBand(page.gravity), g: page.gravity, weather: 'calm', wind: 0 },
      title: 'The Proving Ground',
      blurb: 'Open ground, reeds and a channel of deep water, with all five pocket vehicles parked where you arrive. Three training foes wait further in. Nothing here is on a clock.',
    };
  }
  /** The Proving Ground: { run, spec, seed }, with `run` at the briefing as for a skirmish. */
  function proving(squadIn, seed) {
    const T = E();
    const run = standing('proving', 1, squadIn == null ? ['cavitt'] : squadIn, seed, 'proving', 'start');
    return { run, spec: provingSpec(run), seed: T.subSeed(run.seed, 'proving') };
  }

  const Run = (LF.Run = {
    STOPS,
    ARCHETYPES,
    PLAY_NOW,
    launchedWith: null,
    launchError: null,
    text,
    start,
    phase,
    mode,
    map,
    choices,
    preview,
    choose,
    reachable,
    ensureCrossing,
    garage,
    vehicles,
    pickVehicle,
    setOut,
    backToGarage,
    briefing,
    beginMission,
    endMission,
    fake,
    reward,
    takeTrait,
    skipTrait,
    squad,
    lanes,
    pilot: pilotView,
    card: cardView,
    prebuilts,
    crystals,
    upgrade,
    swapIn,
    swapOuts,
    flown,
    setFlown,
    haven,
    rest,
    repair,
    buyGear,
    sellGear,
    event,
    resolveEvent,
    eventTake,
    eventPass,
    eventTrade,
    finish,
    summary,
    expedition,
    serialize,
    deserialize,
    skirmish,
    proving,
    provingSpec,
  });
})(typeof window !== 'undefined' ? window : global);
