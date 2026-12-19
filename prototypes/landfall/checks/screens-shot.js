/* Screens check: open game/index.html in a real browser, with whatever files are missing still missing, and walk
   every screen that is not the mission by clicking its real controls:

     title -> How to play -> Settings -> Skirmish (a Crossing, with its garage) -> Proving Ground
     -> Choose squad -> the expedition briefing -> the Tide Map -> briefing -> the stand-in mission (won)
     -> reward (take a trait) -> the squad (spend points) -> map -> ... a haven, an event, the garage -> summary
     -> a second expedition that is lost: the Lifeline, then a wipe.

   It fails on any console error, page error or failed request other than a script that is not written yet; on
   any sideways overflow; on any text under 12 px; on a control that is not a real button; on more than one lime
   button a screen. It runs at 1366 x 768 and 390 x 844 and saves a PNG of every screen to checks/shots/, then
   walks again at 360 and 1920 wide without pictures.

     node prototypes/landfall/checks/screens-shot.js          everything
     node prototypes/landfall/checks/screens-shot.js wide     one size: wide | narrow | min | max

   The page is opened as index.html?standin=1&seed=24: the stand-in mission screen (so the walk does not depend
   on the real one) and a fixed seed (so the same map comes up every time). Exits 0 when everything passed. */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const GAME = path.join(__dirname, '..', 'game');
const SHOTS = path.join(__dirname, 'shots');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const SIZES = {
  wide: { width: 1366, height: 768, shots: true },
  narrow: { width: 390, height: 844, shots: true },
  min: { width: 360, height: 740, shots: false },
  max: { width: 1920, height: 1080, shots: false },
};
const SEED = 24;

/* the scripts the page asks for that are not written yet: their 404s are expected, nothing else's is */
const html = fs.readFileSync(path.join(GAME, 'index.html'), 'utf8');
const SCRIPTS = [];
html.replace(/<script src="([^"]+)"/g, (_, src) => SCRIPTS.push(src));
const MISSING = SCRIPTS.filter((f) => !fs.existsSync(path.join(GAME, f)));

