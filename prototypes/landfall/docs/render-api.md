# Landfall renderer and land: the API as built

Two files in `game/`, loaded in this order by `<script src>`; both also load in Node.

| File | Global | What it is |
|---|---|---|
| `land.js` | `TL` | the deep-field land engine (Landforge's `core.js` with five small changes, listed at the end) |
| `render.js` | `LFR` | one ray-marched scene: land, water, sky, primitives, decals, sprites. Needs `TL` loaded first |

`render-demo.html` (+ `render-demo.js`) shows all of it. `checks/land.check.js` (Node) and `checks/render-shot.js`
(a real browser on a software GPU) check it; what each proves is in the last section.

**Everything below marked *verified* was read in the code and run. The rest is marked *unverified* with the reason.
No real GPU was available: every picture and every frame time here comes from SwiftShader, a CPU renderer.**

## Coordinates

MAP coordinates everywhere, in the renderer and in the camera: **x east 0..1, y height, z north 0..1**. One unit is
the map's width, 100 m. Untouched land is 0..0.25 high; bedrock is at -0.02.

- Looking north (+z), east (+x) is on the right of the screen (*verified*, `land.check.js`).
- A yaw of 0 faces +x and grows toward +z. The same convention for the camera and for `LFR.figure`.
- Screen points are `x` from the left edge and `y` from the **top**, both 0..1.
- The trap inherited from Landforge: a cast item `{ x, y, h }` uses `y` for the north axis and `h` for height;
  `field(px, py, pz)`, `groundY(x, z)`, the renderer and the camera all use y for height. A land hit from
  `set.pick()` is `{ x, h, y }` and goes to the renderer as `[hit.x, hit.h, hit.y]`.
- Landforge's renderer was centred on the map (x - 0.5, z - 0.5). This one is not: sprites and the camera are in map
  coordinates like everything else.

## Use

```js
const R = LFR.Renderer(canvas);              // null without WebGL 2
const world = TL.makeWorld(seed), set = new TL.DeepSet(world);
R.setWorld(world);                           // once per world

// each frame
R.resize();
if (set.frame(now) || !set.packed) { set.pack(); R.setLand(set); }
const cam = LFR.followCam([px, py + 0.014, pz], yaw, pitch, dist, set, canvas.width / canvas.height, 0.9, water);
const ok = R.draw({ cam, time: now, water, look, prims, nPrims, decals, particles, nParticles, scale, shadows });
```

## `LFR.Renderer(canvas, opts)`

Returns `null` when the canvas has no WebGL 2 context (*verified* with a canvas whose `getContext` returns null).
Throws an `Error` whose message starts `shader compile:` or `shader link:` if the GPU rejects a shader (*unverified*:
the shaders have only ever compiled). `opts` is optional:

| Option | Default | Meaning |
|---|---|---|
| `steps` | 200 | most steps a ray takes through the land (16..400). Fewer is cheaper in the worst case and shows false ground sooner |
| `half` | false | force 16-bit height maps even where 32-bit ones can be filtered (for testing that path) |

The object it returns:

| Member | |
|---|---|
| `setWorld(world)` | uploads the six octave maps and the ring-wave table. Once per world. `draw` returns false until it has been called |
| `setLand(set)` | uploads `set.data` and `set.tiles`. Call after every `set.pack()`. Before the first call the land is the untouched world |
| `draw(o)` | one frame; see below. Returns **false** when it could not draw: no world yet, no `o.cam`, a lost context, or a buffer the device cannot make (*verified* for the first two; the others read from code) |
| `resize()` | sets the canvas's pixel size to its CSS size times `devicePixelRatio` (2 at most) |
| `gpuName()` | the GPU's name as the browser reports it |
| `finish()` | reads one pixel back, which waits for the GPU. Only for timing a frame honestly |
| `readPixels()` | the canvas just drawn as `Uint8Array` RGBA, bottom row first. Call straight after `draw`, in the same task |
| `floatLinear` | true when the height maps are 32-bit (the device has `OES_texture_float_linear`), false for 16-bit |
| `steps`, `gl`, `MAX_PRIMS`, `MAX_DECALS`, `MAX_PARTICLES` | as built |

### `R.draw({ cam, time, water, look, prims, nPrims, decals, particles, nParticles, scale, shadows })`

| Field | Type | Meaning |
|---|---|---|
| `cam` | camera | from `followCam` or `lookCam`; needs `eye, f, r, u, tanf, aspect`, and `vp` if there are sprites |
| `time` | seconds | drives water ripples, decal pulses and chevrons. Wrapped at 3600 s inside (one small jump an hour) |
| `water` | height | the water plane, any value any frame. Leave out (or null) for no water |
| `look` | object | colours of sky, sun, fog, land and water; see Looks. Leave out for dusk |
| `prims`, `nPrims` | `Float32Array`, count | spheres and capsules, 12 floats each, 96 at most (more are not drawn) |
| `decals` | array of objects | ground marks, 32 at most (more are not drawn). **An array of plain objects, not a typed array** |
| `particles`, `nParticles` | `Float32Array`, count | additive point sprites, 8 floats each, 2048 at most |
| `scale` | 0.1..2, default 1 | the scene is drawn into a buffer of canvas size times this, then stretched over the canvas. The game adapts it |
| `shadows` | default true | false skips the land's marched shadow. Primitives' own shadows are analytic and always drawn |
| `debug` | default false | no picture: each pixel is the distance to the land along its ray, for the parity check |

The canvas's aspect is not read: pass `canvas.width / canvas.height` to the camera.

### Primitives

`Float32Array`, 12 floats each: `ax, ay, az, radius, bx, by, bz, kind, r, g, b, flags`.

- `kind` 0 is a sphere at a (b is ignored); 1 is a capsule from a to b.
- `flags`: 0..1 is how much the colour glows unlit; add 2 for a **ghost**, drawn on every other pixel (a Hidden
  unit). A ghost casts no shadow.
- Colours are display values, about 0..1.
- Each primitive is lit by the sun and sky, takes the land's shadow and the other primitives' shadows, darkens where
  it meets the ground, shadows the land softly and shades the ground it stands on even in the shade.

Helpers that write one primitive and return the next free number (they write nothing and return `i` when the array
is full; *verified*):

```js
i = LFR.sphere(out, i, x, y, z, radius, [r, g, b], flags);
i = LFR.capsule(out, i, ax, ay, az, bx, by, bz, radius, [r, g, b], flags);
i = LFR.figure(out, i, [x, y, z], yaw, scale, [r, g, b], pose);     // 8 primitives (LFR.FIGURE_PRIMS)
```

`LFR.figure(out, offset, pos, yaw, scale, colour, pose)` is a pilot: torso, head, two arms, two thighs, two shins.
`offset` is a primitive number, not a float index. `pos` is the ground under the feet; the lowest foot rests exactly
on `pos[1]` in any pose (*verified* over 60 poses). `scale` is the standing height (a pilot is 0.018). `pose` is
optional: `{ phase, stride, lean, crouch, armUp, flags, head }`: `phase` in radians (2 pi is one step of both legs),
`stride` 0 standing to 1 running, `lean` radians forward, `crouch` 0..1, `armUp` 0..1 raises the right arm,
`flags` is added to all eight, `head` is a colour for the head. For a jog at speed v, `phase = 2 pi * distance / 0.026`
looked right in the demo.

### Decals

Flat marks painted on whatever land (or water) is under them, projected straight down. Not painted on primitives.

```js
{ type, x, z, x2, z2, r, w, t, col: [r, g, b], a, pulse, y, h }
```

| `type` (`LFR.DECAL`) | Uses | Drawn as |
|---|---|---|
| `RING` 0 | `x, z, r, w` | a circle line of radius r, w wide |
| `DISC` 1 | `x, z, r, w` | a filled disc with a brighter edge |
| `FILL` 2 | `x, z, r, w, t` | the ring, a faint disc, and a solid disc of radius `r * t` growing from the centre (t 0..1) |
| `BAND` 3 | `x, z, x2, z2, w` | a straight strip w wide between the two points, square ends, outlined |
| `ARROW` 4 | `x, z, x2, z2, w` | a shaft and a head at (x2, z2); the head is 1.5 w long |
| `CHEVRON` 5 | `x, z, x2, z2, w` | a strip of chevrons marching toward (x2, z2) |

`col` defaults to white, `a` (strength, 0..1) to 0.8, `w` to 0.004, `t` to 1. `pulse: true` makes it throb (about
once a second). `y` and `h`, optional, keep a decal to one level: it fades out between `h` and `1.6 h` above or
below height `y`, so a mark in a tunnel does not also paint the hill above it (*unverified*: the code path ran in no
picture). Later decals paint over earlier ones.

### Sprites

`Float32Array`, 8 floats each: `x, y, z, size, r, g, b, a`. Additive, round, soft. `size` is the diameter in map
units; on screen it is clamped to 1..256 pixels. Unlike Landforge's, they are hidden behind land and primitives
(*verified*: a sprite 0.02 in front of a hillside showed, one 0.03 behind it did not). The test is coarse, see
Known artefacts.

### Looks

A look is plain data. Anything left out is taken from `LFR.LOOKS.dusk`; `LFR.look({ ... })` returns dusk with
changes. Colours are display values with no gamma step; the sun may exceed 1.

| Key | Dusk | |
|---|---|---|
| `sunDir` | `[-0.62, 0.46, 0.38]` | toward the sun, any length (about 32 degrees up, in the north-west) |
| `sun` | `[1.46, 0.90, 0.54]` | sunlight |
| `ambient` | `[0.31, 0.41, 0.84]` | light from the sky: the colour of shade |
| `skyTop`, `skyMid` | `[0.035, 0.06, 0.17]`, `[0.15, 0.19, 0.40]` | overhead, and a third of the way up |
| `skyHorizon`, `skyGlow` | `[0.50, 0.38, 0.50]`, `[1.05, 0.58, 0.32]` | the horizon away from the sun, and under it |
| `sunSize` | 0.035 | the disc's radius, radians |
| `fog`, `fogDensity`, `fogStart` | `[0.24, 0.26, 0.42]`, 0.55, 0.05 | distance fade: `1 - exp(-(d - fogStart) * fogDensity)`, d in map units |
| `fogSky` | 0.8 | 0 fades to `fog`; 1 fades to the horizon's own colour in that direction |
| `land` | five colours | shore, low, mid, high, peak. The shore band follows the water; the rest go by height (0.25 is peak) |
| `rock` | `[0.53, 0.39, 0.34]` | steep slopes |
| `cutDark`, `cutLight` | | banded rock where the land was cut below its first height |
| `spoil` | | where it was piled above its first height |
| `bed` | | bedrock and the sea floor |
| `waterShallow`, `waterDeep` | | |
| `contour` | 0.3 | strength of the contour lines (every 1.25 m, heavier every 6.25 m). 0 for none |
| `grain` | 1 | strength of the ground's texture |
| `exposure` | 1.08 | |

`LFR.LOOKS.noon` is a second look to show nothing is baked in. For a mission with fog, raise `fogDensity`
(a visibility of 0.16 map units is about `fogDensity` 15) and lower `fogSky`.

## Camera

A camera is `{ eye, f, r, u, tanf, aspect, fov, vp }`: eye and the forward, right and up unit vectors as 3-arrays,
`tanf = tan(fov / 2)`, and `vp`, a `Float32Array(16)` view-projection matrix (near 0.002, far 8) that only the
sprites use.

```js
LFR.followCam(target, yaw, pitch, dist, set, aspect, fov, water)   // -> camera, plus { dist, yaw, pitch }
LFR.lookCam(eye, at, aspect, fov)                                   // -> camera
LFR.project(cam, [x, y, z])                                         // -> { x, y, behind, depth }
LFR.pickRay(cam, sx, sy)                                            // -> { o: [x, y, z], d: [x, y, z] }
```

- `followCam`: a third-person camera behind `target`, looking straight at it. `yaw` is the way it faces, `pitch`
  how far it looks down (radians, negative looks up), `dist` the boom, `fov` the vertical field of view in radians
  (default 0.9). `set` is the `TL.DeepSet` after `set.frame()`, or null for no ground test. `water` is an optional
  **eighth argument added to the brief's signature**: a height the eye stays 0.004 above.
- It never ends up inside the ground (*verified*: 600 cameras over land with a mound and a tunnel, all with
  `field(eye) >= 0.004`). If the wanted eye is in the ground it is lifted straight up; if ground then stands
  between eye and target the boom is shortened and lifted again. The first 0.012 of the boom is not tested, so the
  target may be on the ground. The returned `dist` is the distance actually used. Pass the pilot's chest
  (`y + 0.014`), not its feet.
- It does not smooth. A boom that shortens does so in one frame; the view code should ease `eye` if that jars.
- Cost: 40 to 90 `field()` calls, 5 to 15 microseconds in Node (*measured*).
- `project`: `x` from the left, `y` from the top, 0..1; `behind` is true when the point is behind the eye (x and y
  are then 0.5). `depth` is the distance along the view.
- `pickRay(cam, sx, sy)` takes the same screen units and undoes `project` (*verified* to 1e-15). To aim:
  `set.pick(o[0], o[1], o[2], d[0], d[1], d[2])`. Note `pick` starts 0.05 from the eye and walks at most 6 units.

## What the scene is

Per pixel, in this order (`LFR.GLSL.march`, 360 lines):

1. **Primitives.** The ray is tested against every primitive's bounding sphere, then exactly against those it
   passes. Nearest hit wins. Once a pixel, not once a step.
2. **Land.** The ray walks `scene(p)` from where it enters the box (x, z from -0.55 to 1.55, y up to 0.56) until the
   sign changes, then halves the last step 6 times. It stops early at the primitive, or 0.14 beyond where it enters
   the water. A step is `0.6 f`, never shorter than `max(0.0011, 0.9 pixels at that distance)`, never longer than
   `0.045 + 0.09 t`. Up to 200 steps. **A ray that runs out of steps is ground** where it stopped (unless it is
   still well clear of the land and climbing, when it goes on to the sky): there are no holes.
3. Rays that leave the box downward land on a flat bed at bedrock height, which reaches the horizon.
4. **Shading**: 4-tap normal, 3-tap occlusion, sun with the land's marched shadow (30 steps, 0.8 map units) and the
   primitives' analytic soft shadows, sky fill, a warm fill from the horizon under the sun.
5. **Water**: if the ray crossed the plane first, what is under it is tinted by how far the ray went through, the
   sky is mirrored on it with a Fresnel weight, and a sun glint moves with two layers of ripples.
6. **Decals**, then **distance fade** to the horizon's colour, so far land and far sea meet the sky without a line.
7. Rays that hit nothing are **sky**: a three-stop gradient, bars of cloud, the sun's disc and glow, a few stars.

`scene(p)` **is** `field(p)` inside the map, and `field()` in GLSL is `TL.DeepSet.field` line for line, with its
constants interpolated from `TL` when the file loads. Outside the map, where the simulation's field only repeats
the edge, the renderer draws scenery of its own: the untouched land mirrored outward and lowered with distance
until it is under any sea (0.5 map widths out). Nothing in the simulation is out there.

The store that folded sources would go into (`DeepStore`) is still not drawn, as in Landforge.

## Uniform and texture budget

36 uniform vectors and 6 textures in the scene shader (*verified* by counting, `land.check.js`); WebGL 2 promises
224 and 16. Primitives and decals are **not** uniforms: they go up each frame as one 4 x 128 float texture, which is
why 96 primitives fit on a device with the minimum budget. No extension is required; one is used when present.

| Unit | Sampler | Format | Size | Holds |
|---|---|---|---|---|
| 0, 1 | `u_ba`, `u_bb` | RGBA32F, or RGBA16F without `OES_texture_float_linear` | 256 x 256, linear | the six octave maps |
| 2 | `u_atoms` | RGBA32F | 5 x 256 | the sources, a row each |
| 3 | `u_tiles` | R32F | 40 x 256 | for each map tile, its sources, newest first |
| 4 | `u_wtab` | R32F or R16F | 136 x 103, linear | the ring-wave table |
| 5 | `u_obj` | RGBA32F | 4 x 128 | rows 0..95 primitives (bounding sphere, a + radius, b + kind, colour + flags); rows 96..127 decals |
| 7 | | RGBA8 | canvas x scale, linear | the scene; alpha is the ray's length, for the sprites |

Uniforms: the camera (4 vec3, `u_tanf`, `u_aspect`, `u_res`, `u_px`), `u_water`, `u_time`, `u_shadow`, `u_debug`,
two counts, and the look (20 vec3, 2 vec4).

## Cost model

Frame time is, roughly, **pixels in the buffer x `field()` calls a pixel x sources on the tiles the ray crosses**.

- **Pixels.** Everything is per pixel of the scaled buffer. `scale` 0.5 is a quarter of the work. This is the lever
  the game should pull first; the demo's loop does (three frames over 30 ms: scale x 0.86, floor 0.3; a frame under
  19 ms: x 1.03; shadows off below 0.4).
