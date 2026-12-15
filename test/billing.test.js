import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { handleInbound } from '../src/messaging/inbound.js';
import { encodeForm, verifyStripeSignature, signStripePayload, isTestKey } from '../src/billing/stripe.js';
import { makeCtx, addUser } from './helpers.js';

const PHONE = '+15551234567';
const WHSEC = 'whsec_test123';

function stripeFake() {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, body: new URLSearchParams(opts.body ?? '') });
    if (url.endsWith('/checkout/sessions')) return Response.json({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1', livemode: false });
    if (url.includes('/subscriptions/')) return Response.json({ id: 'sub_1', cancel_at_period_end: true, livemode: false });
    return new Response('{}', { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

function billingCtx(env = {}) {
  const f = stripeFake();
  const ctx = makeCtx({ now: Date.now, fetchImpl: f, env: { STRIPE_SECRET_KEY: 'sk_test_abc', STRIPE_WEBHOOK_SECRET: WHSEC, ...env } });
  return { ctx, f };
}

async function serve(ctx, fn) {
  const server = createApp(ctx).listen(0);
  await new Promise((r) => server.once('listening', r));
  try { await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.close(); }
}

async function login(base, ctx, phone = '5551234567') {
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  await post('/api/signup', { phone, pin: '2468', consent: true });
  const code = ctx.sms.outbox.at(-1).body.match(/code: (\d{6})/)[1];
  return (await post('/api/verify', { phone, code })).headers.get('set-cookie').split(';')[0];
}

const event = (id, type, object) => ({ id, type, livemode: false, data: { object } });
const sendEvent = (base, ev, secret = WHSEC) => {
  const raw = JSON.stringify(ev);
  return fetch(`${base}/stripe/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signStripePayload(raw, secret) }, body: raw });
};

test('stripe helpers: test keys only, bracket encoding, signatures', () => {
  assert.equal(isTestKey('sk_test_123'), true);
  assert.equal(isTestKey('rk_test_123'), true);
  assert.equal(isTestKey('sk_live_123'), false);
  assert.equal(encodeForm({ a: { b: 1 }, c: [{ d: 2 }], e: undefined }).toString(), 'a%5Bb%5D=1&c%5B0%5D%5Bd%5D=2');
  const raw = '{"x":1}';
  assert.equal(verifyStripeSignature(raw, signStripePayload(raw, 's'), 's'), true);
  assert.equal(verifyStripeSignature(raw + ' ', signStripePayload(raw, 's'), 's'), false);
  assert.equal(verifyStripeSignature(raw, signStripePayload(raw, 's', 1000), 's'), false, 'old timestamp');
  assert.equal(verifyStripeSignature(raw, signStripePayload(raw, 'x'), 's'), false);
});

test('a live Stripe key is refused: payments stay off', () => {
  const { ctx } = billingCtx({ STRIPE_SECRET_KEY: 'sk_live_abc' });
  assert.equal(ctx.billing.stripeReady(), false);
  assert.match(ctx.billing.stripeProblem(), /only accepts Stripe TEST keys/);
});

test('nothing is for sale until priced in Admin; the price shown is the price charged', async () => {
  const { ctx, f } = billingCtx();
  await serve(ctx, async (base) => {
    const cookie = await login(base, ctx);
    let plans = await (await fetch(`${base}/api/plans`)).json();
    assert.deepEqual(plans.plans.map((p) => p.code), ['free'], 'Pro/Elite have no price yet');

    ctx.billing.setPlan('pro', { price_cents: 999 }, 'admin');
    plans = await (await fetch(`${base}/api/plans`)).json();
    const pro = plans.plans.find((p) => p.code === 'pro');
    assert.equal(pro.price, '$9.99');
    assert.match(pro.terms, /\$9\.99 per month, charged today and every month until you cancel.*text CANCEL/);

    const buy = (b) => fetch(`${base}/api/billing/checkout`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(b) });
    ctx.billing.setPlan('pro', { price_cents: 1299 }, 'admin'); // price changed after the page loaded
    let r = await buy({ kind: 'plan', code: 'pro', confirmPriceCents: 999 });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /The price is now \$12\.99/);
    assert.equal(f.calls.length, 0, 'Stripe not called');

    r = await buy({ kind: 'plan', code: 'pro', confirmPriceCents: 1299 });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).url, 'https://checkout.stripe.com/c/pay/cs_test_1');
    const form = f.calls[0].body;
    assert.equal(form.get('mode'), 'subscription');
    assert.equal(form.get('line_items[0][price_data][unit_amount]'), '1299');
    assert.equal(form.get('line_items[0][price_data][recurring][interval]'), 'month');
    assert.equal(form.get('metadata[code]'), 'pro');
    assert.match(form.get('custom_text[submit][message]'), /\$12\.99 per month/);
    assert.equal((await buy({ kind: 'plan', code: 'free', confirmPriceCents: 0 })).status, 400);
    assert.equal((await buy({ kind: 'pack', code: 't250', confirmPriceCents: 0 })).status, 400, 'unpriced pack');
  });
});

test('stripe webhook: signed only, deduped; plan start, renewal, referral credits, cancel by text', async () => {
  const { ctx, f } = billingCtx();
  const referrer = addUser(ctx, '+15559990000');
  ctx.db.prepare("UPDATE users SET referral_code = 'REF234' WHERE id = ?").run(referrer.id);
  ctx.billing.setPlan('pro', { price_cents: 999 }, 'admin');
  await serve(ctx, async (base) => {
    await fetch(`${base}/api/signup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '5551234567', pin: '2468', consent: true, ref: 'REF234' }) });
    const code = ctx.sms.outbox.at(-1).body.match(/code: (\d{6})/)[1];
    await fetch(`${base}/api/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '5551234567', code }) });
    const u = ctx.db.prepare('SELECT * FROM users WHERE phone = ?').get(PHONE);
    assert.equal(u.referred_by, referrer.id);

    const done = event('evt_1', 'checkout.session.completed', {
      id: 'cs_test_1', client_reference_id: String(u.id), customer: 'cus_1', subscription: 'sub_1', payment_status: 'paid',
      metadata: { kind: 'plan', code: 'pro', user_id: String(u.id), price_cents: '999' },
    });
    assert.equal((await sendEvent(base, done, 'whsec_wrong')).status, 400, 'bad signature rejected');
    assert.equal(ctx.billing.planFor(u.id).code, 'free');
    assert.equal((await sendEvent(base, done)).status, 200);
    assert.equal((await sendEvent(base, done)).status, 200, 'retries are fine');
    assert.equal(ctx.billing.planFor(u.id).code, 'pro');

    const paid = event('evt_2', 'invoice.paid', { id: 'in_1', subscription: 'sub_1', amount_paid: 999, lines: { data: [{ period: { end: Math.floor(Date.now() / 1000) + 30 * 86400 } }] } });
    await sendEvent(base, paid);
    await sendEvent(base, { ...paid, id: 'evt_3' }); // same invoice, new event id
    assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM payments').get().n, 1);
    assert.equal(ctx.billing.summaryFor(u.id).credits, 100, 'referee bonus');
    assert.equal(ctx.billing.summaryFor(referrer.id).credits, 100, 'referrer bonus');
    await sendEvent(base, event('evt_4', 'invoice.paid', { id: 'in_2', subscription: 'sub_1', amount_paid: 999 }));
    assert.equal(ctx.billing.summaryFor(referrer.id).credits, 100, 'referral pays once');

    const r = await handleInbound(ctx, { from: PHONE, body: 'CANCEL' });
    assert.match(r.reply, /unsubscribed.*Your Pro plan is cancelled and won't renew; it stays on until \d{4}-\d\d-\d\d/);
    assert.match(f.calls.at(-1).url, /\/subscriptions\/sub_1$/);
    assert.equal(f.calls.at(-1).body.get('cancel_at_period_end'), 'true');
    assert.equal(ctx.billing.planFor(u.id).code, 'pro', 'paid month is kept');

    await sendEvent(base, event('evt_5', 'customer.subscription.deleted', { id: 'sub_1', status: 'canceled' }));
    assert.equal(ctx.billing.planFor(u.id).code, 'free');

    const live = { ...event('evt_6', 'checkout.session.completed', {}), livemode: true };
    assert.equal((await (await sendEvent(base, live)).json()).result, 'refused');
  });
});

test('web: one-click cancel and text packs', async () => {
  const { ctx } = billingCtx();
  ctx.billing.setPack('t250', { price_cents: 300 }, 'admin');
  await serve(ctx, async (base) => {
    const cookie = await login(base, ctx);
    const u = ctx.db.prepare('SELECT id FROM users').get();
    await sendEvent(base, event('evt_p', 'checkout.session.completed', { id: 'cs_p', payment_status: 'paid', amount_total: 300, metadata: { kind: 'pack', code: 't250', user_id: String(u.id) } }));
    let me = await (await fetch(`${base}/api/billing`, { headers: { Cookie: cookie } })).json();
    assert.equal(me.credits, 250);

    ctx.db.prepare("INSERT INTO subscriptions (user_id, plan, status, price_cents, created_at, updated_at) VALUES (?, 'pro', 'active', 999, 0, 0)").run(u.id);
    const r = await fetch(`${base}/api/billing/cancel`, { method: 'POST', headers: { Cookie: cookie } });
    assert.equal(r.status, 200);
    assert.match((await r.json()).message, /Pro plan is cancelled/);
    me = await (await fetch(`${base}/api/billing`, { headers: { Cookie: cookie } })).json();
    assert.equal(me.subscription.cancelAtPeriodEnd, true);
  });
});

test('usage: plan allowance, then credits, then one notice a month', async () => {
  const ctx = makeCtx();
  const u = addUser(ctx);
  ctx.billing.setPlan('free', { monthly_texts: 2 }, 'admin');
  const say = (b) => handleInbound(ctx, { from: PHONE, body: b });
  assert.match((await say('PRICE AAPL')).reply, /^AAPL/);
  assert.match((await say('PRICE AAPL')).reply, /^AAPL/);
  const over = await say('PRICE AAPL');
  assert.match(over.reply, /used your 2 Free texts/);
  assert.equal((await say('PRICE AAPL')).reply, '', 'only one notice a month');
  assert.match((await say('HELP')).reply, /STOP/, 'HELP always answers');
  ctx.billing.addCredits(u.id, 1, 'pack', 'cs_x');
  assert.match((await say('PRICE AAPL')).reply, /^AAPL/);
  assert.equal(ctx.billing.summaryFor(u.id).credits, 0);
});
