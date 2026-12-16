import test from 'node:test';
import assert from 'node:assert/strict';
import { handleSms } from '../src/commands.js';
import { makeCtx, addUser } from './helpers.js';

const PHONE = '+15551234567';

test('unknown numbers get the consent disclosure; turned off, they get the website', async () => {
  const ctx = makeCtx();
  const r = await handleSms(ctx, '+15550000000', 'BUY 1 AAPL');
  assert.match(r, /reply YES to get recurring automated texts.*Consent not required to buy.*STOP/);
  ctx.settings.set('signup_by_text', false, 'test');
  assert.match(await handleSms(ctx, '+15550000001', 'hi'), /sign up at https:\/\/example\.test/);
});

test('buy needs PIN confirmation, then fills', async () => {
  const ctx = makeCtx();
  addUser(ctx);
  const staged = await handleSms(ctx, PHONE, 'BUY 10 AAPL');
  assert.match(staged, /Reply YES <PIN>/);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM positions').get().n, 0, 'nothing bought before confirm');

  const done = await handleSms(ctx, PHONE, 'YES 1234');
  assert.match(done, /^Bought 10 AAPL @ \$/);
  const pos = ctx.db.prepare('SELECT * FROM positions').get();
  assert.equal(pos.qty, 10);
  const { cash_cents } = ctx.db.prepare('SELECT cash_cents FROM users').get();
  assert.equal(cash_cents, 100_000_00 - Math.round(10 * pos.avg_cost * 100));

  assert.match(await handleSms(ctx, PHONE, 'YES 1234'), /No order waiting/);
});

test('dollar buy gives fractional shares; sell all closes position', async () => {
  const ctx = makeCtx();
  addUser(ctx);
  await handleSms(ctx, PHONE, 'BUY $1000 NVDA');
  assert.match(await handleSms(ctx, PHONE, 'YES 1234'), /Bought [\d.]+ NVDA/);
  const qty = ctx.db.prepare('SELECT qty FROM positions').get().qty;
  assert.ok(qty > 0 && qty % 1 !== 0);

  await handleSms(ctx, PHONE, 'SELL ALL NVDA');
  assert.match(await handleSms(ctx, PHONE, 'Y 1234'), /^Sold/);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM positions').get().n, 0);
  const { cash_cents } = ctx.db.prepare('SELECT cash_cents FROM users').get();
  assert.ok(Math.abs(cash_cents - 100_000_00) <= 2, 'cash back to start (same price, rounding only)');
});

