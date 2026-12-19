# Landfall — code contract

How the files in `game/` fit together. `DESIGN.md` says what the game is; this says what each file may assume
about the others. If code and this file disagree, fix one of them in the same change.

## Ground rules

- Plain scripts, one global `LF` (plus the engine's `T`, the land's `TL`, the renderer's `LFR`). Each file is an
  IIFE that does `const LF = (g.LF = g.LF || {})` with `g = typeof window !== 'undefined' ? window : global`.
- **Sim files** (`lf-core, lf-site, lf-play, lf-verbs, lf-foes, lf-objectives, lf-vehicles, lf-shaper, lf-bot, lf-run`)
  never touch the DOM, never call `Math.random()` or read a clock, and load in Node in this order after
  `tumult-engine.js` and `land.js`. `LF.SIM_FILES` in `lf-core.js` lists them; `checks/load.js` loads them.
- **State is plain data.** The mission is the engine's own mission object `m` (from `T.startMission`) with one
  added key, `m.lf`, and one added key on each unit, `u.lf`. No functions, no `undefined`, no typed arrays, no
  references shared between two places. `JSON.parse(JSON.stringify(m))` then `LF.attach(m)` must continue the
  mission exactly (a check proves it).
- **Runtime that is not state** (the land's `DeepSet`, the base height grid, caches, this tick's events) lives
  in `LF.rt(m)`, rebuilt by `LF.attach(m)` from `m.lf.site` and `m.lf.casts`. `rt.world` is read only: copies
  of a mission share it, which is why a copy and its `LF.attach` cost a fraction of a millisecond.
- **Randomness**: only `T.stream(m.rngs, name)` with Landfall's own stream names (`'lf-site'`, `'lf-foes'`,
  `'lf-bot'`), or the engine's own calls. The engine's dice and hybrid streams are drawn only by engine code.
- **Engine first.** If the engine has a function for it and `engine-mission-api.md` lists it under CALL AS IS or
  CALL WITH CARE, call it. Port only what is listed under RE-IMPLEMENT, and keep its numbers.
