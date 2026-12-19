#!/usr/bin/env node
'use strict';
/**
 * Writes the samples in this folder from the real engine. Run it again after any change under src/:
 *
 *   node prototypes/landfall/docs/samples/make-samples.js
 *
 * Nothing here is typed by hand: every number comes from a call into T. The seed is fixed, so the output is
 * the same on every run for the same sources.
 *
 *   spec.<squad>.<archetype>.json     the mission spec the run layer hands to T.startMission, one per archetype
 *                                     and squad, at the stop of the Tide Map that holds it
 *   mission.<squad>.<archetype>.json  the mission object right after T.startMission (two archetypes a squad)
 *   prebuilt-kits.json                the six pre-made pilots, every card and face with its numbers resolved
 *   verbs-needed.md                   which verbs, target flows and states those kits, the gear and the foes use
 *
 * <squad> is `solo` (a lone player's "Play now": Rosh) or `pair` (the "Play now" pair: Rosh and Nedira).
 */
const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const LANDFALL = path.join(HERE, '..', '..');
const REPO = path.join(LANDFALL, '..', '..');

function loadEngine() {
  const bundle = path.join(LANDFALL, 'game', 'tumult-engine.js');
  if (fs.existsSync(bundle)) return { T: require(bundle), from: 'prototypes/landfall/game/tumult-engine.js' };
  return { T: require(path.join(REPO, 'tools', 'load.js'))(), from: 'tools/load.js' };
}
const { T, from } = loadEngine();

const SEED = 20261204;
const FIRST_SQUAD = ['cavitt', 'ossa']; // src/ui/welcome.js, W.FIRST_SQUAD
const ARCHETYPES = ['swarm', 'vault', 'hidden', 'cascade', 'salvage', 'survey', 'crossing', 'elite', 'boss'];
const MISSION_SAMPLES = ['swarm', 'crossing'];

const num = (x, P, E) => (typeof x === 'function' ? x(P, E) : x);
const write = (name, data) => {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 1) + '\n';
  fs.writeFileSync(path.join(HERE, name), text);
  return text.length;
};

/** A run as "Play now" makes it (src/ui/welcome.js U.playNow): the pre-made pilots, awakened, the route open. */
function playNowRun(players) {
  const run = T.newRun(SEED);
  if (players > 1) run.party = T.newParty(players);
  FIRST_SQUAD.slice(0, run.party.owner.length).forEach((id) => {
    const h = T.heroFromPrebuilt(
      run,
      T.PREBUILTS.find((p) => p.id === id),
    );
    T.awaken(h);
    run.heroes.push(h);
  });
  T.startMap(run);
  return run;
}
/** The first stop of the route that holds this archetype: its tier is the one the Tide Map gives it. */
function stopOf(run, type) {
  for (const row of run.map.rows)
    for (const id of row) {
      const n = run.map.all[id];
      if (n.type === type) return n;
    }
  throw new Error('the Tide Map has no ' + type);
}

const written = [];
const index = { engine: from, seed: SEED, version: null, squads: {} };
try {
  index.version = require(path.join(REPO, 'package.json')).version;
} catch (e) {
  /* a copy without the repo around it */
}

