import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { classify } from '../src/compliance/keywords.js';
import { checkContent, withRiskNotes, RISK_LINE, LEV_NOTE, tickersIn } from '../src/compliance/content.js';
import { isQuiet, nextAllowed, localHour } from '../src/compliance/quiet.js';
import { segmentInfo } from '../src/messaging/segments.js';
import { handleInbound } from '../src/messaging/inbound.js';
import { makeCtx, addUser } from './helpers.js';

const PHONE = '+15551234567';
// 2026-06-15 18:00 UTC = 14:00 New York, 08:00 Honolulu (daytime everywhere in the US)
const NOON_US = Date.UTC(2026, 5, 15, 18, 0);
// 2026-06-15 06:00 UTC = 02:00 New York (night)
const NIGHT_US = Date.UTC(2026, 5, 15, 6, 0);

function liveFake() {
  const sent = [];
  return { name: 'fake', live: true, sent, async send(to, body) { sent.push({ to, body }); return { id: `p${sent.length}` }; }, verify: () => true, parseInbound: () => null };
}

test('keywords: whole-message STOP words, case and punctuation tolerant', () => {
  for (const w of ['STOP', 'stop', ' Stop. ', 'STOPALL', 'unsubscribe', 'END', 'quit', 'Cancel', 'stop all', 'opt out']) {
    assert.equal(classify(w)?.type, 'stop', w);
  }
  assert.equal(classify('CANCEL').cancel, true);
  assert.equal(classify('STOP').cancel, false);
  for (const w of ['START', 'unstop', 'Join']) assert.equal(classify(w)?.type, 'start', w);
  for (const w of ['HELP', 'info?']) assert.equal(classify(w)?.type, 'help', w);
  for (const w of ['stop loss AAPL', 'PRICE AAPL', 'help me buy', '']) assert.equal(classify(w), null, w);
});

test('content: banned phrases and pump-style texts are refused', () => {
  const bad = [
    'Guaranteed 20% returns on XYZ',
    'This is risk-free!',
    'You can\'t lose with $ABC',
    'Double your money this week',
    '$GME to the moon 🚀',
    'Hot tip: buy $XYZ',
    'Act now, last chance',
    '$ABCD is the next Tesla',
    'BUY $XYZ NOW!!! HUGE GAINS COMING SOON',
    'Reply with your SSN to finish',
    'Strong buy on $KO',
  ];
  for (const t of bad) assert.ok(checkContent(t).length, `should refuse: ${t}`);
  for (const t of ['AAPL $190.12 (+1.2%)', 'Your alert: MSFT crossed $400', 'Bought 2 KO @ $60.00 = $120.00', 'Market summary: S&P 500 +0.4%']) {
    assert.deepEqual(checkContent(t), [], `should allow: ${t}`);
  }
});

test('content: risk line on securities, leveraged note always', () => {
  assert.equal(withRiskNotes('Market closed.'), 'Market closed.');
  assert.ok(withRiskNotes('Alert: $AAPL hit $200').endsWith(RISK_LINE));
  assert.ok(withRiskNotes('AAPL hit $200', { symbols: ['AAPL'] }).endsWith(RISK_LINE));
  const lev = withRiskNotes('TQQQ $70.10', { riskLine: false });
  assert.ok(lev.includes(LEV_NOTE) && !lev.includes(RISK_LINE), 'replies get the leveraged note but no risk line');
  assert.deepEqual(tickersIn('Buy $AAPL and SOXL, not THE'), ['AAPL', 'SOXL']);
  const once = withRiskNotes(withRiskNotes('$AAPL'));
  assert.equal(once.split(RISK_LINE).length, 2, 'not added twice');
});

test('quiet hours: recipient zone, strictest US window when unknown', () => {
  assert.equal(localHour(NOON_US, 'America/New_York'), 14);
  assert.equal(isQuiet(NOON_US, 'America/New_York'), false);
  assert.equal(isQuiet(NIGHT_US, 'America/New_York'), true);
  assert.equal(isQuiet(NOON_US, null), false, 'unknown zone: 8am Hawaii is OK');
  const earlyHawaii = Date.UTC(2026, 5, 15, 17, 0); // 1pm NY, 7am Honolulu
  assert.equal(isQuiet(earlyHawaii, 'America/New_York'), false);
  assert.equal(isQuiet(earlyHawaii, null), true, 'unknown zone uses the strictest window');
  assert.equal(isQuiet(earlyHawaii, 'Not/AZone'), true, 'bad zone treated as unknown');
  const next = nextAllowed(NIGHT_US, 'America/New_York');
  assert.equal(localHour(next, 'America/New_York'), 8);
  assert.equal(isQuiet(NOON_US, 'America/New_York', { startHour: 13, endHour: 8 }), true, 'Admin can narrow the window');
});

