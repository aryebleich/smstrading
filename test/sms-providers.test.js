import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createApp } from '../src/app.js';
import { androidProvider } from '../src/sms/android.js';
import { telnyxProvider } from '../src/sms/telnyx.js';
import { createSms } from '../src/sms/index.js';
import { twilioProvider, twilioSignature } from '../src/sms/twilio.js';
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
  assert.throws(() => createSms({ provider: 'twilio', twilio: {} }), /TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN/);
  assert.throws(() => createSms({ provider: 'twilio', twilio: { accountSid: 'AC1', authToken: 't' } }), /TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID/);
  assert.throws(() => createSms({ provider: 'carrier-pigeon' }), /Unknown SMS_PROVIDER/);
  assert.equal(createSms({ provider: 'mock' }).live, false);
  assert.throws(() => telnyxProvider({ apiKey: 'k', from: 'f', publicKey: 'c2hvcnQ=' }), /Ed25519/);
});

// ---------- Twilio

test('twilio: signature matches Twilio\'s documented example', () => {
  // Reference vector from Twilio's own request-validation tests.
  const sig = twilioSignature('12345', 'https://mycompany.com/myapp.php?foo=1&bar=2', {
    CallSid: 'CA1234567890ABCDE', Caller: '+14158675309', Digits: '1234', From: '+14158675309', To: '+18005551212',
  });
  assert.equal(sig, 'RSOYDt4T1cUTdK1PDd93/VVr8B8=');
});

test('twilio: sends form-encoded with messaging service, MMS and status callback', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url, opts }); return new Response(JSON.stringify({ sid: 'SM1' }), { status: 201 }); };
  const p = twilioProvider({ accountSid: 'AC1', authToken: 't', messagingServiceSid: 'MG1' }, { fetchImpl });
  assert.deepEqual(await p.send(PHONE, 'hi', { media: ['https://x.test/c.png'], statusCallback: 'https://x.test/sms/status' }), { id: 'SM1' });
  assert.equal(calls[0].url, 'https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json');
  const form = new URLSearchParams(calls[0].opts.body);
  assert.equal(form.get('MessagingServiceSid'), 'MG1');
  assert.equal(form.get('From'), null);
  assert.equal(form.get('MediaUrl'), 'https://x.test/c.png');
  assert.equal(form.get('StatusCallback'), 'https://x.test/sms/status');
});

test('twilio: signed inbound and delivery receipts; forged rejected; errors never echo bodies', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push(new URLSearchParams(opts.body));
    return new Response(JSON.stringify({ sid: `SM${calls.length}` }), { status: 201 });
  };
  const ctx = makeCtx({ now: Date.now });
  ctx.settings.set('sending_enabled', true, 'test');
  addUser(ctx);
  await serve(ctx, async (base) => {
    ctx.sms = twilioProvider({ accountSid: 'AC1', authToken: 'tok', from: '+15550009999', publicUrl: base }, { fetchImpl });
    const post = async (path, params, sig) => {
      const r = await fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': sig ?? twilioSignature('tok', base + path, params) },
        body: new URLSearchParams(params).toString(),
      });
      await settle();
      return r;
    };
    const r = await post('/sms/inbound', { MessageSid: 'SMin1', From: PHONE, To: '+15550009999', Body: 'PRICE AAPL', NumMedia: '0' });
    assert.equal(r.status, 200);
    assert.equal(await r.text(), '<Response/>');
    assert.match(calls[0].get('Body'), /^AAPL \$/);
    assert.equal((await post('/sms/inbound', { MessageSid: 'SMin2', From: PHONE, Body: 'BUY 1 AAPL' }, 'AAAA')).status, 403);

    assert.equal((await post('/sms/status', { MessageSid: 'SM1', MessageStatus: 'delivered' })).status, 200);
    assert.equal(ctx.db.prepare("SELECT status FROM messages WHERE provider_message_id = 'SM1'").get().status, 'delivered');
    await post('/sms/status', { MessageSid: 'SM1', MessageStatus: 'sent' });
    assert.equal(ctx.db.prepare("SELECT status FROM messages WHERE provider_message_id = 'SM1'").get().status, 'delivered', 'late "sent" does not undo "delivered"');
  });

  const failing = twilioProvider({ accountSid: 'AC1', authToken: 't', from: '+1' }, {
    fetchImpl: async () => new Response(JSON.stringify({ code: 21610, message: 'secret body text here' }), { status: 400 }),
  });
  await assert.rejects(failing.send(PHONE, 'secret body text here'), (e) => e.code === 21610 && !e.message.includes('secret'));
});

