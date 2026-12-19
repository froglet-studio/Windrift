# The view: what is drawn, the camera, the controls, the loop

The view track is five browser files and one check. None of them writes to the mission: they read it and send
commands.

| File                  | Global                               | What it is                                                                                                                                                                                      |
| --------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `game/lf-main.js`     | `LF.Mission`, `LF.screen('mission')` | the mission screen, the frame loop, the seam to the HUD                                                                                                                                         |
| `game/lf-view.js`     | `LF.View`                            | the mission as a picture: primitives, decals, sprites, the camera, `project`, `pick`                                                                                                            |
| `game/lf-input.js`    | `LF.Input`                           | keys and mouse on the canvas, turned into commands and into what is armed                                                                                                                       |
| `game/lf-audio.js`    | `LF.Audio`                           | every sound: Cosmic Shore's recorded effects and soundtrack from `game/assets/` where they loaded, Web Audio synthesis for the rest                                                               |
| `game/lf-dev.js`      | `LF.Dev`                             | development only: a stand-in mission when the core is missing, and poses for stills. `index.html` does not list it; `lf-main.js` fetches it with `?dev=1`, or when `LF.newMission` is not there |
| `checks/view-shot.js` |                                      | the check: real screens, real input, stills in `checks/shots/view-*.png`                                                                                                                        |

Units: 1 map unit is 100 m. x is east, z north, y up. Yaw 0 faces east and grows toward north.

## The loop (`lf-main.js`)

Entering the screen takes `app.m`, starts the view (`LF.View.init`, `setMission`), attaches the input, mounts the HUD
on `#lf-hud-root`, and starts `requestAnimationFrame`. Each frame:

1. `refresh()`: the land under the mouse goes into `ui.cursor`, and `ui.aim` is worked out for what is armed.
2. `LF.Input.frame(dt)`: held keys become `move` and `look` commands; the arrow keys turn the camera.
3. The sim: a fixed step of `1 / LF.HZ` s from an accumulator. Time is scaled by `ui.speed`: 1, 0.2 while Focus is
   held (0 if the Focus setting is "pause"), 0 while paused. At most 5 ticks a frame; if the frame was too slow to
   catch up, the rest of the accumulator is dropped, so the game slows down and never skips.
4. Each tick (`simStep`): the queued commands, plus `LF.Bot.cmds(m, uid)` for every pilot that is not flown (when
   `LF.Bot` exists), go to `LF.step(m, cmds)`. The tick's events go to `LF.View.events`, `LF.Audio.events` and
   `LF.Hud.events`, in that order. If the flown pilot has gone down since the tick before, the next standing pilot
   is flown and a line says so ("Rosh is down. You fly Ekora."). This is read from the pilot, not from the `down`
   event, so it holds however the pilot fell. A downed pilot the player chose (`swap(uid)`) is left alone.
5. `LF.View.frame(m, alpha, ui, { scale })`, with `alpha` the share of a tick that has passed, then
   `LF.Hud.frame(m, ui)` and `LF.Audio.frame(m, ui)`.
6. The render scale adapts (below).

The first beat: `LF.newMission` opens beat 1 before any step, so its `roll` events (one a pilot) and its `beat`
event wait in `LF.rt(m).ev`, and the first `LF.step` empties that list. When a mission is entered at tick 0 the
loop hands those events to the view, the sound and the HUD once, before the first tick.

Pausing: Esc, the HUD's pause button, a hidden tab and a blurred window all call `LF.Mission.pause(true)`. Coming
back from How to play or Settings, or continuing a saved mission, starts paused. A mission that is over cannot be
paused: Esc under the end banner does nothing.

The end: once `m.over` is set no more ticks run and the scene keeps drawing. After 2 seconds the loop calls
`LF.Hud.end(m, done)`; the HUD shows its banner, and its button calls `done` (the same as `LF.Mission.done()`),
which stops the loop and calls `LF.App.missionDone(m)`. With no HUD loaded, this file shows a banner of its own
with the same button.

