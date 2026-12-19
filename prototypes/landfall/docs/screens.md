# Landfall: the run driver, the app shell and the screens

What is built in `game/lf-run.js`, `game/lf-app.js`, `game/lf-screens.js`, `game/index.html` and
`game/style.css`, and what the mission screen has to call. Checked by `checks/run.check.js` (Node, 24 checks) and
`checks/screens-shot.js` (a real browser, four window sizes, pictures in `checks/shots/screens-*.png`).

## 1. The screens

| Screen (`LF.screen` name) | What it shows | Leaves by |
|---|---|---|
| `title` | Play now, Choose squad, Skirmish, Proving Ground, How to play, Settings; Continue when an expedition is saved | any of them |
| `squad` | the six pre-made pilots as tiles; one pilot's kit with both faces of every card, the dice and the instincts; route (Full, Short) and wind (Steady, Gale) | Set out -> `expedition` |
| `skirmish` | `params.mode: 'skirmish'`: nine missions, tier 1 to 3, the squad. `'proving'`: what the Proving Ground holds, the squad | To the briefing -> `briefing` |
| `expedition` | patron, threat, the Heart, the legs, the wind, the squad, the Terminal's opening lines | Open the Tide Map -> `map` |
| `map` | the Tide Map as SVG from the real map (rows, links, a symbol and a word for each kind of stop, tier bands, where the squad is, what can be chosen), what the selected stop holds, the squad, a legend | Set course -> `briefing`, `garage`, `haven` or `event` |
| `briefing` | title, blurb, objective, clock in beats, bonus goals, the place (gravity in g, weather, wind direction), foes by kind and count, vehicles | Begin mission -> `mission` |
| `garage` | the ground of the Crossing's site, each pilot's vehicle (the site's suggestion or a pick), the five vehicles and their cards | Set out -> `briefing` |
| `mission` | **another file's.** A stand-in is registered when none is (section 4) | `LF.App.missionDone(m)` |
| `reward` | points, omnicrystals, beats, bonus goals met or not, one trait offer a pilot (take, swap in when the kit is full, or pass for 2 omnicrystals); or the Lifeline | Onward -> `map` or `summary` |
| `pilots` | per pilot: vitality, points to spend, P +1 / E +1 / Awaken on every card, reserve swaps, dice, gear (sell), instincts, which pilot you fly | Done -> back where the run stands |
| `haven` | rest (once), repair (3 omnicrystals), gear to buy for a named pilot; a control that is off says why beside it (nobody hurt, too few omnicrystals, a pilot already carrying 2 pieces) | Leave the haven -> `map` |
| `event` | the text, the options and their costs, who takes it (the pilot you fly), the result and any follow-up (take a trait, trade a trait, respec) | Walk on -> `map` |
| `summary` | won or lost and why, every stop with its result, totals, the squad | Back to the title |
| `settings` | tempo 4/6/8 s, Focus slow or pause, render quality, volume, hints, clear the save | Done (Escape) |
| `howto` | the beat and the downbeat, dice and bank, track and faces, the Shaper's eight casts, land and weather, vehicles, the run, every control | Done (Escape) |

Rules every screen follows: every control is a real `<button data-act data-arg>`; one lime `.btn-primary` a
screen at most; a choice that is on carries `aria-pressed="true"` and a diamond mark, not colour alone; element
colours appear only on etherions and always with the symbol and the element's name; nothing is set under 12 px;
no sideways scrolling from 360 px to 1920 px; motion only under `prefers-reduced-motion: no-preference`.
Engine words never reach the page raw: every string goes through `LF.Run.text`.

## 2. `LF.App` (lf-app.js)

```
LF.screens                       { name: def }, shared by every file that registers a screen
LF.screen(name, def) -> def      register (or, with no def, read). Defined guarded: the first file loaded makes it

LF.App.boot()                    called by index.html; binds the one click handler and Escape, shows the title
LF.App.go(name, params)          leave(app) of the old screen, enter(app, params) of the new one, draw
LF.App.render()                  redraw the screen (keeps the keyboard on the same control)
LF.App.run / LF.App.m            the run on the table and its mission (null outside one)
LF.App.ui[name]                  a screen's own small state
LF.App.prefs                     { tempo: 4|6|8, focus: 'slow'|'pause', quality: 'auto'|'low'|'medium'|'high',
                                   volume: 0..100, hints: bool }
LF.App.setPref(key, value)       validates, stores, and tells the page (below)
LF.App.begin(run, first)         a run just made; shows `first` or the screen of its phase
LF.App.advance()                 a step was taken: save, then show the screen of the run's phase
LF.App.resume()                  Continue: load the save and show where it stands
LF.App.startMission()            from the briefing: LF.Run.beginMission, save, go('mission', { fresh: true })
LF.App.missionDone(m)            the mission is over: LF.Run.endMission, save or clear, reward or summary
LF.App.quitMission()             leave a mission for the title (an expedition stays saved, mission and all)
LF.App.open({ title, html, acts }) / LF.App.close()     a small dialog; Escape closes it
LF.App.hasSave() / save() / load() / clearSave() / clearRun() / newSeed()
LF.App.notice                    one line shown after a refused action, with a Dismiss button (at the top of a
                                 narrow window, clear of the foot's buttons)
LF.App.store                     { ok, get, set, remove }: localStorage behind try/catch; what was written this
                                 visit is read back from memory first, so a refused write never yields an older save
```

A screen is `{ enter(app, params), html(app) -> string, act(app, name, arg, el), leave(app) }`, plus optional
`after(app, root)` (called after each draw), `back: { act, arg }` (what Escape does), `resize: true` (redraw
when the window changes size) and `canvas: true` (the screen draws on the canvas: `body` gets the class
`lf-playing`, the dark backdrop is hidden, and Escape is left to the screen). `act` returning
`{ ok: false, why }` shows `why` as a notice; returning `false` skips the redraw.

What the shell guarantees, whatever the screen does:

- **Every step is kept.** `advance` saves, and so does any action that is not refused and stays on the same
  screen (a trait taken, a point spent, gear bought, an event choice, the pilot flown): a reload and Continue
  comes back to exactly that.
- **A double click is one click.** The second click of a double click (`event.detail > 1`) is dropped unless it
  lands on the same control of the same screen, so it can repeat "P +1" but cannot press whatever the first
  click put under the pointer.
- **A dialog is modal.** While one is open the screen behind is `inert`, focus goes to the dialog's title (not
  to a button, so Enter cannot confirm by accident), and closing it returns focus to the control that opened it.
