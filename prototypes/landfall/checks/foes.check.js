'use strict';
/**
 * Every foe of the bestiary on the land:   node checks/foes.check.js [-v]
 *
 * For each role (T.ENEMIES), with and without its hybrid card, it sets one foe two spaces from a pair of pilots
 * who stand still, and lets six beats run. It asserts that the role has a policy of its own (nothing noted in
 * m.lf.warn), that it shows an intent every beat it can act, that a foe with a blow lands one, that every intent
 * names an ability the foe has, that a JSON copy carries on identically, and that the mission stays plain data.
 * Then each role's choices are printed, beat by beat (-v).
 */
const fs = require('fs');
const path = require('path');
const load = require('./load.js');
const { T, LF } = load();
const K = LF.K;
const VERBOSE = process.argv.includes('-v');
LF.STRICT = true;

let fails = 0;
let count = 0;
function ok(cond, what, detail) {
  count++;
  if (!cond) fails++;
  console.log((cond ? 'ok   ' : 'FAIL ') + what + (detail != null && detail !== '' ? ' :: ' + detail : ''));
  return !!cond;
}
const J = (x) => JSON.stringify(x);
const s = JSON.parse(fs.readFileSync(path.join(load.ROOT, 'docs', 'samples', 'spec.pair.swarm.json'), 'utf8'));
function scene(type, hybrid) {
  const run = T.newRun(17);
  run.party = T.newParty(2);
  for (const id of ['cavitt', 'ossa']) {
    const h = T.heroFromPrebuilt(
      run,
      T.PREBUILTS.find((p) => p.id === id),
    );
    T.awaken(h);
    run.heroes.push(h);
  }
  T.startMap(run);
  const m = LF.newMission(run, s.spec, { archetype: s.archetype, tier: 2, seed: s.seed });
  for (const e of m.enemies) ((e.alive = false), (e.intent = null));
  m.spawns = [];
  m.clock = null;
  m.objective = { kind: 'free' }; // nothing ends the scene but the six beats
  const c = { x: m.lf.site.cx, z: m.lf.site.cz };
  const set = (u, x, z) => {
    u.lf.x = x;
    u.lf.z = z;
    u.lf.y = LF.ground(m, x, z, null);
    u.lf.act = null;
    u.pos = LF.Site.nearestPad(m.lf.site, x, z);
  };
  set(m.heroes[0], c.x, c.z);
  set(m.heroes[1], c.x, c.z + K.SPACE * 0.5);
  for (const h of m.heroes) ((h.hp = h.maxHp = 200), (h.states = {}));
  const e = T.spawnEnemy(m, type, 2, m.heroes[0].pos);
  LF.place(m, e, c.x + K.SPACE * 2, c.z, Math.PI);
  if (!hybrid) e.hy = null;
  if (type === 'heart') e.phase = 1;
  // a level stage: the heroes' own land does not decide what a foe chooses
  LF.attach(m);
  return { m, e };
}
const types = Object.keys(T.ENEMIES);
for (const type of types) {
  for (const hybrid of [false, true]) {
    const { m, e } = scene(type, hybrid);
    if (hybrid && !e.hy) continue;
    const name = `${type}${hybrid ? ' (hybrid card)' : ''}`;
    const role = T.ENEMIES[type].policy;
    const intents = [];
    let badKey = null;
    let copyOk = true;
    let plain = true;
    for (let i = 0; i < m.lf.beatTicks; i++) LF.step(m, []); // the foe came after the beat began: from the next
    const hp0 = m.heroes.reduce((a, h) => a + h.hp, 0);
    for (let beat = 0; beat < 6 && !m.over; beat++) {
      if (e.intent) {
        intents.push(e.intent.label);
        if (!T.enemyAbility(e, e.intent.key)) badKey = e.intent.key;
      } else intents.push('(none)');
      if (beat === 3) {
        const c = JSON.parse(J(m));
        LF.attach(c);
        for (let i = 0; i < m.lf.beatTicks; i++) (LF.step(m, []), LF.step(c, []));
        copyOk = J(m) === J(c);
      } else for (let i = 0; i < m.lf.beatTicks; i++) LF.step(m, []);
      if (/undefined|NaN|Infinity/.test(J(m).replace(/"[^"]*"/g, ''))) plain = false;
    }
    const warn = (m.lf.warn || []).filter((w) => /^(policy|verb)/.test(w));
    ok(
      !warn.length && LF.policy(role),
      `${name}: has a policy of its own (${role}) and nothing was noted`,
      warn.join('; '),
    );
    ok(!badKey, `${name}: every intent names an ability it has`, badKey);
    const acted = intents.filter((x) => x !== '(none)').length;
    ok(acted >= 5, `${name}: shows an intent every beat`, `${acted} of ${intents.length}`);
    // a foe that cannot walk and has only melee blows (the Warden) guards its ground: pilots two spaces off are safe
    const A = Object.values(T.ENEMIES[type].abilities);
    const harms = A.some((a) => a.dmg) && (T.ENEMIES[type].speed > 0 || A.some((a) => a.dmg && a.kind === 'los'));
    const dealt = hp0 - m.heroes.reduce((a, h) => a + h.hp, 0);
    if (harms) ok(dealt > 0, `${name}: lands a blow on pilots who stand still`, `${dealt} damage`);
    ok(copyOk, `${name}: a JSON copy of the mission carries on identically`);
    ok(plain, `${name}: the mission stays plain data`);
    if (VERBOSE) console.log('      ' + intents.join(' | '));
  }
}
console.log(`\n${count - fails}/${count} assertions passed${fails ? ', ' + fails + ' FAILED' : ''}`);
process.exit(fails ? 1 : 0);
