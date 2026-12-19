/* ============================================================================
   TUMULT: LANDFALL — lf-app.js (browser)
   LF.App: the shell around every screen.

     LF.App.boot()                 start: read settings and the save, wire input, show the title
     LF.App.go(name, params)       show a screen registered with LF.screen(name, { enter, html, act, leave })
     LF.App.render()               draw the current screen again
     LF.App.advance()              save, then show the screen of the run's phase
     LF.App.missionDone(m)         the mission screen calls this when a mission ends
     LF.App.quitMission()          the mission screen's pause menu calls this to leave for the title
     LF.App.prefs, setPref(k, v)   settings, kept in localStorage "tumult_landfall_v1_prefs"
     LF.App.save(), load(), ...    the save slot, localStorage "tumult_landfall_v1"

   One delegated click handler: a click on anything with data-act goes to the current screen's
   act(app, name, arg, el), or to the shell itself when the name begins "app.". Every control is a real
   button, so the keyboard reaches all of them; Escape closes an overlay, or goes back.
   No framework, no network. Storage that is refused is replaced by memory for the session.
   ========================================================================== */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});

  /* The screen registry of ARCHITECTURE.md. Guarded, so whichever file loads first defines it; every file
     that defines it keeps the definitions in LF.screens, and LF.screen(name) alone reads one back. */
  LF.screens = LF.screens || {};
  if (typeof LF.screen !== 'function') {
    LF.screen = function (name, def) {
      if (def) LF.screens[name] = def;
      return LF.screens[name] || null;
    };
  }
  const screenDef = (name) => (name && LF.screens && LF.screens[name]) || null;

  /* ───────────────────────────── storage that may be refused ───────────────────────────── */
  const SAVE_KEY = 'tumult_landfall_v1';
  const PREFS_KEY = 'tumult_landfall_v1_prefs';
  /* What this page last wrote, or removed (null), under each key. It is read before the browser's storage, so
     a write the browser refused (storage switched off, or full with an older save still in it) is still what
     the page reads back for as long as it stays open. */
  const memory = {};
  const store = {
    ok: true,
    get(key) {
      if (key in memory) return memory[key];
      try {
        return g.localStorage.getItem(key);
      } catch (e) {
        store.ok = false;
        return null;
      }
    },
    set(key, value) {
      memory[key] = value;
      try {
        g.localStorage.setItem(key, value);
        return true;
      } catch (e) {
        store.ok = false;
        return false;
      }
    },
    remove(key) {
      memory[key] = null;
      try {
        g.localStorage.removeItem(key);
      } catch (e) {
        store.ok = false;
      }
    },
  };

  /* ───────────────────────────── settings ───────────────────────────── */
  const PREF_DEFAULTS = { tempo: 6, focus: 'slow', quality: 'auto', volume: 70, hints: true };
  const PREF_CHOICES = {
    tempo: [4, 6, 8],
    focus: ['slow', 'pause'],
    quality: ['auto', 'low', 'medium', 'high'],
    hints: [true, false],
  };
  function cleanPrefs(p) {
    const out = Object.assign({}, PREF_DEFAULTS);
    if (!p || typeof p !== 'object') return out;
    Object.keys(PREF_CHOICES).forEach((k) => PREF_CHOICES[k].includes(p[k]) && (out[k] = p[k]));
    if (typeof p.volume === 'number' && p.volume >= 0 && p.volume <= 100) out.volume = Math.round(p.volume);
    return out;
  }
  function readPrefs() {
    try {
      return cleanPrefs(JSON.parse(store.get(PREFS_KEY) || 'null'));
    } catch (e) {
      return cleanPrefs(null);
    }
  }

  const esc = (s) =>
    String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  function urlParam(name) {
    try {
      const m = new RegExp('[?&]' + name + '=([^&#]*)').exec(g.location.search || '');
      return m ? decodeURIComponent(m[1]) : null;
    } catch (e) {
      return null;
    }
  }
  const App = (LF.App = {
    SAVE_KEY,
    PREFS_KEY,
    PREF_DEFAULTS,
    PREF_CHOICES,
    root: null,
    booted: false,
    screen: null, // the name of the screen shown
    params: {},
    ui: {}, // each screen's own small state, by screen name
    run: null, // the run on the table: an expedition, a skirmish or the Proving Ground
    m: null, // its mission, while one is played
    overlay: null, // { title, html, acts: { name: fn } }
    overlayFrom: null, // the control that opened it
    lastClick: '', // the screen and control of the last pointer click (see onClick)
    onControl: false, // the pointer's current run of clicks began on a control (see onDown)
    notice: '', // one line said to the player after an action ("Not enough omnicrystals.")
    prefs: readPrefs(),
    esc,
    store,

    /* ── settings ── */
    setPref(key, value) {
      const next = cleanPrefs(Object.assign({}, App.prefs, { [key]: value }));
      App.prefs = next;
      store.set(PREFS_KEY, JSON.stringify(next));
      App.applyPrefs();
      return next[key];
    },
    /** Tell the rest of the game: a `lf-prefs` event on window carries the settings. */
    applyPrefs() {
      const el = g.document && g.document.documentElement;
      if (el) {
        el.setAttribute('data-lf-quality', App.prefs.quality);
        el.setAttribute('data-lf-hints', App.prefs.hints ? 'on' : 'off');
      }
      try {
        g.dispatchEvent(new g.CustomEvent('lf-prefs', { detail: Object.assign({}, App.prefs) }));
      } catch (e) {
        /* a page without CustomEvent has nobody listening either */
      }
    },

    /* ── the save slot: expeditions only ── */
    hasSave() {
      return !!store.get(SAVE_KEY);
    },
    save() {
      if (!App.run || LF.Run.mode(App.run) !== 'run') return false;
      if (LF.Run.phase(App.run) === 'summary') {
        App.clearSave();
        return false;
      }
      try {
        return store.set(SAVE_KEY, LF.Run.serialize(App.run));
      } catch (e) {
        return false;
      }
    },
    load() {
      const json = store.get(SAVE_KEY);
      if (!json) return null;
      try {
        return LF.Run.deserialize(json);
      } catch (e) {
        if (e && e.newer) {
          // not broken: a later version of the game wrote it. It is left alone; a new expedition asks before replacing it
          App.notice = 'The saved expedition was written by a newer version of the game. This page cannot open it and has left it as it is.';
          return null;
        }
        App.clearSave(); // a save that cannot be read would only fail again
        App.notice = 'The saved expedition could not be read and was cleared.';
        return null;
      }
    },
    clearSave() {
      store.remove(SAVE_KEY);
    },
    /** A seed for a new run. The one clock read in the game: the sim itself never reads one. */
    newSeed() {
      const fixed = urlParam('seed'); // index.html?seed=24 plays that seed, for a check or a bug report
      if (fixed && +fixed > 0) return +fixed >>> 0;
      return (Date.now() % 2147483647) >>> 0 || 1;
    },

    /* ── screens ── */
    go(name, params) {
      const prev = screenDef(App.screen);
      if (prev && prev.leave) prev.leave(App);
      const def = screenDef(name);
      if (!def) {
        App.notice = 'The screen "' + name + '" is not written yet.';
        name = 'title';
      }
      App.screen = name;
      App.params = params || {};
      App.overlay = null;
      const now = screenDef(name);
      if (now && now.enter) now.enter(App, App.params);
      App.render(true);
    },
    /** The screen for the run's phase. */
    screenOf(run) {
      const ph = LF.Run.phase(run);
      return { map: 'map', garage: 'garage', briefing: 'briefing', mission: 'mission', reward: 'reward', haven: 'haven', event: 'event', summary: 'summary' }[ph] || 'title';
    },
    /** A step of the run was taken: save it and show where the run now stands. */
    advance() {
      if (!App.run) return App.go('title');
      App.save();
      App.m = App.run.mission || null;
      App.go(App.screenOf(App.run));
    },
    /** Start a run that was just made (an expedition, a skirmish, the Proving Ground). */
    begin(run, first) {
      App.run = run;
      App.m = null;
      App.save();
      App.go(first || App.screenOf(run));
    },
    /** Continue the saved expedition. */
    resume() {
      const run = App.load();
      if (!run) return App.go('title');
      App.run = run;
      App.m = run.mission || null;
      try {
        App.go(App.screenOf(run), { resumed: true });
      } catch (e) {
        // a save that reads but cannot be shown would fail the same way every time: put it away and say so
        App.run = null;
        App.m = null;
        App.clearSave();
        App.go('title');
        App.notice = 'The saved expedition could not be opened and was cleared.';
        App.render();
      }
    },
    /** From the briefing: make the mission and hand over to the mission screen. */
    startMission() {
      if (!App.run) return;
      App.m = LF.Run.beginMission(App.run, { beatS: App.prefs.tempo, focus: App.prefs.focus });
      App.save();
      App.go('mission', { fresh: true });
    },
    /**
     * The mission is over (won or lost): the mission screen calls this with its mission. The run takes the
     * result, the save is written (or cleared at the summary), and the reward or the summary is shown.
     */
    missionDone(m) {
      if (!App.run) return App.go('title');
      LF.Run.endMission(App.run, m || App.run.mission);
      App.m = null;
      App.advance();
    },
    /**
     * Leave a mission for the title from its pause menu. An expedition is saved as it stands, mission and all,
     * and Continue comes back to it; a skirmish or the Proving Ground is simply dropped.
     */
    quitMission() {
      if (App.run && LF.Run.mode(App.run) === 'run') App.save();
      App.run = null;
      App.m = null;
      App.go('title');
    },
    /** Put the run away (after its summary, or when the player leaves it). */
    clearRun() {
      App.run = null;
      App.m = null;
    },
    /** Open a small dialog over the screen. acts: { name: fn(app, arg) }; Escape or "app.close" shuts it. */
    open(overlay) {
      // remember the control that asked, so the keyboard goes back to it when the dialog shuts
      const at = g.document.activeElement;
      App.overlayFrom = at && at.getAttribute && at.getAttribute('data-act') ? [at.getAttribute('data-act'), at.getAttribute('data-arg')] : null;
      App.overlay = overlay;
      App.render(true);
    },
    close() {
      App.overlay = null;
      App.render(false, App.overlayFrom);
      App.overlayFrom = null;
    },

    /* ── drawing ── */
    render(moveFocus, focusKey) {
      const root = App.root;
      if (!root) return;
      const def = screenDef(App.screen);
      // keep the keyboard where it was: the same control, found again after the redraw
      const doc = g.document;
      const at = doc.activeElement && doc.activeElement.getAttribute ? doc.activeElement : null;
      const key = focusKey || (at && at.getAttribute('data-act') ? [at.getAttribute('data-act'), at.getAttribute('data-arg')] : null);
      const scrollY = g.scrollY || 0;
      let body = '';
      try {
        body = def && def.html ? def.html(App) : '';
      } catch (e) {
        // a screen that cannot be drawn must not leave a dead page: say so, and offer the way out
        if (g.console && g.console.error) g.console.error(e);
        body = `<main class="lf-screen"><header class="lf-head"><p class="kick">Something went wrong</p>
          <h1 data-focus tabindex="-1">This screen could not be drawn</h1><p class="lede">${esc((e && e.message) || e)}</p></header>
          <footer class="lf-foot"><div class="row"><button class="btn btn-primary" data-act="app.title">Back to the title</button></div></footer></main>`;
      }
      const canvasScreen = !!(def && def.canvas);
      doc.body.classList.toggle('lf-playing', canvasScreen);
      if (LF.Attract && canvasScreen) LF.Attract.stop();
      else if (LF.Attract) LF.Attract.start();
      // the soundtrack follows the screen: the mission's own track while one is played (the mission screen
      // turns it to the win's when the squad wins), the menus' everywhere else
      if (LF.Audio && LF.Audio.music) LF.Audio.music(canvasScreen ? 'mission' : 'menu');
      root.setAttribute('data-screen', App.screen || '');
      let html = body || '';
      if (App.notice) html += `<div class="lf-notice" role="status"><span>${esc(App.notice)}</span><button class="btn btn-small" data-act="app.notice">Dismiss</button></div>`;
      if (App.overlay) {
        const o = App.overlay;
        html += `<div class="lf-veil"><div class="lf-dialog panel" role="dialog" aria-modal="true" aria-label="${esc(o.title)}">
          <h2 tabindex="-1" id="lf-dialog-title">${esc(o.title)}</h2>${o.html || ''}</div></div>`;
      }
      root.innerHTML = html;
      if (def && def.after) def.after(App, root);
      let target = null;
      if (App.overlay) {
        // the screen behind a dialog is out of reach of Tab and the pointer until the dialog is answered, and
        // focus starts on the dialog's question, not on a button: a held Enter must not answer it unread
        const behind = root.querySelector('main');
        if (behind) behind.setAttribute('inert', '');
        target = root.querySelector('#lf-dialog-title');
      }
      else if (moveFocus) {
        target = root.querySelector('[data-focus]');
        g.scrollTo(0, 0);
      } else if (key) {
        const all = root.querySelectorAll('[data-act]');
        for (let i = 0; i < all.length; i++) {
          if (all[i].getAttribute('data-act') === key[0] && all[i].getAttribute('data-arg') === key[1]) {
            target = all[i];
            break;
          }
        }
        if (!target) target = root.querySelector('[data-focus]');
        g.scrollTo(0, scrollY);
      }
      if (target && target.focus) target.focus({ preventScroll: true });
    },

    /* ── input ── */
    act(name, arg, el) {
      if (!name) return;
      if (name.indexOf('app.') === 0) {
        App.notice = '';
        const k = name.slice(4);
        if (k === 'notice') return App.render();
        if (k === 'close') return App.close();
        if (k === 'go') return App.go(arg);
        if (k === 'title') return App.go('title');
        if (k === 'back') return App.go(App.params.back || 'title');
        if (k === 'resume') return App.resume();
        if (k === 'overlay' && App.overlay && App.overlay.acts && App.overlay.acts[arg]) {
          const fn = App.overlay.acts[arg];
          const from = App.overlayFrom;
          App.overlay = null;
          App.overlayFrom = null;
          const before = App.screen;
          const r = fn(App);
          // an answer that stays on the screen puts the keyboard back on the control that asked
          if (App.screen === before && !App.overlay) App.render(false, from);
          return r;
        }
        return undefined;
      }
      const def = screenDef(App.screen);
      if (!def || !def.act) return undefined;
      App.notice = '';
      const before = App.screen;
      const r = def.act(App, name, arg, el);
      // a refused action says why, in one line
      if (r && r.ok === false && r.why) App.notice = r.why;
      // what was done is kept at once (a trait taken, gear bought, a point spent, an event's choice): a page
      // closed or reloaded on any screen comes back to exactly what the player last saw
      else if (App.run && App.screen === before) App.save();
      if (App.screen === before && r !== false) App.render();
      return r;
    },
    onClick(ev) {
      let el = ev.target;
      while (el && el !== g.document && !(el.getAttribute && el.getAttribute('data-act'))) el = el.parentNode;
      if (!el || el === g.document || !el.getAttribute) return;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return;
      ev.preventDefault();
      const name = el.getAttribute('data-act');
      const arg = el.getAttribute('data-arg');
      // The second click of a double click lands on whatever the first one put under the pointer: the next
      // screen's button, or the next pilot's offer. It counts only when it is the same control on the same
      // screen as the click before it (P +1 pressed twice is two points; "Set course" pressed twice is not
      // "Set course" and then "Begin mission"). A click from the keyboard has detail 0 and always counts.
      // The key holds the screen the click was made on, so a control of the same name on the screen it led to
      // is another control; a click that is dropped is not remembered, so a third click is dropped too.
      const key = (App.overlay ? 'overlay' : App.screen) + '|' + name + '|' + arg;
      if (ev.detail > 1 && App.lastClick !== key) return;
      App.lastClick = key;
      App.onControl = true;
      // a menu's buttons click (the mission's HUD has its own sounds); setting out says so
      const def = screenDef(App.screen);
      if (LF.Audio && !(def && def.canvas)) LF.Audio.ui(name === 'begin' ? 'go' : 'click');
      App.act(name, arg, el);
    },
    /* The second press of a double click that began on a control must not select a word of the screen the
       first press led to. A double click on plain text still selects it. */
    onDown(ev) {
      const def = screenDef(App.screen);
      if (!(ev.detail > 1)) App.onControl = false;
      else if (App.onControl && !(def && def.canvas)) ev.preventDefault(); // a mission's pointer is its own
    },
    onKey(ev) {
      if (ev.key !== 'Escape') return;
      if (App.overlay) {
        ev.preventDefault();
        return App.close();
      }
      const def = screenDef(App.screen);
      if (def && def.canvas) return; // the mission owns Escape (its pause menu)
      if (def && def.back) {
        ev.preventDefault();
        App.act(def.back.act, def.back.arg);
      }
    },

    boot() {
      const doc = g.document;
      App.root = doc.getElementById('lf-ui');
      if (!App.root) return;
      if (!g.T || !g.T.missionSpec || !LF.Run) {
        // nothing can be played without the engine bundle: say how to make it, rather than show a blank page
        App.root.innerHTML =
          '<main class="lf-screen"><div class="panel lf-missing"><h1>Tumult: Landfall</h1>' +
          '<p>The rules engine is not here. Build it once, then reload this page:</p>' +
          '<p><code>node prototypes/landfall/tools/build-engine.js</code></p></div></main>';
        return;
      }
      if (!App.booted) {
        doc.addEventListener('click', App.onClick);
        doc.addEventListener('mousedown', App.onDown);
        doc.addEventListener('keydown', App.onKey);
        let timer = null;
        g.addEventListener('resize', () => {
          const def = screenDef(App.screen);
          if (!def || !def.resize) return;
          g.clearTimeout(timer);
          timer = g.setTimeout(() => App.render(), 120);
        });
      }
      App.booted = true;
      App.prefs = readPrefs();
      App.applyPrefs();
      // the mission screen is another file's: until it is written, a stand-in that fakes the result
      // (index.html?standin=1 asks for the stand-in even when the real screen is there)
      if (urlParam('standin') === '1' || !screenDef('mission')) LF.screens.mission = App.placeholderMission;
      App.go('title');
    },

    /**
     * The stand-in for the mission screen. It shows the briefing and ends the mission four ways by setting the
     * fields the run layer reads (LF.Run.fake), then calls LF.App.missionDone as the real screen will.
     */
    placeholderMission: {
      placeholder: true,
      html(app) {
        const S = LF.Screens;
        const b = app.run ? LF.Run.briefing(app.run) : null;
        if (!b) return '<main class="lf-screen"><h1 data-focus tabindex="-1">No mission</h1><button class="btn" data-act="app.title">Back to the title</button></main>';
        const free = b.proving;
        return `<main class="lf-screen">
          <header class="lf-head"><p class="kick">Mission, stand-in screen</p>
          <h1 data-focus tabindex="-1">${esc(b.title)}</h1>
          <p class="lede">The real-time mission is not built into this page yet. This screen stands in for it: end the mission one of these ways and the run carries on exactly as it would.</p></header>
          <section class="panel"><h2>End the mission</h2>
            <div class="row">
              ${
                free
                  ? '<button class="btn btn-primary" data-act="fake" data-arg="won-none">Leave the Proving Ground</button>'
                  : `<button class="btn btn-primary" data-act="fake" data-arg="won-all">Won, every bonus goal met</button>
              <button class="btn" data-act="fake" data-arg="won-none">Won, no bonus goal met</button>
              <button class="btn" data-act="fake" data-arg="lost-clock">Lost on the clock</button>
              <button class="btn" data-act="fake" data-arg="wiped">Wiped: every pilot down</button>`
              }
              <button class="btn btn-ghost" data-act="quit">Leave to the title</button>
            </div></section>
          ${S && S.briefingBody ? S.briefingBody(app, b) : ''}
        </main>`;
      },
      act(app, name, arg) {
        if (name === 'quit') return app.quitMission();
        if (name === 'fake') {
          LF.Run.fake(app.run, arg);
          return app.missionDone(app.run.mission);
        }
        return undefined;
      },
    },
  });
})(typeof window !== 'undefined' ? window : global);
