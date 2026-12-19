# The engine bundle and the run layer: an API for Landfall

How a real-time game drives a whole Tumult expedition with the tabletop's own run code, unchanged.

**Status.** Written against the engine sources of commit `0608f6e` (`src/` last changed in `2a18fa7`; Tumult
2.149.1, save version 33). Every signature, field and behaviour below was read in the source and then called in
Node from `game/tumult-engine.js`; `checks/run-layer.check.js` holds those calls as assertions (90 checks, about
5,600 assertions, under a second). What could not be run is marked **unverified**. Source line numbers are for
that commit.

```
node prototypes/landfall/tools/build-engine.js          rebuild game/tumult-engine.js after any change under src/
node prototypes/landfall/tools/build-engine.js --check  exit 1 if the bundle on disk is stale
node prototypes/landfall/checks/run-layer.check.js      play five expeditions through the run layer (add -v for more)
```

## 1. The bundle

`game/tumult-engine.js` is the 25 files of the `engine` list in `src/manifest.json`, in order, unmodified,
under a header that names the source commit (HEAD when it was built, and the commit that last changed `src/`):
1,018,520 bytes (995 KB; about 260 KB gzipped), 17,132 lines. It is generated and not committed
(`prototypes/landfall/.gitignore`); `--check` compares everything but the commit line, so it reports STALE only
when the sources have changed.
It defines one global, `T`, with the same 426 names `tools/load.js` gives, and the same run from the same seed
(compared byte for byte).

| Where | How | T is |
|---|---|---|
| a page | `<script src="tumult-engine.js"></script>` | `window.T` |
| Node | `const T = require('./tumult-engine.js')` | `global.T` (also returned) |
| a worker | `importScripts('tumult-engine.js')` | `self.T` |

The page and worker rows were run in Node `vm` contexts shaped like each (a `window`; neither `window` nor
`global`), not in a real browser: **unverified** there. Each source ends
`})(typeof window !== 'undefined' ? (window.T = window.T || {}) : (global.T = global.T || {}))`; a worker has
neither name, so the bundle's first line sets `globalThis.global = globalThis` when both are missing. That is the
only code added, with one last line that hands T to `require`.

- T is **added to, not replaced**: a T that already exists keeps its other names. For a fresh engine in Node,
  `delete global.T` and clear the `require` cache first.
- Nothing in it touches the DOM. It reaches `localStorage` only inside `try` blocks (section 6).
- No art: `scene/…` and page `plate` values are keys into the tabletop builds' `T.ART`, which the bundle lacks.
- The run layer needs neither `Math.random` nor `Date.now` when `T.newRun` is given a seed: the check makes
  both throw while it plays. `T.newRun()` with no seed reads `Date.now()` (run.js:12).

## 2. The state machine

`run.phase` is one of `draft`, `map`, `garage`, `mission`, `reward`, `haven`, `event`, `summary`.

```
draft ──T.startMap──▶ map ──T.chooseNode──┬─▶ garage ──T.leaveGarage──▶ mission
                       ▲                  ├─▶ mission ──T.missionRewards, T.applyMissionResult──┬─▶ reward
                       │                  ├─▶ haven                                             └─▶ summary (wipe, lost Heart, 2nd loss)
                       │                  └─▶ event
                       └──────────T.finishNode (from reward, haven, event)──────── or ─▶ summary (after the Heart is won)
```

**The run layer does not guard its phases.** `T.finishNode` called during a mission returns the run to the route
with the mission still attached; called on an unsettled reward it simply moves on. The tabletop UI does the
guarding (a disabled button); the driver must.

The tabletop UI changes a run in two ways: direct calls for the squad's shared choices, and
`T.execCommand(run, cmd, seats)` for anything one player does for one pilot (it checks the seat, then calls the
same function). Both are given below. `seats` is `null` on one screen that holds every seat.

### 2.1 `draft`: making the squad

| Step | Call | Notes |
|---|---|---|
| new run | `T.newRun(seed)` → run | phase `draft`, `crystals: 6`, `party: T.newParty(1)` |
| difficulty | `run.tide = 'rising' \| 'flood'` | plain assignment; keys of `T.TIDES` (Steady wind, Gale) |
| players | `run.party = T.newParty(n, names?)` | 1 to 5 (`T.MAX_PLAYERS`); one pilot a player: `owner: [0..n-1]` |
| round mode | `run.party.rounds = 'turns' \| 'live'` | only read inside a turn-game mission (`T.ROUND_MODES`) |
| length | `T.setLength(run, 'short' \| 'full')` → boolean | `false` once the route exists |
| a pre-made pilot | `T.heroFromPrebuilt(run, pb)` → hero | `pb` is a `T.PREBUILTS` entry (`cavitt, marish, ossa, veil, mycel, kess`) or a made pilot's recipe; draws the id suffix from the `squad` stream |
| a drafted pilot | `T.newDraftHero(run, name, title, [cladeA, cladeB])` → hero with no cards and 6 points | then six times: `T.draftPack(run, h, 4)` → 4 card ids, `T.addCard(h, cardId)` → `{ ok }` |
| points | `T.adjustUp(h, cardId, 'P' \| 'E', delta)` → `{ ok, why? }` | `why` is `'cap'` or `'no UP'`; `T.autoAllocate(h)` spends the rest; `T.respecHero(h)` takes all back |
| confirm | `T.awaken(h)`, then `run.heroes.push(h)` | `T.awaken` spends unspent points so two cards have E 1; it never takes a point back |
| (online) | `T.execCommand(run, { op: 'addHero', hero: i, pilot: h }, [seat])` | sets `run.heroes[i]`; refused if the seat has one |
| open the route | `T.startMap(run)` | needs every seat filled (`T.squadReady(run)`) or `T.chooseNode` will refuse later |

"Play now" (`src/ui/welcome.js:80`) is `['cavitt', 'ossa'].slice(0, run.party.owner.length)`, each through
`T.heroFromPrebuilt` and `T.awaken`: a lone player gets Rosh alone; the pair needs `T.newParty(2)`.

`T.startMap(run)` (run.js:615) does, in order: `T.settlePurses` (`run.crystals` 6 becomes
`run.purses = T.splitCrystals(6, players)` and `run.crystals` is deleted: `[6]`, `[3,3]`, `[2,2,2]`,
`[2,1,1,1,1]`); `run.map = T.genTideMap(T.runStream(run, 'map'), run.length)`; `run.phase = 'map'`;
`run.available = run.map.rows[0].slice()`; `run.nodeId = null`; `T.beginExpedition(run)` (section 7);
`T.writePassage(run, 'start', null)`.

