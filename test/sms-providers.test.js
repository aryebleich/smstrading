import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createApp } from '../src/app.js';
import { androidProvider } from '../src/sms/android.js';
import { telnyxProvider } from '../src/sms/telnyx.js';
import { createSms } from '../src/sms/index.js';
import { makeCtx, addUser } from './helpers.js';

const PHONE = '+15551234567';

function fakeFetch() {
  const calls = [];
  const fn = async (url, opts) => { calls.push({ url, opts, body: JSON.parse(opts.body) }); return new Response('{}', { status: 200 }); };
  fn.calls = calls;
  return fn;
}

async function serve(ctx, fn) {
  const server = createApp(ctx).listen(0);
  await new Promise((r) => server.once('listening', r));
  try { await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}
const settle = () => new Promise((r) => setTimeout(r, 50));

// ---------- Android gateway

function androidSigned(body, key, ts = Math.floor(Date.now() / 1000)) {
  const raw = JSON.stringify(body);
  const sig = crypto.createHmac('sha256', key).update(raw + ts).digest('hex');
  return { raw, headers: { 'Content-Type': 'application/json', 'X-Signature': sig, 'X-Timestamp': String(ts) } };
}
const androidEvent = (from, text, id = 'msg_1') => ({
  id: 'evt_1', webhookId: 'smstrading-inbound', event: 'sms:received', deviceId: 'dev1',
  payload: { messageId: id, sender: from, recipient: '+15550009999', simNumber: 1, message: text, receivedAt: '2026-12-14T10:00:00.000Z' },
});

test('android: sends with basic auth and the gateway body format', async () => {
  const f = fakeFetch();
  const p = androidProvider({ url: 'https://api.sms-gate.app/3rdparty/v1/', username: 'u', password: 'p' }, { fetchImpl: f });
  await p.send('+15551234567', 'hi');
  assert.equal(f.calls[0].url, 'https://api.sms-gate.app/3rdparty/v1/message');
  assert.equal(f.calls[0].opts.headers.Authorization, `Basic ${Buffer.from('u:p').toString('base64')}`);
  assert.deepEqual(f.calls[0].body, { textMessage: { text: 'hi' }, phoneNumbers: ['+15551234567'] });
});

test('android: full inbound flow, signature check, and retry dedupe', async () => {
  const f = fakeFetch();
  const ctx = makeCtx({ now: Date.now });
  ctx.sms = androidProvider({ url: 'https://gw.test', username: 'u', password: 'p', signingKey: 'k3y' }, { fetchImpl: f });
  addUser(ctx);
  await serve(ctx, async (base) => {
    const post = (b, headers) => fetch(`${base}/sms/inbound`, { method: 'POST', headers, body: b });

    // Sending is OFF by default: a real provider gets nothing until Admin turns it on.
    let off = androidSigned(androidEvent(PHONE, 'PRICE AAPL', 'msg_0'), 'k3y');
    assert.equal((await post(off.raw, off.headers)).status, 200);
    await settle();
    assert.equal(f.calls.length, 0, 'kill switch holds');
    ctx.settings.set('sending_enabled', true, 'test');

    let { raw, headers } = androidSigned(androidEvent(PHONE, 'PRICE AAPL'), 'k3y');
    assert.equal((await post(raw, headers)).status, 200);
    await settle();
    assert.match(f.calls[0].body.textMessage.text, /^AAPL \$/);
    assert.deepEqual(f.calls[0].body.phoneNumbers, [PHONE]);

    assert.equal((await post(raw, headers)).status, 200); // provider retry
    await settle();
    assert.equal(f.calls.length, 1, 'retried webhook is ignored');

    ({ raw, headers } = androidSigned(androidEvent(PHONE, 'BUY 1 AAPL', 'msg_2'), 'wrong-key'));
    assert.equal((await post(raw, headers)).status, 403);

    ({ raw, headers } = androidSigned(androidEvent(PHONE, 'BUY 1 AAPL', 'msg_3'), 'k3y', Math.floor(Date.now() / 1000) - 600));
    assert.equal((await post(raw, headers)).status, 403, 'stale timestamp rejected');
  });
});

// ---------- Telnyx

function telnyxKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
  const sign = (raw, ts = Math.floor(Date.now() / 1000)) => ({
    'Content-Type': 'application/json',
    'telnyx-timestamp': String(ts),
    'telnyx-signature-ed25519': crypto.sign(null, Buffer.from(`${ts}|${raw}`), privateKey).toString('base64'),
  });
  return { pub, sign };
}
const telnyxEvent = (from, text, id) => ({
  data: {
    event_type: 'message.received', id: `evt_${id}`, record_type: 'event',
    payload: { id, direction: 'inbound', type: 'SMS', text, from: { phone_number: from }, to: [{ phone_number: '+15550009999' }] },
  },
});

test('telnyx: sends with bearer auth', async () => {
  const f = fakeFetch();
  const p = telnyxProvider({ apiKey: 'KEY', from: '+15550009999', messagingProfileId: 'mp1' }, { fetchImpl: f });
  await p.send(PHONE, 'hello');
  assert.equal(f.calls[0].url, 'https://api.telnyx.com/v2/messages');
  assert.equal(f.calls[0].opts.headers.Authorization, 'Bearer KEY');
  assert.deepEqual(f.calls[0].body, { from: '+15550009999', to: PHONE, text: 'hello', messaging_profile_id: 'mp1' });
});

test('telnyx: signed trade flow works, forged webhooks rejected', async () => {
  const f = fakeFetch();
  const { pub, sign } = telnyxKeys();
  const ctx = makeCtx({ now: Date.now });
  ctx.sms = telnyxProvider({ apiKey: 'KEY', from: '+15550009999', publicKey: pub }, { fetchImpl: f });
  ctx.settings.set('sending_enabled', true, 'test');
  addUser(ctx);
  await serve(ctx, async (base) => {
    const send = async (text, id, headersFn = sign) => {
      const raw = JSON.stringify(telnyxEvent(PHONE, text, id));
      const r = await fetch(`${base}/sms/inbound`, { method: 'POST', headers: headersFn(raw), body: raw });
      await settle();
      return r.status;
    };
    assert.equal(await send('BUY 2 KO', 'm1'), 200);
    assert.match(f.calls.at(-1).body.text, /Reply YES <PIN>/);
    assert.equal(await send('YES 1234', 'm2'), 200);
    assert.match(f.calls.at(-1).body.text, /^Bought 2 KO/);

    const forged = (raw) => ({ ...sign(raw), 'telnyx-signature-ed25519': Buffer.alloc(64).toString('base64') });
    assert.equal(await send('SELL ALL KO', 'm3', forged), 403);
    // Signature over a different body must not validate this one.
    const other = sign(JSON.stringify(telnyxEvent(PHONE, 'PRICE KO', 'm4')));
    assert.equal(await send('SELL ALL KO', 'm5', () => other), 403);
  });
  assert.equal(ctx.db.prepare('SELECT qty FROM positions').get().qty, 2);
});

test('provider config errors are clear', () => {
  assert.throws(() => createSms({ provider: 'telnyx', telnyx: {} }), /TELNYX_API_KEY, TELNYX_FROM_NUMBER/);
  assert.throws(() => createSms({ provider: 'android', android: { url: 'x' } }), /ANDROID_SMS_USERNAME, ANDROID_SMS_PASSWORD/);
  assert.throws(() => createSms({ provider: 'twilio' }), /Unknown SMS_PROVIDER/);
  assert.throws(() => telnyxProvider({ apiKey: 'k', from: 'f', publicKey: 'c2hvcnQ=' }), /Ed25519/);
});
