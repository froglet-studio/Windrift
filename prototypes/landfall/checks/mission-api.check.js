#!/usr/bin/env node
/* ============================================================================
   LANDFALL — the mission-level engine API, used the real-time way.

   Proves the contract in docs/engine-mission-api.md by doing it: real missions
   from real specs, every unit's position kept in a Map outside the engine,
   the board taken away (m.board = null, every pos = null: any board read
   throws), and 30 beats played with the engine's own functions.

     node prototypes/landfall/checks/mission-api.check.js

   One line per check; exits 0 when every check passed, 1 otherwise. The whole
   run is done twice: once with nothing patched, and once with a counting
   wrapper round every T.Board function (it changes nothing, it only counts)
   to show the same beats make no board call at all and end in the same state.
   No Math.random, no clock, no network.
   ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');

const LANDFALL = path.join(__dirname, '..');
const REPO = path.join(LANDFALL, '..', '..');

function loadEngine() {
  const bundle = path.join(LANDFALL, 'game', 'tumult-engine.js');
  if (fs.existsSync(bundle)) return { T: require(bundle), from: 'prototypes/landfall/game/tumult-engine.js' };
  return { T: require(path.join(REPO, 'tools', 'load.js'))(), from: 'tools/load.js' };
}
const { T, from } = loadEngine();
const J = JSON.stringify;

/* Every engine call below goes through E, which only notes the name: the list printed at the end is exact. */
const used = new Map();
const E = new Proxy(T, {
  get(t, k) {
    const v = t[k];
    if (typeof v === 'function') used.set(k, (used.get(k) || 0) + 1);
    return v;
  },
});

/* ───────────────────────────── reporting ───────────────────────────── */
let failed = 0;
let quiet = false;
function check(name, ok, detail) {
  if (!ok) failed++;
  if (!quiet || !ok) console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  return ok;
}
/** A tally of one kind of assertion made many times: printed as one line at the end of the run. */
function newStats() {
  return { steps: 0, threw: [], broken: [], tallies: {}, seen: {} };
}
function expect(S, name, got, want) {
  const t = (S.tallies[name] = S.tallies[name] || { n: 0, bad: [] });
  t.n++;
  if (J(got) !== J(want) && t.bad.length < 3) t.bad.push(`got ${J(got)}, want ${J(want)}`);
  else if (J(got) !== J(want)) t.bad.push('…');
}
const seen = (S, what, n) => (S.seen[what] = (S.seen[what] || 0) + (n == null ? 1 : n));

/* ───────────────────────────── the land: positions outside the engine ───────────────────────────── */
const SPACE = 1.2; // one tabletop space, in the made-up units of this check
const MELEE = 1.5 * SPACE; // "beside"
const ZONE = 4 * SPACE; // a zone (ranged) blow
const AREA = 1.5 * SPACE; // "everyone beside it"

/**
 * Everything the board knew that the land now owns: a position for every unit (uid → {x, z}), the beacon of a
 * hold objective, the spots a wave rises from. Built from the spec's own node coordinates, then the board goes.
 */
function takeBoardAway(m) {
  const L = { pos: new Map(), beacon: null, spots: {}, shoves: 0, steps: 0, crates: 0, wrecks: 0 };
  m.rngs['lf-check'] = E.subSeed(m.seed, 'lf-check'); // this check's own stream; the engine's are drawn only by the engine
  const rng = E.stream(m.rngs, 'lf-check');
  const at = (node) => {
    const nd = m.board.nodes[node];
    return { x: nd.x * SPACE + (rng() - 0.5) * 0.3, z: nd.y * SPACE + (rng() - 0.5) * 0.3 };
  };
  for (const u of m.heroes.concat(m.enemies, m.pets, m.decoys)) L.pos.set(u.uid, at(u.pos));
  for (const v of m.vehicles || []) L.pos.set(v.uid, at(v.pos));
  if (m.objective && m.objective.kind === 'hold') L.beacon = at(m.objective.node);
  for (const sp of m.spawns) for (const n of sp.nodes) L.spots[n] = at(n);
  m.board = null;
  for (const u of m.heroes.concat(m.enemies, m.pets, m.decoys, m.vehicles || [])) u.pos = null;
  return L;
}
const P = (L, u) => L.pos.get(u.uid);
const dist = (L, a, b) => Math.hypot(P(L, a).x - P(L, b).x, P(L, a).z - P(L, b).z);
const distTo = (L, a, p) => Math.hypot(P(L, a).x - p.x, P(L, a).z - p.z);
function nearest(L, from, list) {
  let best = null;
  let bd = Infinity;
  for (const c of list) {
    const d = dist(L, from, c);
    if (d < bd || (d === bd && best && c.uid < best.uid)) ((bd = d), (best = c));
  }
  return best;
}
/** forceImmune, engine.js (private there): Anchored, hovering or riding units are not moved by anything. */
const unmoved = (u) => E.isAnchored(u) || !!u.states.Hover || !!u.states.Weightless || u.ride != null;
/** Move `u` up to `d` toward (sign 1) or away from (sign -1) a point. Returns how far it went. */
function moveBy(L, u, p, d, sign) {
  const q = P(L, u);
  const dx = p.x - q.x;
  const dz = p.z - q.z;
  const len = Math.hypot(dx, dz) || 1;
  const go = sign > 0 ? Math.max(0, Math.min(d, len - 0.9 * SPACE)) : d;
  q.x += ((sign * dx) / len) * go;
  q.z += ((sign * dz) / len) * go;
  return go;
}
/** A push (sign -1) or pull (sign 1) of n spaces over the land: what pushAway / pullToward do on the graph. */
function shove(m, L, u, from, n, sign) {
  if (!n || unmoved(u)) return 0;
  if (sign > 0 && u.kind === 'hero' && E.boonVals(u, 'noPull').length) return 0;
  L.shoves++;
  if (E.isHidden(u)) {
    delete u.states.Hidden; // breakHidden (private): being moved breaks Hidden
    E.fx(m, { t: 'reveal', ent: u.uid });
  }
  return moveBy(L, u, P(L, from), n * SPACE, sign);
}

/* ───────────────────────────── the one door to T.damage ─────────────────────────────
 * T.damage is called as it is. Four things in it read the board; each is lifted out of the unit before the
 * call and done on the land after it (docs/engine-mission-api.md, "T.damage"):
 *   Thorns `push`         → pushAway            the land shoves the striker
 *   Preempt `reposition`  → B.walkNeighbors     the land steps the pilot away
 *   a rider's vehicle     → T.hitHull → T.wreck the hull is held high for the call, then lowered by what it took
 *   a carried crate       → m.board.nodes[pos]  the land drops the crate where the pilot fell
 * T.damage also hits the dead and the downed again if asked to, so the door refuses them.
 */
const BIG = 1e9;
function hurt(m, L, src, tgt, n, opts) {
  opts = opts || {};
  if (!tgt) return 0;
  if ((tgt.kind === 'enemy' && !tgt.alive) || (tgt.kind === 'hero' && tgt.downed) || (tgt.kind === 'pet' && tgt.dead))
    return 0;
  const kind = opts.kind || 'melee';
  const linked = tgt.kind === 'decoy' ? null : E.linkedTo(m, tgt); // the Link carries the blow on as true damage
  const lifted = [tgt].concat(linked ? [linked] : []).map((u) => {
    const o = { u, step: 0, crate: 0, hull: null, hullWas: 0 };
    const pre = u.states && u.states.Preempt;
    if (pre && pre.reposition) ((o.step = pre.reposition), delete pre.reposition);
    if (u.kind === 'hero' && u.carrying) ((o.crate = u.carrying), (u.carrying = 0));
    if (u.kind === 'hero' && u.ride != null) {
      o.hull = E.vehicleOf(m, u);
      if (o.hull && o.hull.hull < BIG / 2) ((o.hullWas = o.hull.hull), (o.hull.hull = BIG));
      else o.hull = null; // the other rider of the same vehicle already lifted it
    }
    return o;
  });
  let kb = 0;
  const th = tgt.states && tgt.states.Thorns;
  if (th && th.next && th.push && kind === 'melee' && src && src.kind === 'enemy') ((kb = th.push), delete th.push);

  const dealt = E.damage(m, src, tgt, n, opts);

  if (kb) {
    const now = tgt.states.Thorns;
    if (now && now.next) now.push = kb; // the blow never reached the Thorns (Stasis, a miss): they wait
    else if (src.alive && src.hp > 0) shove(m, L, src, tgt, kb, -1);
  }
  for (const o of lifted) {
    const u = o.u;
    if (o.step) {
      if (u.states.Preempt) u.states.Preempt.reposition = o.step; // not spent: the blow was fully blunted
      else if (u.kind === 'hero' && u.ride == null && src) ((L.steps += 1), moveBy(L, u, P(L, src), o.step * SPACE, -1));
    }
    if (o.crate) {
      if (u.downed) L.crates++; // the land sets a crate down where the pilot fell
      else u.carrying = o.crate;
    }
    if (o.hull) {
      const took = BIG - o.hull.hull;
      o.hull.hull = Math.max(0, o.hullWas - took);
      if (took > 0) E.fx(m, { t: 'hull', vehicle: o.hull.uid, amount: took, pos: null });
      if (o.hull.hull === 0) wreck(m, L, o.hull);
    }
  }
  return dealt;
}
/** T.wreck (src/engine/vehicles.js) without the graph: the vehicle is gone and its riders stand where it was. */
function wreck(m, L, v) {
  const riders = E.ridersOf(m, v);
  m.vehicles = m.vehicles.filter((x) => x !== v);
  m.stats.wrecks = (m.stats.wrecks || 0) + 1;
  E.say(m, `The ${E.vehicleDef(v).name} is wrecked!`, 'enemy');
  for (const r of riders) {
    for (const k of Object.keys(r.states)) if (r.states[k] && r.states[k].ride) delete r.states[k]; // rideOff
    delete r.ride;
    L.pos.set(r.uid, { x: P(L, v).x, z: P(L, v).z });
    E.say(m, `${r.name} is thrown clear.`, 'enemy');
  }
  E.fx(m, { t: 'wreck', vehicle: v.uid, pos: null });
  L.wrecks++;
}