Screen data: `T.PREBUILTS[i]` `{ id, name, title, species, cards, up, role, line, blurb }`, `T.SPECIES`,
`T.CARD[id]`, `T.cardsOf(clade)`, `T.TIDES[k].n/.txt`, `T.LENGTHS`.

The UI also draws the draft's default name from the `squad` stream (`T.runStream(run, 'squad').int(10)`,
core.js:372) before each pilot. It only moves hero id suffixes and draft packs; skip it unless you need the same
ids as the tabletop for the same seed.

Not run here (**unverified**): keeping a made pilot (`T.keepMade`, `T.loadMade`: `localStorage`
`tumult_v2_heroes`), AI seats (`T.fillSeats`, `T.botPilots`), a player joining late (`T.addPlayer`,
`T.joinPilot`).

### 2.2 `map`: the route

| Step | Call | Reads / writes |
|---|---|---|
| show the open stops | `T.previewStop(run, nodeId)` → preview | pure. For a mission: `{ type, tier, page, g, elite, title, blurb, goal, objective, fight, clock: { value, label } \| null, foes: [{ type, n, name, hp }], spawns: [{ every, from, max, kinds }], bonus: [text], place }`. For a haven or event: `{ type, tier, page: null }` |
| the story so far | `T.currentPassage(run)` → passage | newest entry of `run.story.log` (section 7) |
| Train | `T.execCommand(run, { op: 'adjustUp', hero: i, card, which, delta }, seats)`; `{ op: 'autoUp', hero: i }` | `h.up[card]`, `h.upUnspent` |
| change the kit | `{ op: 'loadCard', hero: i, card: reserveId, out: kitId \| null }` → `T.changeLoadout` | swaps a reserve trait in; refused while `run.mission` is set. `T.loadOuts(h, inId)` lists what may step out |
| sell gear | `{ op: 'sellGear', hero: i, gi }` → `T.sellGear(run, i, gi)` | purse + `floor(price / 2)`; the gear's card leaves with it |
| choose a stop | `T.chooseNode(run, nodeId)` → `{ ok: true, type }` or `{ ok: false, why? }` | below |

`T.chooseNode` (run.js:641) refuses a stop not in `run.available` (`{ ok: false }`) and a squad with a seat still
empty (`why: 'a pilot is still being drafted'`). Otherwise it sets `run.nodeId` and `run.map.current`, and:

- if `run.nextElite` and the stop is one of `swarm, vault, hidden, cascade, salvage, survey`: **the node's own
  `type` is rewritten to `'elite'`** and `run.nextElite` is cleared (`T.previewStop` already shows it as an elite);
- a big-map mission (`T.MISSIONS[type].big`, only `crossing`): phase `garage`,
  `run.garage = { type, tier, picks: [null, …] }` (one per pilot), no mission yet;
- `haven`: phase `haven`, `run.haven = T.havenStock(run)`;
- `event`: phase `event`, `run.event = { def: T.pickEvent(run), resolved: false, result: null, followup: null }`;
- any other mission: `T.launchMission(run, type, node.tier)` (2.4), phase `mission`.

Screen data: `run.map.rows` (ids), `run.map.all[id]`, `run.available`, `run.map.current`, `node.done`,
`run.map.actNames`, `T.PAGE_BY[node.page]` `{ name, ground, gravity, weather, skies, blurb, rules, … }`,
`run.purses`, `run.lifeline`, each hero's `hp, maxHp, upUnspent`, `T.expeditionOf(run)`.

### 2.3 `garage`: vehicles before a Crossing

| Step | Call | Notes |
|---|---|---|
| the page | `T.garagePage(run)` → page id (`'delta'` or `'saltflat'`) | builds the spec to find out; pure |
| suggestions | `T.vehiclePicks(run, pageId)` → one vehicle id per pilot | the picks made so far, else the page's `suggest[i]` |
| pick | `T.execCommand(run, { op: 'pickVehicle', hero: i, vehicle }, seats)` → `T.pickVehicle(run, i, type)` | `run.garage.picks[i]`; `type` is a `T.VEHICLES` id: `skiff, wing, crawler, diver, runner` |
| set out | `T.execCommand(run, { op: 'setOut' }, seats)` → `T.leaveGarage(run)` | host only (seat 0). Fills unpicked seats from the suggestions, launches, **deletes `run.garage`** |

After `T.leaveGarage`, `run.mission.vehicles` is `[{ uid, type, owner, pos, hull, driver, used }]` and each rider
has `h.ride = uid`.

Trap: `spec.vehicles` comes from `run.garage`. `T.missionSpec` called **after** `T.leaveGarage` gives the page's
suggestions again, not the picks (verified: `['wing','crawler']` before, `['skiff','crawler']` after). Read
`run.mission.vehicles`, or build the spec before setting out.

Screen data: `run.garage.picks`, `T.VEHICLES[i]` `{ id, name, icon, seats, speed, hull, ground, blurb, cards }`,
`T.PAGE_BY[pageId]` `{ name, blurb, rules, suggest }`.

### 2.4 `mission`: launching, and handing the result back

`T.launchMission(run, type, tier, pageId?)` (run.js:738) is five lines, and doing them by hand gives the same
run to the byte (the check compares them at every mission):

```js
T.settlePurses(run);                                            // no-op once the route is open
const { spec, seed } = T.missionSpec(run, type, tier);          // section 4; pure, uses run.nodeId
run.launched++;
run.mission = T.startMission(run, spec, type, tier, seed);      // the engine's mission object, m
if (type === 'boss') run.mission.enemies.filter((e) => e.type === 'heart')
  .forEach((e) => (e.name = T.expeditionOf(run).threatDef.foe)); // the threat names the Heart
run.phase = 'mission';
```

`T.missionSpec(run, type, tier, pageId?, nodeId = run.nodeId)` → `{ spec, seed }` changes nothing in the run, so
it can be called before the stop is chosen (that is what `T.previewStop` does) and again afterwards (apart from
`spec.vehicles`, above).

`T.startMission(run, spec, archetype, tier, seed)` (engine.js:388) → `m`:

