import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { MAX_VIOLATIONS } from '../src/business/index.js';
import { makeCtx } from './helpers.js';

const TO = '+15551234567';
const WORDING = 'Yes, Acme Advisors may text me market updates. Msg rates may apply. Reply STOP to opt out, HELP for help.';

async function setup() {
  const ctx = makeCtx({ now: () => Date.UTC(2026, 5, 16, 20, 0), env: { ADMIN_PASSWORD: 'pw-test-123' } }) // 4pm ET, 10am Honolulu;
  const sent = [];
  ctx.sms = { name: 'fake', live: true, supportsMms: true, async send(to, body) { sent.push({ to, body }); return { id: `f${sent.length}` }; }, verify: () => true, parseInbound: () => null };
  ctx.settings.set('sending_enabled', true, 't');
  const app = createApp(ctx);
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, key) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json() };
  };
  return { ctx, sent, call, close: () => server.close() };
}

test('business tier is closed by default', async () => {
  const s = await setup();
  try {
    assert.equal((await s.call('POST', '/api/business/apply', { name: 'Acme', email: 'a@acme.test', acceptTerms: true })).status, 403);
    assert.equal((await s.call('GET', '/api/biz/v1/me', null, 'tlb_x')).status, 503);
  } finally { s.close(); }
});

test('apply needs the terms; approve gives a hashed key; consent per business; banned content suspends', async () => {
  const s = await setup();
  try {
    s.ctx.settings.set('business_tier_enabled', true, 't');
    assert.match((await s.call('POST', '/api/business/apply', { name: 'Acme', email: 'a@acme.test' })).json.error, /terms/);
    const app = await s.call('POST', '/api/business/apply', { name: 'Acme', email: 'a@acme.test', acceptTerms: true });
    assert.equal(app.json.status, 'pending');
    const b = s.ctx.businesses.get(app.json.id);
    assert.equal(b.terms_version, 'business-terms-v1');

    const { apiKey } = s.ctx.businesses.approve(b.id);
    assert.match(apiKey, /^tlb_/);
    assert.equal(s.ctx.db.prepare('SELECT COUNT(*) n FROM business_keys WHERE key_hash = ?').get(apiKey).n, 0, 'key stored hashed');
    assert.equal((await s.call('GET', '/api/biz/v1/me', null, 'tlb_wrong')).status, 401);

    // No consent yet: blocked.
    let r = await s.call('POST', '/api/biz/v1/messages', { to: TO, body: 'Markets closed higher today.' }, apiKey);
    assert.equal(r.json.status, 'blocked');
    assert.equal(r.json.reason, 'no_consent');

    assert.equal((await s.call('POST', '/api/biz/v1/subscribers', { phone: TO, consentWording: 'yes' }, apiKey)).status, 400);
    assert.equal((await s.call('POST', '/api/biz/v1/subscribers', { phone: TO, consentWording: WORDING }, apiKey)).status, 200);
    assert.equal(s.ctx.consent.has(TO, 'service'), false, 'business consent is not service consent');
    r = await s.call('POST', '/api/biz/v1/messages', { to: TO, body: 'Markets closed higher today.' }, apiKey);
    assert.equal(r.json.status, 'sent');
    assert.equal(s.sent.length, 1);
    assert.equal((await s.call('GET', '/api/biz/v1/me', null, apiKey)).json.subscribers, 1);

    for (let i = 1; i <= MAX_VIOLATIONS; i++) {
      r = await s.call('POST', '/api/biz/v1/messages', { to: TO, body: 'Guaranteed returns on $XYZ, buy now!!!' }, apiKey);
      assert.equal(r.status, 422);
    }
    assert.match(r.json.error, /suspended/);
    assert.equal(s.ctx.businesses.get(b.id).status, 'suspended');
    assert.equal((await s.call('GET', '/api/biz/v1/me', null, apiKey)).status, 403);
    assert.equal(s.sent.length, 1, 'nothing banned was sent');

    s.ctx.businesses.reinstate(b.id);
    // Their subscriber opts out of this business: blocked again, and they can't re-add the number.
    await s.call('DELETE', `/api/biz/v1/subscribers/${encodeURIComponent(TO)}`, null, apiKey);
    r = await s.call('POST', '/api/biz/v1/messages', { to: TO, body: 'Markets closed higher today.' }, apiKey);
    assert.equal(r.json.status, 'blocked');
    assert.equal((await s.call('POST', '/api/biz/v1/subscribers', { phone: TO, consentWording: WORDING }, apiKey)).status, 409);
  } finally { s.close(); }
});

test('a member STOP blocks every business too', async () => {
  const s = await setup();
  try {
    s.ctx.settings.set('business_tier_enabled', true, 't');
    const b = s.ctx.businesses.apply({ name: 'Acme', email: 'a@acme.test', acceptTerms: true });
    const { apiKey } = s.ctx.businesses.approve(b.id);
    await s.call('POST', '/api/biz/v1/subscribers', { phone: TO, consentWording: WORDING }, apiKey);
    s.ctx.consent.optOut(TO, 'sms');
    const r = await s.call('POST', '/api/biz/v1/messages', { to: TO, body: 'Hello from Acme.' }, apiKey);
    assert.equal(r.json.reason, 'opted_out');
  } finally { s.close(); }
});