/* ───────────────────────────── a beat begins (T.beginRound, without the board) ───────────────────────────── */
/** One pilot's beat start, step by step: what T.heroTurnStart does before it looks at the board. */
function pilotBeatStart(m, h) {
  E.slideTrack(h, 1);
  for (const v of E.boonVals(h, 'roundStart')) if (v.round === m.round && v.hasten) E.slideTrack(h, v.hasten);
  for (const en of h.states.Engines || []) {
    if (en.kind === 'regen') {
      const b = h.hp;
      h.hp = Math.min(h.maxHp, h.hp + en.val);
      if (h.hp > b) {
        E.say(m, `${h.name} regenerates ${h.hp - b}.`, 'hero');
        E.fx(m, { t: 'heal', ent: h.uid, amount: h.hp - b });
      }
      if (en.cleanse) ['Anchored', 'Weak'].forEach((k) => delete h.states[k]);
    } else if (en.kind === 'draw') {
      if (en.mintAlt) E.mint(h, en.face || 'C', en.mintAlt);
      else E.draw(h, en.face || 'C', en.val || 1);
      E.say(m, `${h.name}'s engine yields ${en.face || 'C'}.`, 'hero');
    } else if (en.kind === 'ap') E.mint(h, 'AP', en.val || 1);
  }
  if (!h.rolledAhead) E.rollDice(m, h);
}
/** The two instincts T.heroTurnStart resolves on the board, resolved on the land: keen and spot. */
function pilotSenses(m, L, h) {
  if (E.boonVals(h, 'keen').length)
    for (const e of E.liveEnemies(m))
      if (E.isHidden(e) && dist(L, h, e) <= MELEE) {
        delete e.states.Hidden; // breakHidden (private)
        E.say(m, `${e.name} is revealed (keen sense).`);
        E.fx(m, { t: 'reveal', ent: e.uid });
      }
  for (const r of E.boonVals(h, 'spot')) {
    const near = nearest(
      L,
      h,
      E.liveEnemies(m).filter((e) => !E.isHidden(e) && dist(L, h, e) <= (r + 0.5) * SPACE),
    );
    if (near && !(near.states.Marked && near.states.Marked.next)) E.markUnit(m, near, { next: 2 });
  }
}
/** A foe's intent in the engine's own shape, chosen by distance over the land instead of T.chooseIntents. */
function chooseIntents(m, L) {
  for (const e of E.liveEnemies(m)) {
    if (e.hy && e.hy.cd > 0) e.hy.cd--; // a hybrid card cools a beat at a time
    if (e.states.Fixed && e.states.Fixed.intent) {
      e.intent = JSON.parse(J(e.states.Fixed.intent));
      continue;
    }
    const t = nearest(L, e, E.liveHeroes(m).concat(m.decoys, E.exposedPets(m)));
    const blow = (ab) => ['melee', 'los', 'area', 'teleStrike'].includes(ab.kind);
    let key = null;
    let hy = false;
    if (e.hy && e.hy.cd <= 0)
      for (const f of E.foeHybridFaces(e)) {
        const ab = f.ab;
        const ok = blow(ab)
          ? !!t
          : ab.kind === 'ward'
            ? !e.states.Shield && e.hp < e.maxHp * 0.75
            : ab.kind === 'mend'
              ? e.maxHp - e.hp >= ab.heal
              : ab.kind === 'veil'
                ? !E.isHidden(e) && !!t
                : false;
        if (ok) ((key = f.key), (hy = true));
        if (ok) break;
      }
    if (!key) {
      const A = E.ENEMIES[e.type].abilities;
      const keys = Object.keys(A).filter((k) => (blow(A[k]) ? !!t : true));
      key = keys.find((k) => k !== e.lastKey) || keys[0] || null; // a foe with two moves alternates
    }
    if (!key) {
      e.intent = null;
      continue;
    }
    const ab = E.enemyAbility(e, key);
    const aimed = blow(ab) || ab.kind === 'move';
    e.intent = {
      key,
      target: aimed && t ? t.uid : null,
      targetName: aimed && t ? t.name : null,
      label: `${ab.n}${aimed && t ? ' → ' + t.name : ''}`,
      dmg: ab.dmg ? E.enemyDmg(e, ab) : 0,
      kind: ab.kind,
    };
    if (hy) e.intent.hy = true;
  }
}
function beatStart(C) {
  const { m, L, S } = C;
  m.round += 1;
  if (m.vehicles) m.vehicles.forEach((v) => (v.used = []));
  m.phase = 'hero';
  E.say(m, `— Round ${m.round} —`, 'sys');
  // waves: the engine's own draws from its own stream, on the land's spots
  for (const sp of m.spawns) {
    if (m.round < sp.startRound) continue;
    if (m.enemies.filter((e) => e.alive && e.spawned).length >= sp.max) continue;
    const foes = E.stream(m.rngs, 'foes');
    const spots = foes.shuffle(sp.nodes);
    const count = m.tier >= 2 && m.round % 2 === 0 ? 2 : 1;
    for (let i = 0; i < count && i < spots.length; i++) {
      const e = step(C, 'spawnEnemy', () => E.spawnEnemy(m, foes.pick(sp.pool), m.tier, null));
      if (!e) continue;
      e.spawned = true;
      m.spawnedCount++;
      L.pos.set(e.uid, { x: L.spots[spots[i]].x, z: L.spots[spots[i]].z });
      E.fx(m, { t: 'spawn', ent: e.uid, pos: null });
      seen(S, 'foes risen in waves');
    }
  }
  for (const e of E.liveEnemies(m))
    if (e.spawnEvery && ++e.spawnCounter >= e.spawnEvery) {
      e.spawnCounter = 0;
      const b = step(C, 'spawnEnemy', () =>
        E.spawnEnemy(m, E.ENEMIES[e.type].spawns, Math.max(1, m.tier - 1), null),
      );
      if (b) L.pos.set(b.uid, { x: P(L, e).x + SPACE, z: P(L, e).z });
    }
  step(C, 'chooseIntents (land)', () => chooseIntents(m, L));
  m.heroes.forEach((h, i) => {
    h.rested = false;
    h.freeMove = 0;
    h.roundFlags = { struck: false };
    if (h.downed) return;
    // the same beat start two ways: T.heroTurnStart on a view of the mission that holds no foes (so its two
    // board lines find nothing), and the steps one by one. They must leave the same mission.
    const ref = T.clone(m);
    let refThrew = null;
    try {
      E.heroTurnStart(Object.assign({}, ref, { enemies: [] }), ref.heroes[i]);
    } catch (err) {
      refThrew = err.message;
    }
    step(C, 'beat start', () => pilotBeatStart(m, h));
    expect(S, 'T.heroTurnStart on a foe-less view = slideTrack + roundStart + Engines + rollDice', refThrew || J(ref) === J(m), true);
    step(C, 'senses (land)', () => pilotSenses(m, L, h));
  });
  for (const h of m.heroes) delete h.rolledAhead;
  m.fx.push({ t: 'round', round: m.round });
}

/* ───────────────────────────── a pilot acts ───────────────────────────── */
const num = (x, p, e) => (typeof x === 'function' ? x(p, e) : x);
/** Verbs T.applyEffect resolves with no geometry when the face names nobody but its own pilot. */
const SELF_VERBS = new Set(['shield', 'hidden', 'empower', 'thorns', 'engine', 'heal', 'haste', 'mint', 'draw', 'morph', 'hover', 'hazardImmune', 'rewind']);
const selfOnly = (f) =>
  SELF_VERBS.has(f.v) && !f.party && !f.ally && !f.allyRange && !f.target && !f.area && !f.radius && !f.clock && (!f.who || f.who === 'self');
