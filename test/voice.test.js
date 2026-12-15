import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCall } from '../src/voice/ivr.js';
import { render, clipId } from '../src/voice/twiml.js';
import { spokenSymbol, spokenOrder } from '../src/voice/speech.js';
import { numberKeys, decimalKeys } from '../src/voice/phrases.js';
import { twilioProvider, twilioSignature } from '../src/sms/twilio.js';
import { createApp } from '../src/app.js';
import { hashSecret } from '../src/core/crypto.js';
import { makeCtx, addUser } from './helpers.js';

const PHONE = '+15551234567';
const AM = Date.UTC(2026, 5, 16, 15, 0);

function voiceCtx() {
  const ctx = makeCtx({ now: () => AM });
  ctx.settings.set('phone_line_enabled', true, 'test');
  return ctx;
}
const words = (actions) => JSON.stringify(actions);

test('speech: names, spelled tickers and orders', () => {
  assert.equal(spokenSymbol('Apple'), 'AAPL');
  assert.equal(spokenSymbol('a a p l'), 'AAPL');
  assert.equal(spokenSymbol('A.A.P.L.'), 'AAPL');
  assert.equal(spokenSymbol('the S and P 500'), 'SPY');
  assert.equal(spokenSymbol('nvda'), 'NVDA');
  assert.equal(spokenSymbol('what a lovely day'), null);
  assert.equal(spokenOrder('Buy five shares of Apple.'), 'BUY 5 AAPL');
  assert.equal(spokenOrder('sell all Tesla'), 'SELL ALL TSLA');
  assert.equal(spokenOrder('buy 100 dollars of nvidia'), 'BUY $100 NVDA');
  assert.equal(spokenOrder('buy $250 of microsoft'), 'BUY $250 MSFT');
  assert.equal(spokenOrder('buy lots of apple'), null);
  assert.equal(spokenOrder('hello there'), null);
});

test('yiddish numbers in spoken order', () => {
  assert.deepEqual(numberKeys(25), ['n:5', 'w:and', 'n:20']);
  assert.deepEqual(numberKeys(21), ['n:1c', 'w:and', 'n:20']);
  assert.deepEqual(numberKeys(1250), ['n:1000', 'n:2', 'n:100', 'n:50']);
  assert.deepEqual(decimalKeys(243.5), ['n:2', 'n:100', 'n:3', 'w:and', 'n:40', 'w:point', 'n:5']);
});

test('line is closed unless switched on in Admin (and sending is on for a real carrier)', async () => {
  const ctx = makeCtx();
  const r = await handleCall(ctx, { callId: 'c1', from: PHONE });
  assert.deepEqual(r.actions.at(-1), { hangup: true });
  assert.match(words(r.actions), /closed/);
});

test('non-members: spoken consent (press 1) records consent and texts a sign-up link', async () => {
  const ctx = voiceCtx();
  let r = await handleCall(ctx, { callId: 'c1', from: PHONE });
  assert.match(words(r.actions), /signup_offer/);
  r = await handleCall(ctx, { callId: 'c1', from: PHONE, digits: '1' });
  assert.match(words(r.actions), /signup_sent/);
  const c = ctx.consent.history(PHONE).consents[0];
  assert.equal(c.source, 'ivr');
  assert.match(c.wording, /Press 1 to agree/);
  assert.match(ctx.sms.outbox.at(-1).body, /sign up at https:\/\/example\.test/);

  const ctx2 = voiceCtx();
  await handleCall(ctx2, { callId: 'c2', from: '+15550001111' });
  await handleCall(ctx2, { callId: 'c2', from: '+15550001111', digits: '' }); // no key pressed
  assert.equal(ctx2.consent.has('+15550001111', 'service'), false, 'no key, no consent');
  assert.equal(ctx2.sms.outbox.length, 0);
});

test('members: plan must include the phone line', async () => {
  const ctx = voiceCtx();
  addUser(ctx);
  const r = await handleCall(ctx, { callId: 'c1', from: PHONE });
  assert.match(words(r.actions), /not_paid/);
  ctx.billing.setPlan('free', { phone_line: true }, 'admin');
  const r2 = await handleCall(ctx, { callId: 'c2', from: PHONE });
  assert.match(words(r2.actions), /main_menu/);
});

