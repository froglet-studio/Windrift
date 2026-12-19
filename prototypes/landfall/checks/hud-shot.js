/* HUD check: open game/hud-demo.html in a real browser (no WebGL: the demo draws a flat backdrop) and look at
   the HUD in every state a player meets, for a solo pilot and for a squad of three:

     fresh    the beat has just begun, the dice are fresh        armed    a card is armed, the cursor on a foe
     poor     one AP banked: most cards cannot be paid for       away     three cards on the track, a minted die
     empty    the pool is empty                                  downed   a pilot is down
     ride     aboard a pocket vehicle (a Crossing)               paused   the pause menu
     won      the end banner                                     plus: planted, basic, hints, states, lost, tip

   at 1366 x 768 and 390 x 844, saving a PNG of each to checks/shots/hud-<size>-<squad>-<state>.png, then the
   away, fresh, ride, paused, basic and shaper states again at 360, 1024 and 1920 wide. It fails on:

     - a console error, a page error, or a failed request other than a sim file that is not written yet
     - the page scrolling sideways, or a part of the HUD sticking out of the window (the card bar scrolls
       inside itself; labels over the world may leave the window with their units)
     - text under 12 px
     - a control that is not a real button, or a visible button that Tab does not reach, or a focused button
       with no focus ring
     - anything of the HUD's over the middle of the screen (outside the pause menu and the end banner)

   then it uses the HUD (arm, disarm, fly another pilot, pick a die, the basic actions, a refusal, pause,
   Escape, abandon, unmount and mount again),
   and it prints what LF.Hud.frame costs with 3 pilots and 12 foes, still and with the sim running.

     node prototypes/landfall/checks/hud-shot.js              everything (about 2 minutes)
     node prototypes/landfall/checks/hud-shot.js wide         one size: wide | narrow
     node prototypes/landfall/checks/hud-shot.js wide armed   one size, one state
     node prototypes/landfall/checks/hud-shot.js more         only the other widths (360, 1024, 1920)
     node prototypes/landfall/checks/hud-shot.js use          only the clicks and keys
     node prototypes/landfall/checks/hud-shot.js perf         only the frame cost

   Exits 0 when everything passed. */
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
};
const SIZES = { wide: { width: 1366, height: 768 }, narrow: { width: 390, height: 844 } };
const EXTRA_SIZES = {
  min: { width: 360, height: 740 },
  mid: { width: 1024, height: 700 },
  low: { width: 960, height: 540 }, // a low window: the side columns fold and the left one scrolls
  max: { width: 1920, height: 1080 },
};
const SQUADS = ['solo', 'trio'];
const STATES = ['fresh', 'armed', 'poor', 'away', 'empty', 'downed', 'ride', 'paused', 'won'];
/* states beyond the brief, once each (a squad of three): they are looked at, and checked the same way */
const MORE = [
  'planted',
  'basic',
  'hints',
  'states',
  'lost',
  'tip',
  'shaper',
  'track',
  'gotit',
  'busy',
  'prompt',
  'working',
  'wreck',
];
/* the ones the check reaches by using the HUD: [the demo's state, what to click] */
const CLICK = {
  shaper: ['away', '[data-act="hud.open"][data-arg="shaper"]'],
  track: ['away', '[data-act="hud.open"][data-arg="track"]'],
  gotit: ['hints', '[data-act="hud.hint"]'],
};
const BUDGET_MS = 2; // LF.Hud.frame, mean, with 3 pilots and 12 foes

const html = fs.readFileSync(path.join(GAME, 'hud-demo.html'), 'utf8');
const MISSING = [];
html.replace(/<script src="([^"]+)"/g, (_, src) => fs.existsSync(path.join(GAME, src)) || MISSING.push(src));