function spendDiceAsAP(C, h, need) {
  while (E.apValue(h) < need) {
    const ways = E.apSpends(h);
    if (!ways.length) return false;
    const r = step(C, 'spendAsAP', () => E.spendAsAP(C.m, h, ways[0]));
    if (!r || !r.ok) return false;
    seen(C.S, 'dice spent as AP');
  }
  return true;
}
/** The cost-and-track half of T.playFace, with none of its targeting: what a real-time cast calls. */
function castCostAndTrack(C, h, cid, fk) {
  const { m, S } = C;
  const card = T.CARD[cid];
  const face = card[fk];
  const elt = face.elt || card.el;
  const eln = face.el || 0;
  step(C, 'pay', () => E.pay(h, face.ap, elt, eln));
  E.fx(m, { t: 'play', hero: h.uid, card: cid, face: fk });
  const how = step(C, 'commit', () => E.commit(h, cid, face.dur || 0, face.cd || 0, face.n));
  if (face.burn) {
    h.track = h.track.filter((t) => t.card !== cid);
    h.track.push({ card: cid, phase: 'burnt', left: 0, cd: 0, note: 'burnt' });
  }
  const onTrack = h.track.some((t) => t.card === cid);
  expect(S, 'a committed face is off the hand for its duration and cooldown (or free, by Freecast)', how === 'free' ? !onTrack || face.burn : onTrack && !E.inHand(h, cid), true);
  if (E.isEthFace(fk) && E.AIR_ELS.includes(elt)) step(C, 'leaveInAir', () => E.leaveInAir(m, elt));
  seen(S, E.isEthFace(fk) ? 'Ethereal faces paid and committed' : 'Physical faces paid and committed');
  return how;
}
function pilotActs(C, h, beat) {
  const { m, L, S } = C;
  if (h.downed || h.rested || m.over) return;
  const foes = () => E.liveEnemies(m);
  // the element die of the next roll: the player's choice, by kind
  const own = E.diceSet(h).filter((k) => k !== 'plain');
  if (own.length) step(C, 'setRollPick', () => E.setRollPick(h, [own[beat % own.length]]));
  // walk: home to the beacon if there is one, else toward the nearest foe
  if (!unmoved(h)) {
    const f = nearest(L, h, foes());
    if (L.beacon) moveBy(L, h, L.beacon, 2 * SPACE, 1);
    else if (f) moveBy(L, h, P(L, f), 2 * SPACE, 1);
  }
  // Rally, the land's way: beside a downed ally, 2 AP, up with 8 (T.rally reads the board for "beside")
  const down = m.heroes.find((x) => x.downed);
  if (down && down !== h) {
    L.pos.set(h.uid, { x: P(L, down).x + 0.9 * SPACE, z: P(L, down).z });
    if (spendDiceAsAP(C, h, E.RULES.RALLY_AP)) {
      step(C, 'pay (Rally)', () => E.pay(h, E.RULES.RALLY_AP));
      down.downed = false;
      down.hp = E.RULES.RALLY_HP;
      E.say(m, `${h.name} rallies ${down.name} back to their feet (${E.RULES.RALLY_HP}).`, 'sys');
      E.fx(m, { t: 'revive', ent: down.uid });
      step(C, 'checkEnd', () => E.checkEnd(m));
      seen(S, 'pilots rallied in play');
    }
  }
  // one affordable face: every card in hand, every face that is awake and can be paid for
  const options = [];
  const nearly = [];
  for (const cid of h.cards) {
    if (!E.inHand(h, cid)) continue;
    for (const fk of E.faceKeys(cid)) {
      const card = T.CARD[cid];
      const face = card[fk];
      if (!face || !E.faceAwake(h, cid, fk) || card.pet) continue;
      const elt = face.elt || card.el;
      if (E.canPay(h, face.ap, elt, face.el || 0)) options.push([cid, fk]);
      else if (E.payableAsAP(h, face.ap, elt, face.el || 0)) nearly.push([cid, fk]);
    }
  }
  // with a foe in reach a face that strikes comes first; otherwise the faces take turns
  const inReach = (cid, fk) =>
    T.CARD[cid][fk].fx.some((f) => f.v === 'strike' && foes().some((x) => dist(L, h, x) <= (f.kind === 'los' || f.kind === 'any' ? ZONE : MELEE)));
  const first = (list) => list.filter(([cid, fk]) => inReach(cid, fk));
  let play = options.length ? (first(options).length ? first(options) : options)[(beat + h.uid) % (first(options).length || options.length)] : null;
  if (!play && nearly.length) {
    const [cid, fk] = (first(nearly).length ? first(nearly) : nearly)[beat % (first(nearly).length || nearly.length)];
    const face = T.CARD[cid][fk];
    if (spendDiceAsAP(C, h, face.ap) && E.canPay(h, face.ap, face.elt || T.CARD[cid].el, face.el || 0)) play = [cid, fk];
  }
  if (play) {
    const [cid, fk] = play;
    const card = T.CARD[cid];
    const face = card[fk];
    const p = E.heroP(h, cid);
    const e = E.heroE(h, cid);
    castCostAndTrack(C, h, cid, fk);
    // the effect half belongs to the land. Here: a strike finds the nearest foe in reach through the one door,
    // and a verb that names nobody but the pilot is handed to T.applyEffect as it is.
    for (const f of face.fx) {
      if (m.over) break;
      if (f.v === 'strike') {
        const reach = f.kind === 'melee' || f.kind === 'area' || f.kind === 'adj' ? MELEE : ZONE;
        const kind = f.kind === 'melee' || f.kind === 'los' || f.kind === 'area' || f.kind === 'any' ? f.kind : 'melee';
        const t = nearest(
          L,
          h,
          foes().filter((x) => dist(L, h, x) <= reach),
        );
        const dmg = num(f.dmg, p, e) || 0;
        if (t && dmg > 0) {
          const d = step(C, 'damage (pilot strikes)', () =>
            hurt(m, L, h, t, dmg, { kind, strike: true, pierce: !!f.pierce, label: 'strikes' }),
          );
          seen(S, 'pilot blows through T.damage');
          if (d > 0 && !t.alive) seen(S, 'foes destroyed in play');
          step(C, 'checkEnd', () => E.checkEnd(m));
        }
      } else if (selfOnly(f)) {
        step(C, `applyEffect ${f.v} (self)`, () => E.applyEffect(m, h, f, { P: p, E: e, card, faceKey: fk }));
        seen(S, 'self verbs run by T.applyEffect');
      }
    }
  }
  // basic actions with what is left (T.BASIC; they never go on the track): Strike while a foe is beside the
  // pilot, spare etherions spent as AP for it; then Brace
  const B0 = E.BASIC_BY.strike;
  for (let n = 0; n < 3 && !m.over; n++) {
    const beside = nearest(
      L,
      h,
      foes().filter((x) => dist(L, h, x) <= MELEE),
    );
    if (!beside || !spendDiceAsAP(C, h, B0.ap)) break;
    step(C, 'pay (basic Strike)', () => E.pay(h, B0.ap));
    const d = step(C, 'damage (basic Strike)', () => hurt(m, L, h, beside, num(B0.fx[0].dmg, 0, 0), { kind: 'melee', strike: true, label: 'strikes' }));
    seen(S, 'pilot blows through T.damage');
    if (d > 0 && !beside.alive) seen(S, 'foes destroyed in play');
    step(C, 'checkEnd', () => E.checkEnd(m));
  }
  const B1 = E.BASIC_BY.brace;
  if (!m.over && !h.downed && !h.states.Shield && E.canPay(h, B1.ap)) {
    step(C, 'pay (basic Brace)', () => E.pay(h, B1.ap));
    step(C, 'applyEffect shield (basic Brace)', () => E.applyEffect(m, h, B1.fx[0], { P: 0, E: 0 }));
    seen(S, 'basic Braces');
  }
  // Valve when one of each is banked; and keep the pool from running dry: a banked die goes back by hand
  if (step(C, 'valve', () => E.valve(m, h))) seen(S, 'valves in play');
  while (h.pool < E.RULES.ROLL && h.held.length) {
    const i = h.held.findIndex((f) => f !== 'AP' && f !== 'AP2');
    step(C, 'dump', () => E.dump(m, h, i >= 0 ? i : 0));
    seen(S, 'dice dumped to keep the roll whole');
  }
}

