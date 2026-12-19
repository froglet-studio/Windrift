# The Shaper (`game/lf-shaper.js`)

Every pilot carries eight casts that reshape the land, two for each element (DESIGN.md §4), and card faces and
foes leave smaller marks on it as they fight. This file is both. It is a sim file: no DOM, no chance, no clock,
and its state is plain data in the mission.

Check it with `node checks/shaper.check.js` (110 assertions, a few seconds; `--only shapes,units` runs some
sections). Every number on this page is one that check measures and prints.

## What a cast is

- **Price**: one banked etherion of the cast's element, or an Omni. Taken by the engine's own `T.canPay` /
  `T.pay` (the exact face first, then Omni); the spent die goes back to the pool, so pool + banked stays 15.
- **Reach**: the point must be within 2.5 spaces (20 m) of the caster, measured flat. No line of sight is needed.
- **Instant**: the land starts to move on the tick the command lands. There is no wind-up and no act on the
  caster, so a cast can be made while walking or in the middle of a Dash.
- **No damage**: nothing here calls `LF.hurt`. A Shove or Twist in heavy gravity hurts nobody either: the
  shove the core starts is marked as harmless.
- **Refused, with a reason, changing nothing**:

| Reason | When |
|---|---|
| `unknown cast` | `cast` is not one of the eight |
| `downed` | the caster is down |
| `inside a vehicle` | the caster is in a seat |
| `no ground point` | `tx` or `tz` is missing or not a number |
| `off the map` | the point is outside 0..1 |
| `out of reach` | the point is more than 2.5 spaces from the caster |
| `needs M (or Omni)` | no banked die of the element and no Omni (`M`, `C`, `S` or `T`) |

The command is ARCHITECTURE.md's: `{ t: 'shape', uid, cast, tx, ty, tz, dx, dy, dz }`. `(dx, dz)` is the aim's
heading (as `lf-input.js` sends it, the line from the pilot to the cursor); without one the heading is from
the caster to the point, and failing that the way the caster faces. `ty` is the cursor's height, used to find
the right floor when the point is in a tunnel.

A cast that is carried out says `<name> casts <Cast>.` in the log and emits the contract's `play` event with
`kind: 'shape'` (`{ t: 'play', uid, kind: 'shape', card: null, face: null, name, cast, el, x, y, z, target:
null }`), besides the `land` event `LF.castLand` emits for each source.

## The eight casts

Measured on the Elite sample (pad 1), in metres; 30 ticks are a second. `r`, `p` and `lift` are what
`LF.castLand` is given: radius, strength, and how far the cast's centre is put above (+) or below (-) the
ground. They are in `LF.Shaper.LAND`.

| Cast | El | Key | Given to the land | What it makes | Settles | Walking |
|---|---|---|---|---|---|---|
| **Raise** | M | Z | `raise` r 0.036, p 0.8, lift +0.02 | a mound 2.56 high, 3.05 across at half height, 2.95 across at eye height | 38 ticks | +1.6 s over the top, nothing to go round |
| **Blast** | M | Shift Z | `blast` r 0.02, p 0.4, lift -0.0192 | a crater 2.79 deep, 3.65 across at half depth, 5.65 at the lip | 19 ticks | +2.1 s through the middle, +1.8 s 0.8 m off it; out from the bottom in 76 ticks (44 on the flat) |
| **Rift** | C | X | `rift` r 0.05, p 0.2, centred 6 m along the aim | a trench 12.8 long (deeper than 0.5), 2.28 deep, 1.9 wide at half depth; it starts 0.35 m behind the point | 19 ticks | +2.2 s at the middle, +1.9 s at 10 m, +1.5 s at 2 m; out of its side in 74 ticks |
| **Shatter** | C | Shift X | three `rift` cracks (r 0.022, p 0) from 2 m out, the first along the aim, then `shatter` r 0.07, p 0.15 | cracks 1.3 deep within 4.5 m of the point, nothing raised more than 0.2, the land 9 m away untouched | 20 ticks | +0.6 to +1.1 s, whichever way it is crossed |
| **Bore** | S | C | `bore` r 0.0222, p 0.25, lift +0.011, level | a tunnel 11.0 long in solid ground (1.6 m behind the point to 9.4 m past it), radius 1.24 at the middle and 0.9 near the ends | 19 ticks | walked at a jog; see below |
| **Shove** | S | Shift C | `shove` r 0.15, p 1, level along the aim | the ground at the point slides 7.5 m along the aim; everyone within 1 space of the point is shoved 1 space | 26 ticks | |
| **Melt** | T | V | `melt` r 0.08, p 1 | a Raise mound 2.56 -> 0.63; a Blast crater -2.79 -> -0.01; a Rift's deepest -2.28 -> -0.18; untouched ground moves at most 0.43 | 110 ticks | |
| **Twist** | T | Shift V | `twist` r 0.091, p 0.098 | the land turns anticlockwise seen from above: 0.796 rad at the point, 0.68 at 4 m, 0.39 at 8 m, nothing past 14.5 m | 32 ticks | |

