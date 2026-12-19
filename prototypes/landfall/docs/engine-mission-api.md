# Landfall — the mission-level engine API

What a real-time mission may call in the Tumult engine, what it may call only with a precondition, and what it
must port because the function reads the board. Read with `ARCHITECTURE.md` ("Engine first") and
`engine-run-api.md` (the run layer around a mission).

**How this was verified.** Tumult 2.149.1, `T.SAVE_VERSION` 33, the bundle `game/tumult-engine.js` (and
`tools/load.js`, same results). Every signature, field and behaviour below was read in the source and then
called in Node; `checks/mission-api.check.js` repeats the load-bearing ones on every run (75 checks, exit 0).
The few things read but not run are marked **unverified**. Line numbers are `src/engine/engine.js` unless
another file is named.

Samples of the real data are in `docs/samples/` (`make-samples.js` regenerates them): a mission spec for each
archetype for a solo pilot and for the "Play now" pair, four missions as `T.startMission` leaves them, the six
pre-made kits with every number resolved, and `verbs-needed.md`.

## The rule, and two ways to hold it

The engine's geometry is a graph: `m.board`, node ids, `unit.pos`, and the ten functions of `T.Board` (`build,
walkNeighbors, allNeighbors, adjacent, los, sharesZone, dist, within, path, stepToward`). Landfall's geometry is
the land. So no rule may be decided by a board read. There are two ways to run the engine under that rule, and
this document holds for both:

| | Strict (the check) | Pinned (`ARCHITECTURE.md`) |
|---|---|---|
| Setup | after `T.startMission`: `m.board = null`, every `pos = null` | board kept, `u.pos` = nearest pad every tick |
| A board-bound branch | **throws** `TypeError` (often half-way through, see `T.damage`) | **runs silently on the graph**: moves `pos`, picks targets by pad distance |
| Worst trap | `B.dist/adjacent/los(board, a, b)` return early when `a === b`, so with all `pos` null they answer 0 / false / false without throwing | nothing throws, so a missed case is a wrong rule nobody sees |

The lists below are the same either way: a function in CALL AS IS never reads the board; one in CALL WITH CARE
reads it on some branch, and the care is how to stay off that branch; one in RE-IMPLEMENT reads it at its core.
The check runs strict, counts zero calls to `T.Board` over 30 beats, and shows once (its part 6) what the
same `T.damage` call does on a kept board when the care is skipped: the pilot and the foe both change pad.

---

## 1. CALL AS IS

None of these reads the board. Returns are as observed.

### Mission and units

| Call | Effect |
|---|---|
| `T.clone(v)` | Deep copy of plain data; throws on anything else. `T.clone(m)` is a second mission. A board-free mission still clones and round-trips through JSON unchanged. |
| `T.stream(holder, key)` → `rng` | A random stream whose state is the number `holder[key]`. `rng()`, `rng.int(n)`, `rng.pick(arr)`, `rng.shuffle(arr)` (a copy). The mission's are `T.stream(m.rngs, 'dice' \| 'foes' \| 'hybrid')`. A new purpose takes a new key; seed it with `T.subSeed(m.seed, key)`. |
| `T.liveHeroes(m)`, `T.liveEnemies(m)`, `T.livePets(m)` | Standing pilots (`!downed`), living foes (`alive`), living pets (`!dead`). |
| `T.petsOf(m, h)`, `T.petOwner(m, p)`, `T.exposedPets(m)` | Pets and their pilot; exposed = not sheltered (see `T.sheltered` under care). |
| `T.say(m, text, who)`, `T.fx(m, ev)` | Append to `m.log` (`{ r, who, text }`) and `m.fx` (events for a view: `roll, round, play, dmg, shielded, miss, heal, revive, down, death, state, reveal, revealArea, move, spawn, decoy, hull, wreck, gear, trap, trapSet, flood, phase2, ramp, interact, over`). Nothing reads them back; a real-time view may drain `m.fx` each tick. |
| `T.checkEnd(m)` | Sets `m.won` if a `kill` objective's `target` type has no living foe; `m.lost` if no pilot stands; on either, `m.over = true`, `m.phase = 'over'`, bonuses finalised (`m.bonus[i].achieved`), an `over` fx. Idempotent once over. Call it after every action and every foe's move, as the engine does. (Its salvage branch is under care.) |
| `T.missionRewards(run, m)`, `T.applyMissionResult(run)` | The run layer takes a board-free mission as it is (run for salvage, elite and boss wins). See `engine-run-api.md`. |

### Pilots

| Call | Effect |
|---|---|
| `T.makeHero(spec)` → hero | `spec = { id, name, title, species[], cards[], reserve[], up: { card: [P, E] }, pets[] }`. Vitality `T.RULES.VITALITY` (26), pool 15, nothing banked, `uid` null until a mission starts. The run layer's `T.heroFromPrebuilt(run, pb)` then `T.awaken(h)` is how "Play now" makes one. |
| `T.heroP(h, cardId)`, `T.heroE(h, cardId)` | The card's Physical and Ethereal level, 0..3 (`h.up[cardId]`). |
| `T.diceSet(h)` → 15 kinds | One element die (`'M','C','S','T'`) per card with E ≥ 1, the rest `'plain'`. Pre-mades: Rosh C,S; Ekora C,C,T; Nedira M,M; Echo S,T; Karenth T,C; Slingshot M,T. `T.DICE[kind].faces` are a die's faces; a plain die's are `T.RULES.FACES` (M, C, S, T, O and fifteen AP). |
| `T.instinctsOf(h)` → `[{ clade, name, hook, val, txt }]` | One passive per clade of the pilot. |
| `T.boonVals(h, hook)` → values, `T.boonSum(h, hook)` → number | Every value hung on a hook by the pilot's gear passives, boons and instincts. Throws `unknown passive hook` for a name not in `T.BOON_HOOKS`. See "Hooks". |
| `T.weaponBonus(h, kind)` → n, `T.weaponReach(kind)` | What a pilot's weapons add to a strike of that kind (`melee` → melee weapons; `los`, `any` → ranged; `area` → none). `T.damage` adds it itself when `opts.strike` is set. |
| `T.healUnit(m, u, amt)` → healed | Heals up to `maxHp`; a **downed pilot gets up** with `min(maxHp, amt)`. 0 for a dead pet or `amt ≤ 0`. |

### Dice (pool + banked = 15, always)

`h.pool` counts dice in the pool; `h.held` are banked faces and `h.heldDie` the die each came from (same
length); `h.temp` are minted faces, never counted in the fifteen and cleared at the downbeat. `T.rollDice`,
`T.pay` and `T.spendAsAP` throw `dice invariant broken …` if the count is ever off.

| Call | Effect |
|---|---|
| `T.setRollPick(h, kinds)` → `{ ok: true, pick }` | Chooses the element die of the next rolls (one kind, `T.RULES.ROLL_EL`), from the pilot's own kinds; anything else gives `pick: []` and clears the choice. It stays until changed. `T.rollPickNow(h)` → the kinds the next roll will take. |
| `T.rollDice(m, h)` → faces | Takes `min(4, h.pool)` dice (3 plain + the chosen element die while the pool has them), rolls each on `T.stream(m.rngs, 'dice')`, banks them, pushes a `roll` fx `{ hero, faces, kinds, at }`. Returns `[]` on an empty pool. |
| `T.apValue(h)`, `T.elCount(h, el)`, `T.omniCount(h)` | AP, one etherion, Omni, over banked + minted. |
| `T.canPay(h, ap, elt, eln)` → bool | AP ≥ `ap`, and `eln` etherions of `elt` counting Omni as any (an `'O'` cost is paid in Omni alone). |
| `T.pay(h, ap, elt, eln)` | Removes them: minted first, then banked (a banked die returns to the pool). Etherions first, falling back to Omni. Returns nothing. |
| `T.payableAsAP(h, ap, elt, eln)` → bool | Not payable now, but would be after spare dice are spent as AP. |
| `T.mint(h, face, n)` | `n` temporary faces into `h.temp`. |
| `T.draw(h, face, n)` → got | Banks `n` dice from the pool showing that face, die picked by `T.drawKind(h, face)`. |
| `T.valve(m, h)` → bool | One banked M, C, S and T become one banked Omni (four dice back, one out). False without all four. |
| `T.apSpends(h)` → `[[i], [i, j], …]`, `T.canSpendAsAP(h, idx)`, `T.spendAsAP(m, h, idx)` → `{ ok }` | One banked Omni, or any two banked etherions, become 1 minted AP. `m` may be null. |
| `T.dump(m, h, i)` → bool | Banked die `i` back to the pool. |
| `T.rerollHeld(m, h, indices)` | Rerolls banked dice where they lie; a `roll` fx. |

### Track and faces

| Call | Effect |
|---|---|
| `T.faceKeys(cardId)` | `['P','E']` for a trait; a gear card's own list (`['P','P2']`); a pet card's. **Takes the id, not the card.** |
| `T.isEthFace(fk)`, `T.faceAwake(h, cardId, fk)`, `T.faceNeedE(cardId, fk)`, `T.handFaces(h, cardId)` | Ethereal = `E, E2, E3`. An Ethereal face is awake at E ≥ 1 (`T.RULES.ETHEREAL_MIN_E`); a Physical face always. |
| `T.inHand(h, cardId)` → bool | In the kit and not on the track. |
| `T.commit(h, cardId, dur, cd, note)` → `'committed' \| 'free'` | Puts the card on the track: `{ card, phase: 'dur', left: dur, cd, note }` when `dur > 0`, else `{ card, phase: 'cd', left: cd, cd: 0, note: 'cooling' }`; nothing when both are 0. With a `Freecast` grant on the pilot it spends one and returns `'free'` (no track entry). |
| `T.slideTrack(h, n)` (`T.hasten` is the same) | Each entry's `left` drops by 1, `n` times; a `dur` entry at 0 becomes its `cd` entry; a `cd` entry at 0 leaves (the card is in hand again); `burnt` entries stay. |
| `T.leaveInAir(m, el)`, `T.inAir(m, el)` | Resonance: an Ethereal face leaves its element in `m.air[el] = 2`; `T.inAir` answers the element, `'O'`, or null. `T.AIR_ELS` = M, C, S, T, O. |
| `T.isMounted(card, fk)`, `T.isMountedFace(card, fk)` | Whether a face may be played from inside a vehicle. Data only (`T.MOUNTED_EXCEPT`, the face's `tgt` and verbs). |

### State helpers (the exported ones)

| Call | Effect |
|---|---|
| `T.anchorEnt(m, u, t, chosen)` | `Anchored { t }`, the longer `t` standing. A foe-put anchor on a pilot with `StatusImmune` is refused unless `chosen` is true. (A foe with `StatusImmune` is still anchored: only Weaken is turned away from foes.) |
| `T.markUnit(m, u, { next, pierce } \| { each, t })` | `Marked`: the larger of each part stands. |
| `T.woundUnit(m, u, n, source, heal, kind, stay)` | `Wound { n, owner, heal, kind, stay? }`; a smaller one never replaces a larger. |
| `T.linkUnits(m, a, b, t)` → bool | `Linked { to, t }` on both (any earlier Link of either is cut). False if either is not standing. `T.linkedTo(m, u)` → the other, or null. `T.linkHeal(m, u, amt)` carries a heal across. |
| `T.isHidden(u)`, `T.isAnchored(u)` | Read `Hidden`; `Anchored` or `u.anchoredPerm`. |
| `T.describeState(name, value)` → sentence | A player-facing line for every state (table in "Shapes"). `T.fieldText(m, f)` does the same for a Field. |

### Foes

| Call | Effect |
|---|---|
| `T.spawnEnemy(m, type, tier, pos)` → foe | The only way a foe comes to be outside `T.startMission`: takes its uid from `m.uids`, scales vitality by `m.foeHp` percent, hybridizes it, pushes it on `m.enemies`. `pos` is stored and nothing else: pass `null` (strict) or a pad id. `type` is a key of `T.ENEMIES`; `tier` 1..3 (index `e.ti = tier - 1` into the bestiary's arrays). `elite` and `boss` come from the type (bulwark, harrier, tidecaller and rival are elite; heart is the boss), not the tier. |
| `T.foeHp(hp)` | Bestiary vitality × `T.RULES.FOE_HP` (185) percent. `makeEnemy` has applied it; `T.spawnEnemy` then applies `m.foeHp`. |
| `T.hybridize(m, e)` | Called by `T.spawnEnemy`. Sets `e.clades` (3) and `e.hy = { traits[3], level, P, E, cd: 0 }` from `T.stream(m.rngs, 'hybrid')`; not for `T.HYBRID.NOT` (`spawner`, `heart`). |
| `T.foeLevel(m, e)`, `T.roleDmg(e)` | The hybrid card's level; the foe's strongest role blow. |
| `T.foeHybridFaces(e)` → `[{ fk, key: 'hy:' + fk, ab, sp, card }]` | The faces of its hybrid card a foe can use, Ethereal first. |
| `T.foeAbility(face, P, E)` → ability or null | What a foe makes of a trait face: `{ n, hy: true, kind: 'melee' \| 'los' \| 'area' \| 'ward' \| 'mend' \| 'veil', dmg, push, pull, anchor, weaken, heal, ward }`. |
| `T.enemyAbility(e, key)` (= `T.foeAbilityByKey`) | A role key (`'bite'`) → `T.ENEMIES[type].abilities[key]` (its `dmg` is a per-tier array); `'hy:P2'` → the hybrid ability with numbers and `cdr` = the face's cooldown (at least 1) + `T.HYBRID.REST` (1). |
| `T.enemyDmg(e, ab)` | `ab.dmg[e.ti]` or `ab.dmg`. |

### Data and text

`T.RULES`, `T.CARD[id]`, `T.GEAR` / `T.GEAR_BY`, `T.BASIC` / `T.BASIC_BY`, `T.ENEMIES`, `T.PREBUILTS`,
`T.VEHICLES` / `T.VEHICLE_BY`, `T.TERRAIN`, `T.DICE`, `T.PET`, `T.HYBRID`, `T.BOON_HOOKS`, `T.MISSIONS`.

- `T.ETHERIONS[el]` = `{ name, color, glyph, surface }`: M Mass `#e0533d`, C Charge `#f2c14e`, S Space
  `#5ec8d8`, T Time `#b07cf0`, O Omni `#e7edf2`.