- **A save that cannot be played is cleared, not shown.** `resume` clears the save and returns to the title with
  a notice when `LF.Run.deserialize` refuses it or its screen throws; a screen whose `html` throws is replaced by
  a plain "This screen could not be drawn" page with a way back to the title. The one save that is refused and
  kept is one a newer version of the game wrote (the error carries `newer: true`): the notice says so, and a new
  expedition still asks before replacing it.

Acts the shell answers on any screen: `app.title`, `app.back` (to `params.back`, else the title), `app.go`
(arg: a screen), `app.close`, `app.notice`, `app.resume`, `app.overlay` (arg: a key of the open dialog's `acts`).

Storage, all under Landfall's own keys and nothing of the tabletop's: `tumult_landfall_v1` (the expedition, as
`LF.Run.serialize` writes it; written after every step, cleared at the summary; skirmishes and the Proving
Ground are never saved) and `tumult_landfall_v1_prefs`.

Settings reach the rest of the page three ways: `LF.App.prefs`; a `lf-prefs` event on `window` whose `detail` is
a copy of them, sent at boot and on every change; and `data-lf-quality` / `data-lf-hints` on `<html>`.

Two page options for checks and bug reports: `index.html?seed=24` plays that seed in every new run, and
`index.html?standin=1` uses the stand-in mission screen even when the real one is loaded.

## 3. `LF.Run` (lf-run.js)

DOM-free, deterministic, no clock; loads in Node through `checks/load.js`. No screen calls a `T.*` run function.
Landfall's own state on a run is `run.lf = { v: 1, mode: 'run'|'skirmish'|'proving', flown, brief, path,
evWho }`, plain data that `T.serializeRun` carries: `path` is the stops the squad chose, in order, and `evWho`
the seat an event's cost fell on.

```
start({ squad: [ids] | 'playnow', seed, route: 'full'|'short', tide: 'rising'|'flood' }) -> run
phase(run)  -> 'map' | 'garage' | 'briefing' | 'mission' | 'reward' | 'haven' | 'event' | 'summary'
mode(run)   -> 'run' | 'skirmish' | 'proving'
map(run)    -> { rows, links, legs, current, open, length, tide, tideName, nextElite, skipNext, lifeline }
choices(run), preview(run, nodeId), choose(run, nodeId) -> { ok, type, phase } | { ok: false, why }
garage(run), vehicles(), pickVehicle(run, i, id), setOut(run), backToGarage(run)
briefing(run) -> { type, word, tier, title, blurb, objective, clock, bonus, place, foes, spawns, vehicles,
                   park, scale, proving, canGarage, ... }
