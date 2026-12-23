/* ============================================================================
   TUMULT SERVER — PILOTS FOR COSMIC SHORE (Shombith, 2026-12-02)
   A player who signs in to Tumult with their Cosmic Shore account (auth/providers.js, `cosmicshore`) has
   their Tumult pilots in their Cosmic Shore crew too. Tumult owns the pilots; Cosmic Shore keeps a copy,
   read by its own server (the UGS Cloud Code script tumult-pilots), which asks here once a run, after
   sign-in:

     GET /api/cosmicshore/pilots?player=<UGS player id>
         Authorization: Bearer <CS_SYNC_SECRET>
       → { linked: false }                         no Tumult account signs in with that Cosmic Shore account
       → { linked: true, pilots: [ … ], at }      that player's made pilots, newest first, at most T.MADE_CAP

   Each pilot: { id, name, title, clades: [head, feature], domain, callsign, bio, tumultCallsign, art, story, at }.
   `art` is the painting Tumult shows the pilot with (T.artForPair, src/data/pilot-art.js), so Cosmic Shore shows
   the same picture; empty when no painting fits.
   `callsign` is one of Cosmic Shore's eighteen, one pilot a callsign (T.csAssign); `clades` are Tumult's
   clade ids, which Cosmic Shore maps to its animals. A pilot deleted or replaced here is gone from the next
   answer, so Cosmic Shore's copy follows.

   Only Cosmic Shore's server holds CS_SYNC_SECRET (a Worker secret here, a UGS secret there); with none set
   the route answers 404, as if it were not here.
   ========================================================================== */
import { userOf } from './accounts.js';
import { T } from './engine.gen.js';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

/** Constant-time comparison of two strings (the shared secret). */
function same(a, b) {
  a = String(a);
  b = String(b);
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0);
  return d === 0;
}

/** The pilots one Tumult player made, as Cosmic Shore takes them. */
export function pilotsForShore(list) {
  const recs = (Array.isArray(list) ? list : []).map(T.validMade).filter(Boolean).slice(0, T.MADE_CAP);
  const cs = T.csAssign(recs);
  return recs.map((r, i) => ({
    id: r.id,
    name: r.name,
    title: r.title || '',
    clades: r.species.slice(1),
    domain: r.domain || '',
    callsign: cs[i].word,
    bio: cs[i].bio,
    tumultCallsign: r.callsign || '',
    art: (T.artForPair(r.species.filter((c) => c !== 'human')) || {}).key || '',
    story: (r.story || []).filter(Boolean),
    at: r.at || '',
  }));
}

/** Answer /api/cosmicshore/pilots, or null when the path is not this module's. */
export async function handleCosmicShore(request, env) {
  const url = new URL(request.url);
  if (url.pathname !== '/api/cosmicshore/pilots') return null;
  const secret = String(env.CS_SYNC_SECRET || '').trim();
  if (secret.length < 32) return json({ error: 'not-found' }, 404);
  if (request.method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!same(given, secret)) return json({ error: 'unauthenticated' }, 401);
  const player = url.searchParams.get('player') || '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(player))
    return json({ error: 'invalid-argument', message: 'a UGS player id' }, 400);
  if (!env.DB) return json({ error: 'unavailable', message: 'no database bound' }, 503);
  const owner = await userOf(env, 'cosmicshore', player);
  if (!owner) return json({ linked: false });
  const row = await env.DB.prepare('SELECT data, updated_at FROM docs WHERE path = ?')
    .bind('heroes/' + owner)
    .first();
  const data = row ? JSON.parse(row.data) : { list: [] };
  return json({ linked: true, pilots: pilotsForShore(data.list), at: row ? row.updated_at : 0 });
}
