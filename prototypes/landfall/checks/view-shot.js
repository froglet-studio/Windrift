/* View check: the mission screen in a real browser (Chromium on SwiftShader, 480 x 270).

   It opens game/index.html, starts a Skirmish through the real title screen (Skirmish -> a mission -> To the
   briefing -> Begin mission) for Swarm, Vault, Cascade and the Crossing, and opens the Proving Ground, waits
   for the first frame of each and saves a still. Then, on the Swarm, it plays with real key and mouse events:
   walks, turns the camera, zooms out to the tactical view, arms a card, casts the Shaper into the land; and
   poses what is rare in a short walk (all thirteen foes, every prop before and after, the five vehicles,
   planted zones, states) with LF.Dev.stage, saving a still after each. The `hostile` part plays against the
   seam and the core's rules as a player who does everything at once: see below.

     node prototypes/landfall/checks/view-shot.js              everything (about 4 minutes)
     node prototypes/landfall/checks/view-shot.js swarm        one part: swarm | vault | cascade | crossing |
                                                               proving | input | hostile | end | stages |
                                                               stage:bestiary ...
     LF_SHOT_SIZE=960x540 node ... view-shot.js stages         larger stills (slower)
     LF_SHOT_HUD=1 node ... view-shot.js swarm                 keep the HUD in the stills

   The stills are the view's: the HUD is hidden for the PNG (it is mounted and running all the while, and one
   still, view-swarm-hud.png at 960 x 540, shows the two together).

   It fails on any console error, page error, request outside the folder, a frame the renderer refused, a
   still that is mostly one flat colour, more than 96 primitives or 32 decals, a camera that did not turn or
   zoom when asked, or a mission made by the stand-in while the core (LF.newMission) is on the page.

   `hostile` (three pilots on a Swarm, then one pilot in the Proving Ground) fails when: the first beat's rolls
   do not reach the HUD and the view; the view moves the clock of the core's land (rt.set.frame is the core's
   alone, docs/core.md) or does not pack the land again after a cast; a command is sent that the core does not
   know; a click on open land with nothing armed spends anything, or a click on a foe's head does not Strike it;
   a right click on a HUD panel does not disarm
   or opens the browser's menu; Tab with a card armed does not swap, disarm and stop the pilot left behind; a
   downed pilot is sent moves; a pause leaves a key held or lets a key through; a blurred window does not pause;
   300 keys and clicks in a burst break the loop; the canvas does not follow the window down to 360 px; or a
   second mission leaves more listeners, timers, animation frames, canvases or WebGL objects than the first; or
   E does not board and leave a pocket vehicle, or W A S D steer one with anything but `drive`. PNGs go to checks/shots/view-*.png: look at them. SwiftShader draws this scene at a few
   frames a second, so the stills are drawn one at a time at full size (LF.Mission.dev.hold / draw) and the
   live loop runs at ?scale=0.35 in between. Exits 0 when everything passed. */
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
const SIZE = (process.env.LF_SHOT_SIZE || '480x270').split('x').map(Number);
const SEED = 24;
const HUD = process.env.LF_SHOT_HUD === '1';
const ONLY = process.argv.slice(2);
const want = (name) => !ONLY.length || ONLY.includes(name);
/** Is the Shaper (game/lf-shaper.js) on the page's script list and written? */
const LF_SHAPER = () => /lf-shaper\.js/.test(html) && !MISSING.includes('lf-shaper.js');

const html = fs.readFileSync(path.join(GAME, 'index.html'), 'utf8');
const MISSING = [];
html.replace(/<script src="([^"]+)"/g, (_, src) => !fs.existsSync(path.join(GAME, src)) && MISSING.push(src));

function serve() {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    if (url === '/favicon.ico') return res.writeHead(204).end();
    const file = path.join(GAME, url === '/' ? 'index.html' : url);
    if (file.indexOf(GAME) !== 0 || !fs.existsSync(file) || fs.statSync(file).isDirectory())
      return res.writeHead(404).end('not found');
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    return fs.createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

/* For the `hostile` part, before any script of the page: count what the page holds on to (listeners by target and
   type, timers, animation frames, WebGL objects, audio contexts, elements), and log what the sim is stepped with
   and what the HUD and the view are told. Nothing here changes what the game does. */
const PROBE = () => {
  const P = { listeners: {}, timers: new Set(), intervals: new Set(), rafs: new Set(), audio: 0 };
  P.gl = { ctx: 0, tex: 0, buf: 0, prog: 0, fb: 0, shader: 0, vao: 0 };
  const name = (t) =>
    t === window
      ? 'window'
      : t === document
        ? 'document'
        : t && t.id
          ? '#' + t.id
          : t && t.tagName
            ? t.tagName.toLowerCase()
            : 'other';
  const reg = new Map();
  const add = EventTarget.prototype.addEventListener;
  const rem = EventTarget.prototype.removeEventListener;
  const slot = (target, type, o, make) => {
    let m = reg.get(target);
    if (!m && make) reg.set(target, (m = new Map()));
    if (!m) return null;
    const k = type + '|' + !!(o && (o === true || o.capture));
    if (!m.get(k) && make) m.set(k, new Set());
    return m.get(k) || null;
  };
  EventTarget.prototype.addEventListener = function (type, fn, o) {
    if (fn && (this === window || this === document || this instanceof Element)) {
      const s = slot(this, type, o, true);
      const k = name(this) + ':' + type;
      if (!s.has(fn)) {
        s.add(fn);
        P.listeners[k] = (P.listeners[k] || 0) + 1;
        if (o && o.once) {
          const self = this;
          add.call(this, type, () => s.delete(fn) && P.listeners[k]--, o);
        }
      }
    }
    return add.apply(this, arguments);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, o) {
    const s = slot(this, type, o, false);
    if (s && s.delete(fn)) P.listeners[name(this) + ':' + type]--;
    return rem.apply(this, arguments);
  };
  const st = window.setTimeout;
  const ct = window.clearTimeout;
  const si = window.setInterval;
  const ci = window.clearInterval;
  const ra = window.requestAnimationFrame;
  const ca = window.cancelAnimationFrame;
  window.setTimeout = function (fn, ms, ...rest) {
    const id = st(
      function () {
        P.timers.delete(id);
        return typeof fn === 'function' ? fn.apply(this, arguments) : undefined;
      },
      ms,
      ...rest,
    );
    P.timers.add(id);
    return id;
  };
  window.clearTimeout = (id) => (P.timers.delete(id), ct(id));
  window.setInterval = function (...args) {
    const id = si(...args);
    P.intervals.add(id);
    return id;
  };
  window.clearInterval = (id) => (P.intervals.delete(id), ci(id));
  window.requestAnimationFrame = function (fn) {
    const id = ra((t) => (P.rafs.delete(id), fn(t)));
    P.rafs.add(id);
    return id;
  };
  window.cancelAnimationFrame = (id) => (P.rafs.delete(id), ca(id));
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind) {
    const had = this.__counted;
    const c = getContext.apply(this, arguments);
    if (c && /webgl/.test(kind) && !had) {
      this.__counted = true;
      P.gl.ctx++;
      const pairs = {
        Texture: 'tex',
        Buffer: 'buf',
        Program: 'prog',
        Framebuffer: 'fb',
        Shader: 'shader',
        VertexArray: 'vao',
      };
      for (const what of Object.keys(pairs)) {
        const make = c['create' + what].bind(c);
        const drop = c['delete' + what].bind(c);
        c['create' + what] = (...a) => (P.gl[pairs[what]]++, make(...a));
        c['delete' + what] = (x) => (x && P.gl[pairs[what]]--, drop(x));
      }
    }
    return c;
  };
  const AC = window.AudioContext;
  if (AC) {
    window.AudioContext = function (...a) {
      P.audio++;
      return new AC(...a);
    };
    window.AudioContext.prototype = AC.prototype;
  }
  window.__snap = () => ({
    listeners: Object.fromEntries(Object.entries(P.listeners).filter(([, v]) => v)),
    timers: P.timers.size,
    intervals: P.intervals.size,
    rafs: P.rafs.size,
    gl: Object.assign({}, P.gl),
    audio: P.audio,
    dom: document.querySelectorAll('*').length,
    canvases: document.querySelectorAll('canvas').length,
  });
  /* the log: wrapped once the page's scripts have run */
  const L = (window.__log = { cmds: [], no: [], hud: [], view: [], inView: false, viewFrames: 0 });
  document.addEventListener('DOMContentLoaded', () => {
    const LF = window.LF;
    if (!LF || !LF.step || !LF.View) return;
    const tick = () => (LF.Mission && LF.Mission.m ? LF.Mission.m.lf.tick : -1);
    const step = LF.step;
    LF.step = function (m, cmds) {
      for (const c of cmds || []) L.cmds.push(Object.assign({ tick: m.lf.tick }, c));
      const ev = step.apply(this, arguments);
      for (const e of ev || [])
        if (e.t === 'no') L.no.push({ tick: m.lf.tick, why: String(e.why), cmd: e.cmd, uid: e.uid });
      return ev;
    };
    const told = (list, into) =>
      list && list.length && !list[0].local && into.push({ tick: tick(), t: list.map((e) => e.t) });
    if (LF.Hud && LF.Hud.events) {
      const events = LF.Hud.events;
      LF.Hud.events = function (list) {
        told(list, L.hud);
        return events.apply(this, arguments);
      };
    }
    const events = LF.View.events;
    LF.View.events = function (list) {
      told(list, L.view);
      return events.apply(this, arguments);
    };
    const frame = LF.View.frame;
    LF.View.frame = function () {
      L.inView = true;
      try {
        return frame.apply(this, arguments);
      } finally {
        L.inView = false;
      }
    };
  });
};

