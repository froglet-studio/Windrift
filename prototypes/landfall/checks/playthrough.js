'use strict';
/**
 * Plays whole Landfall runs with the autopilot in every seat, and prints what happened. A tool, not a check:
 * it asserts nothing and always exits 0 unless something throws.
 *
 *   node checks/playthrough.js                        one full run each for a solo pilot, the Play now pair and a trio
 *   node checks/playthrough.js --squad pair --seed 7 --count 5 --route short
 *   node checks/playthrough.js --table --count 20     the win table: every archetype as a single mission, by squad size
 *   node checks/playthrough.js --table --tier 2 --only swarm,elite
 *
 * Options:
 *   --squad solo|pair|trio|all   who flies (all: each in turn). solo is Rosh, pair is the Play now pair, trio adds Marish
 *   --seed N                     the first seed (default 1)
 *   --count N                    how many seeds, from --seed up (default 1; 10 with --table)
 *   --route full|short           the route's length (default full)
 *   --beats N                    a mission is stopped, and lost, after this many beats (default 60)
 *   --table                      single missions instead of runs, and a table of wins by archetype and squad
 *   --tier 1|2|3                 the tier of the table's missions (default 1)
 *   --only a,b                   the table's archetypes (default: all nine)
 *   --quiet                      runs: the route and the result only, no line a mission
 *
 * A run is driven through LF.Run from the squad choice to the summary. The run policy is simple on purpose:
 * the next stop is the open one whose kind the run has visited least; the suggested vehicles are kept; the
 * first trait offered is taken; upgrade points go to the cards the pilot played most (awakening first); the
 * squad rests at a haven when anyone is hurt; an event's first payable option is taken. Each mission is stepped
 * with LF.step, every pilot flown by LF.Bot, until it is over or the beat limit is passed.
 *
 * The functions are exported, so checks/bot.check.js plays its runs through the same code.
 */
const load = require('./load.js');

const SQUADS = { solo: ['cavitt'], pair: 'playnow', trio: ['cavitt', 'ossa', 'marish'] };
const SIZE = { solo: 1, pair: 2, trio: 3 };

/**
 * Step one sited mission to its end with the autopilot in every seat. Returns what happened:
 * { won, why, beats, ticks, standing, pilots, dealt, taken, cmds, refused, refusals, blocked, plays, warn,
 *   unbuilt, botMs, botCalls }. `refused` counts commands the sim turned down ({ t: 'no' } events), `blocked` the
 * times a vehicle told its driver the way was shut (not a refused command), `plays[i][cardId]` what pilot i played.
 */
function playMission(LF, m, opts) {
  opts = opts || {};
  const limit = (opts.beats || 60) * m.lf.beatTicks;
  const out = { won: false, why: '', beats: 0, ticks: 0, standing: 0, pilots: m.heroes.length, dealt: 0, taken: 0, cmds: 0, refused: 0, refusals: {}, blocked: 0, plays: m.heroes.map(() => ({})), warn: [], unbuilt: null, botMs: 0, botCalls: 0 };
  const seat = {};
  m.heroes.forEach((h, i) => (seat[h.uid] = i));
  const foe = (uid) => m.enemies.some((e) => e.uid === uid);
  while (!m.over && out.ticks < limit) {
    const t0 = process.hrtime.bigint();
    const cmds = LF.Bot.all(m, { all: true });
    out.botMs += Number(process.hrtime.bigint() - t0) / 1e6;
    out.botCalls += m.heroes.length;
    out.cmds += cmds.length;
    const events = LF.step(m, cmds);
    out.ticks++;
    for (const e of events) {
      if (e.t === 'hit') {
        if (seat[e.tgt] != null) out.taken += e.n || 0;
        else if (foe(e.tgt)) out.dealt += e.n || 0;
      } else if (e.t === 'play') {
        if (e.kind === 'face' && e.card && seat[e.uid] != null) out.plays[seat[e.uid]][e.card] = (out.plays[seat[e.uid]][e.card] || 0) + 1;
      } else if (e.t === 'no') {
        // a vehicle that meets ground it cannot cross says so once, as a `no` on `drive`: that is not a refused command
        if (e.cmd === 'drive' && !/pilot|vehicle|driver|downed|direction/.test(e.why || '')) out.blocked++;
        else if (e.why === 'the mission is over') continue; // a command of the same tick as the last blow
        else {
          out.refused++;
          const k = (e.cmd || '?') + ': ' + e.why;
          out.refusals[k] = (out.refusals[k] || 0) + 1;
        }
      }
    }
    if (opts.each) opts.each(m, events, cmds);
  }
  out.won = !!m.won;
  out.beats = m.round;
  out.standing = m.heroes.filter((h) => !h.downed && h.hp > 0).length;
  out.warn = (m.lf.warn || []).slice();
  const kind = m.objective ? m.objective.kind : null;
  if (kind && !LF.objective(kind)) out.unbuilt = kind;
  if (out.won) out.why = 'won';
  else if (!out.standing) out.why = 'every pilot down';
  else if (m.clock && m.clock.value <= 0) out.why = 'the clock ran out';
  else if (!m.over) out.why = 'still going after ' + (opts.beats || 60) + ' beats';
  else out.why = 'lost';
  return out;
}

