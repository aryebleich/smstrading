import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createApp } from '../src/app.js';
import { validTwilioSignature } from '../src/sms.js';
import { makeCtx } from './helpers.js';

async function withServer(fn) {
  const ctx = makeCtx({ now: Date.now });
  const server = createApp(ctx).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base, ctx); } finally { server.close(); }
}

const post = (base, path, body, cookie) => fetch(base + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: JSON.stringify(body),
});

test('signup -> verify -> dashboard -> trade via simulator', async () => {
  await withServer(async (base, ctx) => {
    let r = await post(base, '/api/signup', { phone: '(555) 123-4567', pin: '2468', consent: true });
    assert.equal(r.status, 200);
    const code = ctx.sms.outbox.at(-1).body.match(/code: (\d{6})/)[1];

    r = await post(base, '/api/verify', { phone: '+15551234567', code: '000000' === code ? '111111' : '000000' });
    assert.equal(r.status, 400);
    r = await post(base, '/api/verify', { phone: '+15551234567', code });
    assert.equal(r.status, 200);
    const cookie = r.headers.get('set-cookie').split(';')[0];

    await post(base, '/api/dev/sms', { from: '+15551234567', body: 'BUY 3 KO' });
    r = await (await post(base, '/api/dev/sms', { from: '+15551234567', body: 'YES 2468' })).json();
    assert.match(r.reply, /Bought 3 KO/);

    const me = await (await fetch(base + '/api/me', { headers: { Cookie: cookie } })).json();
    assert.equal(me.account.positions[0].symbol, 'KO');
    assert.equal(me.orders.length, 1);

    assert.equal((await fetch(base + '/api/me')).status, 401);
    assert.equal((await post(base, '/api/login', { phone: '5551234567', pin: '9999' })).status, 401);
    assert.equal((await post(base, '/api/login', { phone: '5551234567', pin: '2468' })).status, 200);
  });
});

test('signup requires consent and a valid PIN', async () => {
  await withServer(async (base) => {
    assert.equal((await post(base, '/api/signup', { phone: '5551112222', pin: '1234' })).status, 400);
    assert.equal((await post(base, '/api/signup', { phone: '5551112222', pin: '12', consent: true })).status, 400);
    assert.equal((await post(base, '/api/signup', { phone: '12', pin: '1234', consent: true })).status, 400);
  });
});

test('inbound webhook returns TwiML', async () => {
  await withServer(async (base) => {
    const r = await fetch(base + '/sms/inbound', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: '+15550001111', Body: 'HELP' }),
    });
    assert.equal(r.headers.get('content-type'), 'text/xml; charset=utf-8');
    assert.match(await r.text(), /<Response><Message>.*Sign up at/);
  });
});

test('twilio signature check', () => {
  const token = 'tok', url = 'https://example.test/sms/inbound', params = { From: '+1', Body: 'hi' };
  const sig = crypto.createHmac('sha1', token).update(url + 'Bodyhi' + 'From+1').digest('base64');
  assert.ok(validTwilioSignature(token, url, params, sig));
  assert.ok(!validTwilioSignature(token, url, { ...params, Body: 'BUY 100 TSLA' }, sig));
  assert.ok(!validTwilioSignature(token, url, params, undefined));
});
