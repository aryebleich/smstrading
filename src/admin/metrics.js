import { listBackups } from '../core/backup.js';
// Numbers for the Admin dashboard. Everything is computed from our own tables; message bodies
// are never stored, so none can appear here.
const DAY = 86_400_000;

export function dashboard(ctx) {
  const { db, settings } = ctx;
  const t = ctx.now();
  const monthStart = Date.parse(new Date(t).toISOString().slice(0, 7) + '-01T00:00:00Z');
  const since30 = t - 30 * DAY;
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);

  const revenue = {
    thisMonthCents: one('SELECT COALESCE(SUM(amount_cents), 0) n FROM payments WHERE at >= ?', monthStart).n,
    allTimeCents: one('SELECT COALESCE(SUM(amount_cents), 0) n FROM payments').n,
    mrrCents: one("SELECT COALESCE(SUM(price_cents), 0) n FROM subscriptions WHERE status IN ('active', 'trialing', 'past_due') AND cancel_at_period_end = 0").n,
    activeSubscriptions: one("SELECT COUNT(*) n FROM subscriptions WHERE status IN ('active', 'trialing', 'past_due')").n,
    packsSold30d: one("SELECT COUNT(*) n FROM payments WHERE kind = 'pack' AND at >= ?", since30).n,
  };

  const members = {
    total: one('SELECT COUNT(*) n FROM users WHERE verified = 1').n,
    new30d: one('SELECT COUNT(*) n FROM users WHERE verified = 1 AND created_at >= ?', since30).n,
    bySource: all('SELECT source, COUNT(*) n FROM users WHERE verified = 1 GROUP BY source'),
    byPlan: all(`SELECT COALESCE(s.plan, 'free') plan, COUNT(*) n FROM users u
      LEFT JOIN subscriptions s ON s.user_id = u.id AND s.status IN ('active', 'trialing', 'past_due')
      WHERE u.verified = 1 GROUP BY 1`),
    liveBroker: one('SELECT COUNT(*) n FROM users WHERE broker = ? AND alpaca_live = 1', 'alpaca').n,
  };

  const msg = (dir, status, since) => one('SELECT COUNT(*) n, COALESCE(SUM(segments), 0) seg, COALESCE(SUM(cost_microusd), 0) cost FROM messages WHERE direction = ? AND status = ? AND at >= ?', dir, status, since);
  const sent30 = msg('out', 'sent', since30);
  const delivered30 = msg('out', 'delivered', since30);
  const failed30 = msg('out', 'failed', since30);
  const outCount = sent30.n + delivered30.n + failed30.n;
  const outCost = sent30.cost + delivered30.cost + failed30.cost;
  const messages = {
    today: {
      inbound: one("SELECT COUNT(*) n FROM messages WHERE direction = 'in' AND at >= ?", t - (t % DAY)).n,
      outbound: one("SELECT COUNT(*) n FROM messages WHERE direction = 'out' AND status IN ('sent', 'delivered', 'failed') AND at >= ?", t - (t % DAY)).n,
    },
    last30d: {
      inbound: one("SELECT COUNT(*) n FROM messages WHERE direction = 'in' AND at >= ?", since30).n,
      outbound: outCount,
      segments: sent30.seg + delivered30.seg + failed30.seg,
      byKind: all("SELECT kind, COUNT(*) n FROM messages WHERE direction = 'out' AND at >= ? GROUP BY kind ORDER BY n DESC", since30),
      blocked: all("SELECT reason, COUNT(*) n FROM messages WHERE status = 'blocked' AND at >= ? GROUP BY reason ORDER BY n DESC", since30),
      deferred: one("SELECT COUNT(*) n FROM messages WHERE status = 'deferred' AND at >= ?", since30).n,
    },
    costPerMessageUsd: outCount ? Math.round(outCost / outCount) / 1e6 : null,
    cost30dUsd: outCost / 1e6,
  };

  const failures = {
    count30d: failed30.n,
    rate30d: outCount ? Math.round((failed30.n / outCount) * 10000) / 100 : 0,
    topCodes: all("SELECT error_code code, COUNT(*) n FROM messages WHERE status = 'failed' AND at >= ? GROUP BY error_code ORDER BY n DESC LIMIT 5", since30),
  };

  const optouts = {
    last30d: one("SELECT COUNT(*) n FROM optouts WHERE action = 'out' AND at >= ?", since30).n,
    currentlyOptedOut: one(`SELECT COUNT(*) n FROM (SELECT phone, action FROM optouts o WHERE scope = 'all'
      AND id = (SELECT MAX(id) FROM optouts WHERE phone = o.phone AND scope = 'all')) WHERE action = 'out'`).n,
    rate30d: null,
  };
  if (members.total) optouts.rate30d = Math.round((optouts.last30d / members.total) * 10000) / 100;

  const today = new Date(t).toISOString().slice(0, 10);
  const spend = {
    todayUsd: (one('SELECT cost_microusd FROM spend_daily WHERE day = ?', today)?.cost_microusd ?? 0) / 1e6,
    capUsd: settings.get('daily_spend_cap_usd'),
    last7: all('SELECT day, cost_microusd / 1e6 usd, segments FROM spend_daily ORDER BY day DESC LIMIT 7'),
  };

  return {
    sending: { enabled: settings.get('sending_enabled'), provider: ctx.sms.name, live: ctx.sms.live },
    payments: { ready: ctx.billing.stripeReady(), problem: ctx.billing.stripeProblem() },
    revenue, members, messages, failures, optouts, spend,
    backups: (() => {
      const list = listBackups(ctx.config.backupDir);
      return { count: list.length, lastAt: list.length ? Math.max(...list.map((b) => b.at)) : null };
    })(),
    trading: {
      ordersPaused: settings.get('orders_paused'),
      live: settings.get('live_trading_enabled') && settings.get('legal_review_approved'),
    },
    ai: (() => {
      const r = ctx.db.prepare('SELECT cost_microusd c, questions q FROM ai_spend WHERE month = ?').get(new Date(ctx.now()).toISOString().slice(0, 7));
      return { enabled: settings.get('ai_enabled'), capUsd: Number(settings.get('ai_monthly_cap_usd')) || 0, spentUsd: (r?.c ?? 0) / 1e6, questions: r?.q ?? 0 };
    })(),
  };
}
