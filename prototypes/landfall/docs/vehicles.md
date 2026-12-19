# Landfall: the five pocket vehicles

`game/lf-vehicles.js` (global `LF.Vehicles`, and the five entries of `LF.vehicleKind`). Checked by
`checks/vehicles.check.js` (`node checks/vehicles.check.js`, about 20 s; `--only data,salt,wind,delta,shaped,proving,way,wrecks,determinism,refusals`
runs some of its sections).

Everything a vehicle is comes from the engine's own data: `T.VEHICLES` (seats, speed, hull, ground, rider state,
cards), `T.TERRAIN` (the four ground kinds and which a walker crosses), `T.VEHICLE_AP` (1), `T.isMountedFace`.
No tabletop number is repeated or changed here.

| | seats | speed | hull | ground | rider state | cards (seat, AP) |
|---|---|---|---|---|---|---|
| Skiff | 2 | 3 | 6 | open, water | | Swivel Gun (any, 2), Wake (driver, 1) |
| Wing | 1 | 3 | 4 | open, rough, water, gap | Hover | Stoop (driver, 2), Spotter (any, 1) |
| Crawler | 3 | 2 | 10 | open, rough | HazardImmune | Long Gun (any, 3), Plough (driver, 2) |
| Diver | 2 | 4 | 6 | water | | Torpedo (any, 2), Submerge (driver, 1) |
| Runner | 1 | 4 | 4 | open | | Ram (driver, 2), Swerve (driver, 1) |

## The rules, as a player would say them

- **Getting in and out** costs 1 AP each. To get in you stand within touch reach of the hull (`K.MELEE` between
  the two bodies, and no more than a step, `K.STEP_Y`, above or below its deck), it has a free seat, and you are
  not Anchored. To get out there must be ground beside it that a pilot can stand on, within the same reach and
  step; you are not Anchored. The first one in drives. When the driver gets out, the next rider in squad order
  has the controls (and does not inherit a direction). An empty vehicle is parked.
- **Driving is bought by distance.** 1 AP buys the vehicle's speed in spaces (`speed x K.SPACE`: a Runner or a
  Diver 32 m, a Skiff or a Wing 24 m, a Crawler 16 m). The driver's move wish steers; the vehicle goes at
  `K.JOG x speed` along it and spends the distance as it goes. Steering, turning and stopping are free, and
  distance not yet driven is kept on the vehicle. When the distance runs out, the next movement buys another
  stretch if the driver has 1 AP and has not turned automatic buying off; otherwise the vehicle stops and says
  why. Nothing is bought while the way is shut (a driver who steers into a wall is not charged).
- **An Anchored rider holds the vehicle still**, and cannot get out; it still plays cards.
- **From a seat** a rider plays the vehicle's two cards and the Mounted faces of its own kit, and nothing else:
  no walking, Dash, basic action, gear, Interact, Rally or Shaper. A vehicle card is played once a beat per
  vehicle, from the seat it names (`driver` or `any`), at P 0 / E 0, paid from the dice of the rider who plays it.
- **Riders are not pushed or pulled**, and carry the vehicle's state for as long as they ride (Hover in a Wing,
  HazardImmune in a Crawler).
- **The hull takes the riders' damage**, after their Shields. A hazard burns a vehicle once a beat however many
  ride it (not a Wing or a Crawler). Nothing repairs a hull.
- **At hull 0 the vehicle is a wreck** for the rest of the mission. It stays where it is; its riders are set
  down beside it on ground they can stand on, or on the nearest there is. A wreck is never boarded or driven
  again, and is not in anyone's way.
- **Ground.** Each vehicle crosses the grounds of its row above and stops at the edge of any other. It is never
  moved, harmed or destroyed by the land. If the land under it changes into something it cannot cross, it
  stays where it is and cannot drive until it can; its pilot can always get out.
- **Nothing needs a vehicle.** A pilot on foot, or whose vehicle is wrecked, plays on. A vehicle that has no
  ground of its own on a site is not brought (a Diver on the salt flat).

## Ground: what the land is now

One answer for a place, whoever asks, measured on the land of this tick, so shaping changes it:
`LF.Vehicles.kindAt(m, x, z, yHint?)` returns `'water' | 'gap' | 'rough' | 'open'` (the keys of `T.TERRAIN`).

1. **water**: the water plane stands more than wading depth (`K.WADE_Y`, 0.5 m) over the ground.
2. Otherwise the *surface* (the ground, or shallow water over it) is sampled across the vehicle's length
   (`K.VEHICLE_LEN`, 2 m, the same for every vehicle): at 0.5 m and 1 m either side of the place, east-west and
   north-south.
   **gap**: over any of those half-metre steps the surface drops or climbs steeper than `K.SLOPE_MAX` (1.4).
