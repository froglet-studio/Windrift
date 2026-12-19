# Landfall — the site

Status: prototype. This describes `game/lf-site.js` as it is checked by `checks/site.check.js`. `DESIGN.md`
section 3 says what a site is for; `ARCHITECTURE.md` says where it lives (`m.lf.site`).

## What a site is

A mission spec's board is a small graph: nodes with a column and a row, walk edges, climb edges. A **site** is
that board laid on the land: one **pad** for each node, at a real position and height, and around the pads a
base height grid that makes the board's facts true of the ground. A height node is a plateau with cliffs. A
hazard that spreads is water that rises over pads in the order the board would have spread it. A gap is a
trench, a water node a pool, a rough node broken ground.

The site itself is small plain data (pads, edges, a few numbers). The land is not stored in it: the 256 x 256
base height grid is worked out again from the site whenever it is asked for, and comes out the same to the
bit. So a saved mission carries its site and gets its land back.

```
const site  = LF.Site.build(spec, { seed });      // spec.seed wins over opts.seed; 1 (and a line in warn) if neither
const world = LF.Site.world(site);                // { seed, H0, bands, water } for new TL.DeepSet(world)
```

`build` reads the board's nodes and edges, `spec.starts`, `spec.spawns`, `spec.hazardSpread`, `spec.place`,
`spec.objective`, `spec.page` and `spec.title`. It never reads an archetype's name: a board made by hand, or a
started mission (which has the same fields), builds the same way. It does not change the spec.

The generator is deterministic for (spec, seed), reads no clock, and draws nothing from the engine's streams:
its only randomness is an integer hash of the site's seed, kept inside the file.

## The functions

