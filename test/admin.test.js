import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { handleInbound } from '../src/messaging/inbound.js';
import { makeCtx, addUser } from './helpers.js';

async function serve(ctx, fn) {
  const server = createApp(ctx).listen(0);
  await new Promise((r) => server.once('listening', r));
  try { await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}

function client(base) {
  let cookie = '';
  const call = async (path, body, headers = { 'X-Admin': '1' }) => {
    const r = await fetch(`${base}/admin/api${path}`, body === undefined ? { headers: { Cookie: cookie } } : {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers }, body: JSON.stringify(body),
    });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: r.status, body: await r.json().catch(() => null), setCookie: set };
  };
  return call;
}

test('admin is off without ADMIN_PASSWORD', async () => {
  const ctx = makeCtx({ now: Date.now });
  await serve(ctx, async (base) => {
    const r = await client(base)('/login', { password: '' });
    assert.equal(r.status, 503);
    assert.match(r.body.error, /ADMIN_PASSWORD/);
  });
});

test('admin login: wrong password, rate limit, cookie flags, X-Admin header required', async () => {
  const ctx = makeCtx({ now: Date.now, env: { ADMIN_PASSWORD: 'correct horse battery' } });
  await serve(ctx, async (base) => {
    const api = client(base);
    assert.equal((await api('/dashboard')).status, 401);
    assert.equal((await api('/login', { password: 'nope' })).status, 401);
    const ok = await api('/login', { password: 'correct horse battery' });
    assert.equal(ok.status, 200);
    assert.match(ok.setCookie, /HttpOnly; Path=\/admin; SameSite=Strict/);
    assert.equal((await api('/dashboard')).status, 200);
    assert.equal((await api('/kill', {}, {})).status, 403, 'POST without X-Admin refused');
    // A member session cookie is not an admin session.
    for (let i = 0; i < 4; i++) await api('/login', { password: 'nope' });
    assert.equal((await api('/login', { password: 'correct horse battery' })).status, 429, '5 tries per 15 minutes');
    assert.ok(ctx.audit.recent().some((a) => a.action === 'admin_login_failed'));
    assert.ok(!JSON.stringify(ctx.audit.recent()).includes('nope'), 'passwords never logged');
  });
});

test('admin: switches, kill switch, prices, members, consent lookup, dashboard numbers', async () => {
  const ctx = makeCtx({ now: Date.now, env: { ADMIN_PASSWORD: 'pw-123456' } });
  const u = addUser(ctx);
  ctx.consent.grant({ phone: u.phone, version: 'service-web-v1', source: 'web', ip: '9.9.9.9' });
  await handleInbound(ctx, { from: u.phone, body: 'PRICE AAPL' });
  await handleInbound(ctx, { from: u.phone, body: 'STOP' });
  await serve(ctx, async (base) => {
    const api = client(base);
    await api('/login', { password: 'pw-123456' });

    const settings = (await api('/settings')).body;
    assert.equal(settings.find((s) => s.key === 'sending_enabled').value, false, 'sending starts OFF');
    assert.equal((await api('/settings', { key: 'sending_enabled', value: true })).status, 200);
    assert.equal(ctx.settings.get('sending_enabled'), true);
    assert.equal((await api('/settings', { key: 'daily_spend_cap_usd', value: -1 })).status, 400);
    assert.equal((await api('/settings', { key: 'no_such', value: 1 })).status, 400);
    assert.equal((await api('/kill', {})).status, 200);
    assert.equal(ctx.settings.get('sending_enabled'), false);

    assert.equal((await api('/plans/pro', { price_cents: 1499 })).status, 200);
    assert.equal(ctx.db.prepare("SELECT price_cents FROM plans WHERE code = 'pro'").get().price_cents, 1499);
    assert.equal((await api('/plans/pro', { price_cents: 9.5 })).status, 400, 'whole cents only');
    assert.equal((await api('/plans/free', { price_cents: 500 })).status, 200);
    assert.equal(ctx.db.prepare("SELECT price_cents FROM plans WHERE code = 'free'").get().price_cents, 0, 'free stays free');
    assert.equal((await api('/packs/t5000', { name: '5,000 texts', texts: 5000, price_cents: 3000 })).status, 200);
    assert.equal((await api('/prices')).body.packs.length, 3);

    const members = (await api('/members?q=4567')).body;
    assert.equal(members.length, 1);
    assert.equal(members[0].phone, '•••-•••-4567', 'phones masked in lists');

    const c = (await api(`/consent?phone=${encodeURIComponent('(555) 123-4567')}`)).body;
    assert.equal(c.optedOut, true);
    assert.equal(c.consents[0].wording_version, 'service-web-v1');
    assert.equal(c.consents[0].ip, '9.9.9.9');
    assert.deepEqual(c.recentMessages.map((m) => m.kind).sort(), ['inbound', 'inbound', 'optout_confirm', 'reply']);
    assert.ok(!JSON.stringify(c).includes('AAPL'), 'no message content anywhere');

    const d = (await api('/dashboard')).body;
    assert.equal(d.members.total, 1);
    assert.equal(d.optouts.last30d, 1);
    assert.equal(d.optouts.currentlyOptedOut, 1);
    assert.equal(d.messages.last30d.inbound, 2);
    assert.equal(d.sending.enabled, false);

    const audit = (await api('/audit')).body.map((a) => a.action);
    for (const a of ['kill_switch', 'setting_changed', 'plan_updated', 'pack_updated', 'consent_lookup']) assert.ok(audit.includes(a), a);
  });
});

test('admin page and security headers', async () => {
  const ctx = makeCtx({ now: Date.now });
  await serve(ctx, async (base) => {
    const r = await fetch(`${base}/admin`);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /STOP ALL SENDING/);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('x-powered-by'), null);
  });
});

test('owner locks need the admin password re-typed; ordinary switches do not', async () => {
  const ctx = makeCtx({ now: Date.now, env: { ADMIN_PASSWORD: 'correct horse battery' } });
  await serve(ctx, async (base) => {
    const api = client(base);
    await api('/login', { password: 'correct horse battery' });
    const rows = (await api('/settings')).body;
    assert.deepEqual(rows.filter((r) => r.owner).map((r) => r.key).sort(), ['legal_review_approved', 'leveraged_etfs_enabled', 'margin_enabled']);
    assert.equal(rows.find((r) => r.key === 'legal_review_approved').value, false);

    const refused = await api('/settings', { key: 'legal_review_approved', value: true });
    assert.equal(refused.status, 403);
    assert.equal((await api('/settings', { key: 'legal_review_approved', value: true, ownerPassword: 'wrong' })).status, 403);
    assert.equal(ctx.settings.get('legal_review_approved'), false);

    assert.equal((await api('/settings', { key: 'legal_review_approved', value: true, ownerPassword: 'correct horse battery' })).status, 200);
    assert.equal(ctx.settings.get('legal_review_approved'), true);
    assert.equal((await api('/settings', { key: 'orders_paused', value: true })).status, 200);
    const audit = ctx.db.prepare("SELECT action FROM audit_log WHERE target = 'legal_review_approved'").all().map((r) => r.action);
    assert.deepEqual(audit, ['owner_lock_refused', 'owner_lock_refused', 'setting_changed']);
  });
});