3. **rough**: the site says so there (`LF.Site.kindAt`), or the ground is broken: the place stands more than
   `K.ROUGH_Y` (0.2 m) above or below the straight line between the two samples either side of it, at either
   distance (a bump, a lip, a hollow).
4. **open**: otherwise.

So a slope is not rough however long it is; a crest, a rim or rubble is. Measured on the sites the check uses
(`K.ROUGH_Y` was set from these): the authored open ground of the salt flat and the Proving Ground bends by
about 0.11 to 0.13 m at the 90th percentile and 0.23 m at the 99th, so a few spots of an open pad's edge read
rough; the authored rough rings bend by 0.13 m at the median and are rough because the site says so.

What the Shaper's casts make, as the check found them:

| cast | on open ground | a vehicle meeting it |
|---|---|---|
| Rift (r 2 m; r 3 m at full power) | a gap | only the Wing crosses; the others stop at its edge |
| Blast (r 1.5 m) | a bowl: rough at its rim | Runner and Skiff stop; Crawler and Wing go through |
| Raise (r 1.5 m, and r 3 m at full power) | a mound: rough on its shoulders | Runner and Skiff stop; Crawler and Wing go over |
| Raise in water (r 3 m, full power) | an island of open ground | the Diver stops at it; the Skiff drives up it; the Wing flies over |
| Raise under a parked Diver, then Blast | dry land, then water again | it sits on the new ground, unharmed and unable to drive; it drives again when the water is back |

What the site says is rough stays rough whatever is cast (the reeds grow back, as it were); only broken ground
that a cast made can be smoothed by another cast.

How each vehicle rides (`v.lf.y` is always the ground under it; `v.lf.airY` is how far the hull is above that):

