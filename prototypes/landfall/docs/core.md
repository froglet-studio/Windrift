# Landfall — the mission core, as built

What `game/lf-core.js` and `game/lf-play.js` do, how the tick runs, and how to add a verb, a foe policy or an
objective. `ARCHITECTURE.md` is the contract; this is the detail behind it, and the last section lists every
place where the core differs from what the contract first said (the contract has been amended to match).

`node checks/core.check.js` proves what is written here (193 assertions, a little over two minutes; 192 in 35
seconds with `--quick`). "The check" below says what it runs and how to narrow it.

## The files

| File | What it is |
|---|---|
| `game/lf-core.js` | the mission: siting, the tick, the beat, bodies on the land, the doors to damage and to the land, commands |
| `game/lf-play.js` | playing a trait face, a basic action, a gear ability or a vehicle card: `LF.aim`, `LF.Play` |
| `game/lf-verbs.js` | every verb the cards, gear, basics and vehicle cards use (39); who it reaches is the land's, what it does the engine's |
| `game/lf-foes.js` | every role of the bestiary (13 policies), the catch-all `'*'`, hybrid cards (`LF.Foes.hybrid`) and `LF.Foes.hit` |
| `game/lf-objectives.js` | every objective kind (`hold`, `kill`, `vault`, `find`, `valve`, `salvage`, `survey`) and `free` |
| `checks/load.js` | loads the engine, the land and the sim files into Node, in page order |
| `checks/core.check.js` | the check of all of the above |
| `checks/verbs.check.js` | every face of every card played on the land (STRICT) |
| `checks/foes.check.js` | every role, with and without its hybrid card, for six beats |
| `checks/all.js` | runs every `*.check.js` in turn |

In Node:

```js
const { T, TL, LF, from } = require('./checks/load.js')();   // from.sim: loaded; from.skipped: not written yet
const m = LF.newMission(run, spec, { beatS: 6 });
const events = LF.step(m, [{ t: 'move', uid: m.heroes[0].uid, x: 1, z: 0 }]);
```

## Three rules everything here keeps

1. **`m` is plain data and is all the state there is.** `JSON.parse(JSON.stringify(m))` then `LF.attach(copy)`
   carries on identically, tick for tick, event for event. The check copies missions at marked moments (a
   planted zone, a half-done Interact, a dash, a shove, land still moving) and at random ticks, and compares the
   whole of `m` at the end; its fuzz does the same to 360 missions of random commands and casts.
2. **What is not state is in `LF.rt(m)`**: the land's `DeepSet`, the land's world, this tick's events. It is
   rebuilt from `m.lf.site` and `m.lf.casts`. A copy is cheap: about 0.1 ms for the JSON and 0.2 ms for
   `LF.attach` (2 ms with 340 casts in the log), because copies of a mission share the land's world.
3. **No DOM, no `Math.random`, no clock.** Chance is the engine's own streams, drawn by the engine's own code
   (the dice, the wave draws). Nothing in the core, the verbs, the foes or the objectives draws a number of its own.

## Constants

`LF.K` holds the contract's constants (`ARCHITECTURE.md`) and these, which the core needed:

| Name | Value | Meaning |
|---|---|---|
| `PROBE` | 0.004 | a slope is measured over the step taken, or this, whichever is longer |
| `STRIDE` | 0.006 | a body moves in strides of this at most: a Dash or a shove is several strides a tick |
| `FLOOR` | 0.002 | a floor has this much air over it and this much ground under it (`LF.ground`) |
| `WADE_Y`, `WADE` | 0.005, 0.6 | water deeper than 0.5 m slows a walk to 0.6 |
| `SWIM_Y`, `SWIM` | 0.015, 0.3 | deeper than 1.5 m, to 0.3 |
| `FALL` | 0.004 | a body in the air drops this far a tick; there is no fall damage |
| `HOVER_Y` | 0.008 | how high a Hovering or Weightless body floats |
| `SHOVE_TICKS` | 6 | a push or pull is carried out over this many ticks |
| `SEP` | 0.5 | the share of an overlap two bodies give back each tick |
| `USE_R` | 0.048 | an Interact reaches a prop this far from the body's edge |
| `WET` | 0.001 | feet this far under the flood are in it |
| `SCOUR_LIFT` | 0.01 | a scour disc raised this far is clean ground |
| `SIGHT_STEP` | 0.004 | a line of sight is marched in steps of this |
| `LOG_MAX` | 400 | `m.log` keeps its newest lines |

`LF.BODY[type] = { r, h }` gives the radius and height of a pilot, a decoy, a pet and each foe type. `LF.K` and
`LF.BODY` are filled in place and only where a key is missing, so another file may set a value first or keep a
reference.

Distances a verb or a policy will want: *beside* is `LF.gap(a, b) <= K.MELEE` (the gap is the distance less both
radii); *n spaces* is `n * K.SPACE`; *in range* is `K.RANGE` (`K.FOG_RANGE` when `m.lf.site.fog`); *within a
space of the pilot* (an area blow) is a gap of `K.AREA`.

## State, as built

```
m.lf = { v, tick, beatTicks, bt, planted, site, casts, landUntil, zones, nz, flags, warn, flown, proving }
u.lf = { x, z, y, yaw, vx, vz, act, r, h, airY, fall }      on every pilot, foe and decoy
v.lf = { x, z, y, yaw, speed }                              on every vehicle
```

- `landUntil`: the last tick on which the land is still moving (`-1` before any cast). While
  `tick <= landUntil` every body is set back on the ground at the end of each step. It is written by
  `LF.castLand`, so a copy re-settles its bodies on exactly the same ticks.
- `nz`: the last zone id given out. `flown`: the uid of the pilot the player flies. `proving`: the Proving Ground.
- `u.lf.fall` is 1 while a body is in the air with ground more than `STEP_UP` below it.
- `u.lf.act`, the one thing a body is doing:
  - `{ k: 'dash', t, n, dx, dz, per, free }`: a run of `n` ticks along the unit direction, `per` map units a tick;
    `free` 1 for a climb (no slope tax).
  - `{ k: 'channel', t, n, prop }`: an Interact under way on the prop with that id.
  - `{ k: 'shoved', t, n, dx, dz, per, want, moved, src, hurt, crash }`: a push, a pull or the wind.
  - `'cast'` and `'board'` are named by the contract for `lf-shaper.js` and `lf-vehicles.js`. The core does not
    step them; it refuses an Interact while a body has any act, and a Dash during a `dash` or a `shoved`.