beginMission(run, opts) -> m        LF.newMission(run, spec, opts) when lf-core.js provides it, else T.startMission
endMission(run, m, out?) -> phase   rewards, the Lifeline, wipes, the Heart's bonus; twice is harmless
fake(run, 'won-all'|'won-none'|'lost-clock'|'wiped')     sets the fields endMission reads (stand-in, checks)
reward(run), takeTrait(run, i, cardId, dropId?), skipTrait(run, i), finish(run) -> { ok, phase }
squad(run), pilot(run, i), card(h, id, n), prebuilts(), crystals(run), lanes()
upgrade(run, i, cardId, 'P'|'E'), swapOuts(run, i, reserveId), swapIn(run, i, reserveId, outId|null)
flown(run), setFlown(run, i)
haven(run), rest(run), repair(run), buyGear(run, i, gearId), sellGear(run, i, gi)
event(run), resolveEvent(run, optIdx), eventTake(run, i, cardId), eventPass(run), eventTrade(run, dropId)
summary(run), expedition(run), serialize(run) -> string, deserialize(string) -> run
skirmish(archetype, tier, squad, seed, { kit, vehicles }) -> { run, spec, seed }
proving(squad, seed) -> { run, spec, seed }      provingSpec(run) -> spec
text(s, runOrSquadSize) -> string
STOPS { kind: { word, line } }, ARCHETYPES [9], PLAY_NOW [2 ids], launchedWith, launchError
```

Things worth knowing:

- **The briefing is Landfall's own step.** `T.chooseNode` launches a mission at once; `choose` does a plain
  mission by hand (as engine-run-api.md 2.4 lists) so the briefing can be read first. The check plays a twin
  copy through `T.chooseNode` and compares the two byte for byte.
- **Garage picks** stay on `run.garage` until `beginMission`, so they reach `spec.vehicles`. A skirmish at a
  Crossing has a garage too (`briefing(run).canGarage`, `backToGarage`).
- **One player holds every seat**: `run.party` has one player who owns every pilot, so there is one purse.
  Missions still scale by the number of pilots.
- **The Heart's "every pilot standing"** is set true by `endMission` whenever every pilot stands on a win,
  whatever the squad's size, overriding what the mission reported for that one bonus.
- **A Crossing on every map**: `start` calls `ensureCrossing`, which turns one ordinary middle-row mission into a
  Crossing when the generator made none (none of 120 maps needed it; the check breaks one on purpose).
- **Events** cost the pilot the player flies (`flown`, seat 0 unless changed on the squad or event screen), and
  the result names that pilot where the engine's line says "one pilot".
- **A shortcut's jumped row is not a stop.** The engine marks every stop of a jumped row done; `map` shows them
  as `skipped`, not `done`, and `summary` lists only the stops of `run.lf.path`.
- **What the driver refuses though the engine would allow it**: a point on a card the pilot does not hold or on
  a gear card, a pilot or offer index that does not exist, Rest or Repair when every pilot is at full vitality
  (the engine would still take the 3 omnicrystals), and a save that parses but is not a run (`deserialize`
  throws "this save is not a run that can be played").
- **A vehicle with no ground of its own on the site** is left behind by the engine; the garage and the briefing
  say so (`vehicles[i].usable === false`).
- **Pets** are not fielded: the haven view leaves the adoption out.
- `text` turns round into beat (but "all the way round" into "around"), a pilot's turn into the beat, hero into
  pilot, party into squad, enemy into foe and "the next enemy phase" into "the next downbeat", node into space,
  hp into vitality, the board into the site, the tabletop's crystal and point shorthand into words, "1 beats"
  into "1 beat", and lines written for a pair into lines for the squad that flies.

## 4. What the mission screen must do

`lf-main.js` loads before `lf-screens.js` and `lf-app.js`. It registers its screen at load:

```js
LF.screens = LF.screens || {};
if (typeof LF.screen !== 'function') LF.screen = function (name, def) { if (def) LF.screens[name] = def; return LF.screens[name] || null; };