- `m.heroes` **is** `run.heroes` (the same array, the same objects). Each pilot is reset for the mission:
  `uid`, `pos = spec.starts[i % spec.starts.length]`, `downed = false`, `hp = max(1, hp)`, `states = {}`,
  `temp = []`, `track = []`, `held = []`, `heldDie = []`, `pool = 15`, `rested`, `carrying = 0`, no `ride`,
  gear cooldowns, `roundFlags`; then gear and instinct `missionStart` banks.
- `m.purses = run.purses.slice()` and `m.owner` (seat of each pilot); `m.secondWindUsed = !!run.secondWindUsed`.
- foes are spawned from `spec.enemies` with `m.foeHp` and `m.foeLv` applied; the Heart gets `run.bossBonusHp`.
- **It reads `T.Board`** (`B.build(spec.board)`, spawning, vehicles) and **it begins round 1**
  (`T.beginRound(m)`): `m.round === 1`, `m.phase === 'hero'`, every pilot has already rolled 4 dice into
  `h.held`, and every foe already holds an `intent` chosen on the graph board.

When the mission ends, the UI's `missionDone` (mission.js:3029) does exactly this, lost or won:

```js
T.missionRewards(run, m);     // makes run.lastReward; draws the trait offers from the 'loot' stream
T.applyMissionResult(run);    // applies it; run.mission = null; phase 'reward' or 'summary'
```

`T.missionRewards(run, m)` (run.js:819) → `run.lastReward`:
`up = 2 + bonuses + (elite ? 1 : 0)`; `crystals = 4 + tier + 2 × bonuses + (elite ? 4 : 0) + (boss ? 10 : 0)`;
`purse = T.splitCrystals(crystals, purses)`; `offers = T.cardOffers(run, 3)` (up to 3 traits a pilot, none
offered twice). It does not move the run.

`T.applyMissionResult(run)` (run.js:895):

| Outcome | Condition | What happens | Phase |
|---|---|---|---|
| won | `m.won` | purses + `rw.purse`; every pilot `upUnspent += rw.up`; a downed pilot gets up at `max(4, floor(maxHp × 0.25))`; then everyone `hp = min(maxHp, hp + ceil(maxHp × 0.25))`; `states = {}`, `temp = []`; `run.won = true` if `m.isBoss` | `reward` |
| lost, Lifeline | `!m.won`, not the boss, not every pilot `downed`, `run.lifeline > 0` | `run.lifeline--`, `run.stats.lifelineUsed = true`; the reward is emptied (`rw.lifeline = true`, `up 0`, `crystals 0`, `offers` all `[]`, `picked` all `true`); every pilot `downed = false`, `hp = max(6, floor(maxHp × 0.5))` (13 of 26) | `reward` |
| lost for good | `!m.won` and (boss, or every `m.heroes[i].downed`, or no Lifeline) | `run.over = true`; `run.stats.wiped = true` if all were down; purses and Lifeline untouched | `summary` |

Always: `run.mission = null`; `run.purses = m.purses.slice()`; `run.secondWindUsed = m.secondWindUsed`;
`run.stats.missions++`, `.kills += m.stats.kills`, `.rounds += m.round`; one entry pushed to `run.history`.

`T.missionRewards` must be called first **every time**: `T.applyMissionResult` reads `run.lastReward`, throws if
it is null, and would pay out the last mission's reward again if it is stale. On a loss the offer is still
drawn from the `loot` stream and then thrown away.

### 2.5 `reward`

| Step | Call | Notes |
|---|---|---|
| take a trait | `T.execCommand(run, { op: 'takeCard', hero: i, card, drop? }, seats)` → `T.takeOfferedCard(run, cardId, heroIdx, dropId?)` | only a card in `rw.offers[i]`, once. With nine cards in the kit (`T.isSwapOffer(run, i, card)`): with `drop` (one of `T.swapDrops(h, card)`) the new trait flies and `drop` goes to `h.reserve` with its points; without, the new trait waits in reserve |
| pass | `{ op: 'skipCard', hero: i }` → `T.skipOfferedCard(run, heroIdx)` | 2 crystals to that pilot's purse, once |
| is everyone done | `T.rewardSettled(run.lastReward)` → boolean | the UI's "Onward" waits for it |
| Train | as on the route | |
| onward | `T.finishNode(run)` | below |

A pilot whose offer is empty starts with `rw.picked[i] === true`. Trait offers are made after the Heart too.

`T.finishNode(run)` (run.js:794), used to leave a reward, a haven and an event: marks the node `done`; if the node
is the boss and `run.won`, phase `summary` and `run.over = true`; else `run.available = node.next.slice()`
(or, with `run.skipNext`, the stops two rows on, the skipped row marked done), phase `map`, and
`T.writePassage(run, T.passageKind(run, node), node)` adds a passage to `run.story.log`.

Screen data: `run.lastReward` (section 3.5), `T.CARD[cardId]`, the last entry of `run.history`, `run.lifeline`.

### 2.6 `haven`

`run.haven = { gear: [up to 3 gear ids nobody owns], cons: [], healed: false, bought: [], pet: petRecord | null }`.

| Step | Call | Notes |
|---|---|---|
| rest | `T.havenRest(run, false)` → `{ ok: true }` | each pilot heals half of what it is missing, rounded up; free; may be repeated |
| repair | `T.havenRest(run, true)` → `{ ok }` or `{ ok: false, why: 'need 3 ◇' }` | full vitality for 3 crystals, a crystal at a time from the fullest purse |
| buy gear | `{ op: 'buyGear', hero: i, gear }` → `T.buyGear(run, gearId, heroIdx)` → `{ ok, reserve }` | from that pilot's purse (`T.crystalsFor(run, i)`); 2 slots; a gear with cooldowns adds its card `gear~<id>` to the kit (or reserve if nine) |
| adopt | `{ op: 'adoptPet', hero: i, drop? }` → `T.adoptPet(run, heroIdx, dropId?)` | 4 crystals (`T.PET.PRICE`), 2 pets a pilot; the pet's card joins the kit, or the reserve if it is full |
| Train, kit, sell | as on the route | |
| leave | `T.finishNode(run)` | phase `map` |

Screen data: `T.GEAR_BY[id]` `{ name, price, icon, desc, passive, abilities, card }`, the pet record
`{ id, name, species[3], traits[3], card }`, `T.crystalsFor(run, i)`, `h.gear.length`, `h.pets.length`.

