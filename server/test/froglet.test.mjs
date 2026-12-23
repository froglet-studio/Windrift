// The one Froglet login (server/src/accounts.js): with the switch on, this Worker passes sign-in to Froglet's accounts
// service and asks it who is who. The service here is a stand-in with the same answers (froglet-tools, accounts/,
// tests the real one with these calls: accounts/test/oidc.test.mjs, "Windrift's Worker passes ...").
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './d1.mjs';
import * as accounts from '../src/accounts.js';
import { sha256 } from '../src/auth/crypto.js';
import { d1Docs } from '../src/store.js';

const API = 'https://tumult-api.example';
const HOME = 'https://tumult.froglet.games';
const T1 = 'a'.repeat(43);
const T2 = 'b'.repeat(43);

function service() {
  const s = { sessions: new Map(), users: new Map(), got: [], merges: [], down: false };
  const up = () => {
    if (s.down) throw new Error('the service is away');
  };
  s.next = () => new Response('{}', { status: 200 });
  s.binding = {
    game: async (request, clients) => (up(), s.got.push({ request, clients }), s.next(request)),
    session: async (t) => (up(), s.sessions.get(t) || null),
    profiles: async (ids) => (up(), ids.map((i) => s.users.get(i)).filter(Boolean)),
    userOf: async (p, x) => (up(), p === 'cosmicshore' && x === 'ugs-1' ? 'u_ana' : null),
    mergesSince: async () => s.merges,
  };
  return s;
}
function setup(extra = {}) {
  const s = service();
  const env = {
    DB: fakeD1(['0001_store.sql', '0002_auth.sql', '0003_profile.sql']),
    FROGLET_LOGIN: 'on',
    ACCOUNTS: s.binding,
    GOOGLE_CLIENT_ID: 'gid',
    GOOGLE_CLIENT_SECRET: 'gsecret',
    CS_SYNC_SECRET: 'never passed on',
    ...extra,
  };
  const ask = (method, path, token) =>
    new Request(API + path, {
      method,
      headers: { Origin: HOME, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    });
  return { s, env, ask, docs: d1Docs(env.DB) };
}
const old = async (env, token, ago) => {
  env.DB.raw.exec(
    "INSERT OR IGNORE INTO users (id, name, guest, created_at, seen_at) VALUES ('u_old', 'Guest 1', 1, 1, 1)",
  );
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), 'u_old', Date.now() - ago, Date.now() + 1e9)
    .run();
};

test('the switch: off, or with no service bound, this Worker signs people in itself', async () => {
  for (const extra of [{ FROGLET_LOGIN: '' }, { ACCOUNTS: undefined }]) {
    const t = setup(extra);
    assert.equal(accounts.froglet(t.env), false);
    const r = await (await accounts.handleAuth(t.ask('POST', '/auth/guest'), t.env, {}, {})).json();
    const me = await accounts.authenticate(t.ask('GET', '/api/me', r.token), t.env);
    assert.equal(me.userId, r.user.id);
    assert.equal((await accounts.profiles(t.env, [r.user.id]))[r.user.id].name, r.user.name);
    assert.equal(t.s.got.length, 0);
  }
});

test('on: a request goes over whole, with our Google and Discord clients and no other secret', async () => {
  const t = setup();
  const req = t.ask('GET', '/auth/providers');
  assert.equal((await accounts.handleAuth(req, t.env, {}, {})).status, 200);
  assert.equal(t.s.got[0].request, req);
  assert.deepEqual(t.s.got[0].clients, {
    GOOGLE_CLIENT_ID: 'gid',
    GOOGLE_CLIENT_SECRET: 'gsecret',
    DISCORD_CLIENT_ID: '',
    DISCORD_CLIENT_SECRET: '',
  });
  t.s.sessions.set(T1, { userId: 'u_ana', guest: false, name: 'Ana', avatar: '' });
  t.s.users.set('u_ana', { id: 'u_ana', name: 'Ana', avatar: 'p:FOX', guest: false });
  assert.equal((await accounts.authenticate(t.ask('GET', '/api/me', T1), t.env)).userId, 'u_ana');
  const ws = new Request(API + '/api/lobby?session=' + T1);
  assert.equal(
    (await accounts.authenticate(ws, t.env)).userId,
    'u_ana',
    'a WebSocket carries its token in the address',
  );
  assert.equal(await accounts.authenticate(t.ask('GET', '/api/me', T2), t.env), null);
  assert.deepEqual(await accounts.profiles(t.env, ['u_ana', 'u_none']), {
    u_ana: { name: 'Ana', avatar: 'p:FOX', guest: false },
  });
  assert.equal(await accounts.userOf(t.env, 'cosmicshore', 'ugs-1'), 'u_ana');
});