for (const [squad, players] of [
  ['solo', 1],
  ['pair', 2],
]) {
  const info = (index.squads[squad] = { heroes: [], scale: null, missions: {} });
  for (const type of ARCHETYPES) {
    // a fresh run for each, so no mission's dice or uids lean on the one before
    const run = playNowRun(players);
    if (!info.heroes.length) info.heroes = run.heroes.map((h) => h.id);
    const node = stopOf(run, type);
    const { spec, seed } = T.missionSpec(run, type, node.tier, null, node.id);
    T.clone(spec); // throws if a spec ever holds a function: it must be plain data
    const sc = T.scaleFor(run, { tier: node.tier, row: node.row });
    if (!info.scale) info.scale = T.scaleFor(run);
    const file = `spec.${squad}.${type}.json`;
    write(file, { archetype: type, tier: node.tier, row: node.row, stop: node.id, seed, scale: sc, spec });
    written.push(file);
    info.missions[type] = {
      tier: node.tier,
      row: node.row,
      stop: node.id,
      seed,
      page: spec.page,
      title: spec.title,
      objective: spec.objective.kind,
      foes: spec.enemies.map((e) => e.type),
      starts: spec.starts,
      nodes: Object.keys(spec.board.nodes).length,
      clock: spec.clock ? spec.clock.value : null,
      foeHp: spec.foeHp || 100,
      foeLv: spec.foeLv || 0,
      vehicles: spec.vehicles || null,
    };
    if (MISSION_SAMPLES.includes(type)) {
      // exactly what the run layer does on choosing the stop (T.chooseNode → T.launchMission)
      run.nodeId = run.map.current = node.id;
      T.launchMission(run, type, node.tier);
      const m = run.mission;
      T.clone(m);
      const mf = `mission.${squad}.${type}.json`;
      write(mf, m);
      written.push(mf);
    }
  }
}
write('index.json', index);
written.push('index.json');

/* ───────────── prebuilt-kits.json ───────────── */
/** One effect with every magnitude called at P and E; a Field's inner effects too. What was a function is listed in `scaled`. */
function resolveFx(f, P, E) {
  const out = {};
  const scaled = [];
  for (const k of Object.keys(f)) {
    const v = f[k];
    if (typeof v === 'function') {
      out[k] = v(P, E);
      scaled.push(k);
    } else if (k === 'fx' && Array.isArray(v)) out[k] = v.map((x) => resolveFx(x, P, E));
    else if (k === 'onKill' && v && typeof v === 'object') out[k] = resolveFx(v, P, E);
    else out[k] = v;
  }
  if (scaled.length) out.scaled = scaled;
  return out;
}
function faceOut(h, card, fk) {
  const face = card[fk];
  const P = T.heroP(h, card.id);
  const E = T.heroE(h, card.id);
  const eth = T.isEthFace(fk);
  // an Ethereal face still asleep is shown as it will be once awake (E 1), as the game's own screens do
  const Eshow = Math.max(E, T.faceNeedE(card.id, fk));
  return {
    key: fk,
    n: face.n,
    ethereal: eth,
    awake: T.faceAwake(h, card.id, fk),
    needE: T.faceNeedE(card.id, fk),
    ap: face.ap,
    el: face.el || 0,
    elt: face.el ? face.elt || card.el : null,
    cd: face.cd,
    dur: face.dur || 0,
    tgt: face.tgt,
    burn: !!face.burn,
    dusk: !!face.dusk,
    mounted: T.isMountedFace(card, fk),
    resolvedAt: { P, E: Eshow },
    fx: face.fx.map((f) => resolveFx(f, P, Eshow)),
    txt: face.txt(P, Eshow),
    foeAbility: T.foeAbility(face, P, Eshow), // what a foe would make of this face (src/engine/hybrids.js), or null
  };
}
const kits = {
  engine: from,
  note: 'Every magnitude is the card function called at this pilot P and E (an Ethereal face asleep is resolved at the E that wakes it). `scaled` lists the options that were functions. Pilots are as "Play now" sets them out: T.heroFromPrebuilt then T.awaken.',
  rules: T.RULES,
  pilots: [],
};
{
  const run = T.newRun(SEED);
  for (const pb of T.PREBUILTS) {
    const h = T.heroFromPrebuilt(run, pb);
    const before = JSON.stringify(h.up);
    T.awaken(h);
    kits.pilots.push({
      id: pb.id,
      name: h.name,
      title: h.title,
      role: pb.role,
      species: h.species,
      hp: h.hp,
      upUnspent: h.upUnspent,
      awakenChangedUp: before !== JSON.stringify(h.up),
      instincts: T.instinctsOf(h).map((i) => ({ clade: i.clade, name: i.name, hook: i.hook, val: i.val, txt: i.txt })),
      diceSet: T.diceSet(h),
      cards: h.cards.map((cid) => {
        const c = T.CARD[cid];
        return {
          id: cid,
          name: c.name,
          el: c.el,
          sig: c.sig,
          sp: c.sp,
          clades: c.clades,
          P: T.heroP(h, cid),
          E: T.heroE(h, cid),
          flavor: c.flavor,
          faces: T.faceKeys(cid).map((fk) => faceOut(h, c, fk)),
        };
      }),
    });
  }
}
write('prebuilt-kits.json', kits);
written.push('prebuilt-kits.json');

