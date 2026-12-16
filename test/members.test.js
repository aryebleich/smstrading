import test from 'node:test';
import assert from 'node:assert/strict';
import { handleInbound } from '../src/messaging/inbound.js';
import { runAlerts, parseAlert } from '../src/members/alerts.js';
import { runSummaries, dueSummary } from '../src/members/summaries.js';
import { chartToken, readChartToken } from '../src/charts/index.js';
import { createApp } from '../src/app.js';
import { RISK_LINE, LEV_NOTE } from '../src/compliance/content.js';
import { makeCtx, addUser } from './helpers.js';

const PHONE = '+15551234567';
// Tue 2026-06-16 13:00 UTC = 9:00 New York
const AM = Date.UTC(2026, 5, 16, 13, 0);

function liveCtx(now = () => AM) {
  const ctx = makeCtx({ now });
  const sent = [];
  ctx.sms = { name: 'fake', live: true, supportsMms: true, sent, async send(to, body, o) { sent.push({ to, body, media: o?.media }); return { id: `f${sent.length}` }; }, verify: () => true, parseInbound: () => null };
  ctx.settings.set('sending_enabled', true, 'test');
  return ctx;
}

test('text sign-up: disclosure, then YES records consent with exact wording and creates the member', async () => {
  const ctx = makeCtx({ now: () => AM });
  const owner = addUser(ctx, '+15559990000');
  ctx.db.prepare("UPDATE users SET referral_code = 'ABC234' WHERE id = ?").run(owner.id);
  const say = (b) => handleInbound(ctx, { from: PHONE, body: b });

  const first = await say('JOIN ABC234');
  assert.match(first.reply, /reply YES/);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM users WHERE phone = ?').get(PHONE).n, 0, 'no member before YES');
  assert.equal(ctx.consent.has(PHONE, 'service'), false);

  const yes = await say('yes');
  assert.match(yes.reply, /Welcome/);
  const u = ctx.db.prepare('SELECT * FROM users WHERE phone = ?').get(PHONE);
  assert.equal(u.source, 'sms');
  assert.equal(u.referred_by, owner.id);
  assert.match(u.referral_code, /^[A-Z2-9]{6}$/);
  const c = ctx.consent.history(PHONE).consents[0];
  assert.equal(c.wording_version, 'service-sms-v1');
  assert.equal(c.wording, first.reply, 'consent records the exact text we sent');

  assert.match((await say('BUY 1 AAPL')).reply, /Set a PIN first/);
  assert.match((await say('PIN 1234')).reply, /not all one digit or a run/);
  assert.match((await say('PIN 4826')).reply, /PIN set/);
  assert.match((await say('BUY 1 AAPL')).reply, /Reply YES <PIN>/);
  assert.match((await say('YES 4826')).reply, /^Bought 1 AAPL/);
  assert.match((await say('PIN 4826 9713')).reply, /PIN changed/);
});

test('text sign-up: YES with no pending disclosure does not sign anyone up', async () => {
  const ctx = makeCtx();
  const r = await handleInbound(ctx, { from: PHONE, body: 'YES' });
  assert.match(r.reply, /reply YES/);
  assert.equal(ctx.consent.has(PHONE, 'service'), false);
});