test("a guest folded into an account brings its things, now or at the day's sweep", async () => {
  const t = setup();
  const moved = [];
  const hooks = { mergeUser: async (env, a, b) => moved.push([a, b]) };
  t.s.next = () =>
    new Response(null, { status: 302, headers: { Location: HOME + '/#x', 'Froglet-Merged': 'u_guest u_ana' } });
  const r = await accounts.handleAuth(t.ask('GET', '/auth/callback/google?code=c&state=s'), t.env, {}, hooks);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('Location'), HOME + '/#x');
  assert.equal(r.headers.get('Froglet-Merged'), null, 'nobody else is told');
  assert.deepEqual(moved, [['u_guest', 'u_ana']]);
  // moving can fail; the sign-in still counts, and the sweep catches it up
  const broken = { mergeUser: async () => Promise.reject(new Error('busy')) };
  assert.equal((await accounts.handleAuth(t.ask('GET', '/auth/callback/google'), t.env, {}, broken)).status, 302);
  t.s.merges = [{ from_id: 'u_guest', into_id: 'u_ana', at: 1 }];
  await accounts.sweep(t.env, hooks);
  assert.equal(moved.length, 2);
});

test('deleting an account deletes what it kept here, and only when the service did it', async () => {
  const t = setup();
  t.s.sessions.set(T1, { userId: 'u_ana', guest: false, name: 'Ana', avatar: '' });
  const gone = [];
  const hooks = { deleteUser: async (env, id) => gone.push(id) };
  t.s.next = () => new Response('{"error":"last_frog"}', { status: 409 });
  await accounts.handleAuth(t.ask('DELETE', '/auth/me', T1), t.env, {}, hooks);
  assert.deepEqual(gone, []);
  t.s.next = () => new Response('{"deleted":true}', { status: 200 });
  await accounts.handleAuth(t.ask('DELETE', '/auth/me', T1), t.env, {}, hooks);
  assert.deepEqual(gone, ['u_ana']);
});

test('nobody is signed out by the move, or by the service being away', async () => {
  const t = setup();
  t.s.next = () => new Response('{"error":"signed_out"}', { status: 401 });
  // signed in here a minute before the switch: not copied yet, so "try again", never "unknown"
  await old(t.env, T1, 60000);
  const r = await accounts.handleAuth(t.ask('GET', '/auth/me', T1), t.env, {}, {});
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), HOME, 'the game can read why');
  await assert.rejects(accounts.authenticate(t.ask('GET', '/api/me', T1), t.env), { status: 503 });
  // hours later the copy is long done: a token the service does not know has ended
  await old(t.env, T2, 3 * 3600 * 1000);
  assert.equal((await accounts.handleAuth(t.ask('GET', '/auth/me', T2), t.env, {}, {})).status, 401);
  assert.equal(await accounts.authenticate(t.ask('GET', '/api/me', T2), t.env), null);

  t.s.down = true;
  assert.equal((await accounts.handleAuth(t.ask('GET', '/auth/me', T2), t.env, {}, {})).status, 503);
  await assert.rejects(accounts.authenticate(t.ask('GET', '/api/me', T2), t.env), { status: 503 });
  assert.equal(await accounts.authenticate(t.ask('GET', '/api/me'), t.env), null, 'no token, no question');
  assert.deepEqual(await accounts.profiles(t.env, ['u_ana']), {}, 'names stay blank');
});