/* ───────────── verbs-needed.md ───────────── */
// what each verb leaves on a unit (read from T.applyEffect, src/engine/engine.js)
function statesOf(f, P, E) {
  const s = [];
  const add = (x) => s.push(x);
  switch (f.v) {
    case 'shield':
      add(f.next ? 'Preempt' : 'Shield');
      break;
    case 'hidden':
      add('Hidden');
      break;
    case 'anchor':
      add('Anchored');
      break;
    case 'weaken':
      add('Weak');
      break;
    case 'mark':
      add('Marked');
      break;
    case 'empower':
      add('Empower');
      break;
    case 'thorns':
      add('Thorns');
      break;
    case 'stasis':
      add('Stasis');
      break;
    case 'hover':
      add('Hover');
      break;
    case 'hazardImmune':
      add('HazardImmune');
      break;
    case 'morph':
      add('Morph');
      if (f.shield) add('Shield');
      break;
    case 'heal':
      if (f.ward != null) add('Phoenix');
      break;
    case 'cleanse':
      if (f.ward != null) add('StatusImmune');
      break;
    case 'haste':
      if (f.free) add('Freecast');
      break;
    case 'engine':
      add('Engines');
      break;
    case 'wound':
      add('Wound');
      break;
    case 'link':
      add('Linked');
      break;
    case 'reveal':
      add('Located');
      break;
    case 'rewind':
      add('Rewind');
      break;
    case 'hold':
      add('Holding');
      add('Held');
      break;
    case 'fix':
      add('Fixed');
      break;
    case 'field':
      for (const x of f.fx || []) {
        if (x.kw === 'weaken') add('Weak');
        if (x.kw === 'anchor') add('Anchored');
        if (x.kw === 'mark') add('Marked');
        if (x.kw === 'hidden') add('Hidden');
        if (x.kw === 'reveal') add('Located');
      }
      break;
  }
  return s;
}
const tally = () => ({ total: 0, by: { kits: 0, gear: 0, foes: 0, basic: 0, vehicles: 0 }, where: [] });
const verbs = {};
const flows = {};
const states = {};
const subs = {}; // 'strike.kind=melee' and the like
const fieldKw = {};
const conds = {};
const bump = (table, key, src, where) => {
  const t = (table[key] = table[key] || tally());
  t.total++;
  t.by[src]++;
  if (where && t.where.length < 6 && !t.where.includes(where)) t.where.push(where);
};
function countFace(face, P, E, src, where) {
  bump(flows, face.tgt, src, where);
  const walk = (f) => {
    bump(verbs, f.v, src, where);
    for (const s of statesOf(f, P, E)) bump(states, s, src, where);
    if (f.v === 'strike') bump(subs, 'strike kind=' + f.kind + (f.pierce ? ' pierce' : '') + (f.nearest ? ' nearest' : ''), src, where);
    if (f.v === 'force') bump(subs, 'force kind=' + f.kind + (f.area ? ' area' : ''), src, where);
    if (f.v === 'weaken') bump(subs, 'weaken area=' + (f.area || 'target'), src, where);
    if (f.v === 'engine') bump(subs, 'engine kind=' + f.kind, src, where);
    if (f.v === 'wound') bump(subs, 'wound kind=' + (f.kind || 'wound'), src, where);
    if (f.v === 'shield')
      bump(subs, 'shield ' + (f.next ? 'next-hit' : f.party || f.ally ? 'squad' : 'self') + (f.all ? ' all' : ''), src, where);
    if (f.v === 'heal') bump(subs, 'heal ' + (f.ward != null ? 'held' : f.party ? 'squad' : f.target || 'self'), src, where);
    if (f.v === 'anchor') bump(subs, 'anchor who=' + (f.who || 'target'), src, where);
    if (f.v === 'mark') bump(subs, 'mark ' + (f.dur != null ? 'lasting' : 'next-hit') + (f.area ? ' area' : ''), src, where);
    if (f.v === 'haste') bump(subs, 'haste ' + (f.clock ? 'clock' : f.free ? 'free' : 'slide'), src, where);
    if (f.v === 'reveal') bump(subs, 'reveal ' + (f.target || f.nearest ? 'one foe' : 'radius'), src, where);
    if (f.v === 'move')
      bump(subs, 'move' + (f.climb ? ' climb' : '') + (f.ignoreFoes ? ' ignoreFoes' : '') + (f.free ? ' free' : '') + (f.toward ? ' toward' : '') + (f.trample ? ' trample' : '') + (f.exact ? ' exact' : ''), src, where);
    if (f.v === 'field') {
      bump(subs, 'field on=' + (f.on || 'end') + (f.around ? ' around' : '') + (f.ring ? ' ring' : ''), src, where);
      for (const x of f.fx || []) bump(fieldKw, x.kw, src, where);
    }
    for (const k of ['ifOnHazard', 'ifE', 'ifAnchored', 'ifAdjacent', 'ifFlanked', 'ifHpBelow', 'ifAir', 'elseVal'])
      if (f[k] != null) bump(conds, k, src, where);
    if (f.onKill) walk(f.onKill);
  };
  face.fx.forEach(walk);
  if (face.burn) bump(conds, 'burn (face)', src, where);
  if (face.dusk) bump(conds, 'dusk (face)', src, where);
}
// the six kits, each card once (a card two pilots hold counts once), both faces
const kitCards = new Map();
for (const p of kits.pilots) for (const c of p.cards) if (!kitCards.has(c.id)) kitCards.set(c.id, c);
for (const c of kitCards.values())
  for (const fk of T.faceKeys(c.id)) countFace(T.CARD[c.id][fk], c.P, Math.max(c.E, 1), 'kits', `${c.name} / ${T.CARD[c.id][fk].n}`);
