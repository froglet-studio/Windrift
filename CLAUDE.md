# Tumult — working notes for Claude Code

**Froglet's first rule (LOCKED, Garrett, 2026-12-12; outranks everything in this file):** the canon of the Hypersea is Froglet's. Code is open (MIT), fan works are welcome and their makers never need to fear trouble, but the Hypersea's story, world, characters, names and marks are Froglet's alone: never put them under an open license (no Creative Commons, no CC0, no MIT on lore), keep unreleased canon out of this public repo, and remember that nothing a player, tester or session writes is canon until Froglet's final canon gate says so. Full text, said once for every Froglet repo: [Cosmic Shore `Docs/Canon/OWNERSHIP.md`](https://github.com/froglet-studio/Cosmic-Shore/blob/bleeding-edge/Docs/Canon/OWNERSHIP.md). When a change would break it, stop and ask Garrett.

Tumult is a tabletop RPG crossed with a board game, playable in a browser. Its players know it as **Windrift** (Garrett, 2026-12-12); Tumult is the world it is set on. Player-facing text names the game Windrift, and so does the repository, `froglet-studio/Windrift` (renamed from TumultTTG, Garrett, 2026-12-12); the code, file names and storage keys keep `tumult`. It has two jobs, and both matter in every decision:

1. **Be a good game** — fun to replay, at a table or on a screen.
2. **Be a character workshop** — playing it should help Froglet create and understand its pilots and their backstories.

Tumult has two co-owners, **Shombith and Garrett** (2026-11-20). Where this file or the docs say to ask Garrett, either co-owner can answer.

New here? Read `docs/HANDOFF.md` (state of the project), then `docs/ROADMAP.md` (what to build next). `docs/design/` holds the design: `00-pillars.md` is settled; everything else there is a proposal until a co-owner says otherwise.

## Branches (2026-11-20)

`bleeding-edge` → `development` → `main`, as in Cosmic Shore (`docs/BRANCHING_AND_RELEASE.md`). Branch from `bleeding-edge` and open every pull request into `bleeding-edge`; both co-owners push there. `development` is what testers get, and the claude.ai playtest page is rebuilt from it; `main` is the release players get. Promotions are fast-forwards; never commit straight to `development` or `main`.

## Commands

```
npm install            once
npm run dev            dev server at http://localhost:5173 (rebuilds on refresh)
npm run build          → dist/TUMULT.html (single self-contained file) + syntax check
npm run build:playtest → dist/TUMULT.playtest.html: the game plus a panel for testers (mission jump, rule switch, report)
npm run build:server   → server/src/engine.gen.js, the engine the Worker checks pilots and notes with (wrangler runs it)
npm run build:web      → dist/web/: the hosted web version, split into content-named cacheable files (docs/reference/WEB_BUILD.md)
npm run dev:web        the web version on the dev server, service worker included
npm test               all tests (~15 s; includes two full runs through the real UI in jsdom)
npm run check          both builds + test — run before calling any change done
npm run format         Prettier (src/data/ is deliberately excluded)
npm run docs           regenerate docs/reference/CARDS.md and ABILITY_AUDIT.md

node tools/census.js 4000            is any face categorically better or worse? each face's share of plays vs a fair share (~7 min)
node tools/turns.js 10               does every turn offer a decision? idle / forced / open turns per pilot (~3 min)
node tools/sim.js 40                 balance tables for both simulated players and the gap (~75 s; `--player weak` is the 1 s look;
                                     or `40 missions`, `80 runs`, `10 cards`; `--rule VITALITY=28` tries a rules constant)
node tools/mission-log.js vault 2 7  one narrated mission: archetype, tier, seed [heroA heroB] [start|tier kit]
node tools/mission-log.js --save f   carry on from a save (the playtest report's "Copy save") to the mission's end
node tools/ui-drive.js 3 --manual    drive a whole run through the UI by clicking (seed 3)
node tools/canon-pack.js recs.jsonl  storyteller pack from approved canon → dist/canon/ (`--public` updates docs/canon/public.jsonl)
python3 tools/loop_atlas.py --check  the Loop Atlas model is valid and BOARD.md current; moves: propose/plan/develop/start/done/drop
node tools/code-atlas.js build       the Code Atlas beneath the map (docs/loopatlas/CODE.md); the /loop-atlas skill publishes both
```