### 2.7 `event`

`run.event.def` is one of the 12 `T.EVENTS`: `{ id, title, icon, text, options: [{ label, cost?: { crystals }, fx, result }] }`.
None repeats in a run (`run.seenEvents`), and one that fits the leg's ground is preferred.

| Step | Call | Notes |
|---|---|---|
| take an option | `T.resolveEvent(run, optIdx, heroIdx?)` → `{ ok: true, result, followup }` or `{ ok: false, why: 'not enough ◇' }` | the run stays in phase `event`, with `run.event.resolved = true`, `.result`, `.followup` |
| follow-up `cardPick` | `{ op: 'evTakeCard', hero: i, card }` (`T.addCard`, then `followup.done = true`), or set `followup.done = true` to take nothing | `followup.offer` is 3 card ids, any pilot who can take one may |
| follow-up `tradeCard` | `T.tradeCard(run, followup.heroIdx, dropId)` → new card id or null | the UI then writes `done`, `dropped`, `gained` on the follow-up itself |
| follow-up `respec` | Train | `followup.hero` is the pilot's name; its points are back in `upUnspent` |
| onward | `T.finishNode(run)` | phase `map` |

All 26 options of the 12 events were resolved in the check. Effects (`fx` keys): `crystals`, `up` (each pilot),
`healAll` (`'full'`, `'half'`, or a number), `damageOne` (never below 1 hp), `nextElite`, `skipNext`,
`bossBonusHp`, `audit` (10 or more crystals in all: every purse halved, rounded up; else +4), `respec`,
`cardPick`, `tradeCard`. "One pilot" is `heroIdx`; **the UI always passes 0**, so on the tabletop the first pilot
takes every event's damage, respec and trade. With no `heroIdx` the engine draws one from the `event` stream.

### 2.8 `summary`

`run.over === true`; `run.won` says how it ended; `run.mission === null`. The engine does nothing more. The UI
(`finishRunMeta`, core.js:1400): `T.progressRecord(h, prevRecipe, at)` and `T.keepMade` for each made pilot
(its traits and points go home; gear, pets and crystals do not), then `meta.runs++`, `meta.wins`,
`meta.bestRow = row of run.nodeId + 1`, `meta.bestKills = run.stats.kills` through `T.loadMeta` /
`T.saveMeta`, then `T.clearSave()`.

Screen data: `run.won`, `run.history`, `run.stats` `{ missions, kills, rounds, lifelineUsed, wiped? }`,
`run.story.log`, the nodes with `done` (the path), each hero's `stats.dmgDealt` and `stats.dmgTaken`
(**these are only counted by the engine's own `T.damage`**; a real-time mission that deals damage its own way
must add to them, and to `h.stats.kills`).

## 3. Shapes

All plain data: no functions, no `undefined`, no `NaN` or `Infinity` (JSON would turn those into `null`).

### 3.1 The run

```js
{
  v: 33,                    // T.SAVE_VERSION
  seed: 11,
  rngs: {},                 // one number per stream, made on first use: squad, map, expedition, atlas, gravity,
                            //   bigmap, story, loot, swap, pets, event (and bot, player for tools)
  launched: 0,              // missions launched so far
  heroes: [],               // 3.2; a mission plays these very objects
  crystals: 6,              // ONLY until T.startMap: then deleted, and `purses` appears
  purses: [6],              // one per player (seat), after T.startMap
  boons: [],                // retired (always empty)
  map: null,                // 3.3
  nodeId: null,             // the stop the squad stands on
  available: [],            // node ids that may be chosen next
  phase: 'draft',
  mission: null,            // the mission under way, else null
  history: [],              // 3.6, one entry a mission played
  bossBonusHp: 0,           // the Envoy's +10 for the Heart
  nextElite: false,         // the next stand-in stop becomes an Elite
  skipNext: false,          // the next T.finishNode jumps a row
  secondWindUsed: false,    // carried into and out of each mission (m.secondWindUsed)
  seenEvents: [],           // event ids met
  stats: { missions: 0, kills: 0, rounds: 0, lifelineUsed: false },   // + wiped: true after a wipe
  lifeline: 1,
  tide: 'rising',           // 'rising' | 'flood'
  length: 'full',           // 'short' | 'full'
  party: { players: [{ name: 'Player 1' }], owner: [0], ready: [false], active: null, rounds: 'turns' },
  won: false,
  over: false,
  lastReward: null,         // 3.5
  haven: null,              // 2.6; stays set after the haven is left
  event: null,              // 2.7; stays set after the event is left
  story: { log: [], threat: null, expedition: null },                 // section 7
  // appear later: garage (only in phase 'garage'), petSeq (pets made so far)
}
```

### 3.2 A pilot (hero)

```js
{ kind: 'hero', uid: null, id: 'cavitt_6134', name: 'Rosh', title: 'the Brawler-in-the-Cloud',
  species: ['human', 'octopus', 'raven'],
  cards: ['oct_cloak', …],            // the kit that flies: 6 to 9; gear cards 'gear~<id>' and pet cards 'pet~…' count
  reserve: [],                        // traits held but left behind
  up: { oct_cloak: [0, 1], … },       // [P, E] per held card, caps 3 and 3 (a gear card stays [0, 0])
  upUnspent: 0, bound: {},
  hp: 26, maxHp: 26, downed: false,
  gear: [],                           // [{ id, cds: [0, 0] }], 2 at most
  pets: [],                           // [{ id, name, species, traits, card }], 2 at most
  stats: { dmgDealt: 0, dmgTaken: 0, kills: 0 },   // never reset: totals for the expedition
  // mission state, reset by T.startMission and left as the mission ended:
  pos: null, pool: 15, held: [], heldDie: [], temp: [], track: [], states: {}, rested, carrying, roundFlags, freeMove, ride?,
  consumables: [], boons: [], faces: null,         // retired or unused
  // only on some: level (set out above level 1), setOut, madeId (a made pilot's recipe), runs }
```

### 3.3 The Tide Map and a node