test('members: quote by speech, watchlist, account, market, trade with keypad PIN', async () => {
  const ctx = voiceCtx();
  const u = addUser(ctx);
  ctx.billing.setPlan('free', { phone_line: true }, 'admin');
  ctx.db.prepare("INSERT INTO watchlist (user_id, symbol, added_at) VALUES (?, 'TQQQ', 0)").run(u.id);
  const call = (digits, speech) => handleCall(ctx, { callId: 'c1', from: PHONE, digits, speech });
  await call();
  let r = await call('1');
  assert.equal(r.actions[0].gather.input, 'speech');
  r = await call(undefined, 'Apple');
  assert.match(words(r.actions), /"text":"apple"\},"is_at",\{"money":[\d.]+\}/);
  assert.match(words(r.actions), /"risk"/, 'risk line once per call');
  r = await call('2');
  assert.match(words(r.actions), /Leveraged fund/, 'leveraged note on TQQQ');
  assert.doesNotMatch(words(r.actions), /"risk"/, 'not repeated');
  r = await call('3');
  assert.match(words(r.actions), /account_value.*paper_note/);
  r = await call('4');
  assert.match(words(r.actions), /market_summary/);

  r = await call('5');
  r = await call(undefined, 'buy two shares of coca cola');
  assert.match(words(r.actions), /Buy 2 shares of.*"spell":"KO".*confirm_order/);
  r = await call('0000');
  assert.match(words(r.actions), /Wrong PIN/);
  await call('5');
  await call(undefined, 'buy two shares of coca cola');
  r = await call('1234');
  assert.match(words(r.actions), /Bought 2 KO/);
  assert.equal(ctx.db.prepare("SELECT qty FROM positions WHERE symbol = 'KO'").get().qty, 2);

  await call('5');
  await call(undefined, 'sell all coca cola');
  r = await call('*');
  assert.match(words(r.actions), /order_cancelled/);
  r = await call('0');
  assert.deepEqual(r.actions.at(-1), { hangup: true });
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM calls').get().n, 1);
  assert.ok(!JSON.stringify(ctx.db.prepare('SELECT * FROM calls').get()).includes('coca'), 'no transcript stored');
});

test('calls end after too many steps', async () => {
  const ctx = voiceCtx();
  addUser(ctx);
  ctx.billing.setPlan('free', { phone_line: true }, 'admin');
  let r;
  for (let i = 0; i < 45; i++) r = await handleCall(ctx, { callId: 'loop', from: PHONE, digits: '9' });
  assert.match(words(r.actions), /too_long/);
});

test('yiddish: caller picks it, saved for next call; clips play, missing ones fall back to English', async () => {
  const ctx = voiceCtx();
  const u = addUser(ctx);
  ctx.billing.setPlan('free', { phone_line: true }, 'admin');
  ctx.settings.set('yiddish_enabled', true, 'test');
  let r = await handleCall(ctx, { callId: 'y1', from: PHONE });
  assert.match(words(r.actions), /choose_yiddish/);
  r = await handleCall(ctx, { callId: 'y1', from: PHONE, digits: '2' });
  assert.equal(r.lang, 'yi');
  assert.equal(ctx.db.prepare('SELECT phone_lang FROM users WHERE id = ?').get(u.id).phone_lang, 'yi');
  const r2 = await handleCall(ctx, { callId: 'y2', from: PHONE });
  assert.equal(r2.lang, 'yi');
  assert.match(words(r2.actions), /main_menu/, 'no language question the second time');

  const twiml = render(r2.actions, { lang: 'yi', base: 'https://x.test', clips: new Set(['main_menu']) });
  assert.match(twiml, new RegExp(`<Play>https://x.test/voice/clip/${clipId('main_menu')}</Play>`));
  assert.match(twiml, /<Say voice="Polly.Joanna">For a stock quote, press 1\./, 'unrecorded phrases in English');
  const nums = render([{ say: [{ money: 25 }] }], { lang: 'yi', base: 'https://x.test', clips: new Set(['n:5', 'w:and', 'n:20', 'dollars']) });
  assert.equal((nums.match(/<Play>/g) ?? []).length, 4);
});