- `h.lf.reroll`: on a pilot only, while a face's reroll waits to be spent with the `channel` command.
- **Fields** are the engine's own records in `m.fields`, each with `lf: { x, z, in }` added: its place on the
  ground (`null` for one that follows a pilot through `around`), and the uids that stood in it last tick. There
  is no `m.lf.fields`.
- `e.intent` is the engine's intent with `lf: { goalX, goalZ, stop, zone }`.
- A dusk face waits in the engine's `m.dusk` with `lf: { x, z, y, target, ally, choice }`.
- `m.pets` is emptied when the mission begins: pets are not fielded.
- `u.pos` is kept at the nearest pad's id whenever a body moves. Nothing in Landfall decides from it.

## The API

### A mission

`LF.newMission(run, spec, opts) -> m`. `opts`: `{ beatS }` the length of a beat in seconds (default `K.BEAT_S`;
never under 10 ticks), `{ flown }` the pilot the player flies (default the first), `{ archetype, tier, seed }`
passed to `T.startMission` (defaults from the spec). In order: the site is built (`LF.Site.build`); the engine's
mission is started (its first dice roll is kept); what round 1 decided on the graph is undone (foe intents, the
senses' Marks, a hidden foe's reveal); pilots are placed (`LF.Site.startPos`), the Proving Ground's vehicles
are parked (`spec.park[i]` on node `spec.parkAt[i]`, owner `null`), foes and decoys are set on their pads; the
runtime is attached; `objective.setup(m)`; then beat 1 begins.

`LF.attach(m) -> rt` rebuilds the runtime: the site's world, then every cast of `m.lf.casts` replayed at its
own tick, framed at `m.lf.tick`. `LF.rt(m)` returns it (attaching when it has to).
`rt = { set, world, ev, live, down }`: the `TL.DeepSet`; the TL world; this tick's events; whether the land is
still moving; whether the downbeat is running. **Nobody else may call `rt.set.frame` or `rt.set.cast`**: the
land's clock is the mission's ticks, and the view must draw the land as the sim left it. **Nobody may write to
`rt.world`**: the core keeps the last world it built and hands the same object to every mission on the same
land (the same seed, water and base heights, number for number), which is what makes a copy cheap.

`m.lf.casts` is never trimmed: it is the land's whole history, and `LF.attach` replays all of it. The land
engine itself keeps the newest 256 casts (`TL.DEEP_MAX`); when a 257th is cast the oldest goes at once, and the
ground it had shaped returns to what the others make of it within that tick (bodies are set back on it).

`LF.step(m, cmds) -> events` advances one tick (below). `LF.exec(m, cmd)` carries out one command now;
`LF.can(m, cmd)` says whether it would be, changing nothing.

### The land

- `LF.ground(m, x, z, yHint) -> y`: the floor nearest `yHint` (the height a body stood at last: it keeps a
  walker on a tunnel's floor). With no hint, the highest ground there. A floor is a change from ground to air
  with `FLOOR` of air over it and `FLOOR` of ground under it: where the land engine's nearest surface has no
  air over it (a pocket closing on a body, the sliver left at bedrock under a shaft that has been filled) the
  answer is the next floor up, and where it has nothing under it (a film of ground) the next one down. So
  `LF.ground(m, x, z, LF.ground(m, x, z, y))` is the same floor (to a millionth), and a body set on it is
  never inside the land. Its cost is the land engine's: about 16 samples of the field, each a pass over the
  live casts (0.02 ms with 256 of them).
- `LF.sight(m, ax, ay, az, bx, by, bz) -> bool`: the line is marched through the land's field every
  `SIGHT_STEP`. `LF.sees(m, a, b)` is eye to eye (`LF.eye(u)`: `EYE` above the feet, or 0.8 of a short body).
  Range is the caller's business.
- `LF.castLand(m, { cast, x, z, y, r, p, dx, dy, dz, mat }) -> record | null`: the only way to change the land.
  `cast` is `'raise' | 'blast' | 'rift' | 'melt' | 'shatter' | 'twist' | 'quake' | 'shove' | 'bore'`; `x, z` in
  map units; `y` the height of its centre (default: the ground there); `r` 0.012 to 0.2; `p` 0 to 1 (default
  0.5); `dx, dy, dz` the bolt's direction (default straight down); `mat` 0 rock, 1 sand, 2 mud. It stores the
  land engine's own intent in `m.lf.casts` (`{ s, m, x, y, h, dx, dy, dz, r, p, tick }`, where TL's `y` is
  Landfall's `z` and TL's `h` is Landfall's `y`), casts it, sets `m.lf.landUntil` and emits `land`. An unknown
  cast returns `null` and notes `'cast:<name>'`; a mission that is over takes no cast (`null`, nothing noted).
  Call it from inside a step (a verb, a policy, an objective, the Shaper): `LF.step` empties the event list
  when it begins, so the `land` event of a cast made between steps is never seen.
- `LF.onHazard(m, u)`: under the flood's water (on a site that floods), or in a scour disc that has not been
  raised by `SCOUR_LIFT`. `LF.sheltered(m, u, wind)`: land stands within `WIND_SHELTER` upwind, at half the
  body's height.

### Bodies

- `LF.dist(a, b)` centres; `LF.gap(a, b)` less both radii; each takes a unit or a plain `{ x, z }`.
- `LF.units(m)` every body in play; `LF.unit(m, uid)`; `LF.near(m, x, z, r, filter)` nearest first, then by uid.
- `LF.standing(u)`: a foe alive, a pilot not downed. `LF.unmoved(u)`: Anchored, Hovering, Weightless, riding,
  or a decoy.
- `LF.moveBody(m, u, dx, dz, dist, opt) -> moved`: a move over the land, walked in strides of `STRIDE` at most,
  each judged where it lands, so nothing thinner than a stride is stepped through (a jog is one stride a tick, a
  Dash three, a shove of one space three and of four spaces nine). The slope ahead taxes each stride: full speed
  up to a rise over run of `SLOPE_FREE`, falling in a straight line to `CLIMB` (0.2) of it at `SLOPE_MAX` and
  steeper. Water slows it. The fence stops it. `opt.free`: no slope tax (a climb, a hover). `opt.shove`: a
  forced move, with no tax and no wading, which slides along ground steeper than `SLOPE_MAX` and stops against
  it rather than climbing it. A body in the air (falling, hovering) is not stopped by a slope: it comes down on
  whatever floor is nearest its height where it arrives, so a shove carries a body over a trench.
- `LF.dashBody(m, u, dx, dz, dist, opt)`: starts the `dash` act (the Dash command and a face's Move are both
  this): `DASH_LEN` takes `DASH_TICKS`. It cancels a channel and breaks the pilot's own Hidden.
- `LF.shoveUnit(m, u, dx, dz, spaces, src, opt) -> spaces begun`: the engine's `pushAway` / `pullToward`. A unit
  that is `unmoved` holds (0); a pilot with a `noPull` boon is not pulled; a Linked partner goes the same way;
  light gravity adds a space; heavy gravity deals 1 true damage for each space moved, when the shove ends; being
  moved breaks Hidden. `opt.pull` stops the unit beside `src`. The move is the `shoved` act, `SHOVE_TICKS`
  long; on the downbeat it is carried out at once, because the round end that follows reads where units stand.
  A shove ends where it is if its unit becomes `unmoved` on the way (Anchored, Hovering, aboard), with no crash
  damage. A shove that interrupts an Interact emits the channel's closing event (`on: false, done: false`).
- `LF.place(m, u, x, z, yaw, yHint)`: set a unit the engine has just made (`T.spawnEnemy`, a decoy) on the land.

### Damage

`LF.hurt(m, src, tgt, n, opt) -> dealt` is the only call to `T.damage`. `opt` is `T.damage`'s
(`{ kind, pierce, trueDmg, strike, label, ambush }`; `strike: true` lets the engine add Empower and a weapon).
It refuses a dead or downed target, and a blow whose `src` is a foe that has died (a blow in flight dies with
its foe; it would otherwise spring Thorns on a corpse). The four things in `T.damage` that read the board are
lifted off the unit before the call and done on the land after it: the Thorns push (`LF.shoveUnit` on the
striker), the Preempt step away, a rider's hull (and `LF.wreck`; the engine's own `hull` event is passed on as
`fx`), and a carried crate. Then the engine's events are turned into Landfall's, the zones of a foe that died
go dead, and `objective.down(m, h)` is called for a pilot who went down. It does not call `T.checkEnd`: the
play, the foe's resolve and the tick do.