// the 12 gear pieces: both abilities each, at P 0 / E 0 as the engine runs them
for (const g of T.GEAR) for (const ab of g.abilities) countFace(ab, 0, 0, 'gear', `${g.name} / ${ab.n}`);
// basic and channel actions, vehicle cards: listed apart
for (const b of T.BASIC) countFace(b, 0, 0, 'basic', `basic ${b.id}`);
for (const v of T.VEHICLES) for (const c of v.cards) countFace(c, 0, 0, 'vehicles', `${v.name} / ${c.n}`);
// the bestiary's hybrid faces: for each kind with fixed clades, every trait a hybrid card may be drawn from
// (a trait whose Physical face a foe can use), both faces, counted when a foe can make a move of that face
const foeKinds = {};
const foeRiders = {};
const hybridPool = new Map();
let unusableE = 0;
const roleAbilities = {};
for (const [type, d] of Object.entries(T.ENEMIES)) {
  for (const [key, ab] of Object.entries(d.abilities)) {
    const k = ab.kind;
    roleAbilities[k] = roleAbilities[k] || [];
    roleAbilities[k].push(`${d.name} ${ab.n}` + ['push', 'pull', 'anchor', 'weaken', 'heal', 'aimed', 'ambush', 'reach'].filter((r) => ab[r]).map((r) => ` +${r}${ab[r] === true ? '' : ' ' + ab[r]}`).join(''));
  }
  if (!d.clades) continue;
  for (const sp of d.clades)
    for (const c of T.cardsOf(sp)) {
      if (!T.foeAbility(c.P, 0, 0)) continue;
      if (!hybridPool.has(c.id)) hybridPool.set(c.id, new Set());
      hybridPool.get(c.id).add(type);
    }
}
for (const [cid, kinds] of hybridPool) {
  const c = T.CARD[cid];
  for (const fk of ['P', 'E']) {
    const ab = T.foeAbility(c[fk], 3, 3);
    if (!ab) {
      if (fk === 'E') unusableE++;
      continue;
    }
    const where = `${c.name} / ${c[fk].n} (${[...kinds].join(', ')})`;
    countFace(c[fk], 3, 3, 'foes', where);
    foeKinds[ab.kind] = (foeKinds[ab.kind] || 0) + 1;
    for (const r of ['push', 'pull', 'anchor', 'weaken', 'heal'])
      if (ab[r] && ab.kind !== 'mend') foeRiders[r] = (foeRiders[r] || 0) + 1;
  }
}