function serve() {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    if (url === '/favicon.ico') return res.writeHead(204).end();
    const file = path.join(GAME, url === '/' ? 'hud-demo.html' : url);
    if (file.indexOf(GAME) !== 0 || !fs.existsSync(file) || fs.statSync(file).isDirectory())
      return res.writeHead(404).end('not found');
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

/* Runs in the page: what a careful eye would check on the HUD as it stands. */
function auditInPage(opts) {
  const out = [];
  const root = document.getElementById('lf-hud-root');
  const W = window.innerWidth;
  const H = window.innerHeight;
  const de = document.documentElement;
  if (Math.max(de.scrollWidth, document.body.scrollWidth) > W + 1)
    out.push('the page scrolls sideways: ' + Math.max(de.scrollWidth, document.body.scrollWidth) + ' px in ' + W);
  if (Math.max(de.scrollHeight, document.body.scrollHeight) > H + 1)
    out.push('the page scrolls down: ' + Math.max(de.scrollHeight, document.body.scrollHeight) + ' px in ' + H);
  const label = (el) =>
    (el.tagName || '').toLowerCase() +
    (typeof el.className === 'string' && el.className ? '.' + el.className.split(' ').join('.') : '');
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  // inside something that scrolls sideways by design (the card bar), a part may be past the edge
  const scrolled = (el) => {
    for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
    return false;
  };
  const seen = new Set();
  root.querySelectorAll('.lfh-chrome *, .lfh-veil *, .lfh-tip, .lfh-hint').forEach((el) => {
    if (!shown(el) || el.closest('svg') || scrolled(el)) return;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && (r.right > W + 1 || r.left < -1 || r.bottom > H + 1 || r.top < -1)) {
      const k = label(el);
      if (!seen.has(k))
        (seen.add(k),
          out.push(
            'sticks out of the window: ' +
              k +
              ' (' +
              Math.round(r.left) +
              ',' +
              Math.round(r.top) +
              ' to ' +
              Math.round(r.right) +
              ',' +
              Math.round(r.bottom) +
              ' in ' +
              W +
              ' x ' +
              H +
              ')',
          ));
    }
  });
  // every piece of text, at the size it is drawn
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const small = new Map();
  let n;
  while ((n = walker.nextNode())) {
    if (!n.nodeValue.trim()) continue;
    const el = n.parentElement;
    if (!el || !shown(el) || el.closest('svg')) continue;
    const px = parseFloat(getComputedStyle(el).fontSize);
    if (px < 11.95) small.set(label(el) + ' "' + n.nodeValue.trim().slice(0, 30) + '"', px.toFixed(1));
  }
  small.forEach((px, k) => out.push('text under 12 px (' + px + '): ' + k));
  root.querySelectorAll('[data-act]').forEach((el) => {
    if (el.tagName !== 'BUTTON')
      out.push('a control that is not a button: ' + label(el) + ' ' + el.getAttribute('data-act'));
  });
  // text cut off inside a box that does not scroll
  root.querySelectorAll('.lfh-btn, .lfh-face b, .lfh-pilot b, .lfh-dialog h2').forEach((el) => {
    if (!shown(el)) return;
    const cs = getComputedStyle(el);
    if (cs.textOverflow === 'ellipsis') return;
    if (el.scrollWidth > el.clientWidth + 2 && cs.overflowX !== 'visible')
      out.push(
        'a label does not fit: "' +
          el.textContent.trim().slice(0, 40) +
          '" (' +
          el.scrollWidth +
          ' in ' +
          el.clientWidth +
          ')',
      );
  });
  // no panel lies over another (a popover and the dialog are meant to; they are not in this list)
  const boxes = [];
  root
    .querySelectorAll(
      '.lfh-top, .lfh-obj, .lfh-pilot, .lfh-term, .lfh-dice, .lfh-track:not(.lfh-pop), .lfh-shaper:not(.lfh-pop), .lfh-acts, .lfh-cards, .lfh-hint',
    )
    .forEach((el) => {
      if (!shown(el) || el.hidden) return;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      // what can be seen of it: a panel inside a column that scrolls is cut by the column
      let x0 = r.left;
      let y0 = r.top;
      let x1 = r.right;
      let y1 = r.bottom;
      for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (!/auto|scroll|hidden/.test(cs.overflowX + cs.overflowY)) continue;
        const c = p.getBoundingClientRect();
        x0 = Math.max(x0, c.left);
        y0 = Math.max(y0, c.top);
        x1 = Math.min(x1, c.right);
        y1 = Math.min(y1, c.bottom);
      }
      if (x1 - x0 > 2 && y1 - y0 > 2) boxes.push({ k: label(el), x0, y0, x1, y1 });
    });
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (w > 3 && h > 3) out.push('two panels overlap by ' + Math.round(w) + ' x ' + Math.round(h) + ' px: ' + a.k + ' and ' + b.k);
    }
  // the middle of the screen is the game's
  if (!opts.veil) {
    [
      [0.5, 0.5],
      [0.42, 0.5],
      [0.58, 0.5],
      [0.5, 0.43],
      [0.5, 0.57],
    ].forEach(([fx, fy]) => {
      const el = document.elementFromPoint(W * fx, H * fy);
      // a label or a prompt over the world stands where its unit stands; everything else keeps out
      if (el && root.contains(el) && !el.closest('.lfh-world'))
        out.push(
          'the HUD covers the middle of the screen at ' +
            Math.round(fx * 100) +
            '%, ' +
            Math.round(fy * 100) +
            '%: ' +
            label(el),
        );
    });
  }
  return out;
}

