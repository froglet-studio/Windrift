#!/usr/bin/env node
'use strict';
/**
 * Build the Tumult engine bundle that Landfall plays on.
 *
 *   node prototypes/landfall/tools/build-engine.js           write game/tumult-engine.js
 *   node prototypes/landfall/tools/build-engine.js --check   exit 1 if the file on disk is not what would be written
 *
 * The bundle is the files of the "engine" list in src/manifest.json, in that order, each one unmodified, in
 * one file. Loading it defines the global `T` as tools/load.js does:
 *
 *   <script src="tumult-engine.js"></script>     a page:   window.T
 *   const T = require('./tumult-engine.js');     Node:     global.T (also returned)
 *   importScripts('tumult-engine.js');           a worker: self.T
 *
 * Every source file ends `})(typeof window !== 'undefined' ? (window.T = window.T || {}) : (global.T = global.T || {}))`.
 * A page has `window` and Node has `global`; a worker has neither, so the bundle's first line makes `global`
 * name the worker's own scope. Nothing else is added but a header, a banner before each file and one last
 * line that hands T to `require`.
 *
 * It also writes game/tumult-ui-data.js: src/ui/icons.js and src/ui/keywords.js, unmodified, which are data and
 * string functions only (the drawn symbols as SVG path data on T.UI.ICON_PATHS, the words of art with their
 * one-sentence meanings on T.UI.KEYWORDS). They touch no DOM, but keywords.js reaches T through `window`, so
 * that file is for a page, loaded after tumult-engine.js; Landfall's sim never needs it.
 *
 * Zero dependencies. The output depends only on the sources and the commit they are at.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..', '..');
const SRC = path.join(ROOT, 'src');
const OUT = path.join(__dirname, '..', 'game', 'tumult-engine.js');
const OUT_UI = path.join(__dirname, '..', 'game', 'tumult-ui-data.js');
const UI_FILES = ['ui/icons.js', 'ui/keywords.js'];

function git(args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (e) {
    return '';
  }
}

function bundle() {
  const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const commit = git(['rev-parse', '--short', 'HEAD']) || 'unknown';
  // the commit that last changed the sources: it stays the same while HEAD moves on for other reasons
  const srcCommit = git(['log', '-1', '--format=%h', '--', 'src']) || 'unknown';
  // the engine sources as they are on disk may be ahead of the commit: say so rather than name the wrong one
  const dirty = git(['status', '--porcelain', '--', 'src']) ? ' + uncommitted changes under src/' : '';
  const files = manifest.engine;
  const header = [
    '/* ============================================================================',
    '   TUMULT ENGINE BUNDLE for Tumult: Landfall. GENERATED FILE, DO NOT EDIT.',
    '   Written by prototypes/landfall/tools/build-engine.js; run it again after any change under src/.',
    '',
    `   Source commit: ${commit}${dirty} (HEAD when built; src/ last changed in ${srcCommit})`,
    `   Tumult version: ${pkg.version}`,
    `   Contents: the ${files.length} files of the "engine" list in src/manifest.json, in order, unmodified:`,
    ...files.map((f) => '     src/' + f),
    '',
    '   Loading it defines the global T (data, rules, AI, run layer; no UI, no DOM) exactly as',
    '   tools/load.js does: window.T on a page, global.T in Node (require returns it), self.T in a worker.',
    '   ========================================================================== */',
    '// a worker has neither `window` nor `global`, which the sources reach T through: there, `global` names its scope',
    "if (typeof window === 'undefined' && typeof global === 'undefined') globalThis.global = globalThis;",
    '',
  ].join('\n');
  const body = files
    .map((rel) => `\n/* ───── src/${rel} ───── */\n` + fs.readFileSync(path.join(SRC, rel), 'utf8'))
    .join('\n');
  const footer = [
    '',
    '/* ───── end of the sources ───── */',
    "if (typeof module !== 'undefined' && module.exports) module.exports = (typeof window !== 'undefined' ? window : global).T;",
    '',
  ].join('\n');
  return { text: header + body + footer, commit, dirty, files };
}