test('twiml: gather, redirect on silence, escaping, english money', () => {
  const x = render([{ gather: { input: 'dtmf', timeout: 7, numDigits: 1 }, prompt: [{ say: ['main_menu', { text: 'A & B <x>' }, { money: 12.5 }] }] }], { base: 'https://x.test' });
  assert.match(x, /^<\?xml version="1.0" encoding="UTF-8"\?><Response><Gather input="dtmf" action="https:\/\/x.test\/voice\/step" method="POST" timeout="7" numDigits="1">/);
  assert.match(x, /Main menu\. A &amp; B &lt;x&gt; 12 dollars and 50 cents/);
  assert.match(x, /<\/Gather><Redirect method="POST">https:\/\/x.test\/voice\/step<\/Redirect><\/Response>$/);
  assert.match(render([{ say: ['goodbye'] }, { hangup: true }], { base: 'b' }), /<Say[^>]*>Goodbye\.<\/Say><Hangup\/>/);
});

test('voice webhook: Twilio-signed requests only; clips served; admin can upload clips', async () => {
  const ctx = makeCtx({ now: Date.now, env: { ADMIN_PASSWORD: 'pw-123456' } });
  ctx.settings.set('phone_line_enabled', true, 'test');
  ctx.settings.set('sending_enabled', true, 'test');
  const server = createApp(ctx).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    ctx.config.publicUrl = base;
    ctx.sms = twilioProvider({ accountSid: 'AC1', authToken: 'tok', from: '+1', publicUrl: base });
    const params = { CallSid: 'CA1', From: PHONE, To: '+15550009999' };
    const post = (sig) => fetch(`${base}/voice/incoming`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': sig }, body: new URLSearchParams(params).toString(),
    });
    assert.equal((await post('bad')).status, 403);
    const ok = await post(twilioSignature('tok', `${base}/voice/incoming`, params));
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /<Response><Gather input="dtmf"/);

    // Admin uploads a clip; it is served at its hashed id.
    let cookie = '';
    const login = await fetch(`${base}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'pw-123456' }) });
    cookie = login.headers.get('set-cookie').split(';')[0];
    const audio = Buffer.alloc(5000, 7).toString('base64');
    const up = await fetch(`${base}/admin/api/clips/main_menu`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Admin': '1' }, body: JSON.stringify({ mime: 'audio/mpeg', base64: audio }) });
    assert.equal(up.status, 200);
    const bad = await fetch(`${base}/admin/api/clips/not_a_phrase`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Admin': '1' }, body: JSON.stringify({ mime: 'audio/mpeg', base64: audio }) });
    assert.equal(bad.status, 400);
    const list = await (await fetch(`${base}/admin/api/clips`, { headers: { Cookie: cookie } })).json();
    assert.equal(list.find((c) => c.key === 'main_menu').recorded, true);
    const clip = await fetch(`${base}/voice/clip/${clipId('main_menu')}`);
    assert.equal(clip.status, 200);
    assert.equal(clip.headers.get('content-type'), 'audio/mpeg');
    assert.equal(Buffer.from(await clip.arrayBuffer()).length, 5000);
  } finally {
    server.close();
  }
});

test('dev phone-line simulator', async () => {
  const ctx = makeCtx({ now: Date.now });
  ctx.settings.set('phone_line_enabled', true, 'test');
  const u = addUser(ctx);
  ctx.db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(hashSecret('1234'), u.id);
  const server = createApp(ctx).listen(0);
  await new Promise((r) => server.once('listening', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const r = await (await fetch(`${base}/api/dev/call`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ callId: 'x', from: PHONE }) })).json();
    assert.match(r.twiml, /<Response>/);
  } finally {
    server.close();
  }
});
