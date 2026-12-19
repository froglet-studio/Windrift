'use strict';
/**
 * Every trait face on the land:   node checks/verbs.check.js [-v]
 *
 * For every card in the game (T.CARD: trait cards and gear cards), both faces at P 3 / E 3, it sets up one
 * small scene (one pilot, an ally, two foes, on the solo Swarm's site), plays the face through LF.exec with
 * LF.STRICT on, and asserts that the play was taken, that no verb it uses is missing or threw, that the mission
 * is still plain data a JSON copy carries on from. The last lines list the faces this scene could not play,
 * and why (worth a look, not a failure).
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
  if (!cond || VERBOSE)
    console.log((cond ? 'ok   ' : 'FAIL ') + what + (detail != null && detail !== '' ? ' :: ' + detail : ''));
  return !!cond;
}
const J = (x) => JSON.stringify(x);
const s = JSON.parse(fs.readFileSync(path.join(load.ROOT, 'docs', 'samples', 'spec.pair.swarm.json'), 'utf8'));
function base() {
  const run = T.newRun(11);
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
  const m = LF.newMission(run, s.spec, { archetype: s.archetype, tier: s.tier, seed: s.seed });
  const live = m.enemies.filter((e) => e.alive);
  for (const e of live.slice(2)) ((e.alive = false), (e.intent = null));
  m.spawns = [];
  const [h, a] = m.heroes;
  const set = (u, x, z) => {
    u.lf.x = x;
    u.lf.z = z;
    u.lf.y = LF.ground(m, x, z, null);
    u.lf.act = null;
    u.pos = LF.Site.nearestPad(m.lf.site, x, z);
  };
  const c = { x: m.lf.site.cx, z: m.lf.site.cz };
  set(h, c.x, c.z);
  set(a, c.x - K.MELEE * 0.6 - h.lf.r * 2, c.z);
  const foes = m.enemies.filter((e) => e.alive);
  set(foes[0], c.x + h.lf.r + foes[0].lf.r + K.MELEE * 0.3, c.z);
  if (foes[1]) set(foes[1], c.x + K.SPACE * 1.5, c.z + K.SPACE * 0.6);
  return m;
}
const B = base();
const copy = (m) => {
  const c = JSON.parse(J(m));
  LF.attach(c);
  return c;
};
const quiet = {};
let played = 0;
const ids = Object.keys(T.CARD).filter((id) => !T.CARD[id].pet);
for (const id of ids) {
  const card = T.CARD[id];
  for (const fk of T.faceKeys(id)) {
    const face = card[fk];
    if (!face || !face.fx) continue;
    const m = copy(B);
    const h = m.heroes[0];
    const ally = m.heroes[1];
    const foe = m.enemies.find((e) => e.alive);
    h.cards = [id];
    h.up[id] = [3, 3];
    h.track = [];
    T.mint(h, 'AP', 8);
    T.mint(h, 'O', 4);
    const tgt = face.tgt || 'self';
    const cmd = { t: 'face', uid: h.uid, card: id, face: fk };
    if (/^foe/.test(tgt)) Object.assign(cmd, { target: foe.uid, tx: foe.lf.x, tz: foe.lf.z });
    else if (/^ally/.test(tgt))
      Object.assign(cmd, { ally: ally.uid, target: ally.uid, tx: h.lf.x, tz: h.lf.z + K.SPACE });
    else if (/^node/.test(tgt)) Object.assign(cmd, { tx: h.lf.x, tz: h.lf.z + K.SPACE });
    if (/^ally_throw/.test(tgt)) cmd.tx = h.lf.x - K.SPACE;
    const what = `${card.name} / ${face.n} (${fk}, ${tgt})`;
    let r;
    try {
      r = LF.exec(m, cmd);
    } catch (err) {
      ok(
        false,
        what + ': played without throwing',
        err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : String(err),
      );
      continue;
    }
    if (!r || !r.ok) {
      // a face whose play the land refuses here is listed, not failed: some need what this scene lacks
      (quiet['(refused: ' + ((r && r.why) || '?') + ')'] =
        quiet['(refused: ' + ((r && r.why) || '?') + ')'] || []).push(what);
      continue;
    }
    played++;
    const warn = (m.lf.warn || []).filter((w) => /^verb:/.test(w));
    ok(!warn.length, what + ': every verb is built and none threw', warn.join('; '));
    let same = true;
    try {
      const c = copy(m);
      for (let i = 0; i < 40; i++) (LF.step(m, []), LF.step(c, []));
      same = J(m) === J(c);
    } catch (err) {
      same = false;
    }
    ok(same, what + ': a JSON copy of the mission carries on identically');
  }
}
ok(played >= ids.length, `${played} faces played on the land (of ${ids.length} cards)`);
console.log('faces this scene could not play, by why (not failures):');
for (const k of Object.keys(quiet).sort())
  console.log(`  ${k}: ${quiet[k].length}${VERBOSE ? ' ' + quiet[k].join('; ') : ''}`);
console.log(`\n${count - fails}/${count} assertions passed${fails ? ', ' + fails + ' FAILED' : ''}`);
process.exit(fails ? 1 : 0);