`#lf-ui` is redrawn by the shell now and then, so the mission's layer (`#lf-mission-root`, holding `#lf-hud-root`
and this file's own panels) is one persistent element that the screen's `after()` puts back each time. It has
`pointer-events: none`; anything in it that should take a click sets `pointer-events: auto` on itself.

### Render scale

| Setting | Scale of the canvas                       |
| ------- | ----------------------------------------- |
| low     | 0.5                                       |
| medium  | 0.7                                       |
| high    | 1.0                                       |
| auto    | starts at 0.7, moves between 0.35 and 1.0 |

Auto measures the gap between frames. Three frames over 20 ms: the scale drops to 86% of itself (70% if the frame
took over 40 ms), and may not rise again for 4 s, then 6.4 s, and so on up to 30 s. Fifty frames under 17.6 ms:
it rises by 6%. Shadows are switched off below scale 0.4. `?scale=0.5` fixes the scale and turns auto off.

### Page options

| Option         | Effect                                                                                                                                                                                    |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `?debug=1`     | an overlay: frame ms, tick ms, draw ms, scale, primitives of 96 (and how many shapes were simplified or dropped), decals of 32, sprites, casts in `m.lf.casts`, the beat, and `m.lf.warn` |
| `?scale=0.5`   | a fixed render scale                                                                                                                                                                      |
| `?autopause=0` | a blurred window does not pause (the checks need this)                                                                                                                                    |
| `?dev=1`       | load `lf-dev.js`                                                                                                                                                                          |

### The seam, as built

`LF.Mission` has everything the seam lists (`m`, `ui`, `arm`, `disarm`, `flip`, `send`, `swap`, `pause`, `quit`,
`project`) and these additions:

| Addition                                                                  | Why                                                                                                           |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `ui.basics`, `basics(on)`                                                 | B was pressed. The HUD is told with `LF.Hud.basics(on)` (or `LF.Hud.toggle('basic')` if it has no `basics`)   |
| `done()`                                                                  | the HUD's end banner calls it; it goes on to `LF.App.missionDone(m)`                                          |
| `leave()`                                                                 | ends a mission that never ends by itself (the Proving Ground) through `missionDone`                           |
| `note(text)`                                                              | a refusal the view found before the sim did; shown through `LF.Hud.events` as a `no` event with `local: true` |
| `refresh()`, `aimFor(armed)`                                              | the cursor and the aim, on demand (a click uses them so it never acts on a stale frame)                       |
| `dev.hold(on)`, `dev.tick(n, cmds)`, `dev.draw(scale, dt)`, `dev.state()` | drive the loop by hand, for checks                                                                            |

`ui.aim` is `LF.aim(m, uid, what, cursor)` from `lf-play.js`, where `what` is the armed action as a command
(`{ t: 'face', card, face }`, `{ t: 'basic', key }`, `{ t: 'gear', gear, i }`, `{ t: 'vcard', i }`). A cast is aimed
by `LF.Shaper.aim` when that exists. If neither answers, `LF.Input.aim` gives the same shape from the flow's name.

## What is drawn for what (`lf-view.js`)

Everything is spheres and capsules (96 at most), decals on the ground (32 at most) and sprites.

**Pilots.** `LFR.figure`, 8 primitives, at the pilot's height. Seat colours in squad order: ember, leaf, bone,
slate, rose. The flown pilot has a cream ring on the ground; the others a thin ring in their own colour. Walking
swings the legs by distance covered; a dash leans; a cast or a channel raises the arms; a hit flashes white for
0.16 s. A downed pilot lies flat (4 primitives) and its ring throbs. A carried crate is a block on the back. A
Shield is a dithered shell around the body. A Hidden pilot is a ghost (drawn on every other pixel). A body stands
at `u.lf.y`, its feet, which already holds any hover; a vehicle rides at `v.lf.y + v.lf.airY`.

**Foes.** Each kind is its own shape at the size the sim gives it (`e.lf.h`, from `LF.BODY`).