/* ───────────────────────────── the downbeat ───────────────────────────── */
/** `hit` of src/engine/ai.js: the blow through the door, then its riders. */
function foeHits(C, e, ab, t, opts) {
  const { m, L, S } = C;
  const o = Object.assign({ kind: ab.kind === 'area' ? 'area' : ab.kind === 'los' ? 'los' : 'melee', label: `uses ${ab.n} on` }, opts || {});
  const dealt = step(C, 'damage (foe strikes)', () => hurt(m, L, e, t, E.enemyDmg(e, ab), o)) || 0;
  seen(S, 'foe blows through T.damage');
  if ((t.kind === 'hero' && !t.downed) || (t.kind === 'pet' && !t.dead)) {
    if (ab.push) shove(m, L, t, e, ab.push, -1);
    if (ab.anchor && !t.states.StatusImmune) E.anchorEnt(m, t, ab.anchor);
    if (ab.weaken && !t.states.StatusImmune) {
      const cur = t.states.Weak;
      t.states.Weak = { v: Math.max(ab.weaken, cur ? cur.v : 0), t: 1 };
    }
  } else if (t.kind === 'hero' && t.downed) seen(S, 'pilots downed in play');
  if (ab.heal && dealt > 0) {
    e.hp = Math.min(e.maxHp, e.hp + ab.heal);
    E.linkHeal(m, e, ab.heal);
  }
  return dealt;
}
/** T.enemyPhase with distances over the land in place of the graph. */
function foesResolve(C) {
  const { m, L } = C;
  const targetOf = (uid) =>
    E.liveHeroes(m).find((h) => h.uid === uid) || m.decoys.find((d) => d.uid === uid) || E.exposedPets(m).find((p) => p.uid === uid) || null;
  for (const e of m.enemies.slice()) {
    if (!e.alive || m.over) continue;
    const I = e.intent;
    if (!I) continue;
    const ab = E.enemyAbility(e, I.key);
    if (!ab) continue;
    if (I.hy) e.hy.cd = ab.cdr; // the hybrid card goes away for its face's cooldown and a beat more
    e.lastKey = I.key;
    e.bracedRecently = false;
    let t = I.target != null ? targetOf(I.target) : null;
    if (t && t.kind === 'hero' && (t.downed || t.states.Stasis)) t = null;
    const walk = () => t && !E.isAnchored(e) && moveBy(L, e, P(L, t), e.speed * SPACE, 1);
    if (ab.kind === 'melee' || ab.kind === 'teleStrike') {
      if (t) {
        walk();
        if (dist(L, e, t) <= MELEE) {
          const wasHidden = E.isHidden(e);
          foeHits(C, e, ab, t, { ambush: !!ab.ambush && wasHidden });
          if (wasHidden) delete e.states.Hidden;
          if (ab.kind === 'teleStrike') e.readyLance = false;
        }
      }
    } else if (ab.kind === 'los') {
      if (t && dist(L, e, t) > ZONE) walk();
      if (t && dist(L, e, t) <= ZONE) {
        if (ab.pull && t.kind === 'hero') shove(m, L, t, e, ab.pull, 1);
        foeHits(C, e, ab, t);
      }
    } else if (ab.kind === 'area') {
      const adj = E.liveHeroes(m)
        .concat(m.decoys, E.exposedPets(m))
        .filter((c) => dist(L, e, c) <= AREA);
      if (adj.length) adj.forEach((x) => foeHits(C, e, ab, x, { kind: 'area' }));
      else walk();
    } else if (ab.kind === 'brace') {
      e.shield = Math.max(e.shield, e.baseShield || 2);
      if (!e.baseShield) e.states.Shield = { v: 2, t: 2, all: true };
      e.bracedRecently = true;
    } else if (ab.kind === 'hide') {
      e.readyLance = true;
      if (!e.states.Located) e.states.Hidden = { t: 99, canMove: true };
    } else if (ab.kind === 'summon') {
      if (e.type !== 'spawner') {
        const b = step(C, 'spawnEnemy', () => E.spawnEnemy(m, 'biter', Math.max(1, m.tier - 1), null));
        if (b) L.pos.set(b.uid, { x: P(L, e).x - SPACE, z: P(L, e).z });
      }
    } else if (ab.kind === 'ward') e.states.Shield = { v: ab.ward, t: 2, all: true };
    else if (ab.kind === 'mend') e.hp = Math.min(e.maxHp, e.hp + ab.heal);
    else if (ab.kind === 'veil') {
      if (!e.states.Located) e.states.Hidden = { t: 2, canMove: true };
    } else if (ab.kind === 'move') walk();
    e.intent = null;
    step(C, 'checkEnd', () => E.checkEnd(m));
  }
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
/**
 * T.roundEnd in the engine's order with the board-bound steps handed to the land (`land.*`, each optional):
 * dusk, decoys, wind, hazards and Fields before; hold; the flood. Everything else is the engine's own lines.
 * `dmg(m, src, tgt, n, opts)` is the door Wounds bite through.
 */
function roundEndPort(m, land, dmg) {
  land = land || {};
  dmg = dmg || ((mm, s, t, n, o) => E.damage(mm, s, t, n, o));
  const unitBy = (uid) => m.heroes.find((h) => h.uid === uid) || m.enemies.find((e) => e.uid === uid) || (m.pets || []).find((p) => p.uid === uid) || null;
  m.phase = 'end';
  if (land.before) land.before(m); // dusk faces, decoy strikes, wind, hazards, Fields that spring at round end
  if (m.air) for (const k of E.AIR_ELS) if (m.air[k] > 0) m.air[k]--;
  for (const u of E.liveEnemies(m).concat(E.liveHeroes(m), E.livePets(m))) {
    const w = u.states.Wound;
    if (!w) continue;
    const owner = unitBy(w.owner);
    dmg(m, owner || null, u, w.n, { kind: 'true', trueDmg: true, label: `(${w.kind || 'wound'}) wounds` });
    if (w.heal && owner && owner.kind === 'hero' && !owner.downed) owner.hp = Math.min(owner.maxHp, owner.hp + w.heal);
    if (w.stay > 0) w.stay--;
    else w.n--;
    if (w.n <= 0) delete u.states.Wound;
  }
  for (const h of E.liveHeroes(m)) {
    const rw = h.states.Rewind;
    if (!rw) continue;
    const back = Math.min(rw.cap, rw.hp - h.hp);
    if (back > 0) {
      h.hp = Math.min(h.maxHp, h.hp + back);
      E.say(m, `${h.name} recovers ${back} of what the round took.`, 'hero');
    }
    delete h.states.Rewind;
  }
  if (land.hold) land.hold(m);
  if (m.clock && !m.won) {
    m.clock.value -= 1;
    if (m.clock.value <= 0 && m.clock.onZero === 'lose') {
      m.lost = true;
      E.say(m, 'The clock runs out.', 'sys');
    }
  }
  if (m.hazardSpread && !m.hazardSpread.dormant && !m.won) {
    if (m.hazardSpread.delayed > 0) {
      m.hazardSpread.delayed--;
      E.say(m, 'The flood is held back this round.', 'sys');
    } else if (land.flood) land.flood(m);
  }
  m.heroes.forEach(tickStates);
  E.livePets(m).forEach(tickStates);
  m.enemies
    .filter((e) => e.alive)
    .forEach((e) => {
      tickStates(e);
      if (e.baseShield && e.shield < e.baseShield && e.type === 'warden') e.shield = e.baseShield;
    });
  m.fields = m.fields.filter((f) => f.t == null || --f.t > 0);
  m.decoys = m.decoys.filter((d) => --d.t > 0);
  for (const e of E.liveEnemies(m))
    if (e.boss && e.shield > 0 && !m.enemies.some((x) => x.type === 'spawner' && x.alive)) {
      e.shield = 0;
      e.baseShield = 0;
      E.say(m, "With its Spawners gone, the Heart's shield gutters out.", 'sys');
      E.fx(m, { t: 'state', ent: e.uid, name: 'Shield' });
    }
  for (const e of E.liveEnemies(m))
    if (e.boss && e.phase === 1 && e.hp <= e.maxHp / 2) {
      e.phase = 2;
      e.shield = 0;
      e.baseShield = 0;
      E.say(m, 'THE HEART CRACKS. The Vault begins to drown — four rounds.', 'sys');
      m.clock = { value: 4, label: 'Rounds until the Vault drowns', onZero: 'lose' };
      if (m.hazardSpread) m.hazardSpread.dormant = false;
      m.enemies
        .filter((x) => x.type === 'spawner' && x.alive)
        .forEach((x) => {
          x.alive = false;
          E.say(m, `${x.name} collapses.`, 'sys');
        });
      E.fx(m, { t: 'phase2' });
    }
  E.checkEnd(m);
}
function downbeat(C) {
  const { m, L, S } = C;
  if (m.over) return;
  m.phase = 'enemy';
  for (const h of m.heroes) {
    h.temp = []; // minted dice evaporate with the pilots' part of the beat (T.finishRound)
    h.freeMove = 0;
  }
  foesResolve(C);
  if (m.over) return;
  step(C, 'round end (port)', () =>
    roundEndPort(
      m,
      {
        hold(mm) {
          const ob = mm.objective;
          if (!ob || ob.kind !== 'hold') return;
          if (E.liveHeroes(mm).some((h) => distTo(L, h, L.beacon) <= MELEE)) {
            ob.held++;
            seen(S, 'beats the beacon was held');
            if (ob.held >= ob.need) mm.won = true;
          }
        },
      },
      (mm, s, t, n, o) => hurt(mm, L, s, t, n, o),
    ),
  );
}

/* ───────────────────────────── steps and invariants ───────────────────────────── */
/** Run one engine step; note a throw; then every pilot must still hold fifteen dice. */
function step(C, tag, fn) {
  const { m, S } = C;
  S.steps++;
  let r;
  try {
    r = fn();
  } catch (err) {
    if (S.threw.length < 5) S.threw.push(`${tag}: ${err.message}`);
    else S.threw.push('…');
    return undefined;
  }
  for (const h of m.heroes) {
    if (h.pool + h.held.length !== T.RULES.POOL && S.broken.length < 5) S.broken.push(`${tag}: ${h.name} pool ${h.pool} + banked ${h.held.length}`);
    if (h.heldDie && h.heldDie.length !== h.held.length && S.broken.length < 5) S.broken.push(`${tag}: ${h.name} banked ${h.held.length} faces on ${h.heldDie.length} dice`);
  }
  return r;
}

/* ───────────────────────────── the cases: T.damage, exactly ─────────────────────────────
 * One case a beat, on a sparring foe risen for it (T.spawnEnemy with no position) and a pilot stripped to the
 * states the case sets; the pilot's own states and vitality are put back after. Expected numbers are worked out
 * here from the rule, not read back from the engine.
 */
function spar(C, type, tier, near, dx) {
  const e = step(C, 'spawnEnemy (sparring)', () => E.spawnEnemy(C.m, type, tier, null));
  e.states = {};
  e.spar = true;
  C.L.pos.set(e.uid, { x: P(C.L, near).x + (dx == null ? 0.8 * SPACE : dx), z: P(C.L, near).z });
  return e;
}
const retire = (list) => list.forEach((e) => ((e.alive = false), (e.intent = null))); // as the Heart retires its Spawners
const CASES = [
  function shield(C, h) {
    const { m, L, S } = C;
    const foe = spar(C, 'brute', 1, h);
    step(C, 'applyEffect shield', () => E.applyEffect(m, h, { v: 'shield', val: 2, dur: 1 }, { P: 0, E: 0 }));
    const v = 2 + E.boonSum(h, 'shieldBonus');
    expect(S, 'Shield: a self Shield is val + the shieldBonus hook', h.states.Shield, { v, t: 1, all: false });
    const hp = h.hp;
    expect(S, 'Shield: a melee blow of 5 loses the Shield value', hurt(m, L, foe, h, 5, { kind: 'melee' }), Math.max(0, 5 - v));
    expect(S, 'Shield: area goes round a Shield that is not "all"', hurt(m, L, foe, h, 5, { kind: 'area' }), 5);
    expect(S, 'Shield: vitality fell by exactly what T.damage returned', hp - h.hp, Math.max(0, 5 - v) + 5);
    step(C, 'applyEffect shield all', () => E.applyEffect(m, h, { v: 'shield', val: 2, dur: 1, all: true }, { P: 0, E: 0 }));
    expect(S, 'Shield: an "all" Shield stops area too', hurt(m, L, foe, h, 5, { kind: 'area' }), Math.max(0, 5 - v));
    retire([foe]);
  },
  function mark(C, h) {
    const { m, L, S } = C;
    const foe = spar(C, 'bulwark', 1, h);
    const sh = foe.shield;
    step(C, 'markUnit', () => E.markUnit(m, foe, { next: 2, pierce: true }));
    expect(S, 'Mark: the next blow deals +2 and, with pierce, ignores the foe Shield', hurt(m, L, h, foe, 3, { kind: 'melee' }), 5);
    expect(S, 'Mark: a next-hit Mark is spent by that blow', foe.states.Marked == null, true);
    step(C, 'markUnit', () => E.markUnit(m, foe, { each: 1, t: 2 }));
    expect(S, 'Mark: a lasting Mark adds to every blow, after which the Shield applies', hurt(m, L, h, foe, 3, { kind: 'melee' }), Math.max(0, 4 - sh));
    expect(S, 'Mark: a lasting Mark stays', foe.states.Marked, { each: 1, t: 2 });
    expect(S, 'Mark: a foe striking a Marked pilot gets nothing from it', (h.states.Marked = { next: 2 }) && hurt(m, L, foe, h, 3, { kind: 'melee' }), 3);
    retire([foe]);
  },
  function weak(C, h) {
    const { m, L, S } = C;
    const foe = spar(C, 'brute', 1, h);
    step(C, 'applyEffect weaken', () => E.applyEffect(m, h, { v: 'weaken', val: 2, dur: 2 }, { P: 0, E: 0, target: foe.uid }));
    expect(S, 'Weak: weaken on a chosen foe (ctx.target) sets Weak', foe.states.Weak, { v: 2, t: 2 });
    expect(S, 'Weak: a Weakened foe deals that much less', hurt(m, L, foe, h, 6, { kind: 'melee' }), 4);
    h.states.Weak = { v: 1, t: 1 }; // as a foe's Weaken rider writes it (ai.js `hit`)
    expect(S, 'Weak: a Weakened pilot deals that much less', hurt(m, L, h, foe, 4, { kind: 'melee' }), 3);
    retire([foe]);
  },
  function thorns(C, h) {
    const { m, L, S } = C;
    const foe = spar(C, 'brute', 1, h);
    step(C, 'applyEffect thorns', () => E.applyEffect(m, h, { v: 'thorns', val: 2, dur: 2 }, { P: 0, E: 0 }));
    const v = 2 + E.boonSum(h, 'thornsBonus');
    let hp = foe.hp;
    hurt(m, L, foe, h, 3, { kind: 'melee' });
    expect(S, 'Thorns: a melee striker takes the Thorns value', hp - foe.hp, v);
    hp = foe.hp;
    hurt(m, L, foe, h, 3, { kind: 'los' });
    expect(S, 'Thorns: a ranged striker takes nothing', hp - foe.hp, 0);
    // "the next striker takes N and is pushed": the push is the land's
    h.states = {};
    step(C, 'applyEffect thorns next', () => E.applyEffect(m, h, { v: 'thorns', val: 2, next: true, push: 1 }, { P: 0, E: 0 }));
    const before = dist(L, h, foe);
    const shoves = L.shoves;
    hp = foe.hp;
    hurt(m, L, foe, h, 3, { kind: 'melee' });
    expect(S, 'Thorns: the next striker takes it, once', [hp - foe.hp, h.states.Thorns == null], [v, true]);
    expect(S, 'Thorns: its push is lifted out of T.damage and done on the land', [L.shoves - shoves, dist(L, h, foe) > before], [1, true]);
    retire([foe]);
  },
  function preempt(C, h) {
    const { m, L, S } = C;
    const foe = spar(C, 'brute', 1, h);
    step(C, 'applyEffect shield next', () => E.applyEffect(m, h, { v: 'shield', val: 3, next: true, reflect: 2, reposition: 1 }, { P: 0, E: 0 }));
    const pv = h.states.Preempt ? h.states.Preempt.v : null;
    expect(S, 'Preempt: "Shield the next hit" is the Preempt state', h.states.Preempt && [h.states.Preempt.reflect, h.states.Preempt.reposition], [2, 1]);
    const hp = foe.hp;
    const steps = L.steps;
    expect(S, 'Preempt: the next blow loses its value', hurt(m, L, foe, h, 5, { kind: 'melee' }), Math.max(0, 5 - pv));
    expect(S, 'Preempt: it reflects onto a foe and is spent', [hp - foe.hp, h.states.Preempt == null], [2, true]);
    expect(S, 'Preempt: its step away is lifted out of T.damage and done on the land', L.steps - steps, 1);
    // a blow a Shield wholly stops never reaches the Preempt: it waits, with its step put back
    step(C, 'applyEffect shield', () => E.applyEffect(m, h, { v: 'shield', val: 9, dur: 1 }, { P: 0, E: 0 }));
    step(C, 'applyEffect shield next', () => E.applyEffect(m, h, { v: 'shield', val: 3, next: true, reposition: 1 }, { P: 0, E: 0 }));
    expect(S, 'Preempt: a blow the Shield stops leaves it waiting, step and all', [hurt(m, L, foe, h, 5, { kind: 'melee' }), h.states.Preempt && h.states.Preempt.reposition], [0, 1]);
    retire([foe]);
  },
  function link(C, h) {
    const { m, L, S } = C;
    const a = spar(C, 'brute', 2, h);
    const b = spar(C, 'brute', 2, h, -0.8 * SPACE);
    expect(S, 'Link: T.linkUnits joins two standing units', step(C, 'linkUnits', () => E.linkUnits(m, a, b, 2)), true);
    const hb = b.hp;
    const ha = a.hp;
    expect(S, 'Link: the blow lands', hurt(m, L, h, a, 4, { kind: 'melee' }), 4);
    expect(S, 'Link: the other takes the same, as true damage', [ha - a.hp, hb - b.hp], [4, 4]);
    const ally = m.heroes.find((x) => x !== h && !x.downed);
    if (ally) {
      const keep = [ally.states, ally.hp];
      ally.states = {};
      E.healUnit(m, ally, 99);
      step(C, 'linkUnits', () => E.linkUnits(m, h, ally, 2));
      const hp = ally.hp;
      hurt(m, L, a, h, 3, { kind: 'melee' });
      expect(S, 'Link: two Linked pilots share a blow', hp - ally.hp, 3);
      ally.states = keep[0];
      ally.hp = keep[1];
    }
    retire([a, b]);
  },
  function pierce(C, h) {
    const { m, L, S } = C;
    const foe = spar(C, 'bulwark', 1, h);
    const sh = foe.shield;
    expect(S, 'Pierce: a Bulwark rises with its own Shield', sh > 0, true);
    expect(S, 'Pierce: a plain blow loses the foe Shield', hurt(m, L, h, foe, 5, { kind: 'melee' }), 5 - sh);
    expect(S, 'Pierce: a piercing blow does not', hurt(m, L, h, foe, 5, { kind: 'melee', pierce: true }), 5);
    expect(S, 'Pierce: nor does true damage', hurt(m, L, h, foe, 5, { kind: 'true', trueDmg: true }), 5);
    retire([foe]);
  },
  function area(C, h) {
    const { m, L, S } = C;
    const inA = [spar(C, 'brute', 1, h, 0.5 * SPACE), spar(C, 'brute', 1, h, -0.5 * SPACE), spar(C, 'bulwark', 1, h, 0.9 * SPACE)];
    const out = spar(C, 'brute', 1, h, 3 * SPACE);
    const warden = spar(C, 'warden', 1, h, 1.0 * SPACE);
    const hp = out.hp;
    // the land decides who an area reaches; T.damage is called once for each of them
    const reached = m.enemies.filter((e) => e.alive && e.spar && dist(L, h, e) <= AREA);
    const dealt = reached.map((e) => hurt(m, L, h, e, 3, { kind: 'area' }));
    expect(S, 'Area: the land picks who is in it', [reached.length, hp - out.hp], [4, 0]);
    expect(S, 'Area: it goes round a foe Shield, except a Warden (or a boss)', dealt, [3, 3, 3, Math.max(0, 3 - warden.shield)]);
    retire(inA.concat([out, warden]));
  },
  function kill(C, h) {
    const { m, L, S } = C;
    const foe = spar(C, 'brute', 1, h);
    const k = [m.stats.kills, h.stats.kills];
    const raw = foe.hp + 4;
    expect(S, 'Kill: T.damage returns the blow, not what vitality was left', hurt(m, L, h, foe, raw, { kind: 'melee' }), raw);
    expect(S, 'Kill: the foe is gone and counted, for the mission and the pilot', [foe.alive, m.stats.kills - k[0], h.stats.kills - k[1]], [false, 1, 1]);
    expect(S, 'Kill: the door refuses a blow on the dead', hurt(m, L, h, foe, 3, { kind: 'melee' }), 0);
    const hp = foe.hp;
    expect(S, 'Kill: T.damage itself would strike the dead again (why the door refuses)', [E.damage(m, h, foe, 3, { kind: 'melee' }), hp - foe.hp, m.stats.kills - k[0]], [3, 3, 1]);
  },
  function downAndRally(C, h) {
    const { m, L, S } = C;
    const foe = spar(C, 'brute', 1, h);
    const rises = E.boonVals(h, 'autoRevive')[0] && !m.secondWindUsed ? E.boonVals(h, 'autoRevive')[0] : 0;
    const banked = h.held.slice();
    step(C, 'mint', () => E.mint(h, 'AP', 1));
    step(C, 'applyEffect shield', () => E.applyEffect(m, h, { v: 'shield', val: 1, dur: 1 }, { P: 0, E: 0 }));
    step(C, 'damage (downing blow)', () => hurt(m, L, foe, h, h.hp + 9, { kind: 'true', trueDmg: true }));
    if (rises) {
      expect(S, 'Down: an autoRevive hook raises the pilot once a mission instead', [h.downed, h.hp, m.secondWindUsed], [false, rises, true]);
      step(C, 'damage (downing blow)', () => hurt(m, L, foe, h, h.hp + 9, { kind: 'true', trueDmg: true }));
    }
    expect(S, 'Down: at 0 the pilot is downed, states and minted dice cleared', [h.downed, h.hp, h.states, h.temp], [true, 0, {}, []]);
    expect(S, 'Down: banked dice stay banked, and the fifteen hold', [h.held, h.pool + h.held.length], [banked, T.RULES.POOL]);
    expect(S, 'Down: the door refuses a blow on the downed', hurt(m, L, foe, h, 3, { kind: 'melee' }), 0);
    const ally = m.heroes.find((x) => x !== h && !x.downed);
    if (ally) {
      // Rally: 2 AP from a pilot beside them (by the land), up with 8. A Lend's worth of AP if the ally is dry.
      if (!spendDiceAsAP(C, ally, E.RULES.RALLY_AP)) step(C, 'mint', () => E.mint(ally, 'AP', E.RULES.RALLY_AP - E.apValue(ally)));
      const ap = E.apValue(ally);
      step(C, 'pay (Rally)', () => E.pay(ally, E.RULES.RALLY_AP));
      h.downed = false;
      h.hp = E.RULES.RALLY_HP;
      E.fx(m, { t: 'revive', ent: h.uid });
      expect(S, 'Rally: 2 AP paid, the pilot stands with 8', [ap - E.apValue(ally), h.downed, h.hp], [E.RULES.RALLY_AP, false, E.RULES.RALLY_HP]);
    } else {
      expect(S, 'Rally (solo): T.healUnit raises a downed pilot with the amount healed', [step(C, 'healUnit', () => E.healUnit(m, h, E.RULES.RALLY_HP)), h.downed], [E.RULES.RALLY_HP, false]);
    }
    step(C, 'checkEnd', () => E.checkEnd(m));
    expect(S, 'Rally: the mission goes on', m.over, false);
    retire([foe]);
  },
  function dice(C, h) {
    const { m, S } = C;
    while (h.pool < 4 && h.held.length) step(C, 'dump', () => E.dump(m, h, h.held.length - 1));
    const got = ['M', 'C', 'S', 'T'].map((f) => step(C, 'draw', () => E.draw(h, f, 1)));
    expect(S, 'Dice: T.draw banks a die showing the face asked for', got, [1, 1, 1, 1]);
    const o = E.omniCount(h);
    expect(S, 'Dice: T.valve folds one of each etherion into an Omni', [step(C, 'valve', () => E.valve(m, h)), E.omniCount(h) - o], [true, 1]);
    const ap = E.apValue(h);
    const way = E.apSpends(h).find((w) => w.length === 1);
    expect(S, 'Dice: a banked Omni is spent as 1 AP (minted)', [way && step(C, 'spendAsAP', () => E.spendAsAP(m, h, way)), E.apValue(h) - ap], [{ ok: true }, 1]);
    step(C, 'mint', () => E.mint(h, 'C', 1));
    expect(S, 'Dice: a minted etherion pays an Ethereal cost', E.canPay(h, 1, 'C', 1), true);
    const banked = h.held.length;
    step(C, 'pay', () => E.pay(h, 1, 'C', 1));
    expect(S, 'Dice: T.pay takes minted dice before banked ones', [h.temp.includes('C'), banked - h.held.length <= 1], [false, true]);
    if (h.held.length) {
      const n = h.held.length;
      step(C, 'rerollHeld', () => E.rerollHeld(m, h, [0]));
      expect(S, 'Dice: T.rerollHeld rolls a banked die where it lies', h.held.length, n);
    }
    if (h.held.length) {
      const pool = h.pool;
      expect(S, 'Dice: T.dump puts a banked die back in the pool', [step(C, 'dump', () => E.dump(m, h, h.held.length - 1)), h.pool - pool], [true, 1]);
    }
    expect(S, 'Dice: a broken count is refused by the engine itself', (() => {
      const c = T.clone(h);
      c.pool++;
      try {
        E.pay(c, 0);
        return 'no throw';
      } catch (err) {
        return /invariant/.test(err.message);
      }
    })(), true);
  },
];
function runCase(C, beat) {
  const { m, S } = C;
  if (m.over) return;
  const h = m.heroes.find((x) => !x.downed);
  if (!h) return;
  const fn = CASES[(beat - 1) % CASES.length];
  const keep = { states: h.states, hp: h.hp, temp: h.temp.slice() };
  h.states = {};
  E.healUnit(m, h, 99);
  try {
    fn(C, h);
  } catch (err) {
    if (S.threw.length < 5) S.threw.push(`case ${fn.name}: ${err.message}`);
  }
  seen(S, 'case ' + fn.name);
  if (!h.downed) {
    h.states = keep.states;
    h.hp = Math.max(1, Math.min(keep.hp, h.maxHp));
    h.temp = keep.temp;
  }
  m.enemies.forEach((e) => e.spar && e.alive && retire([e]));
}

/* ───────────────────────────── missions ───────────────────────────── */
function newRun(ids, seed) {
  const run = E.newRun(seed);
  if (ids.length > 1) run.party = E.newParty(ids.length);
  for (const id of ids) {
    const h = E.heroFromPrebuilt(
      run,
      E.PREBUILTS.find((p) => p.id === id),
    );
    E.awaken(h);
    run.heroes.push(h);
  }
  E.startMap(run);
  return run;
}
function stopOf(run, type) {
  for (const row of run.map.rows) for (const id of row) if (run.map.all[id].type === type) return run.map.all[id];
  throw new Error('the Tide Map has no ' + type);
}
/** A mission from a real spec: the saved sample when it is there (a spec is plain data), else the run's own. */
function startMission(ids, type, seed, sampleFile) {
  const run = newRun(ids, seed);
  const file = sampleFile && path.join(LANDFALL, 'docs', 'samples', sampleFile);
  if (file && fs.existsSync(file)) {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { run, m: E.startMission(run, s.spec, s.archetype, s.tier, s.seed), src: 'docs/samples/' + sampleFile };
  }
  const node = stopOf(run, type);
  const { spec, seed: ms } = E.missionSpec(run, type, node.tier, null, node.id);
  return { run, m: E.startMission(run, spec, type, node.tier, ms), src: 'T.missionSpec' };
}
const PLAN = [
  [['cavitt', 'ossa'], 'elite', 20261204, 'spec.pair.elite.json'],
  [['cavitt'], 'swarm', 20261204, 'spec.solo.swarm.json'],
  [['cavitt', 'ossa'], 'boss', 20261204, 'spec.pair.boss.json'],
  [['kess', 'mycel', 'veil'], 'elite', 11, null],
  [['marish', 'veil'], 'swarm', 12, null],
  [['cavitt', 'ossa', 'kess'], 'boss', 13, null],
];
const BEATS = 30;

function playBeat(C, beat) {
  if (C.m.round > 1 || C.begun) beatStart(C);
  else {
    // beat 1 was begun by T.startMission (dice rolled, foes' intents chosen on the board): the land re-chooses
    step(C, 'chooseIntents (land)', () => chooseIntents(C.m, C.L));
    for (const h of C.m.heroes) if (!h.downed) step(C, 'senses (land)', () => pilotSenses(C.m, C.L, h));
  }
  C.begun = true;
  for (const h of C.m.heroes) pilotActs(C, h, beat);
  runCase(C, beat);
  downbeat(C);
}
const cloneLand = (L) => Object.assign({}, L, { pos: new Map([...L.pos].map(([k, v]) => [k, { x: v.x, z: v.z }])), beacon: L.beacon && { x: L.beacon.x, z: L.beacon.z } });

/** The whole run: missions one after another, board-free, until BEATS beats have been played. */
function soak(spy) {
  const S = newStats();
  const out = { S, beats: 0, missions: [], finals: [], resumed: [] };
  for (let i = 0; out.beats < BEATS; i++) {
    const [ids, type, seed, sample] = PLAN[i % PLAN.length];
    spy.on = false;
    const { m, src } = startMission(ids, type, seed + Math.floor(i / PLAN.length), sample);
    const L = takeBoardAway(m);
    spy.on = true;
    const C = { m, L, S, begun: false };
    let played = 0;
    while (!m.over && out.beats < BEATS) {
      out.beats++;
      played++;
      if (played === 3) {
        // a copy made mid-mission plays the next beat exactly as the original does (plain data, no hidden state)
        const C2 = { m: T.clone(m), L: cloneLand(L), S: newStats(), begun: true };
        playBeat(C2, out.beats);
        playBeat(C, out.beats);
        out.resumed.push(J(C2.m) === J(m));
        continue;
      }
      playBeat(C, out.beats);
    }
    let plain = true;
    try {
      plain = J(T.clone(m)) === J(m) && J(JSON.parse(J(m))) === J(m);
    } catch (err) {
      plain = false;
    }
    out.missions.push(`${type} ×${ids.length} (${src}): ${played} beat${played === 1 ? '' : 's'}, ${m.over ? (m.won ? 'won' : 'lost') : 'still going'}`);
    out.finals.push(J(m));
    expect(S, 'the mission is still plain data, with no board and no positions in it', [plain, m.board, m.heroes.concat(m.enemies).every((u) => u.pos === null)], [true, null, true]);
  }
  spy.on = false;
  return out;
}

/* ═════════════════════════════ run ═════════════════════════════ */
console.log(`# mission-api.check — engine: ${from} (Tumult save version ${T.SAVE_VERSION})`);

/* 1. the board-free run, nothing patched */
const noSpy = { on: false, calls: 0 };
const run1 = soak(noSpy);
{
  const S = run1.S;
  check(`${run1.beats} beats played board-free over ${run1.missions.length} missions from real specs`, run1.beats === BEATS, run1.missions.join('; '));
  check(`nothing threw (${S.steps} engine steps)`, S.threw.length === 0, S.threw.join(' | '));
  check(`pool + banked = ${T.RULES.POOL} for every pilot after every step (${S.steps} steps)`, S.broken.length === 0, S.broken.join(' | '));
  for (const name of Object.keys(S.tallies)) {
    const t = S.tallies[name];
    check(name, t.bad.length === 0, `${t.n}×${t.bad.length ? ' ' + t.bad.join('; ') : ''}`);
  }
  check('a copy made mid-mission plays the next beat exactly as the original', run1.resumed.length > 0 && run1.resumed.every(Boolean), `${run1.resumed.length}×`);
  for (const what of ['Physical faces paid and committed', 'pilot blows through T.damage', 'foe blows through T.damage', 'dice spent as AP', 'foes destroyed in play'])
    check(`in play: ${what}`, (S.seen[what] || 0) > 0, `${S.seen[what] || 0}×`);
  check('every T.damage case ran', CASES.every((f) => S.seen['case ' + f.name] > 0), CASES.map((f) => `${f.name} ${S.seen['case ' + f.name] || 0}×`).join(', '));
  console.log('      also seen: ' + Object.keys(S.seen).filter((k) => !k.startsWith('case ')).map((k) => `${k} ${S.seen[k]}`).join('; '));
}

/* 2. the same run with a counter round every T.Board function */
{
  const spy = { on: false, calls: 0, names: {} };
  const real = {};
  for (const k of Object.keys(T.Board))
    if (typeof T.Board[k] === 'function') {
      real[k] = T.Board[k];
      T.Board[k] = function () {
        if (spy.on) ((spy.calls += 1), (spy.names[k] = (spy.names[k] || 0) + 1));
        return real[k].apply(this, arguments);
      };
    }
  quiet = true;
  const failedBefore = failed;
  const run2 = soak(spy);
  quiet = false;
  for (const k of Object.keys(real)) T.Board[k] = real[k];
  check(`no T.Board function was called in ${run2.beats} beats (${Object.keys(real).length} functions counted)`, spy.calls === 0, J(spy.names));
  check('the second run ends in the same missions, byte for byte (deterministic)', J(run1.finals) === J(run2.finals) && failed === failedBefore && run2.S.threw.length === 0);
}

/* 3. the round end this check ports is the engine's: T.roundEnd on a real board against the port, same mission */
{
  // every state the engine ticks, laid on by the engine's own helpers
  const dress = (m, k) => {
    const rng = T.makeRng(1000 + k);
    const r = () => 1 + rng.int(3);
    const [a, b] = m.heroes;
    const foes = T.liveEnemies(m);
    for (const u of m.heroes.concat(foes)) {
      if (rng() < 0.5) T.applyEffect(m, u, { v: 'shield', val: r(), dur: r(), all: rng() < 0.3 }, { P: 0, E: 0 });
      if (rng() < 0.4) T.anchorEnt(m, u, r(), true);
      if (rng() < 0.4) u.states.Weak = { v: r(), t: r() };
      if (rng() < 0.3) u.states.Hidden = { t: rng() < 0.5 ? 99 : r(), canMove: true };
      for (const k2 of ['Located', 'Stasis', 'Hover', 'HazardImmune', 'StatusImmune']) if (rng() < 0.3) u.states[k2] = { t: r() };
      if (rng() < 0.4) T.woundUnit(m, u, r(), rng() < 0.7 ? a : null, rng() < 0.5 ? 1 : 0, 'venom', rng() < 0.3 ? 1 : 0);
      if (u.kind === 'enemy') {
        if (rng() < 0.5) T.markUnit(m, u, rng() < 0.5 ? { next: 2, pierce: rng() < 0.5 } : { each: r(), t: r() });
        if (rng() < 0.3) T.markUnit(m, u, { next: 3 });
        if (rng() < 0.2) u.states.Fixed = { intent: { key: 'x' }, t: r() };
      } else {
        if (rng() < 0.5) T.applyEffect(m, u, { v: 'thorns', val: r(), dur: r(), next: rng() < 0.4, push: 1 }, { P: 0, E: 0 });
        if (rng() < 0.5) T.applyEffect(m, u, { v: 'shield', val: r(), next: true, reflect: 1 }, { P: 0, E: 0 });
        if (rng() < 0.5) T.applyEffect(m, u, { v: 'empower', val: r(), uses: r(), dur: rng() < 0.5 ? r() : 0 }, { P: 0, E: 0 });
        if (rng() < 0.5) T.applyEffect(m, u, { v: 'haste', n: 1, free: true, dur: rng() < 0.5 ? 1 : 0 }, { P: 0, E: 0 });
        if (rng() < 0.5) T.applyEffect(m, u, { v: 'engine', kind: 'regen', val: 1, dur: r() }, { P: 0, E: 0 });
        if (rng() < 0.4) T.applyEffect(m, u, { v: 'morph', dur: r(), bonus: 1 }, { P: 0, E: 0 });
        if (rng() < 0.4) T.applyEffect(m, u, { v: 'heal', n: 4, ward: r() }, { P: 0, E: 0 });
        if (rng() < 0.4) u.states.Rewind = { hp: u.hp + 3, cap: 2, t: 1 };
        u.hp = 8 + rng.int(12);
      }
    }
    if (foes.length >= 2 && rng() < 0.7) T.linkUnits(m, foes[0], foes[1], 1 + rng.int(2));
    if (b && rng() < 0.5) T.linkUnits(m, a, b, 2);
    m.air.C = 2;
    m.air.T = 1;
    m.decoys.push({ kind: 'decoy', uid: ++m.uids, name: 'decoy', pos: a.pos, hp: 6, t: 1 + rng.int(2), owner: a.uid, strike: 0 });
  };
  let n = 0;
  let bad = 0;
  let first = '';
  for (const type of ['elite', 'swarm', 'boss', 'salvage', 'vault'])
    for (let k = 0; k < 8; k++) {
      const { m } = startMission(k % 2 ? ['cavitt', 'ossa'] : ['kess', 'mycel', 'veil'], type, 50 + k, null);
      // quiet the steps that are the land's, so both sides have nothing to do there: calm air, dry ground, no beacon
      m.place = { gravity: 'normal', weather: 'calm', wind: 0 };
      Object.values(m.board.nodes).forEach((nd) => (nd.hazard = false));
      if (m.objective.kind === 'hold') m.objective = { kind: 'find', found: false, extracted: false, text: '' };
      if (type === 'boss' && k % 3 === 0) {
        const heart = m.enemies.find((e) => e.boss);
        heart.hp = Math.floor(heart.maxHp / 2) - (k % 2);
      }
      if (type === 'boss' && k % 4 === 0) m.enemies.filter((e) => e.type === 'spawner').forEach((e) => (e.alive = false));
      dress(m, k);
      const A = T.clone(m);
      const B = T.clone(m);
      for (let r = 0; r < 4 && !A.over; r++) {
        T.roundEnd(A);
        roundEndPort(B);
        n++;
        if (J(A) !== J(B)) {
          bad++;
          if (!first) first = `${type} seed ${50 + k} round end ${r + 1}: ${Object.keys(A).filter((key) => J(A[key]) !== J(B[key])).join(', ')}`;
          break;
        }
      }
    }
  check(`the ported round end leaves the same mission as T.roundEnd (${n} round ends on real boards, every state dressed on)`, bad === 0 && n > 100, first);
}

/* 4. the rest of the door: a rider's hull, a carried crate, a pet in its pilot's pocket */
{
  const C = (m) => ({ m, L: takeBoardAway(m), S: newStats(), begun: false });
  // hull
  {
    const { m } = startMission(['cavitt', 'ossa'], 'crossing', 20261204, 'spec.pair.crossing.json');
    const c = C(m);
    const h = m.heroes.find((x) => x.ride != null);
    const v = h && T.vehicleOf(m, h);
    if (!v) check('a Crossing sets out with its pilots riding', false);
    else {
      const foe = spar(c, 'brute', 1, h);
      const hull = v.hull;
      const hp = h.hp;
      const d = hurt(m, c.L, foe, h, 2, { kind: 'melee' });
      check('a blow on a rider lands on the hull, not the pilot', d === 2 && v.hull === hull - 2 && h.hp === hp, `dealt ${d}, hull ${hull} → ${v.hull}`);
      let threw = null;
      try {
        hurt(m, c.L, foe, h, hull + 5, { kind: 'melee' });
      } catch (err) {
        threw = err.message;
      }
      check('a hull at 0 is wrecked on the land: the vehicle is gone, its riders on foot, nothing thrown', !threw && c.L.wrecks === 1 && h.ride === undefined && !m.vehicles.includes(v) && m.stats.wrecks === 1, threw || '');
      // and why the lift-out is there
      const { m: m2 } = startMission(['cavitt', 'ossa'], 'crossing', 20261204, 'spec.pair.crossing.json');
      takeBoardAway(m2);
      const h2 = m2.heroes.find((x) => x.ride != null);
      let raw = 'no throw';
      try {
        T.damage(m2, null, h2, 99, { kind: 'true', trueDmg: true });
      } catch (err) {
        raw = err.constructor.name;
      }
      check('(without the lift-out, T.damage → T.hitHull → T.wreck reads the board)', raw === 'TypeError', raw);
    }
  }
  // crate
  {
    const { m } = startMission(['cavitt', 'ossa'], 'salvage', 20261204, 'spec.pair.salvage.json');
    const c = C(m);
    const h = m.heroes[0];
    const foe = spar(c, 'brute', 1, h);
    h.carrying = 1;
    let threw = null;
    try {
      hurt(m, c.L, foe, h, 99, { kind: 'true', trueDmg: true });
    } catch (err) {
      threw = err.message;
    }
    check('a pilot downed while carrying: the door keeps the crate off the board and the land sets it down', !threw && h.downed && h.carrying === 0 && c.L.crates === 1 && J(h.states) === '{}', threw || '');
    const h2 = m.heroes[1];
    h2.carrying = 1;
    hurt(m, c.L, foe, h2, 1, { kind: 'true', trueDmg: true });
    check('a carrier who stays standing keeps the crate', h2.carrying === 1 && !h2.downed);
  }
  // pet
  {
    const { m } = startMission(['cavitt', 'ossa'], 'elite', 20261204, 'spec.pair.elite.json');
    const c = C(m);
    const h = m.heroes[0];
    const foe = spar(c, 'brute', 1, h);
    const pet = T.addPet(m, h, { id: 'check-pet', species: h.species.slice(0, 2), name: 'Pocket' });
    c.L.pos.set(pet.uid, { x: P(c.L, h).x, z: P(c.L, h).z });
    const safe = hurt(m, c.L, foe, pet, 3, { kind: 'melee' });
    pet.pos = -1; // the engine's "is it in its pilot's pocket" is pet.pos === owner.pos: the land flips it
    const out = hurt(m, c.L, foe, pet, 3, { kind: 'melee' });
    check('a pet is sheltered while pet.pos === its pilot.pos (both null), and can be hit once the land sets them apart', safe === 0 && out === 3 && pet.hp === T.PET.HP - 3, `${safe}, ${out}`);
  }
}

/* 5. what the board-free mission must not call: each is in the contract's RE-IMPLEMENT list for this reason */
{
  const mk = () => {
    const { m } = startMission(['cavitt', 'ossa'], 'elite', 20261204, 'spec.pair.elite.json');
    takeBoardAway(m);
    return m;
  };
  const throwsOn = (fn) => {
    try {
      fn(mk());
      return false;
    } catch (err) {
      return err instanceof TypeError;
    }
  };
  const names = ['beginRound', 'enemyPhase', 'finishRound', 'roundEnd'];
  const res = names.map((k) => throwsOn((m) => T[k](m)));
  check('T.beginRound, T.enemyPhase, T.finishRound and T.roundEnd need the board (a TypeError without it)', res.every(Boolean), names.map((k, i) => `${k}: ${res[i] ? 'throws' : 'ran'}`).join(', '));
  const m = mk();
  m.heroes[1].downed = true;
  m.heroes[1].hp = 0;
  const r = T.rally(m, m.heroes[0]);
  check('T.rally answers "not adjacent" without a board (so Rally is pay + two writes, as above)', r.ok === false && r.why === 'not adjacent', J(r));
}

/* 6. with the board kept and pos pinned to a pad (ARCHITECTURE.md), nothing throws: the same branches move units
      on the graph instead, silently. The door's lift-outs are what stop that. */
{
  const setup = () => {
    const { m } = startMission(['cavitt', 'ossa'], 'elite', 20261204, 'spec.pair.elite.json');
    const h = m.heroes[0];
    const foe = m.enemies.find((e) => e.alive && !T.isAnchored(e) && e.type === 'biter');
    // stand the foe beside the pilot on the graph, on the neighbour with the most room behind it
    const free = T.Board.walkNeighbors(m.board, h.pos).filter((n) => !T.occupied(m, n) && !m.board.nodes[n].height);
    foe.pos = free.sort((a, b) => T.Board.walkNeighbors(m.board, b).length - T.Board.walkNeighbors(m.board, a).length || a - b)[0];
    h.states = {};
    T.applyEffect(m, h, { v: 'thorns', val: 1, next: true, push: 1 }, { P: 0, E: 0 });
    T.applyEffect(m, h, { v: 'shield', val: 1, next: true, reposition: 1 }, { P: 0, E: 0 });
    return { m, h, foe };
  };
  const a = setup();
  const was = [a.h.pos, a.foe.pos, a.foe.hp];
  T.damage(a.m, a.foe, a.h, 4, { kind: 'melee' });
  const movedRaw = a.h.pos !== was[0] || a.foe.pos !== was[1];
  const b = setup();
  const was2 = [b.h.pos, b.foe.pos];
  const Lb = { pos: new Map([[b.h.uid, { x: 0, z: 0 }], [b.foe.uid, { x: 1, z: 0 }]]), shoves: 0, steps: 0, crates: 0, wrecks: 0 };
  const d = hurt(b.m, Lb, b.foe, b.h, 4, { kind: 'melee' });
  check('with the board kept, a raw T.damage moves units on the graph (Thorns push, Preempt step); through the door it moves nobody and the land does both', movedRaw && b.h.pos === was2[0] && b.foe.pos === was2[1] && Lb.shoves === 1 && Lb.steps === 1 && d === 3, `raw: pilot ${was[0]} → ${a.h.pos}, foe ${was[1]} → ${a.foe.pos}; door: shoves ${Lb.shoves}, steps ${Lb.steps}, dealt ${d}`);
}

/* ───────────────────────────── the list ───────────────────────────── */
const names = [...used.keys()].filter((k) => typeof T[k] === 'function').sort();
console.log(`# engine functions used (${names.length}): ` + names.map((k) => `T.${k}`).join(', '));
console.log('# also read as data: T.CARD, T.RULES, T.BASIC_BY, T.ENEMIES, T.PREBUILTS, T.AIR_ELS, T.PET, T.SAVE_VERSION');
console.log('# monkey-patching needed: none. (Part 2 wraps the T.Board functions only to count calls, and takes the wrappers off again.)');
console.log(failed ? `# FAILED: ${failed} check${failed === 1 ? '' : 's'}` : '# all checks passed');
process.exit(failed ? 1 : 0);