/* Runs in the page: the visible buttons, by what they do (a panel may be redrawn while Tab walks it). */
function listButtons() {
  const root = document.getElementById('lf-hud-root');
  const out = [];
  root.querySelectorAll('button').forEach((b) => {
    if (b.getClientRects().length > 0 && getComputedStyle(b).visibility !== 'hidden')
      out.push((b.getAttribute('data-act') || '?') + ' ' + (b.getAttribute('data-arg') || ''));
  });
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  return out;
}

async function tabWalk(page) {
  const problems = [];
  const want = await page.evaluate(listButtons);
  const total = new Set(want).size;
  if (total < want.length)
    problems.push('two buttons do the same thing: ' + want.filter((k, i) => want.indexOf(k) !== i).join(', '));
  const got = new Set();
  let ring = true;
  for (let i = 0; i < want.length + 4; i++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || !document.getElementById('lf-hud-root').contains(el)) return null;
      const cs = getComputedStyle(el);
      return {
        ring: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2,
        what: (el.getAttribute('data-act') || '?') + ' ' + (el.getAttribute('data-arg') || ''),
      };
    });
    if (!at) continue;
    if (got.has(at.what)) break; // round again
    got.add(at.what);
    if (!at.ring && ring) ((ring = false), problems.push('a focused button has no focus ring: ' + at.what));
  }
  const lost = want.filter((k) => !got.has(k));
  if (lost.length)
    problems.push('Tab does not reach ' + lost.length + ' of ' + total + ' buttons: ' + lost.slice(0, 6).join(', '));
  await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
  return { problems, total };
}

