# Tumult: Landfall — design of the action prototype

Status: prototype, proposal. Nothing here is settled design; it is one reading of "Tumult as an action RPG on
deformable land", built to be played and argued with. Working title only.

Landfall is the Tumult run (draft, Tide Map, missions, rewards, havens, events, the Heart) with every mission
played in real time on a 3D land that the squad and its foes reshape. The rules engine under `src/` is loaded
unchanged and still does the dice, the track, costs, damage, foe construction, scaling and the whole run layer.
Only what read the graph board is written again, against positions on the land.

Read with: `engine-run-api.md`, `engine-mission-api.md`, `render-api.md` (verified contracts, same folder).

## 1. The one idea: the round becomes a beat

| Tabletop | Landfall |
|---|---|
| A round | A **beat**: 6 s (setting: 4, 6 or 8). All pilots and all foes share it. |
| Round start: foes choose and show intents; each pilot's track slides, Engines fire, 4 dice roll | **Beat start**: exactly the same calls, for every pilot at once |
| The free hero phase | The beat itself: move, aim and spend in real time |
| The enemy phase | The **downbeat** (beat end): every foe intent resolves, in list order |
| Round end | Straight after: wind, hazards (3 true), Fields, Wounds, holds, the clock, the flood, state timers, boss checks |

Nothing else ticks in seconds. A cooldown of 2 is two beats; a clock of 8 is eight beats; a Spawner emits every
third beat. This keeps every number on every card true, and "deterministic combat, random replenishment" intact.

**Focus.** Holding Q slows the world to 20% speed (free, unlimited in this prototype) so a nine-card kit can be
read and aimed. It is the stand-in for the tabletop's thinking time. Settings can turn it into a full pause.

**A foe's beat.** 0-10%: intent chosen and shown (label over the foe, a line to its target). 10-65%: it moves
(speed n = n spaces over this window). 65%: it **plants**: melee and area intents lock a ground zone (decal
turns solid); from here the zone does not move. 100%: it resolves. Melee, aimed and area blows hit whoever
stands in the zone, pilot or foe. Only `los` shots keep tracking their target to the downbeat, and land blocks
them: no line over the land from muzzle to target, or target beyond range, and the shot misses.

## 2. Scale

