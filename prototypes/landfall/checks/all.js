'use strict';
/**
 * Runs every check of Landfall in turn:   node checks/all.js [--browser] [--quick] [-v] [name ...]
 *
 * A check is a file in this folder named *.check.js; it prints one line per assertion and exits non-zero when
 * one fails. This runs them one after another, each in its own Node process, repeats the lines that failed, and
 * exits non-zero if any check did.
 *
 *   --browser   also run the checks that need a browser (those that load Playwright); they are skipped otherwise
 *   --quick     passed on to the checks, for those that have a shorter run (site.check.js, core.check.js)
 *   -v          passed on to the checks; and show every line, not only the failures and the last line
 *   name ...    run only the checks whose file name contains one of these (`node checks/all.js core site`)
 *
 * The slow ones take minutes (run.check.js plays whole expeditions): give it a quarter of an hour.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith('-'));
const names = args.filter((a) => !a.startsWith('-'));
const BROWSER = flags.includes('--browser');
const VERBOSE = flags.includes('-v');
const pass = flags.filter((f) => f !== '--browser');

const files = fs
  .readdirSync(__dirname)
  .filter((f) => f.endsWith('.check.js'))
  .filter((f) => !names.length || names.some((n) => f.includes(n)))
  .sort();
const needsBrowser = (f) => /require\(\s*['"]playwright/.test(fs.readFileSync(path.join(__dirname, f), 'utf8'));

const results = [];
for (const f of files) {
  if (!BROWSER && needsBrowser(f)) {
    console.log(`skip  ${f}  (needs a browser: --browser)`);
    results.push({ f, skipped: true });
    continue;
  }
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(__dirname, f), ...pass], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const s = ((Date.now() - t0) / 1000).toFixed(1);
  const out = (r.stdout || '') + (r.stderr || '');
  const lines = out.split('\n').filter((l) => l.trim());
  const failed = r.status !== 0 || r.signal != null || r.error != null;
  console.log(`${failed ? 'FAIL ' : 'ok   '} ${f}  (${s} s)  ${lines[lines.length - 1] || ''}`);
  if (VERBOSE) console.log(lines.map((l) => '      ' + l).join('\n'));
  else if (failed) {
    const bad = lines.filter((l) => /^(FAIL|not ok|Error|\s+at )/.test(l) || /threw|Error:/.test(l));
    console.log((bad.length ? bad : lines.slice(-15)).map((l) => '      ' + l).join('\n'));
    if (r.signal || r.error) console.log('      ' + (r.signal ? 'killed by ' + r.signal : String(r.error)));
  }
  results.push({ f, failed, s });
}

const ran = results.filter((r) => !r.skipped);
const bad = ran.filter((r) => r.failed);
console.log(`\n${ran.length - bad.length} of ${ran.length} checks passed${results.length > ran.length ? `, ${results.length - ran.length} skipped` : ''}${bad.length ? ': ' + bad.map((r) => r.f).join(', ') + ' failed' : ''}`);
if (!ran.length) console.log('no check was run');
process.exit(bad.length || !ran.length ? 1 : 0);