test('cannot overspend or oversell', async () => {
  const ctx = makeCtx();
  addUser(ctx);
  ctx.settings.set('max_order_usd', 0, 'test');
  await handleSms(ctx, PHONE, 'BUY 100000 SPY');
  assert.match(await handleSms(ctx, PHONE, 'YES 1234'), /Not enough cash/);
  await handleSms(ctx, PHONE, 'SELL 1 SPY');
  assert.match(await handleSms(ctx, PHONE, 'YES 1234'), /You only hold 0 SPY/);
  assert.match(await handleSms(ctx, PHONE, 'SELL ALL SPY'), /don't hold any SPY/);
});

test('wrong PINs lock trading', async () => {
  const ctx = makeCtx();
  addUser(ctx);
  await handleSms(ctx, PHONE, 'BUY 1 AAPL');
  for (let i = 0; i < 4; i++) assert.match(await handleSms(ctx, PHONE, 'YES 0000'), /Wrong PIN/);
  assert.match(await handleSms(ctx, PHONE, 'YES 0000'), /locked for 15 min/);
  assert.match(await handleSms(ctx, PHONE, 'BUY 1 AAPL'), /locked/);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM pending_orders').get().n, 0);
});

test('confirmation expires', async () => {
  let t = 1_750_000_000_000;
  const ctx = makeCtx({ now: () => t });
  addUser(ctx);
  await handleSms(ctx, PHONE, 'BUY 1 AAPL');
  t += 121_000;
  assert.match(await handleSms(ctx, PHONE, 'YES 1234'), /No order waiting/);
});

test('portfolio, orders, price, cancel', async () => {
  const ctx = makeCtx();
  addUser(ctx);
  assert.match(await handleSms(ctx, PHONE, 'PRICE AAPL'), /^AAPL \$\d/);
  await handleSms(ctx, PHONE, 'BUY 2 MSFT');
  assert.equal(await handleSms(ctx, PHONE, 'NO'), 'Order cancelled.');
  await handleSms(ctx, PHONE, 'BUY 2 MSFT');
  await handleSms(ctx, PHONE, 'YES 1234');
  assert.match(await handleSms(ctx, PHONE, 'PORTFOLIO'), /MSFT 2 @/);
  assert.match(await handleSms(ctx, PHONE, 'ORDERS'), /BUY 2 MSFT @ \$[\d.,]+ filled/);
});

test('alpaca broker sends market order to the user\'s own account', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    if (url.endsWith('/v2/account')) return new Response(JSON.stringify({ status: 'ACTIVE', cash: '1000' }), { status: 200 });
    return new Response(JSON.stringify({ id: 'ord_1', status: 'accepted', filled_qty: '0', filled_avg_price: null }), { status: 200 });
  };
  const ctx = makeCtx({ fetchImpl });
  const { encrypt } = await import('../src/core/crypto.js');
  const u = addUser(ctx);
  ctx.db.prepare("UPDATE users SET broker = 'alpaca', alpaca_key_enc = ?, alpaca_secret_enc = ? WHERE id = ?")
    .run(encrypt('KEY', ctx.config.appSecret), encrypt('SECRET', ctx.config.appSecret), u.id);
  await handleSms(ctx, PHONE, 'BUY $50 AAPL');
  const r = await handleSms(ctx, PHONE, 'YES 1234');
  assert.match(r, /Order sent: BUY AAPL \(status: accepted\)/);
  assert.equal(calls[0].url, 'https://paper-api.alpaca.markets/v2/account', 'account checked before staging');
  const post = calls.find((c) => c.opts.method === 'POST');
  assert.equal(post.url, 'https://paper-api.alpaca.markets/v2/orders');
  assert.equal(post.opts.headers['APCA-API-KEY-ID'], 'KEY');
  assert.deepEqual(JSON.parse(post.opts.body), { symbol: 'AAPL', side: 'buy', type: 'market', time_in_force: 'day', notional: '50.00' });
});

async function alpacaUser(account, { live = true, legal = true } = {}) {
  account = { cash: '1000', ...account };
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    if (url.endsWith('/v2/account')) return new Response(JSON.stringify(account), { status: 200 });
    return new Response(JSON.stringify({ id: 'ord_1', status: 'accepted' }), { status: 200 });
  };
  const ctx = makeCtx({ fetchImpl });
  const { encrypt } = await import('../src/core/crypto.js');
  const u = addUser(ctx);
  ctx.db.prepare("UPDATE users SET broker = 'alpaca', alpaca_live = ?, alpaca_key_enc = ?, alpaca_secret_enc = ? WHERE id = ?")
    .run(live ? 1 : 0, encrypt('KEY', ctx.config.appSecret), encrypt('SECRET', ctx.config.appSecret), u.id);
  ctx.settings.set('live_trading_enabled', true, 'test');
  if (legal) ctx.settings.set('legal_review_approved', true, 'test');
  return { ctx, calls };
}