/** The open stop whose kind this run has visited least (the first of them). */
function pickStop(R, run, seen) {
  let best = null;
  let bestN = Infinity;
  for (const c of R.choices(run)) {
    const type = c.preview ? c.preview.type : R.preview(run, c.id).type;
    const n = seen[type] || 0;
    if (n < bestN) ((best = c.id), (bestN = n));
  }
  return best;
}
/** Spend every pilot's upgrade points on the cards it has played most: awaken first, then E and P in turn. */
function train(R, run, played) {
  let spent = 0;
  R.squad(run).forEach((p) => {
    let left = p.up;
    const count = played[p.i] || {};
    const cards = p.cards.filter((c) => c.kind === 'trait').sort((a, b) => (count[b.id] || 0) - (count[a.id] || 0));
    let guard = 0;
    while (left > 0 && guard++ < 40) {
      let done = false;
      for (const c of cards) {
        const first = !c.awake || c.e < c.p ? 'E' : 'P';
        const r = R.upgrade(run, p.i, c.id, first).ok || R.upgrade(run, p.i, c.id, first === 'E' ? 'P' : 'E').ok;
        if (!r) continue;
        const now = R.pilot(run, p.i).cards.find((x) => x.id === c.id);
        if (now) ((c.p = now.p), (c.e = now.e), (c.awake = now.awake));
        done = true;
        break;
      }
      if (!done) break;
      left--;
      spent++;
    }
  });
  return spent;
}

/**
 * One run from the squad choice to the summary. opts: { squad, seed, route, beats, tide }. Returns
 * { run, summary, route: [words], missions: [{ n, archetype, tier, title, ...playMission's result }], won }.
 */
function playRun(LF, opts) {
  const R = LF.Run;
  const run = R.start({ squad: opts.squad, seed: opts.seed, route: opts.route || 'full', tide: opts.tide });
  const route = [];
  const missions = [];
  const seen = {};
  const played = run.heroes.map(() => ({}));
  let guard = 0;
  while (R.phase(run) !== 'summary') {
    if (guard++ > 400) throw new Error('the run does not end (phase ' + R.phase(run) + ')');
    const ph = R.phase(run);
    if (ph === 'map') {
      const id = pickStop(R, run, seen);
      const r = R.choose(run, id);
      if (!r.ok) throw new Error('a stop was refused: ' + r.why);
      seen[r.type] = (seen[r.type] || 0) + 1;
      route.push(r.type);
    } else if (ph === 'garage') {
      const r = R.setOut(run); // the suggested vehicles are kept
      if (!r.ok) throw new Error('could not set out: ' + r.why);
    } else if (ph === 'briefing') {
      R.beginMission(run, { beatS: opts.beatS || 6 });
    } else if (ph === 'mission') {
      const m = run.mission;
      const b = R.briefing(run);
      const res = playMission(LF, m, opts);
      res.n = missions.length + 1;
      res.archetype = m.archetype;
      res.tier = m.tier;
      res.title = (b && b.title) || m.archetype;
      res.plays.forEach((pl, i) => Object.keys(pl).forEach((id) => (played[i][id] = (played[i][id] || 0) + pl[id])));
      missions.push(res);
      route[route.length - 1] += res.won ? ' (won)' : ' (lost)';
      R.endMission(run, m);
    } else if (ph === 'reward') {
      const rw = R.reward(run);
      (rw.pilots || []).forEach((p) => {
        if (p.picked) return;
        const c = (p.offers || [])[0];
        const r = c ? R.takeTrait(run, p.i, c.id, (c.drops || [])[0]) : { ok: false };
        if (!r.ok) R.skipTrait(run, p.i);
      });
      train(R, run, played);
      const f = R.finish(run);
      if (!f.ok) throw new Error('could not leave the reward: ' + f.why);
    } else if (ph === 'haven') {
      if (R.haven(run).hurt) R.rest(run);
      train(R, run, played);
      const f = R.finish(run);
      if (!f.ok) throw new Error('could not leave the haven: ' + f.why);
    } else if (ph === 'event') {
      const ev = R.event(run);
      const o = ev.options.find((x) => x.can);
      if (!o) throw new Error('no option of the event can be taken');
      const r = R.resolveEvent(run, o.i);
      if (!r.ok) throw new Error('the event option was refused: ' + r.why);
      const fu = R.event(run).followup;
      if (fu && fu.kind === 'cardPick') {
        const offer = fu.offer.find((x) => x.takers.length);
        if (!offer || !R.eventTake(run, offer.takers[0].i, offer.card.id).ok) R.eventPass(run);
      } else if (fu && fu.kind === 'tradeCard') R.eventPass(run);
      else if (fu && fu.kind === 'respec') train(R, run, played);
      const f = R.finish(run);
      if (!f.ok) throw new Error('could not leave the event: ' + f.why);
    } else throw new Error('unknown phase ' + ph);
  }
  const summary = R.summary(run);
  return { run, summary, route, missions, won: !!summary.won };
}