- `src/ui/icons.js` loads in Node as it is (after the engine): `T.UI.ICON_PATHS` (180 keys such as `el.M`,
  `kw.shield`, `enemy.biter`, `gear.aegis`, `basic.strike`, `obj.beacon`, `node.elite`),
  `T.UI.iconPaths(key)` → array of SVG path `d` strings on a 24×24 box (null for an unknown key),
  `T.UI.ic(key, fallback, cls)` → an `<svg>` string, `T.UI.verbIconKey(face, el)` → the icon key for a face's
  first verb, `T.UI.icEl(el, cls)`.
- `src/ui/keywords.js` is DOM-free but **does not load in Node as it is**: it ends
  `})((window.T = window.T || {}))`. With `global.window = global` set first, and `icons.js` loaded before it,
  it loads: `T.UI.KEYWORDS` (46 × `{ id, re, icon, tone, state, tip }`), `T.UI.kwOfState(state)`,
  `T.UI.stateName(state)` (`Preempt` → "Shield (next hit)"), `T.UI.kw(html)` (wraps keywords in chips),
  `T.UI.kwGloss`. In a browser page both load unchanged.

---

## 2. CALL WITH CARE

### `T.startMission(run, spec, archetype, tier, seed)` → `m`

Builds on the board, so call it before the board goes. `{ spec, seed } = T.missionSpec(run, type, tier, pageId,
nodeId)` makes the arguments (or `T.launchMission(run, type, tier)`, which sets `run.mission`). What it leaves:

- `m.heroes === run.heroes` (the same objects: pilots are reset, not copied: hp to max, pool 15, track, states
  and banked dice cleared, uid given). `m.board === spec.board`, which `T.Board.build` has just **mutated**
  (`walkAdj`, `allAdj` added); `m.objective === spec.objective`, `m.spawns === spec.spawns`. Clone the spec first
  if it is to be used twice.
- Round 1 has **already begun** (`T.beginRound`): `m.round === 1`, `m.phase === 'hero'`, every pilot has slid
  its track and rolled (pool 11, 4 banked; pool 10 and 5 banked for Ekora and Karenth, whose otter and koi
  instincts bank a die at the start), every foe has an intent
  chosen on the graph. An aimed intent holds a node id (`intent.aim`, and "node 9" in its label): re-choose
  beat 1's intents on the land.
- A Crossing starts with each pilot riding (`h.ride` = vehicle uid, `m.vehicles`).

Take from the board what the land needs (`spec.board.nodes[id]` = `{ id, x, y, zones, height, spawn, hazard,
objective, start, label, terrain? }`, `spec.starts`, `m.objective.node`, `sp.nodes`), then go strict or pin.

### `T.damage(m, source, target, amount, opts)` → dealt

The one function everything hurts through. `opts = { kind: 'melee' | 'los' | 'area' | 'any' | 'true', pierce,
trueDmg, strike, label, ambush, noReveal, forceZero }` (`kind` defaults to melee). In order (1039-1216):

1. Returns 0 for no target, `amount ≤ 0`, a sheltered pet, a target in `Stasis`, or a `los` blow on a `Hidden`
   target (unless a pilot strikes a `Located` one). A decoy just loses `amount`.
2. A pilot's (or pet's) blow: with `opts.strike`, the first matching `Empower` entry is spent (+`v`, maybe
   pierce), `Morph.bonus` and `T.weaponBonus` are added, `roundFlags.struck` is set; with or without it,
   `Marked` on the target adds `next + each` (and `next` is spent, with its pierce); the striker's `Weak.v` comes
   off. A foe's blow only loses its own `Weak.v`: **Mark never helps a foe**.
3. Shield, unless pierce or true: the larger of the target's `Shield.v` and a foe's own `shield`. An `area` blow
   goes round it unless the `Shield` is `all`, or the target is a Warden or a boss.
4. `Preempt`, if the blow is still above 0: −`v`; `reflect` comes straight off a foe striker's vitality; the
   state is spent. A blow a Shield wholly stopped leaves it waiting. Pierce does not skip it.
5. Vitality falls by what is left; stats; a `dmg` fx. A rider's blow lands on the hull instead.
6. `Linked`: the other unit takes the same number as true damage (one hop).
7. `Thorns`, when a foe struck in melee, **even if the blow was fully stopped**: the foe loses `v + next`
   outright (no Shield); `next` and `push` are spent.
8. `Hidden` breaks on the target for melee, area and any; on a pilot who struck.
9. Death: a foe at 0 → `alive = false`, `m.stats.kills++`, the killer's `stats.kills++`, and `m.won = true` for
   a boss (`m.over` waits for `T.checkEnd`). A pilot at 0 → `Phoenix` raises it, else an `autoRevive` hook once
   a mission (`m.secondWindUsed`), else `hp = 0`, `downed = true`, `states = {}`, `temp = []` (banked dice stay).
   The return is the blow as dealt (99 on a foe with 7 left is 99).

**Board-bound branches, and the lift-out for each.** Lift the field out of the unit before the call, do its
work on the land after. Do the same for the target's `Linked` partner, which the blow reaches in the same call.