```js
run.map = { rows: [[0, 1, 2], [3, 4, 5], …, [18]],   // ids; Full: 7 rows, 19 nodes; Short: 5 rows, 13 nodes
            all: { 0: node, … },                     // each node lives here once
            current: null,                           // = run.nodeId once a stop is chosen
            actNames: ['The Light Downhill', 'The Drowned Coast', 'The Quarry Roads'] }   // the three legs' names

node = { id: 0, row: 0, col: 0,       // col 0..2 (the lone boss node has col 1)
         type: 'swarm',               // swarm vault cascade hidden salvage survey crossing elite haven event boss
         tier: 1,                     // 1..3; also the leg: T.actOf(row, map) === tier - 1
         next: [4, 3],                // node ids in the next row
         done: false,
         page: 'highpass',            // atlas page id; null for a haven or event
         g: 6 }                       // gravity of this visit, in g; absent for a haven or event
```

A node's `type` can change once: to `'elite'` when the run owes one (2.2). Row types and tiers by length are in
the missions brief; rows are `Full: t1 t1 t2 t2 t2 t3 t3(boss)`, `Short: t1 t2 t2 t2 t3(boss)`.

Of the first 80 seeds, 57 have a way through an event, a haven and the Crossing; the other 23 do not. A route
does not promise every kind of stop.

### 3.4 A mission spec

`T.missionSpec(run, type, tier, pageId?, nodeId?)` → `{ spec, seed }`. `seed` is
`T.subSeed(run.seed, 'mission:n<nodeId>:<type>:<tier>')`: it belongs to the stop, so the same stop has the same
board, page, weather and title whoever plays it (verified for squads of 1 and 4).

```js
spec = {
  board: { nodes: { 1: { id, x, y, zones: ['A'], height, spawn, hazard, objective, start, label: 'A1', terrain? }, … },
           edges: [[1, 2], …], climb: [], at: { '0,0': 1, … },   // 'col,row' → node id; col 0 is the near edge
           cols: 5, rows: 3, nextId, page },                     // crossing: 8 × 4; vault adds a ledge node
  starts: [6, 7],                       // node ids; at least 2, and at least one per pilot
  enemies: [{ type: 'biter', node: 9 }, …],
  objective: { kind, need?, text, … },  // per archetype: missions brief, section 2
  clock: { value: 10, label: 'Rounds left', onZero: 'lose' } | null,
  spawns: [{ nodes, every, pool, startRound, max }],             // swarm only; [] elsewhere
  hazardSpread: { origin?, everyRounds?, delayed, dormant? },    // cascade, salvage, boss only (key absent elsewhere)
  bonus: [{ id, text, kills? | killType? | clockLeft? | byRound? }],   // two per mission
  isBoss: true,                         // boss only
  eliteKind: 'harrier',                 // elite only
  vehicles: ['skiff', 'crawler'],       // crossing only: one per pilot
  foeHp: 60,                            // percent; ABSENT when 100 (section 8)
  foeLv: -1,                            // foe level shift; ABSENT when 0
  page: 'highpass',
  place: { gravity: 'light' | 'normal' | 'heavy', g: 6, weather: 'calm' | 'wind' | 'fog', wind: 0 | 1 | -1 },
  title: 'Hold the Beacon',             // one of three per archetype; the boss takes the threat's name
  blurb: '…',
}
```