/** One single mission of an archetype (LF.Run.skirmish), played to its end. */
function playSkirmish(LF, archetype, tier, squad, seed, opts) {
  const sk = LF.Run.skirmish(archetype, tier, squad, seed);
  const m = LF.Run.beginMission(sk.run, { beatS: (opts && opts.beatS) || 6 });
  const res = playMission(LF, m, opts);
  res.archetype = archetype;
  res.tier = tier;
  res.seed = seed;
  LF.Run.endMission(sk.run, m);
  return res;
}

/* ───────────────────────────── printing ───────────────────────────── */
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);
const missing = (warn) => warn.filter((w) => /^(objective|policy|verb|vehicle|site)[: ]/.test(w));
function missionLine(r) {
  const lost = r.won ? 'won' : 'lost: ' + r.why + (r.unbuilt ? " (objective '" + r.unbuilt + "' is not built)" : '');
  const miss = missing(r.warn);
  const other = r.warn.filter((w) => !miss.includes(w));
  return (
    `  ${lpad(r.n, 2)}. ${pad(r.archetype, 9)} T${r.tier}  ${lpad(r.beats, 2)} beats  ${pad(lost, 58)} standing ${r.standing}/${r.pilots}  dealt ${lpad(r.dealt, 3)}  taken ${lpad(r.taken, 3)}` +
    (r.refused ? `  refused ${r.refused}/${r.cmds}` : '') +
    (miss.length ? `\n        not built: ${miss.join(', ')}` : '') +
    (other.length ? `\n        warnings: ${other.join(' | ')}` : '')
  );
}
function printRun(name, seed, res, quiet) {
  const s = res.summary;
  console.log(`\n${name}, seed ${seed}: ${res.run.heroes.map((h) => h.name).join(', ')}`);
  if (!quiet) res.missions.forEach((r) => console.log(missionLine(r)));
  console.log('  route:  ' + res.route.join(' > '));
  const wonN = res.missions.filter((r) => r.won).length;
  console.log(`  result: ${s.won ? 'the expedition is won' : s.wiped ? 'lost: the squad was wiped out' : 'lost'}; ${wonN} of ${res.missions.length} missions won, ${s.kills} foes destroyed, ${s.beats} beats` + (s.lifelineUsed ? ', the Lifeline was used' : ''));
}
/** The win table: every archetype as a single mission, `count` seeds each, for each squad. Returns the rows. */
function table(LF, opts) {
  const R = LF.Run;
  const archetypes = opts.only && opts.only.length ? opts.only : R.ARCHETYPES;
  const names = opts.squads || ['solo', 'pair', 'trio'];
  const rows = [];
  for (const a of archetypes) {
    const row = { archetype: a, cells: {}, missing: [], unbuilt: null };
    for (const name of names) {
      const cell = { wins: 0, n: 0, beats: 0, why: {}, refused: 0, cmds: 0 };
      for (let i = 0; i < opts.count; i++) {
        const r = playSkirmish(LF, a, opts.tier || 1, SQUADS[name], opts.seed + i, opts);
        cell.n++;
        cell.beats += r.beats;
        cell.refused += r.refused;
        cell.cmds += r.cmds;
        if (r.won) cell.wins++;
        else cell.why[r.why] = (cell.why[r.why] || 0) + 1;
        if (r.unbuilt) row.unbuilt = r.unbuilt;
        for (const w of missing(r.warn)) if (!row.missing.includes(w)) row.missing.push(w);
      }
      row.cells[name] = cell;
    }
    row.missing.sort();
    rows.push(row);
  }
  return rows;
}
function printTable(rows, opts) {
  const names = Object.keys(rows[0].cells);
  console.log(`\nWins by archetype and squad: single missions, tier ${opts.tier || 1}, seeds ${opts.seed} to ${opts.seed + opts.count - 1} (${opts.count} each)\n`);
  console.log(pad('archetype', 10) + names.map((n) => pad(n, 22)).join('') + 'not built (from m.lf.warn)');
  for (const row of rows) {
    const cells = names.map((n) => {
      const c = row.cells[n];
      const why = Object.keys(c.why)
        .map((k) => (k === 'the clock ran out' ? 'clock' : k === 'every pilot down' ? 'wiped' : k.startsWith('still going') ? 'limit' : k) + ' ' + c.why[k])
        .join(', ');
      return pad(`${lpad(c.wins, 2)}/${c.n}` + (why ? ` (${why})` : ''), 22);
    });
    console.log(pad(row.archetype, 10) + cells.join('') + (row.missing.join(', ') || '-'));
  }
  const all = rows.flatMap((r) => names.map((n) => r.cells[n]));
  const refused = all.reduce((a, c) => a + c.refused, 0);
  const cmds = all.reduce((a, c) => a + c.cmds, 0);
  console.log(`\ncommands issued ${cmds}, refused ${refused}`);
}

