// Plans, text packs, usage limits, referral credits and Stripe (TEST mode) checkout.
// Prices live in the database and are set in Admin; a plan or pack with no price is not for sale.
import { createStripe, isTestKey } from './stripe.js';

const month = (ms) => new Date(ms).toISOString().slice(0, 7);
export const usd = (cents) => `$${(cents / 100).toFixed(2)}`;
export const METERED = new Set(['reply', 'service']);

export function createBilling(ctx) {
  const { db, config, log } = ctx;
  let stripe = null;
  let stripeProblem = 'Payments are not set up yet.';
  if (config.stripe?.secretKey) {
    if (!isTestKey(config.stripe.secretKey)) {
      stripeProblem = 'Payments are switched off: this build only accepts Stripe TEST keys.';
      log.error('stripe_live_key_refused', {});
    } else {
      stripe = createStripe({ secretKey: config.stripe.secretKey, fetchImpl: ctx.fetchImpl });
      stripeProblem = null;
    }
  }

  const planRow = (code) => db.prepare('SELECT * FROM plans WHERE code = ?').get(code);
  const sub = (userId) => db.prepare('SELECT * FROM subscriptions WHERE user_id = ?').get(userId);

  /** The plan a member has right now (paid plans last to the end of the paid period, even after cancelling). */
  function planFor(userId) {
    const s = userId ? sub(userId) : null;
    const paid = s && ['active', 'trialing', 'past_due'].includes(s.status) && (!s.current_period_end || s.current_period_end > ctx.now());
    return planRow(paid ? s.plan : 'free') ?? planRow('free');
  }

  const creditBalance = (userId) => db.prepare('SELECT COALESCE(SUM(texts), 0) n FROM credits WHERE user_id = ?').get(userId).n;
  const usage = (userId) => db.prepare('SELECT * FROM usage_monthly WHERE user_id = ? AND month = ?').get(userId, month(ctx.now()));

  /** Can this member get one more metered text? 'ok' | 'quota' */
  function check(userId) {
    const used = usage(userId)?.texts ?? 0;
    if (used < planFor(userId).monthly_texts) return 'ok';
    return creditBalance(userId) > 0 ? 'ok' : 'quota';
  }

  /** Count one metered text: the monthly allowance first, then pack/referral credits. */
  function charge(userId) {
    const m = month(ctx.now());
    const used = usage(userId)?.texts ?? 0;
    if (used < planFor(userId).monthly_texts) {
      db.prepare(`INSERT INTO usage_monthly (user_id, month, texts) VALUES (?, ?, 1)
        ON CONFLICT(user_id, month) DO UPDATE SET texts = texts + 1`).run(userId, m);
    } else {
      db.prepare("INSERT INTO credits (user_id, texts, reason, at) VALUES (?, -1, 'usage', ?)").run(userId, ctx.now());
    }
  }

  /** One over-limit notice per member per month (returns the text, or null if already sent). */
  function quotaNotice(userId) {
    const m = month(ctx.now());
    db.prepare('INSERT OR IGNORE INTO usage_monthly (user_id, month, texts) VALUES (?, ?, 0)').run(userId, m);
    const r = db.prepare('UPDATE usage_monthly SET notified = 1 WHERE user_id = ? AND month = ? AND notified = 0').run(userId, m);
    if (!r.changes) return null;
    const p = planFor(userId);
    return `You've used your ${p.monthly_texts} ${p.name} texts this month. Add a text pack or upgrade at ${config.publicUrl}/#billing ` +
      '(prices shown before you pay). Your texts reset on the 1st. STOP to opt out.';
  }

  function limitFor(user, what) {
    const p = planFor(user.id);
    return what === 'alerts' ? p.alert_limit : what === 'watchlist' ? p.watchlist_limit : what === 'ai' ? p.ai_questions : null;
  }

  const forSale = () => ({
    plans: db.prepare('SELECT * FROM plans WHERE active = 1 AND price_cents IS NOT NULL ORDER BY sort').all(),
    packs: db.prepare('SELECT * FROM packs WHERE active = 1 AND price_cents IS NOT NULL ORDER BY texts').all(),
  });

  /** The exact terms shown next to the button, and checked again when the button is pressed. */
  function terms(kind, item) {
    if (kind === 'plan') {
      return `${item.name}: ${usd(item.price_cents)} per month, charged today and every month until you cancel. ` +
        `Includes ${item.monthly_texts} texts a month. Cancel any time: one click on the website or text CANCEL; ` +
        'you keep the plan until the end of the month you paid for. No refunds for partial months.';
    }
    return `${item.name}: ${usd(item.price_cents)} once. ${item.texts} extra texts that never expire. No subscription.`;
  }

  async function checkout(user, { kind, code, confirmPriceCents }) {
    if (!stripe) throw new BillingError(stripeProblem);
    const item = kind === 'plan' ? planRow(code) : kind === 'pack' ? db.prepare('SELECT * FROM packs WHERE code = ?').get(code) : null;
    if (!item || !item.active || item.price_cents == null || (kind === 'plan' && code === 'free')) throw new BillingError('That is not for sale.');
    // The member must have seen this exact price: if Admin changed it since, they see the new one first.
    if (Number(confirmPriceCents) !== item.price_cents) throw new BillingError(`The price is now ${usd(item.price_cents)}. Please review and try again.`);
    const existing = sub(user.id);
    if (kind === 'plan' && existing && ['active', 'trialing', 'past_due'].includes(existing.status) && !existing.cancel_at_period_end) {
      throw new BillingError('You already have a plan. Cancel it first to switch.');
    }
    const meta = { kind, code, user_id: user.id, price_cents: item.price_cents };
    const params = {
      mode: kind === 'plan' ? 'subscription' : 'payment',
      client_reference_id: String(user.id),
      success_url: `${config.publicUrl}/?billing=success#billing`,
      cancel_url: `${config.publicUrl}/?billing=cancelled#billing`,
      customer: existing?.stripe_customer_id ?? undefined,
      metadata: meta,
      line_items: [{
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: item.price_cents,
          product_data: { name: `${config.appName} ${item.name}` },
          recurring: kind === 'plan' ? { interval: 'month' } : undefined,
        },
      }],
      subscription_data: kind === 'plan' ? { metadata: meta } : undefined,
      custom_text: { submit: { message: terms(kind, item) } },
    };
    const session = await stripe.createCheckoutSession(params);
    ctx.audit.record(`member:${user.id}`, 'checkout_started', `${kind}:${code}`, { amount: item.price_cents });
    return { url: session.url };
  }

  /** Cancel at the end of the paid period. Used by the web button and by texting CANCEL. */
  async function cancelForMember(userId, via) {
    const s = sub(userId);
    if (!s || !['active', 'trialing', 'past_due'].includes(s.status) || s.cancel_at_period_end) return null;
    if (s.stripe_subscription_id) {
      if (!stripe) throw new BillingError(stripeProblem);
      await stripe.cancelAtPeriodEnd(s.stripe_subscription_id);
    }
    db.prepare('UPDATE subscriptions SET cancel_at_period_end = 1, updated_at = ? WHERE user_id = ?').run(ctx.now(), userId);
    ctx.audit.record(`member:${userId}`, 'plan_cancelled', `plan:${s.plan}`, { via });
    const end = s.current_period_end ? new Date(s.current_period_end).toISOString().slice(0, 10) : null;
    return `Your ${planRow(s.plan)?.name ?? s.plan} plan is cancelled and won't renew${end ? `; it stays on until ${end}` : ''}.`;
  }

  function addCredits(userId, texts, reason, ref = null) {
    const r = db.prepare('INSERT OR IGNORE INTO credits (user_id, texts, reason, ref, at) VALUES (?, ?, ?, ?, ?)').run(userId, texts, reason, ref, ctx.now());
    return r.changes > 0;
  }

  /** Both people get bonus texts the first time a referred member pays. */
  function referralReward(userId) {
    const u = db.prepare('SELECT referred_by FROM users WHERE id = ?').get(userId);
    const bonus = ctx.settings.get('referral_bonus_texts');
    if (!u?.referred_by || !bonus) return;
    if (addCredits(userId, bonus, 'referral', `referee:${userId}`)) {
      addCredits(u.referred_by, bonus, 'referral', `referrer-of:${userId}`);
      ctx.audit.record('system', 'referral_reward', `member:${userId}`, { referrer: u.referred_by, texts: bonus });
    }
  }

  // ---- Stripe webhook events
  function handleEvent(event) {
    if (db.prepare('INSERT OR IGNORE INTO stripe_events (id, at) VALUES (?, ?)').run(event.id, ctx.now()).changes === 0) return 'duplicate';
    if (event.livemode) { log.error('stripe_live_event_refused', {}); return 'refused'; }
    const o = event.data?.object ?? {};
    const t = ctx.now();
    switch (event.type) {
      case 'checkout.session.completed': {
        const userId = Number(o.metadata?.user_id ?? o.client_reference_id);
        if (!userId || !db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) return 'unknown_member';
        if (o.metadata?.kind === 'pack') {
          const pack = db.prepare('SELECT * FROM packs WHERE code = ?').get(o.metadata.code);
          if (!pack || o.payment_status !== 'paid') return 'ignored';
          if (addCredits(userId, pack.texts, 'pack', o.id)) {
            db.prepare('INSERT OR IGNORE INTO payments (user_id, kind, code, amount_cents, stripe_ref, at) VALUES (?, ?, ?, ?, ?, ?)')
              .run(userId, 'pack', pack.code, o.amount_total ?? pack.price_cents, o.id, t);
            referralReward(userId);
          }
          return 'pack';
        }
        if (o.metadata?.kind === 'plan') {
          db.prepare(`INSERT INTO subscriptions (user_id, plan, status, price_cents, stripe_customer_id, stripe_subscription_id, current_period_end, created_at, updated_at)
            VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET plan = excluded.plan, status = 'active', price_cents = excluded.price_cents,
              stripe_customer_id = excluded.stripe_customer_id, stripe_subscription_id = excluded.stripe_subscription_id,
              current_period_end = excluded.current_period_end, cancel_at_period_end = 0, updated_at = excluded.updated_at`)
            .run(userId, o.metadata.code, Number(o.metadata.price_cents) || 0, o.customer ?? null, o.subscription ?? null, t + 32 * 86400_000, t, t);
          ctx.audit.record('stripe', 'plan_started', `member:${userId}`, { plan: o.metadata.code });
          return 'plan';
        }
        return 'ignored';
      }
      case 'invoice.paid': {
        const s = o.subscription && db.prepare('SELECT * FROM subscriptions WHERE stripe_subscription_id = ?').get(o.subscription);
        if (!s) return 'ignored';
        const end = o.lines?.data?.[0]?.period?.end;
        db.prepare("UPDATE subscriptions SET status = 'active', current_period_end = COALESCE(?, current_period_end), updated_at = ? WHERE user_id = ?")
          .run(end ? end * 1000 : null, t, s.user_id);
        db.prepare('INSERT OR IGNORE INTO payments (user_id, kind, code, amount_cents, stripe_ref, at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(s.user_id, 'plan', s.plan, o.amount_paid ?? 0, o.id, t);
        if ((o.amount_paid ?? 0) > 0) referralReward(s.user_id);
        return 'paid';
      }
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const s = db.prepare('SELECT * FROM subscriptions WHERE stripe_subscription_id = ?').get(o.id);
        if (!s) return 'ignored';
        const endSec = o.current_period_end ?? o.items?.data?.[0]?.current_period_end;
        const status = event.type.endsWith('deleted') ? 'canceled' : String(o.status ?? s.status);
        db.prepare('UPDATE subscriptions SET status = ?, cancel_at_period_end = ?, current_period_end = COALESCE(?, current_period_end), updated_at = ? WHERE user_id = ?')
          .run(status, o.cancel_at_period_end ? 1 : 0, endSec ? endSec * 1000 : null, t, s.user_id);
        return status;
      }
      default:
        return 'ignored';
    }
  }

  // ---- Admin pricing (step 7 wires these to the Admin page)
  function setPlan(code, fields, actor) {
    const p = planRow(code);
    if (!p) throw new BillingError('Unknown plan');
    const next = { ...p, ...pick(fields, ['name', 'price_cents', 'monthly_texts', 'alert_limit', 'watchlist_limit', 'ai_questions', 'phone_line', 'active']) };
    if (code === 'free') next.price_cents = 0;
    validateMoney(next.price_cents, true);
    for (const k of ['monthly_texts', 'alert_limit', 'watchlist_limit', 'ai_questions']) validateInt(next[k], k);
    db.prepare(`UPDATE plans SET name = ?, price_cents = ?, monthly_texts = ?, alert_limit = ?, watchlist_limit = ?, ai_questions = ?,
      phone_line = ?, active = ?, updated_at = ? WHERE code = ?`)
      .run(String(next.name).slice(0, 40), next.price_cents, next.monthly_texts, next.alert_limit, next.watchlist_limit, next.ai_questions,
        next.phone_line ? 1 : 0, next.active ? 1 : 0, ctx.now(), code);
    ctx.audit.record(actor, 'plan_updated', `plan:${code}`, pick(next, ['price_cents', 'monthly_texts', 'active']));
    return planRow(code);
  }

  function setPack(code, fields, actor) {
    const p = db.prepare('SELECT * FROM packs WHERE code = ?').get(code);
    const next = { name: 'Text pack', texts: 100, price_cents: null, active: 1, ...p, ...pick(fields, ['name', 'texts', 'price_cents', 'active']) };
    if (!/^[a-z0-9_-]{1,20}$/.test(code)) throw new BillingError('Pack code: lower-case letters and digits');
    validateMoney(next.price_cents, true);
    validateInt(next.texts, 'texts');
    db.prepare(`INSERT INTO packs (code, name, texts, price_cents, active, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(code) DO UPDATE SET name = excluded.name, texts = excluded.texts, price_cents = excluded.price_cents, active = excluded.active, updated_at = excluded.updated_at`)
      .run(code, String(next.name).slice(0, 40), next.texts, next.price_cents, next.active ? 1 : 0, ctx.now());
    ctx.audit.record(actor, 'pack_updated', `pack:${code}`, pick(next, ['price_cents', 'texts', 'active']));
  }

  function summaryFor(userId) {
    const p = planFor(userId);
    const s = sub(userId);
    return {
      plan: { code: p.code, name: p.name, monthlyTexts: p.monthly_texts },
      usedThisMonth: usage(userId)?.texts ?? 0,
      credits: creditBalance(userId),
      subscription: s ? { status: s.status, cancelAtPeriodEnd: Boolean(s.cancel_at_period_end), renewsOn: s.current_period_end, priceCents: s.price_cents } : null,
      paymentsReady: Boolean(stripe),
    };
  }

  return {
    stripeReady: () => Boolean(stripe), stripeProblem: () => stripeProblem,
    planFor, check, charge, quotaNotice, limitFor, forSale, terms, checkout, cancelForMember, addCredits,
    handleEvent, setPlan, setPack, summaryFor,
  };
}

export class BillingError extends Error {}

function pick(o, keys) {
  return Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
}
function validateMoney(cents, allowNull) {
  if (cents === null && allowNull) return;
  if (!Number.isInteger(cents) || cents < 0 || cents > 100_000_00) throw new BillingError('Price must be whole cents between 0 and 100000.00');
}
function validateInt(n, name) {
  if (!Number.isInteger(n) || n < 0 || n > 1_000_000) throw new BillingError(`${name} must be a whole number`);
}