Tools that take arguments are called with `node` directly, because PowerShell can swallow the `--` that `npm run x -- args` needs.

## Map

```
src/manifest.json         load order — a new source file must be listed here
src/data/cards.js         99 trait cards as data (two faces each, verb recipes)
src/data/world.js         rules constants, gear, boons, bestiary, events, pre-made heroes
src/engine/generators.js  board generators, mission archetypes, the Tide Map
src/engine/engine.js      dice, track, damage, verbs (T.applyEffect), movement, objectives, rounds
src/engine/ai.js          enemy intents + execution; heuristic hero autoplayer (the weak simulated player)
src/engine/lookahead.js   actions as data, the shared evaluation, the look-ahead player (the strong one)
src/engine/scaling.js     how a mission grows with the squad's size and level (T.SCALING)
src/engine/run.js         draft, upgrades, map, rewards, havens, events, save/load
src/engine/bots.js        AI seats: a seat the AI fills or holds for a dropped player, played by the look-ahead player
src/ui/                   screens, SVG board, input (browser only)
src/ui/backend.js         T.Backend: the one seam the online screens reach a server through
src/ui/welcome.js         new players: Play now, the guided first mission, keep your squad, invites (docs/reference/WELCOME.md)
src/ui/audio.js           Cosmic Shore's music and effects, and the Audio studio in Settings (docs/reference/AUDIO.md)
src/ui/telemetry.js       anonymous play data: the events (docs/analytics/EVENT_SCHEMA.json, docs/reference/ANALYTICS.md)
src/ui/account.js         T.Account: guest-first sign-in on Tumult's Worker (inert without T.Server)
server/src/accounts.js    whose accounts: the one Froglet login (froglet-accounts), or src/auth/ until it is switched on
server/src/auth/          the Worker's accounts: guests, Google, Discord, email codes, sessions
src/web/                  the web version's page, service worker, Cloudflare headers, and its Froglet Analytics sender
src/web/backend-worker.js the web version's T.Backend provider: Tumult's Worker (docs/reference/BACKEND.md)
server/                   the online backend: a Cloudflare Worker, live rooms, the Lobby, the store (docs/reference/BACKEND.md)
src/ui/playtest.*         the playtest panel — only in the playtest build; its NOTES are rewritten every release
tools/                    build, dev server, harness, simulators, doc generators, UI driver
test/                     node --test suites
docs/reference/           how the game works today (CARDS.md and ABILITY_AUDIT.md are generated)
docs/design/              where it is going (pillars = settled, the rest = proposals)
docs/loopatlas/           the Loop Atlas: loops as YAML, the work board, how ideas become build orders (PROCESS.md)
docs/archive/v1.0/        the original design bundle — frozen, never edit
```

## How the code is put together