test('telnyx: delivery receipt records the real cost', async () => {
  const f = async () => new Response(JSON.stringify({ data: { id: 'tx1' } }), { status: 200 });
  const { pub, sign } = telnyxKeys();
  const ctx = makeCtx({ now: Date.now });
  ctx.sms = telnyxProvider({ apiKey: 'KEY', from: '+15550009999', publicKey: pub }, { fetchImpl: f });
  ctx.settings.set('sending_enabled', true, 'test');
  addUser(ctx);
  const r = await ctx.outbound.send({ to: PHONE, body: 'hello', kind: 'reply' });
  assert.equal(r.status, 'sent');
  await serve(ctx, async (base) => {
    const raw = JSON.stringify({ data: { event_type: 'message.finalized', payload: { id: 'tx1', to: [{ status: 'delivered' }], cost: { amount: '0.0040', currency: 'USD' } } } });
    assert.equal((await fetch(`${base}/sms/inbound`, { method: 'POST', headers: sign(raw), body: raw })).status, 200);
  });
  const row = ctx.db.prepare("SELECT status, cost_microusd FROM messages WHERE provider_message_id = 'tx1'").get();
  assert.deepEqual({ ...row }, { status: 'delivered', cost_microusd: 4000 });
  assert.equal(ctx.db.prepare('SELECT cost_microusd FROM spend_daily').get().cost_microusd, 4000);
});

test('android: MMS becomes a link; delivery and failure receipts update the log', async () => {
  const f = fakeFetch();
  const ctx = makeCtx({ now: Date.now });
  ctx.sms = androidProvider({ url: 'https://gw.test', username: 'u', password: 'p', signingKey: 'k3y' }, { fetchImpl: f });
  ctx.settings.set('sending_enabled', true, 'test');
  addUser(ctx);
  await ctx.outbound.send({ to: PHONE, body: 'AAPL 5-day chart', kind: 'reply', media: ['https://x.test/c/abc.png'] });
  assert.equal(f.calls[0].body.textMessage.text, 'AAPL 5-day chart\nhttps://x.test/c/abc.png');
  ctx.db.prepare("UPDATE messages SET provider_message_id = 'a1' WHERE direction = 'out'").run();
  await serve(ctx, async (base) => {
    const { raw, headers } = androidSigned({ event: 'sms:failed', payload: { messageId: 'a1', reason: 'RESULT_ERROR_GENERIC_FAILURE' } }, 'k3y');
    assert.equal((await fetch(`${base}/sms/inbound`, { method: 'POST', headers, body: raw })).status, 200);
  });
  const row = ctx.db.prepare("SELECT status, error_code FROM messages WHERE provider_message_id = 'a1'").get();
  assert.deepEqual({ ...row }, { status: 'failed', error_code: 'device_failed' });
});

test('mock: fixture numbers fail and the failure is logged without the body', async () => {
  const ctx = makeCtx();
  const { mockProvider } = await import('../src/sms/mock.js');
  ctx.sms = mockProvider({ failNumbers: [PHONE] });
  const r = await ctx.outbound.send({ to: PHONE, body: 'hello', kind: 'reply' });
  assert.equal(r.status, 'failed');
  assert.equal(ctx.db.prepare('SELECT error_code FROM messages').get().error_code, 'mock_fail');
});