| Branch (line) | Strict / pinned | Before | After |
|---|---|---|---|
| Thorns `push` → `pushAway` (1198) | throws with the Thorns damage dealt and `next` unspent / foe changes pad | melee blow by a foe on a target with `Thorns.next` and `.push`: `kb = th.push; delete th.push` | if `Thorns.next` is still there, put `push` back (the blow never arrived); else if the foe lives, shove it `kb` on the land |
| Preempt `reposition` → `B.walkNeighbors` (1139) | throws before vitality is touched / pilot changes pad | `step = pre.reposition; delete pre.reposition` | if `Preempt` is still there, put it back; else step the pilot `step` away from the striker (pilots on foot only) |
| a rider → `T.hitHull` → `T.wreck` (1151, 1173) | throws when the hull reaches 0, with the vehicle already removed and one rider unseated / riders move on the graph | `was = v.hull; v.hull = 1e9` | `took = 1e9 - v.hull; v.hull = max(0, was - took)`; at 0, wreck on the land (port below) |
| downed while `h.carrying` → `m.board.nodes[h.pos]` (1259-1263) | throws with `downed` set but states and minted dice not cleared / writes a crate on a pad | `c = h.carrying; h.carrying = 0` | if downed, the land drops a crate; else `h.carrying = c`. Simpler: never use `h.carrying`, keep the crate in `u.lf` (then `T.checkEnd`'s salvage branch is inert too) |

Two more cares. **It does not guard the dead or the downed**: called on a dead foe it lowers `hp` again and
returns the blow; the door must refuse them. And `fx` events carry `pos: target.pos` (null or a pad): the view
should place them by uid.

`hurt()` in the check is this door, complete, in about 50 lines; `LF.hurt` should be the same.

### `T.heroTurnStart(m, h)`

Does, in order (3256-3289): `T.slideTrack(h, 1)`; for each `roundStart` hook value with `v.round === m.round`,
`T.slideTrack(h, v.hasten)`; each entry of `h.states.Engines` fires (`regen`: heal `val`, and with `cleanse`
drop `Anchored` and `Weak`; `draw`: `T.mint(h, face, mintAlt)` or `T.draw(h, face, val)`; `ap`:
`T.mint(h, 'AP', val)`); `T.rollDice(m, h)` unless `h.rolledAhead`; then two board lines: `keen` (reveal
`Hidden` foes beside the pilot) and `spot` (Mark the nearest unhidden foe within `r`).

Care: call it on a view of the mission that holds no foes, so the two board lines find nothing, then do them on
the land:

```js
T.heroTurnStart(Object.assign({}, m, { enemies: [] }), h);   // same arrays, same rngs: m is what changes
if (T.boonVals(h, 'keen').length) /* each Hidden foe beside h on the land: */ delete e.states.Hidden;
for (const r of T.boonVals(h, 'spot')) /* nearest unhidden foe within r spaces, if not already next-Marked: */
  T.markUnit(m, near, { next: 2 });
```

The check does both this and the steps one by one on a copy, 42 times, and the missions match byte for byte.
Called plainly: strict with all `pos` null it does not throw and `spot` Marks the first foe (distance 0);
pinned, it decides by pads.

### `T.applyEffect(m, actor, f, ctx)` — one verb of a recipe

`ctx = { P, E, card, faceKey, target: uid, ally: uid, node, lastTarget }`; magnitudes in `f` are numbers or
`(P, E) => n`. The engine resolves *who* by geometry inside many verbs. Care: **the land resolves who, then
hands the engine a recipe that names one recipient** (`ctx.target`, `ctx.ally`, or the actor), once per
recipient. Run strict with three pilots:

| | Verbs |
|---|---|
| Right as they are | `shield` (self; `next` → `Preempt`), `hidden` (self), `anchor` (`who: 'self'`, or a foe by `ctx.target`, or an ally by `ctx.ally`), `weaken` (by `ctx.target`; `area: 'all'`), `mark` (by `ctx.target`), `empower`, `thorns`, `stasis`, `hover`, `hazardImmune`, `morph`, `rest`, `heal` (self, `party`, by `ctx.ally`, held = `Phoenix`), `cleanse` (states; `ward` → `StatusImmune`), `mint` (self, ally), `draw`, `reroll` (sets `ctx.pendingReroll`), `haste` (slide, `free` → `Freecast`, `clock`), `engine`, `rewind`, `fix`, `wound` (by `ctx.target`), `reveal` (`target: true` → `Located`), `execute`, `stripShield`, `strike` on one foe by `ctx.target` (with `onKill`), `field` with `around` and no reveal keyword, `field` at `ctx.node` with no `remote` and radius 0, `decoy` at `ctx.node` (any token), `move` with `free` and no node (sets `ctx.pendingFreeMove`), `ifHpBelow`, `ifAir` (spends `m.air`) |
| Silently wrong with no geometry | `shield`/`hidden` with `party` + `allyRange`/radius (everyone); `anchor` ally `adjacent` and `weaken` `area: 'adj' \| 'zone' \| 'adjParty'` and `strike` `area` / `zone_all` / `nearest` and `force` `area` and `heal` `downedAdj` (nobody); `mark`/`reveal`/`strike` `nearest` and `link` (the first foe); `hold`, `throw`, `blink` with no node (nothing); `swap` ally; `aim` ("node null"); `ifAdjacent`, `ifFlanked` (always false, so the `elseVal` is used) |
| Throw strict (board-bound at the core) | `weaken` `area: 'radius'`, `mark` `area`, `cleanse` `field`, `strike` `nodeArea`, a melee `strike` by an actor with `Morph.push`, `wound` `nodeArea`, `force` push / pull, `reveal` radius, `move`, `blink` to a node, `swap` foe, `spring`, `guide`, `field` with `remote`, a placed radius or a reveal keyword, `decoy` `here`, `interact`, `ifOnHazard` |

So: a condition the land can judge (`ifAdjacent`, `ifFlanked`, `ifOnHazard`) is judged on the land and the
recipe passed on without it, with `dmg` already chosen; an area verb is called once per unit the land found; a
verb in the third row is ported. `strike` calls `T.damage` directly, which is safe for a foe target (the
board-bound branches of `T.damage` are all on a pilot target) but skips the door's guard on the dead.
`T.runEffects(m, actor, fxs, ctx)` runs a list through `T.applyEffect` and **swallows a throw** into the log as
"Effect error": do not use it to find out whether a verb is board-free.

### `T.canPlay(m, h, cardId, fk, pick)` / `T.playFace(m, h, cardId, fk, ctx)`

`T.canPlay` checks downed/resting, in hand, awake, Mounted when riding, `T.canPay`, then **`T.targetsFor`** on
the graph. Strict: `self` and `party` faces pass (`{ ok, tg: { need: 'none' }, body }`); `node_move` and
`node_tele` throw; `foe_r2` and `foe_any` offer every foe; `foe_los` says "no valid target". Pinned: all of it
is decided by pads. So Landfall does not call them. **The cost-and-track half, without the effects, is**
(1931-1977):

```js
const card = T.CARD[cardId], face = card[fk];
const elt = face.elt || card.el, eln = face.el || 0;
// gate: !h.downed && !h.rested && T.inHand(h, cardId) && T.faceAwake(h, cardId, fk) && T.canPay(h, face.ap, elt, eln)
//       && (h.ride == null || T.isMountedFace(card, fk))      + the land's own aim check
T.pay(h, face.ap, elt, eln);
T.fx(m, { t: 'play', hero: h.uid, card: cardId, face: fk });
const how = T.commit(h, cardId, face.dur || 0, face.cd || 0, face.n);
if (face.burn) { h.track = h.track.filter((t) => t.card !== cardId);
                 h.track.push({ card: cardId, phase: 'burnt', left: 0, cd: 0, note: 'burnt' }); }
// effects: the land's verbs, with ctx { P: T.heroP(h, cardId), E: T.heroE(h, cardId), card, faceKey: fk }
//          (a `dusk` face is queued in m.dusk as { uid, card, face, P, E, node } and lands at the downbeat)
if (T.isEthFace(fk) && T.AIR_ELS.includes(elt)) T.leaveInAir(m, elt);   // after the effects: they may draw on the air
T.checkEnd(m);
```

Nothing else stops it: `T.pay` and `T.commit` check nothing themselves. `T.pay` on a cost that cannot be paid
silently pays what it can, so `T.canPay` first, always.

### The other "use" functions: same gate, same care

`T.useBasic(m, h, id, ctx)`, `T.useGear(m, h, gi, ai, ctx)`, `T.useVehicleCard(m, h, id, ctx)`,
`T.useConsumable(m, h, ci)` all go through `T.targetsFor` and `T.runEffects`. Strict, the `self` ones work
(`brace`, `brace_T`, the Baton's Overcharge) and so, wrongly, do `spot` and `arc_C` on any foe at all. Use the
cost lines instead:

- Basic (`T.BASIC_BY[id]` = `{ id, n, ap, el?, tgt, fx, txt }`, never on the track): `T.pay(h, b.ap, b.el,
  b.el ? 1 : 0)`, then its verbs at P 0 / E 0.
- Gear ability with `cd: 0` (`!T.onGearCard(ab)`; only the two Overcharges): `T.canUseGear(m, h, gi, ai)` is
  board-free; then `if (ab.omni) T.pay(h, 0, 'O', ab.omni); h.gear[gi].cds[ai] = ab.cd;` and its verbs at 0 / 0.
- Gear ability with a cooldown: it is a face of the gear's card `gear~<id>` in the kit (`faces: ['P', 'P2']`,
  `ap: 0`, `el` = its Omni cost, `elt: 'O'`, `cd`, `dur: 0`, `ability` = index; its `fx` is the ability's own
  array). Pay and commit it like any face and run its verbs at P 0 / E 0, which is what the kit's levels give
  (`T.heroP` and `T.heroE` of a gear card are 0). Run: `gear~aegis` P gave Shield 3 + 1 (the plate's own
  `shieldBonus`), `all: true`, and a one-beat cooldown on the track.
- Vehicle card (`T.vehicleDef(v).cards[i]` = `{ id, n, ap, seat: 'any' | 'driver', weapon?, tgt, fx }`): once
  a beat (`v.used`), `T.pay(h, c.ap)`, `v.used.push(c.id)`, verbs at 0 / 0.

### Smaller cares

| Call | Care |
|---|---|
| `T.checkEnd(m)` | Its salvage branch delivers a crate when `h.carrying && ob.docks.includes(h.pos)`: inert strict; pinned it fires on the nearest pad. Deliver on the land (`ob.done++`, `m.won = true` at `ob.need`) and keep the crate out of `h.carrying`. |
| `T.rollDice` | Banked dice stay banked from beat to beat; only paying, dumping, the Valve and dice-as-AP return them. A pilot who spends nothing rolls 4, 4, 4, 3 and then nothing (run). The tabletop leaves that to the player; real time needs a rule. |
| `T.hitHull(m, v, dmg)` | Board-free until the hull reaches 0; then it calls `T.wreck`. Use the hull lift-out. |
| `T.sheltered(m, pet)` | True while `pet.pos === owner.pos` and the owner stands. Strict, null equals null: a new pet (`T.addPet(m, h, { id, species, name })`, vitality `T.PET.HP` 8) is sheltered and takes 0 until the land gives it a different `pos` (any token, the check uses -1). Pinned: sheltered whenever both are nearest the same pad, which is a board decision; set it from the land's own distance. |
| `T.allyOf(m, h)`, `T.chosenAlly(m, h, ctx)`, `T.downedAllyOf(m, h)` | With three or more pilots the default ally is the nearest by graph distance. Always pass `ctx.ally`; `T.chosenAlly` then answers that pilot. |
| `T.isFlanked(m, u)` | Graph adjacency; false strict. Port: two standing units of the other side beside it. |
| `T.chooseIntents(m)` | Strict with all `pos` null it runs and gives every foe a melee intent on the first pilot (everything is at distance 0). It is in RE-IMPLEMENT; this row is only the warning that it does not throw. |
| `T.rally(m, h)` | Answers `{ ok: false, why: 'not adjacent' }` strict. Rally on the land is: a pilot beside a downed ally, `T.apValue(h) ≥ T.RULES.RALLY_AP` (2), `T.pay(h, 2)`, `ally.downed = false`, `ally.hp = T.RULES.RALLY_HP` (8), a `revive` fx, `T.checkEnd(m)`. |
| `T.imagine(m)` | The look-ahead copy (no dice to come, no hidden cache) works on a board-free mission; what it is then fed to (`T.EVAL`, the planners) is board-bound. **unverified** beyond the copy itself. |

---

## 3. RE-IMPLEMENT

Board-bound at the core. For each: the engine lines to port, and what the port must keep. Parts 3 and 5 of the
check hold the first four to the engine.

| What | Engine lines | Keep |
|---|---|---|
| **Beat start** (`T.beginRound`) | 3203-3234 | Order: `m.round++`; vehicles' `used = []`; `m.phase = 'hero'`; waves; Spawner foes (`e.spawnEvery`, `e.spawnCounter`, spawns `T.ENEMIES[type].spawns` at tier `max(1, m.tier - 1)`); intents; then each pilot: `rested = false`, `freeMove = 0`, `roundFlags = { struck: false }` (downed pilots too), and for the standing ones sight then `T.heroTurnStart`; `delete h.rolledAhead`; a `round` fx. |
| **Waves** (`spawnWave`) | 3237-3255 | For each `m.spawns` entry `{ nodes, every, pool, startRound, max }`: skip before `startRound` or while `max` spawned foes live; then exactly these draws from `T.stream(m.rngs, 'foes')`: `shuffle(sp.nodes)`, and `pick(sp.pool)` once per foe; count is 2 on even rounds at tier ≥ 2, else 1; `e.spawned = true`, `m.spawnedCount++`. |
| **Intents** (`T.chooseIntents`, `hybridIntent`, `T.aimIntent`) | `ai.js` 54-268 | Per foe: `e.hy.cd--` if above 0; a `Fixed` foe repeats `states.Fixed.intent`; else its policy (`T.ENEMIES[type].policy`: rush, shooter, brute, kiter, guardian, lurker, binder, spawner, bulwark, harrier, tidecaller, rival, heart) picks a key and a target; then, with `e.hy.cd === 0`, the first hybrid face with something to do replaces it (a self face only when the role has no blow to land or the foe is at half vitality). The intent shape is in "Shapes"; keep `label` readable, it is the telegraph. Targets are pilots, decoys and exposed pets; a `Hidden` pilot is not seen by zone attacks. |
| **Foes resolve** (`T.enemyPhase`, `hit`) | `ai.js` 367-558 | Per living foe with an intent, in `m.enemies` order: `if (I.hy) e.hy.cd = ab.cdr`; `e.lastKey = I.key`; `e.bracedRecently = false`; a downed or `Stasis` target is no target; by `ab.kind`: `melee` (close, then strike if beside; an `ambush` blow from `Hidden` passes `{ ambush: true }` and the foe is revealed), `los` (retreat first if `I.retreat`; `pull` before the blow), `area` (everyone beside it, `kind: 'area'`), `brace` (`e.shield = max(e.shield, e.baseShield \|\| 2)`; with no base Shield, `states.Shield = { v: 2, t: 2, all: true }`; `bracedRecently = true`), `hide` (`readyLance = true`; unless `Located`, `Hidden { t: 99, canMove: true }`), `summon` (a Biter at tier − 1), `teleStrike` (blink beside within `reach + 1` unless Anchored, strike, `readyLance = false`), `move`, `ward` (`Shield { v: ab.ward, t: 2, all: true }`), `mend`, `veil` (`Hidden { t: 2 }` unless `Located`); then `e.intent = null`, `T.checkEnd(m)`. The blow (`hit`): `T.damage(m, e, t, T.enemyDmg(e, ab), { kind, label, ambush })`, then on a target still standing: push; `T.anchorEnt(m, t, ab.anchor)` and `Weak { v: max, t: 1 }` unless `StatusImmune`; and if it dealt anything, the foe heals `ab.heal` and `T.linkHeal`. An aimed blow (`I.aim`) lands on the place, on whoever stands there, foe included. |
| **Downbeat** (`T.finishRound` + `T.roundEnd`) | 3294-3303, 3347-3527 | See the recipe. The state tick is a private closure (3468-3490), not callable alone: port it line for line. `roundEndPort()` in the check is the whole of `T.roundEnd` with the land's steps as hooks, and matches the engine on 160 round ends with every state dressed on. |
| **Fields** | 1504-1605 | The record stays the engine's (in "Shapes"); the land answers "who is in it". `springField(m, f, u, late)`: nothing off the ground (`Hover`, `Weightless`) or dead; a downed pilot only by `heal`; harm on the other side, `hidden` and `heal` on its own; `strike` → `T.damage(m, owner, u, n, { kind: pierce ? 'true' : 'area', trueDmg: pierce })`; `weaken`, `anchor`, `mark` (next), `hidden`, `heal` via the helpers; `push`/`pull` by `n + fieldForce`; a state it leaves at round end lasts one round more (`late`); `trips--` once per unit hit, and a spent Field is removed. `on: 'enter'` springs when a unit moves in; `on: 'end'` at the downbeat. |
| **Push, pull, moving** (`pushAway`, `pullToward`, `crash`, `landed`, `moveEntity`, `dragHeld`) | 1291-1392 | Not moved: `Anchored`/`anchoredPerm`, `Hover`, `Weightless`, a rider; not pulled: a `noPull` hook. Light gravity (`m.place.gravity`) adds 1 space; heavy deals 1 true damage per space moved. A `Linked` partner is pushed or pulled the same. Being moved breaks `Hidden`; a pilot's own move breaks it unless `Hidden.canMove`. A push stopped short by a pusher in `Morph.crash` form deals the crash to the pushed and to who was in the way. Entering springs `enter` Fields. `Holding`/`Held`: the held foe is dragged when its holder walks. |
| **Walking and reach** (`T.walk`, `T.reachableWalk`, `blink`, `swap`, `guide`, `throw`, `move` verbs) | 1857, 2144-2393, 2929 | A step costs `T.RULES.MOVE_AP` (1) less `h.freeMove` and a `Morph.move` step; an Anchored unit neither walks nor blinks; ledges need `Hover`, `Morph.climb` or a climb verb. |
| **Targeting** (`T.targetsFor`, `baseTargets`) | 1701-1856 | The `tgt` flows: `self, party, ally, ally_adj, ally_move, ally_adj_move, ally_throw, foe_melee, foe_los, foe_any, foe_r2, foe_r3, foe_adj_all, foe_zone_all, foe_or_ally_adj, node_adj, node_r2, node_r3, node_move, node_tele`. A single-target effect cannot pick an unseen foe (`Hidden` and not `Located`); melee reach is 2 with `Morph.reach`. |
| **Sight** (`revealArea`, `T.sightAround`, `sightMarks`, fog, veiled marks, the `find` cache search) | 1643-1700, 2899-2925 | A reveal sets `Located { t }` on the foes it reaches and takes their `Hidden` away (run for the one-foe form by `ctx.target`; the radius form is read only); `keen` adds 1 to a reveal's reach. |
| **Objectives** (`T.doInteract`, `onHeroEnter`) | 2911-3063 | Interact costs `T.RULES.INTERACT_AP` (2), or one die of a survey mark's element (`T.markPay`); never from inside a vehicle. The counters are plain fields on `m.objective` (shapes below); set `m.won` and call `T.checkEnd`. `hold` is counted in the round end (3422-3434): a pilot at or beside the beacon → `held++`, won at `need`. |
| **Hazards and the flood** | 3374-3394, 3445-3466 | At the downbeat, before Fields: a standing pilot in a hazard takes `max(0, 3 - hazardSoft)` true damage once (once per vehicle for riders), and `m.stats.hazardDmg` grows; pets and non-boss foes take 3. Immune: `HazardImmune`, `Hover`, `Weightless`, `Stasis`. The flood spreads each round end while `m.hazardSpread` is set, not `dormant`, and `delayed` is 0 (`delayed--` otherwise). |
| **Wind** (`T.blowWind`) | 3316-3333 | With `m.place.weather === 'wind'`, before hazards: every unit not a boss, not unmoved (above) and without a `Shield` goes 1 space downwind (`m.place.wind` is the sign). |
| **Vehicles** (`T.setupVehicles`, `T.board`, `T.leave`, `T.drive`, `T.driveReach`, `T.wreck`) | `vehicles.js` | Board and leave and each Drive cost `T.VEHICLE_AP` (1). Riding is `h.ride = v.uid` and, for a vehicle with `def.ride` (`'Hover'` for a Wing, `'HazardImmune'` for a Crawler), that state as `{ t: 99, ride: true }`; getting out deletes every state with `ride: true` and `h.ride`. The driver is `v.driver` (a uid); when it leaves, the next standing rider takes over. An Anchored rider holds the vehicle. Ground by type: `def.ground` over `T.TERRAIN`. Wreck: remove from `m.vehicles`, `m.stats.wrecks++`, riders set down, a `wreck` fx. Pets on their pilot ride along. `T.vehicleOf`, `T.ridersOf`, `T.vehicleDef` are board-free. |
| **Rally, Heel, decoy strikes, dusk** | 3065, 3104, 3349-3371 | Rally as under care. A decoy with `strike` hits one foe beside it at the downbeat, once (`strike = 0` after). A dusk face lands at the downbeat with the P and E it was placed at. |

---

## 4. Shapes

All plain data. Fields the land must not rely on are marked *(board)*.

**Mission** `m`: `seed, rngs { dice, foes, hybrid, … }, uids, archetype, tier, board` *(board)*`, heroes[],
enemies[], decoys[], pets[], dusk[], air { M, C, S, T, O }, fields[], objective, clock { value, label, onZero:
'lose' } | null, spawns[], hazardSpread { origin, everyRounds, delayed, dormant } | null, bonus [{ id, text,
achieved, … }], round, phase ('hero' | 'enemy' | 'end' | 'over'), log[], fx[], over, won, lost, purses[],
owner[], secondWindUsed, stats { kills, lowHp, ambushDmg, hazardDmg, foundRound, wrecks? }, isBoss, page, place
{ gravity, g, weather, wind }, title, eliteKind, spawnedCount`, and when set `foeHp` (percent), `foeLv`,
`vehicles[]`.

**Objective** by archetype: swarm `{ kind: 'hold', node, need, held }`; vault `{ kind: 'vault', node,
leverNode, leverNeed, leverDone, need, done }`; hidden `{ kind: 'find', candidates[], real, found, extracted,
need, done }`; cascade `{ kind: 'valve', node, need, done }`; salvage `{ kind: 'salvage', docks[], need, total,
done }`; survey and crossing `{ kind: 'survey', need, total, done }`; elite and boss `{ kind: 'kill', target:
<type> }`. Node ids in them are *(board)*.

**Hero**: `kind: 'hero', uid, id, name, title, species[], cards[], reserve[], up { card: [P, E] }, hp, maxHp,
pos` *(board)*`, pool, held[], heldDie[], temp[], track[], states {}, gear [{ id, cds: [n, n] }],
consumables[], downed, upUnspent, bound, stats { dmgDealt, dmgTaken, kills }, boons[], faces, pets[], rested,
carrying, roundFlags { struck }, freeMove`, and when set `ride` (vehicle uid), `rollPick` ([kind]),
`rolledAhead`.

**Track entry**: `{ card, phase: 'dur' | 'cd' | 'burnt', left, cd, note }`.

**Foe**: `kind: 'enemy', uid, type, name, glyph, tier, ti, pos` *(board)*`, speed, hp, maxHp, shield,
baseShield, states {}, intent | null, alive, elite, boss, role, anchoredPerm, spawnEvery, spawnCounter, phase
(1 | 2, the Heart), clades[3], hy { traits[3], level, P, E, cd } | absent`, and when set `spawned, lastKey,
bracedRecently, readyLance`. Bestiary: `T.ENEMIES[type]` = `{ name, policy, hp[3], shield[3]?, speed,
abilities { key: { n, kind, dmg[3], push, pull, anchor, weaken, heal, aimed, ambush, reach } }, clades?,
hidden?, anchored?, spawns? }`. Thirteen types: biter, stinger, brute, kiter, warden, lurker, binder, spawner,
bulwark, harrier, tidecaller, rival, heart.

**Intent**: `{ key, target: uid | null, targetName, label, dmg, kind, retreat?, hy?: true, aim?: node`
*(board)* `}`. `key` is a role key or `'hy:' + faceKey`. `kind` is the ability's: `melee, los, area, brace,
hide, summon, teleStrike, move, ward, mend, veil`. Labels read "Bite → Nedira (2)", "Sting → Rosh (3 zone)",
"Undertow → Rosh (pulls 2, 3)", "Slam → node 9 (aimed) (5, push 1)" for an aimed blow, "Brace (restores Shield)", "Gnaw → Rosh (3)" for a hybrid face. `ARCHITECTURE.md`
adds `lf` to it.

**Pet**: `{ kind: 'pet', uid, owner: uid, pid, species[], name, hp, maxHp, pos` *(board)*`, states {}, dead }`.

**Vehicle**: `{ uid, type, owner: hero index, pos` *(board)*`, hull, driver: uid | null, used: [card id] }`.
`T.VEHICLE_BY[type]` = `{ id, name, icon, seats, speed, hull, ground[], height?, ride?, blurb, cards[2] }`:
skiff (2 seats, hull 6), wing (1, 4, flies, riders Hover), crawler (3, 10, riders HazardImmune), diver (2, 6,
water only), runner (1, 4).

**Field**: `{ nodes: [..] | null` *(board)*`, around: uid | null, radius, ring, on: 'enter' | 'end', trips:
n | null, t: n | null, owner: uid, side: 'hero' | 'enemy', label, fx: [{ kw: 'strike' | 'weaken' | 'anchor' |
'mark' | 'hidden' | 'heal' | 'pull' | 'push' | 'reveal', n, t, pierce?, if?, noTele? }] }`. The `field` verb
adds the owner's `fieldDur` to `t`, and drops an inner effect whose number is 0.

**Decoy**: `{ kind: 'decoy', uid, name: 'decoy', pos` *(board)*`, hp: 6, t, owner: uid, strike }`.

**Basic and Channel actions** (`T.BASIC`, P 0 / E 0, never on the track): `strike` 2 AP, 2 melee; `brace`
1 AP, Shield 1 for 1; `shove` 2 AP, push 1; `spot` 2 AP, Mark (next +2) a foe within 3; `legup` 1 AP, Guide an
adjacent ally 2; `lend` 2 AP, mint 2 AP to an adjacent ally. Channel (a die of the element, Omni counts):
`strike_M` 0 AP + M; `shove_M` 0 AP + M; `arc_C` 0 AP + C, 1 damage (`any`) within 3; `reach_C` 1 AP + C,
Interact at 2; `scramble_S` 0 AP + S, a climbing step; `brace_T` 0 AP + T, Shield 1 and Haste 1. Other costs:
move 1 AP a space, Interact 2 AP, Rally 2 AP, a vehicle's door or Drive 1 AP.

### States

Set by a helper where one is exported, else through `T.applyEffect`, else by a direct write (the engine does
the same: `ai.js` writes `Weak`, `Shield` and `Hidden` on its own). Cleared by the tick unless noted.

| State | Value | Set by | Read by | Tick |
|---|---|---|---|---|
| `Shield` | `{ v, t, all }` | `shield` verb (+`shieldBonus` for pilots; larger `v`, longer `t`, `all` sticks); foes: Brace, ward | `T.damage` step 3; wind | `t--`, gone at 0 |
| `Preempt` | `{ v, reflect, t, reposition }` | `shield` verb with `next` | `T.damage` step 4, spent by the blow | `t--` |
| `Thorns` | `{ v, t }` and/or `{ next, push, t }` | `thorns` verb (+`thornsBonus`) | `T.damage` step 7 | `t--` |
| `Hidden` | `{ t, canMove }` (`t: 99` = until broken) | `hidden` verb; spawn (Lurker, Harrier); foes' hide and veil | `T.damage` step 1 and 8; targeting; intents | `t--` if below 90 |
| `Located` | `{ t }` | reveals | lets a zone blow find a Hidden target; stops a foe hiding | `t--` |
| `Anchored` | `{ t }` (`t: 99` on a Warden, Spawner, Heart, with `anchoredPerm`) | `T.anchorEnt` | moving, pushes, pulls; `T.isAnchored` | `t--` if below 90 |
| `Weak` | `{ v, t }` | `weaken` verb (refused by `StatusImmune`); a foe's rider writes `{ v, t: 1 }` | `T.damage` step 2 | `t--` |
| `Marked` | `{ next, pierce }` and/or `{ each, t }` | `T.markUnit` | `T.damage` step 2 (pilot blows only) | only with a numeric `t`: at 0, `each` and `t` go, and the state too unless `next` |
| `Empower` | `[{ v, uses, kind: null \| kind \| [kinds], pierce, t, stack? }]` | `empower` verb | `T.damage` step 2 with `opts.strike` | entries with `t` count down; `t: null` lasts until used |
| `Freecast` | `[{ n, t }]` | `haste` verb with `free` | `T.commit` | as Empower |
| `Engines` | `[{ kind: 'regen' \| 'draw' \| 'ap', val, face, t, cleanse, mintAlt }]` | `engine` verb | `T.heroTurnStart` | every entry `t--`, dropped at 0 |
| `Morph` | `{ bonus, climb, reach, move, t, push?, crash? }` | `morph` verb | strikes, reach, walking | `t--` |
| `Wound` | `{ n, owner, heal, kind, stay? }` | `T.woundUnit` | round end: bites for `n` true damage, owner heals `heal`, then `stay--` or `n--` | not ticked (no `t`); gone at `n` 0 |
| `Linked` | `{ to: uid, t }` | `T.linkUnits` | `T.damage` step 6, pushes, heals | `t--` on both |
| `Phoenix` | `{ hp, t }` | `heal` verb with `ward` | going down: up again with `hp` | `t--` |
| `Rewind` | `{ hp, cap, t }` | `rewind` verb | round end: regain up to `cap` of what was lost since | deleted at round end |
| `Stasis` | `{ t }` | `stasis` verb | `T.damage` step 1; a foe's target is dropped | `t--` |
| `Hover` | `{ t }` (`{ t: 99, ride: true }` in a Wing) | `hover` verb; riding | hazards, Fields, pushes, ledges | `t--` if below 90 |
| `HazardImmune` | `{ t }` (ride form in a Crawler) | `hazardImmune` verb; riding | hazards | `t--` if below 90 |
| `StatusImmune` | `{ t }` | `cleanse` verb with `ward` | foe-put Weak and Anchored on a pilot; Weak on a foe | `t--` |
| `Fixed` | `{ intent, t }` | `fix` verb | intents: the foe repeats it | `t--` |
| `Held` / `Holding` | `{ by: uid, t }` / `{ uid, t }` | `hold` verb (board-bound) | walking drags the foe | `t--` |
| `Weightless` | `{ t }` | older saves only | as Hover | `t--` |

The tick, exactly (3468-3490), on every pilot (downed too), living pet and living foe; then a Warden's `shield`
returns to `baseShield`:

```js
for (const k of Object.keys(s)) { const v = s[k];
  if (k === 'Engines') { s[k] = v.filter((x) => --x.t > 0); if (!s[k].length) delete s[k]; }
  else if (k === 'Marked' && typeof v.t === 'number') { if (--v.t <= 0) { delete v.each; delete v.t; if (!v.next) delete s[k]; } }
  else if (k === 'Empower' || k === 'Freecast') { s[k] = v.filter((x) => x.t == null || --x.t > 0); if (!s[k].length) delete s[k]; }
  else if (v && typeof v.t === 'number' && v.t < 90) { v.t--; if (v.t <= 0) delete s[k]; } }
```

A state set during a beat with `t: 1` therefore ends at that beat's downbeat: "until your next turn" is "until
the downbeat". A pilot who goes down loses every state at once (`states = {}`).

### Hooks

`T.BOON_HOOKS` and who hangs a value on each (`T.BOONS` is empty in 2.149.1: boons became gear passives).

| Hook | Value | Instinct (clade) | Gear passive | Read by |
|---|---|---|---|---|
| `missionStart` | `{ bank: face }` | otter (AP), koi (O) | Capacitor (AP) | `T.startMission` |
| `roundStart` | `{ round, hasten }` | | Chrono-shim (round 2, 1) | `T.heroTurnStart` |
| `shieldBonus` | n | tortoise 1 | Aegis Plate 1 | `shield` verb |
| `thornsBonus` | n | hedgehog 1 | | `thorns` verb |
| `keen` | n | owl 1 | Scope 1 | reveals' reach; turn start *(board)* |
| `spot` | r | raven 2 | Storm Lantern 1 | turn start *(board)* |
| `autoRevive` | hp | axolotl 3 | Medkit 10 | going down, once a mission |
| `noPull` | true | octopus | Climbing Rig | pulls *(board)* |
| `blinkReach` | n | mouse 1 | Phase-brace 1 | blinks *(board)* |
| `fieldDur` | n | eel 1 | Turret 1 | `field` verb |
| `fieldForce` | n | | Winch 1 | Fields' push and pull *(board)* |
| `weapon` | `{ reach: 'melee' \| 'ranged', n }` | mantis shrimp (melee 1) | Shock Baton (melee 1), Coil Rifle (ranged 1) | `T.weaponBonus` in `T.damage` |
| `hazardSoft` | n | flamingo 1 | | hazards *(board)* |

Gear (`T.GEAR`, 12): grapnel "Winch", scope, capacitor, phasebrace, chronoshim, aegis, lantern, harpoon
"Turret", climbrig, medkit, baton, coilgun. Each is `{ id, name, passive: { hook, val, txt }, card:
'gear~<id>', abilities: [2 × { n, omni?, cd, tgt, fx }] }`. `T.equipGear(h, id)` (run layer) pushes `{ id,
cds: [0, 0] }` on `h.gear` and adds the gear card to the kit (it counts toward the nine).

---

## 5. Recipes

### A beat for one pilot

At the beat start (after waves and intents; skipped for a downed pilot except step 1):

1. `h.rested = false; h.freeMove = 0; h.roundFlags = { struck: false };`
2. `T.heroTurnStart(Object.assign({}, m, { enemies: [] }), h)`: track slides (`T.slideTrack`), `roundStart`
   hooks, Engines, `T.rollDice`. (Before it, at any time: `T.setRollPick(h, [kind])` for the element die.)
3. The land's `keen` and `spot` (under `T.heroTurnStart` above). `delete h.rolledAhead`.

During the beat, as often as the dice allow:

4. Dice: `T.valve(m, h)`; `T.spendAsAP(m, h, T.apSpends(h)[i])`; `T.dump(m, h, i)`. None costs AP.
5. A face: gate with `T.inHand`, `T.faceAwake`, `T.canPay` (or `T.payableAsAP` then step 4), Mounted if riding,
   and the land's aim; then `T.pay` → `T.commit` (→ burn) → the verbs (land, or `T.applyEffect` with one named
   recipient) → `T.leaveInAir` for an Ethereal face → `T.checkEnd(m)`.
6. A blow: always through the door (`LF.hurt` → `T.damage`), `opts.strike: true` for a pilot's strike so
   Empower, Morph and weapons count; then `T.checkEnd(m)`.
7. A basic or Channel action, gear, a vehicle card, a step, Interact, Rally: `T.pay` for its cost, then the
   land's port; `T.checkEnd(m)`.

### A downbeat

1. `m.phase = 'enemy'`; for every pilot `h.temp = []; h.freeMove = 0` (minted dice evaporate).
2. Foes resolve in `m.enemies` order (RE-IMPLEMENT, "Foes resolve"): hybrid cooldown, the move over the land,
   the blow through the door with its riders, `e.intent = null`, `T.checkEnd(m)` after each. Stop if `m.over`.
3. `m.phase = 'end'`. Then, in the engine's order:
   1. dusk faces land (`m.dusk`, cleared);
   2. decoys with `strike` hit a foe beside them;
   3. wind;
   4. hazards (through the door, true damage);
   5. `end` Fields spring on who stands in them; reveal Fields look again;
   6. the air fades: each `m.air[k] > 0` drops by 1;
   7. Wounds bite: for living foes, then standing pilots, then pets: true damage `w.n` from its owner through
      the door; the owner (a standing pilot) heals `w.heal`; `stay--` if above 0, else `n--`; gone at 0;
   8. `Rewind`: each standing pilot regains `min(cap, rw.hp - hp)`, and the state goes;
   9. a `hold` objective counts the beat;
   10. the clock: `m.clock.value--` unless won; at 0 with `onZero: 'lose'`, `m.lost = true`;
   11. the flood: `delayed--`, or it spreads;
   12. the state tick on every pilot, living pet and living foe; Wardens' shields return;
   13. Fields: `m.fields = m.fields.filter((f) => f.t == null || --f.t > 0)`; decoys:
       `m.decoys = m.decoys.filter((d) => --d.t > 0)`;
   14. the Heart: with no Spawner alive its `shield` and `baseShield` go to 0; at half vitality in phase 1 it
       goes to phase 2 (shield 0, `m.clock = { value: 4, label, onZero: 'lose' }`, the flood wakes, Spawners
       collapse);
   15. `T.checkEnd(m)`.
4. Unless `m.over`: the next beat start (`m.round++`, vehicles' `used`, waves, Spawner foes, intents with
   `e.hy.cd--`, then "a beat for one pilot" for each).

---

## 6. Not run

- `T.imagine` beyond making the copy; the simulated players (`T.EVAL`, `lookahead.js`, `bots.js`) on a
  board-free mission. They plan over the graph and are expected to be unusable as they are.
- Pets' cards (`pet~…`), `T.heel`, `T.registerPet`: read only. A pet card acts "from the pet" (`T.petFor`), and
  `T.PET_PILOT_VERBS` send dice and track verbs to the pilot.
- `T.useConsumable`: read only (same shape as the other "use" functions).
- The `rival` policy and Rival Pilots' naming in `T.hybridize`: spawned and hybridized, not played.
- `crash`, heavy and light gravity, `dragHeld`: read only; the check's land shove does not model them.