LF.screen('mission', {
  canvas: true,                       // it draws on canvas#lf-canvas; Escape is its own (the pause menu)
  enter(app, params) { ... },         // app.m is the mission; params.fresh is true only when it has just begun
  html(app) { return '...'; },        // the HUD's markup inside div#lf-ui (may be '' if the HUD builds its own)
  act(app, name, arg) { ... },        // clicks on its own data-act controls; return false to skip the redraw
  leave(app) { ... },                 // stop the frame loop, release the pointer, silence the audio
});
```

- `enter` is called again with no `fresh` when the player comes back (Continue on a saved mission, or returning
  from How to play or Settings opened from the pause menu with `app.go('howto', { back: 'mission' })`). It must
  pick the mission up as it stands in `app.m` (`app.run.mission`), not start a new one.
- When the mission ends, won or lost, call **`LF.App.missionDone(m)`** once. Set on `m` what the run layer reads
  (engine-run-api.md section 4): `m.over`, `m.won`, `m.lost`, `m.round` (beats played), `m.stats.kills`, each
  pilot's `hp` and `downed`, and each `m.bonus[i].achieved`. The shell then shows the reward or the summary.
- The pause menu's "leave" calls **`LF.App.quitMission()`**: an expedition is saved as it stands and Continue
  comes back to it; a skirmish or the Proving Ground is dropped.
- Read `app.prefs` (tempo, focus, quality, volume, hints) at `enter` and listen for `lf-prefs` on `window`.
  `LF.Run.beginMission` already passes `{ beatS: prefs.tempo, focus: prefs.focus, archetype, tier, seed }` to
  `LF.newMission(run, spec, opts)` as its third argument.
- While `canvas: true` is shown, `#lf-ui` lets clicks through to the canvas except on its own children.
- Reusable pieces in `LF.Screens`: `cardHtml(cardView)`, `faceHtml`, `briefingBody(app, briefing)`, `elTag(key,
  n)`, `ic(iconKey)`, `btn`, `toggle`, `page`, `esc`. Card views come from `LF.Run.pilot(run, i).cards`.
- CSS to reuse: `.panel` (two cut corners), `.btn`, `.btn-primary`, `.btn-small`, `.btn-ghost`, `.chip`, `.row`,
  `.kick`, `.sub`, `.el .el-M|C|S|T|O`, `.pip-ap`, `.cry`, `.key`, and the colour variables at the top of
  `style.css`.

### The Proving Ground's spec

`LF.Run.provingSpec(run)` is a spec `T.startMission` accepts as it is, but the engine reads none of its extra
fields. `LF.newMission` must: keep `spec.proving` on the mission; park the five vehicles itself (`spec.park[i]`
on node `spec.parkAt[i]`, no owner); and give `objective.kind === 'free'` an objective that never ends the
mission. There is no clock, no spawn and no bonus goal. The screen ends it with `LF.App.missionDone(m)` (nothing
is paid, the summary says so) or `LF.App.quitMission()`.