`LF.drain(m, by)` turns `m.fx` into events and empties it; anything that calls the engine directly and wants its
events seen this tick may call it (the tick does anyway).

### Zones and Fields

- `LF.zone(m, by, kind, o) -> zone`: lock ground for a foe's blow. `'disc'` `{ x, z, r }`, `'band'`
  `{ x, z, x2, z2, w }`, `'ring'` `{ x, z, r, w }`. `LF.zoneOf(m, id)`; `LF.inZone(zone, x, z, pad)`. Zones are
  cleared at each beat start and go dead (`live: false`) once the downbeat has resolved them. The zone of a foe
  that no longer lives goes dead too, however the foe died: after every `LF.hurt`, every command carried out,
  and every step (so a foe an engine verb killed directly leaves no live zone behind).
- `LF.field(m, rec, at) -> field`: lay a Field: the engine's record, with `at = { x, z }` for one on the ground or
  `null` for one `around` a pilot. A Field on the ground reaches `(radius + 0.5)` spaces; one around a pilot
  `(radius || 1) + 0.5`. `on: 'enter'` springs when a unit crosses its edge (not on whoever stands in it the
  tick it is laid); `on: 'end'` at the round end. `LF.inField(m, f, u)`; `LF.springField(m, f, u, late)`.
- `LF.reveal(m, actor, x, z, radius, dur)`: foes within `radius` spaces lose Hidden and are Located; then
  `objective.reveal(m, x, z, r, actor)`.

### Registries

