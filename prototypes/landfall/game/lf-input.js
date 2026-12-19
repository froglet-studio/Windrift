/* ============================================================================
   TUMULT: LANDFALL — lf-input.js (browser)
   LF.Input: the keyboard and the mouse on the canvas, turned into sim commands and into what is armed.

     LF.Input.attach(canvas)      start listening (the mission screen was entered)
     LF.Input.detach()            stop (it was left)
     LF.Input.frame(dt)           once a frame: held keys (move, turn), the pilot facing the cursor
     LF.Input.mouse               { x, y, has }: the pointer over the page, CSS px
     LF.Input.aim(m, uid, armed, cursor)   what a click would take, when the core's LF.aim is not there
     LF.Input.needsTarget(m, uid, armed)   false for a face that plays on its key
     LF.Input.kit(h)              the kit in key order: trait cards, then gear cards

   Everything that changes the mission goes through LF.Mission.send(cmd): this file never writes to it.
   The keys are the ones the How to play screen lists; docs/view.md has the whole table as built.
   No pointer lock. Touch is not a control scheme here: a tap arrives as a click and does what a click does.
   ========================================================================== */
(function (g) {
  'use strict';
  const LF = (g.LF = g.LF || {});
  const TAU = Math.PI * 2;
  const K = (k) => (LF.viewK ? LF.viewK(k) : (LF.K || {})[k]);
  const Mi = () => LF.Mission;
  const T = () => g.T;

  let canvas = null;
  let on = false;
  const keys = {}; // codes held
  const mouse = { x: 0, y: 0, has: false };
  const drag = { on: false, turn: false, x: 0, y: 0, moved: 0 };
  const last = { uid: null, mx: null, mz: null, yaw: null, drive: false };
  let driveTold = null; // the mission that has been told its vehicles cannot be driven

  const NO_TARGET = { self: 1, party: 1, foe_adj_all: 1, foe_zone_all: 1 };
  /* Z X C V: Mass, Charge, Space, Time. [cast, the cast with Shift] */
  const CASTS = {
    KeyZ: ['raise', 'blast'],
    KeyX: ['rift', 'shatter'],
    KeyC: ['bore', 'shove'],
    KeyV: ['melt', 'twist'],
  };
  const OTHER_CAST = {
    raise: 'blast',
    blast: 'raise',
    rift: 'shatter',
    shatter: 'rift',
    bore: 'shove',
    shove: 'bore',
    melt: 'twist',
    twist: 'melt',
  };

  const hero = () => {
    const M = Mi();
    return M && M.m ? (M.m.heroes || []).find((h) => h.uid === M.ui.flown) || null : null;
  };
  const isGear = (id) => /^gear~/.test(id);
  /** The kit in key order: trait cards as the pilot holds them, then gear cards. */
  function kit(h) {
    const cards = (h && h.cards) || [];
    return cards.filter((c) => !isGear(c)).concat(cards.filter(isGear));
  }
  const vehicleOf = (m, h) => (h && h.ride != null ? (m.vehicles || []).find((v) => v.uid === h.ride) || null : null);

  /** The target flow of what is armed: 'foe_melee', 'node_r2', 'self', ... ('shape' for a cast). */
  function flowOf(m, h, a) {
    const E = T();
    if (!a || !E) return null;
    try {
      if (a.kind === 'shape') return 'shape';
      if (a.kind === 'face') return ((E.CARD[a.card] || {})[a.face] || {}).tgt || null;
      if (a.kind === 'basic') return (E.BASIC_BY[a.key] || {}).tgt || null;
      if (a.kind === 'gear') return (((E.GEAR_BY[a.gear] || {}).abilities || [])[a.i] || {}).tgt || null;
      if (a.kind === 'vcard') {
        const v = vehicleOf(m, h);
        const def = v && E.VEHICLE_BY[v.type];
        return def ? ((def.cards || [])[a.i] || {}).tgt || null : null;
      }
    } catch (e) {
      /* a card the engine does not know: treated as needing a target */
    }
    return null;
  }
  function needsTarget(m, uid, a) {
    const h = (m.heroes || []).find((x) => x.uid === uid);
    const flow = flowOf(m, h, a);
    return !(flow && NO_TARGET[flow]);
  }

  /**
   * What a click would take, worked out here when lf-play.js is not loaded: the same answer shape as LF.aim.
   * Reach by the flow's name; "foe" and "ally" flows take the unit nearest the cursor.
   */
  function aim(m, uid, a, cursor) {
    const h = (m.heroes || []).find((x) => x.uid === uid);
    if (!h || !h.lf || !a) return null;
    const flow = flowOf(m, h, a) || 'node_r2';
    const SPACE = K('SPACE');
    const site = m.lf.site || {};
    const zoneR = site.fog ? K('FOG_RANGE') : K('RANGE');
    const cx = cursor && typeof cursor.x === 'number' ? cursor.x : h.lf.x;
    const cz = cursor && typeof cursor.z === 'number' ? cursor.z : h.lf.z;
    const out = {
      ok: false,
      target: null,
      x: cx,
      z: cz,
      y: cursor && typeof cursor.y === 'number' ? cursor.y : h.lf.y,
      reach: 0,
      zone: null,
    };
    if (NO_TARGET[flow]) {
      out.ok = true;
      out.x = h.lf.x;
      out.z = h.lf.z;
      out.reach = flow === 'foe_zone_all' ? zoneR : flow === 'foe_adj_all' ? K('AREA') : 0;
      return out;
    }
    let reach = zoneR;
    const mm = /_r(\d)$/.exec(flow);
    if (mm) reach = +mm[1] * SPACE;
    else if (/melee|_adj/.test(flow)) reach = K('MELEE') + (h.lf.r || 0.006);
    else if (flow === 'node_move') reach = SPACE * 1.25;
    else if (flow === 'node_tele') reach = SPACE * 3;
    else if (flow === 'ally_throw') reach = K('MELEE') + (h.lf.r || 0.006);
    out.reach = reach;
    const foe = /^foe/.test(flow);
    const ally = /^ally/.test(flow);
    if (foe || ally || flow === 'foe_or_ally_adj') {
      const pool = [];
      if (foe || flow === 'foe_or_ally_adj')
        (m.enemies || []).forEach(
          (e) => e.lf && e.alive !== false && !(e.states && e.states.Hidden && !e.states.Located) && pool.push(e),
        );
      if (ally || flow === 'foe_or_ally_adj')
        (m.heroes || []).forEach((x) => x.lf && x !== h && !x.downed && pool.push(x));
      let best = null;
      let bd = Infinity;
      for (const u of pool) {
        const d = Math.hypot(u.lf.x - cx, u.lf.z - cz);
        const mine = Math.hypot(u.lf.x - h.lf.x, u.lf.z - h.lf.z) - (/melee|_adj|throw/.test(flow) ? u.lf.r || 0 : 0);
        // nearest the cursor among those in reach; if none is in reach, the nearest the cursor at all
        const score = d + (mine <= reach ? 0 : 10);
        if (score < bd) {
          bd = score;
          best = u;
        }
      }
      if (best) {
        const mine =
          Math.hypot(best.lf.x - h.lf.x, best.lf.z - h.lf.z) - (/melee|_adj|throw/.test(flow) ? best.lf.r || 0 : 0);
        out.target = best.uid;
        out.x = best.lf.x;
        out.z = best.lf.z;
        out.y = best.lf.y;
        out.ok = mine <= reach && Math.hypot(best.lf.x - cx, best.lf.z - cz) <= Math.max(SPACE, reach);
      }
      return out;
    }
    out.ok = !!(cursor && cursor.ok) && Math.hypot(cx - h.lf.x, cz - h.lf.z) <= reach;
    return out;
  }

  /** The sim command for the armed action at the cursor. */
  function commandFor(m, h, a, at, cursor) {
    const p = at && typeof at.x === 'number' ? at : cursor || {};
    const tx = typeof p.x === 'number' ? p.x : h.lf.x;
    const tz = typeof p.z === 'number' ? p.z : h.lf.z;
    const ty = typeof p.y === 'number' ? p.y : h.lf.y;
    const target = at && at.target != null ? at.target : null;
    // the ally the aim chose goes with the command, so the sim plays on the one the ring was drawn on
    const ally = at && at.ally != null ? at.ally : null;
    if (a.kind === 'face') return { t: 'face', uid: h.uid, card: a.card, face: a.face, tx, tz, ty, target, ally };
    if (a.kind === 'basic') return { t: 'basic', uid: h.uid, key: a.key, tx, tz, ty, target, ally };
    if (a.kind === 'gear') return { t: 'gear', uid: h.uid, gear: a.gear, i: a.i | 0, tx, tz, ty, target, ally };
    if (a.kind === 'vcard') return { t: 'vcard', uid: h.uid, i: a.i | 0, tx, tz, ty, target, ally };
    if (a.kind === 'shape') {
      // a cast goes where the cursor is, along the line from the pilot's chest to it
      const cx = cursor && typeof cursor.x === 'number' ? cursor.x : tx;
      const cz = cursor && typeof cursor.z === 'number' ? cursor.z : tz;
      const cy = cursor && typeof cursor.y === 'number' ? cursor.y : ty;
      let dx = cx - h.lf.x;
      let dy = cy - (h.lf.y + K('EYE'));
      let dz = cz - h.lf.z;
      const l = Math.hypot(dx, dy, dz);
      if (l < 1e-6) {
        dx = Math.cos(h.lf.yaw || 0);
        dy = 0;
        dz = Math.sin(h.lf.yaw || 0);
      } else {
        dx /= l;
        dy /= l;
        dz /= l;
      }
      return { t: 'shape', uid: h.uid, cast: a.cast, tx: cx, ty: cy, tz: cz, dx, dy, dz };
    }
    return null;
  }
  const can = (m, cmd) => {
    if (typeof LF.can !== 'function') return null;
    try {
      return LF.can(m, cmd);
    } catch (e) {
      return null;
    }
  };

  /* ───────────────────────────── what the keys do ───────────────────────────── */
  function playNow(a) {
    const M = Mi();
    const h = hero();
    if (!h) return;
    const cmd = commandFor(M.m, h, a, { x: h.lf.x, z: h.lf.z, y: h.lf.y, target: null }, M.ui.cursor);
    if (cmd) M.send(cmd);
    M.disarm();
  }
  function pressCard(i, shift) {
    const M = Mi();
    const h = hero();
    const E = T();
    if (!h || !E) return;
    const id = kit(h)[i];
    if (!id) return;
    const cur = M.ui.armed;
    let a;
    if (isGear(id)) {
      const gear = id.slice(5);
      const same = cur && cur.kind === 'gear' && cur.gear === gear;
      a = {
        kind: 'gear',
        card: id,
        face: null,
        key: i + 1,
        gear,
        i: same ? 1 - (cur.i | 0) : shift ? 1 : 0,
        cast: null,
      };
    } else {
      const same = cur && cur.kind === 'face' && cur.card === id;
      const face = same ? (cur.face === 'P' ? 'E' : 'P') : shift ? 'E' : 'P';
      if (face === 'E' && E.faceAwake && !E.faceAwake(h, id, 'E')) {
        M.note('Not awakened: this card’s Ethereal face needs E 1.');
        if (same || shift) return;
      }
      a = { kind: 'face', card: id, face, key: i + 1, gear: null, i: 0, cast: null };
    }
    if (!needsTarget(M.m, h.uid, a))
      playNow(a); // a face with no target plays on its key
    else M.arm(a);
  }
  function pressVehicleCard(i) {
    const M = Mi();
    const h = hero();
    if (!h || h.ride == null) return M.note('Vehicle cards are played from inside a vehicle.');
    const a = { kind: 'vcard', card: null, face: null, key: null, gear: null, i, cast: null };
    if (!needsTarget(M.m, h.uid, a)) playNow(a);
    else M.arm(a);
    return undefined;
  }
  function wishDir() {
    const f = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0);
    const r = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
    if (!f && !r) return { x: 0, z: 0 };
    const yaw = LF.View ? LF.View.yaw() : 0;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const x = c * f + s * r;
    const z = s * f - c * r;
    const l = Math.hypot(x, z) || 1;
    return { x: x / l, z: z / l };
  }
  function dash() {
    const M = Mi();
    const h = hero();
    if (!h || !h.lf) return;
    let d = wishDir();
    if (!d.x && !d.z) {
      const c = M.ui.cursor;
      const dx = c ? c.x - h.lf.x : 0;
      const dz = c ? c.z - h.lf.z : 0;
      const l = Math.hypot(dx, dz);
      d = l > 1e-4 ? { x: dx / l, z: dz / l } : { x: Math.cos(h.lf.yaw || 0), z: Math.sin(h.lf.yaw || 0) };
    }
    M.send({ t: 'dash', uid: h.uid, x: d.x, z: d.z });
  }
  /** E: Interact with the nearest usable prop, else board the nearest vehicle in reach, else leave the vehicle. */
  function use() {
    const M = Mi();
    const m = M.m;
    const h = hero();
    if (!h || !h.lf) return;
    const interact = { t: 'interact', uid: h.uid };
    const r = can(m, interact);
    if (r && r.ok) return M.send(interact);
    const near = (m.vehicles || [])
      .filter((v) => v.lf && v.uid !== h.ride && (v.hull | 0) > 0)
      .map((v) => ({ v, d: Math.hypot(v.lf.x - h.lf.x, v.lf.z - h.lf.z) }))
      .sort((a, b) => a.d - b.d);
    if (h.ride == null) {
      for (const q of near) {
        const board = { t: 'board', uid: h.uid, vid: q.v.uid };
        const rb = can(m, board);
        if (rb ? rb.ok : q.d <= K('MELEE') + 0.02) return M.send(board);
      }
      if (!r) {
        // no core to ask: a prop within reach is worth trying
        const p = ((m.lf.site || {}).props || []).some(
          (q) => q.kind !== 'burrow' && q.kind !== 'dock' && Math.hypot(q.x - h.lf.x, q.z - h.lf.z) <= 0.06,
        );
        if (p) return M.send(interact);
      }
      // nothing in reach: the nearest vehicle's refusal is the more useful line when one is close
      if (near.length && near[0].d < 0.08) return M.send({ t: 'board', uid: h.uid, vid: near[0].v.uid });
      return M.send(interact);
    }
    return M.send({ t: 'leave', uid: h.uid, vid: h.ride });
  }
  function rally() {
    const M = Mi();
    const h = hero();
    if (!h || !h.lf) return;
    const downed = (M.m.heroes || [])
      .filter((a) => a !== h && a.downed && a.lf)
      .map((a) => ({ a, d: Math.hypot(a.lf.x - h.lf.x, a.lf.z - h.lf.z) }))
      .sort((p, q) => p.d - q.d)[0];
    M.send({ t: 'rally', uid: h.uid, target: downed ? downed.a.uid : null });
  }
  function cyclePick() {
    const M = Mi();
    const h = hero();
    const E = T();
    if (!h || !E || !E.diceSet) return;
    const els = [];
    E.diceSet(h).forEach((k) => k !== 'plain' && !els.includes(k) && els.push(k));
    if (!els.length) return M.note('This pilot has no element die to pick: no card is awakened.');
    // the choice as the pilot holds it; the roll's own answer only when nothing was chosen (it is empty once
    // the pool has no element die left, which must not send the pick back to the first kind)
    const now = (h.rollPick || [])[0] || (E.rollPickNow ? E.rollPickNow(h) : [])[0];
    if (els.length === 1) {
      const name = { M: 'Mass', C: 'Charge', S: 'Space', T: 'Time', O: 'Omni' }[els[0]] || els[0];
      if (now === els[0] || now == null) return M.note('Only one kind of element die to pick: ' + name + '.');
    }
    const el = els[(els.indexOf(now) + 1) % els.length];
    return M.send({ t: 'pick', uid: h.uid, el });
  }
  /** A left click on the land. */
  function click() {
    const M = Mi();
    const m = M.m;
    const h = hero();
    if (!m || !h || !h.lf || M.ui.paused || m.over) return;
    M.refresh();
    const a = M.ui.armed;
    if (a) {
      const cmd = commandFor(m, h, a, M.ui.aim, M.ui.cursor);
      if (!cmd) return;
      const r = can(m, cmd);
      M.send(cmd); // a refused command is still sent: the sim says why
      // a card goes to the track when it is played, so it is no longer armed; a basic action or a cast stays
      if ((a.kind === 'face' || a.kind === 'gear' || a.kind === 'vcard') && (!r || r.ok)) M.disarm();
      return;
    }
    // nothing armed: the basic Strike, but only on a foe in reach that the cursor is on. The sim's aim falls
    // back to the nearest foe in front when the cursor names none, and a click on open land must not spend 2 AP.
    const strike = { kind: 'basic', card: null, face: null, key: 'strike', gear: null, i: 0, cast: null };
    const at = M.aimFor(strike);
    if (!at || !at.ok || at.target == null) return;
    const foe = (m.enemies || []).find((e) => e.uid === at.target);
    const c = M.ui.cursor;
    if (!foe || !foe.lf || !c || !pointerOn(foe, c)) return;
    M.send(commandFor(m, h, strike, at, c));
  }
  /**
   * Is the pointer on this unit? Either the land under the pointer is within half a space of it, or the pointer
   * is on its body as drawn. (The land under a pointer on a foe's head is metres behind the foe: the ray goes on
   * to the ground.)
   */
  function pointerOn(u, c) {
    const r = u.lf.r || 0.008;
    if (c && Math.hypot(u.lf.x - c.x, u.lf.z - c.z) <= r + 0.5 * K('SPACE')) return true;
    if (!LF.View || !mouse.has || !canvas) return false;
    const box = canvas.getBoundingClientRect();
    const tall = u.lf.h || 0.018;
    const a = LF.View.project(u.lf.x, u.lf.y, u.lf.z);
    const b = LF.View.project(u.lf.x, u.lf.y + tall, u.lf.z);
    if (!a || !b || a.behind || b.behind) return false;
    const mx = mouse.x - box.left;
    const my = mouse.y - box.top;
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const len = Math.hypot(vx, vy);
    const t = len > 0 ? Math.max(0, Math.min(1, ((mx - a.x) * vx + (my - a.y) * vy) / (len * len))) : 0;
    // the body's half width on screen, and 12 px of grace
    return Math.hypot(mx - (a.x + vx * t), my - (a.y + vy * t)) <= (len * r) / tall + 12;
  }

  /* ───────────────────────────── listeners ───────────────────────────── */
  /** Keys do nothing while a menu, a dialog or a text field has the keyboard. */
  function blocked(ev) {
    const M = Mi();
    if (!on || !M || !M.m) return true;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return true;
    if (LF.App && LF.App.overlay) return true;
    const el = g.document.activeElement;
    if (el && el !== g.document.body) {
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable) return true;
      if (el.closest && el.closest('[role="dialog"], [role="menu"], [role="listbox"], .lf-veil, [data-lf-modal]'))
        return true;
      // a focused button takes Space and Enter itself
      if ((tag === 'button' || tag === 'a') && (ev.code === 'Space' || ev.code === 'Enter')) return true;
    }
    return false;
  }
  function keydown(ev) {
    if (ev.defaultPrevented) return; // an overlay of the HUD or the shell took it
    if (blocked(ev)) return;
    const M = Mi();
    const code = ev.code || '';
    if (code === 'Escape') {
      ev.preventDefault();
      if (M.ui.paused) return M.pause(false);
      if (M.ui.armed) return M.disarm();
      return M.pause(true);
    }
    if (M.ui.paused) return undefined;
    if (code === 'Tab') {
      ev.preventDefault();
      if (!ev.repeat) M.swap();
      return undefined;
    }
    const game = /^(Key[WASDQERTFBZXCVGH]|Digit[1-9]|Numpad[1-9]|Space|Arrow(Left|Right|Up|Down))$/.test(code);
    if (!game) return undefined;
    ev.preventDefault();
    keys[code] = true;
    if (ev.repeat) return undefined;
    if (M.m.over) return undefined;
    if (code === 'KeyQ') M.ui.focus = true;
    else if (/^(Digit|Numpad)[1-9]$/.test(code)) pressCard(+code.slice(-1) - 1, ev.shiftKey);
    else if (code === 'KeyF') M.flip();
    else if (code === 'Space') dash();
    else if (code === 'KeyE') use();
    else if (code === 'KeyR') rally();
    else if (code === 'KeyT') cyclePick();
    else if (code === 'KeyB') M.basics();
    else if (code === 'KeyG') pressVehicleCard(0);
    else if (code === 'KeyH') pressVehicleCard(1);
    else if (CASTS[code]) {
      const cast = CASTS[code][ev.shiftKey ? 1 : 0];
      const cur = M.ui.armed;
      // the same key again flips to the element's other cast, as a card's key flips its face
      const next = cur && cur.kind === 'shape' && cur.cast === cast && !ev.shiftKey ? OTHER_CAST[cast] : cast;
      M.arm({ kind: 'shape', card: null, face: null, key: code.slice(-1), gear: null, i: 0, cast: next });
    }
    return undefined;
  }
  function keyup(ev) {
    const code = ev.code || '';
    delete keys[code];
    const M = Mi();
    if (code === 'KeyQ' && M && M.ui) M.ui.focus = false;
  }
  function release() {
    for (const k of Object.keys(keys)) delete keys[k];
    drag.on = false;
    const M = Mi();
    if (M && M.ui) M.ui.focus = false;
  }
  function setMouse(ev) {
    mouse.x = ev.clientX;
    mouse.y = ev.clientY;
    mouse.has = true;
  }
  function mousemove(ev) {
    setMouse(ev);
    if (!drag.on) return;
    const dx = ev.clientX - drag.x;
    const dy = ev.clientY - drag.y;
    drag.x = ev.clientX;
    drag.y = ev.clientY;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    if (LF.View && drag.turn && drag.moved > 4) LF.View.turn(-dx * 0.006, dy * 0.004);
  }
  function mousedown(ev) {
    const M = Mi();
    if (!on || !M || !M.m) return;
    setMouse(ev);
    if (g.document.activeElement && g.document.activeElement.blur && g.document.activeElement !== g.document.body)
      g.document.activeElement.blur();
    if (ev.button === 2) {
      drag.on = true;
      drag.turn = true;
      drag.x = ev.clientX;
      drag.y = ev.clientY;
      drag.moved = 0;
      ev.preventDefault();
    } else if (ev.button === 0) {
      ev.preventDefault();
      click();
    }
  }
  /** Is this element part of the mission's own layer (the HUD and this screen's panels), not of a shell dialog? */
  const inMission = (el) => !!(el && el.closest && el.closest('#lf-mission-root'));
  /* A right press on a HUD panel: it cannot turn the camera from there, but a right click still disarms. */
  function mousedownAny(ev) {
    const M = Mi();
    if (!on || !M || !M.m || ev.button !== 2 || ev.target === canvas || !inMission(ev.target)) return;
    drag.on = true;
    drag.turn = false;
    drag.x = ev.clientX;
    drag.y = ev.clientY;
    drag.moved = 0;
  }
  function mouseup(ev) {
    if (ev.button !== 2 || !drag.on) return;
    drag.on = false;
    // a right click that did not drag disarms
    const M = Mi();
    if (drag.moved <= 4 && on && M && M.ui && M.ui.armed && !M.ui.paused) M.disarm();
  }
  function wheel(ev) {
    const M = Mi();
    if (!on || !M || !M.m || !LF.View) return;
    ev.preventDefault();
    const d = ev.deltaMode === 1 ? ev.deltaY * 33 : ev.deltaY;
    LF.View.zoomBy(Math.max(-0.2, Math.min(0.2, d * 0.0009)));
  }
  const menu = (ev) => ev.preventDefault();
  /* the browser's own menu has no place over the HUD either: a right click there is the game's */
  const menuAny = (ev) => {
    if (on && inMission(ev.target)) ev.preventDefault();
  };

  function attach(cv) {
    if (on) detach();
    canvas = cv || g.document.getElementById('lf-canvas');
    if (!canvas) return;
    on = true;
    release();
    last.mx = last.mz = last.yaw = null;
    g.addEventListener('keydown', keydown);
    g.addEventListener('keyup', keyup);
    g.addEventListener('blur', release);
    g.addEventListener('mousemove', mousemove);
    g.addEventListener('mouseup', mouseup);
    g.addEventListener('mousedown', mousedownAny);
    g.addEventListener('contextmenu', menuAny);
    canvas.addEventListener('mousedown', mousedown);
    canvas.addEventListener('contextmenu', menu);
    canvas.addEventListener('wheel', wheel, { passive: false });
  }
  function detach() {
    if (!on) return;
    on = false;
    release();
    g.removeEventListener('keydown', keydown);
    g.removeEventListener('keyup', keyup);
    g.removeEventListener('blur', release);
    g.removeEventListener('mousemove', mousemove);
    g.removeEventListener('mouseup', mouseup);
    g.removeEventListener('mousedown', mousedownAny);
    g.removeEventListener('contextmenu', menuAny);
    if (canvas) {
      canvas.removeEventListener('mousedown', mousedown);
      canvas.removeEventListener('contextmenu', menu);
      canvas.removeEventListener('wheel', wheel);
    }
    canvas = null;
  }

  /** Once a frame: the arrow keys turn the camera; the movement keys and the cursor become commands. */
  function frame(dt) {
    const M = Mi();
    if (!on || !M || !M.m) return;
    const h = hero();
    if (LF.View) {
      const turn = (keys.ArrowLeft ? 1 : 0) - (keys.ArrowRight ? 1 : 0);
      const tilt = (keys.ArrowUp ? 1 : 0) - (keys.ArrowDown ? 1 : 0);
      if (turn || tilt) LF.View.turn(turn * 1.9 * dt, tilt * 0.9 * dt);
    }
    if (!h || !h.lf || M.m.over) return;
    if (last.uid !== h.uid) {
      last.uid = h.uid;
      last.mx = last.mz = last.yaw = null;
    }
    // a 'move' command only when the wish changes (the camera turning under held keys changes it too).
    // A downed pilot is sent none: the sim would refuse each one. A rider steers its vehicle with 'drive'.
    const w = M.ui.paused ? { x: 0, z: 0 } : wishDir();
    const riding = h.ride != null;
    if (last.drive !== riding) {
      last.drive = riding;
      last.mx = last.mz = null;
    }
    if (h.downed) last.mx = last.mz = null;
    else if (
      last.mx == null
        ? w.x || w.z || (!riding && (h.lf.vx || h.lf.vz))
        : Math.abs(w.x - last.mx) > 0.02 || Math.abs(w.z - last.mz) > 0.02
    ) {
      last.mx = w.x;
      last.mz = w.z;
      if (!riding) M.send({ t: 'move', uid: h.uid, x: w.x, z: w.z });
      else if (LF.Vehicles && typeof LF.Vehicles.drive === 'function') {
        // a passenger's first press is sent, so the sim says who drives; letting go is not worth a refusal
        const v = (M.m.vehicles || []).find((q) => q.uid === h.ride);
        if (!v || v.driver == null || v.driver === h.uid || w.x || w.z)
          M.send({ t: 'drive', uid: h.uid, x: w.x, z: w.z });
      } else if (typeof LF.step !== 'function')
        M.send({ t: 'move', uid: h.uid, x: w.x, z: w.z }); // the stand-in drives by the rider's own wish
      else if ((w.x || w.z) && driveTold !== M.m) {
        driveTold = M.m;
        M.note('Pocket vehicles cannot be driven yet: the vehicle rules are not built.');
      }
    }
    // the pilot faces the cursor
    const c = M.ui.cursor;
    if (!M.ui.paused && c && mouse.has && h.ride == null && !h.downed) {
      const dx = c.x - h.lf.x;
      const dz = c.z - h.lf.z;
      if (Math.hypot(dx, dz) > 0.004) {
        const yaw = Math.atan2(dz, dx);
        let d = last.yaw == null ? 9 : (yaw - last.yaw) % TAU;
        if (d > Math.PI) d -= TAU;
        if (d < -Math.PI) d += TAU;
        if (Math.abs(d) > 0.04) {
          last.yaw = yaw;
          M.send({ t: 'look', uid: h.uid, yaw });
        }
      }
    }
  }

  LF.Input = {
    attach,
    detach,
    frame,
    mouse,
    keys,
    aim,
    needsTarget,
    flowOf,
    kit,
    commandFor,
    click,
    release,
    OTHER_CAST,
    CASTS,
  };
})(typeof window !== 'undefined' ? window : global);
