/* ============================================================================
   TUMULT SERVER — WHOSE ACCOUNTS. docs/reference/ACCOUNTS.md, "The one Froglet login"

   Players sign in with the one Froglet login: the Worker froglet-accounts (froglet-tools, accounts/), which holds the
   accounts, sessions, names and pictures of every Froglet game. This Worker passes /auth/* to it over a service
   binding (ACCOUNTS) and asks it who holds a session, so the game's pages keep the one address they know.

   The switch is FROGLET_LOGIN in wrangler.toml. Until it says "on", and wherever the binding is missing (a local
   `wrangler dev`, the tests), this Worker's own sign-in module (auth/) answers as it always has. Everything that needs
   an account asks here, never auth/ itself, so both ways look the same to the rest of the server.

     handleAuth(request, env, ctx, hooks)   every /auth/* request; hooks = { mergeUser, deleteUser }
     authenticate(request, env)             → { userId, guest, name } | null
     profiles(env, ids)                     → { id: { name, avatar, guest } }
     userOf(env, provider, subject)         → the account a sign-in belongs to, or null
     sweep(env, hooks)                      once a day
   ========================================================================== */
import * as own from './auth/index.js';
import { sha256 } from './auth/crypto.js';

export const froglet = (env) => String(env.FROGLET_LOGIN || '').trim() === 'on' && !!env.ACCOUNTS;

/** Google and Discord send players back to this Worker's address, so its own clients go along with each request. */
const CLIENTS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET'];
const clients = (env) => Object.fromEntries(CLIENTS.map((k) => [k, String(env[k] || '')]));

/** The accounts were copied across around the moment the switch was turned on. Someone who signed in here just before
 *  it may arrive a minute after, so for two hours their token is "not yet" and never "unknown": the game forgets a
 *  token the server calls unknown, and a guest has no other way back in. */
const MOVING_MS = 2 * 3600 * 1000;
async function onItsWay(env, token) {
  if (!token || !env.DB) return false;
  try {
    return !!(await env.DB.prepare('SELECT 1 AS x FROM sessions WHERE token_hash = ? AND created_at > ?')
      .bind(await sha256(token), Date.now() - MOVING_MS)
      .first());
  } catch {
    return false; // no old tables
  }
}
const NOT_YET = 'Your account is moving to the Froglet login. Try again in a minute.';
/** An error the Worker answers as a 503, which the game reads as "try again", not "signed out". */
export const unavailable = (message) => Object.assign(new Error(message), { status: 503 });

const answer = (request, env, status, error, message) =>
  new Response(JSON.stringify({ error, message }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...own.cors(request, env) },
  });

export async function handleAuth(request, env, ctx, hooks = {}) {
  if (!froglet(env)) return own.handleAuth(request, env, ctx, hooks);
  const token = own.tokenOf(request);
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  let res;
  let leaving = null;
  try {
    if (request.method === 'DELETE' && path === '/auth/me' && token) leaving = await env.ACCOUNTS.session(token);
    res = await env.ACCOUNTS.game(request, clients(env));
  } catch (e) {
    console.error('accounts', e && e.stack);
    return answer(
      request,
      env,
      503,
      'unavailable',
      "Sign-in isn't answering. Try again in a minute; solo play still works.",
    );
  }
  if (res.status === 401 && (await onItsWay(env, token))) return answer(request, env, 503, 'moving', NOT_YET);
  // the account is gone there: what it kept here goes too
  if (leaving && res.ok && hooks.deleteUser) await hooks.deleteUser(env, leaving.userId);
  // a guest was folded into an account: its pilots, saves and notes move (missed ones are caught by sweep)
  const merged = /^([A-Za-z0-9_-]{1,64}) ([A-Za-z0-9_-]{1,64})$/.exec(res.headers.get('Froglet-Merged') || '');
  if (!merged) return res;
  try {
    if (hooks.mergeUser) await hooks.mergeUser(env, merged[1], merged[2]);
  } catch (e) {
    console.error('merge', e && e.stack);
  }
  const out = new Response(res.body, res);
  out.headers.delete('Froglet-Merged');
  return out;
}

export async function authenticate(request, env) {
  if (!froglet(env)) return own.authenticate(request, env);
  const token = own.tokenOf(request);
  if (!token) return null;
  let me;
  try {
    me = await env.ACCOUNTS.session(token);
  } catch (e) {
    console.error('accounts', e && e.stack);
    throw unavailable("Sign-in isn't answering. Try again in a minute.");
  }
  if (!me && (await onItsWay(env, token))) throw unavailable(NOT_YET);
  return me;
}

/** Players' display names and avatars; an id nobody holds is left out. */
export async function profiles(env, ids) {
  ids = [...new Set(ids)].filter((i) => /^[A-Za-z0-9_-]{1,64}$/.test(i)).slice(0, 100);
  if (!ids.length) return {};
  let rows = [];
  try {
    if (froglet(env)) rows = await env.ACCOUNTS.profiles(ids);
    else if (env.DB)
      rows = (
        await env.DB.prepare(`SELECT id, name, avatar, guest FROM users WHERE id IN (${ids.map(() => '?').join(',')})`)
          .bind(...ids)
          .all()
      ).results;
  } catch {
    /* no users table yet, or no answer: names stay blank, as on a page that cannot see profiles */
  }
  return Object.fromEntries(
    rows.map((r) => [r.id, { name: String(r.name || ''), avatar: String(r.avatar || ''), guest: !!r.guest }]),
  );
}

export async function userOf(env, provider, subject) {
  if (froglet(env)) return env.ACCOUNTS.userOf(provider, subject);
  const r = await env.DB.prepare('SELECT user_id FROM identities WHERE provider = ? AND subject = ?')
    .bind(provider, subject)
    .first();
  return r ? r.user_id : null;
}

/** Once a day. With the Froglet login, sessions and idle guests are swept there; here, any guest folded into an account
 *  in the last three days whose things did not move at the time moves now (moving twice does nothing). */
export async function sweep(env, hooks = {}) {
  if (!froglet(env)) return own.sweepAuth(env);
  if (!hooks.mergeUser) return;
  for (const m of await env.ACCOUNTS.mergesSince(Date.now() - 3 * 86400000))
    await hooks.mergeUser(env, m.from_id, m.into_id);
}
