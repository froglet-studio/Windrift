/* ============================================================================
   TUMULT: LANDFALL — lf-screens.js (browser)
   Every screen that is not the mission: title, choose squad, skirmish and Proving Ground set-up, the
   expedition briefing, the Tide Map, the mission briefing, the garage, the reward, the squad (points, kit,
   dice, gear), the haven, the event, the summary, settings and How to play.

   Each is LF.screen(name, { enter(app, params), html(app) -> string, act(app, name, arg), back, resize }).
   Screens read the run only through LF.Run's views and change it only through LF.Run's calls; text from the
   engine arrives already in Landfall's words. String templates, no framework; the one click handler is
   LF.App's (data-act / data-arg).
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
  const R = () => LF.Run;
  const esc = (s) =>
    String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  /* ───────────────────────────── symbols ───────────────────────────── */
  /* The drawn symbols are the tabletop's own (game/tumult-ui-data.js). When that file is missing these few
     plain shapes stand in for the etherions, the action point and the omnicrystal. */
  const OWN = {
    'el.M': 'M2 20 12 4l10 16z',
    'el.C': 'M4 3h16l3 6-11 13L1 9z',
    'el.S': 'M12 1 22 9 12 23 2 9z',
    'el.T': 'M12 1l7 11-7 11-7-11z',
    'el.O': 'M12 1l3 7 8 1-6 5 2 9-7-5-7 5 2-9-6-5 8-1z',
    ap: 'M4 4h16v16H4zM8 8v8h8V8z',
    crystal: 'M12 1 20 9 12 23 4 9zM12 4.5 7.2 9 12 18.6 16.8 9z',
    dot: 'M12 4l8 8-8 8-8-8z',
  };
  function paths(key) {
    const U = g.T && g.T.UI;
    const p = (U && U.ICON_PATHS && U.ICON_PATHS[key]) || OWN[key] || null;
    return p == null ? null : Array.isArray(p) ? p : [p];
  }
  function ic(key, cls) {
    const ps = paths(key) || paths('dot');
    return `<svg class="icn ${cls || ''}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ps.map((d) => `<path fill-rule="evenodd" d="${d}"/>`).join('')}</svg>`;
  }
  const EL_NAME = { M: 'Mass', C: 'Charge', S: 'Space', T: 'Time', O: 'Omni' };
  const elTag = (k, n) => `<span class="el el-${k}">${ic('el.' + k)}<span>${n == null ? '' : n + ' '}${EL_NAME[k] || k}</span></span>`;
  const crystalsTag = (n) => `<span class="cry">${ic('crystal')}<span>${n}</span></span>`;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

  /* ───────────────────────────── shared pieces ───────────────────────────── */
  function page(o) {
    return `<main class="lf-screen${o.wide ? ' wide' : ''}">
      <header class="lf-head">${o.kick ? `<p class="kick">${esc(o.kick)}</p>` : ''}
        <h1 data-focus tabindex="-1">${esc(o.title)}</h1>${o.lede ? `<p class="lede">${o.lede}</p>` : ''}</header>
      ${o.body || ''}
      ${o.foot ? `<footer class="lf-foot"><div class="row">${o.foot}</div></footer>` : ''}
    </main>`;
  }
  const hint = (app, text) => (app.prefs.hints ? `<p class="hint">${text}</p>` : '');
  const btn = (label, act, arg, cls, more) => `<button class="btn ${cls || ''}" data-act="${act}"${arg == null ? '' : ` data-arg="${esc(arg)}"`}${more || ''}>${label}</button>`;
  const toggle = (label, act, arg, on, cls) => btn(label, act, arg, 'chip ' + (cls || ''), ` aria-pressed="${on ? 'true' : 'false'}"`);

  function costHtml(f) {
    const bits = [];
    if (f.ap) bits.push(`<span class="pip pip-ap">${ic('ap')}<span>${f.ap} AP</span></span>`);
    if (f.el) bits.push(elTag(f.elKey, f.el));
    return bits.length ? bits.join('<span class="plus">+</span>') : '<span class="pip">Free</span>';
  }
  function faceHtml(c, f) {
    const kind = c.kind === 'gear' ? 'Gear' : f.ethereal ? 'Ethereal' : 'Physical';
    const away = `Cooldown ${f.cd}${f.dur ? `, in effect ${f.dur} first` : ''}`;
    return `<div class="face ${f.ethereal ? 'face-e' : 'face-p'}${f.awake ? '' : ' asleep'}">
      <div class="face-top"><span class="face-kind">${kind}</span><b class="face-name">${esc(f.n)}</b></div>
      <div class="face-cost">${costHtml(f)}<span class="cd">${away}</span></div>
      <p class="face-txt">${esc(f.txt)}</p>
      ${f.awake ? '' : '<p class="sleep">Asleep. 1 upgrade point on E awakens it; the text is as it reads at E 1.</p>'}
    </div>`;
  }
  /** A card with both faces readable. `extra` is put under the faces (buttons). */
  function cardHtml(c, extra, note) {
    const lv = c.kind === 'trait' ? `<span class="lv">P ${c.p} of ${c.pCap}</span><span class="lv">E ${c.e} of ${c.eCap}</span>` : '<span class="lv">Gear card</span>';
    return `<article class="card">
      <header class="card-head">
        <span class="card-el el el-${c.el}">${ic('el.' + c.el)}<span>${esc(c.elName)}</span></span>
        <h4>${esc(c.name)}</h4>
        <p class="card-meta"><span>${esc(c.clade)}</span>${lv}</p>
      </header>
      ${c.faces.map((f) => faceHtml(c, f)).join('')}
      ${note ? `<p class="card-note">${note}</p>` : ''}
      ${extra ? `<div class="row card-acts">${extra}</div>` : ''}
    </article>`;
  }
  function hpBar(p) {
    const pct = Math.max(0, Math.min(100, Math.round((p.hp / p.maxHp) * 100)));
    return `<div class="hp" role="img" aria-label="Vitality ${p.hp} of ${p.maxHp}"><div class="hp-fill" style="width:${pct}%"></div></div>
      <p class="hp-n">${p.downed ? 'Down. ' : ''}Vitality ${p.hp} of ${p.maxHp}</p>`;
  }
  function diceHtml(d) {
    return `<div class="dice">
      <p>Fifteen dice. Each beat ${d.roll} are rolled from the pool: 3 plain, and 1 element die of an element you pick.</p>
      <ul class="plain">${d.kinds
        .map(
          (k) =>
            `<li><b>${k.n} × ${esc(k.name)}</b> (d${k.sides}): ${k.faces
              .map((f) => (f.f === 'AP' ? `<span class="pip pip-ap">${ic('ap')}<span>${f.n} AP</span></span>` : elTag(f.f, f.n)))
              .join(' ')}</li>`,
        )
        .join('')}</ul>
      <p>${d.elements.length ? 'Element dice it carries: ' + d.elements.map((k) => elTag(k)).join(' ') : 'No element dice yet: awaken a card to gain one.'}</p>
    </div>`;
  }
  /** The squad as a side panel: vitality, points, gear, omnicrystals, the Lifeline. */
  function squadPanel(app, withButton) {
    const run = app.run;
    const ps = R().squad(run);
    return `<section class="panel squad-panel"><h2>Squad</h2>
      <p class="purse">${crystalsTag(R().crystals(run))} omnicrystals · Lifeline: ${run.lifeline > 0 ? 'unspent' : 'spent'}</p>
      ${ps
        .map(
          (p) => `<div class="mate">
          <div class="tile-top">${face(p.id, 'face face-s')}<h3>${esc(p.name)} <span class="sub">${esc(p.title)}</span></h3></div>
          ${hpBar(p)}
          <p class="mate-line">${p.up ? `<b class="todo">${plural(p.up, 'upgrade point')} to spend</b>` : 'No upgrade points to spend'} · ${p.cards.length} cards${p.reserve.length ? ', ' + p.reserve.length + ' in reserve' : ''}</p>
          <p class="mate-line">Gear: ${p.gear.length ? p.gear.map((x) => esc(x.name)).join(', ') : 'none'}</p>
        </div>`,
        )
        .join('')}
      ${withButton ? `<div class="row">${btn('Squad: points, kit, dice', 'pilots')}</div>` : ''}
    </section>`;
  }
  /** The body of a mission briefing (also used by the stand-in mission screen). */
  function briefingBody(app, b) {
    const pl = b.place;
    const place = `<section class="panel"><h2>The place</h2>
      <p><b>${esc(pl.name)}</b>${pl.blurb ? '. ' + esc(pl.blurb) : ''}</p>
      <ul class="plain">
        <li><b>${esc(pl.gravityName)}, ${pl.g} g.</b> ${esc(pl.gravityText || 'Nothing changes.')}</li>
        <li><b>${esc(pl.weatherName)}.</b> ${esc(pl.weatherText || 'Nothing changes.')} ${esc(pl.windText)}</li>
      </ul></section>`;
    const goal = `<section class="panel"><h2>Objective</h2>
      <p class="goal">${esc(b.objective)}</p>
      ${b.clock ? `<p><b>${esc(b.clock.label)}: ${b.clock.value}.</b> One beat is one tick of this clock.</p>` : b.proving ? '' : '<p>No clock.</p>'}
      ${
        b.bonus.length
          ? `<h3>Bonus goals</h3><ul class="plain">${b.bonus.map((x) => `<li>${esc(x.text)} <span class="sub">(+1 upgrade point, +2 omnicrystals)</span></li>`).join('')}</ul>`
          : ''
      }</section>`;
    const foes = `<section class="panel"><h2>Foes</h2>
      <ul class="plain foes">${b.foes.map((f) => `<li>${foeArt(f.type)}<b>${f.n} × ${esc(f.name)}</b> <span class="sub">vitality ${f.hp}${f.elite ? ', elite' : ''}${f.boss ? ', the Heart' : ''}</span></li>`).join('')}</ul>
      ${b.spawns.map((s) => `<p>${esc(s.text)}</p>`).join('')}
      ${b.scale.foeHp !== 100 ? `<p class="sub">Scaled for a squad of ${R().squad(app.run).length}: foe vitality at ${b.scale.foeHp}%.</p>` : ''}
    </section>`;
    const veh = b.vehicles
      ? `<section class="panel"><h2>Vehicles</h2><ul class="plain">${b.vehicles.map((v) => `<li><b>${esc(v.pilot)}</b> brings a ${esc(v.name)}${v.usable === false ? ' <span class="flag-inline">Nowhere on this site for it to stand: it is left behind.</span>' : ''}</li>`).join('')}</ul></section>`
      : b.park
        ? `<section class="panel"><h2>Vehicles</h2><p>Parked where you arrive, for anyone to board: ${b.park.map((v) => esc(v.name)).join(', ')}.</p></section>`
        : '';
    return `<div class="cols">${goal}${place}${foes}${veh}</div>`;
  }
  /* a pilot's painted face, or nothing (the name carries on alone); a foe kind's painting likewise */
  function face(id, cls) {
    const src = LF.art && LF.art.pilot(id);
    return src ? `<img class="${cls || 'face'}" src="${src}" alt="" width="64" height="64" loading="lazy" onerror="this.remove()">` : '';
  }
  function foeArt(type) {
    const src = LF.art && LF.art.foe(type);
    return src ? `<img class="foe-art" src="${src}" alt="" width="56" height="56" loading="lazy" onerror="this.remove()">` : '';
  }
  function pilotTile(p, opts) {
    return `<article class="tile${opts.on ? ' on' : ''}${opts.view ? ' viewing' : ''}">
      <div class="tile-top">${face(p.id, 'face')}<h3>${esc(p.name)} <span class="sub">${esc(p.title)}</span></h3></div>
      <p class="tile-role">${esc(p.role)} · ${p.clades.map(esc).join(', ')}</p>
      <p class="tile-line">${esc(p.line)}</p>
      <p class="tile-line">Vitality ${p.maxHp} · element dice ${p.dice.elements.map((k) => elTag(k)).join(' ')}</p>
      <div class="row">${opts.buttons}</div>
    </article>`;
  }
  /** Start something new; if an expedition is saved and this would replace it, ask first. */
  function confirmNew(app, replaces, go) {
    if (!replaces || !app.hasSave()) return go();
    app.open({
      title: 'Replace the saved expedition?',
      html: `<p>An expedition is saved. Starting a new one replaces it.</p>
        <div class="row">${btn('Start the new one', 'app.overlay', 'yes', 'btn-primary')}${btn('Keep the saved one', 'app.close')}</div>`,
      acts: { yes: go },
    });
    return false;
  }
  function togglePick(list, id, max) {
    const i = list.indexOf(id);
    if (i >= 0) {
      if (list.length === 1) return { ok: false, why: 'A squad needs at least one pilot.' };
      list.splice(i, 1);
      return { ok: true };
    }
    if (list.length >= max) return { ok: false, why: 'A squad is 1 to 3 pilots. Remove one first.' };
    list.push(id);
    return { ok: true };
  }
  let PRE = null; // the six pre-made pilots as views; they never change
  const pre = () => PRE || (PRE = R().prebuilts());

  /* ───────────────────────────── title ───────────────────────────── */
  LF.screen('title', {
    html(app) {
      const saved = app.hasSave();
      return `<main class="lf-screen lf-title">
        <header class="lf-brand">
          <p class="kick">An expedition on living land</p>
          <h1 data-focus tabindex="-1"><span class="brand-a">Tumult</span><span class="brand-b">Landfall</span></h1>
          <p class="lede">Lead a squad of pilots across land that you and your foes reshape. Roll your dice, play your cards and get clear before the downbeat lands.</p>
        </header>
        <nav class="menu" aria-label="Main menu">
          ${saved ? btn('Continue the expedition', 'continue', null, 'btn-primary btn-big') : ''}
          ${btn('Play now', 'playnow', null, saved ? 'btn-big' : 'btn-primary btn-big')}
          ${btn('Choose squad', 'squad', null, 'btn-big')}
          ${btn('Skirmish', 'skirmish', null, 'btn-big')}
          ${btn('Proving Ground', 'proving', null, 'btn-big')}
          ${btn('How to play', 'howto', null, 'btn-big')}
          ${btn('Settings', 'settings', null, 'btn-big')}
        </nav>
        <ul class="plain menu-notes">
          <li><b>Play now</b> sets out with ${pre()
            .filter((p) => p.playNow)
            .map((p) => esc(p.name))
            .join(' and ')} on the full route in a Steady wind.</li>
          <li><b>Skirmish</b> is one mission of any kind. <b>Proving Ground</b> has no clock: walk, drive and dig.</li>
          ${app.store.ok ? '' : '<li>This browser refused storage, so nothing is kept after the page closes.</li>'}
        </ul>
      </main>`;
    },
    act(app, name) {
      if (name === 'continue') return app.resume();
      if (name === 'playnow') return confirmNew(app, true, () => app.begin(R().start({ squad: 'playnow', seed: app.newSeed() }), 'expedition'));
      if (name === 'squad') return app.go('squad');
      if (name === 'skirmish') return app.go('skirmish', { mode: 'skirmish' });
      if (name === 'proving') return app.go('skirmish', { mode: 'proving' });
      if (name === 'howto') return app.go('howto', { back: 'title' });
      if (name === 'settings') return app.go('settings', { back: 'title' });
      return undefined;
    },
  });

  /* ───────────────────────────── choose squad ───────────────────────────── */
  LF.screen('squad', {
    back: { act: 'app.title' },
    // on a narrow screen the kit is below the pilots: bring it into view when one is asked for
    after(app, root) {
      const ui = app.ui.squad;
      if (!ui || !ui.show) return;
      ui.show = false;
      const kit = root.querySelector('.kit');
      if (kit && g.requestAnimationFrame) g.requestAnimationFrame(() => kit.scrollIntoView({ block: 'nearest' }));
    },
    enter(app) {
      app.ui.squad = app.ui.squad || { picks: R().PLAY_NOW.slice(), view: R().PLAY_NOW[0], route: 'full', tide: 'rising' };
    },
    html(app) {
      const ui = app.ui.squad;
      const all = pre();
      const viewed = all.find((p) => p.id === ui.view) || all[0];
      const tiles = all
        .map((p) => {
          const on = ui.picks.includes(p.id);
          return pilotTile(p, {
            on,
            view: p.id === viewed.id,
            buttons: toggle(on ? 'In the squad' : 'Add to the squad', 'pick', p.id, on) + btn('Read the kit', 'view', p.id, 'btn-small'),
          });
        })
        .join('');
      const names = ui.picks.map((id) => all.find((p) => p.id === id).name);
      return page({
        wide: true,
        kick: 'New expedition',
        title: 'Choose your squad',
        lede: 'One to three of the six pilots. You fly one; the others are flown for you, and Tab swaps seats. Missions scale to the squad.',
        body: `<div class="split">
          <section class="panel"><h2>Pilots</h2><div class="tiles">${tiles}</div></section>
          <section class="panel kit" aria-live="polite"><h2>${esc(viewed.name)}: the kit</h2>
            <p class="sub">${esc(viewed.blurb)}</p>
            <div class="cards">${viewed.cards.map((c) => cardHtml(c)).join('')}</div>
            <h3>Dice</h3>${diceHtml(viewed.dice)}
            ${viewed.instincts.length ? `<h3>Instincts</h3><ul class="plain">${viewed.instincts.map((x) => `<li><b>${esc(x.name)}</b> (${esc(x.clade)}): ${esc(x.txt)}</li>`).join('')}</ul>` : ''}
          </section>
        </div>
        <section class="panel"><h2>The route</h2>
          <div class="opts">
            <div class="opt"><h3>Length</h3><div class="row">${toggle('Full: 7 stops', 'route', 'full', ui.route === 'full')}${toggle('Short: 5 stops', 'route', 'short', ui.route === 'short')}</div>
              <p class="sub">Both end at the Heart, and both pass a Crossing.</p></div>
            <div class="opt"><h3>Wind</h3><div class="row">${toggle('Steady wind', 'tide', 'rising', ui.tide === 'rising')}${toggle('Gale', 'tide', 'flood', ui.tide === 'flood')}</div>
              <p class="sub">${ui.tide === 'flood' ? 'Gale: from tier 2 every objective needs 1 more, every clock but a hold’s starts 1 beat shorter, swarms grow, and elites bring 1 more escort.' : 'Steady wind: Tumult as it blows. The missions are as written.'}</p></div>
          </div></section>`,
        foot: `<p class="foot-note">Squad: ${names.map(esc).join(', ')}</p>${btn('Set out', 'start', null, 'btn-primary')}${btn('Back', 'app.title')}`,
      });
    },
    act(app, name, arg) {
      const ui = app.ui.squad;
      if (name === 'pick') return togglePick(ui.picks, arg, 3);
      if (name === 'view') return (ui.show = true), void (ui.view = arg);
      if (name === 'route') return void (ui.route = arg);
      if (name === 'tide') return void (ui.tide = arg);
      if (name === 'start')
        return confirmNew(app, true, () => app.begin(R().start({ squad: ui.picks.slice(), seed: app.newSeed(), route: ui.route, tide: ui.tide }), 'expedition'));
      return undefined;
    },
  });

  /* ───────────────────────────── skirmish and the Proving Ground ───────────────────────────── */
  LF.screen('skirmish', {
    back: { act: 'app.title' },
    enter(app, params) {
      const ui = (app.ui.skirmish = app.ui.skirmish || { archetype: 'swarm', tier: 1, picks: R().PLAY_NOW.slice() });
      ui.mode = params.mode || ui.mode || 'skirmish';
    },
    html(app) {
      const ui = app.ui.skirmish;
      const proving = ui.mode === 'proving';
      const all = pre();
      const tiles = all
        .map((p) => {
          const on = ui.picks.includes(p.id);
          return pilotTile(p, { on, buttons: toggle(on ? 'In the squad' : 'Add to the squad', 'pick', p.id, on) });
        })
        .join('');
      const kinds = R()
        .ARCHETYPES.map((a) => {
          const s = R().STOPS[a];
          return `<div class="kind${ui.archetype === a ? ' on' : ''}">${toggle(ic('node.' + a) + '<span>' + esc(s.word) + '</span>', 'arch', a, ui.archetype === a, 'chip-wide')}<p class="sub">${esc(s.line)}</p></div>`;
        })
        .join('');
      const body = proving
        ? `<section class="panel"><h2>What is here</h2>
            <ul class="plain"><li>Open ground, reeds and a channel of deep water, on one big site.</li>
            <li>All five pocket vehicles parked where you arrive: Skiff, Wing, Crawler, Diver, Runner.</li>
            <li>Three training foes at tier 1: a Biter, a Stinger and a Brute.</li>
            <li>The Shaper and your whole kit. No clock, no objective, no reward.</li></ul></section>`
        : `<section class="panel"><h2>Mission</h2><div class="kinds">${kinds}</div>
            <h3>Tier</h3><div class="row">${[1, 2, 3].map((t) => toggle('Tier ' + t, 'tier', t, ui.tier === t)).join('')}</div>
            <p class="sub">The squad is given the kit it would have by that tier: 6 upgrade points a tier, gear from tier 2, a seventh card at tier 3.</p></section>`;
      return page({
        wide: true,
        kick: proving ? 'No clock' : 'One mission',
        title: proving ? 'Proving Ground' : 'Skirmish',
        lede: proving ? 'A free-roam site for learning to walk, drive, dig and fight.' : 'Any of the nine missions, at any tier, scaled for the squad you pick.',
        body: `${body}<section class="panel"><h2>Squad</h2><div class="tiles">${tiles}</div></section>`,
        foot: `${btn('To the briefing', 'start', null, 'btn-primary')}${btn('Back', 'app.title')}`,
      });
    },
    act(app, name, arg) {
      const ui = app.ui.skirmish;
      if (name === 'pick') return togglePick(ui.picks, arg, 3);
      if (name === 'arch') return void (ui.archetype = arg);
      if (name === 'tier') return void (ui.tier = +arg);
      if (name === 'start') {
        const made = ui.mode === 'proving' ? R().proving(ui.picks.slice(), app.newSeed()) : R().skirmish(ui.archetype, ui.tier, ui.picks.slice(), app.newSeed());
        return app.begin(made.run, 'briefing');
      }
      return undefined;
    },
  });

  /* ───────────────────────────── the expedition briefing ───────────────────────────── */
  LF.screen('expedition', {
    back: { act: 'map' },
    html(app) {
      const ex = R().expedition(app.run);
      const ps = R().squad(app.run);
      const p = ex.passage;
      return page({
        kick: ex.patron,
        title: ex.threat,
        lede: esc(ex.brief),
        body: `<div class="cols">
          <section class="panel"><h2>What waits</h2><p>${esc(ex.threatLook)}</p><p>At the end of the route: <b>${esc(ex.heart)}</b>.</p>
            <p class="sub">${ex.route === 'short' ? 'Short route' : 'Full route'}, ${ex.stops} stops. ${esc(ex.tideName)}.</p></section>
          <section class="panel"><h2>The legs</h2><ol class="legs">${ex.legs.map((l) => `<li><b>${esc(l.name)}</b> <span class="sub">by ${esc(l.ground)}, tier ${l.tier}</span></li>`).join('')}</ol></section>
          <section class="panel"><h2>The squad</h2><ul class="plain">${ps.map((x) => `<li><b>${esc(x.name)}</b>, ${esc(x.title)} <span class="sub">${x.clades.map(esc).join(', ')}</span></li>`).join('')}</ul>
            <p>${crystalsTag(R().crystals(app.run))} omnicrystals. One Lifeline: the first mission lost with a pilot still standing is carried.</p></section>
        </div>
        ${
          p
            ? `<section class="panel log"><h2>${esc(p.title)}</h2>${p.lines
                .map((l) => (l.who === 'terminal' ? `<p class="terminal"><span class="who">Terminal</span> ${esc(l.text)}</p>` : `<p class="voice">${esc(l.text)}</p>`))
                .join('')}</section>`
            : ''
        }`,
        foot: btn(R().phase(app.run) === 'map' ? 'Open the Tide Map' : 'Back', 'map', null, 'btn-primary'),
      });
    },
    act(app, name) {
      if (name === 'map') return app.advance();
      return undefined;
    },
  });

  /* ───────────────────────────── the Tide Map ───────────────────────────── */
  function mapLayout(mp) {
    const vertical = (g.innerWidth || 1024) < 720;
    const rows = mp.rows.length;
    const pos = {};
    let W, H;
    if (vertical) {
      W = 320; // a gutter on the left for the tier of each leg
      const step = 86;
      H = rows * step + 22;
      mp.rows.forEach((row, r) => row.forEach((n) => (pos[n.id] = { x: 74 + n.col * 98, y: 36 + r * step })));
    } else {
      W = 640;
      H = 336;
      const step = (W - 110) / Math.max(1, rows - 1);
      mp.rows.forEach((row, r) => row.forEach((n) => (pos[n.id] = { x: 55 + r * step, y: 58 + n.col * 100 })));
    }
    return { vertical, W, H, pos };
  }
  const plate = (x, y, s, c) => {
    // a square with two cut corners, as every panel of the game has
    const h = s / 2;
    return `${x - h + c},${y - h} ${x + h},${y - h} ${x + h},${y + h - c} ${x + h - c},${y + h} ${x - h},${y + h} ${x - h},${y - h + c}`;
  };
  function mapSvg(mp, sel) {
    const L = mapLayout(mp);
    const out = [];
    // the legs, as bands behind the stops
    mp.legs.forEach((leg, i) => {
      const a = L.pos[mp.rows[leg.from][0].id];
      const b = L.pos[mp.rows[leg.to][0].id];
      const pad = 44;
      if (L.vertical) {
        const top = a.y - 34;
        const tall = b.y - a.y + 82;
        out.push(`<rect class="leg leg-${i % 2}" x="2" y="${top}" width="${L.W - 4}" height="${tall}"/><text class="leg-t" transform="translate(17 ${top + tall / 2}) rotate(-90)" text-anchor="middle">Tier ${leg.tier}</text>`);
      }
      else
        out.push(`<rect class="leg leg-${i % 2}" x="${a.x - pad + 2}" y="2" width="${b.x - a.x + 2 * pad - 4}" height="${L.H - 4}"/><text class="leg-t" x="${a.x - pad + 10}" y="18">Tier ${leg.tier}</text>`);
    });
    mp.links.forEach((l) => {
      const a = L.pos[l.from];
      const b = L.pos[l.to];
      out.push(`<line class="link${l.walked ? ' walked' : l.live ? ' live' : ' dead'}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`);
    });
    mp.rows.forEach((row) =>
      row.forEach((n) => {
        const p = L.pos[n.id];
        const state = n.current ? 'current' : n.done ? 'done' : n.open ? 'open' : n.reachable ? 'ahead' : 'lost';
        const ps = paths('node.' + n.type) || paths('dot');
        out.push(`<g class="stop stop-${state}${sel === n.id ? ' sel' : ''}">
          ${sel === n.id ? `<polygon class="sel-ring" points="${plate(p.x, p.y, 56, 9)}"/>` : ''}
          <polygon class="plate" points="${plate(p.x, p.y, 46, 8)}"/>
          <g transform="translate(${p.x - 12},${p.y - 12})">${ps.map((d) => `<path class="glyph" fill-rule="evenodd" d="${d}"/>`).join('')}</g>
          ${n.done ? `<path class="tick" d="M${p.x + 9} ${p.y - 25}l5 5 9-10 3 3-12 13-8-8z"/>` : ''}
          ${n.current ? `<path class="here" d="M${p.x - 9} ${p.y - 38}h18l-9 11z"/>` : ''}
          <text class="word" x="${p.x}" y="${p.y + 41}" text-anchor="middle">${esc(n.word)}</text>
        </g>`);
      }),
    );
    // real buttons over the stops that can be chosen, so the keyboard and a finger reach them
    const hits = mp.rows
      .flat()
      .filter((n) => n.open)
      .map((n) => {
        const p = L.pos[n.id];
        const st = `left:${(((p.x - 32) / L.W) * 100).toFixed(2)}%;top:${(((p.y - 32) / L.H) * 100).toFixed(2)}%;width:${((64 / L.W) * 100).toFixed(2)}%;height:${((78 / L.H) * 100).toFixed(2)}%`;
        return `<button class="stop-hit" style="${st}" data-act="sel" data-arg="${n.id}" aria-pressed="${sel === n.id}" aria-label="${esc(n.word)}, tier ${n.tier}${n.place ? ', ' + esc(n.place) : ''}"></button>`;
      })
      .join('');
    return `<div class="map-wrap${L.vertical ? ' vertical' : ''}" style="max-width:${L.vertical ? 420 : 1000}px">
      <svg class="map" viewBox="0 0 ${L.W} ${L.H}" role="img" aria-label="The Tide Map: ${mp.rows.length} rows of stops, from where the squad set down to the Heart">${out.join('')}</svg>${hits}</div>`;
  }
  function previewPanel(app, pv) {
    if (!pv) return '<section class="panel preview"><h2>No stop selected</h2><p>Pick one of the bright stops.</p></section>';
    if (pv.kind !== 'mission')
      return `<section class="panel preview"><h2>${ic('node.' + pv.type)} ${esc(pv.word)}</h2><p>${esc(pv.line)}</p>
        <div class="row">${btn('Set course', 'course', null, 'btn-primary')}</div></section>`;
    return `<section class="panel preview"><p class="kick">${esc(pv.word)} · tier ${pv.tier}${pv.becameElite ? ' · the run owes an Elite' : ''}</p>
      <h2>${ic('node.' + pv.type)} ${esc(pv.title)}</h2>
      <p class="goal">${esc(pv.objective)}</p>
      <ul class="plain">
        ${pv.clock ? `<li>${esc(pv.clock.label)}: <b>${pv.clock.value}</b></li>` : '<li>No clock</li>'}
        <li>${esc(pv.place.name)}: ${esc(pv.place.gravityName.toLowerCase())} (${pv.place.g} g), ${esc(pv.place.weatherName.toLowerCase())}</li>
        <li>Foes: ${pv.foes.map((f) => `${f.n} × ${esc(f.name)}`).join(', ')}</li>
        <li>Bonus: ${pv.bonus.map((x) => esc(x.text)).join('; ')}</li>
      </ul>
      <div class="row">${btn('Set course', 'course', null, 'btn-primary')}</div></section>`;
  }
  LF.screen('map', {
    resize: true,
    enter(app) {
      const mp = R().map(app.run);
      app.ui.map = { sel: mp.open.length ? mp.open[0] : null };
    },
    html(app) {
      const run = app.run;
      const mp = R().map(run);
      const ui = app.ui.map;
      if (ui.sel != null && !mp.open.includes(ui.sel)) ui.sel = mp.open.length ? mp.open[0] : null;
      const pv = ui.sel != null ? R().preview(run, ui.sel) : null;
      const ex = R().expedition(run);
      const kinds = [];
      mp.rows.flat().forEach((n) => !kinds.includes(n.type) && kinds.push(n.type));
      const lanes = R().lanes();
      const vertical = (g.innerWidth || 1024) < 720;
      const legend = `<section class="panel legend"><h2>Legend</h2>
        <ul class="plain legend-kinds">${kinds.map((k) => `<li>${ic('node.' + k)}<span><b>${esc(R().STOPS[k].word)}</b> ${esc(R().STOPS[k].line)}</span></li>`).join('')}</ul>
        <ul class="plain">
          <li><b>Bright frame:</b> can be chosen now. <b>Gold brackets:</b> selected. <b>Tick:</b> done. <b>Pennant:</b> the squad is here. <b>Faded:</b> no longer reachable.</li>
          <li><b>Lanes are gravity.</b> ${vertical ? 'Left' : 'Top'}: heavy, ${lanes[0].min} to ${lanes[0].max} g. Middle: ${lanes[1].min} to ${lanes[1].max} g. ${vertical ? 'Right' : 'Bottom'}: light, ${lanes[2].min} to ${lanes[2].max} g.</li>
          <li><b>Legs:</b> ${ex.legs.map((l) => `tier ${l.tier} ${esc(l.name)} (${esc(l.ground)})`).join('; ')}.</li>
        </ul></section>`;
      const flags = (mp.nextElite ? '<p class="flag">Word has travelled: the next ordinary mission stop is guarded by an Elite.</p>' : '') + (mp.skipNext ? '<p class="flag">A shortcut: after this stop the squad jumps a row.</p>' : '');
      return page({
        wide: true,
        kick: `${ex.patron} · ${ex.tideName} · ${ex.route === 'short' ? 'short route' : 'full route'}`,
        title: 'The Tide Map',
        lede: `The route to ${esc(String(ex.threat).replace(/^The /, 'the '))}. ${vertical ? 'The squad travels down the page.' : 'The squad travels left to right.'}`,
        body: `${hint(app, 'Pick a bright stop to read what it holds, then set course. Nothing is chosen until you do.')}${flags}
          <div class="map-grid">
            <div><section class="panel map-panel"><h2 class="sr">Route</h2>${mapSvg(mp, ui.sel)}</section>${legend}</div>
            <div class="side">${previewPanel(app, pv)}${squadPanel(app, true)}</div>
          </div>`,
        foot: `${btn('The expedition', 'expedition')}${btn('How to play', 'howto')}${btn('Settings', 'settings')}${btn('Save and leave', 'leave', null, 'btn-ghost')}`,
      });
    },
    act(app, name, arg) {
      const ui = app.ui.map;
      if (name === 'sel') return void (ui.sel = +arg);
      if (name === 'course') {
        if (ui.sel == null) return { ok: false, why: 'Pick a stop first.' };
        const r = R().choose(app.run, ui.sel);
        if (!r.ok) return r;
        return app.advance();
      }
      if (name === 'pilots') return app.go('pilots', { back: 'map' });
      if (name === 'expedition') return app.go('expedition', { back: 'map' });
      if (name === 'howto') return app.go('howto', { back: 'map' });
      if (name === 'settings') return app.go('settings', { back: 'map' });
      if (name === 'leave') {
        app.save();
        app.run = null;
        return app.go('title');
      }
      return undefined;
    },
  });

  /* ───────────────────────────── the mission briefing ───────────────────────────── */
  LF.screen('briefing', {
    html(app) {
      const b = R().briefing(app.run);
      if (!b) return page({ title: 'No mission chosen', body: '', foot: btn('Back', 'app.title') });
      const lone = R().mode(app.run) !== 'run';
      return page({
        wide: true,
        kick: `${b.word} · tier ${b.tier}${lone ? (b.proving ? '' : ' · skirmish') : ''}`,
        title: b.title,
        lede: esc(b.blurb),
        body: `${hint(app, 'One beat is ' + app.prefs.tempo + ' seconds (Settings). Hold Q for Focus when you need time to read the kit.')}${briefingBody(app, b)}`,
        foot: `${btn(b.proving ? 'Enter the Proving Ground' : 'Begin mission', 'begin', null, 'btn-primary')}${b.canGarage ? btn('Change vehicles', 'garage') : ''}${btn('Squad: points, kit, dice', 'pilots')}${
          lone ? btn('Leave to the title', 'leave', null, 'btn-ghost') : btn('Save and leave', 'leave', null, 'btn-ghost')
        }`,
      });
    },
    act(app, name) {
      if (name === 'begin') return app.startMission();
      if (name === 'garage') {
        const r = R().backToGarage(app.run);
        return r.ok ? app.advance() : r;
      }
      if (name === 'pilots') return app.go('pilots', { back: 'briefing' });
      if (name === 'leave') {
        app.save();
        app.run = null;
        return app.go('title');
      }
      return undefined;
    },
  });

  /* ───────────────────────────── the garage ───────────────────────────── */
  LF.screen('garage', {
    html(app) {
      const gr = R().garage(app.run);
      if (!gr) return page({ title: 'No garage', body: '', foot: btn('Back', 'app.title') });
      const vehicles = gr.vehicles
        .map(
          (v) => `<article class="card veh${v.usable ? '' : ' unusable'}">
          <header class="card-head"><h4>${esc(v.name)}</h4>
            <p class="card-meta"><span>${plural(v.seats, 'seat')}</span><span>speed ${v.speed}</span><span>hull ${v.hull}</span></p></header>
          <p>${esc(v.blurb)}</p>
          <p><b>Crosses:</b> ${v.ground.map(esc).join(', ').toLowerCase()}. ${esc(v.rider)}</p>
          ${v.usable ? '' : '<p class="flag">Nowhere on this site for it to stand: it would be left behind.</p>'}
          <ul class="plain">${v.cards.map((c) => `<li><b>${esc(c.n)}</b> (${c.ap} AP, ${c.seat === 'driver' ? 'driver only' : 'any seat'}): ${esc(c.txt)}</li>`).join('')}</ul>
        </article>`,
        )
        .join('');
      const picks = gr.pilots
        .map(
          (p) => `<div class="pick"><h3>${esc(p.name)}</h3>
          <div class="row">${gr.vehicles.map((v) => toggle(esc(v.name), 'veh', p.i + ':' + v.id, p.vehicle === v.id)).join('')}</div>
          <p class="sub">${p.vehicle === p.suggested ? 'The site’s suggestion.' : 'Your pick. The site suggests the ' + esc(gr.vehicles.find((v) => v.id === p.suggested).name) + '.'}</p></div>`,
        )
        .join('');
      return page({
        wide: true,
        kick: 'The Crossing · tier ' + gr.tier,
        title: 'The garage',
        lede: `<b>${esc(gr.name)}.</b> ${esc(gr.blurb)} Too wide to walk in time: each pilot brings one pocket vehicle.`,
        body: `${hint(app, 'Boarding, leaving and each beat of driving cost 1 AP. Every space can still be reached on foot.')}
          <section class="panel"><h2>The ground</h2><ul class="plain ground">${gr.ground
            .filter((x) => x.n)
            .map((x) => `<li><b>${esc(x.name)}:</b> ${plural(x.n, 'space')}. ${esc(x.text)}</li>`)
            .join('')}</ul></section>
          <section class="panel"><h2>Who brings what</h2>${picks}</section>
          <section class="panel"><h2>The five vehicles</h2><div class="cards">${vehicles}</div></section>`,
        foot: btn('Set out', 'setout', null, 'btn-primary'),
      });
    },
    act(app, name, arg) {
      if (name === 'veh') {
        const [i, id] = arg.split(':');
        return R().pickVehicle(app.run, +i, id);
      }
      if (name === 'setout') {
        const r = R().setOut(app.run);
        return r.ok ? app.advance() : r;
      }
      return undefined;
    },
  });

  /* ───────────────────────────── the reward ───────────────────────────── */
  LF.screen('reward', {
    enter(app) {
      app.ui.reward = { swap: null };
    },
    html(app) {
      const rw = R().reward(app.run);
      if (!rw) return page({ title: 'No reward', body: '', foot: btn('Onward', 'onward', null, 'btn-primary') });
      const ui = app.ui.reward;
      const head = rw.lifeline
        ? `<section class="panel"><h2>The Lifeline</h2><p>The mission was lost with a pilot still standing. The Lifeline carried the squad out: every pilot is back on their feet at half vitality. It pays nothing, and it is spent. A second loss ends the expedition.</p></section>`
        : `<section class="panel"><h2>Paid</h2>
            <ul class="plain paid">
              <li><b>${plural(rw.up, 'upgrade point')}</b> to every pilot</li>
              <li>${crystalsTag(rw.crystals)} <b>omnicrystals</b> to the squad</li>
              <li>Won in <b>${plural(rw.beats, 'beat')}</b>, ${plural(rw.kills, 'foe')} destroyed</li>
            </ul>
            <h3>Bonus goals</h3><ul class="plain">${rw.bonus.map((b) => `<li class="${b.achieved ? 'met' : 'unmet'}"><b>${b.achieved ? 'Met' : 'Not met'}:</b> ${esc(b.text)}</li>`).join('')}</ul>
          </section>`;
      const offers = rw.pilots
        .map((p) => {
          if (!p.offers.length) return '';
          if (p.picked) return `<section class="panel"><h2>${esc(p.name)}</h2><p>Settled.</p></section>`;
          const swap = ui.swap && ui.swap.i === p.i ? ui.swap : null;
          const cards = p.offers
            .map((c) => {
              let acts;
              if (swap && swap.card === c.id) {
                const kit = R().pilot(app.run, p.i).cards;
                acts = `<p class="sub">The kit holds nine. Which card stays behind in reserve?</p>` + c.drops.map((d) => btn('Leave ' + esc((kit.find((k) => k.id === d) || { name: d }).name), 'drop', p.i + ':' + c.id + ':' + d, 'btn-small')).join('') + btn('Keep the new one in reserve', 'reserve', p.i + ':' + c.id, 'btn-small');
              } else acts = btn('Take ' + esc(c.name), 'take', p.i + ':' + c.id);
              return cardHtml(c, acts);
            })
            .join('');
          return `<section class="panel"><h2>${esc(p.name)}: one trait</h2>
            <p class="sub">${p.kitFull ? 'The kit is full (nine): a new trait swaps in for one that stays in reserve, or waits in reserve itself.' : 'It joins the kit at P 0, E 0.'}</p>
            <div class="cards">${cards}</div>
            <div class="row">${btn(`Pass for ${rw.skipPays} omnicrystals`, 'skip', p.i)}</div></section>`;
        })
        .join('');
      return page({
        wide: true,
        kick: rw.lifeline ? 'Mission lost' : 'Mission complete',
        title: rw.title,
        body: `${head}${offers}${rw.lifeline ? '' : hint(app, 'Upgrade points are spent on the Squad screen: 1 point raises a card’s P or E by 1, and E 1 awakens its Ethereal face.')}`,
        foot: `${btn('Onward', 'onward', null, 'btn-primary')}${btn('Squad: points, kit, dice', 'pilots')}`,
      });
    },
    act(app, name, arg) {
      const run = app.run;
      const ui = app.ui.reward;
      const parts = String(arg == null ? '' : arg).split(':');
      if (name === 'take') {
        const rw = R().reward(run);
        const c = rw.pilots[+parts[0]].offers.find((x) => x.id === parts[1]);
        if (c && rw.pilots[+parts[0]].kitFull) return void (ui.swap = { i: +parts[0], card: parts[1] });
        return R().takeTrait(run, +parts[0], parts[1]);
      }
      if (name === 'drop') return (ui.swap = null), R().takeTrait(run, +parts[0], parts[1], parts[2]);
      if (name === 'reserve') return (ui.swap = null), R().takeTrait(run, +parts[0], parts[1]);
      if (name === 'skip') return R().skipTrait(run, +parts[0]);
      if (name === 'pilots') return app.go('pilots', { back: 'reward' });
      if (name === 'onward') {
        const r = R().finish(run);
        return r.ok ? app.advance() : r;
      }
      return undefined;
    },
  });

  /* ───────────────────────────── the squad: points, kit, dice, gear ───────────────────────────── */
  LF.screen('pilots', {
    back: { act: 'back' },
    enter(app) {
      const ui = (app.ui.pilots = app.ui.pilots || { i: 0, swap: null });
      ui.swap = null;
      if (!app.run || ui.i >= R().squad(app.run).length) ui.i = 0;
    },
    html(app) {
      const run = app.run;
      const ui = app.ui.pilots;
      const ps = R().squad(run);
      const p = ps[ui.i] || ps[0];
      const tabs = ps.map((x) => toggle(`${esc(x.name)}${x.up ? ` (${x.up})` : ''}`, 'who', x.i, x.i === p.i)).join('');
      const cards = p.cards
        .map((c) => {
          if (c.kind !== 'trait') return cardHtml(c, '', 'A gear card: it is bought as it is and never trained.');
          const canP = p.up > 0 && c.p < c.pCap;
          const canE = p.up > 0 && c.e < c.eCap;
          const acts =
            btn(c.p >= c.pCap ? 'P is at its cap' : 'P +1', 'up', c.id + ':P', 'btn-small', canP ? '' : ' disabled') +
            btn(c.e >= c.eCap ? 'E is at its cap' : c.awake ? 'E +1' : 'Awaken (E 1)', 'up', c.id + ':E', 'btn-small', canE ? '' : ' disabled');
          return cardHtml(c, acts);
        })
        .join('');
      const reserve = p.reserve.length
        ? p.reserve
            .map((c) => {
              const outs = R().swapOuts(run, p.i, c.id);
              let acts;
              if (ui.swap === c.id)
                acts =
                  `<p class="sub">Which card steps out for it?</p>` +
                  outs.map((o) => btn('In for ' + esc((p.cards.find((k) => k.id === o) || { name: o }).name), 'swap', c.id + ':' + o, 'btn-small')).join('') +
                  btn('Cancel', 'swapsel', '', 'btn-small');
              else if (p.cards.length < p.maxCards) acts = btn('Bring into the kit', 'swap', c.id + ':', 'btn-small');
              else acts = outs.length ? btn('Swap into the kit', 'swapsel', c.id, 'btn-small') : '<p class="sub">No card can step out for it (three a clade at most).</p>';
              return cardHtml(c, acts);
            })
            .join('')
        : '<p>Nothing in reserve. A pilot keeps every trait it earns and flies nine.</p>';
      const gear = p.gear.length
        ? `<ul class="plain gear">${p.gear
            .map(
              (x) =>
                `<li><b>${esc(x.name)}.</b> ${esc(x.passive)} ${x.abilities.map((a) => `<span class="ab"><b>${esc(a.n)}</b> (${esc(a.cost)}${a.cd ? ', cooldown ' + a.cd : ''}): ${esc(a.txt)}</span>`).join(' ')} ${btn(`Sell for ${x.sell} omnicrystals`, 'sell', x.gi, 'btn-small')}</li>`,
            )
            .join('')}</ul>`
        : `<p>No gear. A pilot carries ${p.gearSlots} pieces at most; havens sell it.</p>`;
      return page({
        wide: true,
        kick: 'Between missions',
        title: 'The squad',
        lede: 'Spend upgrade points, awaken cards, change the kit. Nothing here can be taken back.',
        body: `<div class="row tabs" role="group" aria-label="Pilot">${tabs}</div>
          <section class="panel"><h2>${esc(p.name)} <span class="sub">${esc(p.title)} · ${p.clades.map(esc).join(', ')}</span></h2>
            ${hpBar(p)}
            <p><b class="${p.up ? 'todo' : ''}">${plural(p.up, 'upgrade point')} to spend.</b> ${crystalsTag(R().crystals(run))} omnicrystals in the squad’s purse.</p>
            <div class="row">${toggle(p.flown ? 'You fly this pilot' : 'Fly this pilot', 'fly', p.i, p.flown)}</div>
            <p class="sub">The pilot you fly takes an event’s cost. The others are flown for you.</p>
          </section>
          <section class="panel"><h2>Kit: ${p.cards.length} of ${p.maxCards}</h2>
            ${hint(app, 'P makes the Physical face hit harder. E 1 awakens the Ethereal face and swaps one plain die for a die of the card’s element; more E makes it reach, chip or last further.')}
            <div class="cards">${cards}</div></section>
          <section class="panel"><h2>Reserve</h2><div class="cards">${reserve}</div></section>
          <div class="cols"><section class="panel"><h2>Dice</h2>${diceHtml(p.dice)}</section>
          <section class="panel"><h2>Gear</h2>${gear}</section>
          ${p.instincts.length ? `<section class="panel"><h2>Instincts</h2><ul class="plain">${p.instincts.map((x) => `<li><b>${esc(x.name)}</b> (${esc(x.clade)}): ${esc(x.txt)}</li>`).join('')}</ul></section>` : ''}</div>`,
        foot: btn('Done', 'back', null, 'btn-primary'),
      });
    },
    act(app, name, arg) {
      const run = app.run;
      const ui = app.ui.pilots;
      const parts = String(arg == null ? '' : arg).split(':');
      if (name === 'who') return (ui.swap = null), void (ui.i = +arg);
      if (name === 'up') return R().upgrade(run, ui.i, parts[0], parts[1]);
      if (name === 'swapsel') return void (ui.swap = arg || null);
      if (name === 'swap') return (ui.swap = null), R().swapIn(run, ui.i, parts[0], parts[1] || null);
      if (name === 'sell') return R().sellGear(run, ui.i, +arg);
      if (name === 'fly') return void R().setFlown(run, +arg);
      if (name === 'back') return app.advance();
      return undefined;
    },
  });

  /* ───────────────────────────── the haven ───────────────────────────── */
  LF.screen('haven', {
    html(app) {
      const run = app.run;
      const hv = R().haven(run);
      if (!hv) return page({ title: 'No haven', body: '', foot: btn('Back', 'app.title') });
      const ps = R().squad(run);
      const full = ps.filter((p) => p.gear.length >= p.gearSlots).map((p) => p.name);
      const list = (a) => (a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : a[0]);
      const restWhy = hv.hurt ? '' : `Every pilot is at full vitality: there is nothing to ${hv.rested ? '' : 'rest or '}repair.`;
      const repairWhy = !hv.hurt ? '' : hv.crystals < hv.repairCost ? `Repair costs ${hv.repairCost} omnicrystals; the squad has ${hv.crystals}.` : '';
      const shop = hv.gear.length
        ? hv.gear
            .map(
              (x) => `<article class="card"><header class="card-head"><h4>${esc(x.name)}</h4><p class="card-meta"><span>${crystalsTag(x.price)} omnicrystals</span></p></header>
              <p>${esc(x.desc)}</p>${x.passive ? `<p><b>Always:</b> ${esc(x.passive)}</p>` : ''}
              <ul class="plain">${x.abilities.map((a) => `<li><b>${esc(a.n)}</b> (${esc(a.cost)}${a.cd ? ', cooldown ' + a.cd : ''}): ${esc(a.txt)}</li>`).join('')}</ul>
              ${x.note ? `<p class="sub">${esc(x.note)}</p>` : ''}
              <div class="row card-acts">${ps.map((p) => btn('Buy for ' + esc(p.name), 'buy', p.i + ':' + x.id, 'btn-small', hv.crystals >= x.price && p.gear.length < p.gearSlots ? '' : ' disabled')).join('')}</div>
              ${hv.crystals < x.price ? `<p class="sub why">Costs ${x.price} omnicrystals; the squad has ${hv.crystals}.</p>` : ''}${full.length ? `<p class="sub why">${esc(list(full))} already ${full.length > 1 ? 'carry' : 'carries'} ${ps[0].gearSlots} pieces: sell one on the Squad screen first.</p>` : ''}</article>`,
            )
            .join('')
        : '<p>Nothing left on the shelves.</p>';
      return page({
        wide: true,
        kick: 'Haven',
        title: 'Safe ground',
        lede: 'A beacon, a roof and a trader. Rest once, repair if you can pay, and buy what the squad can carry.',
        body: `<div class="map-grid">
          <div><section class="panel"><h2>Rest</h2>
            <p>${hv.rested ? 'The squad has rested here.' : 'Free, once: each pilot heals half of what it is missing, rounded up.'}</p>
            <div class="row">${btn('Rest', 'rest', null, '', hv.rested || !hv.hurt ? ' disabled' : '')}${btn(`Repair to full for ${hv.repairCost} omnicrystals`, 'repair', null, '', hv.hurt && hv.crystals >= hv.repairCost ? '' : ' disabled')}</div>
            ${restWhy || repairWhy ? `<p class="sub why">${restWhy || repairWhy}</p>` : ''}</section>
          <section class="panel"><h2>Gear</h2><p class="sub">Two pieces a pilot. ${crystalsTag(hv.crystals)} omnicrystals to spend.</p><div class="cards">${shop}</div></section></div>
          <div class="side">${squadPanel(app, true)}</div></div>`,
        foot: btn('Leave the haven', 'leave', null, 'btn-primary'),
      });
    },
    act(app, name, arg) {
      const run = app.run;
      if (name === 'rest') return R().rest(run);
      if (name === 'repair') return R().repair(run);
      if (name === 'buy') {
        const [i, id] = arg.split(':');
        return R().buyGear(run, +i, id);
      }
      if (name === 'pilots') return app.go('pilots', { back: 'haven' });
      if (name === 'leave') {
        const r = R().finish(run);
        return r.ok ? app.advance() : r;
      }
      return undefined;
    },
  });

  /* ───────────────────────────── the event ───────────────────────────── */
  LF.screen('event', {
    html(app) {
      const run = app.run;
      const ev = R().event(run);
      if (!ev) return page({ title: 'No event', body: '', foot: btn('Back', 'app.title') });
      const ps = R().squad(run);
      let body;
      if (!ev.resolved) {
        body = `<section class="panel"><h2>Your choice</h2>
          <div class="choices">${ev.options
            .map((o) => btn(esc(o.label), 'opt', o.i, 'btn-choice', o.can ? '' : ' disabled') + (o.can ? '' : `<p class="sub">Needs ${o.cost} omnicrystals; the squad has ${ev.crystals}.</p>`))
            .join('')}</div>
          ${
            ps.length > 1
              ? `<h3>Who takes it</h3><p class="sub">Where a choice costs or changes one pilot, it lands on the pilot you fly.</p>
                 <div class="row">${ps.map((p) => toggle(esc(p.name), 'fly', p.i, p.i === ev.flown.i)).join('')}</div>`
              : ''
          }</section>`;
      } else {
        const fu = ev.followup;
        let follow = '';
        if (fu && fu.kind === 'cardPick' && !fu.done)
          follow = `<section class="panel"><h2>One trait, for one pilot</h2><div class="cards">${fu.offer
            .map((o) => cardHtml(o.card, o.takers.length ? o.takers.map((t) => btn('Give to ' + esc(t.name), 'take', t.i + ':' + o.card.id, 'btn-small')).join('') : '<p class="sub">No pilot of the squad can take it.</p>'))
            .join('')}</div><div class="row">${btn('Take nothing', 'pass')}</div></section>`;
        else if (fu && fu.kind === 'tradeCard' && !fu.done)
          follow = `<section class="panel"><h2>${esc(fu.pilot.name)} sets one trait aside</h2><p class="sub">It goes to the reserve with its points; a trait of the same clade takes its place in the kit.</p>
            <div class="cards">${fu.cards.map((c) => cardHtml(c, btn('Set aside ' + esc(c.name), 'trade', c.id, 'btn-small'))).join('')}</div><div class="row">${btn('Trade nothing', 'pass')}</div></section>`;
        else if (fu && fu.kind === 'tradeCard' && fu.gained)
          follow = `<section class="panel"><h2>${esc(fu.pilot.name)} now carries</h2><div class="cards">${cardHtml(fu.gained)}</div>${fu.dropped ? `<p class="sub">${esc(fu.dropped.name)} waits in reserve.</p>` : ''}</section>`;
        else if (fu && fu.kind === 'respec')
          follow = `<section class="panel"><h2>${esc(fu.pilot.name)}: every point is back</h2><p>Spend them again on the Squad screen.</p><div class="row">${btn('Squad: points, kit, dice', 'pilots')}</div></section>`;
        body = `<section class="panel"><h2>What happened</h2><p>${esc(ev.result)}</p></section>${follow}`;
      }
      return page({
        kick: 'Event',
        title: ev.title,
        lede: esc(ev.text),
        body: `<div class="map-grid"><div>${body}</div><div class="side">${squadPanel(app, ev.resolved)}</div></div>`,
        foot: ev.canLeave ? btn('Walk on', 'leave', null, 'btn-primary') : '',
      });
    },
    act(app, name, arg) {
      const run = app.run;
      const parts = String(arg == null ? '' : arg).split(':');
      if (name === 'opt') return R().resolveEvent(run, +arg);
      if (name === 'fly') return void R().setFlown(run, +arg);
      if (name === 'take') return R().eventTake(run, +parts[0], parts[1]);
      if (name === 'pass') return R().eventPass(run);
      if (name === 'trade') return R().eventTrade(run, arg);
      if (name === 'pilots') return app.go('pilots', { back: 'event' });
      if (name === 'leave') {
        const r = R().finish(run);
        return r.ok ? app.advance() : r;
      }
      return undefined;
    },
  });

  /* ───────────────────────────── the summary ───────────────────────────── */
  LF.screen('summary', {
    html(app) {
      const run = app.run;
      if (!run) return page({ title: 'Nothing to report', body: '', foot: btn('Back to the title', 'title', null, 'btn-primary') });
      const sm = R().summary(run);
      if (sm.mode === 'proving')
        return page({ kick: 'Proving Ground', title: 'Back at the Ark', lede: 'Nothing was at stake, and nothing was kept.', foot: btn('Back to the title', 'title', null, 'btn-primary') + btn('Go again', 'again') });
      const lone = sm.mode === 'skirmish';
      const title = lone ? (sm.won ? 'Mission complete' : 'Tumult keeps this one') : sm.won ? 'The route is finished' : 'Tumult keeps this one';
      const how = lone
        ? sm.won
          ? 'The skirmish was won.'
          : 'The skirmish was lost.'
        : sm.won
          ? `${esc(sm.threat)} is behind you.`
          : sm.wiped
            ? 'Every pilot went down. The expedition ends here.'
            : sm.lifelineUsed
              ? 'A second mission was lost, and the Lifeline was already spent.'
              : 'The Heart held. There is no Lifeline at the Heart.';
      return page({
        wide: true,
        kick: lone ? 'Skirmish' : sm.won ? 'Expedition complete' : 'Expedition over',
        title,
        lede: how,
        body: `<div class="cols">
          <section class="panel"><h2>By stop</h2><ol class="stops">${sm.stops
            .map((s) =>
              s.mission
                ? `<li class="${s.won ? 'met' : 'unmet'}">${ic('node.' + s.type)}<span><b>${esc(s.title)}</b> <span class="sub">${esc(s.word)}</span><br>${s.won ? 'Won' : 'Lost'} in ${plural(s.beats, 'beat')}, ${plural(s.kills, 'foe')} destroyed${s.close ? '. A close one' : ''}.</span></li>`
                : `<li>${ic('node.' + s.type)}<span><b>${esc(s.word)}</b></span></li>`,
            )
            .join('')}</ol></section>
          <section class="panel"><h2>In all</h2><ul class="plain">
            <li>${plural(sm.missions, 'mission')} played, ${plural(sm.beats, 'beat')}</li><li>${plural(sm.kills, 'foe')} destroyed</li>
            ${lone ? '<li>A skirmish keeps nothing: no purse, no Lifeline.</li>' : `<li>${crystalsTag(sm.crystals)} omnicrystals in the purse</li><li>Lifeline: ${sm.lifelineUsed ? 'spent' : 'unspent'}</li>`}</ul></section>
          <section class="panel"><h2>The squad</h2>${sm.pilots
            .map((p) => `<div class="mate"><h3>${esc(p.name)} <span class="sub">${esc(p.title)}</span></h3>${hpBar(p)}<p class="mate-line">${p.cards.length} cards, ${p.reserve.length} in reserve · dealt ${p.stats.dmgDealt}, took ${p.stats.dmgTaken}, ${plural(p.stats.kills, 'foe')} destroyed</p></div>`)
            .join('')}</section></div>`,
        foot: btn('Back to the title', 'title', null, 'btn-primary') + (lone ? btn('Another skirmish', 'again') : ''),
      });
    },
    act(app, name) {
      const m = app.run ? R().mode(app.run) : 'run';
      if (name === 'title') {
        app.clearRun();
        return app.go('title');
      }
      if (name === 'again') {
        app.clearRun();
        return app.go('skirmish', { mode: m === 'proving' ? 'proving' : 'skirmish' });
      }
      return undefined;
    },
  });

  /* ───────────────────────────── settings ───────────────────────────── */
  LF.screen('settings', {
    back: { act: 'app.back' },
    html(app) {
      const p = app.prefs;
      const set = (key, value, label) => toggle(label, 'set', key + ':' + value, p[key] === value);
      const live = !!(app.run && R().mode(app.run) === 'run');
      return page({
        kick: 'Tumult: Landfall',
        title: 'Settings',
        body: `<section class="panel"><h2>Tempo</h2><p class="sub">How long one beat lasts. Every clock, cooldown and foe counts in beats, so nothing else changes.</p>
            <div class="row">${set('tempo', 4, '4 seconds')}${set('tempo', 6, '6 seconds')}${set('tempo', 8, '8 seconds')}</div></section>
          <section class="panel"><h2>Focus</h2><p class="sub">Holding Q gives you time to read and aim. It is free and unlimited.</p>
            <div class="row">${set('focus', 'slow', 'Slow the world to 20%')}${set('focus', 'pause', 'Pause it entirely')}</div></section>
          <section class="panel"><h2>Render quality</h2><p class="sub">Auto lowers the resolution when frames run slow.</p>
            <div class="row">${set('quality', 'auto', 'Auto')}${set('quality', 'low', 'Low')}${set('quality', 'medium', 'Medium')}${set('quality', 'high', 'High')}</div></section>
          <section class="panel"><h2>Sound</h2><p>Volume: <b>${p.volume}</b> of 100</p>
            <div class="row">${btn('Quieter', 'vol', -10, '', p.volume <= 0 ? ' disabled' : '')}${btn('Louder', 'vol', 10, '', p.volume >= 100 ? ' disabled' : '')}${btn(p.volume === 0 ? 'Muted' : 'Mute', 'vol', 0, '', p.volume === 0 ? ' disabled' : '')}</div></section>
          <section class="panel"><h2>Hints</h2><p class="sub">Short lines on screens and in missions that say what a control does.</p>
            <div class="row">${toggle('Show hints', 'set', 'hints:true', p.hints === true)}${toggle('Hide hints', 'set', 'hints:false', p.hints === false)}</div></section>
          <section class="panel"><h2>Saved expedition</h2><p class="sub">${app.hasSave() ? 'One expedition is saved in this browser.' : 'Nothing is saved.'}${app.store.ok ? '' : ' This browser refused storage: settings and saves last until the page closes.'}</p>
            ${live ? '<p class="sub">You are in that expedition now. Leave it from the Tide Map to clear it here.</p>' : ''}
            <div class="row">${btn('Clear the saved expedition', 'clear', null, '', app.hasSave() && !live ? '' : ' disabled')}</div></section>`,
        foot: btn('Done', 'app.back', null, 'btn-primary'),
      });
    },
    act(app, name, arg) {
      if (name === 'set') {
        const i = arg.indexOf(':');
        const key = arg.slice(0, i);
        const raw = arg.slice(i + 1);
        const value = key === 'tempo' ? +raw : key === 'hints' ? raw === 'true' : raw;
        return void app.setPref(key, value);
      }
      if (name === 'vol') return void app.setPref('volume', +arg === 0 ? 0 : Math.max(0, Math.min(100, app.prefs.volume + +arg)));
      if (name === 'clear') {
        app.open({
          title: 'Clear the saved expedition?',
          html: `<p>It cannot be brought back.</p><div class="row">${btn('Clear it', 'app.overlay', 'yes')}${btn('Keep it', 'app.close', null, 'btn-primary')}</div>`,
          acts: {
            yes: (a) => {
              a.clearSave();
              a.render();
            },
          },
        });
        return false;
      }
      return undefined;
    },
  });

  /* ───────────────────────────── How to play ───────────────────────────── */
  const KEYS = [
    ['W A S D', 'Move. Walking is free: 3 spaces a beat on flat ground, slower up a slope.'],
    ['Mouse', 'Aim. The cursor is where a face, a cast or a dash goes.'],
    ['Left click', 'Act: play the armed face at the cursor.'],
    ['Right drag', 'Turn the camera.'],
    ['Wheel', 'Zoom.'],
    ['1 to 9', 'Arm that card’s Physical face. Press again to flip to its Ethereal face. A face with no target plays on the key.'],
    ['F', 'Flip the armed card to its other face.'],
    ['Space', 'Dash: 1 AP, 1.25 spaces in a quarter of a second.'],
    ['E', 'Interact (2 AP, a 1.5 second channel), or board or leave a vehicle (1 AP).'],
    ['R', 'Rally a downed ally within reach: 2 AP, back at 8 vitality.'],
    ['Q (hold)', 'Focus: the world runs at 20% speed, or stops, as Settings say.'],
    ['Z, X, C, V', 'The Shaper’s casts for Mass, Charge, Space and Time. Hold Shift for the element’s second cast.'],
    ['T', 'Pick the element of the element die for your next roll.'],
    ['Tab', 'Swap to the next pilot of the squad.'],
    ['Esc', 'Pause.'],
  ];
  const SHAPER = [
    ['M', 'Raise', 'a mound 3 m across and 2.5 m high: cover, a windbreak, an island, a step', 'Blast', 'a crater 4 m across'],
    ['C', 'Rift', 'a trench 12 m long toward the cursor', 'Shatter', 'breaks an area into rough ground'],
    ['S', 'Bore', 'a tunnel 10 m along the aim, through anything', 'Shove', 'slides the ground, and whoever stands on it, 1 space'],
    ['T', 'Melt', 'smooths and heals the land', 'Twist', 'gently turns the ground and whoever stands on it'],
  ];
  LF.screen('howto', {
    back: { act: 'app.back' },
    html(app) {
      const vs = R().vehicles();
      const sec = (title, inner) => `<section class="panel how"><h2>${title}</h2>${inner}</section>`;
      return page({
        wide: true,
        kick: 'Rules and controls',
        title: 'How to play',
        lede: 'Landfall is the Tumult run with every mission played in real time. Combat is still deterministic: a hit deals exactly what its text says. Chance decides only which dice arrive.',
        body:
          sec(
            'The beat and the downbeat',
            `<ul class="plain">
              <li><b>A beat is one round of the tabletop game:</b> ${app.prefs.tempo} seconds (4, 6 or 8 in Settings). Every pilot and every foe shares it. Nothing else ticks in seconds: a cooldown of 2 is two beats, a clock of 8 is eight beats.</li>
              <li><b>Beat start.</b> Each foe chooses and shows its intent: a label over it and a line to its target. Each pilot’s track slides one column and 4 dice are rolled.</li>
              <li><b>During the beat</b> you move, aim and spend, in real time.</li>
              <li><b>A foe’s beat.</b> For the first tenth it only shows its intent. Until 65% of the beat it moves. At 65% it plants: a melee or area blow locks its zone on the ground and the zone no longer moves. Step out of it and the blow misses. Shots that need a line keep tracking you, and land blocks them.</li>
              <li><b>The downbeat</b> is the end of the beat: every foe intent resolves, in order. Then the wind, hazards (3 damage that ignores Shield), Fields, Wounds, holds, the clock and the flood.</li>
              <li><b>Focus.</b> Hold Q to slow the world to 20% and read your kit. It is free.</li>
            </ul>`,
          ) +
          sec(
            'Dice and the bank',
            `<ul class="plain">
              <li><b>Fifteen dice a pilot.</b> Dice in the pool plus dice in the bank are always 15.</li>
              <li><b>Each beat 4 are rolled</b> from the pool into the bank: 3 plain dice and 1 element die of an element you pick with T, from the pilot’s own.</li>
              <li><b>The plain die</b> is a d20: Mass, Charge, Space, Time and Omni once each, and an action point (AP) on the other fifteen faces.</li>
              <li><b>An element die</b> is a d8: four faces of its element, one each of the other three and Omni. Each awakened card swaps one plain die for a die of its element.</li>
              <li><b>The bank</b> shows every die you hold. Your AP is the number of banked AP faces. An element face is an etherion: ${['M', 'C', 'S', 'T'].map((k) => elTag(k)).join(' ')}. ${elTag('O')} pays as any of them.</li>
              <li><b>Spending a die returns it to the pool.</b> A die you keep in the bank is not in the pool to be rolled, so hoarding starves the next roll.</li>
            </ul>`,
          ) +
          sec(
            'The track and the two faces',
            `<ul class="plain">
              <li><b>Every card has two faces.</b> Playing either one sends the whole card onto the six-column track for that face’s cooldown. The track slides one column a beat, so a card plays once a beat at most.</li>
              <li><b>Physical</b> costs AP only and grows with the card’s P.</li>
              <li><b>Ethereal</b> costs at least one etherion of the card’s element, and AP on most faces. It must be awakened first (E 1), and it grows with E.</li>
              <li><b>A face that lasts</b> sits “in effect” for its duration before its cooldown starts.</li>
              <li><b>Reach.</b> “Within n” is n spaces; one space is 8 metres. “Adjacent” is touching distance. “In your zone” is 3.2 spaces with a clear line over the land (2 spaces in fog).</li>
              <li><b>Basic actions</b> keep their prices: Dash 1 AP, Interact 2 AP, Rally 2 AP, and boarding, leaving or driving a vehicle 1 AP each.</li>
              <li><b>No turn is ever taken away.</b> Anchored, Weakened and the rest tax where you stand or how hard you hit; you still act.</li>
            </ul>`,
          ) +
          sec(
            'The Shaper',
            `<p>Every pilot carries it. Eight casts, two an element; each costs one etherion of that element from the bank (Omni pays for any), so it competes with your Ethereal faces for the same dice. It deals no damage.</p>
            <div class="table-wrap"><table><thead><tr><th>Element</th><th>Cast</th><th>Shift + cast</th></tr></thead><tbody>
            ${SHAPER.map(([k, a, at, b, bt], i) => `<tr><td class="lead">${elTag(k)} <span class="key">${'ZXCV'[i]}</span></td><td data-th="Cast"><b>${a}:</b> ${at}. <span class="sub">1 ${EL_NAME[k]}</span></td><td data-th="Shift + cast"><b>${b}:</b> ${bt}. <span class="sub">1 ${EL_NAME[k]}</span></td></tr>`).join('')}
            </tbody></table></div>
            <ul class="plain">
              <li><b>Cover:</b> a shot needs a line over the land. A mound stops it both ways.</li>
              <li><b>Delay:</b> a crater or a trench in a foe’s path costs it part of its move; a ramp saves you a climb.</li>
              <li><b>Placement:</b> Shove and Twist move whoever stands there (Anchored still holds).</li>
              <li><b>Shelter:</b> a windbreak, an island in a flood, a bore under a wall.</li>
              <li><b>Access:</b> a ledge, a buried crate or a far mark can be reached by shaping as well as by cards, so no mission needs one ability.</li>
              <li>The land keeps the newest 256 marks; older ones heal. The ground on Tumult is not permanent.</li>
            </ul>`,
          ) +
          sec(
            'The land and the weather',
            `<ul class="plain">
              <li><b>Slopes never block, they tax:</b> full speed on flat ground, down to a fifth on anything steeper than about 55 degrees. Climb, Blink and Hover skip the tax.</li>
              <li><b>Water is the flood.</b> Each flood step raises the water 1.2 m. Anything below the water line at the downbeat takes 3 damage that ignores Shield.</li>
              <li><b>Scour</b> is ground that burns: 3 at the downbeat to anything standing in it, unless the ground there has since been raised 1 m.</li>
              <li><b>Wind</b> slides every unit 1 space downwind at the downbeat unless land stands within 1.5 spaces upwind of it, or a Shield, an anchor or a hover holds it.</li>
              <li><b>Fog</b> caps ranged reach at 2 spaces. <b>Light gravity</b> adds 1 space to every shove and pull. <b>Heavy gravity</b> deals 1 damage for each space something is shoved or pulled.</li>
            </ul>`,
          ) +
          sec(
            'Vehicles',
            `<p>Five pocket vehicles. Getting in, getting out and each beat of driving cost 1 AP; the first in drives. A blow on a rider lands on the hull; at 0 the vehicle is wrecked and its riders walk on. Riders play only the vehicle’s cards and Mounted faces. Every space can still be reached on foot.</p>
            <div class="table-wrap"><table><thead><tr><th>Vehicle</th><th>Seats</th><th>Speed</th><th>Hull</th><th>Crosses</th></tr></thead><tbody>
            ${vs.map((v) => `<tr><td class="lead"><b>${esc(v.name)}</b></td><td class="num" data-th="Seats">${v.seats}</td><td class="num" data-th="Speed">${v.speed}</td><td class="num" data-th="Hull">${v.hull}</td><td data-th="Crosses">${v.ground.map(esc).join(', ').toLowerCase()}${v.rider ? '. ' + esc(v.rider) : ''}</td></tr>`).join('')}
            </tbody></table></div>
            <p class="sub">Top speed is walking speed times the speed number. Water stops walkers, the Crawler and the Runner; rough ground stops the Skiff and the Runner; only the Wing crosses a gap; the Diver never leaves the water.</p>`,
          ) +
          sec(
            'The run',
            `<ul class="plain">
              <li><b>The Tide Map</b> is the route: missions, havens and events, ending at the Heart. You choose one stop a row.</li>
              <li><b>A mission won</b> pays every pilot 2 upgrade points, plus 1 for each bonus goal met, and the squad 4 omnicrystals plus the tier, plus 2 for each bonus goal. Each pilot is offered one trait: take it, or pass for 2 omnicrystals.</li>
              <li><b>A mission is lost</b> when its clock runs out or no pilot stands. A downed pilot is Rallied by an ally within reach.</li>
              <li><b>The Lifeline</b> carries the first loss in which a pilot still stood. A wipe, a second loss, or any loss at the Heart ends the expedition.</li>
              <li><b>A pilot</b> starts with 6 cards and flies 9 at most, 3 a clade at most. P and E cap at 3. Extra traits wait in reserve and swap in between missions.</li>
              <li><b>Missions scale to the squad:</b> a lone pilot meets fewer, weaker foes and longer clocks; three pilots meet more.</li>
            </ul>`,
          ) +
          sec('Controls', `<dl class="keys">${KEYS.map(([k, t]) => `<div><dt><span class="key">${esc(k)}</span></dt><dd>${esc(t)}</dd></div>`).join('')}</dl>`),
        foot: btn('Done', 'app.back', null, 'btn-primary'),
      });
    },
    act() {
      return undefined;
    },
  });

  LF.Screens = { ic, esc, cardHtml, faceHtml, briefingBody, squadPanel, diceHtml, elTag, page, btn, toggle, mapSvg, paths };
})(typeof window !== 'undefined' ? window : global);