## 5. The page

`index.html` holds `canvas#lf-canvas` (fixed, behind everything), `div#lf-backdrop` (the calm dark sea shown
when no mission is drawn) and `div#lf-ui`. It loads, in order: `tumult-engine.js`, `tumult-ui-data.js`,
`land.js`, `render.js`, the sim files (`lf-core`, `lf-site`, `lf-play`, `lf-verbs`, `lf-foes`, `lf-objectives`,
`lf-vehicles`, `lf-shaper`, `lf-bot`, `lf-run`), `lf-view.js`, `lf-hud.js`, `lf-input.js`, `lf-audio.js`,
`lf-main.js`, `lf-screens.js`, `lf-app.js`, then calls `LF.App.boot()`. A file that is missing is skipped. With
no engine bundle the page says how to build it.

`tumult-ui-data.js` is generated by `tools/build-engine.js` beside the engine bundle: the tabletop's
`src/ui/icons.js` and `src/ui/keywords.js`, unchanged (both are data, no DOM). It gives the page
`T.UI.ICON_PATHS` (element symbols, stop symbols, the action point, the omnicrystal) and the keyword glossary.
Without it the screens fall back to a few plain shapes of their own. The fonts in `game/fonts/` are the repo's
Chakra Petch SemiBold and Cinzel Bold with their licences. The page makes no request outside its own folder;
the screens check fails if one is made.

## 6. The checks

```
node prototypes/landfall/checks/run.check.js           the run driver, through LF.Run only
node prototypes/landfall/checks/screens-shot.js        every screen in a real browser (needs playwright)
node prototypes/landfall/checks/screens-shot.js wide   one size: wide 1366x768 | narrow 390x844 | min 360 | max 1920
```

`run.check.js`: three whole expeditions (solo on the Short route, the Play now pair, a trio in a Gale), a wipe,
a loss at the Heart, the Lifeline, a reachable Crossing on 120 maps, garage picks reaching the mission, 81
skirmishes, the Proving Ground's spec, a save and reload at every step ending in the same bytes, and no
"round" left in 69,000 strings. Then the reviewer's checks: an owed Elite rewrites the stop exactly as
`T.chooseNode` does, a loss draws loot as the engine does (wipe, clock, vitality 0 without the flag), a
shortcut's jumped row, what the driver refuses, every option of every event for squads of 1 and 3 from either
seat, a made Crossing played across reloads, skirmish scaling for 1, 2 and 3 pilots, broken saves refused, and
`text` over every card face at every level.

`screens-shot.js` walks title, How to play, Settings, a Crossing skirmish through its garage, the Proving
Ground, Choose squad, the expedition briefing, then a whole expedition by clicking (map, briefing, stand-in
mission, reward with traits taken and passed, points spent, a reserve swap, a haven, an event, the garage, the
summary), Save and leave and Continue across a reload, and a second expedition lost to the Lifeline and a wipe.
On the way it double-clicks every Set course (one stop chosen, nothing begun, no word selected on the screen it
led to), checks the open dialog (the screen behind is inert, the keyboard starts on its title, Escape gives it
back to the control that opened it), and at the haven checks that every control that is off says why, stages a
hurt pilot to rest and repair, buys gear and reloads to see it kept.
A last walk at 360 px runs with `localStorage` throwing (the title says storage is refused, and the expedition
is still there after Save and leave) and then with three saves that cannot be played (not JSON, JSON that is not
a run, a save from a newer game).
It fails on any console error, page error, request outside the folder, HTTP error other than a script not
written yet, sideways overflow, text under 12 px, a control that is not a button, a label that does not fit
its button or breaks a word across lines, a notice lying over the lime button, a second lime button, or a word
of the turn game (round, hero, species, bloodline, node, enemy, hp) or an unfilled value on the page.