`LF.verb(name, fn)`, `LF.policy(name, def)`, `LF.objective(kind, def)`, `LF.vehicleKind(id, def)`,
`LF.screen(name, def)`: each sets an entry, or with one argument reads it. They are guarded, so whichever file
loads first makes the table. The sim reads through `LF.lookup(m, what, name)`, which returns the entry or `null`
with `'what:name'` written once in `m.lf.warn` (`LF.warn(m, text)` writes any other soft error once).
A name is an entry only if it was registered: `LF.verb('constructor')` is `null`. The same holds wherever a
command names something (a command's `t`, a card, a face key, a basic action, a gear id): the core and
`lf-play.js` read tables through `LF.own(table, key)`, which answers for the table's own keys only. The
engine's tables (`T.CARD`, `T.BASIC_BY`, `T.GEAR_BY`, `T.VEHICLE_BY`) are plain objects, so a file that reads
one with a name that came from a command should do the same.
`LF.objectiveOf(m)` is the mission's objective definition; `LF.policyOf(m, e)` a foe's policy, falling back to
`'*'`.

## Commands

| `t` | Fields | Refused when |
|---|---|---|
| `move` | `uid, x, z` (length 0 to 1, longer is 1; stays until the next `move`; `0, 0` halts) | downed; `x` or `z` not a finite number |
| `look` | `uid, yaw` | downed |
| `dash` | `uid, x, z` | downed, resting, riding, Anchored, already dashing or shoved, no direction (zero, or not a number), no free move and under 1 AP |
| `interact` | `uid` | downed, resting, riding, busy, no usable prop within `USE_R`, cannot pay |
| `rally` | `uid, target?` | no downed ally beside the pilot, under 2 AP |
| `pick` | `uid, el` | not one of the pilot's element dice |
| `channel` | `uid, key`: `valve`; `asAP` + `idx`; `dump` + `i`; `reroll` + `idx` | the engine's own conditions |
| `face`, `basic`, `gear`, `vcard` | see "Playing a face" | handed to `LF.Play` |
| `shape` | as the Shaper defines | `'not built'` until `LF.Shaper.cast` exists |
| `board`, `leave`, `drive` | as Vehicles defines | `'not built'` until `LF.Vehicles` has them |

A Dash costs `T.RULES.MOVE_AP` (1), or one of the pilot's free moves. An Interact is a channel of
`INTERACT_TICKS`; moving cancels it and keeps no progress; the cost (`T.RULES.INTERACT_AP`, or what
`objective.cost` says) is taken when it completes and `objective.interact` returns true. If the pilot can no
longer pay then, or the objective returns false, nothing is paid and the channel's closing event says
`done: false`, followed by a `no`. The pilot's reach is not measured again at the end: a channelling pilot
cannot walk, and a shove ends the channel. A refusal returns `{ ok: false, why }`, emits
`{ t: 'no', uid, why, cmd }` and changes nothing (the check compares the whole of `m` before and after 22
refused commands, and the fuzz after every refused command of every eleventh tick). `uid` is the command's if
it is a number, `cmd` its `t` if it is a string, else `null`: anything at all may be sent as a command
(`null`, a number, a name every object has) and is refused with a reason.

## The tick

`LF.step(m, cmds)` clears `rt.ev`, returns at once if the mission is over, and then:

1. **Commands**, in the order given, each through `LF.exec`.
2. **Bodies move.**
   - Each pilot not downed and not riding: a `shoved` act takes its step; else a `dash` act takes its step; else
     a `channel` counts up (and completes), unless the wish velocity is not zero, which cancels it; else the pilot
     jogs along its wish velocity at `K.JOG / LF.HZ` a tick, the slope taxing it. An Anchored pilot does not move.
   - Each foe: a `shoved` act takes its step; else, inside the move window (`MOVE_FROM` to `PLANT_AT` of the
     beat) and not Anchored, `policy.steer(m, e)` may move its goal and the foe walks toward
     `intent.lf.goalX, goalZ`, stopping `intent.lf.stop` short. Its pace is `speed` spaces over the whole window
     on flat ground; the slope taxes it as it does a pilot.
   - `LF.Vehicles.tick(m)` if it exists; then every rider is set where its vehicle is.
   - Soft separation: two standing bodies that overlap give back `SEP` of the overlap, shared between those that
     can be moved.
   - A body that was moved apart, or that began or stopped hovering, finds its ground; a body in the air falls
     `FALL`.
3. **Proximity.** Fields with `on: 'enter'` spring on units that crossed their edge this tick; then
   `objective.tick(m)`.
4. `m.lf.tick` and `m.lf.bt` count up. If `bt` has reached `round(PLANT_AT * beatTicks)`: **plant**.
5. If `bt` has reached `beatTicks`: the **downbeat**, then, unless the mission is over, the **next beat start**.
6. `objective.check(m)`, then `T.checkEnd(m)`.
7. The engine's events are drained and the zones of foes that no longer live go dead. While `tick <= landUntil`
   the land is framed at the new tick and every body is set back on it (ground that rose lifts it, out of a
   pocket that closed over it too; ground that fell away leaves it in the air, to fall).
8. One `say` event for each line the engine logged this tick; `m.log` is cut to its newest `LOG_MAX` lines.

Step 7 is why a copy carries on identically: between steps the land is always the land of tick `m.lf.tick`,
which is exactly what `LF.attach` rebuilds.

### A beat

A beat is the tabletop round; `m.round` is its number. With the default 6 seconds it is 180 ticks: foes move
from tick 18, plant at tick 117, and the downbeat is tick 180.

**Beat start** (`T.beginRound` on the land). Zones are cleared. From beat 2 on: `m.round` goes up, vehicle cards
come back, the engine's waves are drawn from the engine's own `foes` stream and set down beside their burrow, and
a Spawner's brood is set down beside it, on the side of the nearest pilot. Every living foe gets its intent
(`policy.choose`, or the intent a Fixed state holds; then `LF.Foes.hybrid(m, e, intent)` if it exists). Every
pilot standing gets `T.heroTurnStart` (the track slides, round-start passives and Engines fire, the dice are
rolled), called on a view of the mission that holds no foes so that its two lines that read the board find
nothing; those two (the `keen` and `spot` instincts) are then done on the land. Events: `spawn`, `roll`, `beat`.

**Plant.** `policy.plant(m, e)` for every living foe with an intent, in `m.enemies` order; event `plant`.

**Downbeat.** Minted dice evaporate and free moves end (the engine's `finishRound`). Shoves under way land at
once. Then each living foe with an intent, in `m.enemies` order: the engine's bookkeeping (`e.lastKey`, a
hybrid's cooldown), `policy.resolve(m, e)`, the intent is cleared, `T.checkEnd`. Then the round end, in the
engine's order:

1. dusk faces land, in the order they were placed (`LF.Play.dusk`);
2. a decoy with a strike hits one foe beside it;
3. **wind**: every unit that is not held (`LF.unmoved`, a Shield, the Heart) and not sheltered goes 1 space
   downwind, those furthest downwind first;
4. **hazards**: `T.RULES.HAZARD_DMG` (3) true damage to whoever ends the beat in one (a vehicle once, however
   many ride in it; a `hazardSoft` boon softens it);
5. Fields with `on: 'end'` spring (and a revealing Field reveals);
6. Resonance in the air fades by one;
7. Wounds bite, then drop;
8. Rewind gives back what the beat took;
9. `objective.downbeat(m)` (a hold counts the beat here);
10. the clock, unless the beat was won;
11. the flood: held back a beat, or one step up (`LF.Site.floodStep`);
12. states tick on every pilot and living foe (a port of the engine's private `tick`, line for line);
13. Fields and decoys age;
14. `LF.Foes.roundEnd(m)` if it exists, else `LF.foesRoundEnd(m)` (Wardens' shields return, the Heart's shield
    gutters without Spawners, its second phase);
15. `T.checkEnd(m)`.

Wind comes before hazards on purpose, as at the table: it can blow a unit into one (the check blows a unit into
a scour disc and sees it take 3 at that downbeat). The check also plays four beats with no foes beside four of
the engine's own rounds (`T.endHeroPhase`) and finds the pilots the same: dice, track, states, Wounds, Rewind,
the air, the clock.

## Events

`LF.step` returns this tick's events (also `LF.rt(m).ev`). The sim never reads one back.

`beat { n }`, `plant`, `downbeat { n }`, `roll { uid, dice, kinds }`, `play { uid, kind, card, face, name, x, y,
z, target }`, `hit { src, tgt, n, kind, x, y, z }`, `shielded { uid, n }`, `miss { src, tgt, x, z }`, `heal { uid,
n }`, `state { uid, k, on }`, `down { uid }`, `up { uid }`, `die { uid }`, `spawn { uid, x, y, z }`, `land { cast,
x, y, z, r }`, `prop { id, state }`, `flood { y, step }`, `wind { dx, dz, moved }`, `dash { uid, dx, dz }`,
`shove { uid, x, z, dx, dz, dist, wind }`, `channel { uid, prop, on, done }`, `trap { uid, x, z }`, `say { text,
tone }`, `no { uid, why, cmd }`, `win`, `lose`, and `fx { fx }` for an engine event the core has no name for.

A mission ends with exactly one `win` or `lose`. If it is won and lost on the same tick (the last pilot falls as
the target dies) it is won: `m.won` is true, `m.lost` false, the event is `win`.

## Playing a face, end to end

The four plays share one pipeline in `lf-play.js`:

```
{ t: 'face',  uid, card, face: 'P' | 'E' }     a trait face (a gear card's face: card 'gear~<id>', face 'P' | 'P2')
{ t: 'basic', uid, key }                       one of the twelve T.BASIC actions
{ t: 'gear',  uid, gear, i }                   a gear ability; gear is its index in h.gear, or its id
{ t: 'vcard', uid, i }                         a card of the vehicle the pilot sits in; i is its index, or its id
```

each with its cursor: `tx, tz, ty` (a ground point), `target` (a unit's uid), `ally`, `choice`.

Take `{ t: 'basic', uid, key: 'strike', tx, tz }`, sent in `LF.step`'s list:

1. `LF.exec` finds no core command named `basic` and hands it to `LF.Play.can(m, cmd)`, then `LF.Play.exec`.
2. **What is it?** `LF.Play.action(m, cmd)` describes the play as `A = { kind, h, name, tgt, fxs, P, E, ap, elt,
   eln, def, card, cardId, fk, ... }`. What the command names must be there: a card of `T.CARD`, a face key
   `T.faceKeys(card)` lists whose face has an `fx` list, a key of `T.BASIC_BY`, a gear the pilot carries and its
   ability `i` 0 or 1 (nothing given is 0). Then it runs the engine's own gate: for a trait face, in the kit
   (`h.cards`), in hand (`T.inHand`), awake (`T.faceAwake`), Mounted if the pilot rides, affordable
   (`T.canPay`); for a basic, the AP and its element; for gear, `T.canUseGear`, or its card's face if the ability
   has a cooldown; for a vehicle card, the seat, once a beat, the cost. Strike is `tgt: 'foe_melee'`,
   `fx: [{ v: 'strike', kind: 'melee', dmg }]`, 2 AP.
3. **What would it hit?** `LF.aim(m, uid, A, cmd)` resolves the flow against the cursor in land distances. For
   `foe_melee`: the foes within `K.MELEE` of touch. If the cursor names a unit (`target`, or `ally` for an ally
   flow) it is that unit or nobody: out of the flow's reach it is refused with `why: 'out of reach'`, and a uid
   that is no foe with `'no such target'`; no other unit is taken in its place. With no unit named: the one
   nearest the cursor's point (within a space and a half of it), else the nearest in front of the pilot, else
   the nearest. None in reach: refused, `why: 'out of reach'`. A ground flow (`node_move`, `node_r2` ...) brings
   a point beyond the reach back to the reach.
4. **Pay and commit.** `T.pay(h, ap, elt, eln)`; for a trait face `T.commit(h, card, dur, cd, name)` puts the
   card on the track (a burn face is burnt). A gear ability sets its cooldown; a vehicle card is marked used.
   Event `play`. The pilot turns to face the aim.
5. **Each effect to its verb.** A `ctx` is built and each effect of `A.fxs` goes through `runOne`: its condition
   is judged on the land (`ifAdjacent`, `ifAnchored`, `ifFlanked`, `ifHpBelow`, `ifOnHazard`, `ifE`, `ifAir`);
   if it holds (or the effect has an `elseVal`), `LF.lookup(m, 'verb', fx.v)` finds the verb and calls
   `verb(ctx, fx)`; a missing verb is skipped and noted; then `LF.Shaper.mark(ctx, fx)` if it exists. Strike's
   verb calls `LF.hurt(m, src, target, 2, { kind: 'melee', strike: true })`, which calls `T.damage`.
6. **After.** An Ethereal face leaves its element in the air (`T.leaveInAir`); free moves a verb granted become
   free Dashes this beat; a reroll waits in `h.lf.reroll`; `T.checkEnd`.

A **dusk** face pays and commits now, is queued in `m.dusk` with its aim, and its effects run at the downbeat
(`LF.Play.dusk`), after the foes. A verb that throws is caught and noted in `m.lf.warn`, so one broken verb does
not end a mission; set `LF.STRICT = true` (the check does) and it is thrown instead.

`LF.aim(m, uid, what, cursor)` can be called on its own for the HUD: `what` is a command without its cursor,
`cursor` is `{ x, z, y, target, ally }`. It answers for a play that cannot be paid for too, so the HUD can show
where it would land. It returns `{ ok, why, target, ally, x, z, y, reach, zone }`; `zone` is the ground an area
play would cover (a disc), for the view.

Flows resolved: `self`, `party`, `foe_adj_all`, `foe_zone_all`, `ally`, `ally_adj`, `ally_move`, `ally_adj_move`,
`ally_throw`, `foe_melee`, `foe_r2`, `foe_r3`, `foe_los`, `foe_any`, `foe_or_ally_adj`, `node_adj`, `node_move`,
`node_r2`, `node_r3`, `node_tele`.

## Writing a verb

A verb is one effect of a recipe, carried out on the land. The whole of `shield`:

```js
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
```

It shows the pattern: *who* the effect reaches is settled on the land (here, allies within `allyRange` spaces);
*what* it does is left to the engine wherever the engine's own code is right for one named recipient
(`ctx.engine`).

`ctx`:

| Field | Meaning |
|---|---|
| `m`, `src` | the mission and the pilot who acts |
| `face`, `card`, `fk`, `kind` | what is played: the face, basic, ability or vehicle card; the trait card and face key; `'face' \| 'basic' \| 'gear' \| 'vcard'` |
| `P`, `E` | the card's levels (0 for basics, gear and vehicle cards) |
| `tx`, `tz`, `ty` | the ground point aimed at (the pilot's own place when the play chooses none) |
| `flow`, `point` | the target flow; whether it chooses a ground point |
| `target`, `ally` | the unit aimed at and the ally chosen: **units**, or `null` |
| `last` | the unit the previous effect of this play touched |
| `choice` | `'push' \| 'pull'` for a face that asks |
| `met` | did this effect's condition hold? (false only for an effect with `elseVal`) |
| `mag(x)`, `flag(x)` | a magnitude or a yes/no: `x(P, E)` if it is a function, else `x` |
| `val(fx, key)` | `mag(fx[key])`, or `mag(fx.elseVal)` when the condition did not hold |
| `each(list, fn)` | `fn(unit)` for every unit of the list still standing; notes it as `last`; stops if the mission ends |
| `engine(fx, o)` | hand the effect to `T.applyEffect` for one recipient: `o = { as, target, ally }` are units |
| `run(fx)` | run another effect through the registry (an `onKill`) |
| `pendingFreeMove`, `pendingReroll` | add to these to grant free Dashes or a reroll |

Rules: distances are the land's; damage through `LF.hurt`, pushes and pulls through `LF.shoveUnit`, land through
`LF.castLand`; conditions are already judged, do not test them again; a shot along a line checks `LF.sees` itself
and misses into the ground; no DOM, no `Math.random`, nothing stored outside `m`. `docs/samples/verbs-needed.md`
lists every verb the cards use, most used first.

## Writing a foe policy

A policy is how one kind of foe spends a beat. Its name is the bestiary's (`T.ENEMIES[type].policy`). The core
calls it at four moments:

```js
LF.policy('name', {
  choose(m, e) -> intent,   // beat start: what it means to do and where it means to walk
  steer(m, e),              // optional, each tick of the move window: move the goal
  plant(m, e),              // at PLANT_AT: lock the ground the blow will land on
  resolve(m, e),            // the downbeat: land the blow
});
```

The smallest real one is the heart of `rush` as first written (today every role shares one steer, plant and
resolve, by the kind of its ability, and differs only in `choose`):

```js
choose(m, e) {
  const key = abilityKey(e, name, ['melee', 'area']);
  const t = nearest(m, e);
  if (!key || !t) return null;
  const ab = g.T.ENEMIES[e.type].abilities[key];
  return intent(e, key, t, `(${g.T.enemyDmg(e, ab)})`, { goalX: t.lf.x, goalZ: t.lf.z, stop: e.lf.r + t.lf.r + K.MELEE * 0.4 });
},
steer(m, e) {
  const t = targetOf(m, e.intent);
  if (t) ((e.intent.lf.goalX = t.lf.x), (e.intent.lf.goalZ = t.lf.z));
},
plant(m, e) {
  const I = e.intent;
  const t = targetOf(m, I);
  if (!t) return;
  const d = LF.V.norm(t.lf.x - e.lf.x, t.lf.z - e.lf.z);
  const off = e.lf.r + BITE_R;
  I.lf.zone = LF.zone(m, e.uid, 'disc', { x: e.lf.x + d.x * off, z: e.lf.z + d.z * off, r: BITE_R }).id;
},
resolve(m, e) {
  const I = e.intent;
  const ab = g.T.enemyAbility(e, I.key);
  const zone = I.lf.zone != null ? LF.zoneOf(m, I.lf.zone) : null;
  if (!ab || !zone) return;
  const inIt = candidates(m).filter((c) => LF.inZone(zone, c.lf.x, c.lf.z, c.lf.r));
  const t = inIt.find((c) => c.uid === I.target) || inIt.sort((a, b) => LF.dist(zone, a) - LF.dist(zone, b) || a.uid - b.uid)[0];
  if (!t) return LF.emit(m, { t: 'miss', src: e.uid, tgt: I.target, x: zone.x, z: zone.z });
  LF.Foes.hit(m, e, ab, t);
},
```

(The file's own version also says a line in the log, falls back to the foe's facing when it stands on its
target, and handles an ambush from hiding.)

- The intent is the engine's shape (`{ key, target, targetName, label, dmg, kind }`) plus
  `lf: { goalX, goalZ, stop, zone }`, all plain data. The core walks the foe; a policy never moves a body itself
  in the move window.
- **The rule of the planted blow**: a melee, aimed or area blow lands on the ground locked at the plant and hits
  whoever stands there at the downbeat. Only a shot along a line tracks its target, and the land stops it
  (`shooter` tests `LF.sees` again at the resolve). The check shows both: a pilot who jogs out of a Biter's disc
  after the plant is missed, and a pilot behind a mound raised after the plant is missed by a Stinger.
- `LF.Foes.hit(m, e, ab, t, opt)` is one blow of an ability on one unit: the damage through `LF.hurt`, then its
  push, Anchor or Weaken on a pilot still standing, and its heal. A pilot in Stasis takes none of it (the
  engine drops such a target before the blow).
- At the downbeat `policy.resolve(m, e)` is called for every living foe with an intent, also when the intent's
  `key` is no ability of the bestiary (the engine skips such a foe; here the policy decides what its own intent
  means). `T.enemyAbility(e, I.key)` is `null` then: test it, as `rush` does.
- Order between foes is `m.enemies` order; ties between targets break by uid. If a policy needs chance, draw from
  `T.stream(m.rngs, 'lf-foes')`.
- `LF.policy('*', def)` is what a foe does when its own policy is not written: it plays as a rusher with
  the foe's first damaging ability. The missing policy is still named once in `m.lf.warn`.

## Writing an objective

An objective is what the mission asks, on the land. Its state is the engine's own `m.objective`; add to it what
the land needs, as plain data. The whole of `kill`:

```js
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
    return [m.objective.text || 'Destroy the target', t ? `${t.name}: ${t.hp}/${t.maxHp}${t.shield ? ' (Shield ' + t.shield + ')' : ''}` : 'Destroyed.'];
  },
});
```

| Hook | Called | For |
|---|---|---|
| `setup(m)` | once, when the mission is sited | set the props' first `state` |
| `tick(m)` | every tick, after bodies have moved and Fields have sprung | sightings, docks, things walked onto |
| `downbeat(m)` | step 9 of the round end | what the engine counts at the round end (`hold` counts a beat) |
| `interact(m, h, prop) -> bool` | a pilot's Interact channel has completed on this prop | do the work and return true (the core then takes the cost and emits `prop`), or false |
| `check(m)` | every tick, last | set `m.won` or `m.lost`; `T.checkEnd` turns that into `m.over` |
| `hud(m) -> [lines]` | by the HUD | what to show, most important first |
| `usable(m, h, prop) -> bool` | optional; `LF.can` for `interact` | may this pilot work this prop now? (default: any prop but a burrow) |
| `cost(m, h, prop) -> { ap, elt, eln }` | optional | what the Interact costs (default `T.RULES.INTERACT_AP`) |
| `down(m, h)` | optional; `LF.hurt`, when a pilot goes down | a carried crate falls; `free` stands the pilot back up |
| `reveal(m, x, z, r, by)` | optional; `LF.reveal` | caches and veiled marks within `r` map units |

Props are the site's: `m.lf.site.props`, each `{ id: 'kind:node', kind, node, x, z, y, state }`; `state` is the
objective's to change, with a `prop` event when it does. `hold` measures a pilot within `K.HOLD_R` (plus its
radius) of the beacon at the downbeat. A mission whose objective kind is not registered runs with no objective
and `'objective:<kind>'` in `m.lf.warn`.

## Hooks into files not written yet

The core calls these only if they exist; without them it does the plain thing named.

| Hook | Called with | When | Without it |
|---|---|---|---|
| `LF.Play.can(m, cmd)`, `LF.Play.exec(m, cmd)` | the command | a `face`, `basic`, `gear` or `vcard` command | refused: `'not built'` |
| `LF.Play.dusk(m, d)` | an entry of `m.dusk` | step 1 of the round end | dusk faces do not land |
| `LF.Shaper.can(m, cmd) -> { ok, why }` | the `shape` command | `LF.can` and before the cast | allowed if `cast` exists |
| `LF.Shaper.cast(m, cmd) -> { ok, why }?` | the `shape` command | a `shape` command | refused: `'not built'` |
| `LF.Shaper.mark(ctx, fx)` | the verb's `ctx` and the effect | after each effect of a play that ran (its condition held, or it has an `elseVal`), whether or not its verb exists | nothing |
| `LF.Vehicles.can(m, cmd)` | the command | `board`, `leave`, `drive` | allowed if the action exists |
| `LF.Vehicles.board(m, cmd)`, `.leave(m, cmd)`, `.drive(m, cmd)` | the command | those commands | refused: `'not built'` |
| `LF.Vehicles.tick(m)` | the mission | each tick, after pilots and foes have moved and before riders are set on their vehicles | vehicles stand still |
| `LF.Vehicles.wreck(m, v)` | the vehicle | its hull reached 0 in `LF.hurt` | `LF.wreck`: the vehicle is removed and its riders set down where it stood |
| `LF.Foes.roundEnd(m)` | the mission | step 14 of the round end | `LF.foesRoundEnd(m)` (a port of the engine's lines) |
| `LF.Foes.hybrid(m, e, intent) -> intent?` | the foe and the intent its policy chose | beat start, for every foe | the policy's intent stands |

A handed command's `exec` may return `{ ok: false, why }` and the core emits `no` for it; `can` must change
nothing. The core keeps what it must for these files already: a rider's place follows `v.lf`, a rider's damage
goes to the hull, vehicle cards come back each beat, a hybrid's cooldown counts down a beat at a time and is set
when its card resolves (`intent.hy`).

## What is not built

The verbs, policies and objectives are all written (2026-12-04). `m.lf.warn` still names anything a mission
asks for and does not find. Known gaps:

- **verbs**: `strike` does not yet do `revealTarget` or a striking form's own push; `move` does not yet do
  `trample` or `exact`. `decoy` places a decoy body; foes go for it as at the table.
- **foes**: one telegraphed move per foe per beat, as ruled. A hybrid face's riders are the engine's
  (`T.foeAbility`): push, pull, Anchored, Weak, heal. The Spawner's brood comes at the beat start (the core).
- **objectives**: the Vault's lever raises a real ramp along the site's recorded climb line (Raise casts), so it
  heals like any other mark once 256 newer ones have been cast. A dropped crate lies where its carrier fell (its
  prop's `x, z, y` change: the one place a prop moves).

## The check

`node checks/core.check.js [--quick] [-v] [--only name[,name]] [--seeds n] [--from n]`

Nineteen sections, each of which can be run alone with `--only` (its exact name; several with commas): `loading`,
`a mission begins`, `work scene`, `cascade`, `wind`, `bore`, `bodies`, `shoves`, `hurt`, `parity`, `fields`,
`foes`, `play`, `refusals`, `every sample`, `speed`, `review`, `fuzz`, `soak`. The first sixteen are scenes
with a known answer. The last three are the review's:

- **`review`**: one or two assertions for each defect the review of the core fixed (the list is at the end of
  this page), so that none comes back.
- **`fuzz`**: for each of the 18 samples, 20 seeds (3 with `--quick`; `--seeds n --from k` runs seeds k to k + n
  - 1) of 900 ticks. The squad, its gear, the place's gravity and weather and the beat's length are drawn from
  the seed. Every tick: up to three commands, a third of them ones `LF.can` would allow, the rest junk (numbers
  that are not numbers, names every object has, the dead and the absent as targets); now and then a land cast
  under a unit (one seed in ten casts every third tick, past the 256 the land engine keeps), a state dressed on
  a unit, a Field, a decoy, a blow from anyone on anyone, a shove, a reveal, minted dice. After every tick: the
  dice add up to 15 and no minted die outlives the downbeat; nobody acts, moves or is struck while dead or
  downed; no live zone belongs to a foe that does not live; the mission is over exactly when it is won or lost,
  never both, with one event; the clock moves only at a downbeat and never on a mission that is won; hazard
  damage falls only at a downbeat; an Anchored unit has not moved; every body is inside the fence, on a floor or
  falling (and not for ever), its numbers finite; `m.fx` is drained; the log is capped; every note in
  `m.lf.warn` is of a kind expected. Every eleventh tick: `LF.can` changes nothing, and a command it refuses
  changes nothing when sent. Every twentieth: `m` is plain data (every number finite, no `undefined`, no
  function) with nothing held in two places. Then the same seed is run again from the JSON text of its opening
  mission (every fifth seed builds it anew), copied through JSON once more on the way (twice when the land is
  busy), and must be the same mission at every sixtieth tick and at the end, with the same events. The last full
  run: 640,680 ticks, 14,365 plays, dashes and channels carried out, 187,040 refusals, 20,375 casts, 40 missions
  ended, two minutes. Seeds 21 to 60 have been run as well, and are clean.
- **`soak`**: the pair Swarm held open for 40 beats (12 with `--quick`): the hold and the clock are wound back
  and the squad patched up at each beat start, land is cast under a unit every beat. Every tick keeps the
  fuzz's invariants; a second run through JSON three times is the same at every beat; nothing piles up (zones,
  Fields, dusk plays, notes, the log); the mission without its dead is no bigger than its log and tallies make
  it; the last ten beats step no slower than four times the second ten (they step as fast: the 7,200 ticks take
  about a quarter of a second).

## Where the core differs from the contract

`ARCHITECTURE.md` has been amended for each of these.

**State**
1. `m.lf` gains `landUntil`, `nz`, `flown`, `proving`. `landUntil` is what makes a copy settle its bodies on the
   same ticks: it cannot be derived from the `DeepSet` without making the runtime decide something.
2. `m.lf.fields` does not exist. Fields are the engine's `m.fields` records with `lf: { x, z, in }` added, so the
   engine code that ages and reads them still works.
3. `u.lf` gains `fall`. A pilot may carry `h.lf.reroll` for a while.
4. The acts' shapes are fixed: `dash` carries `per` and `free`; `shoved` carries `per, want, moved, src, hurt,
   crash`; `channel` carries `prop`.
5. `rt` is `{ set, world, ev, live, down }`.

**The tick**
6. A seventh step: while the land moves it is framed at the new tick at the end of the step and every body is
   set back on it. Nobody else may frame the `DeepSet`.
7. Fields "on enter" spring before `objective.tick`, and `T.checkEnd` follows `objective.check`.
8. `LF.step` returns the tick's events.

**The API**
9. `LF.castLand` takes Landfall's axes and a cast's name (`{ cast, x, z, y, r, p, dx, dy, dz, mat }`), not a TL
   intent. The TL intent is what it stores.
10. `LF.shoveUnit` takes a seventh argument, `opt { pull }`, and returns the spaces begun, not the distance
    moved: the move happens over the next ticks.
11. `LF.hurt` does not call `T.checkEnd`.
12. More is exported than the contract listed (`LF.exec`, `LF.lookup`, `LF.warn`, `LF.gap`, `LF.units`,
    `LF.standing`, `LF.unmoved`, `LF.eye`, `LF.sees`, `LF.onHazard`, `LF.sheltered`, `LF.dashBody`, `LF.place`,
    `LF.zone`, `LF.zoneOf`, `LF.inZone`, `LF.field`, `LF.inField`, `LF.springField`, `LF.reveal`,
    `LF.objectiveOf`, `LF.policyOf`, `LF.foesRoundEnd`, `LF.wreck`, `LF.drain`, `LF.flanked`, `LF.V`, `LF.own`,
    `LF.BODY`, `LF.STRICT`) and sixteen constants were added to `LF.K`.

**Commands and events**
13. A `drive` command is handed to `LF.Vehicles.drive`. `gear` and `vcard` take an index or an id. The four plays
    take `ally` and `choice`. `channel` keys are `valve`, `asAP`, `dump`, `reroll`.
14. `LF.aim` also returns `why` and `ally`; it brings a ground point back to the reach rather than refusing it;
    with no unit named by the cursor it falls back to the nearest in reach, in front of the pilot first. A unit
    the cursor names is that unit or a refusal, as the contract says.
15. `foe_melee` can pick a Hidden foe within touch, as on the board; the ranged flows cannot unless it is Located.
16. Events added: `shielded`, `dash`, `shove`, `channel`, `trap`, `fx`. Events with more fields: `roll.kinds`,
    `play.kind/x/y/z/target`, `flood.step`, `wind.dx/dz/moved`, `miss.src/x/z`, `spawn.uid/x/y/z`, `no.cmd`.
    A `say` is emitted for every line the engine logs.

**Registries**
17. A verb's `ctx.target` (and `ally`, `last`) is a unit, not a uid, and `ctx` has more on it (see the table).
18. A policy may have `steer`; `intent.lf` gains `stop`; `LF.policy('*')` is the catch-all.
19. An objective may have `usable`, `cost`, `down`, `reveal`.

**Rules on the land** (choices the contract left open)
20. A rusher's planted bite hits one unit in its disc: the one it meant if still there, else the one nearest the
    disc's centre.
21. On a site that floods, a unit is in the hazard when its feet are under the water plane, wherever it stands
    (the check: in the pool from the first beat, not on the terrace above the water until the water reaches it).
    A scour disc stops being hazard once its ground has been raised by `SCOUR_LIFT`.
22. The site takes one more flood step than the engine's graph has spreads (`site.md`); the check compares the
    wet pads with the engine's hazard nodes beat by beat and allows exactly that one.
23. A wave is set down on its burrow whether or not something stands there (bodies part), and a Spawner's brood
    beside the Spawner; the engine's graph filtered occupied nodes.
24. Pets are not fielded (`m.pets` is emptied).
25. A pilot who is downed keeps its body where it fell; a Rally reaches it from `K.MELEE`.
26. A downbeat calls `policy.resolve` for a foe whose intent names no ability of the bestiary; the engine skips
    such a foe.

**What the review changed** (each has an assertion in the check's `review` section, or in the one named; 31
and the Wound of 30 are held by the fuzz's invariants)
27. `LF.ground` answers with a floor: `FLOOR` of air over it, `FLOOR` of ground under it. Before, a body at the
    bottom of a shaft that was filled again stayed at bedrock inside the land (the fuzz found pilots, foes and a
    decoy up to 0.06 from their floor while the land moved).
28. `LF.moveBody` walks in strides of `STRIDE`. Before, a shove's step of a tick (up to 0.053) was judged only
    where it landed, and went through a steep ridge thinner than that.
29. A shove under way ends when its unit is Anchored, begins to hover or boards. Before, it ran its course.
30. `LF.hurt` refuses a blow from a foe that has died, and the Wound of a foe that has died bites with no
    source. Before, such a blow on a pilot with Thorns took hit points off the dead foe.
31. The zones of a foe that no longer lives go dead after every command and every step, not only in `LF.hurt`.
32. Won and lost on the same tick is won, with one `win` event. Before, `m.won` and `m.lost` were both true.
33. `LF.castLand` refuses a mission that is over.
34. A command, card, face key, basic action, gear or registry entry named like a method of every object
    (`constructor`, `toString`, `__proto__`) is not found. Before, `{ t: 'constructor' }` threw, and
    `{ t: 'face', card, face: 'n' }` was paid for and then threw.
35. A unit the cursor names and the play cannot reach is refused; before, the play went to another unit
    (the `play` section). A gear ability's `i` is 0 or 1; before, any other value played ability 0.
36. A Dash whose direction cannot be measured is refused unpaid; a `move` longer than can be measured is a wish
    of 1; a refusal's event carries a number and a name or `null`, whatever was sent.
37. A foe's blow does nothing to a pilot in Stasis (`lf-foes.js`); before, its push, Anchor and Weaken landed.
38. An Interact that completes and cannot be paid for, or that the objective turns down, closes its channel
    with `done: false`; before, `done: true` and then a `no`.
39. A rider's hull damage is reported once (the engine's own event); before, twice.
40. `LF.attach` shares the land's world between copies of a mission: 0.2 ms instead of 40.
