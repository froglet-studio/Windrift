# Landfall — the HUD

`game/lf-hud.js` and `game/hud.css` are everything a player reads and clicks during a mission: DOM over the
canvas, string templates, one delegated click handler on `data-act` / `data-arg`. The HUD never writes to the
mission. It reads `m`, and it acts through `LF.Mission`, the seam `lf-main.js` builds.

`game/hud-demo.html` shows it without the 3D view; `checks/hud-shot.js` photographs and checks it.

## What is shown where

Nothing covers the middle of the screen. `data-w` on the root says which layout is in use.

| Where | What | Notes |
|---|---|---|
| Top, full width | **The beat**: beat number, a bar that fills through the beat, the plant point as a notch at 65%, the downbeat as the end cap, the mission clock as "N beats left" with the spec's label under it | Sand while pilots may still move freely, pink once foes have planted (the word becomes "Planted"), white in the last 15%. The hatched third after the notch is the planted stretch. Pause button at the right. `Focus 20%` shows while Focus slows the world. |
| Top left | **Objective** and **bonus goals** with progress numbers | Lines come from `LF.objective(kind).hud(m)` when the registry has the kind; otherwise from the engine's counters on `m.objective`. Folds. |
| Left, under it | **Squad**: each pilot's painted portrait (where `LF.art` has one), name, vitality bar with numbers, AP banked, Shield and every state as a chip with its beats left, "Down", and which one is flown | A pilot is a button: click to fly it. Chips and pilots have tooltips in plain words (`T.describeState`). |
| Top right | **Terminal**: folded to its last line until opened; then the last 6 lines (4 when narrow) | When the sim narrates (`say` events, the engine's own log) the Terminal is that log; otherwise the HUD words the events itself. A repeated line is counted (`×2`). Folds to its last line. Warnings appear once, such as the land forgetting its oldest mark. |
| Bottom, first row | **Dice**: AP total, every banked die in its element's colour with its symbol, minted dice dashed with "gone at the downbeat", dice left in the pool, the element die of the next roll with a button for each of the pilot's kinds | A die from an element die has one corner cut. More than 8 dice use smaller tiles. Notices: pool empty, or fewer dice left than a roll. |
| | **Track** button: opens six columns, the beat each stands for, and the cards away in each with their key number | A popover at every width: each card already shows Away N on the bar. |
| | **Shaper** button: opens eight casts in four element groups, keys Z X C V and Shift | A popover at every width; the keys work with it shut. Greyed when no die of that element and no Omni is banked; the reason is said when clicked. |
| | **Actions** button (B): the 12 basic actions with name, cost and text | A popover beside the middle, never over it. |
| Bottom row | **The card bar**: the kit in key order 1 to 9, then gear cards | See below. Scrolls sideways inside itself when it does not fit. |
| Over the world | A label on every unit: name, vitality bar and number, Shield, state icons; a foe's intent in words above it, dashed while it can still change and solid once planted; floating numbers for hits, heals and Shield; a prompt at the nearest usable prop, vehicle or downed ally (`E  Board the Skiff  1 AP`); beside the cursor, what the armed action would do | Placed with `LF.Mission.project`. A Hidden foe is labelled only when the view draws it. Riders have no label of their own: the vehicle's label names them. In a crowd, labels that would lie on top of each other fold: pilots and vehicles keep theirs, the foes nearest the flown pilot keep their words, and the rest show a bar and a number until there is room. |
| Centre, only when asked for | **Pause menu** (Resume, How to play, Settings, leave) and the **end banner** (won or lost, why, bonus goals met) | The world dims; the HUD stays lit and reachable. |
| Top or bottom centre, once each | **Hints**: moving, playing a card, the beat, the dice, Focus, the Shaper, two faces | Only while the `hints` preference is on. "Got it" or 14 seconds closes one for good. |

### A card

Each card shows both faces, always: face letter (P or E) with level pips, the face's name, its cost as pips (a
hollow square is 1 AP, a symbol is 1 etherion of that element), and cooldown and duration. The face's text is in
its tooltip, to keep the bar low; a third line appears only with the reason a face cannot be played (a sleeping
face says `Asleep · E 1` where its cooldown goes):

| State | Looks like | Words |
|---|---|---|
| Ready | solid | the face's text |
| Armed | lime edge, "Armed" on the card | |
| Cannot pay | dashed, dim | `Needs 1 Charge`, `Needs 1 AP + 1 Mass` (exactly what is missing) |
| Away | badge on the card | `Away 2` or `In effect 3`: beats until it is back |
| Not awakened | dashed | `Asleep: awakens at E 1` |
| From a seat | dashed | `Not from a seat` (only Mounted faces play there) |

Hover, or keyboard focus, opens the full text of both faces at the card's current P and E, with the glossary
lines for the keywords they use. A click arms the face through `LF.Mission.arm`; a second click disarms it.