function serve() {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    if (url === '/favicon.ico') return res.writeHead(204).end();
    const file = path.join(GAME, url === '/' ? 'index.html' : url);
    if (file.indexOf(GAME) !== 0 || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end('not found');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

/* Runs in the page: what a careful eye would check on the screen as it stands. */
function auditInPage() {
  const out = { problems: [], screen: document.getElementById('lf-ui').getAttribute('data-screen') };
  const W = window.innerWidth;
  const de = document.documentElement;
  const sw = Math.max(de.scrollWidth, document.body.scrollWidth);
  if (sw > W + 1) out.problems.push('the page scrolls sideways: ' + sw + ' px of content in ' + W + ' px');
  const label = (el) => (el.tagName || '').toLowerCase() + (el.className && el.className.baseVal == null && el.className ? '.' + String(el.className).split(' ').join('.') : '');
  const hidden = (el) => el.closest('.sr') || el.getClientRects().length === 0;
  const seenWide = new Set();
  document.querySelectorAll('#lf-ui *').forEach((el) => {
    if (hidden(el)) return;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && (r.right > W + 1 || r.left < -1) && !el.closest('svg')) {
      const k = label(el);
      if (!seenWide.has(k)) seenWide.add(k), out.problems.push('sticks out sideways: ' + k + ' (' + Math.round(r.left) + ' to ' + Math.round(r.right) + ' of ' + W + ')');
    }
  });
  document.querySelectorAll('.table-wrap').forEach((el) => {
    if (el.scrollWidth > el.clientWidth + 1) out.problems.push('a table scrolls sideways: ' + el.scrollWidth + ' px in ' + el.clientWidth + ' px');
  });
  // every piece of text, at the size it is really drawn
  const walker = document.createTreeWalker(document.getElementById('lf-ui'), NodeFilter.SHOW_TEXT);
  const small = new Map();
  let n;
  while ((n = walker.nextNode())) {
    if (!n.nodeValue.trim()) continue;
    const el = n.parentElement;
    if (!el || hidden(el)) continue;
    let px = parseFloat(getComputedStyle(el).fontSize);
    const svg = el.closest('svg');
    if (svg && el.getScreenCTM) {
      const ctm = el.getScreenCTM(); // the scale the drawing is shown at, whichever way the text is turned
      px *= Math.sqrt(ctm.a * ctm.a + ctm.b * ctm.b);
    }
    if (px < 11.95) small.set(label(el) + ' "' + n.nodeValue.trim().slice(0, 30) + '"', px.toFixed(1));
  }
  small.forEach((px, k) => out.problems.push('text under 12 px (' + px + '): ' + k));
  document.querySelectorAll('#lf-ui [data-act]').forEach((el) => {
    if (el.tagName !== 'BUTTON') out.problems.push('a control that is not a button: ' + label(el) + ' ' + el.getAttribute('data-act'));
  });
  const limes = document.querySelectorAll('#lf-ui main .btn-primary').length;
  if (limes > 1) out.problems.push(limes + ' lime buttons on one screen');
  const dlg = document.querySelectorAll('#lf-ui .lf-dialog .btn-primary').length;
  if (dlg > 1) out.problems.push(dlg + ' lime buttons in one dialog');
  if (!document.querySelector('#lf-ui h1')) out.problems.push('no heading');
  // a button's label must fit inside it, and no word of it may break across lines
  document.querySelectorAll('#lf-ui .btn').forEach((el) => {
    if (hidden(el)) return;
    if (el.scrollWidth > el.clientWidth + 2) out.problems.push('a label does not fit its button: "' + el.textContent.trim().slice(0, 40) + '"');
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let t;
    while ((t = tw.nextNode())) {
      if (!t.nodeValue.trim() || /\s/.test(t.nodeValue.trim())) continue;
      const range = document.createRange();
      range.selectNodeContents(t);
      const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top / 4)));
      if (tops.size > 1) out.problems.push('a one-word label is broken across lines: "' + t.nodeValue.trim() + '"');
    }
  });
  // the notice must not sit on the lime button
  const note = document.querySelector('#lf-ui .lf-notice');
  const lime = document.querySelector('#lf-ui main .btn-primary');
  if (note && lime) {
    const a = note.getBoundingClientRect();
    const b = lime.getBoundingClientRect();
    if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) out.problems.push('the notice covers the lime button');
  }
  // the turn game's words, and values that were never filled in, must not reach the page
  const said = document.getElementById('lf-ui').innerText.replace('one round of the tabletop game', '');
  const word = said.match(/\b(rounds?|hero(es)?|bloodlines?|species|nodes?|enem(y|ies)|undefined|NaN)\b|\bhp\b|◇|\[object/i);
  if (word) out.problems.push('a word that should not reach the player: "' + said.slice(Math.max(0, word.index - 40), word.index + 30).replace(/\n/g, ' / ') + '"');
  return out;
}

/* Runs in the page: of the stops that can be chosen, the one that leads past the most kinds still wanted. */
function planInPage(want) {
  const mp = LF.Run.map(LF.App.run);
  const byId = {};
  mp.rows.forEach((row) => row.forEach((n) => (byId[n.id] = n)));
  const next = {};
  mp.links.forEach((l) => (next[l.from] = next[l.from] || []).push(l.to));
  const reach = (id, got) => {
    const n = byId[id];
    const mine = want.indexOf(n.type) >= 0 && got.indexOf(n.type) < 0 ? got.concat(n.type) : got;
    let best = mine;
    (next[id] || []).forEach((t) => {
      const r = reach(t, mine);
      if (r.length > best.length) best = r;
    });
    return best;
  };
  let pick = null;
  let score = -1;
  mp.open.forEach((id) => {
    const s = reach(id, []).length * 10 + (want.indexOf(byId[id].type) >= 0 ? 1 : 0);
    if (s > score) (score = s), (pick = id);
  });
  return { id: pick, type: pick == null ? null : byId[pick].type };
}