test('quotes, charts (MMS), watchlists, time zone, referrals', async () => {
  const ctx = liveCtx();
  addUser(ctx);
  const say = (b) => handleInbound(ctx, { from: PHONE, body: b });
  const q = await say('Q AAPL MSFT');
  assert.match(q.reply, /^AAPL \$[\d,.]+ [+-][\d.]+% Vol [\d.]+M\nMSFT/);
  assert.match(q.reply, /Simulated prices/);
  assert.ok(!ctx.sms.sent.at(-1).body.includes(RISK_LINE), 'no risk line on a quote reply');
  await say('Q TQQQ');
  assert.ok(ctx.sms.sent.at(-1).body.includes(LEV_NOTE), 'leveraged funds always carry the note');

  await say('CHART NVDA 3M');
  const free = ctx.sms.sent.at(-1);
  assert.ok(!free.media?.length, 'free plan: no picture text');
  assert.match(free.body, /66-day chart: https:\/\/example\.test\/c\/NVDA\.66\./);

  const uid = ctx.db.prepare('SELECT id FROM users WHERE phone = ?').get(PHONE).id;
  ctx.db.prepare(`INSERT INTO subscriptions (user_id, plan, status, price_cents, created_at, updated_at)
    VALUES (?, 'pro', 'active', 900, 0, 0)`).run(uid);
  await say('CHART NVDA 3M');
  const mms = ctx.sms.sent.at(-1);
  assert.match(mms.body, /NVDA .* 66-day chart/);
  assert.match(mms.media[0], /^https:\/\/example\.test\/c\/NVDA\.66\.[0-9a-z]+\.[\w-]{16}\.png$/);

  assert.match((await say('WATCH AAPL KO')).reply, /Watching AAPL, KO/);
  assert.match((await say('WATCHLIST')).reply, /^AAPL .*\nKO /);
  assert.match((await say('UNWATCH KO')).reply, /Removed KO/);
  assert.match((await say('WATCH ZZZZZZ')).reply, /Couldn't find symbol ZZZZZZ/);
  assert.match((await say('TZ PT')).reply, /America\/Los_Angeles/);
  assert.match((await say('TZ MARS')).reply, /Try: TZ ET/);
  assert.match((await say('REFER')).reply, /JOIN [A-Z2-9]{6}/);
  assert.match((await say('MENU')).reply, /ALERT AAPL ABOVE 200/);
});

test('chart tokens are signed and expire; the PNG route serves real PNGs', async () => {
  const ctx = makeCtx({ now: Date.now });
  const t = chartToken('AAPL', 30, ctx.config.appSecret);
  assert.deepEqual(readChartToken(t, ctx.config.appSecret), { symbol: 'AAPL', days: 30 });
  assert.equal(readChartToken(t.replace('AAPL', 'MSFT'), ctx.config.appSecret), null, 'tampered');
  assert.equal(readChartToken(t, 'other-secret'), null);
  assert.equal(readChartToken(t, ctx.config.appSecret, Date.now() + 8 * 86400_000), null, 'expired');
  assert.deepEqual(readChartToken(chartToken('BRK-B', 5, ctx.config.appSecret), ctx.config.appSecret), { symbol: 'BRK.B', days: 5 });

  const server = createApp(ctx).listen(0);
  await new Promise((r) => server.once('listening', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const r = await fetch(`${base}/c/${t}.png`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/png');
    const buf = Buffer.from(await r.arrayBuffer());
    assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(buf.readUInt32BE(16), 480);
    assert.equal((await fetch(`${base}/c/AAPL.30.zz.AAAAAAAAAAAAAAAA.png`)).status, 404);
  } finally {
    server.close();
  }
});

test('alert parsing', () => {
  assert.deepEqual(parseAlert(['AAPL', 'ABOVE', '$200']), { symbol: 'AAPL', type: 'above', threshold: 200 });
  assert.deepEqual(parseAlert(['$KO', '<', '50']), { symbol: 'KO', type: 'below', threshold: 50 });
  assert.deepEqual(parseAlert(['NVDA', 'MOVE', '5%']), { symbol: 'NVDA', type: 'move', threshold: 5 });
  assert.deepEqual(parseAlert(['NVDA', 'VOL', '2X']), { symbol: 'NVDA', type: 'volume', threshold: 2 });
  assert.deepEqual(parseAlert(['NVDA', 'NEWS']), { symbol: 'NVDA', type: 'news', threshold: null });
  assert.ok(parseAlert(['NVDA', 'MOVE', '90']).error);
  assert.ok(parseAlert(['NVDA', 'VOLUME', '1']).error);
  assert.ok(parseAlert(['NVDA', 'ABOVE']).error);
  assert.ok(parseAlert(['NVDA', 'SIDEWAYS', '3']).error);
});

test('alerts: set by text, fire once through the gate with the risk line, list and remove', async () => {
  let t = AM;
  const ctx = liveCtx(() => t);
  const u = addUser(ctx);
  ctx.db.prepare("UPDATE users SET tz = 'America/New_York' WHERE id = ?").run(u.id);
  ctx.consent.grant({ phone: PHONE, version: 'service-web-v1', source: 'web' });
  ctx.billing.setPlan('free', { alert_limit: 4 }, 'test');
  const say = (b) => handleInbound(ctx, { from: PHONE, body: b });
  const price = (await ctx.market.getQuote('AAPL')).price;

  assert.match((await say(`ALERT AAPL ABOVE ${Math.floor(price - 1)}`)).reply, /Alert set: AAPL above/);
  await say(`ALERT AAPL BELOW ${Math.floor(price / 2)}`);
  await say('ALERT AAPL NEWS');
  await say('ALERT AAPL EARNINGS');
  assert.match((await say('ALERT KO NEWS')).reply, /Your plan allows 4 alerts/);
  assert.match((await say('ALERTS')).reply, /1\. AAPL above.*\n2\. AAPL below.*\n3\. AAPL news\n4\. AAPL earnings date/);

  const before = ctx.sms.sent.length;
  assert.equal(await runAlerts(ctx), 1, 'only the price alert fires; news is primed silently');
  const msg = ctx.sms.sent.at(-1).body;
  assert.match(msg, /^Alert: AAPL is \$[\d.]+, above your/);
  assert.ok(msg.endsWith(RISK_LINE));
  assert.equal(ctx.sms.sent.length, before + 1);
  assert.equal(await runAlerts(ctx), 0, 'one-shot price alert does not repeat');

  t += 7 * 3600_000; // new simulated story
  assert.equal(await runAlerts(ctx), 1);
  assert.match(ctx.sms.sent.at(-1).body, /^News: AAPL: /);

  assert.match((await say('ALERT OFF 1')).reply, /Removed: AAPL below/);
  assert.match((await say('ALERT OFF ALL')).reply, /Removed 2 alert/);
  assert.match((await say('ALERTS')).reply, /No alerts/);

  // Opted-out members' alerts are skipped entirely.
  ctx.db.prepare('INSERT INTO alerts (user_id, symbol, type, threshold, created_at) VALUES (?, ?, ?, ?, ?)').run(u.id, 'AAPL', 'above', 1, t);
  await say('STOP');
  const n = ctx.sms.sent.length;
  assert.equal(await runAlerts(ctx), 0);
  assert.equal(ctx.sms.sent.length, n);
});

test('alerts: members without service consent get nothing (blocked at the gate)', async () => {
  const ctx = liveCtx();
  const u = addUser(ctx);
  ctx.db.prepare('INSERT INTO alerts (user_id, symbol, type, threshold, created_at) VALUES (?, ?, ?, ?, ?)').run(u.id, 'AAPL', 'above', 1, AM);
  assert.equal(await runAlerts(ctx), 0);
  assert.equal(ctx.sms.sent.length, 0);
  assert.equal(ctx.db.prepare("SELECT reason FROM messages WHERE direction = 'out'").get().reason, 'no_consent');
});

test('summaries: opt-in only, weekdays at 9:00/16:30 ET, once per day', async () => {
  const ctx = liveCtx();
  const u = addUser(ctx);
  ctx.db.prepare("UPDATE users SET tz = 'America/New_York' WHERE id = ?").run(u.id);
  addUser(ctx, '+15557770000');
  ctx.consent.grant({ phone: PHONE, version: 'service-web-v1', source: 'web' });
  assert.equal(dueSummary(AM), 'am');
  assert.equal(dueSummary(Date.UTC(2026, 5, 16, 20, 45)), 'pm');
  assert.equal(dueSummary(Date.UTC(2026, 5, 16, 15, 0)), null);
  assert.equal(dueSummary(Date.UTC(2026, 5, 20, 13, 0)), null, 'Saturday');

  const say = (b) => handleInbound(ctx, { from: PHONE, body: b });
  await say('WATCH NVDA');
  assert.match((await say('SUMMARY AM ON')).reply, /morning ON.*evening OFF/);
  assert.equal(await runSummaries(ctx), 1);
  const s = ctx.sms.sent.at(-1).body;
  assert.match(s, /^Morning summary\nSPY [+-][\d.]+%, QQQ/);
  assert.match(s, /Your list: NVDA/);
  assert.match(s, /SUMMARY OFF to stop/);
  assert.ok(s.endsWith(RISK_LINE));
  assert.equal(await runSummaries(ctx), 0, 'already ran today');
  assert.match((await say('SUMMARY OFF')).reply, /morning OFF.*evening OFF/);
});

test('real-money trades obey the Admin switch', async () => {
  const ctx = makeCtx();
  const u = addUser(ctx);
  ctx.db.prepare("UPDATE users SET broker = 'alpaca', alpaca_live = 1 WHERE id = ?").run(u.id);
  const r = await handleInbound(ctx, { from: PHONE, body: 'BUY 1 AAPL' });
  assert.match(r.reply, /Real-money trading is switched off/);
});

test('web: watchlist, alerts and summary preferences', async () => {
  const ctx = makeCtx({ now: Date.now });
  const server = createApp(ctx).listen(0);
  await new Promise((r) => server.once('listening', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (p, b, cookie) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: JSON.stringify(b) });
    await post('/api/signup', { phone: '5551234567', pin: '2468', consent: true, ref: 'NOSUCH', tz: 'America/Denver' });
    assert.equal(ctx.db.prepare('SELECT tz FROM users').get().tz, 'America/Denver', 'browser time zone saved at sign-up');
    const code = ctx.sms.outbox.at(-1).body.match(/code: (\d{6})/)[1];
    const cookie = (await post('/api/verify', { phone: '5551234567', code })).headers.get('set-cookie').split(';')[0];
    assert.equal((await post('/api/watchlist', { symbol: '$aapl' }, cookie)).status, 200);
    assert.equal((await post('/api/watchlist', { symbol: 'bad symbol' }, cookie)).status, 400);
    assert.equal((await post('/api/alerts', { text: 'aapl above 999' }, cookie)).status, 200);
    assert.equal((await post('/api/alerts', { text: 'aapl sideways' }, cookie)).status, 400);
    assert.equal((await post('/api/prefs', { summaryPm: true, tz: 'America/Chicago' }, cookie)).status, 200);
    assert.equal((await post('/api/prefs', { tz: 'Nope/Zone' }, cookie)).status, 400);
    const me = await (await fetch(base + '/api/me', { headers: { Cookie: cookie } })).json();
    assert.deepEqual(me.watchlist, ['AAPL']);
    assert.equal(me.alerts[0].text, 'AAPL above $999');
    assert.equal(ctx.db.prepare('SELECT tz FROM users').get().tz, 'America/Chicago');
    assert.deepEqual(me.prefs, { summaryAm: false, summaryPm: true, tz: 'America/Chicago' });
    assert.match(me.referralCode, /^[A-Z2-9]{6}$/);
  } finally {
    server.close();
  }
});

test('alerts that fire together go out as one text per member', async () => {
  const ctx = liveCtx(() => AM);
  const u = addUser(ctx);
  ctx.db.prepare("UPDATE users SET tz = 'America/New_York' WHERE id = ?").run(u.id);
  ctx.consent.grant({ phone: PHONE, version: 'service-web-v1', source: 'web' });
  ctx.billing.setPlan('free', { alert_limit: 4 }, 'test');
  const say = (b) => handleInbound(ctx, { from: PHONE, body: b });
  for (const s of ['AAPL', 'MSFT', 'NVDA']) {
    const p = (await ctx.market.getQuote(s)).price;
    await say(`ALERT ${s} ABOVE ${Math.floor(p - 1)}`);
  }
  const before = ctx.sms.sent.length;
  assert.equal(await runAlerts(ctx), 3);
  assert.equal(ctx.sms.sent.length, before + 1, 'one text, not three');
  const msg = ctx.sms.sent.at(-1).body;
  assert.match(msg, /AAPL.*\n.*MSFT.*\n.*NVDA/s);
  assert.ok(msg.endsWith(RISK_LINE));
});