let failed = 0;
const say = (ok, text) => {
  if (!ok) failed++;
  console.log((ok ? 'ok    ' : 'FAIL  ') + text);
};
const info = (text) => console.log('info  ' + text);

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const server = await serve();
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  const browser = await chromium.launch({
    args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const errors = [];

  async function open(size, query, init) {
    const page = await browser.newPage({ viewport: { width: (size || SIZE)[0], height: (size || SIZE)[1] } });
    page.on('console', (msg) => {
      const text = msg.text();
      // a warning the game itself wrote (the autopilot failed, say) is a failure too
      if (msg.type() === 'warning' && /^Landfall:/.test(text)) errors.push('console warning: ' + text);
      if (msg.type() !== 'error') return;
      // a script the page lists that is not written yet answers 404: expected, and nothing else is
      if (/Failed to load resource/.test(text) && MISSING.some((f) => (msg.location().url || '').endsWith('/' + f)))
        return;
      errors.push('console: ' + text + ' @ ' + (msg.location().url || ''));
    });
    page.on('pageerror', (e) => errors.push('page error: ' + ((e && e.stack) || e)));
    page.on('request', (r) => {
      if (r.url().indexOf(base) !== 0 && !/^data:|^blob:/.test(r.url()))
        errors.push('request outside the folder: ' + r.url());
    });
    if (init) await page.addInitScript(init);
    await page.goto(base + 'index.html?seed=' + SEED + '&scale=0.35&autopause=0&dev=1' + (query || ''));
    await page.waitForSelector('[data-act="skirmish"]');
    return page;
  }
  /** Through the real screens: the title, the skirmish screen, the briefing, the mission. */
  async function start(page, archetype, squad) {
    const picks = (n) => {
      const ids = LF.Run.prebuilts()
        .slice(0, n)
        .map((p) => p.id);
      LF.App.ui.skirmish = Object.assign(LF.App.ui.skirmish || {}, { picks: ids });
      LF.App.render();
    };
    if (archetype === 'proving') {
      await page.click('[data-act="proving"]');
      if (squad) await page.evaluate(picks, squad);
    } else {
      if (squad) await page.evaluate(picks, squad);
      await page.click('[data-act="skirmish"]');
      await page.click(`[data-act="arch"][data-arg="${archetype}"]`);
      if (squad) await page.evaluate(picks, squad);
    }
    await page.click('[data-act="start"]');
    await page.waitForSelector('[data-act="begin"]');
    await page.click('[data-act="begin"]');
    await page.waitForFunction(
      () => window.LF && LF.Mission && LF.Mission.m && LF.Mission.dev.state().frames >= 2 && LF.View.stats.drawn,
      null,
      { timeout: 60000 },
    );
    const st = await page.evaluate(() =>
      Object.assign(LF.Mission.dev.state(), {
        screen: LF.App.screen,
        launched: LF.Run.launchedWith,
        launchError: LF.Run.launchError || '',
        hasCore: typeof LF.newMission === 'function',
      }),
    );
    // the stand-in is a fallback for a page without the core: with the core there, a mission it did not make
    // is a failure, not a note
    if (st.hasCore)
      say(
        st.core && st.launched === 'LF.newMission' && !st.launchError,
        `${archetype}: the mission is the core's own (${st.launched}${st.launchError ? ': ' + st.launchError.split('\n')[0] : ''})`,
      );
    return st;
  }
  /** One frame at full size with the loop held, checked, then a PNG of the page as the player sees it. */
  async function still(page, name, opts) {
    opts = opts || {};
    const r = await page.evaluate(
      ({ dt, ticks }) => {
        const D = LF.Mission.dev;
        D.hold(true);
        if (ticks) D.tick(ticks);
        D.draw(1, dt);
        const st = D.draw(1, 0);
        const px = LF.View.renderer().readPixels();
        // how varied the picture is: the share of its most common coarse colour, and how dark it is
        const seen = {};
        let dark = 0;
        const count = px.length / 4;
        for (let k = 0; k < px.length; k += 4) {
          const key = (px[k] >> 4) + ',' + (px[k + 1] >> 4) + ',' + (px[k + 2] >> 4);
          seen[key] = (seen[key] || 0) + 1;
          if (px[k] + px[k + 1] + px[k + 2] < 24) dark++;
        }
        let most = 0;
        for (const k of Object.keys(seen)) if (seen[k] > most) most = seen[k];
        const m = LF.Mission.m;
        return {
          st,
          flat: most / count,
          dark: dark / count,
          colours: Object.keys(seen).length,
          warn: m.lf.warn.slice(),
          tick: m.lf.tick,
          error: D.state().error,
        };
      },
      { dt: opts.dt == null ? 0.25 : opts.dt, ticks: opts.ticks || 0 },
    );
    const file = path.join(SHOTS, 'view-' + name + '.png');
    // the HUD is another check's subject (and is built for a larger screen than this one): the view's stills
    // are taken without it, unless the still asks for it or LF_SHOT_HUD=1
    const bare = !(opts.hud || HUD);
    if (bare)
      await page.addStyleTag({ content: '#lf-hud-root{visibility:hidden !important}' }).then((h) => (opts.tag = h));
    await page.screenshot({ path: file });
    if (bare && opts.tag) await opts.tag.evaluate((el) => el.remove());
    if (!opts.keep) await page.evaluate(() => LF.Mission.dev.hold(false));
    const s = r.st || {};
    say(
      !!s.drawn && !r.error,
      `${name}: drawn (${s.prims} primitives, ${s.decals} decals, ${s.sprites} sprites, ${Math.round(s.ms)} ms)${r.error ? ' ' + r.error : ''}`,
    );
    say(s.prims <= 96 && s.decals <= 32, `${name}: inside the budget of 96 primitives and 32 decals`);
    say(
      r.flat < 0.7 && r.dark < 0.5 && r.colours > 24,
      `${name}: a picture, not a flat or black frame (${r.colours} coarse colours, ${(r.flat * 100).toFixed(0)}% the commonest, ${(r.dark * 100).toFixed(0)}% near black)`,
    );
    return r;
  }
  const settle = (page, ms) => page.waitForTimeout(ms);
  /** The point of the canvas nearest (fx, fy) of the window that no HUD panel covers: where a player can click the land. */
  const freePoint = (page, fx, fy) =>
    page.evaluate(
      ([fx, fy]) => {
        const W = innerWidth;
        const H = innerHeight;
        let best = null;
        let bd = 1e9;
        for (let y = 0.08; y <= 0.92; y += 0.03) {
          for (let x = 0.08; x <= 0.92; x += 0.03) {
            const el = document.elementFromPoint(x * W, y * H);
            if (!el || el.id !== 'lf-canvas') continue;
            const d = Math.hypot(x - fx, (y - fy) * 1.6);
            if (d < bd) {
              bd = d;
              best = { x: Math.round(x * W), y: Math.round(y * H) };
            }
          }
        }
        return best;
      },
      [fx, fy],
    );
  const camOf = (page) =>
    page.evaluate(() => ({ yaw: LF.View.yaw(), zoom: LF.View.zoom(), dist: LF.View.cam() ? LF.View.cam().dist : 0 }));

  /* ── the first frame of each mission ── */
  for (const a of ['swarm', 'vault', 'cascade', 'crossing', 'proving']) {
    if (!want(a)) continue;
    const page = await open();
    const st = await start(page, a);
    say(
      st.screen === 'mission' && !st.error,
      `${a}: the mission screen is up through the real title screen (${st.launched || 'no launcher'}${st.core ? ', core' : ', stand-in'}${st.hud ? ', HUD' : ', no HUD'})`,
    );
    if (st.launchError)
      info(`${a}: LF.newMission failed and the engine's mission was used: ${st.launchError.split('\n')[0]}`);
    const r = await still(page, a + '-first');
    if (r.warn.length) info(`${a}: m.lf.warn = ${r.warn.join(', ')}`);
    await page.evaluate(() => LF.View.setCam({ zoom: 1, snap: true }));
    await still(page, a + '-tactical', { dt: 0 });
    if (a === 'swarm') {
      // the view and the HUD together, at a size the HUD is built for
      await page.evaluate(() => LF.View.setCam({ zoom: 0.3, snap: true }));
      await page.setViewportSize({ width: 960, height: 540 });
      await settle(page, 300);
      await still(page, 'swarm-hud', { dt: 0, hud: true });
      await page.setViewportSize({ width: SIZE[0], height: SIZE[1] });
    }
    await page.close();
  }

  /* ── real input on a Swarm, at a size where the HUD leaves the land open, with the HUD up and taking its own clicks ── */
  if (want('input')) {
    const BIG = [960, 540];
    const page = await open(BIG);
    await start(page, 'swarm');
    // the HUD's labels follow the units, so a point is looked for again before each press
    let mid = await freePoint(page, 0.5, 0.42);
    let ahead = await freePoint(page, 0.6, 0.42);
    say(
      !!mid && !!ahead,
      `the HUD leaves land to click at ${BIG[0]} x ${BIG[1]} (${mid ? mid.x + ',' + mid.y : 'none'} and ${ahead ? ahead.x + ',' + ahead.y : 'none'})`,
    );
    if (!mid || !ahead) throw new Error('no free point on the canvas');
    await page.mouse.move(mid.x, mid.y);
    const at0 = await page.evaluate(() => {
      const h = LF.Mission.m.heroes.find((x) => x.uid === LF.Mission.ui.flown);
      return { x: h.lf.x, z: h.lf.z, yaw: h.lf.yaw };
    });
    await page.keyboard.down('KeyW');
    await settle(page, 2500);
    await still(page, 'input-walk', { dt: 0.1 });
    await page.keyboard.up('KeyW');
    const at1 = await page.evaluate(() => {
      const h = LF.Mission.m.heroes.find((x) => x.uid === LF.Mission.ui.flown);
      return { x: h.lf.x, z: h.lf.z, yaw: h.lf.yaw, ticks: LF.Mission.dev.state().ticks };
    });
    const went = Math.hypot(at1.x - at0.x, at1.z - at0.z);
    say(went > 0.004, `W walks the flown pilot (${(went * 100).toFixed(1)} m in ${at1.ticks} ticks)`);

    const c0 = await camOf(page);
    mid = (await freePoint(page, 0.5, 0.42)) || mid;
    await page.mouse.move(mid.x, mid.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(mid.x + 120, mid.y - 20, { steps: 6 });
    await page.mouse.up({ button: 'right' });
    await settle(page, 900);
    const c1 = await camOf(page);
    say(
      Math.abs(c1.yaw - c0.yaw) > 0.3,
      `right-drag turns the camera (${c0.yaw.toFixed(2)} to ${c1.yaw.toFixed(2)} rad)`,
    );
    await still(page, 'input-turn');

    await page.mouse.move(mid.x, mid.y);
    for (let i = 0; i < 8; i++) await page.mouse.wheel(0, 400);
    await settle(page, 1200);
    const c2 = await camOf(page);
    say(
      c2.zoom > 0.95 && c2.dist > c1.dist * 2,
      `the wheel zooms out to the tactical view (boom ${(c1.dist * 100).toFixed(0)} m to ${(c2.dist * 100).toFixed(0)} m)`,
    );
    await still(page, 'input-tactical');
    // the whole site is on screen: the four corners of the fence project inside the canvas
    const corners = await page.evaluate(() => {
      const f = LF.Mission.m.lf.site.fence;
      const s = LF.rt ? LF.rt(LF.Mission.m).set : LF.Dev.rt(LF.Mission.m).set;
      return [
        [f.x0, f.z0],
        [f.x1, f.z0],
        [f.x1, f.z1],
        [f.x0, f.z1],
      ].map(([x, z]) => {
        const p = LF.View.project(x, s.groundY(x, z), z);
        return { x: p.x / innerWidth, y: p.y / innerHeight, behind: p.behind };
      });
    });
    say(
      corners.every((p) => !p.behind && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1),
      'the tactical view holds the whole site: ' + corners.map((p) => p.x.toFixed(2) + ',' + p.y.toFixed(2)).join('  '),
    );
    // back in, to where the mission opens: between the chase view (zoom 0) and the tactical view (zoom 1)
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -250);
    await page.mouse.wheel(0, -111);
    await settle(page, 1200);
    const c3 = await camOf(page);
    say(
      c3.zoom > 0.2 && c3.zoom < 0.4,
      `the wheel zooms back in (zoom ${c3.zoom.toFixed(2)}, boom ${(c3.dist * 100).toFixed(0)} m)`,
    );

    // arm the first card whose Physical face needs a target, with the mouse on the land ahead
    await page.mouse.move(ahead.x, ahead.y);
    const key = await page.evaluate(() => {
      const M = LF.Mission;
      const h = M.m.heroes.find((x) => x.uid === M.ui.flown);
      const kit = LF.Input.kit(h);
      for (let i = 0; i < kit.length; i++)
        if (LF.Input.needsTarget(M.m, h.uid, { kind: 'face', card: kit[i], face: 'P' })) return i + 1;
      return 1;
    });
    await page.keyboard.press('Digit' + key);
    await settle(page, 500);
    const armed = await page.evaluate(() => ({
      armed: LF.Mission.ui.armed,
      aim: LF.Mission.ui.aim,
      cursor: LF.Mission.ui.cursor,
    }));
    say(
      !!armed.armed && armed.armed.kind === 'face' && armed.armed.face === 'P',
      `key ${key} arms a card's Physical face (${armed.armed ? armed.armed.card : 'nothing'}), reach ${armed.aim ? (armed.aim.reach * 100).toFixed(1) + ' m' : 'unknown'}, ${armed.aim && armed.aim.ok ? 'in reach' : 'out of reach: ' + (armed.aim ? armed.aim.why : 'no aim')}`,
    );
    say(!!armed.cursor && armed.cursor.ok, 'the mouse picks a point on the land');
    await still(page, 'input-armed');
    await still(page, 'input-armed-hud', { dt: 0, hud: true });
    await page.keyboard.press('KeyF');
    const flipped = await page.evaluate(() => LF.Mission.ui.armed && LF.Mission.ui.armed.face);
    info(`F ${flipped === 'E' ? 'flips to the Ethereal face' : 'does not flip (that face is not awakened)'}`);
    mid = (await freePoint(page, 0.5, 0.42)) || mid;
    await page.mouse.click(mid.x, mid.y, { button: 'right' });
    const disarmed = await page.evaluate(() => LF.Mission.ui.armed === null);
    say(disarmed, 'a right click disarms');

    // nothing armed: a left click on the land is a basic Strike when a foe is in reach, and nothing otherwise
    const q0 = await page.evaluate(() => LF.Mission.m.lf.tick);
    ahead = (await freePoint(page, 0.6, 0.42)) || ahead;
    await page.mouse.click(ahead.x, ahead.y);
    await settle(page, 300);
    const stillFlown = await page.evaluate(() => ({ armed: LF.Mission.ui.armed, tick: LF.Mission.m.lf.tick }));
    say(
      stillFlown.armed === null && stillFlown.tick > q0,
      'a left click on open land with nothing armed leaves nothing armed, and the mission runs on',
    );

    // the Shaper: Z arms Raise; a cast the pilot can pay for (one banked etherion of its element) is then armed
    // by its own key, and a click casts it at the cursor
    const before = await page.evaluate(() => LF.Mission.m.lf.casts.length);
    await page.keyboard.press('KeyZ');
    ahead = (await freePoint(page, 0.6, 0.42)) || ahead;
    await page.mouse.move(ahead.x, ahead.y);
    await settle(page, 400);
    const zArmed = await page.evaluate(() => LF.Mission.ui.armed);
    say(!!zArmed && zArmed.kind === 'shape' && zArmed.cast === 'raise', 'Z arms the Mass cast, Raise');
    const payKey = await page.evaluate(() => {
      const M = LF.Mission;
      const h = M.m.heroes.find((x) => x.uid === M.ui.flown);
      const casts = (LF.Shaper && LF.Shaper.CASTS) || [];
      const c = casts.find((q) => !q.shift && T.canPay(h, 0, q.el, 1));
      return c ? 'Key' + c.key : null;
    });
    if (payKey && payKey !== 'KeyZ') await page.keyboard.press(payKey);
    await settle(page, 300);
    const shape = await page.evaluate(() => {
      const M = LF.Mission;
      const cmd = LF.Input.commandFor(
        M.m,
        M.m.heroes.find((x) => x.uid === M.ui.flown),
        M.ui.armed,
        M.ui.aim,
        M.ui.cursor,
      );
      return {
        armed: M.ui.armed,
        aim: M.ui.aim ? { ok: M.ui.aim.ok, why: M.ui.aim.why, zone: !!M.ui.aim.zone } : null,
        can: LF.can ? LF.can(M.m, cmd) : null,
      };
    });
    if (LF_SHAPER())
      say(
        !!shape.aim && shape.aim.zone && shape.aim.ok === !!(shape.can && shape.can.ok),
        `the aim of ${shape.armed ? shape.armed.cast : 'nothing'} is the Shaper's own, and agrees with LF.can (${shape.aim && shape.aim.ok ? 'in reach and paid for' : shape.aim ? shape.aim.why : 'no aim'})`,
      );
    // the aim's own tooltip sits beside the cursor: the press goes where the canvas is open
    const castAt = await page.evaluate(
      ([x, y]) => (document.elementFromPoint(x, y) || {}).id === 'lf-canvas',
      [ahead.x, ahead.y],
    );
    if (!castAt) ahead = (await freePoint(page, 0.6, 0.42)) || ahead;
    const packs0 = await page.evaluate(() => LF.View.stats.packs);
    await page.mouse.click(ahead.x, ahead.y);
    await settle(page, 1500);
    let after = await page.evaluate(() => LF.Mission.m.lf.casts.length);
    if (after > before) {
      const packs1 = await page.evaluate(() => LF.View.stats.packs);
      say(
        packs1 > packs0,
        `a click casts ${shape.armed.cast} into the land through the sim (${after - before} in m.lf.casts), and the view packs it (${packs1 - packs0} packs)`,
      );
    } else {
      // a cast the sim said it would carry out and did not is a failure; one it refused is a note
      say(
        !(shape.can && shape.can.ok),
        `the cast was refused (${shape.can ? shape.can.why : 'no LF.can'}); raising the ground with LF.castLand instead, so the still shows moved land`,
      );
      after = await page.evaluate(() => {
        const M = LF.Mission;
        const c = M.ui.cursor;
        if (typeof LF.castLand === 'function') LF.castLand(M.m, { cast: 'raise', x: c.x, z: c.z, r: 0.02, p: 0.8 });
        return M.m.lf.casts.length;
      });
      say(after > before, 'LF.castLand raised the ground under the cursor');
    }
    await still(page, 'input-cast', { ticks: 20 });
    const esc0 = await page.evaluate(() => ({
      armed: LF.Mission.ui.armed && LF.Mission.ui.armed.kind,
      paused: LF.Mission.ui.paused,
      over: LF.Mission.m.over,
    }));
    await page.keyboard.press('Escape');
    const esc1 = await page.evaluate(() => ({ armed: LF.Mission.ui.armed, paused: LF.Mission.ui.paused }));
    await page.keyboard.press('Escape');
    const paused = await page.evaluate(() => LF.Mission.ui.paused);
    say(
      esc0.armed === 'shape' && esc1.armed === null && !esc1.paused && paused,
      `Esc disarms, then pauses (armed ${esc0.armed}, then ${esc1.armed ? 'still armed' : 'disarmed'}${esc1.paused ? ' and paused' : ''}, then ${paused ? 'paused' : 'not paused'}${esc0.over ? '; the mission was over' : ''})`,
    );
    await settle(page, 500);
    const t0 = await page.evaluate(() => LF.Mission.m.lf.tick);
    await settle(page, 500);
    const t1 = await page.evaluate(() => LF.Mission.m.lf.tick);
    say(t1 === t0, 'nothing moves while paused');
    await page.screenshot({ path: path.join(SHOTS, 'view-input-paused.png') });
    await page.keyboard.press('Escape');
    await settle(page, 300);
    const resumed = await page.evaluate(() => !LF.Mission.ui.paused);
    say(resumed, 'Esc again resumes');
    await page.close();
  }

  /* ── a hostile player: the seam, the core's rules, and what is left behind ── */
  if (want('hostile')) {
    const page = await open([960, 540], '', PROBE);
    // the hints are the HUD's and come and go over the land: off, so that a point found free stays free
    await page.evaluate(() => LF.App.setPref && LF.App.setPref('hints', false));
    const title0 = await page.evaluate(() => window.__snap());
    await start(page, 'swarm', 3);
    const state = () =>
      page.evaluate(() => {
        const M = LF.Mission;
        const m = M.m;
        const h = m.heroes.find((x) => x.uid === M.ui.flown);
        return {
          flown: M.ui.flown,
          armed: M.ui.armed,
          paused: M.ui.paused,
          focus: M.ui.focus,
          tick: m.lf.tick,
          over: !!m.over,
          v: h ? [h.lf.vx, h.lf.vz] : null,
          heroes: m.heroes.map((x) => ({ uid: x.uid, down: !!x.downed })),
          keys: Object.keys(LF.Input.keys),
          packs: LF.View.stats.packs,
          moving: m.lf.tick <= m.lf.landUntil, // the land is still moving from some cast (the autopilot's too)
        };
      });
    const drain = () => page.evaluate(() => ({ cmds: window.__log.cmds.splice(0), no: window.__log.no.splice(0) }));
    const pause = (ms) => settle(page, ms);

    /* the first beat */
    const first = await page.evaluate(() => ({ hud: window.__log.hud[0] || null, view: window.__log.view[0] || null }));
    const opens = (l) => !!l && l.tick === 0 && l.t.includes('beat') && l.t.filter((t) => t === 'roll').length === 3;
    say(
      opens(first.hud) && opens(first.view),
      `the first beat and its three rolls reach the HUD and the view before any tick (${first.hud ? first.hud.t.join(' ') : 'nothing'})`,
    );

    /* the land is the core's */
    await page.evaluate(() => {
      const set = LF.rt(LF.Mission.m).set;
      const real = set.frame;
      set.frame = function () {
        if (window.__log.inView) window.__log.viewFrames++;
        return real.apply(this, arguments);
      };
    });
    const l0 = await state();
    await pause(500);
    const l1 = await state();
    say(l1.packs === l0.packs && l1.tick > l0.tick, `a land that is still is not packed again (${l1.packs} pack)`);
    const cast = await page.evaluate(() => {
      const M = LF.Mission;
      const h = M.m.heroes.find((x) => x.uid === M.ui.flown);
      const yaw = LF.View.yaw();
      const done = LF.castLand(M.m, {
        cast: 'raise',
        x: h.lf.x + Math.cos(yaw) * 0.05,
        z: h.lf.z + Math.sin(yaw) * 0.05,
        r: 0.03,
        p: 0.8,
      });
      return !!done;
    });
    await pause(500);
    const l2 = await state();
    say(
      cast && l2.packs > l1.packs,
      `a cast into the land is packed and drawn as it moves (${l2.packs - l1.packs} packs in 0.5 s)`,
    );
    await page.waitForFunction(() => LF.Mission.m.lf.tick > LF.Mission.m.lf.landUntil + 4, null, { timeout: 30000 });
    const l3 = await state();
    await pause(400);
    const l4 = await state();
    // the other pilot is flown by the autopilot, which may cast into the land in the meantime: then it moves again
    say(
      l4.packs === l3.packs || l4.moving,
      l4.packs === l3.packs ? 'and no longer once it has settled' : 'and only again when another cast moves the land',
    );
    say(
      (await page.evaluate(() => window.__log.viewFrames)) === 0,
      "the view never moves the clock of the core's land (no rt.set.frame from LF.View.frame)",
    );
    await still(page, 'hostile-cast');

    /* a click on open land with nothing armed */
    let free = await freePoint(page, 0.5, 0.3);
    await page.mouse.move(free.x, free.y);
    await pause(200);
    await drain();
    await page.mouse.click(free.x, free.y);
    await pause(200);
    let got = await drain();
    say(
      !got.cmds.some((c) => c.t !== 'look' && c.t !== 'move'),
      'a click on open land with nothing armed sends nothing (no Strike on a foe the cursor is not on)',
    );

    // ... and with the pointer on a foe's head it Strikes that foe. The check stands the nearest foe 3 m in
    // front of the pilot for this (the view never writes to the mission), with the loop held.
    const head = await page.evaluate(() => {
      const M = LF.Mission;
      const m = M.m;
      const h = m.heroes.find((x) => x.uid === M.ui.flown);
      const e = m.enemies.filter((x) => x.alive && x.lf).sort((a, b) => LF.dist(a, h) - LF.dist(b, h))[0];
      if (!e) return null;
      const yaw = LF.View.yaw();
      M.dev.hold(true);
      e.lf.x = h.lf.x + Math.cos(yaw) * 0.03;
      e.lf.z = h.lf.z + Math.sin(yaw) * 0.03;
      e.lf.y = LF.ground(m, e.lf.x, e.lf.z, h.lf.y);
      // from the chase view the land under its head is furthest behind it
      LF.View.setCam({ zoom: 0, snap: true });
      M.dev.draw(0.35, 0);
      const p = LF.View.project(e.lf.x, e.lf.y + 0.9 * e.lf.h, e.lf.z);
      return { x: p.x, y: p.y, uid: e.uid, open: (document.elementFromPoint(p.x, p.y) || {}).id === 'lf-canvas' };
    });
    if (head && head.open) {
      await page.mouse.move(head.x, head.y);
      await page.evaluate(() => {
        LF.Mission.dev.draw(0.35, 0);
        window.__log.cmds.length = 0;
      });
      await page.mouse.click(head.x, head.y);
      const far = await page.evaluate((uid) => {
        const M = LF.Mission;
        const e = M.m.enemies.find((x) => x.uid === uid);
        M.dev.tick(1);
        const far = Math.hypot(M.ui.cursor.x - e.lf.x, M.ui.cursor.z - e.lf.z);
        LF.View.setCam({ zoom: 0.3, snap: true });
        M.dev.hold(false);
        return far;
      }, head.uid);
      got = await drain();
      say(
        got.cmds.some((c) => c.t === 'basic' && c.key === 'strike' && c.target === head.uid),
        `a click on a foe's head with nothing armed Strikes that foe (the land under the pointer is ${(far * 100).toFixed(1)} m behind it)`,
      );
    } else {
      await page.evaluate(() => {
        LF.View.setCam({ zoom: 0.3, snap: true });
        LF.Mission.dev.hold(false);
      });
      info('no foe could be stood in the open in front of the pilot: the click on a foe was skipped');
    }

    /* a right click anywhere on the mission disarms */
    await page.keyboard.press('KeyZ');
    const onHud = await page.evaluate(() => {
      for (let y = 0.95; y > 0.5; y -= 0.02)
        for (let x = 0.3; x < 0.7; x += 0.02) {
          const el = document.elementFromPoint(x * innerWidth, y * innerHeight);
          if (el && el.id !== 'lf-canvas' && el.closest('#lf-mission-root') && !el.closest('button'))
            return { x: Math.round(x * innerWidth), y: Math.round(y * innerHeight) };
        }
      return null;
    });
    await page.evaluate(() => {
      window.__menu = null;
      window.addEventListener('contextmenu', (e) => (window.__menu = e.defaultPrevented), { once: true });
    });
    const z0 = await state();
    if (onHud) await page.mouse.click(onHud.x, onHud.y, { button: 'right' });
    await pause(100);
    const z1 = await state();
    say(
      !!onHud && !!z0.armed && z1.armed === null && (await page.evaluate(() => window.__menu)) === true,
      "a right click on a HUD panel disarms, and the browser's menu stays shut",
    );

    /* arming, then swapping pilot, with W held */
    await page.keyboard.down('KeyW');
    await pause(300);
    await page.keyboard.press('KeyX');
    const a0 = await state();
    await drain();
    await page.keyboard.press('Tab');
    await pause(250);
    const a1 = await state();
    got = await drain();
    const oldV = await page.evaluate((uid) => {
      const h = LF.Mission.m.heroes.find((x) => x.uid === uid);
      return [h.lf.vx, h.lf.vz];
    }, a0.flown);
    say(
      !!a0.armed && a1.flown !== a0.flown && a1.armed === null,
      `Tab with a cast armed flies the next pilot with nothing armed (${a0.flown} to ${a1.flown})`,
    );
    // with the autopilot on the page (lf-bot.js) the pilot left behind is its to fly (lf-main.js); without it, it stops
    const bot = await page.evaluate(() => !!(window.LF && LF.Bot && typeof LF.Bot.cmds === 'function'));
    say(
      bot
        ? got.cmds.some((c) => c.uid === a0.flown)
        : got.cmds.some((c) => c.t === 'move' && c.uid === a0.flown && !c.x && !c.z) && !oldV[0] && !oldV[1],
      bot
        ? 'the pilot left behind is flown by the autopilot from the next tick'
        : 'the pilot left behind is told to stop, and stops',
    );
    say(
      got.cmds.some((c) => c.t === 'move' && c.uid === a1.flown && (c.x || c.z)),
      'and the W still held moves the pilot now flown',
    );

    /* a pause in the middle of a beat, with W and Q held */
    await page.keyboard.down('KeyQ');
    await pause(150);
    const p0 = await state();
    await page.keyboard.press('Escape');
    await pause(150);
    const p1 = await state();
    say(
      p0.focus && p1.paused && !p1.focus && !p1.keys.length,
      `Esc pauses and lets go of every key (focus ${p0.focus ? 'was on' : 'was off'}, ${p1.keys.length} keys held after)`,
    );
    await drain();
    // (Tab, Space and Enter belong to the pause menu's own buttons while it is up)
    for (const k of ['Digit1', 'Digit2', 'KeyZ', 'KeyE', 'KeyR', 'KeyT', 'KeyF', 'KeyB', 'KeyQ', 'KeyA', 'KeyG'])
      await page.keyboard.press(k);
    await pause(300);
    const p2 = await state();
    got = await drain();
    say(
      p2.paused && p2.tick === p1.tick && p2.armed === null && p2.flown === p1.flown && !got.cmds.length,
      `nothing moves and no key gets through while paused (${got.cmds.length} commands, tick ${p1.tick} to ${p2.tick})`,
    );
    await page.keyboard.up('KeyW');
    await page.keyboard.up('KeyQ');
    await page.keyboard.press('Escape');
    await pause(200);
    const p3 = await state();
    say(!p3.paused && !p3.focus, 'Esc resumes at full speed');

    /* a blurred window pauses (the check runs with ?autopause=0: on for this) */
    await page.keyboard.down('KeyD');
    await page.evaluate(() => {
      LF.Mission.dev.S.autoPause = true;
      window.dispatchEvent(new Event('blur'));
    });
    const b1 = await state();
    await page.evaluate(() => (LF.Mission.dev.S.autoPause = false));
    await page.keyboard.up('KeyD');
    say(b1.paused && !b1.keys.length, 'a window that loses the keyboard pauses the mission and lets go of the keys');
    await page.keyboard.press('Escape');
    await pause(150);

    /* 300 keys and clicks in a burst */
    const KEYS = [
      'KeyW',
      'KeyA',
      'KeyS',
      'KeyD',
      'KeyQ',
      'KeyE',
      'KeyR',
      'KeyT',
      'KeyF',
      'KeyB',
      'KeyZ',
      'KeyX',
      'KeyC',
    ].concat(
      ['KeyV', 'KeyG', 'KeyH', 'Space', 'Tab', 'Escape', 'ArrowLeft', 'ArrowUp', 'ShiftLeft'],
      [1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => 'Digit' + d),
    );
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0), seed / 4294967296);
    const m0 = await state();
    await drain();
    for (let i = 0; i < 300; i++) {
      const r = rnd();
      if (r < 0.55) await page.keyboard.down(KEYS[Math.floor(rnd() * KEYS.length)]);
      else if (r < 0.8) await page.keyboard.up(KEYS[Math.floor(rnd() * KEYS.length)]);
      else if (r < 0.9) await page.mouse.move(60 + rnd() * 840, 50 + rnd() * 440);
      else if (r < 0.96) await page.mouse.down({ button: rnd() < 0.5 ? 'left' : 'right' });
      else await page.mouse.wheel(0, (rnd() - 0.5) * 600);
      if (r >= 0.9) await page.mouse.up({ button: 'left' }).catch(() => {});
    }
    for (const k of KEYS) await page.keyboard.up(k);
    await page.mouse.up({ button: 'left' }).catch(() => {});
    await page.mouse.up({ button: 'right' }).catch(() => {});
    // wherever the burst left the player (a pause menu button under Space, say): back to a mission, running
    const where = await page.evaluate(() => {
      if (LF.App.overlay && LF.App.close) LF.App.close();
      return { screen: LF.App.screen, m: !!LF.Mission.m };
    });
    if (!where.m) {
      info('the burst left the mission through the pause menu (now on "' + where.screen + '"): another is started');
      await page.evaluate(() => LF.App.go('title'));
      await page.waitForSelector('[data-act="skirmish"]');
      await start(page, 'swarm', 3);
    } else if (where.screen !== 'mission') await page.evaluate(() => LF.App.go('mission'));
    await pause(200);
    await page.evaluate(() => LF.Mission.pause(false));
    await pause(500);
    const m1 = await state();
    got = await drain();
    const KNOWN = [
      'move',
      'look',
      'dash',
      'interact',
      'rally',
      'pick',
      'channel',
      'face',
      'basic',
      'gear',
      'vcard',
      'shape',
    ].concat(['board', 'leave', 'drive']);
    const odd = got.cmds.filter((c) => !KNOWN.includes(c.t) || typeof c.uid !== 'number');
    const st1 = await page.evaluate(() => LF.Mission.dev.state());
    say(
      !st1.error && (m1.over || m1.tick > m0.tick) && m1.heroes.some((h) => h.uid === m1.flown) && !m1.keys.length,
      `after 300 keys and clicks in a burst the mission still runs (tick ${m0.tick} to ${m1.tick}, ${got.cmds.length} commands, ${got.no.length} refused)`,
    );
    say(
      !odd.length && !got.no.some((n) => /unknown/.test(n.why) || n.cmd == null),
      'every command sent is one the core knows' + (odd.length ? ': not ' + JSON.stringify(odd[0]) : ''),
    );
    await still(page, 'hostile-after-burst', { dt: 0, hud: true });

    /* the window made small, then large again */
    const sizes = [];
    for (const size of [
      [360, 640],
      [1366, 768],
      [960, 540],
    ]) {
      await page.setViewportSize({ width: size[0], height: size[1] });
      await pause(400);
      sizes.push(
        await page.evaluate(() => {
          const c = document.getElementById('lf-canvas');
          const r = c.getBoundingClientRect();
          LF.Mission.dev.draw(0.35, 0);
          const p = LF.View.pick(r.width / 2, r.height * 0.7);
          return {
            w: innerWidth,
            fits: Math.abs(r.width - innerWidth) < 2 && Math.abs(r.height - innerHeight) < 2,
            wide: document.documentElement.scrollWidth > innerWidth + 1,
            pick: p.ok,
            drawn: LF.View.stats.drawn,
          };
        }),
      );
      if (size[0] === 360) await still(page, 'hostile-360', { dt: 0 });
    }
    say(
      sizes.every((q) => q.fits && !q.wide && q.pick && q.drawn),
      'the canvas follows the window to 360 px and back, still drawn and still picked: ' +
        sizes.map((q) => q.w + (q.fits && !q.wide && q.pick && q.drawn ? ' ok' : ' NOT')).join(', '),
    );

    /* a downed pilot is sent no moves */
    const d0 = await state();
    if (!d0.over && d0.heroes.filter((h) => !h.down).length > 1) {
      // the check downs the flown pilot through the core (the view never writes to the mission)
      await page.evaluate(() => {
        const M = LF.Mission;
        const h = M.m.heroes.find((x) => x.uid === M.ui.flown);
        LF.hurt(M.m, null, h, 999, { kind: 'true', trueDmg: true });
      });
      await pause(300);
      const d1 = await state();
      say(
        d1.flown !== d0.flown && !d1.heroes.find((h) => h.uid === d1.flown).down,
        `when the flown pilot goes down the next one standing is flown (${d0.flown} to ${d1.flown})`,
      );
      await page.evaluate((uid) => LF.Mission.swap(uid), d0.flown);
      await drain();
      await page.keyboard.down('KeyW');
      await pause(400);
      await page.keyboard.up('KeyW');
      await page.keyboard.press('Tab');
      await pause(200);
      got = await drain();
      say(
        !got.cmds.some((c) => c.uid === d0.flown && c.t === 'move') && !got.no.some((n) => n.cmd === 'move'),
        'W for a downed pilot, and Tab away from it, send it no move and earn no refusal',
      );
    } else info('the burst left fewer than two pilots standing: the downed-pilot lines were skipped');
    const sim = await page.evaluate(() => LF.Mission.m.lf.warn.slice());
    if (sim.length) info('m.lf.warn = ' + sim.join(', '));

    /* what a mission leaves behind: the first, ended and gone on from, against a second */
    const leak = async () => {
      await page.evaluate(() => {
        LF.Mission.pause(false);
        LF.Mission.disarm();
      });
      await pause(300);
      return page.evaluate(() => window.__snap());
    };
    const run1 = await leak();
    await page.evaluate(() => {
      LF.Mission.m.won = true;
    });
    await page.waitForSelector('[data-act="hud.done"], [data-act="mission.done"]', { timeout: 20000 });
    await page.keyboard.press('Escape');
    const e1 = await page.evaluate(() => LF.Mission.ui.paused);
    say(!e1, 'Esc under the end banner does not open the pause menu');
    await page.click('[data-act="hud.done"], [data-act="mission.done"]');
    await page.waitForFunction(() => LF.App.screen !== 'mission', null, { timeout: 20000 });
    await page.evaluate(() => LF.App.go('title'));
    await page.waitForSelector('[data-act="skirmish"]');
    await pause(300);
    const title1 = await page.evaluate(() => window.__snap());
    await start(page, 'swarm', 3);
    await pause(300);
    const run2 = await leak();
    const flat = (q) =>
      Object.assign(
        { timers: q.timers, intervals: q.intervals, rafs: q.rafs, canvases: q.canvases, audio: q.audio },
        q.gl,
        q.listeners,
      );
    const grown = (a, b) => {
      const x = flat(a);
      const y = flat(b);
      return Object.keys(y)
        .filter((k) => (y[k] | 0) > (x[k] | 0))
        .map((k) => `${k} ${x[k] | 0} to ${y[k]}`);
    };
    const g1 = grown(run1, run2);
    say(
      !g1.length,
      'a second mission holds no more listeners, timers, frames, canvases or WebGL objects than the first' +
        (g1.length
          ? ': ' + g1.join('; ')
          : ` (${Object.values(run2.listeners).reduce((a, b) => a + b, 0)} listeners, ${run2.gl.tex} textures, ${run2.gl.prog} programs, ${run2.rafs} frame pending)`),
    );
    // the title after one mission against the title after two (the second left through the pause menu's way out)
    await page.evaluate(() => LF.Mission.quit());
    await page.waitForFunction(() => LF.App.screen !== 'mission', null, { timeout: 20000 });
    await page.evaluate(() => LF.App.go('title'));
    await page.waitForSelector('[data-act="skirmish"]');
    await pause(300);
    const title2 = await page.evaluate(() => window.__snap());
    const g0 = grown(title1, title2);
    const gone = await page.evaluate(() => ({
      m: !!LF.Mission.m,
      root: !!document.getElementById('lf-mission-root'),
      hud: !!document.querySelector('#lf-hud-root, .lfh-root'),
    }));
    say(
      !g0.length && title2.dom === title1.dom && !gone.m && !gone.root,
      'and the title screen after two missions holds what it held after one' +
        (g0.length
          ? ': ' + g0.join('; ')
          : ` (${title1.dom} and ${title2.dom} elements; ${title0.dom} before any mission${gone.root ? '; the mission layer is still on the page' : ''})`),
    );
    await page.close();

    /* one pilot in the Proving Ground: nobody to swap to, vehicles to try */
    const lone = await open([960, 540], '', PROBE);
    await lone.evaluate(() => LF.App.setPref && LF.App.setPref('hints', false));
    await start(lone, 'proving', 1);
    const q0 = await lone.evaluate(() => ({ n: LF.Mission.m.heroes.length, flown: LF.Mission.ui.flown }));
    if (await lone.evaluate(() => !!(LF.Vehicles && typeof LF.Vehicles.drive === 'function'))) {
      // walk beside the nearest vehicle (moves sent through the seam: the camera's turn is not the subject here)
      const vid = await lone.evaluate(() => {
        const M = LF.Mission;
        const h = M.m.heroes.find((x) => x.uid === M.ui.flown);
        const near = M.m.vehicles
          .filter((v) => v.lf && v.hull > 0)
          .sort((a, b) => Math.hypot(a.lf.x - h.lf.x, a.lf.z - h.lf.z) - Math.hypot(b.lf.x - h.lf.x, b.lf.z - h.lf.z));
        return near.length ? near[0].uid : null;
      });
      let beside = false;
      for (let i = 0; i < 90 && !beside && vid != null; i++) {
        beside = await lone.evaluate((vid) => {
          const M = LF.Mission;
          const h = M.m.heroes.find((x) => x.uid === M.ui.flown);
          const v = M.m.vehicles.find((q) => q.uid === vid);
          const c = LF.can(M.m, { t: 'board', uid: h.uid, vid });
          const d = Math.hypot(v.lf.x - h.lf.x, v.lf.z - h.lf.z);
          const near = c.ok || (c.why !== 'stand beside it' && d < 0.05);
          M.send({ t: 'move', uid: h.uid, x: near ? 0 : (v.lf.x - h.lf.x) / d, z: near ? 0 : (v.lf.z - h.lf.z) / d });
          return near;
        }, vid);
        if (!beside) await lone.waitForTimeout(200);
      }
      const canDo = (t) =>
        lone
          .waitForFunction(
            ([t, vid]) => {
              const M = LF.Mission;
              return LF.can(M.m, { t, uid: M.ui.flown, vid }).ok;
            },
            [t, vid],
            { timeout: 20000 },
          )
          .then(
            () => true,
            () => false,
          );
      const rideOf = () =>
        lone.evaluate(() => {
          const M = LF.Mission;
          const h = M.m.heroes.find((x) => x.uid === M.ui.flown);
          const v = M.m.vehicles.find((q) => q.uid === h.ride);
          return {
            ride: h.ride == null ? null : h.ride,
            x: v ? v.lf.x : h.lf.x,
            z: v ? v.lf.z : h.lf.z,
            type: v ? v.type : '',
          };
        });
      const ready = beside && (await canDo('board'));
      await lone.keyboard.press('KeyE');
      await lone.waitForTimeout(300);
      const r0 = await rideOf();
      say(ready && r0.ride === vid, `E beside a pocket vehicle boards it (the ${r0.type || 'vehicle: not boarded'})`);
      // the Proving Ground's foes fight for real: a hull they could wreck mid-drive would end the drive before its keys are judged
      await lone.evaluate((vid) => {
        const v = LF.Mission.m.vehicles.find((q) => q.uid === vid);
        if (v) v.hull = 999;
      }, vid);
      await lone.evaluate(() => (window.__log.cmds.length = window.__log.no.length = 0));
      // each way in turn, until one is open: the ground decides which
      let far = 0;
      for (const k of ['KeyW', 'KeyD', 'KeyS', 'KeyA']) {
        await lone.keyboard.down(k);
        await lone.waitForTimeout(1500);
        await lone.keyboard.up(k);
        const r1 = await rideOf();
        far = Math.hypot(r1.x - r0.x, r1.z - r0.z);
        if (far > 0.01) break;
      }
      await lone.waitForTimeout(200);
      const drove = await lone.evaluate(() => ({
        drive: window.__log.cmds.filter((c) => c.t === 'drive').length,
        move: window.__log.cmds.filter((c) => c.t === 'move').length,
        no: window.__log.no.map((n) => n.why),
      }));
      say(
        r0.ride === vid && drove.drive > 0 && drove.move === 0 && far > 0.01,
        `W A S D steer the vehicle with drive commands, none with move (${drove.drive} drive, ${drove.move} move, ${(far * 100).toFixed(1)} m${drove.no.length ? '; the sim said: ' + drove.no.join(', ') : ''})`,
      );
      await still(lone, 'hostile-driving', { dt: 0.1 });
      const out = await canDo('leave');
      await lone.keyboard.press('KeyE');
      await lone.waitForTimeout(300);
      const r2 = await rideOf();
      say(out && r2.ride === null, 'E inside it gets out');
    } else info('LF.Vehicles.drive is not on the page: the boarding and driving lines were skipped');
    await lone.evaluate(() => (window.__log.cmds.length = window.__log.no.length = 0));
    await lone.keyboard.press('Tab');
    await lone.keyboard.press('KeyE');
    await lone.keyboard.down('KeyW');
    await lone.waitForTimeout(600);
    await lone.keyboard.up('KeyW');
    await lone.keyboard.press('KeyR');
    await lone.keyboard.press('Space');
    await lone.waitForTimeout(300);
    const q1 = await lone.evaluate(() => ({
      flown: LF.Mission.ui.flown,
      no: window.__log.no.slice(),
      cmds: window.__log.cmds.filter((c) => c.t !== 'look' && c.t !== 'move').map((c) => c.t),
      error: LF.Mission.dev.state().error,
      over: !!LF.Mission.m.over,
    }));
    say(
      q0.n === 1 && q1.flown === q0.flown && !q1.error && !q1.over && !q1.no.some((n) => /unknown/.test(n.why)),
      `a squad of one in the Proving Ground: Tab keeps the pilot, E, R and Space are answered (${q1.cmds.join(', ')}; refused: ${q1.no.map((n) => n.cmd + ' "' + n.why + '"').join(', ') || 'none'})`,
    );
    await lone.close();
  }

  /* ── the end of a mission, the debug overlay, and a browser without WebGL 2 ── */
  if (want('end')) {
    const page = await open([960, 540], '&debug=1');
    await start(page, 'swarm');
    await settle(page, 600);
    const dbg = await page.evaluate(() => (document.getElementById('lf-debug') || { textContent: '' }).textContent);
    say(
      /frame [\d.]+ ms/.test(dbg) &&
        /tick [\d.]+ ms/.test(dbg) &&
        /scale [\d.]+/.test(dbg) &&
        /prims \d+\/96/.test(dbg) &&
        /decals \d+\/32/.test(dbg) &&
        /casts \d+/.test(dbg) &&
        /warn|no warnings/.test(dbg),
      '?debug=1 shows frame ms, tick ms, scale, primitives, decals, casts and the warnings: ' + dbg.split('\n')[0],
    );
    // the check ends the mission (the view never writes to it): the engine's own end check takes it from here
    await page.evaluate(() => {
      LF.Mission.m.won = true;
    });
    await page.waitForFunction(() => LF.Mission.m && LF.Mission.m.over, null, { timeout: 20000 });
    await page.waitForSelector('[data-act="hud.done"], [data-act="mission.done"]', { timeout: 20000 });
    await still(page, 'end-banner', { dt: 0, hud: true, keep: true });
    await page.evaluate(() => LF.Mission.dev.hold(false));
    await page.click('[data-act="hud.done"], [data-act="mission.done"]');
    await page.waitForFunction(() => LF.App.screen !== 'mission', null, { timeout: 20000 });
    const after = await page.evaluate(() => ({
      screen: LF.App.screen,
      m: !!LF.Mission.m,
      root: !!document.getElementById('lf-mission-root'),
    }));
    say(
      after.screen !== 'mission' && !after.m && !after.root,
      `the end banner's button goes on through LF.App.missionDone (now on "${after.screen}", the mission layer is gone)`,
    );
    await page.close();

    const blind = await open(null, '', () => {
      const real = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind) {
        return kind === 'webgl2' ? null : real.apply(this, arguments);
      };
    });
    await blind.click('[data-act="skirmish"]');
    await blind.click('[data-act="arch"][data-arg="swarm"]');
    await blind.click('[data-act="start"]');
    await blind.waitForSelector('[data-act="begin"]');
    await blind.click('[data-act="begin"]');
    await blind.waitForSelector('[data-act="mission.quit"]', { timeout: 20000 });
    const told = await blind.evaluate(() => document.getElementById('lf-mission-own').textContent);
    say(
      /WebGL 2/.test(told),
      'without WebGL 2 the mission screen says so: ' + told.replace(/\s+/g, ' ').trim().slice(0, 110),
    );
    await blind.screenshot({ path: path.join(SHOTS, 'view-no-webgl.png') });
    await blind.click('[data-act="mission.quit"]');
    await blind.waitForSelector('[data-act="skirmish"]', { timeout: 20000 });
    say(true, 'and its button goes back to the title, where the menus still work');
    await blind.close();
  }

  /* ── poses: what a short walk does not show ── */
  if (want('stages') || ONLY.some((a) => /^stage:/.test(a))) {
    const shots = [
      ['bestiary', 'swarm', { yaw: 0, zoom: 0.5, pitch: 0 }],
      ['props', 'vault', { zoom: 0.42, pitch: 0.15 }],
      ['garage', 'swarm', { zoom: 0.36, pitch: 0.1 }],
      ['zones', 'vault', { zoom: 0.36, pitch: 0.2 }],
      ['states', 'salvage', { yaw: 0, zoom: 0.14, pitch: 0.1 }],
    ];
    for (const [what, archetype, cam] of shots) {
      if (!want('stages') && !ONLY.includes('stage:' + what)) continue;
      const page = await open();
      await page.evaluate(() => {
        // three pilots, so the squad's colours and a Hidden and a downed pilot can all be seen
        LF.App.ui.skirmish = {
          archetype: 'swarm',
          tier: 2,
          picks: LF.Run.prebuilts()
            .slice(0, 3)
            .map((p) => p.id),
        };
      });
      await start(page, archetype);
      const ok = await page.evaluate(
        ({ what, cam }) => {
          const D = LF.Mission.dev;
          D.hold(true);
          const done = LF.Dev.stage(LF.Mission.m, what);
          LF.View.setCam(Object.assign({ snap: true }, cam));
          if (what === 'zones') LF.Mission.arm({ kind: 'basic', key: 'spot' });
          return done;
        },
        { what, cam },
      );
      say(ok, `stage ${what} posed`);
      await page.mouse.move(SIZE[0] * 0.62, SIZE[1] * 0.5);
      await still(page, 'stage-' + what, { dt: 1.5 });
      if (what === 'bestiary' || what === 'props' || what === 'garage') {
        // the same pose closer and at twice the size, so that each shape can be told from the next
        await page.setViewportSize({ width: 960, height: 540 });
        if (what === 'bestiary') {
          // each half of the bestiary alone, so that every foe is inside the budget at full detail
          for (const part of ['foesSmall', 'foesLarge']) {
            await page.evaluate((part) => {
              LF.Dev.stage(LF.Mission.m, part);
              LF.View.setCam({
                yaw: 0,
                zoom: part === 'foesSmall' ? 0.2 : 0.3,
                pitch: part === 'foesSmall' ? 0.1 : 0,
                snap: true,
              });
            }, part);
            const r = await still(page, 'stage-' + part, { dt: 1.5 });
            say(
              r.st.lowered === 0 && r.st.dropped === 0,
              `${part}: every shape at full detail (${r.st.lowered} simplified, ${r.st.dropped} dropped)`,
            );
          }
        } else {
          await page.evaluate(() => LF.View.setCam({ zoom: 0.24, pitch: 0.06, snap: true }));
          await still(page, 'stage-' + what + '-near', { dt: 0 });
        }
        await page.setViewportSize({ width: SIZE[0], height: SIZE[1] });
      }
      await page.close();
    }
  }

  await browser.close();
  server.close();
  errors.forEach((e) => say(false, e));
  if (!errors.length) say(true, 'no console error, page error or request outside the folder');
  console.log(failed ? `\n${failed} failed` : '\nall passed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