async function walk(browser, base, sizeName) {
  const size = SIZES[sizeName];
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const problems = [];
  const seen = new Set();
  let shotN = 0;
  let stops = 0;
  let missions = 0;
  const fail = (what) => problems.push(what);
  const tolerated = (url) => MISSING.some((f) => url.split('?')[0].endsWith('/' + f));

  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const url = (msg.location() && msg.location().url) || '';
    if (/Failed to load resource/.test(msg.text()) && tolerated(url)) return;
    fail('console error: ' + msg.text() + (url ? ' (' + url + ')' : ''));
  });
  page.on('pageerror', (err) => fail('page error: ' + err.message));
  page.on('requestfailed', (req) => !tolerated(req.url()) && fail('request failed: ' + req.url()));
  page.on('response', (res) => res.status() >= 400 && !tolerated(res.url()) && fail('HTTP ' + res.status() + ': ' + res.url()));
  page.on('request', (req) => req.url().indexOf(base) !== 0 && fail('a request left the page: ' + req.url()));

  const screen = () => page.evaluate(() => document.getElementById('lf-ui').getAttribute('data-screen'));
  const sel = (a, arg) => (arg == null ? `#lf-ui [data-act="${a}"]` : `#lf-ui [data-act="${a}"][data-arg="${arg}"]`);
  const has = (a, arg) => page.locator(sel(a, arg) + ':not([disabled])').count();
  async function act(a, arg) {
    const loc = page.locator(sel(a, arg)).first();
    if (!(await loc.count())) return fail(`no control "${a}${arg == null ? '' : ' ' + arg}" on the ${await screen()} screen`), false;
    await loc.click();
    return true;
  }
  async function expect(name) {
    const s = await screen();
    if (s !== name) fail(`expected the ${name} screen, on ${s}`);
    return s === name;
  }
  async function notice(expected) {
    const n = await page.locator('#lf-ui .lf-notice span').first();
    const text = (await n.count()) ? await n.textContent() : '';
    if (text && !expected) fail(`a refusal nobody expected on ${await screen()}: "${text}"`);
    if (!text && expected) fail(`no refusal shown on ${await screen()} where one was expected`);
    return text;
  }
  /* look at the screen: audit it, and save a picture of it the first time it is seen under that name */
  async function look(name, always) {
    const a = await page.evaluate(auditInPage);
    a.problems.forEach((p) => fail(`[${name}] ${p}`));
    if (seen.has(name) && !always) return;
    seen.add(name);
    if (!size.shots) return;
    shotN++;
    const file = path.join(SHOTS, `screens-${sizeName}-${String(shotN).padStart(2, '0')}-${name}.png`);
    // the whole screen in one picture: make the window as tall as the page, so the foot sits where it would
    const tall = await page.evaluate(() => document.documentElement.scrollHeight);
    if (tall > size.height) await page.setViewportSize({ width: size.width, height: tall });
    await page.screenshot({ path: file });
    if (tall > size.height) await page.setViewportSize({ width: size.width, height: size.height });
  }

  try {
    await page.goto(`${base}/index.html?standin=1&seed=${SEED}`);
    await page.waitForSelector('#lf-ui main');
    await page.evaluate(() => document.fonts.ready);
    const fonts = await page.evaluate(() => [document.fonts.check('600 16px "Chakra Petch"'), document.fonts.check('700 16px "Cinzel"')]);
    if (!fonts[0] || !fonts[1]) fail('the fonts did not load: Chakra Petch ' + fonts[0] + ', Cinzel ' + fonts[1]);
    const symbols = await page.evaluate(() => !!(window.T && T.UI && T.UI.ICON_PATHS && T.UI.ICON_PATHS['el.M']));
    if (!symbols) fail('the element symbols (tumult-ui-data.js) did not load');
    if (!(await page.evaluate(() => !!(LF.screens.mission && LF.screens.mission.placeholder)))) fail('the stand-in mission screen is not in place');

    /* ── title, by keyboard ── */
    await expect('title');
    await look('title');
    if (await has('continue')) fail('Continue is offered with nothing saved');
    await page.keyboard.press('Tab');
    if ((await page.evaluate(() => document.activeElement && document.activeElement.tagName)) !== 'BUTTON') fail('Tab from the title does not reach a button');
    await page.focus(sel('howto'));
    await page.keyboard.press('Enter');
    await expect('howto');
    await look('howto');
    await page.keyboard.press('Escape');
    await expect('title');

    /* ── settings ── */
    await act('settings');
    await expect('settings');
    await act('set', 'tempo:8');
    await act('set', 'focus:pause');
    await act('set', 'quality:low');
    await act('vol', '-10');
    await act('set', 'hints:false');
    await look('settings');
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('tumult_landfall_v1_prefs') || '{}'));
    if (kept.tempo !== 8 || kept.focus !== 'pause' || kept.quality !== 'low' || kept.volume !== 60 || kept.hints !== false) fail('settings were not kept: ' + JSON.stringify(kept));
    await page.reload();
    await page.waitForSelector('#lf-ui main');
    if ((await page.evaluate(() => LF.App.prefs.tempo)) !== 8) fail('settings did not come back after a reload');
    await act('settings');
    await act('set', 'tempo:6');
    await act('set', 'focus:slow');
    await act('set', 'quality:auto');
    await act('vol', '10');
    await act('set', 'hints:true');
    await act('app.back');
    await expect('title');

    /* ── skirmish: a Crossing at tier 2 for three, through its garage ── */
    await act('skirmish');
    await expect('skirmish');
    await act('arch', 'crossing');
    await act('tier', '2');
    await act('pick', 'veil');
    await look('skirmish');
    await act('start');
    await expect('briefing');
    await look('briefing-skirmish');
    await act('garage');
    await expect('garage');
    await act('veh', '0:wing');
    await look('garage-skirmish');
    await act('setout');
    await expect('briefing');
    const wing = await page.evaluate(() => LF.Run.briefing(LF.App.run).vehicles[0].id);
    if (wing !== 'wing') fail('the garage pick did not reach the briefing: ' + wing);
    await act('begin');
    await expect('mission');
    await look('mission-standin');
    await act('fake', 'won-all');
    await expect('summary');
    await look('summary-skirmish');
    if (await page.evaluate(() => !!localStorage.getItem('tumult_landfall_v1'))) fail('a skirmish was saved');
    await act('title');
    await expect('title');

    /* ── the Proving Ground ── */
    await act('proving');
    await expect('skirmish');
    await look('proving');
    await act('start');
    await expect('briefing');
    await look('briefing-proving');
    await act('begin');
    await expect('mission');
    await look('mission-standin-proving');
    await act('fake', 'won-none');
    await expect('summary');
    await look('summary-proving');
    await act('title');

    /* ── choose squad: three pilots, a Gale ── */
    await act('squad');
    await expect('squad');
    await look('squad');
    await act('view', 'veil');
    await act('pick', 'marish');
    await act('pick', 'kess'); // a fourth: refused, and the screen says why
    await notice(true);
    await look('squad-refusal');
    await act('app.notice');
    await act('tide', 'flood');
    await act('start');
    await expect('expedition');
    await look('expedition');
    await act('map');
    await expect('map');

    /* ── the expedition, stop by stop ── */
    const want = ['crossing', 'haven', 'event'];
    const met = [];
    let spent = false;
    let left = false;
    for (let guard = 0; guard < 60; guard++) {
      const s = await screen();
      if (s === 'summary') break;
      if (s === 'map') {
        await look('map');
        const plan = await page.evaluate(planInPage, want.filter((k) => met.indexOf(k) < 0));
        if (plan.id == null) {
          fail('the map offers no stop');
          break;
        }
        await act('sel', String(plan.id));
        await look('map-selected');
        if (!left) {
          left = true;
          // the squad screen before any point is earned
          await act('pilots');
          await expect('pilots');
          await look('pilots-start');
          await page.keyboard.press('Escape');
          await expect('map');
          // save and leave, be asked before replacing the save, come back by Continue after a reload
          await act('leave');
          await expect('title');
          await look('title-continue');
          await act('playnow');
          await look('dialog-replace');
          if (!(await page.locator('#lf-ui .lf-dialog').count())) fail('Play now over a save did not ask first');
          // a dialog is modal: the screen behind is inert, focus starts on the title (not on a button), Tab never reaches the screen behind
          const dlg = await page.evaluate(() => {
            const main = document.querySelector('#lf-ui > main');
            const a = document.activeElement;
            return { inert: !!(main && main.inert), on: a ? a.id || a.tagName : '', button: !!(a && a.tagName === 'BUTTON') };
          });
          if (!dlg.inert) fail('the screen behind an open dialog can still be used');
          if (dlg.button || dlg.on !== 'lf-dialog-title') fail('an open dialog puts the keyboard on ' + dlg.on + ', not on its title');
          for (let i = 0; i < 6; i++) {
            await page.keyboard.press('Tab');
            // past the last button the keyboard may go to the browser's own bar, as with any modal dialog; never to the page behind
            if (await page.evaluate(() => !!document.activeElement.closest('#lf-ui > main'))) fail('Tab reached the screen behind the open dialog');
          }
          await page.keyboard.press('Escape');
          if (await page.locator('#lf-ui .lf-dialog').count()) fail('Escape did not close the dialog');
          if ((await page.evaluate(() => document.activeElement.getAttribute('data-act'))) !== 'playnow') fail('closing the dialog did not give the keyboard back to the control that opened it');
          await page.reload();
          await page.waitForSelector('#lf-ui main');
          await act('continue');
          await expect('map');
          await act('sel', String(plan.id));
        }
        // a double click is one click: the second must not press whatever the first put under the pointer
        await page.locator(sel('course')).first().dblclick({ delay: 40 });
        await notice(false);
        const after = await screen();
        if (after === 'mission' || after === 'map') fail('a double click on Set course left the ' + after + ' screen showing');
        stops++;
        if (want.indexOf(plan.type) >= 0 && met.indexOf(plan.type) < 0) met.push(plan.type);
        continue;
      }
      if (s === 'garage') {
        await look('garage');
        await act('veh', '1:runner');
        await act('setout');
        continue;
      }
      if (s === 'briefing') {
        await look('briefing');
        await act('begin');
        continue;
      }
      if (s === 'mission') {
        missions++;
        await act('fake', missions === 2 ? 'won-none' : 'won-all');
        continue;
      }
      if (s === 'reward') {
        await look(missions === 2 ? 'reward-no-bonus' : 'reward');
        // every pilot takes the first trait offered; the last pilot of the second mission passes instead
        for (let i = 0; i < 6 && (await has('take')); i++) {
          if (missions === 2 && (await page.locator(sel('take')).count()) <= 3 && (await has('skip'))) {
            await act('skip');
            continue;
          }
          await act('take');
          if (await has('drop')) {
            await look('reward-kit-full');
            await act('drop');
          }
          await notice(false);
        }
        await look('reward-settled');
        if (!spent || missions === 4) {
          await act('pilots');
          await expect('pilots');
          // spend: awaken first, then P, as far as the points go
          for (let i = 0; i < 12; i++) {
            const up = page.locator('#lf-ui [data-act="up"]:not([disabled])');
            if (!(await up.count())) break;
            const e = page.locator('#lf-ui [data-act="up"][data-arg$=":E"]:not([disabled])');
            await ((await e.count()) && i % 2 === 0 ? e.first() : up.first()).click();
            await notice(false);
          }
          if (await has('swapsel')) {
            await act('swapsel');
            await look('pilots-swap');
            await act('swap');
            await notice(false);
          }
          await look(spent ? 'pilots-later' : 'pilots-spent');
          spent = true;
          await act('back');
          await expect('reward');
        }
        await act('onward');
        await notice(false);
        continue;
      }
      if (s === 'haven') {
        // every control that is off says why beside it
        const said = async () => {
          const mute = await page.evaluate(() => {
            const out = [];
            document.querySelectorAll('#lf-ui main .panel, #lf-ui main .card').forEach((box) => {
              const off = [...box.querySelectorAll(':scope > .row > .btn[disabled], :scope > .card-acts > .btn[disabled]')].filter((b) => b.getAttribute('data-act') !== 'rest' || !/has rested/.test(box.textContent));
              if (off.length && !box.querySelector(':scope > .why')) out.push(off[0].textContent.trim());
            });
            return out;
          });
          mute.forEach((label) => fail(`the haven does not say why "${label}" is off`));
        };
        await said();
        if (await has('rest')) fail('Rest is offered while every pilot is at full vitality');
        if (await page.evaluate(() => String(window.getSelection()).length > 0)) fail('a double click on a control selected text on the screen it led to');
        await look('haven');
        // a hurt squad (staged: the stand-in mission never hurts anyone): rest heals half of what is missing,
        // repair fills the rest for 3 omnicrystals
        const hurt = await page.evaluate(() => {
          const run = LF.App.run;
          run.heroes[0].hp = 5;
          LF.App.render();
          return { max: run.heroes[0].maxHp, crystals: LF.Run.crystals(run) };
        });
        await look('haven-hurt');
        await act('rest');
        await notice(false);
        const rested = await page.evaluate(() => LF.App.run.heroes[0].hp);
        if (rested !== 5 + Math.ceil((hurt.max - 5) / 2)) fail(`Rest took vitality from 5 to ${rested} of ${hurt.max}`);
        if (await has('rest')) fail('Rest is offered a second time');
        if (hurt.crystals >= 3) {
          await act('repair');
          await notice(false);
          const fixed = await page.evaluate(() => ({ hp: LF.App.run.heroes[0].hp, crystals: LF.Run.crystals(LF.App.run) }));
          if (fixed.hp !== hurt.max || fixed.crystals !== hurt.crystals - 3) fail(`Repair left vitality ${fixed.hp} of ${hurt.max} and ${fixed.crystals} omnicrystals of ${hurt.crystals}`);
        }
        let bought = null;
        if (await has('buy')) {
          await act('buy');
          bought = await page.evaluate(() => LF.App.run.heroes.map((h) => h.gear.length));
        }
        await notice(false);
        await said();
        await look('haven-after');
        if (bought) {
          // what was bought is kept at once: a reload in the middle of the haven, and Continue
          await page.reload();
          await page.waitForSelector('#lf-ui main');
          await act('continue');
          await expect('haven');
          const kept = await page.evaluate(() => LF.App.run.heroes.map((h) => h.gear.length));
          if (kept.join() !== bought.join()) fail('gear bought at a haven was lost by a reload: ' + bought + ' became ' + kept);
          if (await has('rest')) fail('a reload gave the haven its rest back');
        }
        await act('leave');
        continue;
      }
      if (s === 'event') {
        await look('event');
        const opt = page.locator('#lf-ui [data-act="opt"]:not([disabled])');
        if (!(await opt.count())) {
          fail('an event with no option that can be taken');
          break;
        }
        await opt.first().click();
        await look('event-resolved');
        for (let i = 0; i < 4 && !(await has('leave')); i++) {
          if (await has('take')) await act('take');
          else if (await has('trade')) await act('trade');
          else if (await has('pass')) await act('pass');
        }
        await look('event-after');
        await act('leave');
        await notice(false);
        continue;
      }
      fail('the walk does not know the screen "' + s + '"');
      break;
    }
    await expect('summary');
    await look('summary-won');
    if (await page.evaluate(() => !!localStorage.getItem('tumult_landfall_v1'))) fail('the save was not cleared at the summary');
    want.forEach((k) => met.indexOf(k) < 0 && fail('the walk never reached a ' + k + ' (seed ' + SEED + ')'));
    await act('title');
    await expect('title');
    if (await has('continue')) fail('Continue is still offered after the summary');

    /* ── a lost expedition: the Lifeline, then a wipe ── */
    await act('playnow');
    await expect('expedition');
    await act('map');
    for (let k = 0; k < 2; k++) {
      await expect('map');
      // the first stop that is a mission (every row of this seed's map offers one)
      const first = await page.evaluate(() => {
        const mp = LF.Run.map(LF.App.run);
        const all = mp.rows.reduce((a, r) => a.concat(r), []);
        const pick = mp.open.find((id) => ['haven', 'event'].indexOf(all.find((n) => n.id === id).type) < 0);
        return pick == null ? mp.open[0] : pick;
      });
      await act('sel', String(first));
      await act('course');
      if ((await screen()) === 'garage') await act('setout');
      await expect('briefing');
      await act('begin');
      await act('fake', k === 0 ? 'lost-clock' : 'wiped');
      if (k === 0) {
        await expect('reward');
        await look('reward-lifeline');
        await act('onward');
      }
    }
    await expect('summary');
    await look('summary-lost');
    await act('title');
    await expect('title');
    await look('title-end', true);
  } catch (e) {
    fail('the walk stopped on the ' + (await screen().catch(() => '?')) + ' screen: ' + e.message.split('\n')[0]);
    if (size.shots) await page.screenshot({ path: path.join(SHOTS, `screens-${sizeName}-stopped.png`), fullPage: true }).catch(() => {});
  }
  await context.close();
  return { problems, stops, missions, shots: shotN };
}