test('segments: GSM-7 vs UCS-2', () => {
  assert.equal(segmentInfo('a'.repeat(160)).segments, 1);
  assert.equal(segmentInfo('a'.repeat(161)).segments, 2);
  assert.equal(segmentInfo('€'.repeat(80)).segments, 1, 'extended chars count double');
  assert.equal(segmentInfo('€'.repeat(81)).segments, 2);
  assert.equal(segmentInfo('hi 🙂').encoding, 'UCS-2');
  assert.equal(segmentInfo('a'.repeat(71) + 'ש').segments, 2);
});

test('ledgers are append-only and kept forever', () => {
  const ctx = makeCtx();
  ctx.consent.grant({ phone: PHONE, version: 'service-web-v1', source: 'web', ip: '1.2.3.4' });
  ctx.consent.optOut(PHONE, 'sms:STOP');
  assert.throws(() => ctx.db.prepare('DELETE FROM consents').run(), /kept forever/);
  assert.throws(() => ctx.db.prepare("UPDATE consents SET action = 'grant'").run(), /append-only/);
  assert.throws(() => ctx.db.prepare('DELETE FROM optouts').run(), /kept forever/);
  const h = ctx.consent.history(PHONE);
  assert.match(h.consents[0].wording, /Consent is not a condition of purchase/);
  assert.equal(h.consents[0].wording_version, 'service-web-v1');
  assert.equal(h.consents[0].ip, '1.2.3.4');
});

test('gate: kill switch, opt-out, consent, content, spend cap; no bodies stored', async () => {
  const ctx = makeCtx({ now: () => NOON_US });
  const p = liveFake();
  ctx.sms = p;
  const send = (m) => ctx.outbound.send({ to: PHONE, body: 'Alert: $AAPL crossed $200', kind: 'service', ...m });

  assert.equal((await send()).reason, 'sending_off');
  ctx.settings.set('sending_enabled', true, 'test');
  assert.equal((await send()).reason, 'no_consent');
  ctx.consent.grant({ phone: PHONE, version: 'service-web-v1', source: 'web' });
  const ok = await send();
  assert.equal(ok.status, 'sent');
  assert.ok(p.sent[0].body.endsWith(RISK_LINE));

  assert.equal((await send({ body: 'Guaranteed winner $XYZ' })).reason, 'content');
  assert.equal((await send({ kind: 'marketing' })).reason, 'marketing_off');
  ctx.settings.set('marketing_enabled', true, 'test');
  assert.equal((await send({ kind: 'marketing' })).reason, 'no_consent');
  assert.equal((await send({ kind: 'business', businessId: 7 })).reason, 'business_tier_off');

  ctx.consent.optOut(PHONE, 'sms:STOP');
  assert.equal((await send()).reason, 'opted_out');
  assert.equal((await send({ kind: 'reply', body: 'hi' })).reason, 'opted_out');
  assert.equal((await send({ kind: 'optout_confirm', body: 'bye' })).status, 'sent', 'one STOP confirmation allowed');
  ctx.consent.optIn(PHONE, 'sms:START');

  ctx.settings.set('daily_spend_cap_usd', 0.03, 'test'); // 0.02 already spent (alert + STOP confirmation)
  assert.equal((await send({ kind: 'reply', body: 'x' })).status, 'sent');
  assert.equal((await send({ kind: 'reply', body: 'y' })).reason, 'spend_cap');
  assert.equal(ctx.db.prepare('SELECT cost_microusd FROM spend_daily').get().cost_microusd, 30000);

  const cols = ctx.db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
  assert.ok(!cols.some((c) => /body|text/.test(c)), 'messages table has no body column');
  const row = ctx.db.prepare("SELECT * FROM messages WHERE status = 'sent' LIMIT 1").get();
  assert.ok(!JSON.stringify(row).includes('5551234567'), 'full number not stored in the message log');
  assert.equal(row.phone_last4, '4567');
});