| Call                                                    | Gives                                                                                                                                                                                  |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LF.Site.build(spec, opts)`                             | the site (below)                                                                                                                                                                       |
| `LF.Site.world(site)`                                   | `{ seed, H0, bands, water }`: the base grid, its six bands (they sum to `H0`), and the water height at the start (`site.water0`)                                                       |
| `LF.Site.heights(site)`                                 | `H0` alone, a fresh `Float32Array(65536)` (maps and checks)                                                                                                                            |
| `LF.Site.bands(H0)`                                     | the six bands of a grid; `TL.makeBands` if the land engine offers it, else the same sum built on `TL.fft2`                                                                             |
| `LF.Site.padOf(site, nodeId)`                           | the pad, or `null`                                                                                                                                                                     |
| `LF.Site.nearestPad(site, x, z)`                        | the id of the pad a point belongs to: a height pad inside its radius (on its top), else the nearest ground pad, so a body at the foot of a cliff is on the ground                      |
| `LF.Site.kindAt(site, x, z)`                            | `'open'`, `'rough'`, `'water'` or `'gap'`: the ground as authored. The flood is not ground                                                                                             |
| `LF.Site.startPos(site, spec, i)`                       | `{ x, z }` for the i-th pilot: node `starts[i % n]`, pilots who share a node set apart                                                                                                 |
| `LF.Site.spawnPos(site, nodeId, k)`                     | `{ x, z }` for the k-th unit set down on a node: the centre, then a six-sided spiral, 3.2 pilot radii apart, turned by the seed, kept inside the fence                                 |
| `LF.Site.floodStep(site)`                               | raises `waterY` one `FLOOD_STEP` and counts the step; `false`, changing nothing, once `flood.max` steps are taken                                                                      |
| `LF.Site.inFence(site, x, z)`, `clampFence(site, x, z)` | the play box                                                                                                                                                                           |
| `LF.Site.addScour(site, nodeIdOrPoint, y)`              | adds a scour disc in play, on a node or at `{ x, z }`; its height is `y` if given, else the pad's level on a node and the authored ground at a point; `null` for no such node or point |
| `LF.Site.forget(keepNatural)`                           | empties the caches (below)                                                                                                                                                             |
| `LF.Site.TUNE`                                          | the generator's own numbers (below)                                                                                                                                                    |

Heights are read from the land, not from the site: `LF.ground(m, x, z)` in play, or
`TL.bilinear(LF.Site.heights(site), x, z)` in a tool. A pad's `y` is what the land holds at its centre (within
6 cm on every site checked; the check allows 20).

## Every field

```
site = {
  v: 1,
  seed,               // unsigned 32-bit integer; a string seed is hashed to one
  cx, cz,             // map position of the board's centre: 0.5, 0.5
  page, pageName,     // the Atlas page id and name (null when the spec names none or the engine is not loaded)
  title,              // spec.title or null
  ground,             // 'land' | 'sea' | 'air': the page's family; shifts the backdrop 1.5 m up or down
  pads: { [nodeId]: {
    id, label,        // the node's id and its board label ('A1', 'X1', ...)
    x, z,             // cx + (node.x - midX) * SPACE, cz + (node.y - midY) * SPACE
    y,                // height of the pad's ground; for a gap, the trench floor
    r,                // 0.4 * SPACE
    height,           // true: a plateau
    kind,             // 'open' | 'rough' | 'water' | 'gap' (a height pad is always 'open')
    start, spawn,     // a squad start; a node foes arrive on
    hazard,           // the node's own hazard flag
    d,                // flood sites only, ground pads only: the flood step that takes the pad (0 = wet from the start)
    rimY              // gap pads only: the level of the trench's lip
  } },
  edges: [ [a, b] ],  // walk edges between two ground pads
  climbs: [ { a, b,   // ground pad a, height pad b
    from: { x, z, y },// where a ramp would start, on the ground (y is the ground there)
    to: { x, z, y },  // where it would end: on the rim of the plateau's flat top, at the top's height
    len, rise,        // ground run and height of that line
    grade } ],        // rise over run
  gaps: [ { x1, z1, x2, z2, r, rFloor, y1, y2, node } ],   // trenches: a line, half-width at the lip and at the floor
  waterY,             // the water plane now
  water0,             // the water plane at the start (the land is authored against this)
  flood: { step, on, max, base, sources },   // steps taken; whether it runs; steps to the end; the level
                                             // of d 0; the source node ids
  scour: [ { x, z, r, y, node } ],           // r = SCOUR_R; y = the ground there when it was painted
  fence: { x0, z0, x1, z1 },                 // the pads' box plus FENCE, kept 0.04 inside the map
  props: [ { id, kind, node, x, z, y, state } ],   // id is 'kind:node'; a dock also has r (the pad is the dock)
  wind: { dx, dz } | null,                   // +1 or -1 east, from spec.place.wind, when the weather is wind
  fog,                                       // true when the weather is fog
  grav, g,                                   // 'light' | 'normal' | 'heavy', and the page's g
  warn: [ ]                                  // what the generator had to bend, in words
}
```

Fields beyond the ones `ARCHITECTURE.md` lists (`page`, `pageName`, `title`, `ground`, `edges`, `climbs`,
`gaps`, `water0`, `flood.max/base/sources`, `g`, `warn`, and `id`, `label`, `start`, `spawn`, `hazard`, `d`,
`rimY` on a pad) are there so that the land can be authored again from the site alone and so that other files
need not go back to the spec.

**Ramp lines.** Each climb edge records the straight line a raised ramp would follow (`climbs[]`). It runs
from the rim of the plateau's flat top outward, 0.9 `SPACE` past the cliff's foot, and ends sooner on the
first ground pad it comes to, so it never buries a pad beyond its foot. It points straight at the climb's
ground pad when that way is clear. If it is not (the Vault's ledge behind a page's own high ground), the
line is turned 15 degrees at a time to either side until the line and the straight walk from the ground pad
to its foot keep off every other plateau, out of trenches and pools, and inside the fence. Two climbs whose
lines meet the same pad record the same line (the Wreck Flats' deck from C1 and from C3). If no bearing is
clear the straight line is kept and `warn` says so. Laid on the land (`max(ground, line)`), every line on a
site without a flood is walked from its ground pad to the top without a climb: the check measures it.

In play only `waterY`, `flood.step`, `flood.on`, `scour` and the props' `state` change. `seed`, `pads`,
`edges`, `gaps`, `fence`, `water0`, `ground`, `flood.base` and `flood.max` are what the land is authored from:
changing one changes the land.

**Props.** Whatever a node carries as `node.objective` becomes a prop of that kind on that node, its other
fields copied into `state` (a cache keeps `{ real, searched }`, a mark `{ el, veiled }`). What the spec's
objective names and no node carries is added: a hold's beacon, a vault and its lever, a valve, a find's
caches, a salvage's docks. Every spawn node (`node.spawn`, or named in `spec.spawns[].nodes`) gets a
`burrow`. Ids are stable: `beacon:7`, `burrow:12`.

**Scour.** On a site without a spreading hazard every hazard node is a scour disc. On a flood site the hazard
nodes are the flood's sources instead. `spec.scour` or `spec.hazards` (ids, or `{ node }`) add more.

## How the land is authored

`author(site)` fills the grid cell by cell, in this order:

1. **Levels.** Every cell takes the planned level of its nearest ground pad; three box blurs (radius 4 cells)
   turn the steps between pads into joined slopes.
2. **Pads.** Inside 0.62 of a pad's radius the ground is the pad's level exactly, eased out to the blurred
   slope at the pad's edge. (The contract asks for 0.3 m over the inner 60%; the worst measured is 0.13 m.)
3. **Flood rim.** On a flood site, ground further than 5.5 m from the walk graph rises at slope 0.3 to at most
   2.5 flood steps above the last pad, so the board is a basin and the land outside it is the last to drown.
4. **Rolling ground**, taken from the natural land of the seed (`TL.makeWorld(seed)`, a band of it scaled to
   unit strength, then times 0.4 m): only between pads, and not on the straight path between two
   walk-neighbours. On a site with a flood or with water pads it only ever adds, so no hollow lies under a
   water line that means something.
5. **Natural detail**: 2 cm on pads and paths, 5 cm elsewhere, times the natural land's finest part.
6. **Broken ground** in a ring round every rough pad (0.62 to 1.5 of its radius): knobs and hollows 5 cells
   across and up to 0.5 m either way, mostly taking turns.
7. **Plateaux.** Round each height pad the ground is first held one `LEDGE_H` below its top (out to 1.7 radii,
   fading by 2.4), then the top stands up from it: flat to 0.78 of the radius, down to the ground by 1.22. Two
   plateaux that touch join into one massif.
8. **Gaps** are cut straight down: 6 m deep, 0.6 `SPACE` across the floor.
9. **Backdrop.** Past 1 m outside the fence the natural land fades in at full relief (on a flood site, only
   where it is higher).

Pad levels on a site with no flood follow the natural land's broad shape, at most 0.8 m either way, and are
then eased until no two walk-neighbours are joined by a grade over 0.18. The water plane lies 2.2 m under the
lowest pad. On a site with water pads the water plane is at 0.075: water pads lie 1.5 m under it, and pads
beside water stand 0.4 m above it so the bed shelves.

A height pad stands `LEDGE_H` above the highest ground pad it overlooks (a climb edge, or within 3.1 radii),
and on a flood site above the water's last step as well.

## How flood heights are planned

A site has a flood when the spec has `hazardSpread`.

1. **Sources**: every hazard node that is not a height node, plus `hazardSpread.origin`. If there are none,
   the walkable node farthest from the squad's starts.
2. **Step** `d`, the flood step that takes a ground node. A source that is a hazard node has `d = 0`: it
   hurts from the first round at the table, so it stands in water from the start. A source that is not one
   has `d = 1`: it is where a flood yet to come begins (the Heart's `origin`, which the engine never marks
   as a hazard), and it is dry until the first step. Every other node is one more than its lowest walk
   neighbour. Height nodes are neither crossed nor counted. A ground node the walk cannot reach gets
   `dMax + 2`.
3. **Levels**: `pad.y = base + d * FLOOD_STEP`. `base` is 0.05, or lower if `dMax` is so large that the last
   pad would stand above 0.215.
4. **Water**: `water0 = base + 0.3 * FLOOD_STEP`, so the hazard nodes stand in 0.36 m of water from the
   start and nothing else does. A flood with no hazard node (the Heart's, on most pages) shows no water at
   all until its first step.
5. **Steps**: each `floodStep` raises the water one `FLOOD_STEP`. After step k the water is 0.36 m over the
   pads at distance k and 0.84 m under those at k + 1: a pad floods on the step its node would have become a
   hazard, with room for the ground's small detail on either side.
6. `flood.max = dMax + 1`: the step after the last pad goes under. `floodStep` then returns `false`.
7. `flood.on` is `false` when `hazardSpread.dormant` is set (the Heart wakes it in its second phase). Counting
   `hazardSpread.delayed` and the beats between steps belongs to whoever calls `floodStep`. Under the Heart
   the first step after waking takes the origin, the second its neighbours.

What the check holds the land to, at every step k of every flood site: every pad with `d <= k` is under water
over its whole inner 60%, every pad with `d > k` is dry over the same, and at most 5% of the fenced ground on
a still-dry pad's side is under water.

## The numbers (`LF.Site.TUNE`)

Lengths are map units (1 = 100 m) unless marked "of r" (the pad radius, 0.032). The scale constants (`SPACE`,
`PILOT_R`, `SLOPE_FREE`, `SLOPE_MAX`, `LEDGE_H`, `FLOOD_STEP`, `SCOUR_R`, `FENCE`) are read from `LF.K` when
`lf-core.js` is loaded; the file carries the same values for when it is not.

| Name                                  | Value                 | Meaning                                                                                             |
| ------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------- |
| `PAD_R`                               | 0.4                   | pad radius, in `SPACE`                                                                              |
| `CORE`                                | 0.62 of r             | a pad is level out to here                                                                          |
| `TOP`, `FOOT`                         | 0.78, 1.22 of r       | a plateau's flat top ends; its cliff reaches the ground                                             |
| `APRON`, `APRON_END`                  | 1.7, 2.4 of r         | ground round a plateau held a ledge below its top; where that fades out                             |
| `OVERLOOK`                            | 3.1 of r              | a ground pad nearer than this is overlooked by the plateau                                          |
| `BLUR`                                | 4 cells               | box radius, three passes                                                                            |
| `BASE`, `BASE_GAP`                    | 0.07, 0.10            | pad level of a site without a flood; with gaps                                                      |
| `A_PAD`                               | 0.008                 | how far pad levels follow the natural land                                                          |
| `GRADE`                               | 0.18                  | most rise over run planned between walk-neighbours                                                  |
| `WATER_CLEAR`                         | 0.022                 | a dry site's water lies this far under its lowest pad                                               |
| `WATER_LEVEL`, `WATER_DEPTH`, `SHORE` | 0.075, 0.015, 0.004   | the water plane of a site with water pads; a water pad's depth; a shore pad's height over the water |
| `GAP_DEPTH`                           | 0.06                  | trench depth                                                                                        |
| `GAP_FLOOR`, `GAP_TOP`, `GAP_LEN`     | 0.75, 1.06, 0.55 of r | half-width at the floor and the lip; half-length of a lone gap                                      |
| `FLOOD_BASE`, `FLOOD_TOP`             | 0.05, 0.215           | the level of a flood's `d` 0; no planned height above this                                          |
| `RISE_FROM`, `RISE_SLOPE`, `RISE_CAP` | 0.055, 0.3, 2.5 steps | the flood rim                                                                                       |
| `A_ROLL`                              | 0.004                 | rolling ground                                                                                      |
| `D_PAD`, `D_OPEN`                     | 0.0002, 0.0005        | natural detail                                                                                      |
| `ROUGH_A`, `ROUGH_CELL`               | 0.005, 5 cells        | broken ground: height either way, size of a bump                                                    |
| `ROUGH_IN`, `ROUGH_FULL`, `ROUGH_OUT` | 0.62, 1.05, 1.5 of r  | where broken ground starts, is full, ends                                                           |
| `PATH_IN`, `PATH_OUT`                 | 0.3, 0.8 of r         | the strip along a walk edge kept free of rolling ground                                             |
| `BACK_FROM`, `BACK_FULL`              | 0.01, 0.11            | where the backdrop fades in outside the fence                                                       |
| `SLOT`                                | 3.2 pilot radii       | distance between two units set down on one pad                                                      |
| `RAMP_RUN`                            | 0.9 `SPACE`           | how far past the cliff's foot a ramp line starts, if no ground pad is nearer                        |
| `RAMP_MIN`                            | 0.5 `SPACE`           | a ramp line shorter than this is not the first choice (too steep)                                   |
| `RAMP_TURN`                           | 15 degrees            | the step a ramp line is turned by when the straight way is not clear                                |
| `RAMP_CLEAR`                          | 0.25 of r             | a ramp line keeps this far off the foot of any other plateau                                        |
| `RAMP_IN`                             | 0.01                  | a ramp line starts this far inside the fence                                                        |
| `Y_MIN`, `Y_MAX`                      | 0.0005, 0.2495        | every height is kept inside these                                                                   |

## Caches

Three, all of pure functions, none of them state: the natural land of the last eight seeds, the last grid
authored (keyed by everything it is authored from), and each site's pad lists for the queries (kept beside
the `pads` object in a `WeakMap`; the land itself is always authored from the pads as they are).
`LF.Site.forget()` empties the first two; `forget(true)` keeps the natural lands. Nothing changes if they are
emptied at any time, except the time taken: started cold, `build` and `world` together took 0.35 to 0.41 s at
worst over 360 seeded specs in the last three runs of the check (the check fails past 1.5 s).

## Adding a ground kind

A kind is a node's `terrain`. To add one (say `'mud'`):

1. `build`: add it to the list of known kinds (an unknown kind is laid as open ground and noted in `warn`),
   and decide the pad's level if it differs from a plain pad's.
2. `author`: give it a pass of its own, as rough ground has (step 6): an envelope round the pads of that kind,
   and what it does to the height inside. Keep the inner 62% of the pad level unless the kind is the hole
   itself (gap, water), so units set down there stand.
3. `layoutOf`: add a list of those pads if `author` or `kindAt` needs one, and decide whether a walk edge
   ending on one is a path a pilot walks (those are kept free of rolling ground).
4. `kindAt`: say where a vehicle meets it. Trenches are tested first, then water by nearest pad, then rough
   by distance.
5. `checks/site.check.js`: a block that measures the land for it (rough ground is measured against the same
   site with its rough pads made open), and the kind in the list `kindAt` may return.
6. `checks/site-map.js`: a colour for its pads.
7. The vehicles' ground masks (`lf-vehicles.js`) and `DESIGN.md` section 3.

## Adding a prop

If the board already puts it on a node as `node.objective = { kind: 'x', ... }`, nothing is needed: it becomes
`{ id: 'x:<node>', kind: 'x', node, x, z, y, state }` with the other fields in `state`. If only the spec's
objective names it, add a line to the `named` table in `build` (objective kind, the field that holds the node
id or ids, the prop kind). If it is implied by something else on the board, as a burrow is by a spawn node,
call `put(kind, nodeId, state)` beside the burrows. One prop of a kind to a node; a prop that needs a size
(a dock) carries `r`. Then give it a letter in `checks/site-map.js` and whatever `lf-objectives.js` and the
view need to use and draw it.

## The check and the maps

```
node checks/site.check.js            every case (about 3.5 minutes)
node checks/site.check.js --quick    the 18 samples at their own seed and one more, 8 seeded specs an archetype
node checks/site.check.js vault      samples and archetypes whose name holds a word
node checks/site-map.js              an SVG and a PNG of every sample into checks/shots/
node checks/site-map.js pair.vault --seed 7
node checks/site-map.js --engine crossing delta 2     a spec made by the engine: archetype, page, tier
node checks/site-map.js --no-png     SVG only (no browser needed)
```

The check prints one line for each assertion with the number of cases and the worst value seen, lines marked
`info` that are measured but not judged, and exits 1 if anything failed. Its cases: the 18 sample specs with
six seeds each, the four started sample missions, a spec made by the engine for every small Atlas page with
eight archetypes and for both big pages at three tiers, eight of the engine's grid boards, and five boards
made by hand to be awkward, 200 boards made at random (up to 7 by 4, with stray plateaux, pools, trenches,
hazards and objectives anywhere), and then 40 specs for each of the nine archetypes on seeds of the check's
own, on a page or a grid at a random tier, each built cold and timed.

Every site of the check is also given a second look that does not read how the land is made:

- **A walker** with `ARCHITECTURE.md`'s slope tax (full speed to `SLOPE_FREE`, down to `CLIMB` at
  `SLOPE_MAX`), stepping a jogging pilot's stride along every walk edge. No edge between two walkable pads
  may cost more than 2.5 times its flat time or ask for a climb (worst measured 1.15 times, slope 1.13).
- **On foot**: from a start, by walk edges that run through no pool or trench and no water over 0.5 m deep
  at flood step 0, every other start and every lever, valve, cache, crate, dock, mark and beacon is reached.
- **Ramps**: each recorded line ends on its plateau's top, keeps off other plateaux, pools and trenches, and
  starts on the ground in the fence; on a site without a flood, laid on the land it is walked up without a
  climb (worst slope 0.87). For the Vault: the vault prop is on the ledge and every climb edge of the ledge
  has such a line.
- **The Crossing**: every post is reached on foot without entering a water or gap pad; the spec's water, gap
  and rough nodes are pools over 1 m deep, trenches over 5 m deep and rough pads on the land; the sea page
  has a pool and the land page a trench.
- **Saving**: `world()` of a site that went through JSON gives the same `H0` and bands bit for bit, in the
  same process and in a fresh one that loaded only `land.js` and `lf-site.js`.

A map shows the land shaded by height (128 x 128 cells), water in blue, pads as rings (letter-coded props,
start dots), walk edges, climb edges with their ramp lines, scour discs, the fence and the wind. East is
right; z runs down the page, as rows do on the tabletop board. A flood site also gets a `.flood.svg` half-way
through its flood.

## Known limits

- **The grid is 0.39 m.** A cliff cannot be sharper than a cell or two: a plateau's side has a slope of 2.4
  at its gentlest, not a wall, and its top is flat to 0.78 of the radius rather than to its edge.
- **A flood covers more than 5% of the fenced ground early**, read literally: the board is a basin, and the
  ground between and beyond the flooded pads floods with them (up to about three quarters of the fenced area
  at the last step). What is held to 5% is water on a still-dry pad's side.
- **The land outside the board floods with its nearest pad** instead of standing as a wall, up to the rim
  2.5 steps above the last pad.
- **Rough pads are level in the middle.** The broken ground is the ring from 0.62 to 1.5 of the radius; the
  inner 60% stays within 0.3 m so units stand and props sit. `kindAt` says `'rough'` over both.
- **Shore pads stand 0.4 m over the water**, not 2 m: the 2 m rule holds only on sites with no water pads and
  no flood.
- **Water at the board's edge is open to the fence**: a water pad's share of the ground is water out to the
  fence, with no bank drawn against the backdrop.
- **Gaps on a site with water hold water** (their floor is under the water plane).
- **Two plateaux closer than their feet** join into one massif with a notch between them; the cliff test has
  no bearing to measure there.
- **A ramp line is at most 0.9 `SPACE` of ground run** from the plateau's foot. On a long climb edge it does
  not reach the ground pad: the pilot walks the open ground to its foot. It is one straight line.
- **A ramp line on a flood site is steep.** There a plateau stands above the water's last step, up to 11 m
  over the pads below, and a straight line from the next pad has a grade of up to 2.1, past `SLOPE_MAX`. No
  mission raises a ramp on a flood site (the Vault has no flood); `climbs[].grade` says what a line would be.
- **More than seven units set down on one plateau or in one gap** stand off it: `spawnPos` keeps units 3.2
  pilot radii apart, and the eighth place is past the flat top (or the trench floor).
- **Short edges are steeper.** Where a page puts two nodes 0.75 of a space apart the ground between them
  reaches a grade of 0.62 over a 2 m stretch: walkable, taxed.
- **A flood on a page with water or gap nodes** (no page in the Atlas has one) only promises that the pads a
  pilot can walk flood in order.
- **A board wider than the map** is squeezed inside it, with a line in `warn`. Eleven columns is the most
  that fits.
- **A flood whose last pad has a `d` of 16 or more** (13 on a board with a plateau) runs out of height: the
  last pads and the plateaux are squeezed under 0.25, with a line in `warn`.
- **Map z follows the board's rows**, top row at low z. `ARCHITECTURE.md` calls z north; the maps draw z
  downward so they match the tabletop board. Whichever the view decides, the sim is consistent.