- **No framework, no bundler, no runtime dependencies.** Plain scripts that all attach to one global namespace `T` (`window.T` in the browser, `global.T` in Node). The build concatenates them in manifest order into one HTML file. `tools/load.js` loads the same files in Node.
- **Content is data, rules are verbs.** A card face is `{ n, ap, el, cd, dur, tgt, fx:[{ v:'strike', … }], txt }`. Magnitudes are functions `(P, E) => n`. The engine interprets verbs in `T.applyEffect`. Adding content should rarely need engine code; a new verb must be general enough for cards, gear and enemies alike. Recipes: `docs/reference/EXTENDING.md`.
- **The engine never touches the DOM** and is deterministic for a given seed. Keep it that way — the simulators, the audit and the tests depend on it. Never call `Math.random()` in `src/engine` or `src/data`.
- **Two simulated players measure the game**: the heuristic and the look-ahead player (`docs/reference/PLAYERS.md`). Anything that shows or decides what would happen — a preview, a hint, a planner — works on `T.imagine(m)`, never on the mission: the copy holds no dice to come and no hidden cache. Do not fit `T.EVAL` to the win rates.
- **A run and its mission are plain data** — no functions, no `undefined`, nothing held in two places — so a mission can be copied (`T.clone`), saved mid-round and resumed exactly. A random stream is a number in that state: draw with `T.stream(m.rngs, 'dice')` or `T.runStream(run, 'loot')`, and give a new purpose a stream of its own. `docs/reference/STATE_AND_SAVES.md` has the rules; `test/state.test.js` enforces them. A change to the saved shape raises `T.SAVE_VERSION` and adds a migration and a fixture.
- **UI** lives under `T.UI`: string-template rendering, one delegated click handler keyed on `data-act` / `data-arg`. Saves use `localStorage` keys `tumult_v2_run`, `tumult_v2_meta`, `tumult_v2_tut`, `tumult_v2_ui` for what the mission screen keeps folded, `tumult_v2_look` for the sea theme, accent and motion setting (`src/ui/sea.js`), and `tumult_v2_prefs` for the other settings (the sound levels and soundtrack choices, text size, hints, End Round confirm, contrast; `src/ui/settings.js`); `tumult_v2_meta` also records the places and cards a player has met (`seenPages`, `seenCards`) for the Atlas and the binder; canon notes written in play are kept in `tumult_v2_canon`, the story box's moments, answers and question switch in `tumult_v2_story` (`src/ui/storybox.js`), and the pilots players build in `tumult_v2_heroes`, both apart from any run; the online game a screen is in is `tumult_v2_net`; the anonymous play-data id and counts are `tumult_v2_anon` (and `tumult_v2_anon_queue`, events a closing page could not send); the web version's sign-in session `tumult_v2_account` and its cloud-save mark `tumult_v2_cloud_at` (`docs/reference/BACKEND.md`) (`docs/reference/ACCOUNTS.md`, `docs/reference/ANALYTICS.md`, `docs/reference/CANON.md`, `docs/reference/RUN_AND_ECONOMY.md`).
- The code still says `hero` and `species`; the design docs say *pilot* and *clade*. Do not rename piecemeal — it happens once, in roadmap milestone C1.

## Rules of the game that must not break

Kept from v1.0 on purpose. Most are enforced in `test/engine.test.js` and `test/data.test.js`.

- 15-die pool per hero: pool + banked = 15, always. Roll 4 per turn (3 before 2.29), drawn from the pool: 3 plain dice and 1 element die of the player's choice from the pilot's own (`ROLL_EL`, `h.rollPick`; Garrett, 2026-11-21). Minted dice are temporary and never count.
- Dice (Garrett, 2026-11-14): the plain die is a d20 (Mass, Charge, Space, Time, Omni once each, fifteen AP); each awakened card and each Affinity boon swaps a plain die for its element's d8 (four of its element, one each of the others and Omni); Omni Core swaps one for an ethereal d12 (two of each symbol) (`T.DICE`, `docs/design/10-dice.md`). The element symbols are Cosmic Shore's, shared across Froglet's Hypersea games. Omni pays for any etherion.
- Six-column track: playing either face sends the whole card away for that face's cooldown (after its duration). Every face has a cooldown of at least 1, so a card plays at most once a turn (2.73).
- Every face grows with its card: its text at P 3 / E 3 differs from its first level (2.73).
- Two faces per card. **Physical** costs AP only and scales with P. **Ethereal** costs at least one etherion, and AP on most faces (2.84: an Ethereal face that refunded AP, or that the census showed almost never played, costs 0 AP instead; Garrett, 2026-11-21), and unlocks a capability that scales with E. The capability must be awakened: an Ethereal face cannot be played until its card has E 1 (`T.RULES.ETHEREAL_MIN_E`; Garrett, 2026-11-12), and every hero starts with at least two cards awakened (`START_AWAKE`). Caps: P 3, E 3. Kits: 6 cards to start, 9 at most, never more than 3 from one bloodline; a pilot keeps every trait it earns and flies nine, swapping reserve traits in between missions with no refunds, the dice following the kit (2.107; Garrett, 2026-11-21), and a pilot back from earlier expeditions sets out with the kit and reserve it came home with (2.76).
- **No turn theft.** Control taxes position or efficiency; a controlled unit still acts.
- **No hard counters.** Every state is pressured by several general verbs.
- Deterministic combat, random replenishment. Defence is proactive (no reactions or interrupts). Enemies telegraph their intent before the player acts.