Notes, cast by cast:

- **Raise** stops the line of sight between two standing pilots either side of it (both ways) and shelters
  the pilot downwind of it from the wind; five metres to the side the two see each other again. Whoever stands
  on the point rides it up (the check: a pilot +2.26 m, a Bulwark +2.06 m). Under water it is an island: on a
  bed 0.41 m under the Salvage's water the top stands 2.14 m clear.
- **Blast** drops whoever stands on the point into the crater: they fall (the core's `fall`), are never inside
  the ground, and walk out.
- **Rift** runs from the point along the aim, never behind it.
- **Shatter** is three cracks and then the land engine's own roughening over them. The roughening alone moved
  flat pad ground by 0.3 m and cost a walker nothing, so it is kept faint and the cracks carry the cast. It also
  makes marks already there rougher and deeper: a Blast crater shattered four times is 5.5 m deep, and a walker
  still climbs out of it (186 ticks).
- **Bore** is level, whatever the pitch of the aim. It opens at the foot of the first wall between the caster
  and the point (ground that stands more than eye height above the walker 1.5 m ahead), at the level of the
  ground in front of that wall; with no wall on the way it opens at the point. So a pilot who points at the top
  of a ledge gets a tunnel through its foot: through the Survey's plateau (3.5 m high, 7.5 m through) it has
  2.7 m of headroom, its floor stays within 0.22 m of the mouth's level, and a pilot walks under the plateau
  and out of the far side in 112 ticks for 14 m (105 on the flat). Through a Raise mound it cuts a level way
  (over the mound +1.6 s, through it +0.0 s). On open ground it is only a level groove.
- **Shove** moves units through `LF.shoveUnit`, 1 space along the aim, so the core's rules of a shove hold: the
  Anchored hold, the fence stops it, and light gravity adds a space (2 spaces on the Swarm). Heavy gravity's
  damage is not dealt: a cast deals none. Hovering and riding bodies are not on the ground and are left alone.
  The caster goes too if it stands within a space of the point.
- **Twist** carries every standing unit within 14.5 m round the point by the angle the land turns where it
  stands (`LF.Shaper.turnAt(distance)`), through `LF.shoveUnit` along the chord, and turns its facing by the
  same angle. Measured: a pilot 4 m out turned 0.680 rad where the land turns 0.680; a foe 8 m out 0.385 for
  0.387. The Anchored hold. The source the land engine keeps has strength 0.098 and radius 0.0909: inside the
  gentle limit (at most 0.1, at least 0.09).
- **Melt** undoes: it lowers what was raised and fills what was dug, toward the untouched shape.

`LF.Shaper.CASTS` is the table as data, one entry a cast:
`{ cast, n, name, el, key, shift, keys, price: { el, n: 1 }, reach: 2.5, txt, zone, land }`. `key` is the letter
(`'Z'`), `shift` says whether Shift is held, `keys` is both in words (`'Shift Z'`), `txt` is one sentence a
player can resolve at a table, `zone` is the ground the view draws when the cast is armed.

`LF.Shaper.aim(m, uid, cast, cursor)` answers in `LF.aim`'s shape (`{ ok, why, target, ally, x, z, y, reach,
zone }`) for the view and the HUD. The point is not pulled back to the reach: beyond it the answer is `ok:
false, why: 'out of reach'`, with the point and its zone still given. For a Bore the point returned is the
mouth.

## Marks

`LF.Shaper.mark(ctx, fx)` is called by `lf-play.js` after each effect of a play; `LF.Shaper.foeMark(m, foe,
intent, x, z)` is for `lf-foes.js` to call when a foe's blow lands (the ground it was planted on; the foe's own
place when `x, z` are left out; `intent` may be the ability's key). Both go through `LF.castLand`, never throw
into a play (a fault is noted once in `m.lf.warn`, or thrown under `LF.STRICT`), and return quietly when the
budget says no.

| What happened | Mark | Given to the land | Measured |
|---|---|---|---|
| `strike` of kind `area` (around the striker) or `nodeArea` (at the ground point), 3 damage or more | a crater in proportion to the damage | `blast` r 0.012 + 0.0015 a point of damage (0.03 at most), p 0.3 | 3 damage: 1.09 deep, 3.25 across; 6: 1.26 and 3.90; 12: 1.52 and 5.20 |
| `force` of 2 spaces or more, on a unit that went | a short groove along the way it goes, from where it stood | `rift` r 0.02 + 0.004 a space past 2 (0.03 at most), p 0 | 2 spaces: 1.02 deep, 4.95 long |
| `shield` (a ward, a Brace), with a foe within 4 spaces | a low berm 2.6 m from the pilot, on that foe's side | `raise` r 0.016, p 0.4, lift +0.004 | 0.71 high: it blocks no sight and gives no shelter |
| `blink`, a blow on one foe, a small area blow, every other verb | nothing | | |
| the Brute's Slam | a crater on the planted spot | `blast` r 0.02, p 0.4, lift -0.006 | 1.65 deep |
| the Bulwark's Quake | the land engine's transient wave | `quake` r 0.12, p 0.6 | 1.13 m of swell 4 m away, then nothing: no source is kept |
| the Warden's Brace, the Bulwark's Brace | a berm on the side the nearest pilot is on | `raise` r 0.024, p 0.5, lift +0.008 | 1.24 high, 2.4 m from the foe |
| the Heart's Crush | a pit a pilot can walk out of | `blast` r 0.03, p 0.5, lift -0.012 | 2.47 deep; out in 60 ticks |
| the Heart's second phase | the site shakes, once | `quake` r 0.2, p 1 | 1.41 m of swell 10 m away, then nothing |
| every other foe blow | nothing | | |

The element a play paid cuts the mark (`LF.Shaper.MARK_EL`): **Mass** a quarter bigger, **Charge** sharper
(strength +0.2), **Space** wider and shallower (radius x 1.15, strength -0.15), **Time** smaller (x 0.85) and in
sand, which slumps soft. A Physical face or a plain basic pays no element. The tables are data:
`LF.Shaper.FACE_MARKS` (verb to mark), `LF.Shaper.FOE_MARKS` (`'<type>.<ability key>'` to mark) and
`LF.Shaper.MARKS` (the shapes).

The Heart's second phase is noticed by the Shaper itself: the first mark or foe blow after a boss reaches
phase 2 shakes the site (`LF.Shaper.shake(m, x, z)`, or `foeMark(m, heart, { key: 'phase2' })` to ask for it).

### The budget

- No more than **4 marks a beat** (`LF.Shaper.MARKS_A_BEAT`), pilots and foes together. The count is
  `m.lf.shaper.marks`, reset when `m.round` changes.
- **None on a crowded tile**: a mark is skipped when any of the land engine's 16 x 16 map tiles under it already
  carries 32 sources (`LF.Shaper.CROWD`; the GPU reads 40 a tile). The count is the land engine's own index
  (`set.reindex()`, read through `LF.Shaper.crowdAt`).
- **A player's cast is never counted and never skipped.**
- Marks skipped are counted in `m.lf.shaper.skipped`.
- When the list first passes 256 sources and the oldest heal, the log says once: *"The land holds 256 marks.
  From now on each new one lets the oldest heal over."* (a `say` event; `m.lf.flags.landForgets`).

In the check's scripted fight (the pair on the Elite site for nine beats, a Brace whenever one can be paid, an
area blow every second, and every foe blow reported) 32 marks were left, never more than 4 in a beat, 126 were
skipped, and the land held 34 sources at most. Three hundred casts in one mission leave no NaN anywhere, heal
158 old sources, give the notice once (on cast 185), and afterwards ten beats still step in 0.15 s and a beat
with 40 more casts in 0.06 s (the core's budget for each is 3 s).

## State

Plain data in the mission, made by the first mark:

```
m.lf.shaper = { beat, marks, skipped, shook }   // this beat's number and count, marks skipped so far, the shake done
m.lf.flags.landForgets = 1                      // the notice was given
```

Nothing else is kept. A mission copied through JSON in the middle of a cast (the land still moving, three
units mid-shove) and attached carries on exactly as the original: the same state, events and land for 216 more
ticks of casts, marks and walking; the same commands from the same start give the same mission byte for byte.

## What the check places a cast on

All eight casts, a second pilot standing on the point: on the fence line, beyond the fence with a pilot against
it, in a corner of the fence, at the edge and in the corner of the map, under water, on the edge of a ledge, on
a prop, under a vehicle with a pilot aboard, and under a foe; and all eight on a point crowded with two pilots
and three foes in heavy gravity. Each is carried out, the land stays a number, nobody is hurt, and every body
ends on the ground inside the fence.

## Limits

- A vehicle is not moved by a Shove or a Twist; it stays where it is and follows the ground under it up and
  down, riders and all (the core's doing). A cast under a parked vehicle can therefore leave it in a crater or
  on a mound.
- A prop is never moved: after a Raise under the Swarm's burrow its stored height is 2.5 m from the ground.
- A Bore into raised land (a big hill made by `raise`) is shorter than in the site's own rock, and where less
  than about 3.5 m of earth is over it the roof opens into a cutting: into a 7 m hill it was a cutting that
  became a tunnel 7.25 m past the point.
- Shove's land slide falls off with distance (7.5 m at the point, about 5 m at 8 m), while units go exactly one
  space if they stand within a space and not at all outside it.
- A Shatter is four sources and four `land` events; every other cast is one.
- `lf-foes.js` does not call `LF.Shaper.foeMark` yet. Until it does, no foe marks the land in play.