/* A browser that refuses storage (private windows, blocked site data): the game must still play, say so, and
   keep the expedition for as long as the page is open. Then three saves that cannot be played. */
async function refused(browser, base) {
  const problems = [];
  const fail = (what) => problems.push(what);
  const open = async (init) => {
    const context = await browser.newContext({ viewport: { width: 360, height: 740 } });
    await context.addInitScript(init);
    const page = await context.newPage();
    page.on('pageerror', (err) => fail('page error: ' + err.message));
    page.on('console', (msg) => msg.type() === 'error' && !/Failed to load resource/.test(msg.text()) && fail('console error: ' + msg.text()));
    await page.goto(`${base}/index.html?standin=1&seed=${SEED}`);
    await page.waitForSelector('#lf-ui main');
    const click = async (a) => {
      const loc = page.locator(`#lf-ui [data-act="${a}"]:not([disabled])`).first();
      if (!(await loc.count())) return fail(`no control "${a}"`), false;
      await loc.click();
      return true;
    };
    const on = () => page.evaluate(() => document.getElementById('lf-ui').getAttribute('data-screen'));
    const text = () => page.evaluate(() => document.getElementById('lf-ui').innerText);
    return { context, page, click, on, text };
  };
  // 1. localStorage throws on every touch
  let P = await open(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('storage is refused');
      },
    });
  });
  if (!/refused storage/.test(await P.text())) fail('the title does not say that this browser refused storage');
  await P.click('playnow');
  if ((await P.on()) !== 'expedition') fail('Play now did not start with storage refused: on ' + (await P.on()));
  await P.click('map');
  await P.click('leave');
  if ((await P.on()) !== 'title') fail('Save and leave did not reach the title with storage refused');
  if (await P.click('continue')) {
    if ((await P.on()) !== 'map') fail('Continue, with storage refused, did not come back to the map');
  } else fail('with storage refused the expedition is lost as soon as the player leaves it');
  await P.context.close();
  // 2. saves that cannot be played: each is refused with a line that says so, and the game goes on
  const saves = {
    'not JSON': ['{"v":', /could not be read and was cleared/, false],
    'JSON that is not a run': ['{"v":33,"phase":"map"}', /could not be read and was cleared/, false],
    'a save from a newer game': ['{"v":99999,"phase":"map"}', /newer version of the game/, true],
  };
  for (const name of Object.keys(saves)) {
    const [json, says, kept] = saves[name];
    P = await open(`try { if (!sessionStorage.getItem('lf-once')) { sessionStorage.setItem('lf-once', '1'); localStorage.setItem('tumult_landfall_v1', ${JSON.stringify(json)}); } } catch (e) {}`);
    if (await P.click('continue')) {
      const note = await P.page.evaluate(() => (document.querySelector('#lf-ui .lf-notice span') || {}).textContent || '');
      if ((await P.on()) !== 'title') fail(`${name}: Continue left the title for ${await P.on()}`);
      if (!says.test(note)) fail(`${name}: Continue said "${note}"`);
      if ((await P.page.evaluate(() => !!localStorage.getItem('tumult_landfall_v1'))) !== kept) fail(`${name}: the save was ${kept ? 'thrown away' : 'left in place to fail again'}`);
    } else fail(`${name}: no Continue is offered, so the player is never told`);
    await P.click('app.notice');
    await P.click('playnow');
    if (await P.page.locator('#lf-ui .lf-dialog').count()) await P.click('app.overlay');
    if ((await P.on()) !== 'expedition') fail(`${name}: a new expedition could not be started afterwards`);
    await P.context.close();
  }
  return problems;
}