// "uses" is what the task asked to count: the kits, the gear and the foes' hybrid faces. Basic actions and
// vehicle cards are shown beside it and not added in.
const asked = (t) => t.by.kits + t.by.gear + t.by.foes;
const pilots = (t) => t.by.kits + t.by.gear;
const rows = (table) =>
  Object.entries(table)
    .sort((a, b) => asked(b[1]) - asked(a[1]) || pilots(b[1]) - pilots(a[1]) || (a[0] < b[0] ? -1 : 1))
    .map(([k, t]) => `| \`${k}\` | ${asked(t)} | ${t.by.kits} | ${t.by.gear} | ${t.by.foes} | ${t.by.basic} | ${t.by.vehicles} | ${t.where.slice(0, 3).join('; ')} |`)
    .join('\n');
/** The same table's keys by what pilots alone run (kits + gear), most used first: the foes column is a pool, not play. */
const pilotOrder = (table) =>
  Object.entries(table)
    .filter(([, t]) => pilots(t) > 0)
    .sort((a, b) => pilots(b[1]) - pilots(a[1]) || (a[0] < b[0] ? -1 : 1))
    .map(([k, t]) => `\`${k}\` ${pilots(t)}`)
    .join(', ');
const pilotTop = (table, n) =>
  Object.entries(table)
    .filter(([, t]) => pilots(t) > 0)
    .sort((a, b) => pilots(b[1]) - pilots(a[1]) || (a[0] < b[0] ? -1 : 1))
    .slice(0, n)
    .map(([k]) => k);
const head = (first) => `| ${first} | uses | kits | gear | foes | basic | vehicles | first seen on |\n|---|---|---|---|---|---|---|---|`;
const sortCount = (o) =>
  Object.entries(o)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');

