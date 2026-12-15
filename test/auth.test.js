import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { makeCtx, addUser } from './helpers.js';

const CLIENT = 'cid.apps.googleusercontent.com';
const idToken = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

async function setup({ env = {}, google } = {}) {
  const fetchImpl = async (url, opts) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    const body = new URLSearchParams(opts.body);
    assert.ok(body.get('code_verifier'), 'PKCE verifier sent');
    return { ok: true, json: async () => ({ id_token: idToken(google(body)) }) };
  };
  const ctx = makeCtx({ fetchImpl, env: { ADMIN_PASSWORD: 'pw-test-123', GOOGLE_CLIENT_ID: CLIENT, GOOGLE_CLIENT_SECRET: 'sec', ...env } });
  const server = await new Promise((r) => { const s = createApp(ctx).listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method, redirect: 'manual',
      headers: { 'Content-Type': 'application/json', Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const [k, v] = kv.split('=');
      if (v) jar[k] = v; else delete jar[k];
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* html or redirect */ }
    return { status: res.status, json, location: res.headers.get('location') };
  };
  /** Run the Google round trip: start, then come back with a code and the state Google echoes. */
  const google_ = async (forWhat = 'member') => {
    const start = await call('GET', `/auth/google${forWhat === 'admin' ? '?for=admin' : ''}`);
    assert.equal(start.status, 302);
    const u = new URL(start.location);
    assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
    ctx.lastNonce = u.searchParams.get('nonce');
    return call('GET', `/auth/google/callback?code=abc&state=${u.searchParams.get('state')}`);
  };
  return { ctx, call, jar, google: google_, close: () => server.close() };
}
const claims = (ctx, over = {}) => ({ iss: 'https://accounts.google.com', aud: CLIENT, exp: Math.floor(Date.now() / 1000) + 600, nonce: ctx.lastNonce, sub: 'g-1', email: 'ada@example.test', email_verified: true, ...over });

test('email sign-up, then the phone links it; email login then opens the dashboard', async () => {
  const s = await setup();
  try {
    assert.equal((await s.call('POST', '/api/account/signup', { email: 'ada@example.test', password: 'short' })).status, 400);
    let r = await s.call('POST', '/api/account/signup', { email: 'Ada@Example.test', password: 'long-enough-pw' });
    assert.deepEqual([r.status, r.json.linked], [200, false]);
    assert.equal((await s.call('GET', '/api/me')).status, 401, 'no member session before the phone is proven');
    assert.equal((await s.call('GET', '/api/account')).json.email, 'ada@example.test');
    assert.equal((await s.call('POST', '/api/account/signup', { email: 'ada@example.test', password: 'long-enough-pw' })).status, 409);

    addUser(s.ctx, '+15551234567', '1234');
    assert.equal((await s.call('POST', '/api/login', { phone: '+15551234567', pin: '1234' })).status, 200);
    assert.equal((await s.call('GET', '/api/account')).json.linked, true);

    await s.call('POST', '/api/logout', {});
    assert.equal((await s.call('POST', '/api/account/login', { email: 'ada@example.test', password: 'wrong-password' })).status, 401);
    r = await s.call('POST', '/api/account/login', { email: 'ADA@example.test', password: 'long-enough-pw' });
    assert.equal(r.json.linked, true);
    assert.equal((await s.call('GET', '/api/me')).json.phone, '+15551234567');
  } finally { s.close(); }
});

test('Google sign-in: checks state, nonce and audience; a Google login takes over an unverified email', async () => {
  let s = await setup({ google: () => claims(s.ctx) });
  try {
    // Someone registered the email first with a password and linked their own phone.
    await s.call('POST', '/api/account/signup', { email: 'ada@example.test', password: 'attacker-pw-1' });
    addUser(s.ctx, '+15550009999', '9999');
    await s.call('POST', '/api/login', { phone: '+15550009999', pin: '9999' });
    await s.call('POST', '/api/logout', {});

    const r = await s.google();
    assert.equal(r.location, '/#account');
    const acc = (await s.call('GET', '/api/account')).json;
    assert.deepEqual([acc.email, acc.google, acc.linked], ['ada@example.test', true, false]);
    assert.equal((await s.call('POST', '/api/account/login', { email: 'ada@example.test', password: 'attacker-pw-1' })).status, 401, 'old password removed');

    // Forged state is refused.
    const bad = await s.call('GET', '/auth/google/callback?code=abc&state=forged');
    assert.match(bad.location, /signin_error/);
  } finally { s.close(); }

  s = await setup({ google: () => claims(s.ctx, { aud: 'someone-else' }) });
  try { assert.match((await s.google()).location, /signin_error=Google/); } finally { s.close(); }
  s = await setup({ google: () => claims(s.ctx, { nonce: 'replayed' }) });
  try { assert.match((await s.google()).location, /signin_error/); } finally { s.close(); }
});

test('admin: email + password when ADMIN_EMAIL is set, and Google only for that email', async () => {
  let s = await setup({ env: { ADMIN_EMAIL: 'Owner@Example.test' }, google: () => claims(s.ctx, { email: 'owner@example.test' }) });
  try {
    const H = { 'X-Admin': '1' };
    assert.deepEqual((await s.call('GET', '/admin/api/login-options')).json, { email: true, google: true });
    assert.equal((await s.call('POST', '/admin/api/login', { password: 'pw-test-123' }, H)).status, 401, 'email required');
    assert.equal((await s.call('POST', '/admin/api/login', { email: 'x@example.test', password: 'pw-test-123' }, H)).status, 401);
    assert.equal((await s.call('POST', '/admin/api/login', { email: 'owner@example.test', password: 'pw-test-123' }, H)).status, 200);
    assert.equal((await s.call('GET', '/admin/api/dashboard')).status, 200);
    delete s.jar.aid;
    assert.equal((await s.call('GET', '/admin/api/dashboard')).status, 401);
    assert.equal((await s.google('admin')).location, '/admin');
    assert.equal((await s.call('GET', '/admin/api/dashboard')).status, 200);
  } finally { s.close(); }

  s = await setup({ env: { ADMIN_EMAIL: 'owner@example.test' }, google: () => claims(s.ctx, { email: 'other@example.test' }) });
  try {
    assert.match((await s.google('admin')).location, /^\/admin\?signin_error=/);
    assert.equal((await s.call('GET', '/admin/api/dashboard')).status, 401);
  } finally { s.close(); }
});