test('gate: quiet hours defer (encrypted) and flush in the morning', async () => {
  let t = NIGHT_US;
  const ctx = makeCtx({ now: () => t });
  const p = liveFake();
  ctx.sms = p;
  ctx.settings.set('sending_enabled', true, 'test');
  const u = addUser(ctx);
  ctx.db.prepare("UPDATE users SET tz = 'America/New_York' WHERE id = ?").run(u.id);
  ctx.consent.grant({ phone: PHONE, version: 'service-web-v1', source: 'web' });

  const r = await ctx.outbound.send({ to: PHONE, body: 'Evening summary: $SPY +0.4%', kind: 'service' });
  assert.equal(r.status, 'deferred');
  assert.equal(p.sent.length, 0);
  const stored = ctx.db.prepare('SELECT body_enc FROM deferred_messages').get().body_enc;
  assert.ok(!stored.includes('summary'), 'deferred body is encrypted');
  assert.equal((await ctx.outbound.send({ to: PHONE, body: 'reply at night is fine', kind: 'reply' })).status, 'sent', 'replies to the member are not held');

  assert.deepEqual(await ctx.outbound.flushDeferred(), { due: 0, sent: 0 });
  t = r.until;
  assert.deepEqual(await ctx.outbound.flushDeferred(), { due: 1, sent: 1 });
  assert.match(p.sent.at(-1).body, /^Evening summary/);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM deferred_messages').get().n, 0);
});

test('gate: expired deferred texts are dropped, not sent late', async () => {
  let t = NIGHT_US;
  const ctx = makeCtx({ now: () => t });
  ctx.sms = liveFake();
  ctx.settings.set('sending_enabled', true, 'test');
  ctx.consent.grant({ phone: PHONE, version: 'service-web-v1', source: 'web' });
  await ctx.outbound.send({ to: PHONE, body: 'old alert', kind: 'service' });
  t += 3 * 24 * 3600_000;
  assert.deepEqual(await ctx.outbound.flushDeferred(), { due: 0, sent: 0 });
  assert.equal(ctx.sms.sent.length, 0);
});

test('inbound: STOP is instant and silences everything until START; HELP always answers', async () => {
  const ctx = makeCtx({ now: () => NOON_US });
  addUser(ctx);
  const say = (b) => handleInbound(ctx, { from: PHONE, body: b });
  assert.match((await say('PRICE AAPL')).reply, /^AAPL \$/);
  await say('BUY 1 AAPL');
  const stop = await say('stop');
  assert.match(stop.reply, /unsubscribed/);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM pending_orders').get().n, 0, 'pending order dropped');
  assert.equal((await say('PRICE AAPL')).reply, '');
  assert.match((await say('HELP')).reply, /STOP to opt out/);
  assert.match((await say('START')).reply, /resubscribed/);
  assert.match((await say('PRICE AAPL')).reply, /^AAPL \$/);
  const h = ctx.consent.history(PHONE).optouts.map((o) => o.action);
  assert.deepEqual(h, ['out', 'in']);
  assert.ok(ctx.audit.recent().some((a) => a.action === 'opt_out'));
});

test('inbound: CANCEL opts out and cancels a paid plan', async () => {
  const ctx = makeCtx();
  addUser(ctx);
  const cancelled = [];
  ctx.billing = { cancelForMember: async (id, via) => cancelled.push([id, via]) };
  await handleInbound(ctx, { from: PHONE, body: 'CANCEL' });
  assert.equal(cancelled.length, 1);
  assert.ok(ctx.consent.isOptedOut(PHONE));
});

test('no code calls a provider send() except the outbound gate', () => {
  const root = path.join(import.meta.dirname, '..', 'src');
  const files = fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => path.join(root, f));
  const offenders = [];
  for (const f of files) {
    const rel = path.relative(root, f);
    if (rel === path.join('messaging', 'outbound.js') || rel.startsWith(`sms${path.sep}`) || rel.startsWith(`providers${path.sep}`)) continue;
    const src = fs.readFileSync(f, 'utf8');
    if (/\bsms\.send\(|\bprovider\(\)\.send\(|\.sms\.send\(/.test(src)) offenders.push(rel);
  }
  assert.deepEqual(offenders, []);
});
