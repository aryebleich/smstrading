// Morning and evening market summaries (opt-in per member: SUMMARY AM ON / SUMMARY PM ON).
// Sent at 9:00 and 16:30 New York time on weekdays; quiet hours still apply in the member's zone.

const INDEXES = ['SPY', 'QQQ', 'DIA', 'IWM'];
const sign = (n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;

export function dueSummary(ms) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).reduce((o, p) => ({ ...o, [p.type]: p.value }), {});
  if (['Sat', 'Sun'].includes(parts.weekday)) return null;
  const mins = Number(parts.hour) * 60 + Number(parts.minute);
  if (mins >= 9 * 60 && mins < 9 * 60 + 30) return 'am';
  if (mins >= 16 * 60 + 30 && mins < 17 * 60) return 'pm';
  return null;
}

export async function summaryText(ctx, which, user) {
  const lines = [which === 'am' ? 'Morning summary' : 'Market close'];
  const idx = [];
  for (const s of INDEXES) {
    const q = await ctx.market.getQuote(s).catch(() => null);
    if (q) idx.push(`${s} ${sign(q.changePct)}`);
  }
  lines.push(idx.join(', '));
  const watch = ctx.db.prepare('SELECT symbol FROM watchlist WHERE user_id = ? ORDER BY added_at LIMIT 10').all(user.id).map((r) => r.symbol);
  if (watch.length) {
    const qs = (await Promise.all(watch.map((s) => ctx.market.getQuote(s).catch(() => null)))).filter(Boolean);
    qs.sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct));
    lines.push(`Your list: ${qs.slice(0, 5).map((q) => `${q.symbol} $${q.price.toFixed(2)} ${sign(q.changePct)}`).join(', ')}`);
  }
  if (ctx.market.simulated) lines.push('(Simulated prices)');
  lines.push('SUMMARY OFF to stop.');
  return { text: lines.join('\n'), symbols: [...INDEXES, ...watch] };
}

/** Send one summary run; the job ledger makes it run once per day even across restarts. */
export async function runSummaries(ctx, which = dueSummary(ctx.now())) {
  if (!which) return 0;
  const key = `summary:${which}:${new Date(ctx.now()).toISOString().slice(0, 10)}`;
  if (ctx.db.prepare('INSERT OR IGNORE INTO job_runs (key, at) VALUES (?, ?)').run(key, ctx.now()).changes === 0) return 0;
  const col = which === 'am' ? 'summary_am' : 'summary_pm';
  const users = ctx.db.prepare(`SELECT * FROM users WHERE ${col} = 1 AND verified = 1 AND opted_out = 0`).all();
  let n = 0;
  for (const u of users) {
    const { text, symbols } = await summaryText(ctx, which, u);
    const r = await ctx.outbound.send({ to: u.phone, body: text, kind: 'service', memberId: u.id, symbols });
    if (r.status !== 'blocked' && r.status !== 'failed') n++;
  }
  return n;
}