test('live Alpaca account not approved yet gets a clear message and no order', async () => {
  const { ctx, calls } = await alpacaUser({ status: 'APPROVAL_PENDING' });
  const r = await handleSms(ctx, PHONE, 'BUY $50 AAPL');
  assert.match(r, /isn't approved for live trading yet \(status: APPROVAL_PENDING\)/);
  assert.equal(calls.filter((c) => c.opts.method === 'POST').length, 0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM pending_orders').get().n, 0);
});

test('blocked Alpaca account is told so; active account can trade', async () => {
  const blocked = await alpacaUser({ status: 'ACTIVE', trading_blocked: true });
  assert.match(await handleSms(blocked.ctx, PHONE, 'BUY $50 AAPL'), /blocked trading/);
  const ok = await alpacaUser({ status: 'ACTIVE' });
  assert.match(await handleSms(ok.ctx, PHONE, 'BUY $50 AAPL'), /LIVE - real money/);
  assert.match(await handleSms(ok.ctx, PHONE, 'YES 1234'), /Order sent/);
});

test('Admin order-size limit stops big buys but not sells', async () => {
  const ctx = makeCtx();
  addUser(ctx);
  ctx.settings.set('max_order_usd', 500, 'test');
  assert.match(await handleSms(ctx, PHONE, 'BUY $1000 AAPL'), /over the \$500\.00 limit per order/);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM pending_orders').get().n, 0);
  await handleSms(ctx, PHONE, 'BUY $400 AAPL');
  assert.match(await handleSms(ctx, PHONE, 'YES 1234'), /^Bought/);
  ctx.settings.set('max_order_usd', 100, 'test');
  assert.match(await handleSms(ctx, PHONE, 'SELL ALL AAPL'), /Reply YES/);
});

test('Admin daily order limit', async () => {
  const ctx = makeCtx();
  addUser(ctx);
  ctx.settings.set('max_orders_per_day', 2, 'test');
  for (let i = 0; i < 2; i++) {
    await handleSms(ctx, PHONE, 'BUY 1 AAPL');
    assert.match(await handleSms(ctx, PHONE, 'YES 1234'), /^Bought/);
  }
  assert.match(await handleSms(ctx, PHONE, 'BUY 1 AAPL'), /limit of 2 orders in 24 hours/);
  ctx.settings.set('max_orders_per_day', 0, 'test');
  assert.match(await handleSms(ctx, PHONE, 'BUY 1 AAPL'), /Reply YES/);
});

test('live orders need the owner legal-review lock as well as the live switch', async () => {
  const { ctx, calls } = await alpacaUser({ status: 'ACTIVE' }, { legal: false });
  assert.equal(ctx.settings.get('legal_review_approved'), false, 'off by default');
  assert.match(await handleSms(ctx, PHONE, 'BUY $50 AAPL'), /Real-money trading is switched off/);
  ctx.settings.set('legal_review_approved', true, 'test');
  await handleSms(ctx, PHONE, 'BUY $50 AAPL');
  ctx.settings.set('legal_review_approved', false, 'test'); // turned off between stage and confirm
  assert.match(await handleSms(ctx, PHONE, 'YES 1234'), /was not sent/);
  assert.equal(calls.filter((c) => c.opts.method === 'POST').length, 0);
});

test('no margin: a live buy must fit in cash unless the owner allows margin', async () => {
  const { ctx } = await alpacaUser({ status: 'ACTIVE', cash: '40' });
  assert.match(await handleSms(ctx, PHONE, 'BUY $50 AAPL'), /more than your cash \(\$40\.00\)\. Buying on margin is turned off/);
  assert.match(await handleSms(ctx, PHONE, 'BUY $30 AAPL'), /Reply YES/);
  ctx.settings.set('margin_enabled', true, 'test');
  assert.match(await handleSms(ctx, PHONE, 'BUY $50 AAPL'), /Reply YES/);
  const unknown = await alpacaUser({ status: 'ACTIVE', cash: undefined });
  assert.match(await handleSms(unknown.ctx, PHONE, 'BUY $5 AAPL'), /Couldn't check your cash/);
});

test('leveraged and inverse funds: buying blocked by default, selling allowed', async () => {
  const ctx = makeCtx();
  addUser(ctx);
  assert.match(await handleSms(ctx, PHONE, 'BUY 1 TQQQ'), /leveraged or inverse fund/);
  ctx.settings.set('leveraged_etfs_enabled', true, 'test');
  await handleSms(ctx, PHONE, 'BUY 1 TQQQ');
  assert.match(await handleSms(ctx, PHONE, 'YES 1234'), /^Bought/);
  ctx.settings.set('leveraged_etfs_enabled', false, 'test');
  assert.match(await handleSms(ctx, PHONE, 'SELL ALL TQQQ'), /Reply YES/);
});

test('order kill switch stops new orders and orders waiting for YES', async () => {
  const ctx = makeCtx();
  addUser(ctx);
  await handleSms(ctx, PHONE, 'BUY 1 AAPL');
  ctx.settings.set('orders_paused', true, 'test');
  assert.match(await handleSms(ctx, PHONE, 'YES 1234'), /paused.*not sent/);
  assert.match(await handleSms(ctx, PHONE, 'BUY 1 AAPL'), /New orders are paused/);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM orders').get().n, 0);
});