- **Registries, not switches.** Verbs, foe policies, objectives, vehicles and screens register themselves, so
  files can be written in parallel: `LF.verb(name, fn)`, `LF.policy(name, def)`, `LF.objective(kind, def)`,
  `LF.screen(name, def)`. Core calls through the registry and reports a missing entry once in `m.lf.warn`
  instead of throwing. Only a registered name is an entry: read any table with a name that came from a command
  through `LF.own(table, key)` (the table's own keys only), never `table[key]`.
- Units: map units everywhere in the sim (x east, z north, y up; 1 = 100 m). Time in ticks; `LF.HZ = 30`.

## Constants (`LF.K`, in `lf-core.js`)

`SPACE 0.08`, `JOG 0.04` (map units a second), `DASH_LEN 0.10`, `DASH_TICKS 8`, `MELEE 0.036`, `RANGE 0.256`,
`FOG_RANGE 0.16`, `AREA 0.08`, `BEAT_S 6`, `MOVE_FROM 0.10`, `PLANT_AT 0.65`, `PILOT_H 0.018`, `PILOT_R 0.006`,
`STEP_UP 0.004`, `SLOPE_FREE 0.35` (rise over run walked at full speed), `SLOPE_MAX 1.4` (at or past this,
`CLIMB 0.2` of speed), `LEDGE_H 0.035`, `FLOOD_STEP 0.012`, `SCOUR_R 0.036`, `FENCE 0.12`, `INTERACT_TICKS 45`,
`SIGHT 0.08` (caches, veiled marks), `HOLD_R 0.08`, `WIND_SHELTER 0.12`, `EYE 0.014` (height of a line of sight).

The core adds its own, listed in `docs/core.md`: `PROBE`, `STRIDE`, `FLOOR`, `WADE_Y`, `SWIM_Y`, `WADE`, `SWIM`,
`FALL`, `HOVER_Y`, `SHOVE_TICKS`, `SEP`, `USE_R`, `WET`, `SCOUR_LIFT`, `SIGHT_STEP`, `LOG_MAX`; and `LF.BODY`, the
radius and height of each kind of body. `LF.K` and `LF.BODY` are filled in place, never replaced, so a file may
keep a reference.

## State

```
m.lf = {
  v: 1,
  tick,                 // sim ticks since the mission began
  beatTicks,            // length of a beat in ticks (BEAT_S * HZ, or the tempo setting)
  bt,                   // ticks into the current beat; m.round is the beat number (1-based), as at the table
  planted,              // true once this beat's foes have planted
  site: {               // everything needed to rebuild the land and the pads, small
    seed, cx, cz,       // land seed; map position of the board's centre
    pads: { [nodeId]: { x, z, y, r, height, kind } },   // kind: 'open'|'rough'|'water'|'gap'
    waterY, flood: { step, on },                        // water plane height now; flood steps taken
    scour: [ { x, z, r, y } ], fence: { x0, z0, x1, z1 },
    props: [ { id, kind, node, x, z, y, state } ],      // beacon, lever, vault, cache, valve, crate, dock, mark
    wind: { dx, dz } | null, fog, grav                  // from spec.place
  },
  casts: [ { s, m, x, y, h, dx, dy, dz, r, p, tick } ], // the land log, in cast order (TL intents)
  landUntil,            // the land moves up to this tick (-1: never cast): bodies are re-settled until then
  zones: [ { id, by, kind:'disc'|'band'|'ring', x, z, r, x2, z2, w, at, live } ],   // foe telegraphs this beat
  nz,                   // the last zone id given out
  flags: { },           // tutorial/once-only notices already shown
  warn: [ ],            // missing registry entries and other soft errors, each once ('verb:blink', ...)
  flown,                // uid of the pilot the player flies
  proving               // true on the Proving Ground
}
// Fields are not in m.lf: they are the engine's own records in m.fields, each with lf: { x, z, in } added
// (its place on the ground, null for one that follows a pilot, and who stood in it last tick).
u.lf = {                // on every hero, enemy, decoy and pet in play
  x, z, y,              // feet
  yaw,                  // facing, radians, 0 = +x
  vx, vz,               // wish velocity this tick (unit length at most), set by commands or AI
  act: null | { k, t, n, ... },   // the one thing the body is doing: 'dash', 'channel', 'cast', 'shoved', 'board'
                        //   dash    { k, t, n, dx, dz, per, free }
                        //   channel { k, t, n, prop }
                        //   shoved  { k, t, n, dx, dz, per, want, moved, src, hurt, crash }
  r, h,                 // body radius and height
  airY,                 // height above ground while hovering or flying, else 0
  fall                  // 1 while the body is in the air with ground further than STEP_UP below it, else 0
}
h.lf.reroll             // on a pilot only, and only while a face's reroll waits to be spent: how many dice
v.lf = { x, z, y, yaw, speed } on every vehicle in m.vehicles
```

`u.pos` (the engine's node id) is kept at the nearest pad's id every tick, so engine code that reads it stays
sane. Nothing in Landfall decides anything from `u.pos`.

## Core API (`lf-core.js`)

```
LF.newMission(run, spec, opts)  -> m     the engine's mission, sited: land, pads, units placed, beat 1 begun
LF.attach(m)                    -> rt    rebuild runtime after a load or a copy; LF.rt(m) returns it
LF.step(m, cmds)                         advance one tick; cmds is this tick's list of commands
LF.rt(m) = { set, world, ev, live, down }  set is the TL.DeepSet, always framed at tick m.lf.tick; ev is this
                                         tick's events, cleared each step; live: the land is still moving
LF.ground(m, x, z, yHint)       -> y     height of the floor nearest yHint: K.FLOOR of air over it and of
                                         ground under it, so a body set on it is never inside the land
LF.sight(m, ax, ay, az, bx, by, bz) -> bool   a clear line over the land
LF.dist(a, b), LF.near(m, x, z, r, filter) -> units, LF.unit(m, uid)
LF.emit(m, ev)                           add an event for the view, HUD and sound
LF.castLand(m, { cast, x, z, y, r, p, dx, dy, dz, mat })   the only way to change land. Landfall's axes in;
                                         the TL intent is what is stored in m.lf.casts and cast into the DeepSet;
                                         null for an unknown cast, and once the mission is over
LF.moveBody(m, u, dx, dz, dist, opt)     walk a body over the land with slope tax and the fence, in strides of
                                         K.STRIDE (nothing thinner is stepped through); returns moved
LF.shoveUnit(m, u, dx, dz, spaces, src, opt)  a push or pull over the land (Anchored, riders, gravity rules
                                         inside); opt { pull }; returns the spaces begun
LF.hurt(m, src, tgt, n, opt)             the one door to T.damage (see engine-mission-api.md); it refuses the
                                         dead and the downed, and a blow from a foe that has died
```

More that the core exports, all described in `docs/core.md`: `LF.exec(m, cmd)` (one command now), `LF.lookup` and
`LF.warn` (the guarded registry read), `LF.gap`, `LF.units`, `LF.standing`, `LF.unmoved`, `LF.eye`, `LF.sees`,
`LF.onHazard`, `LF.sheltered`, `LF.dashBody`, `LF.place`, `LF.zone` / `LF.zoneOf` / `LF.inZone`, `LF.field` /
`LF.inField` / `LF.springField`, `LF.reveal`, `LF.objectiveOf`, `LF.policyOf`, `LF.foesRoundEnd`, `LF.wreck`,
`LF.drain`, `LF.flanked`, `LF.V`, `LF.own`, and `LF.STRICT` (set it true and a verb that throws is not caught).

A tick, in order: (1) apply commands; (2) bodies move (pilots by wish velocity, foes by their plan, vehicles);
(3) proximity rules (Fields "on enter", then `objective.tick` for sightings and docks); then `tick` and `bt`
count up; (4) if `bt` reached `PLANT_AT`, plant; (5) if `bt` reached `beatTicks`: downbeat (foes resolve, then
the round end in the engine's order), then, unless the mission is over, the next beat start (spawns, intents,
each pilot's track slide, Engines and dice); (6) `objective.check`, then `T.checkEnd`; (7) the zones of foes
that no longer live go dead, and while the land is still moving (`tick <= landUntil`), the DeepSet is framed at
the new tick and every body is set back on it, so that between steps the land is always the land of tick
`m.lf.tick`, as it is after `LF.attach`.
`m.over`, `m.won`, `m.lost` are the engine's own flags; a mission won and lost on the same tick is won
(`m.lost` false, one `win` event). Once it is over nothing moves: no step, no command, no cast.
`docs/core.md` has the tick in detail.

### Commands (plain objects; `uid` is the acting pilot)

| `t` | Fields | Does |
|---|---|---|
| `move` | `uid, x, z` | sets the wish velocity (length 0..1); stays until the next `move` |
| `look` | `uid, yaw` | facing |
| `dash` | `uid, x, z` | 1 AP burst along a direction |
| `face` | `uid, card, face: 'P'|'E', tx, tz, ty, target` | play a trait face at a ground point and/or unit uid |
| `basic` | `uid, key, tx, tz, ty, target` | a `T.BASIC` action by its key |
| `gear` | `uid, gear, i, tx, tz, ty, target` | a gear ability (`gear`: its index in `h.gear`, or its id) |
| `interact` | `uid` | start the channel on the nearest usable prop |
| `rally` | `uid, target` | stand a downed ally beside you back up (`target` optional: the nearest) |
| `shape` | `uid, cast, tx, ty, tz, dx, dy, dz` | a Shaper cast by name |
| `board`, `leave` | `uid, vid` | vehicles |
| `drive` | `uid, x, z` | steer the vehicle the pilot drives (the core only hands it to `LF.Vehicles.drive`) |
| `vcard` | `uid, i, tx, tz, ty, target` | a vehicle card (`i`: its index, or its id) |
| `pick` | `uid, el` | the element die for the next roll |
| `channel` | `uid, key, ...` | the dice Channel actions by engine key: `valve`; `asAP` with `idx: [i]` or `[i, j]`; `dump` with `i`; `reroll` with `idx: [...]` (only what a face has granted) |

The four plays (`face`, `basic`, `gear`, `vcard`) also take `ally` (the uid of the ally a flow chooses) and
`choice` (`'push'` or `'pull'`, for a face that asks).

Every command is validated by the sim; a refused command emits `{ t: 'no', uid, why, cmd }` and changes nothing
(whatever was sent: `uid` is a number or `null`, `cmd` a string or `null`).
`LF.can(m, cmd) -> { ok, why }` answers without doing (HUD greying and the autopilot use it). A command whose
file is not loaded (`shape` without `lf-shaper.js`, `board` / `leave` / `drive` without `lf-vehicles.js`) is
refused with `why: 'not built'`.
`LF.aim(m, uid, what, cursor) -> { ok, why, target, ally, x, z, y, reach, zone }` resolves what a click would
hit: `what` is a command (`{ t: 'face', card, face }` ...) and `cursor` is `{ x, z, y, target, ally }`. A ground
point beyond the reach is brought back to the reach; a unit the cursor names (`target`, `ally`) and the play
cannot reach is refused (`'out of reach'`, or `'no such target'`), never swapped for another. With no unit
named, the play takes a unit within its reach, the one nearest the cursor's point first (`docs/core.md`).

### Events (`LF.rt(m).ev`, one tick's worth)

`beat { n }`, `plant`, `downbeat { n }`, `roll { uid, dice, kinds }`, `play { uid, kind, card, face, name, x, y,
z, target }`, `hit { src, tgt, n, kind, x, y, z }`, `miss { src, tgt, x, z }`, `heal { uid, n }`, `state { uid, k,
on }`, `down { uid }`, `up { uid }`, `die { uid }`, `spawn { uid, x, y, z }`, `land { cast, x, y, z, r }`, `prop {
id, state }`, `flood { y, step }`, `wind { dx, dz, moved }`, `say { text, tone }` (one for every line the engine
logs that tick), `no { uid, why, cmd }`, `win`, `lose`; and, added by the core: `shielded { uid, n }`, `dash {
uid, dx, dz }`, `shove { uid, x, z, dx, dz, dist, wind }`, `channel { uid, prop, on, done }`, `trap { uid, x, z }`
(a Field sprang) and `fx { fx }` (an engine event the core has no name for, passed through). The view, HUD and
sound read them; the sim never does.

## Playing things (`lf-play.js`)

One pipeline for a trait face, a basic action, a gear ability and a vehicle card: `LF.aim` resolves the target
flow (`self`, `foe_melee`, `foe_r2`, `foe_los`, `node_move`, `party`, ...) against the cursor; `LF.can` gates it
(in hand, awake, affordable, in reach, allowed from a seat); the engine takes the cost and commits the card;
then each effect of the recipe goes to its verb in the registry. `lf-verbs.js` holds only verbs. The effect's
condition (`ifAdjacent`, `ifAir`, ...) is judged on the land before the verb is called; a verb that is missing
is skipped and noted (`'verb:<name>'`); after each effect `LF.Shaper.mark(ctx, fx)` is called if it exists.

## Registries

```
LF.verb('strike', (ctx, fx) => { ... })
  ctx = { m, src, face, P, E, tx, tz, ty, target, mag(fn) -> number, each(list, fn) }   // src is a hero, or a
                                                                                        // vehicle/gear card's rider
  // target (and ally, last) are units, not uids. ctx also has: card, fk, kind, flow, point, ally, choice, last,
  // met, flag(x), val(fx, key), engine(fx, { as, target, ally }), run(fx)   (docs/core.md)
LF.policy('rush', { choose(m, e) -> intent, plant(m, e), resolve(m, e) })
  intent = the engine's intent shape plus lf: { goalX, goalZ, stop, zone }   // stored on e.intent, plain data
  // optional: steer(m, e), called every tick of the move window to move the goal
  // LF.policy('*', def) is the catch-all for a foe whose own policy is not written (still noted in m.lf.warn)
LF.objective('hold', { setup(m), tick(m), downbeat(m), interact(m, h, prop) -> bool, check(m), hud(m) -> lines })
  // optional: usable(m, h, prop) -> bool, cost(m, h, prop) -> { ap, elt, eln }, down(m, h), reveal(m, x, z, r, by)
LF.vehicleKind('skiff', { canGo(m, v, x, z) -> bool, hover })
LF.screen('map', { enter(app), html(app) -> string, act(app, name, arg) })
```

Each registry call with one argument reads the entry. `LF.lookup(m, 'verb' | 'policy' | 'objective' |
'vehicleKind' | 'screen', name)` is the guarded read the sim uses: the entry, or `null` with `'what:name'` noted
once in `m.lf.warn`.

Hooks the core calls when the file that defines them is loaded, and does without otherwise (`docs/core.md`):
`LF.Play.can / exec / dusk`, `LF.Shaper.can / cast / mark`, `LF.Vehicles.can / board / leave / drive / tick /
wreck`, `LF.Foes.roundEnd`, `LF.Foes.hybrid`.

## Run driver (`lf-run.js`)

`LF.Run` wraps the real run layer per `engine-run-api.md`: `LF.Run.start(opts) -> run`, `LF.Run.phase(run)`,
`LF.Run.choices(run)`, `LF.Run.choose(run, nodeId)`, `LF.Run.beginMission(run) -> m` (via `LF.newMission`),
`LF.Run.endMission(run, m)`, and thin passes for rewards, upgrades, havens, events, the garage and the summary.
It also guarantees a Crossing on the map and offers `LF.Run.skirmish(archetype, tier, squad)` and
`LF.Run.proving(squad)` for the title screen.

## Browser side

`lf-main.js` owns the frame loop: gather input -> commands -> `LF.step` zero or more times (fixed step, slowed
by Focus) -> `LF.View.frame(m, alpha)` -> `LFR` draw -> `LF.Hud.frame(m)`. `lf-view.js` owns the camera and
turns units, props, zones and events into primitives, decals and particles; it keeps its own interpolation
state and never writes to `m`. `lf-hud.js` is DOM over the canvas; `lf-screens.js` is every screen that is
not the mission; both use string templates and one delegated click handler on `data-act` / `data-arg`, as the
tabletop UI does.

`lf-attract.js` flies a camera over one dusk coast behind the menus (same renderer, one world, no units; it
leaves a still frame on a device too slow to animate it, or under reduced motion). `assets/index.js` and the
files beside it are copied from the repository's `assets/` by `tools/build-assets.js` (which
`tools/build-engine.js` runs): each pre-made pilot's painting and scene, each foe kind's painting, four of Cosmic
Shore's tracks and its effects, all Froglet's and licensed for this repository (`assets/README.md`). `LF.ASSETS`
lists what is there and `LF.art` gives a painting's address; anything missing falls back to drawn art and
synthesised sound.

## Checks (`checks/`, run by `node checks/all.js`)

Every check is `*.check.js`, exits non-zero on failure and prints one line per assertion. Nothing in this
folder is named so that the repo's `node --test` would collect it.
