/* ============================================================================
   TUMULT: LANDFALL — lf-main.js (browser)
   The mission screen: LF.screen('mission'), the frame loop, and LF.Mission, the seam between the view track
   (lf-view.js, lf-input.js, lf-audio.js, this file) and the HUD (lf-hud.js).

     LF.Mission = {
       m,                                  the mission being played
       ui: { flown,                        uid of the pilot the player flies
             armed,                        null, or { kind: 'face'|'basic'|'gear'|'vcard'|'shape', card, face, key, gear, i, cast }
             cursor: { ok, x, y, z, sx, sy },   the land under the mouse (map units) and the mouse (CSS px)
             aim,                          what a click would take, refreshed every frame (null when nothing is armed)
             focus, paused, speed,         Focus held; paused; the time scale now
             basics },                     B was pressed: the HUD shows the basic actions
       arm(a), disarm(), flip(),           arming, from keys or from HUD clicks
       send(cmd),                          queue a sim command for the next tick
       swap(uid),                          fly another pilot (no argument: the next one standing)
       pause(on), quit(),                  quit leaves for the title (LF.App.quitMission)
       project(x, y, z) -> { x, y, behind }    a map point in CSS px over the canvas
       done(), basics(on), note(text), refresh(), aimFor(armed), leave()     additions, see docs/view.md
     }

   Each animation frame: input -> zero to five sim ticks (LF.step, fixed step, slowed by Focus) -> LF.View.frame
   -> LF.Hud.frame(m, ui). After each tick its events go to LF.View.events, LF.Audio.events and LF.Hud.events.
   This file never writes to the mission: it sends commands.
   Page options: ?debug=1 an overlay of timings; ?scale=0.5 a fixed render scale; ?dev=1 loads lf-dev.js.
   ========================================================================== */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  LF.screens = LF.screens || {};
  if (typeof LF.screen !== 'function') {
    LF.screen = function (name, def) {
      if (def) LF.screens[name] = def;
      return LF.screens[name] || null;
    };
  }
  const doc = g.document;
  const HZ = () => LF.HZ || 30;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const param = (name) => {
    try {
      const mm = new RegExp('[?&]' + name + '=([^&#]*)').exec(g.location.search || '');
      return mm ? decodeURIComponent(mm[1]) : null;
    } catch (e) {
      return null;
    }
  };
  const esc = (s) =>
    String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const DEBUG = param('debug') === '1';
  const FIXED_SCALE = param('scale') && +param('scale') > 0 ? clamp(+param('scale'), 0.1, 2) : 0;
  const QUALITY = { low: 0.5, medium: 0.7, high: 1.0 };
  const MAX_TICKS = 5; // never more than this many catch-up ticks a frame
  const OVER_S = 2; // how long the scene plays on after the mission ends

  const ui = {
    flown: null,
    armed: null,
    cursor: { ok: false, x: 0, y: 0, z: 0, sx: 0, sy: 0 },
    aim: null,
    focus: false,
    paused: false,
    speed: 1,
    basics: false,
  };
  const S = {
    app: null,
    m: null,
    on: false, // the loop is running
    raf: 0,
    last: 0,
    acc: 0,
    queue: [],
    root: null, // the mission's own layer over the canvas, kept across redraws of #lf-ui
    hudRoot: null,
    own: null, // this file's own panels: pause (without a HUD), the end banner, messages, the debug overlay
    hudOn: false,
    scale: 0.7,
    auto: true,
    slow: 0,
    fast: 0,
    raiseAt: 0,
    backoff: 4,
    frameMs: 16.7,
    tickMs: 0,
    frames: 0,
    ticks: 0,
    overAt: 0,
    banner: false,
    done: false,
    held: false, // a check drives the loop by hand
    autoPause: param('autopause') !== '0',
    error: '',
    toast: '',
    toastUntil: 0,
    botWarned: false,
    stood: null, // the uid of the flown pilot while it stands: a fall is seen against this
    panel: '', // which of this file's own panels is drawn
  };
  const hud = () => (LF.Hud && typeof LF.Hud === 'object' ? LF.Hud : null);
  const core = () => typeof LF.step === 'function';
  const heroOf = (m, uid) => (m && m.heroes ? m.heroes.find((h) => h.uid === uid) || null : null);

  /* lf-dev.js holds the stand-in mission maker. The page does not list it: it is fetched only when the core
     is not there to make missions, or when ?dev=1 asks for it. */
  let devLoading = null;
  function loadDev(then) {
    if (LF.Dev) return then && then();
    if (!devLoading) {
      devLoading = [];
      const s = doc.createElement('script');
      s.src = 'lf-dev.js';
      s.onload = s.onerror = () => {
        const list = devLoading;
        devLoading = [];
        list.forEach((fn) => fn());
      };
      doc.head.appendChild(s);
    }
    if (then) devLoading.push(then);
    return undefined;
  }
  if (doc && (typeof LF.newMission !== 'function' || param('dev') === '1')) loadDev();

  /* ───────────────────────────── the seam ───────────────────────────── */
  const blank = (a) => ({
    kind: a.kind,
    card: a.card == null ? null : a.card,
    face: a.face == null ? null : a.face,
    key: a.key == null ? null : a.key,
    gear: a.gear == null ? null : a.gear,
    i: a.i | 0,
    cast: a.cast == null ? null : a.cast,
  });
  /** What is armed, as the command lf-play.js aims: { t, card, face } and so on (a cast is not one of its four). */
  function whatOf(a) {
    if (a.kind === 'face') return { t: 'face', card: a.card, face: a.face || 'P' };
    if (a.kind === 'basic') return { t: 'basic', key: a.key };
    if (a.kind === 'gear') return { t: 'gear', gear: a.gear, i: a.i | 0 };
    if (a.kind === 'vcard') return { t: 'vcard', i: a.i | 0 };
    return null;
  }
  function aimFor(a) {
    const m = S.m;
    if (!m || !a || ui.flown == null) return null;
    const c = ui.cursor;
    try {
      if (a.kind === 'shape') {
        // a cast is aimed by the Shaper when it is there
        if (LF.Shaper && typeof LF.Shaper.aim === 'function') {
          const r = LF.Shaper.aim(m, ui.flown, a.cast, c);
          if (r) return r;
        }
      } else if (typeof LF.aim === 'function') {
        const what = whatOf(a);
        // the cursor names no unit: the sim picks the one nearest the point, as it will when the command lands
        const r = what ? LF.aim(m, ui.flown, what, { x: c.x, z: c.z, y: c.y }) : null;
        if (r) return r;
      }
    } catch (e) {
      /* the sim's aim could not answer this one: fall through to the view's own */
    }
    return LF.Input && LF.Input.aim ? LF.Input.aim(m, ui.flown, a, c) : null;
  }
  function refresh() {
    const m = S.m;
    if (!m || !LF.View) return;
    const c = ui.cursor;
    const mo = LF.Input ? LF.Input.mouse : null;
    if (mo && mo.has && LF.View.ready()) {
      const p = LF.View.pick(mo.x, mo.y);
      c.ok = !!p.ok;
      c.x = p.x;
      c.y = p.y;
      c.z = p.z;
      c.sx = mo.x;
      c.sy = mo.y;
    } else {
      // no mouse yet (or a touch screen): the cursor rests a step in front of the pilot
      const h = heroOf(m, ui.flown);
      if (h && h.lf) {
        c.ok = false;
        c.x = h.lf.x + Math.cos(h.lf.yaw || 0) * 0.03;
        c.z = h.lf.z + Math.sin(h.lf.yaw || 0) * 0.03;
        c.y = h.lf.y;
        const q = LF.View.project(c.x, c.y, c.z);
        c.sx = q.x;
        c.sy = q.y;
      }
    }
    ui.aim = ui.armed ? aimFor(ui.armed) : null;
  }
  function note(text) {
    if (!text) return;
    if (LF.Audio) LF.Audio.ui('no');
    const H = hud();
    if (H && H.events) H.events([{ t: 'no', uid: ui.flown, why: text, local: true }]);
    else toast(text);
  }
  function toast(text) {
    S.toast = text;
    S.toastUntil = g.performance.now() + 2600;
  }

  const Mission = (LF.Mission = {
    m: null,
    ui,
    arm(a) {
      if (!a || !a.kind || !S.m) return;
      ui.armed = blank(a);
      ui.aim = aimFor(ui.armed);
      if (LF.Audio) LF.Audio.ui('arm');
    },
    disarm() {
      ui.armed = null;
      ui.aim = null;
    },
    /** The armed card's other face; a gear or vehicle card's other ability; an element's other cast. */
    flip() {
      const a = ui.armed;
      const h = heroOf(S.m, ui.flown);
      if (!a || !h) return;
      if (a.kind === 'face') {
        const to = a.face === 'P' ? 'E' : 'P';
        if (to === 'E' && g.T && g.T.faceAwake && !g.T.faceAwake(h, a.card, 'E'))
          return note('Not awakened: this card’s Ethereal face needs E 1.');
        a.face = to;
      } else if (a.kind === 'gear' || a.kind === 'vcard') a.i = 1 - (a.i | 0);
      else if (a.kind === 'shape' && LF.Input && LF.Input.OTHER_CAST[a.cast]) a.cast = LF.Input.OTHER_CAST[a.cast];
      else return undefined;
      ui.aim = aimFor(a);
      if (LF.Audio) LF.Audio.ui('flip');
      return undefined;
    },
    send(cmd) {
      if (!cmd || !S.m || S.m.over) return;
      S.queue.push(cmd);
    },
    swap(uid) {
      const m = S.m;
      if (!m) return;
      const hs = m.heroes || [];
      let next = null;
      if (uid != null) next = hs.find((h) => h.uid === uid) || null;
      else {
        const i = hs.findIndex((h) => h.uid === ui.flown);
        for (let k = 1; k <= hs.length && !next; k++) {
          const h = hs[(i + k) % hs.length];
          if (h && !h.downed && h.lf) next = h;
        }
      }
      if (!next || next.uid === ui.flown) {
        // Tab with nobody else to fly: say so, rather than seem to ignore the key
        if (uid == null && hs.length > 1 && !m.over) note('No other pilot is standing to fly.');
        return;
      }
      const old = heroOf(m, ui.flown);
      // the pilot left behind stops where it stands, unless the autopilot takes it (a downed pilot is sent
      // nothing: the sim refuses a move from one)
      if (old && !old.downed && !(LF.Bot && typeof LF.Bot.cmds === 'function'))
        Mission.send({ t: 'move', uid: old.uid, x: 0, z: 0 });
      ui.flown = next.uid;
      S.stood = next.downed ? null : next.uid;
      Mission.disarm();
      if (LF.Audio) LF.Audio.ui('swap');
    },
    pause(on) {
      const to = on == null ? !ui.paused : !!on;
      if (to === ui.paused) return;
      // a mission that is over has its end banner, not a pause menu under it
      if (to && S.m && S.m.over) return;
      ui.paused = to;
      if (LF.Input) LF.Input.release();
      if (LF.Audio) {
        LF.Audio.quiet();
        LF.Audio.ui('pause');
      }
      drawOwn();
    },
    quit() {
      const app = S.app || LF.App;
      end();
      if (app && app.quitMission) app.quitMission();
    },
    project(x, y, z) {
      return LF.View ? LF.View.project(x, y, z) : { x: 0, y: 0, behind: true };
    },
    /* ── beyond the seam ── */
    /** B: show or hide the basic actions. The HUD reads ui.basics; LF.Hud.basics(on) is told if it exists. */
    basics(on) {
      ui.basics = on == null ? !ui.basics : !!on;
      const H = hud();
      if (H && typeof H.basics === 'function') H.basics(ui.basics);
      else if (H && typeof H.toggle === 'function') ui.basics = !!H.toggle('basic', on == null ? undefined : ui.basics);
    },
    note,
    refresh,
    aimFor,
    /** The player has read the end banner: on to the run (LF.App.missionDone). The HUD's Onward calls this. */
    done() {
      finish();
    },
    /** Leave a mission that never ends by itself (the Proving Ground) through the run: nothing is paid. */
    leave() {
      const app = S.app || LF.App;
      const m = S.m;
      end();
      if (app && app.missionDone) app.missionDone(m);
    },
    /* for the checks and for debugging: drive the loop by hand */
    dev: {
      hold(on) {
        S.held = on !== false;
      },
      tick(count, cmds) {
        (cmds || []).forEach((c) => S.queue.push(c));
        let done = 0;
        for (let i = 0; i < (count || 1) && S.m && !S.m.over; i++) {
          simStep();
          done++;
        }
        return done;
      },
      draw(scale, dt) {
        if (!S.m || !LF.View) return null;
        refresh();
        const st = LF.View.frame(S.m, 1, ui, { scale: scale || 1, dt: dt == null ? 0 : dt });
        const H = hud();
        if (H && H.frame) H.frame(S.m, ui);
        drawOwn();
        return Object.assign({}, st);
      },
      state() {
        return {
          on: S.on,
          frames: S.frames,
          ticks: S.ticks,
          scale: S.scale,
          frameMs: S.frameMs,
          tickMs: S.tickMs,
          error: S.error || (LF.View && LF.View.error) || '',
          over: !!(S.m && S.m.over),
          core: core(),
          hud: !!hud(),
        };
      },
      S,
    },
  });

  /* ───────────────────────────── one sim tick ───────────────────────────── */
  /** Hand a tick's events to the view, the sound and the HUD; the HUD is returned (null when there is none). */
  function deliver(list, m) {
    if (LF.View) LF.View.events(list, m);
    if (LF.Audio) LF.Audio.events(list, m);
    const H = hud();
    if (H && H.events) H.events(list);
    return H;
  }
  function simStep() {
    const m = S.m;
    const cmds = S.queue.splice(0);
    // every pilot the player does not fly is flown by the autopilot, when there is one
    if (LF.Bot && typeof LF.Bot.cmds === 'function') {
      for (const h of m.heroes || []) {
        if (h.uid === ui.flown) continue;
        try {
          const c = LF.Bot.cmds(m, h.uid);
          if (c && c.length) for (const x of c) cmds.push(x);
        } catch (e) {
          if (!S.botWarned) {
            S.botWarned = true;
            if (g.console) g.console.warn('Landfall: the autopilot failed: ' + ((e && e.message) || e));
          }
        }
      }
    }
    const t0 = g.performance.now();
    let ev = null;
    if (core()) {
      ev = LF.step(m, cmds);
      if (!ev && typeof LF.rt === 'function') ev = LF.rt(m).ev;
    } else if (LF.Dev && LF.Dev.step) ev = LF.Dev.step(m, cmds);
    S.tickMs += (g.performance.now() - t0 - S.tickMs) * 0.1;
    S.ticks++;
    const list = (ev || []).slice();
    const H = deliver(list, m);
    for (const e of list) if (e.t === 'no' && e.uid === ui.flown && !H) toast(e.why);
    // The flown pilot went down: fly the next one standing. Read from the pilot, not from a `down` event, so
    // that it holds however the pilot fell; a downed pilot the player chose to look at is left alone.
    const was = heroOf(m, ui.flown);
    if (was && was.downed && S.stood === was.uid && (m.heroes || []).some((h) => !h.downed && h.lf)) {
      Mission.swap();
      const now = heroOf(m, ui.flown);
      if (now && was !== now) note(was.name + ' is down. You fly ' + now.name + '.');
    }
    const fl = heroOf(m, ui.flown);
    S.stood = fl && !fl.downed ? fl.uid : null;
    // a card that left the hand is no longer armed
    const a = ui.armed;
    if (a && a.kind === 'face' && g.T && g.T.inHand) {
      const h = heroOf(m, ui.flown);
      if (h && !g.T.inHand(h, a.card)) Mission.disarm();
    }
  }

  /* ───────────────────────────── the render scale ───────────────────────────── */
  function resetScale() {
    const q = (LF.App && LF.App.prefs && LF.App.prefs.quality) || 'auto';
    S.auto = !FIXED_SCALE && !(q in QUALITY);
    S.scale = FIXED_SCALE || (S.auto ? 0.7 : QUALITY[q]);
    S.slow = S.fast = 0;
    S.raiseAt = 0;
    S.backoff = 4;
  }
  /** Auto quality: hold the frame under 20 ms when it can, between 0.35 and 1.0 of the canvas. */
  function adapt(ms, now) {
    if (!S.auto) return;
    if (ms > 20) {
      S.slow++;
      S.fast = 0;
    } else if (ms < 17.6) {
      S.fast++;
      S.slow = 0;
    } else {
      S.fast = 0;
      S.slow = Math.max(0, S.slow - 1);
    }
    if (S.slow >= 3 && S.scale > 0.35) {
      // the further over, the bigger the step down
      S.scale = Math.max(0.35, S.scale * (ms > 40 ? 0.7 : 0.86));
      S.slow = 0;
      S.raiseAt = now + S.backoff * 1000;
      S.backoff = Math.min(30, S.backoff * 1.6);
    } else if (S.fast >= 50 && S.scale < 1 && now >= S.raiseAt) {
      S.scale = Math.min(1, S.scale * 1.06);
      S.fast = 0;
    }
  }

  /* ───────────────────────────── the loop ───────────────────────────── */
  function frame(now) {
    if (!S.on) return;
    S.raf = g.requestAnimationFrame(frame);
    const m = S.m;
    if (!m) return;
    const real = clamp((now - (S.last || now)) / 1000, 0, 0.25);
    const gap = now - (S.last || now);
    S.last = now;
    if (S.held) return;
    S.frames++;
    refresh();
    if (LF.Input) LF.Input.frame(real);
    const pref = (LF.App && LF.App.prefs) || {};
    ui.speed = ui.paused ? 0 : ui.focus ? (pref.focus === 'pause' ? 0 : 0.2) : 1;
    if (!m.over && ui.speed > 0) {
      S.acc += real * ui.speed;
      const step = 1 / HZ();
      let nTicks = 0;
      while (S.acc >= step && nTicks < MAX_TICKS && !m.over) {
        simStep();
        S.acc -= step;
        nTicks++;
      }
      if (S.acc >= step) S.acc = 0; // the frame was too slow to catch up: the game slows instead of skipping
    }
    const alpha = m.over ? 1 : clamp(S.acc * HZ(), 0, 1);
    if (LF.View) LF.View.frame(m, alpha, ui, { scale: S.scale });
    const H = hud();
    if (H && H.frame) H.frame(m, ui);
    if (LF.Audio) LF.Audio.frame(m, ui);
    if (gap > 0 && gap < 250) {
      S.frameMs += (gap - S.frameMs) * 0.1;
      adapt(gap, now);
    }
    if (m.over) over(now);
    drawOwn(now);
  }
  function over(now) {
    if (!S.overAt) {
      S.overAt = now;
      Mission.disarm();
      if (LF.Input) LF.Input.release();
    }
    if (S.banner || now - S.overAt < OVER_S * 1000) return;
    S.banner = true;
    const H = hud();
    // the HUD's end banner if it has one: LF.Hud.end(m, done) shows it and calls done() when the player goes on
    let taken = false;
    if (H && typeof H.end === 'function') {
      try {
        taken = H.end(S.m, finish) !== false;
      } catch (e) {
        taken = false;
      }
    }
    // a mounted HUD draws its own end banner from m.over, and its Onward calls LF.Mission.done()
    if (!taken && H && H.mount && S.hudOn) taken = true;
    if (!taken) S.panel = 'over';
  }
  function finish() {
    if (S.done) return;
    S.done = true;
    const app = S.app || LF.App;
    const m = S.m;
    end();
    if (app && app.missionDone) app.missionDone(m);
  }

  /* ───────────────────────────── this file's own panels ───────────────────────────── */
  function ensureRoot() {
    if (S.root) return;
    const root = doc.createElement('div');
    root.id = 'lf-mission-root';
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:hidden;';
    const hr = doc.createElement('div');
    hr.id = 'lf-hud-root';
    hr.className = 'lf-hud-root';
    hr.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
    const own = doc.createElement('div');
    own.id = 'lf-mission-own';
    own.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
    root.appendChild(hr);
    root.appendChild(own);
    S.root = root;
    S.hudRoot = hr;
    S.own = own;
  }
  const veil = (inner) =>
    `<div class="lf-veil" style="pointer-events:auto"><div class="lf-dialog panel" role="dialog" aria-modal="true" data-lf-modal>${inner}</div></div>`;
  let ownKey = '';
  function drawOwn(now) {
    if (!S.own) return;
    const m = S.m;
    const H = hud();
    const run = S.app && S.app.run;
    const expedition = run && LF.Run && LF.Run.mode(run) === 'run';
    const proving = !!(m && (m.proving || m.archetype === 'proving' || (m.lf && m.lf.proving)));
    let html = '';
    let key = '';
    const err = S.error || (LF.View && !LF.View.renderer() && LF.View.error) || '';
    if (err) {
      key = 'err|' + err;
      html = veil(`<h2 tabindex="-1">The mission cannot be drawn</h2><p>${esc(err)}</p>
        <div class="row"><button class="btn btn-primary" data-act="mission.quit">Back to the title</button></div>`);
    } else if (S.panel === 'over' && m) {
      key = 'over';
      const why = m.won
        ? 'The objective is met.'
        : (m.heroes || []).every((h) => h.downed)
          ? 'No pilot stands.'
          : m.clock && m.clock.value <= 0
            ? 'The clock ran out.'
            : 'The mission is lost.';
      html = veil(`<p class="kick">${m.won ? 'Won' : 'Lost'} in ${m.round | 0} beat${(m.round | 0) === 1 ? '' : 's'}</p>
        <h2 tabindex="-1" style="font-family:var(--banner)">${m.won ? 'Mission complete' : 'Tumult keeps this one'}</h2><p>${esc(why)}</p>
        <div class="row"><button class="btn btn-primary" data-act="mission.done">Onward</button></div>`);
    } else if (ui.paused && m && !(H && H.mount) && !m.over) {
      key = 'pause';
      html = veil(`<h2 tabindex="-1">Paused</h2>
        <p class="sub">${esc(m.title || 'Mission')}, beat ${m.round | 0}. Nothing moves while this is open.</p>
        <div class="row">
          <button class="btn btn-primary" data-act="mission.resume">Resume</button>
          <button class="btn" data-act="mission.howto">How to play</button>
          <button class="btn" data-act="mission.settings">Settings</button>
          ${proving ? '<button class="btn" data-act="mission.leave">Leave the Proving Ground</button>' : ''}
          <button class="btn btn-ghost" data-act="mission.quit">${expedition ? 'Save and leave' : 'Leave to the title'}</button>
        </div>`);
    } else if (m && !H) {
      // no HUD is loaded: one plain line, so the screen can still be played and checked
      const h = heroOf(m, ui.flown);
      const a = ui.armed;
      let armed = 'nothing armed';
      if (a && g.T) {
        if (a.kind === 'face')
          armed =
            (((g.T.CARD[a.card] || {})[a.face] || {}).n || a.card) + (a.face === 'P' ? ' (Physical)' : ' (Ethereal)');
        else if (a.kind === 'shape') armed = 'Shaper: ' + a.cast;
        else if (a.kind === 'gear')
          armed = 'gear: ' + ((((g.T.GEAR_BY[a.gear] || {}).abilities || [])[a.i] || {}).n || a.gear);
        else armed = a.kind + (a.key ? ': ' + a.key : ' ' + (a.i + 1));
      }
      const ap = h && g.T && g.T.apValue ? g.T.apValue(h) : 0;
      const tNow = now || g.performance.now();
      const msg = S.toast && tNow < S.toastUntil ? S.toast : '';
      const line = `${h ? h.name : ''} · beat ${m.round | 0} · ${ap} AP · ${h ? h.hp + '/' + h.maxHp : ''} · ${armed}${ui.focus ? ' · Focus' : ''}`;
      key = 'line|' + line + '|' + msg;
      html = `<div class="panel" style="position:absolute;left:12px;top:12px;padding:6px 12px;font-size:13px">${esc(line)}</div>${
        msg
          ? `<div class="panel" role="status" style="position:absolute;left:50%;bottom:16%;transform:translateX(-50%);padding:6px 12px;font-size:14px">${esc(msg)}</div>`
          : ''
      }`;
    }
    if (DEBUG && m && m.lf && LF.View) {
      const st = LF.View.stats;
      const lf = m.lf;
      const dbg = `frame ${S.frameMs.toFixed(1)} ms  tick ${S.tickMs.toFixed(2)} ms  draw ${(st.ms || 0).toFixed(1)} ms  scale ${S.scale.toFixed(2)}${S.auto ? ' auto' : ''}
prims ${st.prims}/96 (lowered ${st.lowered}, dropped ${st.dropped})  decals ${st.decals}/32  sprites ${st.sprites}
casts ${(lf.casts || []).length} (land sources ${LF.View.landCasts()})  beat ${m.round | 0}  ${lf.bt}/${lf.beatTicks}${lf.planted ? ' planted' : ''}  speed ${ui.speed}
${(lf.warn || []).length ? 'warn: ' + lf.warn.join(', ') : 'no warnings'}`;
      key += '|' + (S.frames >> 3);
      html += `<pre id="lf-debug" style="position:absolute;right:8px;top:8px;margin:0;padding:6px 8px;background:rgba(5,10,20,.78);color:#e3eaf4;font:12px/1.35 Consolas,monospace;white-space:pre-wrap;max-width:60vw">${esc(dbg)}</pre>`;
    }
    if (key === ownKey) return;
    ownKey = key;
    S.own.innerHTML = html;
    if (/^(err|over|pause)/.test(key)) {
      const b = S.own.querySelector('.btn-primary');
      if (b && b.focus) b.focus({ preventScroll: true });
    }
  }

  /* ───────────────────────────── entering and leaving ───────────────────────────── */
  function begin(app, params) {
    S.app = app;
    S.error = '';
    ensureRoot();
    const m = app.m || (app.run && app.run.mission) || null;
    if (!m) {
      S.error = 'There is no mission to play.';
      return drawOwn();
    }
    if (!m.lf) {
      // the engine's own mission, not yet on the land: the core was not there to site it
      if (!LF.Dev) {
        return loadDev(() => {
          if (!LF.Dev) {
            S.error = 'The mission core (lf-core.js) is not loaded, and neither is the stand-in (lf-dev.js).';
            return drawOwn();
          }
          return S.app === app && app.screen === 'mission' ? begin(app, params) : undefined;
        });
      }
      LF.Dev.standIn(m, app.run);
    }
    const canvas = doc.getElementById('lf-canvas');
    const same = S.m === m;
    S.m = m;
    Mission.m = m;
    if (!LF.View || !LF.View.init(canvas)) {
      S.error = (LF.View && LF.View.error) || 'The view (lf-view.js) did not load.';
      return drawOwn();
    }
    if (!same || !LF.View.ready()) {
      const run = app.run;
      const seat = run && LF.Run && LF.Run.flown ? LF.Run.flown(run) : 0;
      const hs = m.heroes || [];
      const pick = (params && params.fresh ? null : heroOf(m, m.lf.flown)) || hs[seat] || hs[0] || null;
      ui.flown = pick && !pick.downed ? pick.uid : (hs.find((h) => !h.downed) || hs[0] || { uid: null }).uid;
      ui.armed = null;
      ui.aim = null;
      ui.focus = false;
      ui.paused = false;
      ui.basics = false;
      S.queue.length = 0;
      S.acc = 0;
      S.overAt = 0;
      S.banner = false;
      S.done = false;
      S.panel = '';
      S.frames = S.ticks = 0;
      S.botWarned = false;
      S.stood = pick && !pick.downed && pick.uid === ui.flown ? ui.flown : null;
      if (!LF.View.setMission(m)) {
        S.error = 'The land of this mission could not be built.';
        return drawOwn();
      }
    }
    resetScale();
    if (LF.Audio && app.prefs) LF.Audio.setVolume(app.prefs.volume);
    if (LF.Input) LF.Input.attach(canvas);
    const H = hud();
    if (H && H.mount && !S.hudOn) {
      H.mount(S.hudRoot);
      S.hudOn = true;
    }
    // LF.newMission opens beat 1 before any step: its `roll` and `beat` events wait in the runtime, and the
    // first LF.step throws them away. They are handed on here, once, so the first beat is seen and heard.
    if (!same && core() && typeof LF.rt === 'function' && m.lf.tick === 0 && !m.over) {
      let first = null;
      try {
        first = (LF.rt(m).ev || []).slice();
      } catch (e) {
        first = null;
      }
      if (first && first.length) deliver(first, m);
    }
    ownKey = '';
    drawOwn();
    if (!S.on) {
      S.on = true;
      S.last = 0;
      S.raf = g.requestAnimationFrame(frame);
    }
    return undefined;
  }
  /** Stop the loop and let go of everything on the page; the mission itself is kept (the player may come back). */
  function stop() {
    S.on = false;
    if (S.raf) g.cancelAnimationFrame(S.raf);
    S.raf = 0;
    if (LF.Input) LF.Input.detach();
    if (LF.Audio) LF.Audio.quiet();
    const H = hud();
    if (H && H.unmount && S.hudOn) H.unmount();
    S.hudOn = false;
    if (S.root && S.root.parentNode) S.root.parentNode.removeChild(S.root);
  }
  /** The mission is finished with: forget it. */
  function end() {
    stop();
    S.m = null;
    Mission.m = null;
    S.queue.length = 0;
    ui.armed = null;
    ui.aim = null;
    ui.paused = false;
    S.panel = '';
    if (LF.View) LF.View.clear();
  }

  LF.screen('mission', {
    canvas: true,
    enter(app, params) {
      const back = S.m && S.m === (app.m || (app.run && app.run.mission));
      begin(app, params || {});
      // back from How to play or Settings, or a mission continued from a save: it waits, paused
      if (back || (params && params.resumed)) Mission.pause(true);
    },
    html() {
      return '<div id="lf-mission" style="pointer-events:none"></div>';
    },
    /* #lf-ui is redrawn from html() now and then: the mission's own layer is put back each time */
    after(app, root) {
      ensureRoot();
      const holder = root.querySelector('#lf-mission') || root;
      if (S.root.parentNode !== holder) holder.appendChild(S.root);
    },
    act(app, name, arg, el) {
      if (LF.Audio) LF.Audio.ui('click');
      if (name === 'mission.resume') Mission.pause(false);
      else if (name === 'mission.quit') Mission.quit();
      else if (name === 'mission.leave') Mission.leave();
      else if (name === 'mission.done') finish();
      else if (name === 'mission.howto' || name === 'mission.settings') app.go(name.slice(8), { back: 'mission' });
      else {
        const H = hud();
        if (H && typeof H.act === 'function') return H.act(name, arg, el) === true ? undefined : false;
      }
      return false; // the mission draws itself: no redraw of #lf-ui
    },
    leave() {
      stop();
    },
  });

  if (g.addEventListener) {
    // a hidden or blurred page pauses
    const away = () => {
      if (S.on && S.m && !S.m.over && S.autoPause && !S.held) Mission.pause(true);
    };
    doc.addEventListener('visibilitychange', () => doc.hidden && away());
    g.addEventListener('blur', away);
    g.addEventListener('lf-prefs', () => S.on && resetScale());
  }
})(typeof window !== 'undefined' ? window : global);