Aboard a pocket vehicle the bar begins with the vehicle (name, hull, seats, who drives, Get out) and its own
cards (keys G and H).

### Widths

| `data-w` | Width | Changes |
|---|---|---|
| `wide` | 1200 px and up | everything open but the Track and the Shaper (buttons with popovers at every width) |
| `mid` | 700 to 1199 | as wide, narrower columns |
| `narrow` | under 700 | one column; Objective and Terminal folded; the squad in a row; Track, Shaper and Actions are buttons that open a sheet over the dice and the kit; cards keep their size and the bar scrolls |

Text is never under 12 px. Every control is a real `<button>` with a visible focus ring. Tooltips open on focus
as well as on hover, and Escape shuts one. Motion (the beat's flash, the dice, floating numbers) runs only
under `prefers-reduced-motion: no-preference`.

### Keyboard

The HUD reads keys only inside its own overlays: Escape resumes from the pause menu, and shuts a tooltip the
keyboard opened. `lf-input.js` owns every other key. Because Tab is "fly the next pilot" during play, the HUD's
buttons are reached with Tab **while paused**: the pause menu is not a trap, Tab goes on from it through every
card, die and chip. A mouse click on a HUD button gives the keyboard straight back to the game, so Space and
Enter never land on a button by accident. `LF.Hud.focus()` puts the keyboard on the first card.

## API

```
LF.Hud.mount(rootEl)      build the HUD in rootEl and load hud.css (a <link> beside lf-hud.js). Safe to call again.
LF.Hud.unmount()          remove it and its listeners
LF.Hud.frame(m, ui)       once an animation frame. Cheap: each panel is redrawn only when its signature changes.
LF.Hud.events(list)       one tick's events from LF.rt(m).ev
LF.Hud.end(m, done)       show the end banner now; done() is called when the player presses Onward. Returns true.
LF.Hud.basics(on)         open or shut the basic actions (lf-main.js calls it on B; ui.basics is read as well)
LF.Hud.toggle(name, on)   'basic' | 'shaper' | 'track'      LF.Hud.isOpen(name)
LF.Hud.focus()            keyboard to the first card
LF.Hud.keyOrder(h)        the kit's card ids in key order
LF.Hud.addPanel(def)      a panel of your own (below)
LF.Hud.say(text, tone)    a Terminal line: tone 'plain' | 'dim' | 'good' | 'bad' | 'warn'
LF.Hud.measure = true     time every frame;  LF.Hud.perf(reset) -> { frames, mean, p50, p95, max } in ms
LF.Hud.debug = true       show the sim's soft warnings (m.lf.warn) in the Terminal
```

`ui` is `LF.Mission.ui`: `{ flown, armed, cursor: { ok, x, y, z, sx, sy }, aim, focus, paused, speed, basics }`.
`armed` is `{ kind: 'face' | 'gear' | 'basic' | 'shape' | 'vcard', card, face, key, gear, i, cast }`, as
`lf-main.js` stores it. A gear ability is armed as `{ kind: 'gear', card: 'gear~id', gear: id, i }`, the same
as `lf-input.js` does on a key.

The HUD calls: `LF.Mission.arm`, `disarm`, `send` (`pick`, `interact`, `board`, `leave`, `rally`), `swap`,
`pause`, `quit`, `leave` (the Proving Ground), `basics`, `project`. It stops its own clicks from reaching the
shell's handler on the document, so a click on the HUD never redraws the screen under it.

It stores its folds and the hints already seen under `tumult_landfall_v1_hud` (through `LF.App.store` when the
shell is there).

## Adding a panel

A panel is a place in the skeleton, a signature and a template.

```js
LF.Hud.addPanel({
  ref: 'wind',                       // its name; the element gets class lfh-x-wind
  into: 'left',                      // 'left' | 'bottom' | 'mid' | 'top': where the box is made
  every: 6,                          // look at it every 6th frame
  sig: (m, ui, flown) => String(m.lf.site.wind ? m.lf.site.wind.dx + ',' + m.lf.site.wind.dz : ''),
  html: (m, ui, flown) => (m.lf.site.wind ? '<span class="lfh-kick">Wind</span><p>Blows at the downbeat.</p>' : ''),
});
```

- `sig` must be cheap and must change whenever the markup would: it runs often, `html` only on a change.
  An empty string from `html` hides the panel.
- For a panel inside `lf-hud.js`, add a `data-ref` element to `skeleton()` and a row to `PANELS`.
- A control is `<button class="lfh-btn" data-act="hud.name" data-arg="…">`; handle `hud.name` in `act()`.
  A control that cannot be used now keeps its place: give it `aria-disabled="true"` and `data-why="…"`,
  and the reason is said when it is clicked.
- Words for a tooltip: `data-tip="kind:arg"` and a branch in `tipHtml()`.
- Icons come from the tabletop's set through `ic('kw.shield')`, `ic('el.M')`; the HUD's own are in `OWN`.
- Colours: element colours belong to the elements. Pink is the foe, green is vitality, sand is the beat,
  lime is "armed" and the one way forward. Every rule in `hud.css` begins with `.lfh`.

## What it needs from the sim

All of it is read, none of it written. Every call into the sim is guarded, so a file that is not written yet
leaves a gap, not an error.

| From | Used for |
|---|---|
| `m.round`, `m.lf.bt`, `m.lf.beatTicks`, `m.lf.planted`, `m.clock` | the beat bar and the clock |
| `m.objective`, `m.bonus`, `m.stats.kills`, `LF.objective(kind).hud(m)` | the objective panel. `hud(m)` may return strings or `{ label, have, need, met }` |
| `m.heroes[]`: `hp, maxHp, downed, states, held, heldDie, temp, pool, rollPick, track, cards, up, gear, ride` | squad, dice, track, cards |
| `u.lf.x/y/z/h/airY` on every unit, `v.lf` on vehicles, `e.intent.label`, `e.shield` | labels over the world |
| `m.lf.site.props[]` (`id, kind, x, y, z, state`), `LF.can(m, { t: 'interact', uid })` returning `{ ok, prop }` or `{ ok: false, why }` | the prompt. `need N AP` and `needs X (or Omni)` are shown greyed at the prop; `nothing to use here` shows nothing |
| `LF.can(m, { t: 'board', uid, vid })`, `m.vehicles[]` (`uid, type, hull, driver, used`) | the board prompt, the vehicle in the card bar |
| `LF.Play.action(m, { t: 'face', uid, card, face })` | the sim's own reason a face cannot be played, after the HUD's own (track, awake, seat, cost) |
| `ui.aim` (`LF.aim`'s answer: `ok, why, target, ally, x, z, reach, zone`) | the note beside the cursor |
| `LF.rt(m).set.dropped`, `m.lf.casts.length` against `TL.DEEP_MAX` | "the land has forgotten its oldest mark" |
| Engine: `T.apValue, elCount, omniCount, canPay, faceAwake, isMountedFace, diceSet, poolDice, rollPickNow, describeState, instinctsOf, canUseGear, CARD, GEAR_BY, BASIC, VEHICLE_BY, RULES, DICE, UI.ICON_PATHS` | costs, states, texts |
| `LF.Run.text`, `LF.Run.card(h, id)` | every engine string (beat, pilot, space), and a card at its current P and E |

Events it acts on: `beat`, `plant`, `downbeat`, `roll { uid, dice }`, `hit { src, tgt, n, kind, x, y, z }`,
`shielded { uid, n }`, `miss { src, tgt }`, `heal { uid, n }`, `state`, `down`, `up`, `die`, `spawn`, `flood`,
`wind`, `channel`, `say { text, tone }`, `no { uid, why }`, `win`, `lose`. Others are ignored.

The casts' names, keys and one-line texts are a table in `lf-hud.js` (`LF.Hud.CASTS`) until `lf-shaper.js`
has one to read.

## The demo page and the check

```
game/hud-demo.html?a=swarm&squad=trio&state=armed
  a       swarm vault hidden cascade salvage survey crossing elite boss
  squad   solo | duo | trio | ids separated by commas
  state   fresh armed poor away empty downed ride prompt paused won lost planted basic hints states busy
  tier, seed, foes=N, live=1 (run the sim), perf=1 (time the frame), cam=fit, zoom=N, hints=1, debug=1
```

The page loads the engine, the land, the sim files that exist and `lf-hud.js`; makes a mission with
`LF.Run.skirmish`; stands in for `LF.Mission` with a flat projection; and draws pads, props and bodies on a
2D canvas. It is the one place that writes to `m` to set a scene. It is a test bench, not the game.

```
node prototypes/landfall/checks/hud-shot.js          everything, about 2 minutes
node prototypes/landfall/checks/hud-shot.js wide     one size (wide | narrow), optionally one state
node prototypes/landfall/checks/hud-shot.js more     360, 1024 and 1920 px wide
node prototypes/landfall/checks/hud-shot.js use      clicks and keys
node prototypes/landfall/checks/hud-shot.js perf     the frame cost
```

It saves `checks/shots/hud-<size>-<squad>-<state>.png` and fails on a console error, sideways overflow, a part
of the HUD outside the window, text under 12 px, a control that is not a button, a button Tab does not reach
or that shows no focus ring, and anything of the HUD's over the middle of the screen outside the pause menu
and the end banner.

Frame cost, measured by that check in headless Chromium on a shared 4-core machine with no GPU, 3 pilots and
12 or more foes with every label on screen: about 0.2 ms a frame standing still and 0.4 ms with the sim
running (95th percentile 1.3 ms). The budget is 2 ms. The worst single frame, about 10 ms, is the beat start,
when every pilot rolls and most panels are drawn again at once.