| Kind       | Shape                                                                             | Primitives, full / reduced |
| ---------- | --------------------------------------------------------------------------------- | -------------------------- |
| biter      | a low runner, pale head first, a tail                                             | 3 / 2                      |
| stinger    | thin, a tail arched over its back to a lit sting                                  | 5 / 2                      |
| brute      | a barrel under a wide yoke of shoulders, heavy arms                               | 7 / 2                      |
| kiter      | lean and tall, a long launcher held out, lit at the muzzle                        | 6 / 2                      |
| warden     | a squat tower on two buttresses, a lamp on top                                    | 4 / 2                      |
| lurker     | flat and wide on the ground, two lit eyes                                         | 4 / 1                      |
| binder     | a bulb on a stem with four long arms that wave                                    | 6 / 2                      |
| spawner    | a dome sunk in the ground, a lit vent, eggs at its foot                           | 5 / 2                      |
| bulwark    | a boulder behind a slab of a plate                                                | 7 / 2                      |
| harrier    | off the ground, a dart between two swept wings                                    | 5 / 2                      |
| tidecaller | a robed stack with a tall staff and a lit orb                                     | 5 / 2                      |
| rival      | a pilot's figure in the foes' colour, pale head                                   | 8 / 8                      |
| heart      | a large lit core that beats (faster and redder in its second phase) on four roots | 8 / 4                      |

An elite has a small lit crest over its head. A Shield is a dithered shell. A foe that has planted winds up through
the last part of the beat (it rears, raises its arms, charges its muzzle). A Hidden foe is not drawn at all unless
it is Located or within touch reach of a standing pilot; then it is a ghost. Pilots and foes show 16% of their own
colour unlit, so a body in shade can still be told apart.

**Vehicles.** skiff (a long open boat, a swivel gun), wing (a short body under one long wing, lifted 3 m with a
rider), crawler (a fat hull on two axles, a long gun), diver (a hull awash, a dome, a fin), runner (a slim frame
between two wheels). Riders are drawn as a torso and head in their seat colour at the vehicle's seats. A wreck is dark and
skewed.

**Props.** beacon (a tall post with a lit head, brighter once a beat is held; the ground it holds is a ring that
fills as beats are held), lever (the arm leans back, then forward and lit), vault (a strongbox with three seals
that go dark as they break), cache (a chest; searched, its lid is gone and a real one shows a lit find), valve (a
standpipe with a wheel that turns), crate, mark (a signal post: dull lamp unlit, its element's colour when lit, a
ghost when veiled), burrow (a dark mound with a mouth), dock (a tan disc on the ground, no primitive).

**Decals, by priority.** When more than 32 are wanted the lowest are cut.

| Priority | Decal                                                                                |
| -------- | ------------------------------------------------------------------------------------ |
| 100      | the flown pilot's ring                                                               |
| 98       | the target marker of the armed action                                                |
| 97       | the ground the armed action would cover                                              |
| 96       | the reach ring of the armed action                                                   |
| 95       | the arrow from the pilot to a cast's target                                          |
| 90       | planted foe zones (nearer ones first)                                                |
| 80       | a planted shot's chevrons from shooter to target                                     |
| 70       | the beacon's hold ring                                                               |
| 50 to 62 | intents not yet planted: a thin ring where a foe is heading, chevrons for a shot     |
| 45       | Fields (`m.fields`)                                                                  |
| 42       | docks                                                                                |
| 40       | scour                                                                                |
| 35       | the fence: edges within 20 m of the camera's target, all four from the tactical view |
| 30       | the other pilots' rings                                                              |
| 26       | from the tactical view only: a rose disc under every foe in sight                    |
| 20       | unlit marks                                                                          |

Colours: the armed action is lime when the click would work and grey when it would not. Everything a foe threatens
is the foes' rose. A planted disc fills from its centre as the downbeat comes and throbs for the last 15% of the
beat. The etherion colours (Mass red, Charge yellow, Space cyan, Time violet) are used only for etherion things:
dice, casts, a mark's lamp.