- **`field()` calls a pixel.** March: one a step, and a step is short when the ray is near the ground, so a low
  camera looking along the land is the expensive view and a camera looking down is the cheap one. Then 6 to
  refine, 4 for the normal, 3 for occlusion, up to 30 for the land's shadow (only on pixels facing the sun and not
  already shaded by a primitive), 1 on a primitive. Sky pixels cost only the march to the top of the box.
- **Sources.** Each `field()` call walks its map tile's list (up to 40) at 2 to 5 texel fetches a source in reach,
  then 2 filtered fetches. A fight that piles sources on one tile slows every ray crossing that tile.
- **Primitives.** Each pixel tests every primitive's bounding sphere once for the hit and once for shadow: about
  2 x `nPrims` cheap tests, plus exact tests for the few it passes. Empty slots cost nothing (the loops stop at
  `nPrims`). Decals: `decals.length` cheap tests on land pixels.
- **Water** is nearly free and saves work: a ray stops 0.14 past the surface.
- **CPU a frame**: `set.frame()` and, while any source is live, `set.pack()` (0.37 ms at 54 sources in Node) and a
  61 KB upload in `setLand`; an 8 KB upload for primitives and decals; nothing else.

Measured on SwiftShader (a CPU; 480 x 270, scale 1, the demo's 62 primitives and 7 decals). **Read these as ratios
only**; they say nothing about a real GPU, and they wander by 20% between runs on this shared machine.

| Frame | ms |
|---|---|
| low camera, toward the horizon (2 sources) | 227 to 290 |
| middle orbit (5 sources) | 303 to 350 |
| high camera (7 sources) | 227 to 277 |
| middle orbit, no primitives | 263 |
| middle orbit, no primitives, `shadows: false` | 232 |
| high camera, no primitives, `shadows: false` | 124 |
| middle orbit at `scale` 0.5 | 113 |
| middle orbit, every list full (96 primitives, 32 decals, 2048 sprites) | 364 |

The live loop on SwiftShader settled at scale 0.37 (177 x 100) and 28 ms a frame.

*Unverified*, and the first thing to measure on real hardware: the frame time on any GPU, and the **time to compile
the scene shader**. `field()` is written once but called from 10 places, so a compiler that inlines sees 10 to 20
copies of a 40-turn loop. On SwiftShader the page was drawing 6 s after load in all (compile, world, two frames). On
Windows the browser translates to HLSL first, which is known to be slow on shaders shaped like this; if it is,
the fix is fewer call sites (drop occlusion, or take the normal from fewer taps), not fewer steps.

Land-side costs (*measured* in Node, untouched land unless said): `groundY` with last tick's height as the hint is
14 to 17 `field()` calls, under 1 microsecond (9 with 54 sources walking the whole list, 6 with `set.useIndex`);
`topY` or `groundY` with no hint is 80 calls; a hint 0.05 too high (a fall) is 63; `normal` is 4.

## Known artefacts

- **Ghosts** are a one-pixel checkerboard. At `scale` 1 it reads as a fine mesh; below 1 the stretch blurs it into
  true see-through. A ghost has no shadow.
- **Any hollow below the water plane looks flooded**, inland too (a crater on the demo's hilltop becomes a pond).
  Nothing physical happens; inherited from Landforge.
- **Decals are projected straight down**: on a steep face a ring's line gets as wide as the face is tall, and
  without `y` / `h` a decal paints every level under it. They are not drawn on primitives.
- **Water mirrors only the sky**: no land or figures in it. With the eye below the plane the water is not drawn at
  all (`followCam`'s `water` argument keeps the eye above it).
- **The map's edge**: the scenery beyond it is the land mirrored, so shapes at the edge are symmetric, and a crater
  cut by the edge is blended away over 0.04. Keep the fight away from the edge and nobody will look.
- **Sprites hide coarsely.** The ray length is kept in 8 bits on a log scale: a sprite is fully hidden once it is
  about `0.0015 * (1 + 64 d)` behind a surface at distance d (0.03 at d = 0.3) and half-hidden at two thirds of
  that. Sprites inside a figure's outline can show through its far side.
- **Contour lines** can read as creases close to the camera. They are a look setting (`contour: 0`).
- **The land is a 256 x 256 grid** (0.39 m a cell, a fifth of a pilot's height): close up, gentle ground shows
  faint facets in its shading. The grain texture hides most of it.
- **The land's shadow reaches 0.8 map units** and is taken in up to 30 steps: a peak farther than that from the
  ground it should shade does not, and thin walls can leak a little light.
- **Thin things far away**: nothing thinner than a pixel is promised, and Landforge's warning stands: stacked
  strong twists wind ground into sheets thinner than the smallest step (0.0011).
- **More than 40 sources on one map tile**: the shader drops the oldest there while `DeepSet.field` still counts
  them, so drawn and walked land disagree (`set.crowded` counts such tiles after `pack()`). Inherited.
- **16-bit height maps** (devices without `OES_texture_float_linear`): heights are rounded to about 0.0001, a
  centimetre. The picture at `?half=1` looked the same as the 32-bit one; figures can stand a centimetre off.
- **A camera inside the ground** (not through `followCam`) sees flat dark ground, not a hole.
- With very few `steps` (say 24) rays that run out become ground in mid-air: a wall where the horizon should be.
  At 200 none of the test views showed it.
- `time` wraps at 3600 s: ripples and pulses jump once an hour.
- The picture has no anti-aliasing of its own. Edges are as sharp as the buffer; `scale` above 1 supersamples.

## Adding a primitive kind

All in `render.js`:

1. Pick the next `kind` number (2). Decide what its 12 floats mean; `radius` should stay a size, so the bounding
   sphere and the shadows have something to use.
2. In `draw`, where the rows are packed: compute a bounding sphere for the new kind into `obj[k .. k + 3]`
   (centre, radius). This is the only place the CPU looks at kinds.
3. In the shader's primitive loop in `main` (step 1), add the exact ray test beside `sphI` / `capI`:
   `float t = B.w < 0.5 ? sphI(...) : B.w < 1.5 ? capI(...) : boxI(...)`. It gets the ray's origin moved up close
   (`r2`), and must return a distance from there, negative for a miss.
4. Where a hit primitive is shaded (`kind == 2` in `main`), give its normal.
5. In `primShade`, give its shadow and contact shade. For a rough shape the capsule's code on its long axis is
   usually enough.
6. Add a helper beside `LFR.sphere` and `LFR.capsule`, a line in the demo, and look at it.

A primitive that needs more than 12 floats needs a wider texture: change `OBJ_W`, the packing, and every
`texelFetch(u_obj, ivec2(n, i), 0)`.

## Adding a decal type

1. Add a name to `DECAL` (next number 6).
2. In `decals()` in the shader: types 0 to 2 are round and work from `d = length(q)`; types 3 and up work from
   `u` (along the segment, 0..L) and `v` (across it). Add a branch that sets `m`, the cover 0..1, and soften its
   edges with `aa` (the width of a pixel there), as the others do. Widen the early `continue` if the shape is
   bigger than the strip.
3. If it needs a number the object does not carry, add a field in `draw` where decals are packed: slot `[k + 15]`
   is spare.
4. Add it to the demo's `decals` list and look at it.

## `land.js`: what changed from Landforge's `core.js`

A diff of the two files shows exactly this and nothing else.

1. **`R_MIN` is 0.012** (was 0.03). The cast is still 13 bytes; the radius byte covers 0.012..0.2 in steps of
   0.00074. A radius of 0.012 round-trips exactly; any other comes back within 0.00037 (*verified*).
   The smallest blast (r 0.012, p 1) lowers flat ground by 0.011, about a pilot's knee (*verified*).
2. **New exports**: `TL.encodeIntent3`, `TL.decodeIntent3`, `TL.H_LO` (-0.1), `TL.H_SPAN` (0.6), `TL.CARVE` (2.184).
3. **`DeepSet.prototype.topY(x, z)`**: the highest ground above a map point; `BED` if there is none.
4. **`DeepSet.prototype.groundY(x, z, yHint)`**: the height of the ground surface (air above, ground below) nearest
   to `yHint`. It looks up and down from the hint in steps of 0.002 for the nearest crossing and bisects it (12
   times: to a hundredth of a millimetre). Without a hint (undefined, null or NaN) it is `topY`. On untouched land
   it equals `TL.bilinear(world.H0, x, z)` to 3e-7 (*verified* at 200 points, with and without hints up to 0.1
   off). In a tunnel under a hill, the hint keeps a walker on the tunnel floor (0.099) where no hint gives the
   hilltop (0.163) (*verified*). A layer thinner than 0.002 can be stepped over. Outside the map it reads the edge.
5. **`DeepSet.prototype.normal(x, y, z)`**: `[nx, ny, nz]`, the unit gradient of the field from four taps 0.0011
   apart, pointing into the air. Exactly `[0, 1, 0]` where the gradient is zero (more than 0.02 deep in untouched
   ground the field is a constant). Unit length to 2e-16 (*verified* at 300 points).

All three read `field()`, so call `set.frame(now)` first, as for `field()` itself. They draw no random numbers and
change nothing.

## What the checks prove

`node prototypes/landfall/checks/land.check.js` (0.3 s, 49 lines): the land additions above; the 13-byte cast; that
the GLSL text holds `DOG_FADE`, `K_IN`, `BED`, `DEEP_K` and `TS` **as interpolated from `TL`** (it loads `render.js`
a second time beside a `TL` with other numbers and sees the text follow); the uniform count; `followCam`,
`project`, `pickRay` and the `vp` matrix; `figure`, `sphere`, `capsule`; no `Math.random`.

`node prototypes/landfall/checks/render-shot.js` (about 40 s; Playwright, Chromium on SwiftShader):

- **Parity, which the Node check cannot do.** It draws land holding all nine spells in `debug` mode, reads back how
  far each pixel's ray went, and asks `DeepSet.field` about that point. Over 50,000 pixels, at three times (rings
  alive, mid-settle, settled) and from two cameras, the shader's surface is where `field()` is zero to a median of
  6e-8 and a worst of 1.4e-5 map units (1.4 mm). Breaking any one of the five constants on purpose made it fail.
- Three stills of the demo (low behind the pilot, a middle orbit, high) at 480 x 270: no console error, no shader
  error, no pixel left undrawn, PNGs in `checks/shots/`, frame time printed.
- The live loop runs and shows its frame time.

`LF_SHOT_SIZE=960x540` renders the stills larger; `node checks/render-shot.js "still=5&pitch=0.02&dist=0.05" name`
renders one more with any demo query. The demo's query is listed in `render-demo.html`.

Looked at by eye in those pictures and found true: the land is lit and coloured, sky fills every miss, the pilot
and creatures stand on the ground and cast shadows, decals lie on the land, and four cameras 0.05 to 0.07 from the
pilot at pitches from -0.05 to 0.03 showed no holes and no banding at the horizon.