One map unit = 100 m (the land engine's map is 0..1 on x and z; heights use the same unit).

| Constant | Value | Meaning |
|---|---|---|
| `SPACE` | 0.08 (8 m) | One tabletop space. Every "n spaces" on a card, foe or rule is n x SPACE |
| `JOG` | 0.5 SPACE/s (4 m/s) | Free movement. Three spaces a beat, where the tabletop paid 1 AP a step |
| `DASH` | 1 AP, 1.25 SPACE in 0.25 s | The paid burst (replaces the Move action's AP cost) |
| `MELEE` | 0.45 SPACE | "Adjacent": touch reach beyond the two bodies' radii |
| `RANGE` | 3.2 SPACE | "In zone": ranged reach, and it needs a clear line over the land |
| `FOG_RANGE` | 2 SPACE | Ranged reach in fog |
| `AREA` | 1 SPACE | An "adjacent to me" area blow |
| Pilot | height 0.018, radius 0.006 | Foes 0.010 (Biter) to 0.08 (the Heart) |

Slopes never block, they tax: walking speed falls from 100% on flat ground to 20% on anything steeper than
about 55 degrees, for pilots and foes alike. A cliff is a delay, not a wall, so no shaped land is a hard
counter and no foe is ever stuck. `climb`, `blink` and `hover` verbs skip the tax.

## 3. The board becomes a site

`T.missionSpec` is called unchanged. Its board (a 4x3, 5x3 or 8x4 graph) is laid on the land as a **site**:

- Each node becomes a **pad** at map position `centre + (col, row) x SPACE` (columns run west to east, the squad
  arrives in the west). The site generator authors the base height grid `H0` itself (a gentle natural land from
  `TL.makeWorld(seed)` blended toward the pads' planned heights), then `TL` builds its bands, so the land is the
  mission, not a backdrop.
- A **height node** is a plateau 3.5 m above its neighbours with steep sides. The Vault's lever drops a real
  ramp (a line of raised ground) instead of setting a flag.
- **Water is the flood.** Pads are given heights that rise 1.2 m for every graph step from the nearest hazard
  node, and the water plane starts just over the hazard pads. Each flood step raises the water 1.2 m, so on
  untouched land a pad floods on exactly the beat its node would have become a hazard. Anything standing below
  the water line at the downbeat takes the hazard's 3 true damage. Height pads sit above the last step. Raising
  ground makes an island for a beat or two; a crater near the shore makes a new pool.
- Other hazard nodes (page hazards, the Tidecaller's) are **scour** discs of radius 0.45 SPACE painted on the
  land: 3 true at the downbeat to anything standing in one, unless the ground there has since been raised 1 m.
- Ground kinds for vehicles (`open`, `rough`, `water`, `gap`) are authored into the land: water pads sit under
  the water plane, gaps are trenches, rough pads are broken ground.
- Play is fenced to the board's box plus 1.5 SPACE. Spawn nodes, starts, objects (beacon, lever, cache, valve,
  crate, dock, mark) stand on their pads.
- **Weather**: wind slides every unheld unit 1 SPACE downwind at the downbeat unless land stands within 1.5
  SPACE upwind of it (a windbreak, natural or raised). Fog caps ranged reach. Light gravity adds a space to
  every shove and pull; heavy gravity adds 1 damage per space.

## 4. What the land is for (the core mechanics)

Every pilot carries the **Shaper**: eight casts, two per element, each paid with one etherion of that element
from the dice bank (Omni pays for any). It competes with Ethereal faces for the same dice. It deals no damage.

| Element | Cast | Shifted cast |
|---|---|---|
| Mass | **Raise**: a mound 3 m across, 2.5 m high (cover, windbreak, island, step) | **Blast**: a crater 4 m across |
| Charge | **Rift**: a trench 12 m long toward the cursor | **Shatter**: breaks an area into rough ground |
| Space | **Bore**: a tunnel 10 m along the aim, through anything | **Shove**: slides the ground and whoever stands on it 1 space |
| Time | **Melt**: smooths and heals the land | **Twist**: gently turns the ground and whoever stands on it |

What that buys, always as position or time, never as a lock:

1. **Cover**: `los` shots need a line over the land. A mound stops them both ways.
2. **Delay**: a crater or trench in a foe's path costs it part of its move; a ramp saves the squad a climb.
3. **Placement**: Shove and Twist move units without touching them (Anchored still holds).
4. **Shelter**: windbreaks; islands in a flood; a bore under a wall.
5. **Access**: ledges, buried crates and far marks can be reached by shaping as well as by the card verbs or
   the mission's own lever, so no mission needs a particular ability.

Card faces leave marks too: an area strike craters, a shove ploughs, a ward banks a low berm. Foes shape the
land the same way: the Brute's Slam craters its aimed spot, the Bulwark's Quake sends a wave, the Warden's
Brace raises a berm, the Heart's Crush tears a pit and its second phase starts the flood.

The land engine keeps the newest 256 marks; older ones heal. That is a rule of the world ("the ground itself
is not permanent"), and the HUD says so the first time it happens.

## 5. Dice, the track and the kit in real time

- At beat start, per pilot, in order: the real track slide, round-start passives, Engines, then the real roll
  of 4 dice (3 plain, 1 element die of the pilot's picked element; T cycles the pick for the next roll).
- The bank shows every banked die. AP is the sum of banked AP faces, as in the engine.
- **Playing a face**: 1-9 arms that card's Physical face, pressing again (or F) flips to its Ethereal face, a
  click plays it at the cursor. Faces with no target play on the key. The engine checks and takes the cost and
  commits the card to the track; Landfall resolves the face's verbs on the land.
- Targets: "foe/ally" picks the unit nearest the cursor within the face's reach; "node/area" takes the ground
  point; "self" takes none. Reach n = n x SPACE; melee = `MELEE`; zone = `RANGE` with a clear line.
- Basic actions keep their tabletop prices: Dash 1 AP, Interact 2 AP (a 1.5 s channel within reach),
  Rally 2 AP, board/leave/drive a vehicle 1 AP each.
- Riders play only vehicle cards and Mounted faces, as at the table.

## 6. Foes

Stats, tiers, hybrid cards, vitality scaling and intent labels come from the engine. Each policy in
`src/engine/ai.js` is ported as the same decision tree over distances instead of edges: adjacent = within
`MELEE`, in zone = within `RANGE` with a clear line, speed n = n x SPACE a beat. Hidden foes cannot be locked
on or shot; contact reveals them. The Heart keeps both phases, its Shield fed by two Spawners, and its
four-beat drown.

## 7. Missions

All nine archetypes, objective shapes, needs, clocks, bonus goals, foe groups and waves are read from the spec.
Holds count beats with a standing pilot within 1 SPACE of the beacon. Interacts are channels. Caches and veiled
marks are sighted within 1 SPACE or by a reveal. Salvage delivers the moment a carrier stands in a dock zone.
Loss: the clock runs out or no pilot stands. A downed pilot is Rallied by an ally within reach for 2 AP, back
at 8 HP.

## 8. Vehicles

The five pocket vehicles with their real seats, speed, hull, grounds and cards. Top speed = `JOG` x the speed
stat. Driving is bought by distance, as at the table: 1 AP buys the vehicle's speed in spaces (speed x `SPACE`),
kept on the vehicle and spent as the driver's move wish steers it; when it runs out, the next movement buys
another stretch if the driver has 1 AP and has not turned automatic buying off, else the vehicle stops
(`docs/vehicles.md`). Hull takes the riders' damage; a wreck sets riders
down. Grounds are traversal masks over the real land: water stops walkers, the Crawler and the Runner; rough
ground stops the Skiff and the Runner; only the Wing crosses gaps (it flies 3 m up); the Diver stays in water.
The Crossing is their mission, with the garage screen before it. The **Proving Ground** on the title screen is
a free-roam land with all five parked, training foes and the Shaper, so a player can walk, drive and dig
without a clock. Every run's map is checked to hold at least one Crossing.

## 9. Squad

One to three pilots from the six pre-mades ("Play now" is the engine's pair). The player flies one; the others
are flown by the same autopilot that plays whole runs headless in the checks. Tab swaps seats.

## 10. Not carried over (yet)

Pets and decoys' finer rules, the pilot workshop and canon notes, online play, the exact forecast of an enemy
round, the simulated players' balance numbers (they measure the turn game), saves across versions.

## 11. Code layout (`prototypes/landfall/game/`)

Plain scripts, global namespace `LF`, no dependencies. Everything under "sim" is DOM-free, deterministic for
a seed, steps at a fixed 30 Hz, never calls `Math.random()`, and runs in Node.

| File | Owns |
|---|---|
| `tumult-engine.js` | generated: the repo's engine, unmodified (`tools/build-engine.js`) |
| `land.js` (`TL`) | the deep-field land engine |
| `render.js` (`LFR`) | the ray-marched renderer: land, water, sky, capsule figures, decals |
| `lf-core.js` | sim: constants, vector helpers, the mission state `m.lf`, the step loop, the beat, movement on the land, commands |
| `lf-site.js` | sim: spec -> land and pads, water steps, scour, weather |
| `lf-verbs.js` | sim: playing a face; one function per engine verb, on the land |
| `lf-foes.js` | sim: intent choice, telegraph zones, resolution, hybrids, the Heart |
| `lf-objectives.js` | sim: the nine archetypes, bonus goals, win and loss |
| `lf-vehicles.js` | sim: the five vehicles |
| `lf-shaper.js` | sim: the eight casts and the marks faces and foes leave |
| `lf-bot.js` | sim: the autopilot |
| `lf-run.js` | sim: the run driver around the real run layer |
| `lf-view.js` | browser: turns sim state into primitives, decals, particles and the camera |
| `lf-hud.js`, `lf-screens.js` | browser: mission HUD; title, map, rewards, haven, event, garage, summary |
| `lf-input.js`, `lf-audio.js`, `lf-main.js` | browser: input to commands, sound (recordings with a synthesised fallback), the frame loop |

## 12. Rulings on what the engine contracts left open

1. **Dice between beats** stay as at the table: banked dice stay banked, pool + banked = 15, and a pilot who
   never spends stops rolling. The HUD says when the pool is empty.
2. **Durations and cooldowns are counted in beats**, not from the moment of the cast. A state with one round to
   run ends at the next downbeat; the track slides once at every beat start.
3. **Minted dice** evaporate at the downbeat.
4. **Foe blows**: melee, aimed and area blows land on a place fixed when the foe plants; only `los` shots
   follow their target, and land stops them.
5. **Rally** is instant for 2 AP within touch reach of the downed pilot.
6. **Salvage crates** are carried on the land (`h.lf.carry`), not in the engine's `h.carrying`; delivery is
   standing in a dock zone.
7. **One telegraphed move per foe per beat**, the Heart included.
8. **The mission object** is the one `T.startMission` returns. Its first roll is kept; the intents it chose on
   the graph are thrown away and chosen again on the land.
9. **Event costs** land on the pilot the player flies. **The Heart's "every pilot standing" bonus** is true when
   every pilot of the squad stands. **Saves** use Landfall's own key and share nothing with the tabletop game.
10. **Pets are not fielded.**