const md = `# Verbs, target flows and states Landfall needs first

Generated by \`make-samples.js\` from ${from} (Tumult ${index.version}); do not edit by hand.

Counted over, with each effect in a face's \`fx\` counted once. **uses** = kits + gear + foes; the basic and vehicle columns are shown beside it and not added in:

- **kits**: the ${kitCards.size} different cards of the six pre-made pilots (${kits.pilots.map((p) => p.name).join(', ')}), both faces of each: ${kitCards.size * 2} faces.
- **gear**: the ${T.GEAR.length} gear pieces, both abilities of each: ${T.GEAR.length * 2} abilities.
- **foes**: the hybrid cards of the bestiary. Each foe kind with fixed clades draws one trait from each of its three clades (\`T.hybridize\`), only from traits whose Physical face a foe can use (\`T.foeAbility\`). That pool is ${hybridPool.size} traits; a face is counted when a foe can make a move of it (${Object.values(foeKinds).reduce((a, b) => a + b, 0)} faces; ${unusableE} Ethereal faces of the pool give a foe nothing and stay unplayed). Rival Pilots draw from any two clades, so they can bring any trait in the game: not counted.
- **basic**: the ${T.BASIC.length} basic and Channel actions (\`T.BASIC\`). **vehicles**: the ${T.VEHICLES.reduce((s, v) => s + v.cards.length, 0)} vehicle cards.

The foes column overstates what a foe does with a verb: a foe never runs a face's \`fx\`. \`T.foeAbility\` reads the face and keeps only a blow (melee, zone or area) with its push, pull, root, Weaken and drain, or a Shield, a heal or Hidden on itself (see "What foes do" below). Build the foe column from that list, and the pilots' verbs from the kits and gear columns.

## Verbs, most used first

${head('verb')}
${rows(verbs)}

By what pilots alone run (kits + gear): ${pilotOrder(verbs)}.

## Verb variants

${head('variant')}
${rows(subs)}

## Inside Fields (\`kw\`)

${head('kw')}
${rows(fieldKw)}

## Target flows (\`tgt\`), most used first

${head('tgt')}
${rows(flows)}

By what pilots alone play (kits + gear): ${pilotOrder(flows)}.

## States left on units, most used first

${head('state')}
${rows(states)}

By what pilots alone set (kits + gear): ${pilotOrder(states)}.

States that no verb above sets but the engine reads: \`Located\` also comes from every radius reveal; \`Hidden\` and \`Anchored\` are set on foes as they spawn (Lurker, Harrier; Warden, Spawner, Heart); a vehicle sets \`Hover\` or \`HazardImmune\` on its riders; \`Shield\` on a foe also comes from Brace and a hybrid ward.

## Conditions and face flags

${head('condition')}
${rows(conds) || '| (none) | 0 | 0 | 0 | 0 | 0 | 0 | |'}

## What foes do

A foe's move is one of its role's abilities (\`T.ENEMIES[type].abilities\`) or one face of its hybrid card turned into an ability by \`T.foeAbility(face, P, E)\`. Both have the same shape, \`{ n, kind, dmg, push, pull, anchor, weaken, heal, ward }\`, and resolve through the same few steps (\`hit\` in src/engine/ai.js).

Role abilities by kind:

${Object.entries(roleAbilities)
  .map(([k, list]) => `- \`${k}\`: ${list.join('; ')}`)
  .join('\n')}

Hybrid faces by the kind of move they become (pool of ${hybridPool.size} traits, at P 3 / E 3): ${sortCount(foeKinds)}.
Riders on those moves: ${sortCount(foeRiders)}.

So the whole of a foe's repertoire is: a melee blow, a zone (ranged) blow, an area blow on everyone beside it, each with optional push N, pull N, Anchored N, Weak N and self-heal N; Brace (Shield); Fade or veil (Hidden); ward (Shield N for 2); mend (heal N); summon; a teleporting strike (Harrier); and walking.

## Build order this suggests

1. **Costs and the track** for every face (no verb needed): \`T.canPay\`, \`T.pay\`, \`T.commit\`. All ${kitCards.size * 2} kit faces need it.
2. **\`self\` and \`party\` faces first**: they need no aiming and are the largest target flow.
3. Verbs in the pilot-side order under the first table. Its first twelve (${pilotTop(verbs, 12).join(', ')}) are ${pilotTop(verbs, 12).reduce((n, k) => n + pilots(verbs[k]), 0)} of the ${Object.values(verbs).reduce((n, t) => n + pilots(t), 0)} effects on kit faces and gear abilities.
4. States in the order of the states table; its first five by pilot-side use are ${pilotTop(states, 5).join(', ')}.
5. Foe moves: the short list under "What foes do".
`;
write('verbs-needed.md', md);
written.push('verbs-needed.md');

console.log(`engine: ${from}`);
for (const f of written) console.log('wrote ' + path.join('prototypes/landfall/docs/samples', f));