/** The interface's drawn symbols and words of art, for Landfall's own screens: two UI files that are only data. */
function uiBundle() {
  const srcCommit = git(['log', '-1', '--format=%h', '--', ...UI_FILES.map((f) => 'src/' + f)]) || 'unknown';
  const header = [
    '/* ============================================================================',
    '   TUMULT UI DATA for Tumult: Landfall. GENERATED FILE, DO NOT EDIT.',
    '   Written by prototypes/landfall/tools/build-engine.js; run it again after any change to the files below.',
    '',
    `   Source commit: ${srcCommit} (the commit that last changed them)`,
    '   Contents, in order, unmodified:',
    ...UI_FILES.map((f) => '     src/' + f),
    '',
    '   Loading it on a page after tumult-engine.js adds T.UI.ICON_PATHS (every drawn symbol as SVG path data on a',
    '   24-unit grid), T.UI.ic(key), T.UI.KEYWORDS, T.UI.kwOfState(state) and T.UI.stateName(state). No DOM is touched.',
    '   ========================================================================== */',
    '',
  ].join('\n');
  const body = UI_FILES.map((rel) => `\n/* ───── src/${rel} ───── */\n` + fs.readFileSync(path.join(SRC, rel), 'utf8')).join('\n');
  return { text: header + body + '\n/* ───── end of the sources ───── */\n', files: UI_FILES };
}

/** Write `text` beside `out` and move it into place, so a script loading the file never reads half of it. */
function writeWhole(out, text) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = out + '.tmp' + process.pid;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, out);
}

function main() {
  const check = process.argv.includes('--check');
  const b = bundle();
  const ui = uiBundle();
  const kb = (Buffer.byteLength(b.text) / 1024).toFixed(0);
  const uiKb = (Buffer.byteLength(ui.text) / 1024).toFixed(0);
  const rel = path.relative(ROOT, OUT).split(path.sep).join('/');
  const relUi = path.relative(ROOT, OUT_UI).split(path.sep).join('/');
  if (check) {
    // current means the same sources: the line naming the commit moves with every commit, whatever it touched
    const body = (t) => t.replace(/^ {3}Source commit: .*$/m, '');
    const same = fs.existsSync(OUT) && body(fs.readFileSync(OUT, 'utf8')) === body(b.text);
    const sameUi = fs.existsSync(OUT_UI) && body(fs.readFileSync(OUT_UI, 'utf8')) === body(ui.text);
    console.log(`${same ? 'current' : 'STALE'} ${rel} (${kb} KB, ${b.files.length} files, commit ${b.commit}${b.dirty})`);
    console.log(`${sameUi ? 'current' : 'STALE'} ${relUi} (${uiKb} KB, ${ui.files.length} files)`);
    process.exit(same && sameUi ? 0 : 1);
  }
  // compile each once before writing: a syntax error in the concatenation should fail here, not in the game
  new (require('vm').Script)(b.text, { filename: 'tumult-engine.js' });
  new (require('vm').Script)(ui.text, { filename: 'tumult-ui-data.js' });
  writeWhole(OUT, b.text);
  writeWhole(OUT_UI, ui.text);
  console.log(
    `built ${rel}: ${Buffer.byteLength(b.text)} bytes (${kb} KB), ${b.text.split('\n').length} lines, ` +
      `${b.files.length} files, commit ${b.commit}${b.dirty}`,
  );
  console.log(`built ${relUi}: ${Buffer.byteLength(ui.text)} bytes (${uiKb} KB), ${ui.files.length} files`);
  // the art and sound the game shows, copied beside it (game/assets/, generated)
  require('./build-assets.js').main();
}

if (require.main === module) main();
module.exports = { bundle, uiBundle, OUT, OUT_UI };