async function main() {
  const args = process.argv.slice(2);
  const onlyPerf = args[0] === 'perf';
  const sizes =
    onlyPerf || args[0] === 'more' || args[0] === 'use'
      ? []
      : Object.keys(SIZES).filter((s) => !args[0] || args[0] === s);
  const onlyState = !onlyPerf && args[1] ? args[1] : null;
  fs.mkdirSync(SHOTS, { recursive: true });
  const server = await serve();
  const base = 'http://127.0.0.1:' + server.address().port + '/hud-demo.html';
  const browser = await chromium.launch({
    args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  let failed = 0;
  let passed = 0;
  const say = (ok, text) => {
    ok ? passed++ : failed++;
    console.log((ok ? 'ok    ' : 'FAIL  ') + text);
  };

  async function open(ctx, query) {
    const page = await ctx.newPage();
    const errors = [];
    page.on(
      'console',
      (msg) =>
        msg.type() === 'error' && !/Failed to load resource/.test(msg.text()) && errors.push('console: ' + msg.text()),
    );
    page.on('pageerror', (e) => errors.push('page error: ' + e.message));
    page.on('response', (r) => {
      if (r.status() >= 400 && MISSING.indexOf(path.basename(r.url().split('?')[0])) < 0)
        errors.push(r.status() + ' ' + r.url());
    });
    await page.goto(base + '?' + query, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__hud && window.__hud.ready, null, { timeout: 20000 });
    await page.evaluate(() => document.fonts.ready);
    const failedToStart = await page.evaluate(() => window.__hud.failed || '');
    if (failedToStart) errors.push('the demo did not start: ' + failedToStart);
    return { page, errors };
  }

  async function look(ctx, sizeName, squad, state, shot) {
    const real = state === 'tip' ? 'fresh' : CLICK[state] ? CLICK[state][0] : state;
    const { page, errors } = await open(ctx, 'squad=' + squad + '&state=' + real);
    const name = sizeName + ' ' + squad + ' ' + state;
    try {
      if (state === 'won' || state === 'lost') await page.waitForSelector('.lfh-dialog', { timeout: 5000 });
      if (state === 'hints') await page.waitForSelector('.lfh-hint:not([hidden])', { timeout: 6000 });
      if (state === 'tip') {
        // a tooltip opens on keyboard focus, not only on hover
        await page.evaluate(() => window.LF.Hud.focus());
        await page.keyboard.press('Tab');
        await page.waitForSelector('.lfh-tip:not([hidden])', { timeout: 3000 });
      }
      if (CLICK[state]) {
        // a popover that is a panel at this width has no button: there is nothing to open
        if (state === 'gotit') await page.waitForSelector('.lfh-hint:not([hidden])', { timeout: 6000 });
        const btn = await page.$(CLICK[state][1]);
        if (btn && (await btn.isVisible())) await btn.click();
        if (state === 'gotit' && (await page.$('.lfh-hint:not([hidden])')))
          errors.push('"Got it" did not close the hint');
      }
      await page.waitForTimeout(350);
      if (shot)
        await page.screenshot({ path: path.join(SHOTS, 'hud-' + sizeName + '-' + squad + '-' + state + '.png') });
      const veil = real === 'paused' || real === 'won' || real === 'lost';
      const problems = errors.concat(await page.evaluate(auditInPage, { veil }));
      if (state === 'tip') await page.evaluate(() => document.activeElement && document.activeElement.blur());
      const tab = await tabWalk(page);
      problems.push.apply(problems, tab.problems);
      problems.push.apply(
        problems,
        errors.filter((e) => problems.indexOf(e) < 0),
      );
      say(
        !problems.length,
        name + ' (' + tab.total + ' buttons)' + (problems.length ? '\n        ' + problems.join('\n        ') : ''),
      );
    } catch (e) {
      say(
        false,
        name + ': ' + e.message.split('\n')[0] + (errors.length ? '\n        ' + errors.join('\n        ') : ''),
      );
    }
    await page.close();
  }

  if (MISSING.length) console.log('note  not written yet, skipped by the page: ' + MISSING.join(', '));

  for (const sizeName of sizes) {
    const ctx = await browser.newContext({ viewport: SIZES[sizeName], deviceScaleFactor: 1, reducedMotion: 'reduce' });
    for (const squad of SQUADS)
      for (const state of STATES) if (!onlyState || onlyState === state) await look(ctx, sizeName, squad, state, true);
    for (const state of MORE) if (!onlyState || onlyState === state) await look(ctx, sizeName, 'trio', state, true);
    await ctx.close();
  }
  if (!args[0] || args[0] === 'more') {
    for (const sizeName of Object.keys(EXTRA_SIZES)) {
      const ctx = await browser.newContext({
        viewport: EXTRA_SIZES[sizeName],
        deviceScaleFactor: 1,
        reducedMotion: 'reduce',
      });
      // one picture each of these, to look at; the rest are only checked
      for (const state of ['away', 'fresh', 'ride', 'paused', 'basic', 'shaper'])
        await look(ctx, sizeName, 'trio', state, state === 'away' || state === 'ride');
      await ctx.close();
    }
  }

  /* the controls do what they say */
  if (!args[0] || args[0] === 'use') {
    const ctx = await browser.newContext({ viewport: SIZES.wide, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const { page, errors } = await open(ctx, 'squad=trio&state=fresh');
    const ui = () =>
      page.evaluate(() => ({
        armed: window.__hud.ui.armed,
        flown: window.__hud.ui.flown,
        paused: window.__hud.ui.paused,
        basics: window.__hud.ui.basics,
        notes: window.__hud.notes.join(),
        focus: document.activeElement
          ? document.activeElement.getAttribute('data-act') || document.activeElement.tagName
          : '',
        dialog: !!document.querySelector('.lfh-dialog'),
        armedCards: document.querySelectorAll('.lfh-card.is-armed').length,
      }));
    const step = async (text, fn, ok) => {
      try {
        await fn();
        await page.waitForTimeout(60);
        const s = await ui();
        say(!!ok(s), 'use: ' + text + (ok(s) ? '' : ' (' + JSON.stringify(s) + ')'));
      } catch (e) {
        say(false, 'use: ' + text + ': ' + e.message.split('\n')[0]);
      }
    };
    await step(
      'a click on a face arms it, and leaves the keyboard with the game',
      () => page.click('.lfh-cards .lfh-face'),
      (s) => s.armed && s.armed.kind === 'face' && s.armed.face === 'P' && s.armedCards === 1 && s.focus === 'BODY',
    );
    await step(
      'a second click disarms it',
      () => page.click('.lfh-cards .lfh-face'),
      (s) => !s.armed && s.armedCards === 0,
    );
    await step(
      'Enter on a focused face arms it and the focus stays',
      async () => {
        await page.evaluate(() => window.LF.Hud.focus());
        await page.keyboard.press('Enter');
      },
      (s) => s.armed && s.focus === 'hud.face',
    );
    const first = (await ui()).flown;
    await step(
      'a click on another pilot flies that pilot',
      () => page.click('[data-act="hud.fly"]:not([aria-pressed="true"])'),
      (s) => s.flown !== first && !s.armed,
    );
    await step(
      'a click on an element die sends the pick command',
      () => page.click('[data-act="hud.pick"][aria-pressed="false"]'),
      () => true,
    );
    const picked = await page.evaluate(() => {
      const h = window.__hud.m.heroes.find((x) => x.uid === window.__hud.ui.flown);
      const on = document.querySelector('[data-act="hud.pick"][aria-pressed="true"]');
      return { pick: (h.rollPick || []).join(), shown: on ? on.getAttribute('data-arg') : '' };
    });
    say(
      picked.pick !== '' && picked.pick === picked.shown,
      'use: the die shown as chosen is the pilot’s own choice in the sim (' + picked.pick + ')',
    );
    await step(
      'the Actions button opens the basic actions',
      () => page.click('[data-act="hud.open"][data-arg="basic"]'),
      (s) => s.basics === true,
    );
    say((await page.$$('.lfh-basicb')).length === 12, 'use: twelve basic actions are listed');
    await step(
      'a basic action arms and the list shuts',
      () => page.click('.lfh-basicb:not([aria-disabled="true"])'),
      (s) => s.armed && s.armed.kind === 'basic' && s.basics === false,
    );
    // the Shaper opens from its button beside the dice: its casts are inside
    const shaperBtn = await page.$('[data-act="hud.open"][data-arg="shaper"]');
    if (shaperBtn && !(await page.$('.lfh-cast:visible'))) await shaperBtn.click();
    const greyed = await page.$('.lfh-cast[aria-disabled="true"]:visible');
    if (greyed) {
      await step(
        'a greyed cast is refused, and what was armed stays armed',
        () => page.click('.lfh-cast[aria-disabled="true"]', { force: true }), // Playwright waits on aria-disabled; a player does not
        (s) => s.armed && s.armed.kind === 'basic',
      );
      const no = await page.evaluate(() => document.querySelector('.lfh-no').textContent);
      say(/\S/.test(no), 'use: the refusal is said in words: "' + no + '"');
    }
    await step(
      'Pause opens the menu with the keyboard on Resume',
      () => page.click('[data-act="hud.pause"]'),
      (s) => s.paused && s.dialog && s.focus === 'hud.resume',
    );
    await step(
      'Escape resumes, and the keyboard goes back to the game',
      () => page.keyboard.press('Escape'),
      (s) => !s.paused && !s.dialog && s.focus === 'BODY',
    );
    await step(
      'Abandon asks first',
      async () => {
        await page.click('[data-act="hud.pause"]');
        await page.click('[data-act="hud.abandon"]');
      },
      (s) => s.paused && s.focus === 'hud.abandon-no' && s.notes === '',
    );
    await step(
      'and then leaves through LF.Mission.quit',
      () => page.click('[data-act="hud.abandon-yes"]'),
      (s) => s.notes === 'quit',
    );
    await step(
      'the HUD can be taken down and put back',
      () =>
        page.evaluate(() => {
          window.LF.Hud.unmount();
          window.LF.Hud.mount(document.getElementById('lf-hud-root'));
          window.LF.Hud.frame(window.__hud.m, window.__hud.ui);
        }),
      () => true,
    );
    say(
      (await page.$$('.lfh-card')).length >= 6 && !errors.length,
      'use: after that the kit is drawn again' + (errors.length ? '\n        ' + errors.join('\n        ') : ''),
    );
    const added = await page.evaluate(() => {
      window.LF.Hud.addPanel({
        ref: 'probe',
        into: 'left',
        every: 2,
        sig: (m) => 'beat' + m.round,
        html: (m) => '<span class="lfh-kick">Probe</span><p>Beat ' + m.round + '</p>',
      });
      window.LF.Hud.frame(window.__hud.m, window.__hud.ui);
      const el = document.querySelector('.lfh-x-probe');
      return el ? el.textContent : '';
    });
    say(/Beat \d+/.test(added), 'use: LF.Hud.addPanel draws a panel of its own ("' + added + '")');
    // what the sim refuses is said in a player's words, not the sim's
    const worded = await page.evaluate(() => {
      const H = window.__hud;
      const ask = (why, cmd) => {
        window.LF.Hud.events([{ t: 'no', uid: H.ui.flown, why, cmd }]);
        return document.querySelector('.lfh-no').textContent;
      };
      return [
        ask('no downed ally', 'rally'),
        ask('busy', 'dash'),
        ask('need 2 AP', 'interact'),
        ask('someone else is driving', 'drive'),
        ask('inside a vehicle', 'shape'),
        ask('stand beside it', 'board'),
      ];
    });
    say(
      worded.every((w) => /^[A-Z].{12,}[.]$/.test(w)) &&
        !worded.some((w) => /^(No downed ally|Busy|Need 2 AP|Someone else is driving|Inside a vehicle|Stand beside it)\.?$/i.test(w)),
      'use: a refusal from the sim is a sentence: "' + worded.join('" / "') + '"',
    );
    const quiet = await page.evaluate(() => {
      const no = document.querySelector('.lfh-no');
      no.textContent = '';
      window.LF.Hud.events([{ t: 'no', uid: window.__hud.ui.flown, why: 'downed', cmd: 'move' }]);
      return no.textContent;
    });
    say(quiet === '', 'use: a move the sim will not take is not worth a sentence');
    // the Terminal survives a visit to another screen, and a mission's first events arrive before its first frame
    const kept = await page.evaluate(() => {
      const H = window.__hud;
      const lines = () => [...document.querySelectorAll('.lfh-term-lines li')].map((l) => l.textContent);
      // the Terminal starts folded to its last line: open it, so that every line it keeps is shown
      const fold = document.querySelector('[data-act="hud.fold"][data-arg="term"]');
      if (fold && fold.getAttribute('aria-expanded') === 'false') fold.click();
      window.LF.Hud.say('A line said before the visit.', 'plain');
      for (let i = 0; i < 12; i++) window.LF.Hud.frame(H.m, H.ui);
      const before = lines();
      window.LF.Hud.unmount();
      window.LF.Hud.mount(document.getElementById('lf-hud-root'));
      // lf-main.js hands a tick's events over before the frame that follows: here, before any frame at all
      const h = H.m.heroes.find((x) => x.uid === H.ui.flown);
      window.LF.Hud.events([{ t: 'roll', uid: h.uid, dice: ['AP', 'AP', 'M'] }]);
      for (let i = 0; i < 12; i++) window.LF.Hud.frame(H.m, H.ui);
      return { before, after: lines() };
    });
    say(
      kept.before.length > 0 && kept.before.every((l) => kept.after.indexOf(l) >= 0),
      'use: the Terminal keeps its lines when the HUD is taken down and put back (' + kept.before.length + ' lines)',
    );
    say(
      /rolls 2 AP, 1 Mass\.$/.test(kept.after[kept.after.length - 1] || ''),
      'use: events handed over before the first frame are heard: "' + (kept.after[kept.after.length - 1] || '') + '"',
    );
    await page.close();
    await ctx.close();
  }

  /* what the HUD costs a frame: 3 pilots, 12 foes, every label on screen */
  if (!args[0] || onlyPerf) {
    const ctx = await browser.newContext({ viewport: SIZES.wide, deviceScaleFactor: 1 });
    for (const mode of ['still', 'live']) {
      const { page, errors } = await open(ctx, 'squad=trio&state=busy&perf=1' + (mode === 'live' ? '&live=1' : ''));
      await page.waitForTimeout(1200);
      await page.evaluate(() => window.__hud.perf(true)); // the first frames build everything once
      await page.waitForTimeout(mode === 'live' ? 9000 : 3000);
      const r = await page.evaluate(() => {
        const m = window.__hud.m;
        return {
          perf: window.__hud.perf(),
          pilots: m.heroes.length,
          foes: m.enemies.filter((e) => e.alive).length,
          beat: m.round,
          simFail: window.__hud.simFail,
          labels: document.querySelectorAll('.lfh-u').length,
        };
      });
      const p = r.perf;
      const line = `LF.Hud.frame, ${mode}: ${r.pilots} pilots, ${r.foes} foes, ${r.labels} labels, beat ${r.beat}: mean ${p.mean.toFixed(3)} ms, median ${p.p50.toFixed(3)}, 95th ${p.p95.toFixed(3)}, worst ${p.max.toFixed(2)} over ${p.frames} frames`;
      say(
        p.frames > 20 && p.mean < BUDGET_MS && !errors.length,
        line +
          (r.simFail ? ' (the sim stopped: ' + r.simFail + ')' : '') +
          (errors.length ? '\n        ' + errors.join('\n        ') : ''),
      );
      await page.close();
    }
    await ctx.close();
  }

  await browser.close();
  server.close();
  console.log(`\n${passed} passed, ${failed} failed. Pictures: ${path.relative(process.cwd(), SHOTS)}/hud-*.png`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