(async () => {
  const which = process.argv[2] ? [process.argv[2]] : Object.keys(SIZES);
  which.forEach((w) => {
    if (!SIZES[w]) {
      console.error('unknown size "' + w + '": wide | narrow | min | max');
      process.exit(2);
    }
  });
  fs.mkdirSync(SHOTS, { recursive: true });
  // yesterday's pictures of these sizes would only mislead
  fs.readdirSync(SHOTS).forEach((f) => which.some((w) => f.indexOf('screens-' + w + '-') === 0) && fs.unlinkSync(path.join(SHOTS, f)));
  const server = await serve();
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  let bad = 0;
  console.log('scripts not written yet (their 404s are expected): ' + (MISSING.length ? MISSING.join(', ') : 'none'));
  for (const w of which) {
    let r;
    try {
      r = await walk(browser, base, w);
    } catch (e) {
      r = { problems: ['the walk stopped: ' + e.message.split('\n')[0]], stops: 0, missions: 0, shots: 0 };
    }
    const size = SIZES[w];
    console.log(`${r.problems.length ? 'FAIL' : 'ok  '} ${w} ${size.width} x ${size.height}: ${r.stops} stops, ${r.missions} missions, ${r.shots} pictures`);
    r.problems.slice(0, 40).forEach((p) => console.log('     ' + p));
    if (r.problems.length > 40) console.log('     and ' + (r.problems.length - 40) + ' more');
    bad += r.problems.length;
  }
  if (!process.argv[2]) {
    let r;
    try {
      r = await refused(browser, base);
    } catch (e) {
      r = ['the walk stopped: ' + e.message.split('\n')[0]];
    }
    console.log(`${r.length ? 'FAIL' : 'ok  '} storage refused, and three saves that cannot be played`);
    r.forEach((p) => console.log('     ' + p));
    bad += r.length;
  }
  await browser.close();
  server.close();
  console.log(bad ? bad + ' problems' : 'screens: every screen clean at ' + which.join(', ') + '. Pictures in ' + SHOTS);
  process.exit(bad ? 1 : 0);
})();
