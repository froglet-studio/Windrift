#!/usr/bin/env node
'use strict';
/**
 * A top-down picture of every sample's site, to check one at a glance.
 *
 *   node checks/site-map.js                 every sample -> checks/shots/site-<name>.svg and .png
 *   node checks/site-map.js pair.cascade    only the samples whose name holds the word
 *   node checks/site-map.js --no-png        the SVGs only (no browser needed)
 *   node checks/site-map.js --seed 7        another land seed
 *   node checks/site-map.js --engine crossing delta 2
 *                                           one more, made by the engine: a mission type on an atlas page at a tier
 *                                           (the samples hold no water pads; the Reed Delta does)
 *
 * A flood site also gets site-<name>.flood.svg, the same site half-way through its flood.
 *
 * The picture is the whole map, x east to the right and z down the page (so the board reads as it does at
 * the table: column A on the left, row 1 at the top). Height is colour with a hill shade, at 128 x 128
 * cells; water is tinted blue. Pads are circles with their label and, on a flood site, d (the flood step
 * that takes them): white = open, brown = rough, blue = water, black = gap, orange = a height pad; a green
 * ring is a start, a purple one a spawn node, a red dashed disc a scour. Grey lines are walk edges, orange
 * dashes climb edges, the solid orange line the ramp a lever would raise. Letters are props: B beacon,
 * V vault, L lever, C cache, v valve, c crate, D dock, M mark, b burrow. The dashed box is the fence.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const load = require('./load.js');

const SAMPLES = path.join(__dirname, '..', 'docs', 'samples');
const SHOTS = path.join(__dirname, 'shots');
const PX = 1024;
const CELLS = 128;

/* ───────────── a PNG from RGB bytes (zlib only) ───────────── */
const CRC = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC[n] = c;
}
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function png(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w * 3; x++) raw[y * (w * 3 + 1) + 1 + x] = rgb[y * w * 3 + x];
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ───────────── the picture ───────────── */
/* 0..1 is the range of heights inside the fence; past 1 is higher land outside it. */
const RAMP = [
  [0.0, [64, 104, 74]],
  [0.3, [118, 148, 90]],
  [0.65, [190, 180, 122]],
  [1.0, [164, 126, 92]],
  [1.8, [226, 222, 216]],
];
function tint(t) {
  t = Math.max(0, Math.min(RAMP[RAMP.length - 1][0], t));
  for (let i = 1; i < RAMP.length; i++)
    if (t <= RAMP[i][0]) {
      const a = RAMP[i - 1];
      const b = RAMP[i];
      const k = (t - a[0]) / (b[0] - a[0]);
      return a[1].map((v, j) => v + (b[1][j] - v) * k);
    }
  return RAMP[RAMP.length - 1][1];
}
const PROP = {
  beacon: 'B',
  vault: 'V',
  lever: 'L',
  cache: 'C',
  valve: 'v',
  crate: 'c',
  dock: 'D',
  mark: 'M',
  burrow: 'b',
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const f1 = (v) => (v * PX).toFixed(1);

function picture(LF, TL, name, spec, site, steps) {
  const N = TL.N;
  const H = LF.Site.heights(site);
  const K = Object.assign({ SPACE: 0.08, SCOUR_R: 0.036, FLOOD_STEP: 0.012 }, LF.K || {});
  const water = site.water0 + steps * K.FLOOD_STEP;
  const cell = N / CELLS;
  const g = new Float32Array(CELLS * CELLS);
  let lo = Infinity;
  let hi = -Infinity;
  for (let y = 0; y < CELLS; y++)
    for (let x = 0; x < CELLS; x++) {
      let s = 0;
      for (let dy = 0; dy < cell; dy++) for (let dx = 0; dx < cell; dx++) s += H[(y * cell + dy) * N + x * cell + dx];
      const v = (g[y * CELLS + x] = s / (cell * cell));
      if (LF.Site.inFence(site, (x + 0.5) / CELLS, (y + 0.5) / CELLS)) {
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
    }
  const span = Math.max(hi - lo, 0.02);
  const rgb = Buffer.alloc(CELLS * CELLS * 3);
  const at = (x, y) => g[Math.max(0, Math.min(CELLS - 1, y)) * CELLS + Math.max(0, Math.min(CELLS - 1, x))];
  for (let y = 0; y < CELLS; y++)
    for (let x = 0; x < CELLS; x++) {
      const v = at(x, y);
      // light from the north-west, slopes steepened so a metre shows
      const sx = ((at(x + 1, y) - at(x - 1, y)) * CELLS) / 2;
      const sy = ((at(x, y + 1) - at(x, y - 1)) * CELLS) / 2;
      const shade = Math.max(0.4, Math.min(1.2, 0.92 - 0.42 * (sx + sy)));
      let c = tint((v - lo) / span).map((k) => k * shade);
      if (v < water) {
        const deep = Math.min(1, (water - v) / 0.03);
        const w = [58 - 26 * deep, 132 - 50 * deep, 190 - 40 * deep];
        c = c.map((k, j) => k * 0.25 + w[j] * 0.75);
      }
      for (let j = 0; j < 3; j++) rgb[(y * CELLS + x) * 3 + j] = Math.max(0, Math.min(255, Math.round(c[j])));
    }
  const img = png(CELLS, CELLS, rgb).toString('base64');

  const out = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${PX}" height="${PX}" viewBox="0 0 ${PX} ${PX}" font-family="Helvetica, Arial, sans-serif">`,
  );
  out.push(
    `<image x="0" y="0" width="${PX}" height="${PX}" preserveAspectRatio="none" style="image-rendering: pixelated" xlink:href="data:image/png;base64,${img}" href="data:image/png;base64,${img}"/>`,
  );
  const f = site.fence;
  out.push(
    `<rect x="${f1(f.x0)}" y="${f1(f.z0)}" width="${f1(f.x1 - f.x0)}" height="${f1(f.z1 - f.z0)}" fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="10 6"/>`,
  );
  for (const [a, b] of site.edges) {
    const pa = site.pads[a];
    const pb = site.pads[b];
    out.push(
      `<line x1="${f1(pa.x)}" y1="${f1(pa.z)}" x2="${f1(pb.x)}" y2="${f1(pb.z)}" stroke="#20242c" stroke-opacity="0.55" stroke-width="2.5"/>`,
    );
  }
  for (const c of site.gaps)
    out.push(
      `<line x1="${f1(c.x1)}" y1="${f1(c.z1)}" x2="${f1(c.x2)}" y2="${f1(c.z2)}" stroke="#000" stroke-opacity="0.35" stroke-width="${f1(c.r * 2)}" stroke-linecap="round"/>`,
    );
  for (const c of site.climbs) {
    const pa = site.pads[c.a];
    const pb = site.pads[c.b];
    out.push(
      `<line x1="${f1(pa.x)}" y1="${f1(pa.z)}" x2="${f1(pb.x)}" y2="${f1(pb.z)}" stroke="#ff9a2e" stroke-width="2" stroke-dasharray="5 5"/>`,
    );
    out.push(
      `<line x1="${f1(c.from.x)}" y1="${f1(c.from.z)}" x2="${f1(c.to.x)}" y2="${f1(c.to.z)}" stroke="#ff9a2e" stroke-width="5" stroke-linecap="round"/>`,
    );
  }
  for (const s of site.scour)
    out.push(
      `<circle cx="${f1(s.x)}" cy="${f1(s.z)}" r="${f1(s.r)}" fill="#e23b3b" fill-opacity="0.25" stroke="#e23b3b" stroke-width="2.5" stroke-dasharray="6 4"/>`,
    );
  const ring = { open: '#ffffff', rough: '#7a4a1c', water: '#1b5fb0', gap: '#000000' };
  const pads = Object.keys(site.pads)
    .map((k) => site.pads[k])
    .sort((a, b) => a.id - b.id);
  for (const p of pads) {
    const col = p.height ? '#ff9a2e' : ring[p.kind];
    out.push(
      `<circle cx="${f1(p.x)}" cy="${f1(p.z)}" r="${f1(p.r)}" fill="none" stroke="${col}" stroke-width="${p.height ? 4 : 2.5}"/>`,
    );
    if (p.start)
      out.push(
        `<circle cx="${f1(p.x)}" cy="${f1(p.z)}" r="${f1(p.r * 1.14)}" fill="none" stroke="#2fd15a" stroke-width="3"/>`,
      );
    if (p.spawn)
      out.push(
        `<circle cx="${f1(p.x)}" cy="${f1(p.z)}" r="${f1(p.r * 1.14)}" fill="none" stroke="#b25cff" stroke-width="3"/>`,
      );
    if (p.hazard && site.flood.max > 0)
      out.push(
        `<circle cx="${f1(p.x)}" cy="${f1(p.z)}" r="${f1(p.r * 1.14)}" fill="none" stroke="#e23b3b" stroke-width="3"/>`,
      );
    const label = p.label + (typeof p.d === 'number' ? ' d' + p.d : '');
    out.push(
      `<text x="${f1(p.x)}" y="${(p.z * PX + 20).toFixed(1)}" font-size="13" font-weight="bold" text-anchor="middle" fill="#fff" stroke="#111" stroke-width="3" paint-order="stroke">${esc(label)}</text>`,
    );
  }
  for (const q of site.props) {
    const dx = q.kind === 'burrow' ? -12 : 0;
    out.push(
      `<rect x="${(q.x * PX - 9 + dx).toFixed(1)}" y="${(q.z * PX - 16).toFixed(1)}" width="18" height="18" rx="3" fill="#111" fill-opacity="0.8"/>`,
    );
    out.push(
      `<text x="${(q.x * PX + dx).toFixed(1)}" y="${(q.z * PX - 2).toFixed(1)}" font-size="14" font-weight="bold" text-anchor="middle" fill="${q.state && q.state.veiled ? '#9ad' : q.state && q.state.real ? '#ffd23e' : '#fff'}">${PROP[q.kind] || '?'}</text>`,
    );
  }
  if (spec && spec.starts)
    for (let i = 0; i < 3; i++) {
      const s = LF.Site.startPos(site, spec, i);
      out.push(`<circle cx="${f1(s.x)}" cy="${f1(s.z)}" r="4" fill="#2fd15a" stroke="#06310f" stroke-width="1.5"/>`);
    }
  // header
  const sky = site.wind ? 'wind ' + (site.wind.dx > 0 ? 'to east' : 'to west') : site.fog ? 'fog' : 'calm';
  const flood =
    site.flood.max > 0 ? `flood step ${steps} of ${site.flood.max}${site.flood.on ? '' : ' (dormant)'}` : 'no flood';
  out.push(`<rect x="0" y="0" width="${PX}" height="46" fill="#111" fill-opacity="0.78"/>`);
  out.push(
    `<text x="12" y="19" font-size="15" font-weight="bold" fill="#fff">${esc(name)}: ${esc(site.title || '')}</text>`,
  );
  out.push(
    `<text x="12" y="38" font-size="13" fill="#ddd">${esc(site.pageName || site.page || 'no page')} (${site.ground}) · seed ${site.seed} · ${sky} · gravity ${site.grav} ${site.g} g · water ${(water * 100).toFixed(2)} m · ${flood} · inside the fence ${(lo * 100).toFixed(1)} to ${(hi * 100).toFixed(1)} m</text>`,
  );
  out.push(
    `<text x="${PX - 12}" y="${PX - 12}" font-size="12" text-anchor="end" fill="#fff" stroke="#111" stroke-width="3" paint-order="stroke">x east →   z ↓   1 map unit = 100 m</text>`,
  );
  if (site.wind) {
    const x = PX - 90;
    const d = site.wind.dx > 0 ? 1 : -1;
    out.push(
      `<g stroke="#fff" stroke-width="4" fill="none" stroke-linecap="round"><line x1="${x - 30 * d}" y1="23" x2="${x + 30 * d}" y2="23"/><polyline points="${x + 18 * d},13 ${x + 30 * d},23 ${x + 18 * d},33"/></g>`,
    );
  }
  out.push('</svg>');
  return out.join('\n');
}

function playwright() {
  try {
    return require('playwright');
  } catch (e) {
    /* not beside this file: try the machine's own */
  }
  try {
    const root = require('child_process')
      .execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim();
    return require(path.join(root, 'playwright'));
  } catch (e) {
    return null;
  }
}
async function toPng(files) {
  const pw = playwright();
  if (!pw) return { ok: false, why: 'playwright is not installed' };
  let browser = null;
  let why = '';
  for (const o of [{}, { channel: 'chrome' }, { executablePath: '/usr/bin/google-chrome' }]) {
    try {
      browser = await pw.chromium.launch(o);
      break;
    } catch (e) {
      why = String(e.message).split('\n')[0];
    }
  }
  if (!browser) return { ok: false, why };
  const page = await browser.newPage({ viewport: { width: PX, height: PX } });
  const done = [];
  for (const svg of files) {
    await page.setContent(`<body style="margin:0;background:#000">${fs.readFileSync(svg, 'utf8')}</body>`);
    const file = svg.replace(/\.svg$/, '.png');
    await page.screenshot({ path: file });
    done.push(file);
  }
  await browser.close();
  return { ok: true, files: done };
}

async function main() {
  const args = process.argv.slice(2);
  const noPng = args.includes('--no-png');
  const si = args.indexOf('--seed');
  const seedArg = si >= 0 ? +args[si + 1] : null;
  const ei = args.indexOf('--engine');
  const words = ei >= 0 ? [] : args.filter((a, i) => !a.startsWith('--') && (si < 0 || i !== si + 1));
  const { T, TL, LF } = load({ only: ['lf-core.js', 'lf-site.js'] });
  fs.mkdirSync(SHOTS, { recursive: true });
  const files = fs
    .readdirSync(SAMPLES)
    .filter((f) => /^spec\..*\.json$/.test(f))
    .sort();
  const written = [];
  const draw = (name, spec, site) => {
    const file = path.join(SHOTS, `site-${name}.svg`);
    fs.writeFileSync(file, picture(LF, TL, name, spec, site, 0));
    written.push(file);
    if (site.flood.max > 0) {
      const k = Math.ceil(site.flood.max / 2);
      const half = path.join(SHOTS, `site-${name}.flood.svg`);
      fs.writeFileSync(half, picture(LF, TL, name, spec, site, k));
      written.push(half);
    }
    if (site.warn.length) console.log(name + ': ' + site.warn.join('; '));
  };
  if (ei >= 0) {
    const [type, pageId, tier] = [args[ei + 1], args[ei + 2], +args[ei + 3] || 1];
    const made = T.missionSpec(T.newRun(1000), type, tier, pageId, null);
    draw(
      `engine.${type}.${made.spec.page}.t${tier}`,
      made.spec,
      LF.Site.build(made.spec, { seed: seedArg != null ? seedArg : made.seed }),
    );
  }
  for (const f of ei >= 0 ? [] : files) {
    const name = f.replace(/^spec\./, '').replace(/\.json$/, '');
    if (words.length && !words.some((w) => name.includes(w))) continue;
    const j = JSON.parse(fs.readFileSync(path.join(SAMPLES, f), 'utf8'));
    draw(name, j.spec, LF.Site.build(j.spec, { seed: seedArg != null ? seedArg : j.seed }));
  }
  console.log(`wrote ${written.length} pictures to ${SHOTS}`);
  if (!noPng && written.length) {
    const r = await toPng(written);
    console.log(r.ok ? `rendered ${r.files.length} PNG files with Playwright` : 'no PNG files: ' + r.why);
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