- **Skiff**: on open ground, on the ground; on water, on the water plane.
- **Diver**: `K.DIVE_Y` (0.4 m) under the surface. Submerge hides it (the `hidden` verb).
- **Wing**: with someone in it, `K.WING_Y` (the core's `K.HOVER_Y`, 0.8 m) over the ground or the water,
  rising at once and sinking `K.WING_SINK` a tick, so that it crosses a trench instead of following it down.
  Parked, it settles on what is under it.
- **Crawler**: on the ground, and at full speed on any slope a walker is taxed on.
- **Runner**, and the Skiff ashore: on the ground, taxed on slopes exactly as a walker is
  (full pace up to `K.SLOPE_FREE`, down to `K.CLIMB` of it at `K.SLOPE_MAX`).

A step is refused whole if it would end on ground the vehicle cannot cross; then the part of the wish along
each axis is tried, so a vehicle slides along a shore or a trench instead of sticking to it. It is also refused
if it would bring the hull nearer to a foe, a decoy or another vehicle it would overlap (a vehicle is never
driven through one, and can always back away), or beyond the fence.

## State (all plain data, inside `m`)

The core keeps `v.lf = { x, z, y, yaw, speed }` on every vehicle of `m.vehicles`
(`{ uid, type, owner, pos, hull, driver, used }`), and `h.ride = v.uid` on a rider. This file adds:

| field | what |
|---|---|
| `v.lf.left` | distance bought and not yet driven (map units) |
| `v.lf.airY` | the hull's height over the ground under it (0 for a wreck) |
| `v.lf.why` | why it is not moving though its driver steers: `''`, `'need 1 AP'`, `'out of distance'`, `'Anchored'`, `'cannot cross water'` / `'rough ground'` / `'a gap'` / `'open ground'`, `'stuck on ...'`, `'something is in the way'`, `'the edge of the site'` |
| `h.lf.noAuto` | `1` while that pilot buys distance by hand (absent otherwise) |
| `h.lf.r` | a rider's body has the hull's radius (`LF.BODY[type].r`), so foes close to the hull, not to its middle |
| `h.states[def.ride]` | `{ t: 99, ride: true }`, the engine's own rider state |

A wreck stays in `m.vehicles` with `hull: 0` (the view draws it; the engine's table removes it). `m.stats.wrecks`
counts them. The only thing kept outside `m` is a cache of the ground kind under each vehicle while the land is
still: a pure function of the place, the water and the cast log, which a copy works out again the same.

## Commands

All three go through `LF.exec` / `LF.can`, which hand them to `LF.Vehicles`; a refused command changes nothing
and answers `{ ok: false, why }`.

| command | does | refused with |
|---|---|---|
| `{ t: 'board', uid, vid }` | 1 AP, into the vehicle | `downed`, `resting`, `already inside`, `no such vehicle`, `wrecked`, `stand beside it`, `busy` (mid-Dash or shoved), `Anchored`, `no free seat`, `need 1 AP` |
| `{ t: 'leave', uid, vid?, tx?, tz? }` | 1 AP, out beside it (towards `tx, tz` if given; else its sides before its ends; clean ground before a hazard) | `not inside a vehicle`, `not inside that vehicle`, `downed`, `resting`, `Anchored`, `need 1 AP`, `nowhere to step` |
| `{ t: 'drive', uid, x, z }` | the driver steers: the same wish a `move` sets, length 0 to 1; `0, 0` stops | `not inside a vehicle`, `someone else is driving`, `downed`, `no direction` |
| `{ t: 'drive', uid, buy: true }` (with or without `x, z`) | buys one stretch now, for 1 AP | those, and `resting`, `distance in hand`, `Anchored`, `stuck on ...`, the way's own reason, `need 1 AP` |
| `{ t: 'drive', uid, auto: false }` / `auto: true` | this pilot buys by hand from now on / automatically again | `downed` |

Steering is never refused because of the ground: `lf-input.js` sends a `drive` on every change of the stick,
and a refusal each time would be noise. The vehicle's own tick decides, and says so once: when `v.lf.why`
changes to a reason, the driver gets `{ t: 'no', uid, why, cmd: 'drive' }`.

Events: `{ t: 'board', uid, vid, driver }`, `{ t: 'leave', uid, vid, x, z }`,
`{ t: 'drive', uid, vid, ap, left }` (a stretch was bought), the `no` above, and the engine's
`{ t: 'wreck', vehicle, pos }` through `T.fx`.

## Hooks the core calls

`LF.Vehicles.can(m, cmd)`, `.board`, `.leave`, `.drive`, `.tick(m)` (each tick, after pilots and foes have
moved, before the core sets every rider where its vehicle is), `.wreck(m, v)` (from `LF.hurt` through
`LF.wreck`, when a hull reaches 0). The core already does the rest and this file relies on it: a rider's
damage goes to the hull after Shields, a hazard burns a vehicle once a beat, `v.used` is emptied each beat,
riders are `LF.unmoved`, and Dash, Interact and Rally are refused from a seat. Vehicle cards and Mounted faces
are `lf-play.js`'s (`vcard` and `face` commands); the Shaper refuses a rider itself.

For the HUD, the view and the autopilot: `LF.Vehicles.kindAt(m, x, z)`, `.canGo(m, v, x, z)`, `.of(m, h)`,
`.riders(m, v)`, `.wrecked(v)`, `.size(v)`, `.exitSpot(m, h, c?)` (where this rider would get out, or null),
`.probe(m, uid, x, z)` (what steering that way would do this tick, changing nothing), and `.info(m, v)`
(name, hull, seats, riders, driver, ground, the kind it stands on, `canStand`, `left`, `stretch`, `why`, its
cards with `used`).

`LF.vehicleKind(id)` holds, for each vehicle, `{ id, hover, floats, dives, climbs, canGo(m, v, x, z) }`,
derived from the engine's data alone: a vehicle that takes every ground flies; one that crosses water and does
not fly floats, and dives if water is all it crosses; one made for rough ground that does not fly climbs.

## Where they come from

- **Crossing**: the engine's `startMission` gives each pilot the garage's vehicle and seats the pilot in it
  where it can stand on the pilot's start; where it cannot, it is parked on the nearest ground it can, and
  where the site has none of its ground it is not brought. The core places them.
- **Proving Ground**: all five parked with no owner (`spec.park`), for anyone to board.
- Foes walk. They aim at a rider as at any pilot; a rider's body has the hull's radius, so whatever measures
  reach to a rider measures it to the hull; their blows go through `LF.hurt`, which takes them off the hull.

## Getting out of a vehicle the land has stranded

A rider cannot shape the land (the Shaper refuses a seat), so a vehicle that cannot drive must never hold its
pilot. When the vehicle stands on ground it cannot cross, getting out looks further: first ground within reach
at any height (the pilot climbs out of the rift), then the place beside the hull whatever it is. This is the
only case in which a pilot leaves a vehicle by more than a step. A boat out on open water is not stranded: it
can drive to a shore, and getting out there is refused (`nowhere to step`).

## A wreck's riders

Each is set down on the nearest place that is inside the fence, is ground a walker crosses, is clear of other
bodies, is not a hazard, and is not the floor of one of the site's trenches or pools: rings every
`K.SETDOWN_STEP` (2 m) out to `K.SETDOWN_MAX` (32 m), sixteen bearings a ring; then the nearest pad that will
do; then, if the whole site fails, where the vehicle was. A Skiff sunk in the middle of a channel puts its
riders on the bank; a Wing shot down over a trench puts its rider on the rim.

## Constants (added to `LF.K` only where missing; map units, 1 = 100 m)

| | | |
|---|---|---|
| `VEHICLE_LEN` | 0.02 | the length the ground is measured across |
| `ROUGH_Y` | 0.002 | a bend in the ground deeper than this is rough |
| `DIVE_Y` | 0.004 | how far under the surface a Diver runs |
| `WING_Y` | `K.HOVER_Y` (0.008) | how high a ridden Wing flies |
| `WING_SINK` | 0.0005 | the most height a Wing loses a tick |
| `STEP_Y` | `K.PILOT_H` (0.018) | the most a pilot steps up or down getting in or out |
| `EXIT_GAP` | 0.003 | the nearest a pilot is set down to a hull |
| `SETDOWN_STEP`, `SETDOWN_MAX` | 0.02, 0.32 | the rings a wreck's riders are looked a place in |

Hull bodies in `LF.BODY` (`r`, `h`): skiff 0.012, 0.008; wing 0.008, 0.006; crawler 0.013, 0.02; diver 0.011,
0.006; runner 0.008, 0.008.

## What the check proves, and what it could not

`checks/vehicles.check.js` plays every scene on two missions at once: the mission, and a copy of it made
through JSON (then `LF.attach`) at the start of every stage. After every tick the two must have said the same
events; at the end of every stage they must be the same to the byte. After every tick it also holds: pool +
banked = 15 for every pilot, nothing in `m` that is not plain data, no vehicle step longer than its pace, no
step onto ground outside its mask, no hull mended, no wreck moved, no more riders than seats, a driver whenever
there are riders, every rider exactly where its vehicle is and in its rider state.

Scenes: each vehicle on the sample Crossing on the salt flat (open, rough, trenches; the Diver is not brought),
on a Crossing the engine makes on the Reed Delta (open, reeds, water; the Diver waits on the water), and on
the Proving Ground: board, every ground the site has (drive onto it, or stop at its edge), the price and the
exact length of a stretch, stopping without AP and going on with it, buying by hand, an Anchored rider, no
shove, each refusal from a seat, a face that is not Mounted, a Mounted face played, out and in again, its two
cards, a foe's own bite on the hull, a hazard, the wreck. Then: ground changed by a Rift, a Blast and a Raise
in front of each vehicle and under a parked one; seats filled and the controls passed (the Crawler's three
seats need four pilots, so that is a Crossing of four); a Skiff wrecked in mid-channel and a Wing over a
trench; a foe and a parked vehicle in the way; the salt flat's wind; a scripted Crossing with its foes played twice, and once more through JSON every
37 ticks; refused commands changing nothing; a mission with no vehicles.

Not exercised, because the other half is not built yet (the check prints the list each run):

- **Spotter** (`mark`) and **Submerge** (`hidden`): the verbs are not in `lf-verbs.js` yet. The cards are paid
  for, marked used and refused a second time, and the play pipeline warns `verb:mark` / `verb:hidden`; their
  effect is asserted by the check as soon as the verb exists (a `Marked` foe, a `Hidden` driver, and that
  driving breaks a driver's Hidden as a move does at the table).
- **Mounted faces**: of the faces in the two kits used, only Hurl is made wholly of verbs that are built; it is
  the one played. The others are shown to pass the Mounted test and stop only at `no target`.
- **Foes**: the bite on a hull is a rusher's own (the check sets its hybrid card aside). A shooter's shot and an
  area attack on a full vehicle were not tried.
- **The autopilot** (`lf-bot.js`) does not exist: nothing drives a vehicle by itself. `LF.Vehicles.probe`,
  `.info` and `.exitSpot` are there for it.
- **Gear** from a seat: none of the pilots used carries gear in these missions, so that refusal is the play
  pipeline's own and was not seen here.

## Choices made here (say if any should go the other way)

- **The Wing flies at `K.HOVER_Y` (0.8 m)**, as the task says ("HOVER height"); `DESIGN.md` section 8 says 3 m.
  It is one constant, `K.WING_Y`.
- **Getting out is refused while Anchored**, as the task says. At the table the engine only refuses boarding.
- **A wreck stays** in `m.vehicles` at hull 0; the tabletop engine removes it.
- **Driving breaks Hidden for every rider**, not only the driver (unless it is the kind that moves).
- **Distance already bought stays on the vehicle** when the driver stops, gets out or passes the controls; the
  next driver uses it. Boarding and leaving take no time.
- **A raise or a blast makes rough ground at its rim or shoulders** under this measure, which stops a Runner and
  a Skiff. If shaping should never fence in a Runner, raise `K.ROUGH_Y`.
- **A rider's eye is at the ground under the vehicle**, not at its deck: the core sets a rider's `lf.y` to
  `v.lf.y`, which it resets to the ground whenever the land moves, so `v.lf.y` has to be the ground and the lift
  is in `v.lf.airY`. Line of sight from a Skiff, a Diver or a Wing is that of a walker standing under it.
- **On a flooding site** the water under a floating Skiff is the flood, which the core counts a hazard: the
  hull burns there once a beat (seen in a scratch run on the cascade sample, not part of the check). No
  Crossing floods today; if one should, the boats want an exemption in `LF.onHazard`.
