/* Renderer check: load the demo in a real (software) WebGL 2 browser at fixed times, fail on any console error or
   shader error, save a PNG of each, and print how long a frame took.

     node prototypes/landfall/checks/render-shot.js            the three standard stills, then the live loop
     node prototypes/landfall/checks/render-shot.js "still=4&pitch=0.3" name     one more, with any demo query

   SwiftShader draws on the CPU and is very slow: 480 x 270, scale 1, one still frame each. The frame time it
   prints says nothing about a real GPU. Exits 0 when every shot passed. */
'use strict';
const http = require('http'),
  fs = require('fs'),
  path = require('path');
const { chromium } = require('playwright');

const GAME = path.join(__dirname, '..', 'game'),
  SHOTS = path.join(__dirname, 'shots');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css',
  '.png': 'image/png',
  '.json': 'application/json',
};
/* LF_SHOT_SIZE=960x540 for a closer look; the checks themselves do not depend on the size */
const SIZE = (process.env.LF_SHOT_SIZE || '480x270').split('x').map(Number),
  W = SIZE[0] || 480,
  H = SIZE[1] || 270;
/* the demo's camera takes a new shot every 8 s: low behind the pilot, a middle orbit, a high one */
let SHOTS_WANTED = [
  { name: 'render-low', query: 'still=5' },
  { name: 'render-mid', query: 'still=12.5' },
  { name: 'render-high', query: 'still=19' },
];
if (process.argv[2]) SHOTS_WANTED = [{ name: process.argv[3] || 'render-extra', query: process.argv[2] }];

/* a page with nothing on it but the two scripts and a canvas, for checks that drive the renderer themselves */
const BARE =
  '<!doctype html><meta charset="utf-8"><body style="margin:0"><canvas id="c" style="display:block;width:240px;height:135px"></canvas><script src="land.js"></script><script src="render.js"></script>';

/* Runs in the page. The shader's field against land.js's: draw the land with every kind of source in it, read back how
   far each pixel's ray went, and ask TL.DeepSet.field what it thinks of that point. On the surface the answer is 0. */
function parityInPage() {
  const canvas = document.getElementById('c'),
    R = LFR.Renderer(canvas),
    world = TL.makeWorld(11),
    set = new TL.DeepSet(world);
  R.setWorld(world);
  R.resize();
  const ids = ['blast', 'raise', 'rift', 'melt', 'shatter', 'twist', 'quake', 'shove', 'bore'];
  ids.forEach((id, k) => {
    const x = 0.36 + 0.14 * (k % 3),
      z = 0.36 + 0.14 * Math.floor(k / 3);
    set.frame(0);
    set.cast(
      {
        s: TL.SPELL_IX[id],
        m: k % 3,
        x,
        y: z,
        h: set.groundY(x, z),
        dx: 0.6,
        dy: id === 'bore' ? -0.9 : -0.64,
        dz: 0.48,
        r: 0.05,
        p: 0.6,
        tick: k,
      },
      0,
    );
  });
  const views = [
      ['from above', [0.42, 0.62, 0.18], [0.5, 0.08, 0.5]],
      ['low, across the land', [0.2, 0.2, 0.3], [0.5, 0.1, 0.5]],
    ],
    out = [];
  for (const time of [0.35, 1.2, 60]) {
    set.frame(time);
    set.pack();
    R.setLand(set);
    for (const v of views) {
      const cam = LFR.lookCam(v[1], v[2], canvas.width / canvas.height, 0.8);
      if (!R.draw({ cam, time, scale: 1, debug: true })) return { error: 'draw returned false' };
      const px = R.readPixels(),
        W = canvas.width,
        H = canvas.height,
        errs = [];
      for (let j = 0; j < H; j++)
        for (let i = 0; i < W; i++) {
          const k = (j * W + i) * 4,
            t = 4 * (px[k] / 255 + px[k + 1] / 65025 + px[k + 2] / 16581375);
          if (t === 0) continue;
          const ray = LFR.pickRay(cam, (i + 0.5) / W, 1 - (j + 0.5) / H),
            x = ray.o[0] + ray.d[0] * t,
            y = ray.o[1] + ray.d[1] * t,
            z = ray.o[2] + ray.d[2] * t;
          if (x < 0.002 || x > 0.998 || z < 0.002 || z > 0.998)
            continue; /* outside the map the shader draws scenery of its own */
          errs.push(Math.abs(set.field(x, y, z)));
        }
      errs.sort((a, b) => a - b);
      out.push({
        view: v[0],
        time,
        sources: set.ops.length,
        n: errs.length,
        median: errs[errs.length >> 1],
        p99: errs[Math.floor(errs.length * 0.99)],
        max: errs[errs.length - 1],
      });
    }
  }
  return {
    out,
    floatLinear: R.floatLinear,
    kinds: Array.from(new Set(set.ops.map((o) => o.type)))
      .sort()
      .join(','),
  };
}

