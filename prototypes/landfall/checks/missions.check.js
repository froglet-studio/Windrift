'use strict';
/**
 * Every sample mission, flown by the autopilot in every seat:   node checks/missions.check.js [-v]
 *
 * The 18 samples (nine archetypes, solo and pair) are played to their end, at most 30 beats each. It asserts that
 * each ends, that nothing a mission asked for was missing (no verb, policy or objective noted in m.lf.warn), that
 * every archetype is won at least once, and that the objective's own counters agree with the outcome. The win
 * or loss of each is printed: a loss is not a failure (a hard mission may beat the autopilot), a mission that
 * cannot be won is.
 */
const fs = require('fs');
const path = require('path');
const load = require('./load.js');
const { T, LF } = load();
const VERBOSE = process.argv.includes('-v');

let fails = 0;
let count = 0;
function ok(cond, what, detail) {
  count++;
  if (!cond) fails++;
  console.log((cond ? 'ok   ' : 'FAIL ') + what + (detail != null && detail !== '' ? ' :: ' + detail : ''));
  return !!cond;
}
const ARCH = ['swarm', 'vault', 'hidden', 'salvage', 'survey', 'cascade', 'crossing', 'elite', 'boss'];
const won = {};
for (const who of ['solo', 'pair'])
  for (const a of ARCH) {
    const s = JSON.parse(fs.readFileSync(path.join(load.ROOT, 'docs', 'samples', `spec.${who}.${a}.json`), 'utf8'));
    const run = T.newRun(5);
    const ids = who === 'pair' ? ['cavitt', 'ossa'] : ['cavitt'];
    if (ids.length > 1) run.party = T.newParty(ids.length);
    for (const id of ids) {
      const h = T.heroFromPrebuilt(
        run,
        T.PREBUILTS.find((p) => p.id === id),
      );
      T.awaken(h);
      run.heroes.push(h);
    }
    T.startMap(run);
    const m = LF.newMission(run, s.spec, { archetype: s.archetype, tier: s.tier, seed: s.seed });
    const max = 30 * m.lf.beatTicks;
    for (let t = 0; t < max && !m.over; t++) LF.step(m, LF.Bot.all(m, { all: true }));
    const warn = (m.lf.warn || []).filter((w) => /^(verb|policy|objective):/.test(w));
    const ob = m.objective;
    const name = `${who} ${a} (${ob.kind})`;
    ok(m.over, `${name}: ends within 30 beats`, `beat ${m.round}, ${m.won ? 'won' : m.lost ? 'lost' : 'running'}`);
    ok(!warn.length, `${name}: nothing it asked for was missing`, warn.join('; '));
    if (m.won) {
      won[a] = true;
      const counted =
        ob.kind === 'hold'
          ? ob.held >= ob.need
          : ob.kind === 'kill'
            ? !T.liveEnemies(m).some((e) => e.type === ob.target)
            : (ob.done || 0) >= (ob.need || 1);
      ok(counted, `${name}: the objective's counters agree with the win`, JSON.stringify(ob).slice(0, 120));
    }
    if (VERBOSE)
      console.log(
        '      ' +
          m.log
            .slice(-4)
            .map((l) => l.text || l)
            .join(' | '),
      );
  }
for (const a of ARCH) ok(won[a], `${a}: the autopilot wins it at least once`);
console.log(`\n${count - fails}/${count} assertions passed${fails ? ', ' + fails + ' FAILED' : ''}`);
process.exit(fails ? 1 : 0);
