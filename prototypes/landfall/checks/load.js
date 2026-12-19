'use strict';
/**
 * Loads Landfall's sim into the Node global, in the order the pages load it:
 *
 *   const { T, TL, LF } = require('./load.js')();
 *
 *   1. game/tumult-engine.js     the rules engine (global T); built first if it is not there
 *   2. game/land.js              the land engine (global TL)
 *   3. game/lf-*.js              the sim files of ARCHITECTURE.md, in order; one that is not written yet is skipped
 *
 * Every file is run with vm.runInThisContext, so all of them see one global, as scripts on a page do.
 * Options: { land: path } names another land engine file; { fresh: true } loads again over what is there;
 * { only: ['lf-site.js'] } loads just those sim files. The result also says what was loaded: `from`.
 *
 * The list is the one in ARCHITECTURE.md; LF.SIM_FILES in game/lf-core.js repeats it, and checks/core.check.js
 * fails if the two ever differ.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const GAME = path.join(ROOT, 'game');
const SIM_FILES = [
  'lf-core.js',
  'lf-site.js',
  'lf-play.js',
  'lf-verbs.js',
  'lf-foes.js',
  'lf-objectives.js',
  'lf-vehicles.js',
  'lf-shaper.js',
  'lf-bot.js',
  'lf-run.js',
];

function run(file) {
  vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file });
}

module.exports = function load(opts) {
  opts = opts || {};
  const from = { engine: null, land: null, sim: [], skipped: [] };

  const engine = path.join(GAME, 'tumult-engine.js');
  if (!fs.existsSync(engine))
    execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-engine.js')], { stdio: 'inherit' });
  if (opts.fresh || !global.T || !global.T.missionSpec) run(engine);
  from.engine = engine;

  const landFile = opts.land || path.join(GAME, 'land.js');
  if (!fs.existsSync(landFile)) throw new Error('no land engine: ' + landFile + ' does not exist');
  if (opts.fresh || !global.TL || !global.TL.makeWorld) run(landFile);
  from.land = landFile;

  for (const name of SIM_FILES) {
    if (opts.only && !opts.only.includes(name)) continue;
    const file = path.join(GAME, name);
    if (!fs.existsSync(file)) {
      from.skipped.push(name);
      continue;
    }
    run(file);
    from.sim.push(name);
  }
  return { T: global.T, TL: global.TL, LF: global.LF, from };
};
module.exports.SIM_FILES = SIM_FILES;
module.exports.ROOT = ROOT;