function serve() {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'render-demo.html';
    if (rel === 'bare.html') {
      res.writeHead(200, { 'Content-Type': TYPES['.html'] });
      res.end(BARE);
      return;
    }
    const file = path.join(GAME, rel);
    if (!file.startsWith(GAME + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const server = await serve(),
    port = server.address().port;
  const browser = await chromium.launch({
    args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  let failed = 0;
  const say = (ok, name, text) => {
    if (!ok) failed++;
    console.log((ok ? 'ok   ' : 'FAIL ') + name + ': ' + text);
  };
  try {
    if (!process.argv[2]) {
      const page = await browser.newPage({ viewport: { width: 240, height: 135 }, deviceScaleFactor: 1 });
      const errors = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto('http://127.0.0.1:' + port + '/bare.html');
      let r = null;
      try {
        r = await page.evaluate(parityInPage);
      } catch (e) {
        errors.push(String(e.message).split('\n')[0]);
      }
      await page.close();
      if (r && r.error) errors.push(r.error);
      say(
        errors.length === 0 && !!r,
        'parity page runs',
        errors.join(' | ') ||
          'source kinds drawn: ' + r.kinds + (r.floatLinear ? ', 32-bit heights' : ', 16-bit heights'),
      );
      /* in this mode the shader halves its last step twenty times, so a pixel's hit sits on the shader's own surface to
         the last digits of a float. What is left is 32-bit against 64-bit arithmetic and the card's texture filtering:
         a tenth of a millimetre at worst here. A wrong constant in the shader's field() is off by a thousand times that. */
      for (const v of (r && r.out) || []) {
        say(
          v.n > 5000 && v.median < 1e-6 && v.p99 < 2e-5 && v.max < 2e-4,
          'GLSL field() agrees with DeepSet.field, ' + v.view + ', t = ' + v.time + ' s',
          v.n +
            ' pixels on the land, ' +
            v.sources +
            " sources: |field| at the shader's surface median " +
            v.median.toExponential(1) +
            ', 99% under ' +
            v.p99.toExponential(1) +
            ', worst ' +
            v.max.toExponential(1),
        );
      }
    }
    for (const shot of SHOTS_WANTED) {
      const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
      const errors = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      page.on('pageerror', (e) => errors.push(String(e)));
      const t0 = Date.now();
      await page.goto(
        'http://127.0.0.1:' + port + '/render-demo.html?' + shot.query + (/scale=/.test(shot.query) ? '' : '&scale=1'),
      );
      let r = null;
      try {
        await page.waitForFunction(() => window.__lf && window.__lf.done, null, { timeout: 280000 });
        r = await page.evaluate(() => window.__lf);
      } catch (e) {
        errors.push('the demo did not finish: ' + String(e.message).split('\n')[0]);
      }
      const file = path.join(SHOTS, shot.name + '.png');
      await page.screenshot({ path: file });
      await page.close();
      if (r && r.error) errors.push(r.error);
      say(
        errors.length === 0,
        shot.name + ' loads without a console or shader error',
        errors.length ? errors.join(' | ') : shot.query + ', ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s in all',
      );
      if (!r || r.error) continue;
      say(
        r.width === W && r.height === H,
        shot.name + ' canvas size',
        r.width + ' x ' + r.height + ' at scale ' + r.scale,
      );
      /* a hole would be a pixel nothing drew: the buffer is cleared to black and nothing in the scene is pure black */
      say(r.black === 0, shot.name + ' has no holes', r.black + ' black pixels of ' + W * H);
      say(
        r.hi - r.lo > 60 && r.mean > 20 && r.mean < 235,
        shot.name + ' is a picture',
        'brightness ' + r.lo.toFixed(0) + '..' + r.hi.toFixed(0) + ', mean ' + r.mean.toFixed(0),
      );
      say(
        r.nPrims > 8 && r.nDecals >= 6,
        shot.name + ' scene',
        r.nPrims + ' primitives, ' + r.nDecals + ' decals, ' + r.nSprites + ' sprites, ' + r.sources + ' land sources',
      );
      console.log(
        '     ' +
          shot.name +
          ': frame time ' +
          r.ms.toFixed(0) +
          ' ms on ' +
          r.gpu +
          (r.floatLinear ? ' (32-bit heights)' : ' (16-bit heights)') +
          ' -> ' +
          path.relative(process.cwd(), file),
      );
    }
    /* the live loop: the clock runs, the scale adapts, the corner shows the frame time */
    if (!process.argv[2]) {
      const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
      const errors = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto('http://127.0.0.1:' + port + '/render-demo.html');
      let hud = '';
      try {
        await page.waitForFunction(
          () => /ms a frame/.test(document.getElementById('hud').textContent) || (window.__lf && window.__lf.error),
          null,
          { timeout: 120000 },
        );
        await page.waitForTimeout(1500);
        hud = await page.evaluate(() => document.getElementById('hud').textContent);
      } catch (e) {
        errors.push('the live demo drew no frames: ' + String(e.message).split('\n')[0]);
      }
      await page.screenshot({ path: path.join(SHOTS, 'render-live.png') });
      await page.close();
      say(
        errors.length === 0 && /ms a frame/.test(hud),
        'render-live runs and shows its frame time',
        errors.length ? errors.join(' | ') : hud.split('\n').slice(0, 2).join('; ').replace(/\s+/g, ' '),
      );
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failed ? failed + ' check(s) FAILED' : 'all render shots passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('FAIL render-shot: ' + ((e && e.stack) || e));
  process.exit(1);
});