`spec.blurb` is fixed text and does not follow the numbers (Cascade's says "Two channels" when `need` is 4;
the Elite's still promises a boon). Show `spec.objective.text`, `spec.clock`, `spec.bonus[].text`.

### 3.5 `run.lastReward`

```js
{ up: 4, crystals: 9, purse: [5, 4],            // purse[seat], sums to crystals
  offers: [['hum_lang', 'hum_coop', 'owl_bones'], ['eel_buoyancy', …]],   // per pilot, up to 3
  boons: null,
  bonus: [{ id, text, achieved, … }],           // copies of m.bonus
  title, won, rounds, kills,
  picked: [false, false], boonPicked: [true, true],
  lifeline: true }                              // only after a Lifeline loss
```

### 3.6 A history entry

```js
{ title: 'Cascade', archetype: 'cascade', won: true, rounds: 5, kills: 3,
  foe: 'Kiter',            // name of the boss, else the elite, else the first foe on m.enemies
  close: false,            // someone downed, or below a third, when the mission ended
  hurt: 0,                 // index of the pilot who came off worst
  notes: [{ r, hero, text }] }   // the players' own lines (m.log entries with who: 'note')
```

## 4. What the run layer reads back from a mission

Recorded with a `Proxy` around the mission during `T.missionRewards` and `T.applyMissionResult`, for a win, a
clock loss and a wipe; the check fails if this list ever changes. **Nothing is written to the mission.**

| Field | Read by | Used for |
|---|---|---|
| `m.won` | both | everything: rewards, Lifeline, `run.won`, history |
| `m.isBoss` | both | +10 crystals; `run.won`; no Lifeline at the Heart |
| `m.archetype` | both | `'elite'` pays +1 UP and +4 crystals; history |
| `m.tier` | rewards | crystals |
| `m.title` | both | reward and history, and the passage title "After …" |
| `m.round` | both | `rw.rounds`, `history.rounds`, `run.stats.rounds`, the story's `{ROUNDS}` |
| `m.stats.kills` | both | `rw.kills`, `history.kills`, `run.stats.kills` |
| `m.bonus[]` (every own field), `.achieved` | rewards | truthy `achieved` counts; each goal is copied whole into `rw.bonus` |
| `m.purses[]` | result | **becomes `run.purses`** (then the reward is added) |
| `m.secondWindUsed` | result | becomes `run.secondWindUsed` |
| `m.enemies[]` `.boss`, `.elite`, `.name` | result | the history's `foe` |
| `m.log[]` `.who` (and `.r`, `.hero`, `.text` where `who === 'note'`) | result | the players' story lines |
| `m.heroes[].downed` | result, **only on a loss** | every one `true` is a wipe |

And on the run's own pilots (which `m.heroes` are): `h.hp`, `h.maxHp`, `h.downed`; it writes `h.hp`,
`h.downed`, `h.states = {}`, `h.temp = []`, `h.upUnspent`.

**Not read by the run layer:** `m.over`, `m.lost`, `m.phase`, `m.clock`, `m.objective`, `m.board`, `m.place`,
`m.seed`, `m.rngs`, `m.fields`, `m.vehicles`, `m.pets`, the rest of `m.stats`. Set `over`, `lost` and
`phase = 'over'` anyway, as `T.checkEnd` does: a save taken at that moment should say the mission is finished.

A mission object made by hand with only the 13 top-level fields `archetype, tier, title, isBoss, won, round,
stats: { kills }, bonus, purses, secondWindUsed, enemies, log, heroes` goes through rewards, result, save and
load, `T.finishNode` and the story (checked).

## 5. A driver to copy

The check runs this block as printed (it is cut from this file), to a won summary, saving and loading between
calls.

```js
// DRIVER: the run layer for a game that plays its own missions. `T` is game/tumult-engine.js.
// `ui` is the game's own screens; each method returns the player's choice.
function startRun(seed, recipes, opts) {
  const run = T.newRun(seed); // phase 'draft'
  run.tide = opts.tide || 'rising'; // 'rising' (Steady wind) | 'flood' (Gale)
  run.party = T.newParty(opts.players || 1); // one pilot a player
  T.setLength(run, opts.length || 'full'); // before the route opens
  for (const rec of recipes) {
    const h = T.heroFromPrebuilt(run, rec); // a T.PREBUILTS entry, or a made pilot's recipe
    T.awaken(h); // two Ethereal faces awake, at least
    run.heroes.push(h);
  }
  T.startMap(run); // purses, Tide Map, expedition, first passage: phase 'map'
  return run;
}

// One screen of the run. Call it again after it returns, until run.phase is 'mission' (play it, then call
// endMission) or 'summary' (the expedition is over). T.serializeRun(run) between calls is a save.
function step(run, ui) {
  if (run.phase === 'map') {
    const stops = run.available.map((id) => ({ id, node: run.map.all[id], preview: T.previewStop(run, id) }));
    ui.train(run); // T.adjustUp(h, cardId, 'P' | 'E', 1) while h.upUnspent > 0
    return T.chooseNode(run, ui.stop(stops, T.currentPassage(run))); // -> garage | mission | haven | event
  }
  if (run.phase === 'garage') {
    ui.vehicles(run, T.garagePage(run)).forEach((v, i) => v && T.pickVehicle(run, i, v));
    return T.leaveGarage(run); // -> mission: run.mission is set, with run.mission.vehicles
  }
  if (run.phase === 'reward') {
    const rw = run.lastReward;
    run.heroes.forEach((h, i) => {
      if (rw.picked[i]) return; // nothing on offer, or the Lifeline
      const card = ui.trait(run, i, rw.offers[i]); // a card id, or null to pass for 2 crystals
      if (!card) return T.skipOfferedCard(run, i);
      const full = T.isSwapOffer(run, i, card); // nine in the kit: one stays behind, or the new one does
      T.takeOfferedCard(run, card, i, full ? ui.drop(run, i, card, T.swapDrops(h, card)) : undefined);
    });
    ui.train(run);
    return T.finishNode(run); // -> map, or summary after the Heart
  }
  if (run.phase === 'haven') {
    ui.haven(run, run.haven); // T.havenRest(run, full), T.buyGear(run, gearId, i), T.adoptPet(run, i), T.sellGear(run, i, gi)
    return T.finishNode(run); // -> map
  }
  if (run.phase === 'event') {
    const res = T.resolveEvent(run, ui.option(run, run.event.def), 0); // { ok, why?, result, followup }
    if (!res.ok) return res; // not enough crystals: the phase is still 'event', ask again
    if (res.followup) ui.followup(run, res.followup); // cardPick: T.addCard; tradeCard: T.tradeCard; respec: train
    return T.finishNode(run); // -> map
  }
}

// The mission is over. `out` is what the real-time game measured: { won, beats, kills, bonus: { id: true } }.
// Vitality is already where the run reads it: run.mission.heroes IS run.heroes, so h.hp and h.downed are set.
function endMission(run, out) {
  const m = run.mission;
  m.won = !!out.won;
  m.lost = !out.won;
  m.over = true;
  m.phase = 'over';
  m.round = out.beats; // "rounds": the reward screen, the history, the story
  m.stats.kills = out.kills;
  m.bonus.forEach((b) => (b.achieved = !!out.won && !!out.bonus[b.id]));
  T.missionRewards(run, m); // always first, lost or won: it makes run.lastReward
  T.applyMissionResult(run); // -> reward (won, or lost with the Lifeline) | summary
  return run.phase;
}
```

This driver takes `run.mission` as `T.chooseNode` and `T.leaveGarage` make it: the engine's own mission, with
the graph board and round 1 begun. If Landfall would rather not start the turn game at all, replace the launch
with the six lines of 2.4 and put its own object in `run.mission` (section 4 says what it must hold); then
`T.chooseNode` cannot be used for mission stops as it is, because it launches.

## 6. Saving and loading

| Call | Does |
|---|---|
| `T.serializeRun(run)` → string | `JSON.stringify` of the run, with `mission.heroes` written as `null` (they are `run.heroes`) and `mission.fx` as `[]` |
| `T.deserializeRun(json)` → run | parses; migrates older versions step by step to `T.SAVE_VERSION` (33); throws `'this save is from a newer version of the game'`; sets `mission.heroes = run.heroes`; registers the pilots' pet cards in `T.CARD` |
| `T.saveRun(run)` → boolean | `localStorage['tumult_v2_run'] = T.serializeRun(run)`; `false` when storage is missing or full |
| `T.loadRun()` → run or null | reads and deserializes that key; `null` on any error |
| `T.clearSave()` | removes that key |
| `T.loadMeta()` / `T.saveMeta(meta)` | `localStorage['tumult_v2_meta']`: `{ runs, wins, bestRow, bestKills }` |

- A run can be saved in any phase, a mission in its first round included; the copy read back writes out the same
  bytes, and play carries on from it (the check reloads after every step of every run).
- **Use `T.serializeRun` and `T.deserializeRun` with a key of Landfall's own.** `T.saveRun` writes the
  tabletop's key: on the same origin a Landfall save would replace the player's tabletop expedition, and a
  tabletop page would then load a Landfall run into a turn mission.
- Anything Landfall adds to the run or the mission must be JSON-safe, and must not be named `fx` or `heroes` on
  the mission. Terrain and positions can live on `run.mission` (saved with it) or beside the run (then save
  only between stops).
- When the UI saves: after `T.startMap`, after every `T.chooseNode`, vehicle pick and set-out, after every
  action in a mission, on entering a reward, after every `T.finishNode`, and on leaving for the title. It does
  not save after `T.resolveEvent`, a purchase or a trait pick; those are saved at the next `T.finishNode`.
- A haven's stray is registered as a card only when adopted, and pilots' pets on load; nothing else in a save
  needs registering.
- Migrations of saves older than 33 were not run: **unverified**.

## 7. The expedition wrapper

Made by `T.beginExpedition(run)` inside `T.startMap`. All of it is words and ids on `run.story` and the map; it
changes no rule except which page a stop is played on.

```js
run.story = {
  threat: 'the Quarry Hive',                 // T.threatName(run); T.threatTitle(run) → 'The Quarry Hive'
  expedition: { patron: 'gold_salvage', domain: 'gold', threat: 'hive',
                legs: [{ ground: 'air', name: 'The Light Downhill', scene: 'scene/WINGMAN' },
                       { ground: 'sea', … }, { ground: 'land', … }] },
  log: [passage, …] }                        // the chronicle; T.currentPassage(run) is the newest
passage = { n: 1, kind: 'start' | 'win' | 'close' | 'loss' | 'haven' | 'event' | 'leg' | 'finale',
            title: 'Setting out', scene: 'scene/…',
            lines: [{ who: 'terminal' | heroIndex, text, src, own? }] }
```

| Part | Drawn by | Stream | Text lives in |
|---|---|---|---|
| patron (6) and threat (6) | `T.newExpedition(run)` (story.js:43) | `expedition` | `T.PATRONS` `{ id, domain, title, brief }`, `T.THREATS` `{ id, name, ground, foe, look }` (`src/data/expeditions.js`) |
| three legs: land, sea, air in an order, the last the threat's own ground | same | `expedition` | `T.GROUNDS[ground].names` and `.scenes` (same file) |
| a page for every board stop, of its leg's ground | `T.chartPages(run)` (story.js:74) | `atlas`, `bigmap` | `T.ATLAS` (9 pages), `T.BIG_ATLAS` (2), `T.PAGE_BY[id]` (`src/data/atlas.js`) |
| gravity of each stop | `T.chartPages` | `gravity` | `T.LANE_GRAVITY`: lane 0 (col 0) 3 to 6 g, lane 1 0.8 to 1.2 g, lane 2 (col 2) 0.1 to 0.3 g; `T.GRAVITY` names the bands (`src/data/world.js:181`) |
| weather of each visit | `T.placeConditions` in `T.missionSpec` | the mission's `place` sub-seed | the page's `skies`; `T.WEATHER` |
| passages | `T.writePassage(run, kind, node)` (story.js:138) | `story` | `T.TERMINAL_LOG`, `T.VOICES[clade]`, `T.PASSAGE_SCENES` (`src/data/story.js`) |
| events by ground | `T.pickEvent` | `event` | `T.EVENT_GROUNDS` |

Reading it: `T.expeditionOf(run)` → the expedition plus `patronDef` and `threatDef`; `T.groundAt(run, row)` →
`'land' | 'sea' | 'air'`; `T.legName(run, row)`; `T.actOf(row, run.map)` → 0, 1 or 2; `run.map.actNames`.

- The threat renames the finale: `spec.title` is `T.threatTitle(run)`, `spec.blurb` begins with
  `threatDef.look`, and `T.launchMission` renames the Heart to `threatDef.foe`. Its rules do not change.
- A stop's page prefers one whose own gravity fits the stop's lane; otherwise the stop is visited at a gravity
  drawn from the lane's list, so `node.g` (and `spec.place.g`) can differ from `T.PAGE_BY[page].gravity`.
  Every node's `g` fits its lane (checked on five routes).
- The Crossing's page is one of the two big pages, of the leg's ground when there is one (there is no big air
  page), so its ground can differ from its leg's.
- The first passage's Terminal line says "Two pilots registered" or "Squad of two" whatever the squad's size,
  and the win line says "Both pilots standing" (`T.TERMINAL_LOG`): the story text assumes a pair.

## 8. How squad scaling shows up in the spec

Every mission is written for two new pilots (power 20). `T.scaleFor(run, { tier, row })` →
`{ size, power, over, under, hp, foes, fewer, need, swarm, clock }` and `T.missionSpec` folds it in; nothing
else is needed. A lone new pilot: `{ power: 10, under: 10, hp: 60, fewer: 2, need: -1, swarm: -1, clock: 1 }`.

The same stops (seed 11), built for squads of new pre-made pilots, Steady wind:

| archetype (tier) | squad | `spec.foeHp` | `spec.foeLv` | foes | `objective.need` | `clock.value` | swarm `max` | `starts` |
|---|---|---|---|---|---|---|---|---|
| swarm (1) | 1 / 2 / 3 / 5 | 60 / absent / 150 / 250 | -1 / absent / 1 / 3 | 1 / 3 / 5 / 8 | 6 / 7 / 8 / 10 | 10 / 10 / 10 / 10 | 2 / 3 / 4 / 6 | 2 / 2 / 3 / 5 |
| vault (1) | 1 / 2 / 3 / 5 | 60 / absent / 150 / 250 | same | 1 / 3 / 5 / 9 | 2 / 3 / 4 / 4 | 10 / 9 / 9 / 9 | | same |
| hidden (1) | 1 / 2 / 3 / 5 | same | same | 1 / 2 / 4 / 6 | 2 / 3 / 4 / 6 | 11 / 10 / 10 / 10 | | same |
| cascade (1) | 1 / 2 / 3 / 5 | same | same | 1 / 3 / 5 / 7 | 3 / 4 / 5 / 7 | 10 / 9 / 9 / 9 | | same |
| salvage (1) | 1 / 2 / 3 / 5 | same | same | 1 / 2 / 4 / 4 | 2 / 3 / 3 / 3 | 8 / 7 / 7 / 6 | | same |
| survey (2) | 1 / 2 / 3 / 5 | same | same | 1 / 3 / 3 / **1** | 5 / 6 / 7 / 9 | 6 / 5 / 5 / 4 | | same |
| crossing (2) | 1 / 2 / 3 / 5 | same | same | 4 / 6 / 8 / 7 | 4 / 5 / 6 / 8 | 8 / 7 / 7 / 6 | | same |
| elite (2) | 1 / 2 / 3 / 5 | same | same | 2 / 4 / 6 / 9 | none | none | | same |
| boss (3) | 1 / 2 / 3 / 5 | **45** / absent / **170** / **310** | same | 3 / 4 / 5 / 7 | none | none | | same |

- Solo shows up as: `spec.foeHp: 60` (boss 45), `spec.foeLv: -1`, two fewer rank-and-file foes, `need` one
  lower, a swarm cap one lower, and one more round on every clock the tide shortens (not a hold's).
  `T.startMission` copies `foeHp` and `foeLv` to `m`, and spawned foes have the scaled vitality:
  the solo Heart has 72, the pair's 159, the trio's 270.
- `spec.starts` has two entries for a lone pilot (the second is unused).
- **Two pilots leave no trace**: `foeHp` and `foeLv` are absent, not 100 and 0. Read them as
  `spec.foeHp || 100`, `spec.foeLv || 0`.
- Power also rises on the road when a pilot grows faster than 3 points a row (`T.pilotPowerFor`), and a made
  pilot back from earlier expeditions sets out at its level (`h.level`): scaling is per mission, not per run.
  Always take the numbers from the spec built at launch.
- Big squads run out of room on a 15-space board: the 5-pilot Survey has 11 marks and one foe, and Salvage
  and the Crossing get fewer extras than the formula asks. A land with no fixed number of spaces has to decide
  what "no room" means.
- Difficulty: `run.tide = 'flood'` (Gale) adds need, shortens clocks and gives the Elite an escort from tier 2.

## 9. Where the run layer assumes the turn game

What a real-time mission must supply or fake so the real run code keeps working. Each was run unless marked.

1. **`m.round` is the mission's length.** It becomes "won in round N" on the reward, `history.rounds`,
   `run.stats.rounds` and the story's `{ROUNDS}`. Give it beats. It is 1, not 0, when a mission starts.
2. **`m.stats.kills`** feeds `rw.kills`, the history, `run.stats.kills` and the meta record `bestKills`. Count
   kills there (the engine's own kill path does: `m.stats.kills++`, engine.js:1220).
3. **`m.purses`** must exist and be an array of one number per player. It replaces `run.purses` when the
   mission ends, so crystals changed on the run during a mission are lost, and a mission with no `purses` throws.
4. **`m.bonus[].achieved`** must be set by the mission. The engine sets it in a private `finalizeBonus`, reached
   only through `T.checkEnd(m)`. `T.checkEnd` does not read `T.Board` (run with `T.Board` made to throw), so a
   real-time mission may call it; it then decides goals from `m.stats.lowHp`, `m.stats.kills`,
   `m.stats.ambushDmg`, `m.stats.hazardDmg`, `m.stats.wrecks`, `m.stats.foundRound`, `m.clock.value`, `m.round`
   and which foes are `alive`. It also declares the mission won (a `kill` objective with no live target, a
   salvage delivery by `h.pos`) or lost (nobody standing), and it treats `h.pos` and `ob.docks` as node ids.
5. **The Heart's bonus "Every pilot standing" tests for exactly two** (`T.liveHeroes(m).length === 2`): run
   with 1, 2 and 3 pilots it came out false, true, false on a clean win. A solo player or a trio can never earn
   it through `T.checkEnd`. Decide it yourself, or leave it.
6. **A wipe is `downed === true` on every pilot**, not hp 0. A pilot at 0 hp with `downed: false` counts as
   standing, and the Lifeline would then carry a loss that should have ended the run.
7. **A loss that is not a wipe is assumed to be the clock.** The run layer never looks at `m.clock`; any
   `m.won === false` with someone standing spends the Lifeline (once), and the lost stop is not replayed.
8. **`T.startMission` plays the opening of a turn game.** It builds the graph board, places pilots and foes on
   nodes, begins round 1, rolls every pilot's first 4 dice and picks every foe's first intent on the graph.
   Landfall's first beat must either use that roll or know it is rolling a second time; the intents must be
   chosen again from positions on the land.
9. **`h.stats.dmgDealt`, `h.stats.dmgTaken`, `h.stats.kills`** are shown at the summary and only the engine's
   `T.damage` and kill path count them (**read, not run here**).
10. **The texts speak the turn game.** `objective.text` ("Interact ×3", "2 AP or a die of the mark's element"),
    `clock.label` ("Rounds left"), `bonus[].text` ("Finish with 3+ rounds to spare", "Win within 6 rounds"),
    page `rules`, `T.previewStop`'s `spawns.every/from` and event text ("one hero") are all in rounds, AP and
    spaces. A beat must mean a round for them to stay true, or they need rewording.
11. **Growth is paced for the turn game.** Scaling expects about 3 upgrade points a pilot a row
    (`T.SCALING.ROAD_UP`), which the unchanged rewards give. Changing rewards moves the difficulty.
12. **`run.party.rounds`, `party.ready`, `party.active`** and the in-mission commands of `T.execCommand`
    (`face`, `walk`, `ready`, …) are the turn game's table manners: they require `m.phase === 'hero'` and take
    turns by seat. The between-mission commands (`adjustUp`, `autoUp`, `loadCard`, `sellGear`, `takeCard`,
    `skipCard`, `buyGear`, `adoptPet`, `evTakeCard`, `pickVehicle`, `setOut`, `addHero`) do not.
13. **The kit is locked while `run.mission` is set** (`T.changeLoadout`), and gear cooldowns
    (`h.gear[].cds`), the track and the dice are reset by the next `T.startMission`, not by the result.
14. **"One pilot" in an event is pilot 0** on the tabletop UI (2.7).
15. **Meta progression is the UI's**: `bestRow` is the row of `run.nodeId` plus one; nothing in the engine
    counts expeditions.

## 10. Other things that surprised

- The spec for two new pilots carries no scaling fields at all (section 8).
- `T.missionRewards` on a loss still draws the trait offers (it moves the `loot` stream), then they are
  discarded: a lost mission changes later offers.
- A haven's free rest can be taken again and again (each time half of what is still missing); the UI shows a
  tick but keeps the button.
- `run.haven` and `run.event` stay on the run after the stop is left; `run.garage` is deleted.
- `spec.vehicles` after set-out is not what was picked (2.3).
- `T.finishNode` has no guard (section 2).
- An Elite pays an extra upgrade point and 4 crystals, and its `blurb` still says it rewards a boon; boons are
  retired (`rw.boons` is always `null`, `T.BOONS` is empty).