## Ability rules (Garrett's brief — treat as requirements)

1. Every ability is useful somewhere in the journey.
2. No mission may require a particular ability; lacking one must never block progress.
3. No ability may be a one-trick hard counter to one specific problem.
4. Every ability is either a **staple** (straightforward, useful, used often) or a **tool** (usable creatively in many situations).

And for missions: **every encounter's board is different**, and **not every problem is a fight**.

No face settles a recurring problem outright at every level (2.73, `test/data.test.js`): no whole-board reveal, no Shield deleted whatever its size, no squad-wide hazard immunity past this round, no lock-on for the whole mission, no ledge worked from the floor. Make it reach, chip or last as far as the card is upgraded.

Litmus test for any new card, gear, enemy or mission: *can you describe it without naming the one thing it beats or the one thing that beats it?* If not, redesign it as a general verb. `npm run audit` measures these rules for the trait cards, played by the look-ahead player (about a minute; gear and enemy abilities are not audited yet); a change to abilities or missions is not done until the audit has been regenerated and read.

## Working agreements

- Before finishing: `npm run check`, `npm run format`, and `npm run docs` if cards, enemies or missions changed. Commit the regenerated docs with the change.
- A rules change needs a test. A balance change needs before/after numbers from `node tools/sim.js 40` in the commit or PR description.
- Small, reviewable commits on a branch from `bleeding-edge`; open a PR into `bleeding-edge` (squash and merge); CI runs format check, build and tests. Promotions to `development` and `main` follow `docs/BRANCHING_AND_RELEASE.md`. `/ship-preview` does all of this and replies with the review link (https://tumult.pages.dev); `/ship-launch` promotes to `development` and `main` and updates the live page at www.froglet.games/tumult/play/ (`.claude/skills/`).
- Commit messages: `type(scope): summary` (`feat`, `fix`, `refactor`, `chore`, `docs`, `test`, `perf`), imperative, about 72 characters at most, one logical change each — Froglet's git rules, as in Cosmic Shore. Keep the `Co-Authored-By:` and `Claude-Session:` trailers: AI-written work is labelled.
- Two builds, one source. The offline build (`npm run build`) stays one self-contained HTML file that makes no network requests. The hosted web build on froglet.games (2026-11-20) may talk to Froglet's own services (its backend and sign-in Worker, Froglet Analytics) and nothing else, and still plays solo when they are unreachable. The engine stays network-free in both.
- Write for the table as well as the screen: anything the engine does should be explainable in a sentence a player could resolve by hand.
- Design docs are part of the product. When an implementation settles a proposal, update the proposal's status line and move the settled description into `docs/reference/`.
- If two readings of a design are plausible, or a change would touch the pillars, **ask a co-owner (Garrett or Shombith) rather than guessing.**

## This repository is public

Run like Cosmic Shore (Garrett, 2026-11-11): open by default, with the same security rules.

- The canon is Froglet's (the first rule, top of this file): the MIT license covers code only; story, world, characters, names and marks are all rights reserved, and `README.md` says so.
- No secrets: no keys, tokens, passwords, signing material or `.env` files. `.gitignore` blocks the common ones; never force-add past it.
- Changes under `.github/` need a code owner's review (`.github/CODEOWNERS`). Keep workflow tokens read-only unless a job needs more, give extra permissions to that job alone, and pin third-party actions to a commit SHA with the version in a comment.
- No internal material: no links to or text pasted from Froglet's internal notes, no unreleased story beats or named canon characters, no business or schedule details, no personal data. Summarise only what the game needs — `docs/LORE.md` is the working subset.
- Terminology: **Ark**, never "Caddis". **Domains** (Jade, Ruby, Gold) are not factions. In the setting a **squad** is three pilots (the game fields one to five: one pilot a player since 2.124, a player who wants more plays several seats at one screen; missions scale to the squad, `docs/reference/SCALING.md`). People are human plus two **clades**.
- All art must be original or explicitly licensed for this repo; no generated likenesses of real people, no third-party characters or logos.
