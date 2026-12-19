/* ============================================================================
   TUMULT: LANDFALL — lf-audio.js (browser)
   LF.Audio: every sound of a mission, synthesised with the Web Audio API. No files, no network.

     LF.Audio.events(list, m)     one sim tick's events, turned into sounds
     LF.Audio.frame(m, ui)        once a frame: the rising cue from the plant to the downbeat
     LF.Audio.ui(name)            'click' | 'arm' | 'flip' | 'no' | 'swap' | 'pause'
     LF.Audio.setVolume(0..100)   follows the volume setting
     LF.Audio.quiet()             stop what sustains (the screen was left, or the game is paused)
     LF.Audio.unlock()            make or resume the context; called on the first key or click

     LF.Audio.music(mood)         'menu' | 'mission' | 'after' | null: the soundtrack follows the screen

   Browsers allow sound only after a gesture: the context is made on the first pointerdown or keydown.
   Where there is no AudioContext every call is a harmless no-op.

   Recorded effects and music (Cosmic Shore's, copied to assets/ by tools/build-assets.js and listed in LF.ASSETS)
   are used where they are there and have loaded; every sound has its synthesised voice below as the fallback,
   so the game is never silent and never waits for a file.
   ========================================================================== */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const AC = g.AudioContext || g.webkitAudioContext || null;
  let ctx = null;
  let master = null;
  let comp = null;
  let noiseBuf = null;
  let riser = null; // { osc, gain }
  let volume = 0.7;
  let failed = false;
  const lastAt = {}; // sound name -> context time it last began (a flood of one sound is thinned)
  const buf = {}; // effect file name -> decoded AudioBuffer, once loaded
  let loading = false;
  const ASSET_DIR = 'assets/';
  const listed = (name) => !!(LF.ASSETS && LF.ASSETS.sfx && LF.ASSETS.sfx.indexOf(name) >= 0);

  /* Each sound a recording can stand in for: the files (one picked in turn), a level and a rate. A sound not here,
     or whose files have not loaded, is synthesised. */
  const REC = {
    hit: { files: ['impact'], v: 0.8 },
    heavy: { files: ['creature-hit'], v: 0.9 },
    blocked: { files: ['shield-up'], v: 0.6 },
    heal: { files: ['energy'], v: 0.6 },
    shield: { files: ['shield-up'], v: 0.55, rate: 1.1 },
    castM: { files: ['ally-mass'], v: 0.75 },
    castC: { files: ['ally-charge'], v: 0.75 },
    castS: { files: ['ally-space'], v: 0.75 },
    castT: { files: ['ally-time'], v: 0.75 },
    play: { files: ['speed-burst'], v: 0.45 },
    dash: { files: ['skim'], v: 0.6 },
    spawn: { files: ['spawn'], v: 0.5 },
    down: { files: ['shield-down'], v: 0.8 },
    up: { files: ['upgrade'], v: 0.6 },
    die: { files: ['kill-1', 'kill-2', 'kill-3', 'kill-4', 'kill-5', 'kill-6'], v: 0.75 },
    prop: { files: ['small-reward'], v: 0.6 },
    win: { files: ['big-reward'], v: 0.9 },
    lose: { files: ['game-over'], v: 0.8 },
    click: { files: ['click'], v: 0.5 },
    arm: { files: ['hover'], v: 0.55 },
    flip: { files: ['switch'], v: 0.45 },
    swap: { files: ['switch-2'], v: 0.5 },
    pause: { files: ['close'], v: 0.45 },
    no: { files: ['denied'], v: 0.5 },
    bump: { files: ['bump'], v: 0.6 },
    boom: { files: ['explosion'], v: 0.7 },
    go: { files: ['lets-go'], v: 0.8 },
  };
  const turn = {}; // sound name -> how many times it has played, to take its files in turn (no Math.random)

  /** Fetch and decode every listed effect, once, after the context exists. Failures leave the synth in place. */
  function loadSamples() {
    if (loading || !ctx || !g.fetch || !LF.ASSETS || !LF.ASSETS.sfx) return;
    loading = true;
    const want = {};
    Object.keys(REC).forEach((k) => REC[k].files.forEach((f) => listed(f) && (want[f] = 1)));
    Object.keys(want).forEach((f) => {
      g.fetch(ASSET_DIR + 'sfx/' + f + '.mp3')
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.status))))
        .then((ab) => new Promise((ok, no) => ctx.decodeAudioData(ab, ok, no)))
        .then((b) => (buf[f] = b))
        .catch(() => {
          /* that one stays synthesised */
        });
    });
  }
  /** Play the recording for a sound, if it has one loaded. True when it did. */
  function sample(name) {
    const r = REC[name];
    if (!r || !ctx) return false;
    const n = (turn[name] = (turn[name] || 0) + 1);
    const f = r.files[n % r.files.length];
    const b = buf[f];
    if (!b) return false;
    const src = ctx.createBufferSource();
    src.buffer = b;
    if (r.rate) src.playbackRate.value = r.rate;
    const gain = ctx.createGain();
    gain.gain.value = r.v;
    src.connect(gain);
    gain.connect(master);
    src.start();
    return true;
  }

  /* ── the soundtrack: one <audio> element a track, through a gain of the context once there is one, so that a
     crossfade is an AudioParam ramp (no timers); follows the volume setting ── */
  const MUS = { el: null, gain: null, mood: null, track: 0 };
  const MUSIC_LEVEL = 0.32;
  function musicFor(mood) {
    const M = LF.ASSETS && LF.ASSETS.music;
    if (!M || !mood) return null;
    if (mood === 'mission') {
      // the two mission tracks in turn, mission by mission
      const ids = [M.mission, M.mission2].filter(Boolean);
      return ids.length ? ids[MUS.track++ % ids.length] : null;
    }
    return M[mood] || null;
  }
  /** Route an element through a gain of the context (once a gesture has made it). Null without a context. */
  function routed(el) {
    if (!ctx || failed) return null;
    try {
      const src = ctx.createMediaElementSource(el);
      const gain = ctx.createGain();
      gain.gain.value = 0.0001;
      src.connect(gain);
      gain.connect(comp);
      el.volume = 1;
      return gain;
    } catch (e) {
      return null;
    }
  }
  const musicLevel = () => Math.max(0.0001, volume * MUSIC_LEVEL);
  function music(mood) {
    if (!g.Audio || !LF.ASSETS || !LF.ASSETS.music) return;
    if (mood === MUS.mood && MUS.el) return;
    if (mood === 'mission' && MUS.mood === 'after') return; // the win's track plays out over the end banner
    MUS.mood = mood || null;
    stopTrack();
    const id = musicFor(mood);
    if (!id) return;
    try {
      const el = new g.Audio(ASSET_DIR + 'music/' + id + '.mp3');
      el.loop = mood !== 'after';
      el.preload = 'auto';
      MUS.el = el;
      MUS.gain = routed(el);
      if (MUS.gain) MUS.gain.gain.setTargetAtTime(musicLevel(), ctx.currentTime, 0.4);
      else el.volume = Math.min(1, volume * MUSIC_LEVEL);
      const p = el.play();
      if (p && p.catch) p.catch(() => {}); // before the first gesture: unlock() starts it
    } catch (e) {
      MUS.el = null;
      MUS.gain = null;
    }
  }
  /** The playing track fades out over about a second and is let go (a node that ends then pauses it). */
  function stopTrack() {
    const el = MUS.el;
    const gain = MUS.gain;
    MUS.el = null;
    MUS.gain = null;
    if (!el) return;
    if (gain && ctx) {
      try {
        const t = ctx.currentTime;
        gain.gain.setTargetAtTime(0.0001, t, 0.25);
        const tick = ctx.createConstantSource();
        tick.connect(ctx.destination);
        tick.offset.value = 0;
        tick.onended = () => {
          el.pause();
          el.removeAttribute('src');
          tick.disconnect();
        };
        tick.start(t);
        tick.stop(t + 1.2);
        return;
      } catch (e) {
        /* fall through: stop at once */
      }
    }
    el.pause();
    el.removeAttribute('src');
  }
  function musicVolume() {
    if (MUS.gain && ctx) MUS.gain.gain.setTargetAtTime(musicLevel(), ctx.currentTime, 0.05);
    else if (MUS.el) MUS.el.volume = Math.min(1, volume * MUSIC_LEVEL);
  }

  function unlock() {
    if (MUS.el && MUS.el.paused) {
      const p = MUS.el.play();
      if (p && p.catch) p.catch(() => {});
    }
    if (!AC || failed) return false;
    try {
      if (!ctx) {
        ctx = new AC();
        comp = ctx.createDynamicsCompressor();
        master = ctx.createGain();
        master.gain.value = volume * 0.6;
        master.connect(comp);
        comp.connect(ctx.destination);
        // one second of noise, made once from a small generator (never Math.random: a habit worth keeping)
        noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
        const d = noiseBuf.getChannelData(0);
        let s = 0x1234567;
        for (let i = 0; i < d.length; i++) {
          s ^= s << 13;
          s ^= s >>> 17;
          s ^= s << 5;
          d[i] = ((s >>> 0) / 2147483648 - 1) * 0.9;
        }
      }
      if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
      return true;
    } catch (e) {
      failed = true;
      ctx = null;
      return false;
    }
  }
  const live = () => !!ctx && ctx.state === 'running' && volume > 0;
  /** May this sound start now? At most one of a name every `gap` seconds. */
  function may(name, gap) {
    if (!live()) return false;
    const t = ctx.currentTime;
    if (lastAt[name] != null && t - lastAt[name] < gap) return false;
    lastAt[name] = t;
    return true;
  }

  /* ── building blocks: a tone with an envelope and a pitch slide, and a burst of filtered noise ── */
  function tone(o) {
    const t = ctx.currentTime + (o.at || 0);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(o.f, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t + o.d);
    const a = o.a == null ? 0.004 : o.a;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.v == null ? 0.3 : o.v), t + a);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + o.d);
    osc.connect(gain);
    gain.connect(master);
    osc.start(t);
    osc.stop(t + o.d + 0.03);
  }
  function noise(o) {
    const t = ctx.currentTime + (o.at || 0);
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const filt = ctx.createBiquadFilter();
    filt.type = o.type || 'lowpass';
    filt.frequency.setValueAtTime(o.f, t);
    if (o.to) filt.frequency.exponentialRampToValueAtTime(Math.max(30, o.to), t + o.d);
    filt.Q.value = o.q || 0.8;
    const gain = ctx.createGain();
    const a = o.a == null ? 0.004 : o.a;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.v == null ? 0.3 : o.v), t + a);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + o.d);
    src.connect(filt);
    filt.connect(gain);
    gain.connect(master);
    src.start(t, (o.off || 0) % 0.9);
    src.stop(t + o.d + 0.03);
  }

  /* ── the sounds ── */
  const S = {
    /* a soft tick as a beat starts */
    beat() {
      tone({ f: 880, to: 660, d: 0.07, v: 0.12, type: 'triangle' });
      tone({ f: 1760, d: 0.03, v: 0.04 });
    },
    /* the foes plant: a low knock that says the zones are fixed */
    plant() {
      tone({ f: 196, to: 150, d: 0.16, v: 0.2, type: 'triangle' });
    },
    /* the downbeat: a thump */
    downbeat() {
      tone({ f: 120, to: 42, d: 0.34, v: 0.6 });
      noise({ f: 400, to: 80, d: 0.18, v: 0.22 });
    },
    /* dice: four small clacks */
    dice() {
      for (let i = 0; i < 4; i++)
        noise({ at: i * 0.045, f: 2600 + i * 500, type: 'bandpass', q: 6, d: 0.04, v: 0.16, off: i * 0.13 });
    },
    /* a hit, by weight: heavier is lower, longer, louder */
    hit(nn) {
      const w = Math.max(1, Math.min(10, nn || 1));
      tone({ f: 260 - w * 14, to: 70, d: 0.1 + w * 0.02, v: 0.22 + w * 0.035, type: 'triangle' });
      noise({ f: 2400 - w * 150, to: 300, d: 0.07 + w * 0.012, v: 0.14 + w * 0.02 });
    },
    /* a blocked hit: a bright tink and no body */
    blocked() {
      tone({ f: 1500, to: 1900, d: 0.09, v: 0.16, type: 'square' });
      tone({ f: 2900, d: 0.12, v: 0.06 });
    },
    /* a miss: a short breath */
    miss() {
      noise({ f: 900, to: 2600, type: 'bandpass', q: 2, d: 0.14, v: 0.08 });
    },
    heal() {
      tone({ f: 523, d: 0.16, v: 0.16 });
      tone({ at: 0.09, f: 784, d: 0.26, v: 0.16 });
    },
    shield() {
      tone({ f: 330, to: 495, d: 0.28, v: 0.14, a: 0.08, type: 'triangle' });
      noise({ f: 3000, type: 'highpass', d: 0.2, v: 0.03, a: 0.06 });
    },
    /* one voice an element */
    castM() {
      tone({ f: 98, to: 55, d: 0.4, v: 0.42, type: 'sawtooth' });
      noise({ f: 300, to: 90, d: 0.3, v: 0.2 });
    },
    castC() {
      tone({ f: 1400, to: 380, d: 0.16, v: 0.16, type: 'square' });
      tone({ at: 0.03, f: 2100, to: 700, d: 0.12, v: 0.08, type: 'sawtooth' });
      noise({ f: 5200, type: 'highpass', d: 0.1, v: 0.08 });
    },
    castS() {
      noise({ f: 500, to: 3800, type: 'bandpass', q: 3, d: 0.36, v: 0.2, a: 0.05 });
      tone({ f: 370, to: 740, d: 0.32, v: 0.1, a: 0.06 });
    },
    castT() {
      tone({ f: 660, d: 0.5, v: 0.14, a: 0.12 });
      tone({ f: 990, d: 0.6, v: 0.07, a: 0.2 });
      tone({ at: 0.12, f: 1320, d: 0.4, v: 0.04, a: 0.1 });
    },
    /* a Physical face or a basic action: a short whip */
    play() {
      noise({ f: 1200, to: 3200, type: 'bandpass', q: 1.5, d: 0.09, v: 0.1 });
    },
    dash() {
      noise({ f: 700, to: 2400, type: 'bandpass', q: 1.2, d: 0.16, v: 0.1, a: 0.02 });
    },
    /* land moving: a long low rumble */
    land() {
      noise({ f: 180, to: 60, d: 0.9, v: 0.4, a: 0.03 });
      tone({ f: 62, to: 38, d: 0.7, v: 0.3 });
    },
    spawn() {
      tone({ f: 70, to: 140, d: 0.4, v: 0.26, type: 'sawtooth', a: 0.1 });
      noise({ f: 240, d: 0.3, v: 0.12, a: 0.08 });
    },
    down() {
      tone({ f: 392, to: 98, d: 0.7, v: 0.26, type: 'triangle' });
    },
    up() {
      [392, 523, 659].forEach((f, i) => tone({ at: i * 0.09, f, d: 0.22, v: 0.18, type: 'triangle' }));
    },
    die() {
      tone({ f: 220, to: 60, d: 0.3, v: 0.2, type: 'sawtooth' });
      noise({ f: 1200, to: 200, d: 0.25, v: 0.12 });
    },
    prop() {
      tone({ f: 587, d: 0.12, v: 0.16, type: 'triangle' });
      tone({ at: 0.1, f: 880, d: 0.2, v: 0.14, type: 'triangle' });
    },
    flood() {
      noise({ f: 700, to: 250, d: 1.2, v: 0.2, a: 0.25 });
    },
    wind() {
      noise({ f: 300, to: 900, type: 'bandpass', q: 0.7, d: 1.0, v: 0.12, a: 0.3 });
    },
    win() {
      [523, 659, 784, 1047].forEach((f, i) => tone({ at: i * 0.13, f, d: 0.5, v: 0.22, type: 'triangle' }));
      tone({ at: 0.52, f: 1568, d: 0.8, v: 0.08 });
    },
    lose() {
      [392, 370, 311, 233].forEach((f, i) => tone({ at: i * 0.2, f, d: 0.5, v: 0.2, type: 'triangle' }));
    },
    /* the interface */
    click() {
      tone({ f: 1100, d: 0.035, v: 0.1, type: 'triangle' });
    },
    arm() {
      tone({ f: 740, to: 990, d: 0.06, v: 0.1, type: 'triangle' });
    },
    flip() {
      tone({ f: 990, to: 660, d: 0.07, v: 0.1, type: 'triangle' });
    },
    swap() {
      tone({ f: 494, d: 0.06, v: 0.1, type: 'triangle' });
      tone({ at: 0.06, f: 740, d: 0.08, v: 0.1, type: 'triangle' });
    },
    pause() {
      tone({ f: 440, to: 330, d: 0.1, v: 0.1, type: 'triangle' });
    },
    no() {
      tone({ f: 150, d: 0.09, v: 0.12, type: 'square' });
    },
    /* setting out */
    go() {
      [392, 523, 784].forEach((f, i) => tone({ at: i * 0.07, f, d: 0.18, v: 0.14, type: 'triangle' }));
    },
  };
  const GAP = {
    hit: 0.04,
    blocked: 0.05,
    miss: 0.06,
    heal: 0.08,
    shield: 0.1,
    dice: 0.15,
    spawn: 0.15,
    land: 0.12,
    die: 0.06,
    no: 0.12,
    play: 0.04,
    prop: 0.1,
  };
  function play(name, arg) {
    if (!S[name] || !may(name, GAP[name] == null ? 0.02 : GAP[name])) return;
    if (!loading) loadSamples();
    try {
      // a heavy blow has its own recording
      if (name === 'hit' && (arg | 0) >= 4 && sample('heavy')) return;
      if (sample(name)) return;
      S[name](arg);
    } catch (e) {
      /* a context that was closed under us: stay quiet */
    }
  }

  const CAST_EL = {
    raise: 'M',
    blast: 'M',
    quake: 'M',
    rift: 'C',
    shatter: 'C',
    bore: 'S',
    shove: 'S',
    melt: 'T',
    twist: 'T',
  };
  function events(list) {
    if (!live()) return;
    for (const ev of list || []) {
      const k = ev.t;
      if (k === 'beat') play('beat');
      else if (k === 'plant') play('plant');
      else if (k === 'downbeat') play('downbeat');
      else if (k === 'roll') play('dice');
      else if (k === 'hit') (ev.n | 0) > 0 ? play('hit', ev.n) : play('blocked');
      else if (k === 'shielded') play('blocked');
      else if (k === 'miss') play('miss');
      else if (k === 'heal') play('heal');
      else if (k === 'state') {
        if (ev.on !== false && (ev.k === 'Shield' || ev.k === 'Preempt')) play('shield');
      } else if (k === 'play') {
        const card = ev.card && g.T && g.T.CARD ? g.T.CARD[ev.card] : null;
        const eth = ev.face && ev.face !== 'P' && ev.face !== 'P2';
        if (eth && card && S['cast' + card.el]) play('cast' + card.el);
        else play('play');
      } else if (k === 'land') {
        const el = CAST_EL[ev.cast];
        if (el) play('cast' + el);
        play('land');
      } else if (k === 'dash') play('dash');
      else if (k === 'spawn') play('spawn');
      else if (k === 'down') play('down');
      else if (k === 'up') play('up');
      else if (k === 'die') play('die');
      else if (k === 'prop') play('prop');
      else if (k === 'flood') play('flood');
      else if (k === 'wind') play('wind');
      else if (k === 'win') {
        play('win');
        music('after');
      } else if (k === 'lose') {
        play('lose');
        music(null);
      }
      else if (k === 'board' || k === 'leave') play('prop');
      else if (k === 'drive') mine(ev) && play('play');
      else if (k === 'no') mine(ev) && play('no'); // a refusal is heard by the one who asked: not the autopilot's
    }
  }
  /** Is this event about the pilot the player flies (or about nobody in particular)? */
  function mine(ev) {
    const ui = LF.Mission && LF.Mission.ui;
    return ev.uid == null || !ui || ui.flown == null || ev.uid === ui.flown;
  }

  /** The rising cue: from the plant to the downbeat one tone climbs. It follows Focus and stops on a pause. */
  function frame(m, ui) {
    if (!live() || !m || !m.lf) return quietRiser();
    const lf = m.lf;
    const K = LF.viewK || (() => 0.65);
    const f = lf.beatTicks ? lf.bt / lf.beatTicks : 0;
    const from = K('PLANT_AT') || 0.65;
    const armed = lf.planted && !m.over && !(ui && ui.paused) && (lf.zones || []).some((z) => z.live !== false);
    if (!armed) return quietRiser();
    const p = Math.max(0, Math.min(1, (f - from) / (1 - from)));
    try {
      if (!riser) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        gain.gain.value = 0.0001;
        osc.connect(gain);
        gain.connect(master);
        osc.start();
        riser = { osc, gain };
      }
      const t = ctx.currentTime;
      riser.osc.frequency.setTargetAtTime(170 + 360 * p * p, t, 0.05);
      riser.gain.gain.setTargetAtTime(0.02 + 0.09 * p, t, 0.05);
    } catch (e) {
      riser = null;
    }
    return undefined;
  }
  function quietRiser() {
    if (!riser || !ctx) return;
    try {
      riser.gain.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.03);
      riser.osc.stop(ctx.currentTime + 0.2);
    } catch (e) {
      /* already stopped */
    }
    riser = null;
  }

  function setVolume(v) {
    volume = Math.max(0, Math.min(1, (+v || 0) / 100));
    if (master && ctx) master.gain.setTargetAtTime(volume * 0.6, ctx.currentTime, 0.02);
    if (volume <= 0) quietRiser();
    musicVolume();
  }

  /* the first gesture starts the sound */
  if (g.addEventListener && AC) {
    const first = () => {
      unlock();
      if (ctx && ctx.state === 'running') {
        g.removeEventListener('pointerdown', first, true);
        g.removeEventListener('keydown', first, true);
      }
    };
    g.addEventListener('pointerdown', first, true);
    g.addEventListener('keydown', first, true);
    try {
      const p = g.LF && g.LF.App && g.LF.App.prefs;
      if (p && typeof p.volume === 'number') setVolume(p.volume);
    } catch (e) {
      /* prefs are read again when a mission is entered */
    }
    g.addEventListener(
      'lf-prefs',
      (ev) => ev && ev.detail && typeof ev.detail.volume === 'number' && setVolume(ev.detail.volume),
    );
  }

  LF.Audio = {
    supported: !!AC,
    unlock,
    events,
    frame,
    ui: (name) => play(S[name] ? name : 'click'),
    music,
    play,
    setVolume,
    quiet: quietRiser,
    names: Object.keys(S),
    state: () => (ctx ? ctx.state : AC ? 'waiting' : 'none'),
  };
})(typeof window !== 'undefined' ? window : global);