function args(argv) {
  const o = { squad: 'all', seed: 1, count: null, route: 'full', beats: 60, table: false, tier: 1, only: null, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--squad') o.squad = next();
    else if (a === '--seed') o.seed = +next();
    else if (a === '--count') o.count = +next();
    else if (a === '--route') o.route = next();
    else if (a === '--beats') o.beats = +next();
    else if (a === '--tier') o.tier = +next();
    else if (a === '--only') o.only = next().split(',');
    else if (a === '--table') o.table = true;
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error('unknown option ' + a + ' (see the head of checks/playthrough.js)');
  }
  if (o.squad !== 'all' && !SQUADS[o.squad]) throw new Error('--squad is solo, pair, trio or all');
  if (!(o.seed === o.seed) || (o.count != null && !(o.count >= 1))) throw new Error('--seed and --count are numbers');
  if (o.count == null) o.count = o.table ? 10 : 1;
  return o;
}
function main() {
  const o = args(process.argv.slice(2));
  if (o.help) {
    console.log(require('fs').readFileSync(__filename, 'utf8').split('*/')[0].replace(/^'use strict';\n\/\*\*\n?/, ''));
    return;
  }
  const { LF, from } = load();
  if (!LF.Bot || !LF.Run) throw new Error('the autopilot or the run driver did not load (skipped: ' + from.skipped.join(', ') + ')');
  const names = o.squad === 'all' ? ['solo', 'pair', 'trio'] : [o.squad];
  if (o.table) {
    o.squads = names;
    printTable(table(LF, o), o);
    return;
  }
  let ms = 0;
  let calls = 0;
  for (const name of names)
    for (let i = 0; i < o.count; i++) {
      const res = playRun(LF, { squad: SQUADS[name], seed: o.seed + i, route: o.route, beats: o.beats });
      printRun(name, o.seed + i, res, o.quiet);
      res.missions.forEach((r) => ((ms += r.botMs), (calls += r.botCalls)));
    }
  if (calls) console.log(`\nthe autopilot cost ${(ms / calls).toFixed(4)} ms a tick for each pilot, on average`);
}

module.exports = { SQUADS, SIZE, playMission, playRun, playSkirmish, table, printTable, missionLine, train, pickStop };
if (require.main === module) main();