**Sprites.** Hits (more and faster with the damage), a pale puff for a blocked hit, rising green for a heal, a ring
in the state's colour for a new state, a burst in the card's element for an Ethereal play, the dice a pilot rolled
at the start of a beat (a fan of sparks over the head, one a die, in the die's colour, each apart from the next), a rose burst for a spawn or a death, dust for a
dash, a shove or a cast into the land, and motes that drift with the wind (56 in wind, 40 in fog, 14 otherwise).
A mote fades out between 9 m and 4 m from the eye, so none fills the screen as a pale blob.

**Land and water.** The view uses the sim's land (`LF.rt(m).set`) and never moves its clock: only the core calls
`set.frame` and `set.cast`, at the mission's ticks (`docs/core.md`). The core's `frame` clears `set.packed` when
anything moved; the view packs the land (`set.pack()`, then `LFR.setLand`) on the first frame and whenever
`set.packed` is false, and not otherwise. `LF.View.stats.packs` counts the packs of this mission. Only when there
is no runtime to borrow does the view build a land of its own from the site and the cast log, and frame that one
itself. The water plane eases toward `site.waterY` when a flood step raises it.

**Look.** One look per ground family: `land` (ochre rock, low warm sun), `sea` (slate and green, grey-blue air),
`air` (cold stone and moss under thin blue), and `calm` for the Proving Ground. Fog weather greys the sky, dims the
sun and sets the fog density to 9 from 2 m. Fog thins as the camera climbs, so the tactical view stays a map.

### Budgets, and what is dropped first

96 primitives. Every shape has a full and a reduced form. When a frame wants more than 96:

1. Shapes are reduced, least important first. Importance: flown pilot 1000, other pilots 900, a vehicle with
   riders 880, the Heart 860, an elite 640, a goal prop 600, a foe 520 (plus 80 if its intent is on the flown
   pilot), an empty vehicle 460, a decoy 400, another prop 220; all but pilots lose up to 400 for each 100 m from
   the camera's target.
2. If still over: burrows and decoys are left out, least important first.
3. If still over: anything below 520 is left out. That is far foes, empty vehicles and plain props. A pilot, the
   Heart, an elite, a goal prop and a near foe are never left out.

The `stage-bestiary` still is that case: 13 foes, 3 pilots and 3 props want about 110 primitives. Seven foes are
simplified, none is left out, and 94 are drawn. `?debug=1` shows the counts.

32 decals: the table above. 2048 sprites in the renderer; the view keeps at most 900 of its own.

## The camera

`LFR.followCam` on the flown pilot's chest (its vehicle when it rides one), kept out of the ground by the renderer.

- **Zoom** 0 to 1 with the wheel. The boom runs from 6 m (chase) to the distance that fits the whole fence for the
  current turn and screen shape (tactical), on a log scale. The mission opens at 0.3, about 14 m.
- **Tilt** follows the zoom, from 0.2 rad at the chase end to 1.12 rad from above; a right-drag or the up and down
  arrows add between -0.3 and +0.5 rad.
- **Turn** with a right-drag (0.006 rad a pixel) or the left and right arrows (1.9 rad/s). No limit.
- Past zoom 0.66 the target moves from the pilot to the middle of the fence.
- The camera looks 14% of half the screen below the pilot, so the pilot stands clear of the kit bar. The shift is
  gone at the tactical view.
- Turn, tilt and zoom are smoothed (time constant 0.1 s). A boom the land shortened lengthens again over about
  0.2 s; shortening is at once.
- A hit of 5 or more on a pilot shakes the camera slightly, unless the system asks for reduced motion.

`LF.View.project(x, y, z)` gives CSS pixels and `behind`. `LF.View.pick(sx, sy)` gives `{ ok, x, y, z }`: the land
under a point of the canvas, from `LFR.pickRay` and the land set's own ray pick.

## Controls, as built (`lf-input.js`)

| Input                 | Does                                                                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| W A S D               | move, relative to the camera. A `move` command is sent only when the wish changes, and none for a downed pilot. A rider sends `drive` instead      |
| mouse                 | the pilot faces the cursor (`look`, sent when the facing changes by more than 0.04 rad)                                                            |
| left click            | play the armed action at the cursor. With nothing armed: a basic Strike on a foe in reach that the cursor is on, else nothing                      |
| right click, Esc      | disarm. A right click disarms anywhere on the mission, HUD panels included. Esc with nothing armed pauses; Esc again resumes                       |
| right-drag, arrows    | turn and tilt the camera                                                                                                                           |
| wheel                 | zoom between the chase and the tactical view                                                                                                       |
| 1 to 9                | arm that kit card's Physical face; gear cards follow the trait cards. The same key again flips the face. Shift with the key arms the Ethereal face |
| F                     | flip the armed card's face, a gear or vehicle card's other ability, or an element's other cast                                                     |
| a face with no target | plays at once on its key (`self`, `party`, `foe_adj_all`, `foe_zone_all`)                                                                          |
| Space                 | Dash, the way you are moving, else toward the cursor                                                                                               |
| E                     | Interact if a prop is in reach, else board the nearest vehicle, else leave the one you are in                                                      |
| R                     | Rally the nearest downed pilot                                                                                                                     |
| Z X C V               | arm the Mass, Charge, Space, Time cast: Raise, Rift, Bore, Melt. With Shift, or the same key again: Blast, Shatter, Shove, Twist                   |
| T                     | cycle which element die the next roll picks, from the pilot's own choice (`h.rollPick`). With one kind only, a line says so                        |
| Tab                   | fly the next standing pilot: nothing stays armed, and the pilot left behind stops. With nobody else standing, a line says so                       |
| B                     | the basic actions, in the HUD                                                                                                                      |
| G, H                  | arm the vehicle's first and second card                                                                                                            |
| Q, held               | Focus                                                                                                                                              |

A card is disarmed once the sim accepts its play; a basic action or a cast stays armed. A refused command is still
sent, so the sim says why. A play carries what the aim chose: `target` (a foe), `ally` (a pilot) and the ground
point `tx, tz, ty`, so the sim plays on the unit the ring was drawn on or on nobody.

With nothing armed, a click Strikes the foe `LF.aim` chose only when the pointer is on that foe: the land under
the pointer is within the foe's radius plus half a space of it, or the pointer is within 12 px of its body as
drawn (the land under a pointer on a foe's head is metres behind the foe). `LF.aim` itself falls back to the
nearest foe in front of the pilot when the cursor names none; a click on open land must not spend 2 AP on that.

Riding: W A S D send `{ t: 'drive', uid, x, z }`, the wish `LF.Vehicles.drive` takes (`game/lf-vehicles.js`); the
vehicle buys its own distance, 1 AP a stretch. A passenger's first press is sent, so the sim says who drives;
letting go sends nothing. E boards (`{ t: 'board', uid, vid }`) and leaves (`{ t: 'leave', uid, vid }`). G and H
play the vehicle's two cards. On a page that has the core but no `LF.Vehicles.drive`, nothing is sent for a rider
and a line says once a mission that pocket vehicles cannot be driven yet.

Casts: Z X C V arm a cast; the aim is `LF.Shaper.aim(m, uid, cast, cursor)` and the click sends
`{ t: 'shape', uid, cast, tx, ty, tz, dx, dy, dz }` at the cursor, with the direction from the pilot's chest to it.
The Shaper does not pull a far point back to its reach (2.5 spaces): the ring turns grey and the click is refused
with the sim's reason.

The browser's own menu is suppressed over the whole mission layer (canvas and HUD), not over the shell's screens. Keys do nothing while the shell has an overlay open, while a text field has the focus,
or while the focus is inside a dialog, a menu or a veil; Space and Enter are left to a focused button. There is no
pointer lock. A tap arrives as a click and does what a click does; there are no touch controls.

Not in the control list that was asked for: G and H, Shift with a number, and the cast key pressed again.

## Sound (`lf-audio.js`)

All made with oscillators and filtered noise; nothing is loaded. It starts on the first key or pointer press,
follows the volume setting, and does nothing where there is no `AudioContext`.

| Event                                     | Sound                                                                                                                        |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `beat`                                    | a soft tick                                                                                                                  |
| `plant`, then to the downbeat             | a low knock, then one tone that climbs until the downbeat (only while a zone is live; it stops on a pause and follows Focus) |
| `downbeat`                                | a thump                                                                                                                      |
| `roll`                                    | dice: four small clacks                                                                                                      |
| `hit`                                     | heavier is lower, longer and louder; `shielded` or 0 damage: a bright tink with no body                                      |
| `miss`, `heal`, a Shield gained           | a short breath, two rising notes, a rising tone with a hiss                                                                  |
| an Ethereal play or a cast                | the element's voice: Mass a falling growl, Charge a crack, Space a rising sweep, Time three held notes                       |
| a Physical play or a basic action, `dash` | a short whip                                                                                                                 |
| `land`, `flood`, `wind`                   | a long low rumble, a wash, a gust                                                                                            |
| `spawn`, `die`                            | a rising rasp, a falling one                                                                                                 |
| `down`, `up`                              | a long falling note, three rising notes                                                                                      |
| `prop`                                    | two notes when a prop is worked                                                                                              |
| `win`, `lose`                             | four rising notes, four falling ones                                                                                         |
| `board`, `leave`, `drive`                 | the prop's two notes getting in or out; a short whip when the flown driver buys a stretch                                    |
| arm, flip, swap, pause, refused           | short interface sounds; a refusal is heard only for the pilot you fly                                                        |

## Adding things

**A foe shape.** In `lf-view.js`, add an entry to `FOES`:

```js
myfoe: {
  cost: [4, 2], // primitives at full detail, and reduced
  draw(L, H, col, o) {
    L.cap(0, 0.3 * H, 0, 0, 0.7 * H, 0, 0.2 * H, col); // forward, up, right for each end, then radius
    if (o.lod < 2) return; // everything below is full detail only
    L.sph(0.1 * H, 0.95 * H, 0, 0.12 * H, o.pale, 0.8); // the last number is how much it glows
  },
},
```

`L` is the body's own frame (forward, up, right), `H` its height, `o` has `t` (seconds), `ph` and `st` (walk phase
and stride), `wind` (0 to 1 as a planted blow winds up), `lod`, `e`, `dark` and `pale`. Draw exactly `cost[0]`
primitives at full detail and `cost[1]` reduced. Add a tint to `FOE_TINT` and a size to `LF.BODY` (the sim's).
Then pose it with `LF.Dev.stage` and look at the still.

**A vehicle.** An entry in `VEHICLES` with `cost`, `seats` (`[forward, up, right]` in map units) and
`draw(L, col, o)`.

**A prop.** An entry in `PROPS` with `cost`, optionally `drop: true`, and `draw(L, p, o)`; `o.done` comes from
`propDone(m, p)`, which is where a new kind says when it is finished. A mark on the ground goes in `buildDecals`.

**An effect.** In `events()`, add a branch for the event's `t` and call `burst(x, y, z, count, colour, { speed, up,
life, size, grav, spread })` or `ring(...)`. For a sound, add a function to the table `S` in `lf-audio.js` and a
branch in its `events()`.

**A decal.** In `buildDecals`, `add(priority, { type, x, z, r, w, col, a })`; pick the priority from the table.

## The check

```
NODE_PATH=/opt/node-tools/node_modules node prototypes/landfall/checks/view-shot.js [part ...]
```

Parts: `swarm`, `vault`, `cascade`, `crossing`, `proving` (through the real title screen to the first frame, then
the tactical view), `input` (walk, turn, zoom, arm, flip, disarm, cast, pause, with the HUD up at 960 x 540),
`hostile` (below), `end` (the debug overlay, the end banner and on to the summary, a browser without WebGL 2),
`stages` (poses: `stage:bestiary`, `stage:props`, `stage:garage`, `stage:zones`, `stage:states`). All of it takes
about 4 minutes on SwiftShader; run it a few parts at a time if a command must stay under 3 (`hostile` alone is
about 70 s).

It fails on any console error, page error or request outside the folder, on a `Landfall:` console warning, on a
frame the renderer refused, on a still that is flat or black, on more than 96 primitives or 32 decals, when an
input did not do what it should, and when a mission was made by the stand-in while `LF.newMission` is on the page.

`hostile` plays three pilots on a Swarm and then one in the Proving Ground, with counters put on the page before
its scripts run (listeners by target and type, timers, animation frames, WebGL objects, audio contexts, elements)
and a log of every command stepped and every event list handed on. It fails when:

- the first beat's three rolls and its `beat` do not reach the HUD and the view at tick 0;
- the view calls `set.frame` on the core's land, packs a land that is still, or does not pack one that a cast moved;
- a command is sent that the core does not know;
- a click on open land with nothing armed sends anything, or a click on a foe's head does not Strike that foe;
- a right click on a HUD panel does not disarm, or lets the browser's menu open;
- Tab with a cast armed does not swap, disarm, stop the pilot left behind and move the new one under a held W;
- Esc with W and Q held leaves a key held or Focus on, a tick runs while paused, or a game key gets through;
- a blurred window does not pause;
- after 300 seeded keys, clicks and wheel turns in a burst the loop has stopped or a key is still held;
- the canvas does not follow the window to 360 px wide and back, still drawn and still picked;
- the flown pilot goes down and the next one is not flown, or a downed pilot is sent a `move`;
- Esc under the end banner pauses;
- a second mission holds more listeners, timers, frames, canvases or WebGL objects than the first, or the title
  screen after two missions differs from the title screen after one;
- E beside a pocket vehicle does not board it, W A S D aboard send `move` or do not move it, or E does not get out;
- a squad of one cannot use Tab, E, R and Space without an unknown command.
  The stills hide the HUD (it is mounted and running; `LF_SHOT_HUD=1` keeps it), except `view-swarm-hud.png`,
  `view-input-armed-hud.png` and `view-end-banner.png`.

The poses in `LF.Dev.stage` write into the mission. They are for pictures only and are never used in play.

## Where the core's rules replaced the contract's

The contracts were written before the core. Where they disagree, `docs/core.md` is followed:

| The view assumed                                                          | The core does                                                                                   | Now                                                                        |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| it may frame the land set each frame, at the tick's time                  | "Nobody else may call rt.set.frame or rt.set.cast"; the core frames it each step while it moves | the view only packs, when `set.packed` is false                            |
| a `land` event tells it to repack for 8 s                                 | a cast made between steps (`LF.castLand`) loses its event at the next step                      | the event is only dust and sound; packing follows `set.packed`             |
| every event reaches it through `LF.step`                                  | beat 1's `roll` and `beat` are emitted by `LF.newMission`, before any step                      | handed on from `LF.rt(m).ev` when a mission is entered at tick 0           |
| a `down` event always tells it the flown pilot fell                       | events of anything done between steps are dropped                                               | the fall is read from `h.downed`                                           |
| an intent's `lf.zone` is a zone record with a radius                      | it is the id of a zone in `m.lf.zones`                                                          | zones are drawn from `m.lf.zones`; the heading ring uses the intent's kind |
| `move` is always accepted                                                 | refused for a downed pilot (`no`, "downed")                                                     | none is sent for a downed pilot                                            |
| a rider is steered with `move`                                            | a rider is steered with `drive` (`LF.Vehicles.drive`); only the driver may                      | `drive` for a rider; a passenger's first press only                        |
| a play needs only a cursor                                                | a unit that is named is that unit or nobody; `ally` names a pilot                               | plays carry `target` and `ally` from `LF.aim`                              |
| `T.rollPickNow(h)[0]` is the element die picked                           | it is empty once the pool holds no element die; the choice is `h.rollPick`                      | T cycles from `h.rollPick`                                                 |
| the nearest foe `LF.aim` returns for a Strike is the one under the cursor | with no foe near the cursor it returns the nearest in front of the pilot                        | an unarmed click also needs the cursor on that foe                         |
| `u.lf.airY` is added to `u.lf.y` to draw a body                           | `u.lf.y` is the feet, hover included; only a vehicle's `airY` is on top of its `y`              | bodies at `y`, vehicles at `y + airY`                                      |