test('telnyx without public key: webhooks checked by API lookup; fakes and replays rejected', async () => {
  const OURS = '+15550009999';
  const store = new Map(); // what Telnyx really holds
  const sent = [];
  const f = async (url, opts = {}) => {
    const m = url.match(/\/v2\/messages\/([\w-]+)$/);
    if (m) {
      assert.equal(opts.headers.Authorization, 'Bearer KEY');
      const rec = store.get(m[1]);
      return rec ? new Response(JSON.stringify({ data: rec }), { status: 200 }) : new Response('{}', { status: 404 });
    }
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ data: { id: `out-${sent.length}xxxx` } }), { status: 200 });
  };
  const ctx = makeCtx({ now: Date.now });
  ctx.sms = telnyxProvider({ apiKey: 'KEY', from: OURS }, { fetchImpl: f });
  assert.equal(ctx.sms.canVerify, true);
  assert.equal(ctx.sms.verifyMode, 'api-lookup');
  ctx.settings.set('sending_enabled', true, 'test');
  addUser(ctx);
  const real = (id, text, extra = {}) => store.set(id, {
    id, direction: 'inbound', text, from: { phone_number: PHONE }, to: [{ phone_number: OURS }],
    received_at: new Date().toISOString(), ...extra,
  });
  await serve(ctx, async (base) => {
    const post = async (body) => {
      const raw = JSON.stringify(body);
      const r = await fetch(`${base}/sms/inbound`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw });
      await settle();
      return r.status;
    };
    real('msg-00000001', 'BUY 2 KO');
    assert.equal(await post(telnyxEvent(PHONE, 'BUY 2 KO', 'msg-00000001')), 200);
    assert.match(sent.at(-1).text, /Reply YES <PIN>/);

    // Posted text differs from what Telnyx holds: the Telnyx copy wins.
    real('msg-00000002', 'NO');
    assert.equal(await post(telnyxEvent(PHONE, 'YES 1234', 'msg-00000002')), 200);
    assert.equal(sent.at(-1).text, 'Order cancelled.');

    // Unknown id (made up by a faker) is refused.
    assert.equal(await post(telnyxEvent(PHONE, 'SELL ALL KO', 'msg-fake0001')), 403);
    // Real message but to another number, or an old one, is refused.
    real('msg-00000003', 'PRICE KO', { to: [{ phone_number: '+15550001111' }] });
    assert.equal(await post(telnyxEvent(PHONE, 'PRICE KO', 'msg-00000003')), 403);
    real('msg-00000004', 'PRICE KO', { received_at: new Date(Date.now() - 3600_000).toISOString() });
    assert.equal(await post(telnyxEvent(PHONE, 'PRICE KO', 'msg-00000004')), 403);
    // Bad ids never reach the API.
    assert.equal(await post(telnyxEvent(PHONE, 'x', '../../v2/x')), 403);

    // Delivery receipt: status read from the Telnyx copy.
    const r = await ctx.outbound.send({ to: PHONE, body: 'hello', kind: 'reply' });
    const outId = ctx.db.prepare('SELECT provider_message_id id FROM messages ORDER BY id DESC LIMIT 1').get().id;
    assert.equal(r.status, 'sent');
    store.set(outId, { id: outId, direction: 'outbound', from: { phone_number: OURS }, to: [{ status: 'delivered' }], cost: { amount: '0.004', currency: 'USD' } });
    assert.equal(await post({ data: { event_type: 'message.finalized', payload: { id: outId, to: [{ status: 'delivery_failed' }] } } }), 200);
    assert.equal(ctx.db.prepare('SELECT status FROM messages WHERE provider_message_id = ?').get(outId).status, 'delivered');
  });
});

test('telnyx without public key: phone-line webhooks are still refused', () => {
  const p = telnyxProvider({ apiKey: 'KEY', from: '+15550009999' });
  assert.equal(p.verify({ get: () => undefined }), false);
});
