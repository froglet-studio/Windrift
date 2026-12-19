/* Tumult: Landfall — the land behind the menus.

   While no mission is on screen, the canvas shows a slow flight over a dusk coast: the same renderer and land
   engine the missions use (render.js, land.js), one world, no units. It is decoration only: the menus work
   without it, and it stops itself on a device that cannot draw it smoothly (a software GPU) after leaving one
   still frame, under prefers-reduced-motion (one still frame), while a mission is on screen (body.lf-playing,
   which owns the canvas) and while the page is hidden.

     LF.Attract.start()    begin, or carry on (the app calls it whenever a screen without the canvas is drawn)
     LF.Attract.stop()     stop drawing; the last frame stays until a mission draws over it

   It makes one renderer, once, and keeps it for the page's life, so a mission started and left many times does
   not add WebGL objects. */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const doc = g.document;

  const SEED = 11;
  const FRAME_MS = 1000 / 30; // at most 30 frames a second: it is a backdrop
  const SLOW_MS = 70; // a frame slower than this, three times, means a software GPU: leave a still
  let R = null;
  let set = null;
  let world = null;
  let look = null;
  let target = null;
  let failed = false;
  let running = false;
  let still = false; // drew its one still frame and stopped for good
  let raf = 0;
  let last = 0;
  let slow = 0;
  let t0 = 0;
  let timed = 0; // frames timed honestly (waiting for the GPU); after twenty the device is known and the wait stops

  const reduced = () => !!(g.matchMedia && g.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const playing = () => doc.body.classList.contains('lf-playing');

  function setup() {
    if (R || failed) return !!R;
    try {
      const canvas = doc.getElementById('lf-canvas');
      if (!canvas || !g.LFR || !g.TL) return !(failed = true);
      R = g.LFR.Renderer(canvas, { steps: 140 });
      if (!R) return !(failed = true);
      world = g.TL.makeWorld(SEED);
      set = new g.TL.DeepSet(world);
      R.setWorld(world);
      set.pack();
      R.setLand(set);
      look = g.LFR.look({
        fogDensity: 0.7,
        exposure: 1.12,
      });
      // look at a point of the coast: the land's middle, raised to the ground there
      const y = set.groundY(0.5, 0.5, 0.2);
      target = [0.5, (isFinite(y) ? Math.max(y, world.water) : 0.1) + 0.01, 0.5];
      return true;
    } catch (e) {
      failed = true;
      R = null;
      if (g.console && g.console.warn) g.console.warn('Landfall backdrop off:', (e && e.message) || e);
      return false;
    }
  }

  function draw(now) {
    const canvas = R.gl.canvas;
    R.resize();
    const t = (now - t0) / 1000;
    const yaw = 0.6 + t * 0.018;
    const pitch = 0.3;
    const dist = 0.42;
    const cp = Math.cos(pitch);
    const eye = [
      target[0] - Math.cos(yaw) * cp * dist,
      target[1] + Math.sin(pitch) * dist,
      target[2] - Math.sin(yaw) * cp * dist,
    ];
    const aspect = canvas.width / Math.max(1, canvas.height);
    const cam = g.LFR.lookCam(eye, target, aspect, 0.85, yaw);
    return R.draw({
      cam,
      time: t,
      water: world.water,
      look,
      nPrims: 0,
      decals: [],
      nParticles: 0,
      scale: 0.6,
      shadows: true,
    });
  }

  function tick(now) {
    raf = 0;
    if (!running) return;
    if (playing() || doc.hidden) {
      running = false;
      return;
    }
    raf = g.requestAnimationFrame(tick);
    if (now - last < FRAME_MS) return;
    last = now;
    const a = g.performance ? g.performance.now() : Date.now();
    let ok = false;
    try {
      ok = draw(now);
      if (ok && timed < 20) {
        timed++;
        R.finish();
      }
    } catch (e) {
      ok = false;
    }
    const took = (g.performance ? g.performance.now() : Date.now()) - a;
    if (!ok) return stop();
    slow = timed < 20 && took > SLOW_MS ? slow + 1 : timed < 20 ? 0 : slow;
    if (slow >= 3 || reduced()) {
      still = true;
      stop();
    }
  }

  function start() {
    if (still || running || !doc || playing()) return;
    if (!setup()) return;
    doc.body.classList.add('lf-attract');
    running = true;
    if (!t0) t0 = g.performance ? g.performance.now() : Date.now();
    if (!raf) raf = g.requestAnimationFrame(tick);
  }
  function stop() {
    running = false;
    if (raf) g.cancelAnimationFrame(raf);
    raf = 0;
  }

  if (doc)
    doc.addEventListener('visibilitychange', () => {
      if (!doc.hidden && R && !playing()) start();
    });

  LF.Attract = { start, stop };
})(typeof window !== 'undefined' ? window : globalThis);
