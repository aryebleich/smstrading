// Price, move, volume, news and earnings alerts, and the engine that checks them.
import { SYMBOL_RE } from '../market.js';

export const MAX_ALERTS = 25; // hard ceiling; plans set lower limits (billing)

/**
 * ALERT AAPL ABOVE 200 | ALERT AAPL > 200 | ALERT AAPL BELOW 150 | ALERT AAPL MOVE 5 (%)
 * ALERT AAPL VOLUME 2 (x average) | ALERT AAPL NEWS | ALERT AAPL EARNINGS
 */
export function parseAlert(args) {
  const usage = { error: 'Try: ALERT AAPL ABOVE 200, ALERT AAPL MOVE 5, ALERT AAPL VOLUME 2, ALERT AAPL NEWS, ALERT AAPL EARNINGS' };
  const [rawSym, rawType, rawNum] = args;
  const symbol = (rawSym ?? '').replace(/^\$/, '');
  if (!SYMBOL_RE.test(symbol)) return usage;
  const type = { ABOVE: 'above', '>': 'above', OVER: 'above', BELOW: 'below', '<': 'below', UNDER: 'below',
    MOVE: 'move', MOVES: 'move', VOLUME: 'volume', VOL: 'volume', NEWS: 'news', EARNINGS: 'earnings' }[rawType];
  if (!type) return usage;
  if (type === 'news' || type === 'earnings') return args.length === 2 ? { symbol, type, threshold: null } : usage;
  const n = Number(String(rawNum ?? '').replace(/^\$|%$|X$/gi, ''));
  if (args.length !== 3 || !Number.isFinite(n) || n <= 0) return usage;
  if (type === 'move' && n > 50) return { error: 'Move alerts are 0.5% to 50%.' };
  if (type === 'volume' && (n < 1.1 || n > 20)) return { error: 'Volume alerts are 1.1x to 20x the average.' };
  return { symbol, type, threshold: n };
}

export function describeAlert(a) {
  switch (a.type) {
    case 'above': return `${a.symbol} above $${a.threshold}`;
    case 'below': return `${a.symbol} below $${a.threshold}`;
    case 'move': return `${a.symbol} moves ${a.threshold}% in a day`;
    case 'volume': return `${a.symbol} volume ${a.threshold}x average`;
    case 'news': return `${a.symbol} news`;
    case 'earnings': return `${a.symbol} earnings date`;
  }
}

const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const fmt = (n) => `$${Number(n).toFixed(2)}`;
const vol = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}K` : String(v));

/**
 * Check every active alert once (quotes fetched once per symbol). Alerts that fire for the same
 * member in one run go out together in one text (split only if it gets long), to save sends.
 * Returns how many alerts fired.
 */
export async function runAlerts(ctx) {
  const { db } = ctx;
  const t = ctx.now();
  const today = day(t);
  const rows = db.prepare(
    `SELECT a.*, u.phone FROM alerts a JOIN users u ON u.id = a.user_id
     WHERE a.active = 1 AND u.verified = 1 AND u.opted_out = 0 ORDER BY a.symbol`,
  ).all();
  const cache = new Map();
  const quote = (s) => { if (!cache.has(s)) cache.set(s, ctx.market.getQuote(s).catch(() => null)); return cache.get(s); };
  const due = new Map(); // user_id -> { phone, items: [{ text, symbol }] }
  for (const a of rows) {
    let text = null;
    const update = {};
    try {
      if (['above', 'below', 'move', 'volume'].includes(a.type)) {
        const q = await quote(a.symbol);
        if (!q) continue;
        if (a.type === 'above' && q.price >= a.threshold) { text = `Alert: ${a.symbol} is ${fmt(q.price)}, above your ${fmt(a.threshold)} level.`; update.active = 0; }
        if (a.type === 'below' && q.price <= a.threshold) { text = `Alert: ${a.symbol} is ${fmt(q.price)}, below your ${fmt(a.threshold)} level.`; update.active = 0; }
        if (a.type === 'move' && a.last_fired_day !== today && Math.abs(q.changePct) >= a.threshold) {
          text = `Alert: ${a.symbol} ${q.changePct >= 0 ? 'up' : 'down'} ${Math.abs(q.changePct).toFixed(1)}% today, at ${fmt(q.price)}.`;
        }
        if (a.type === 'volume' && a.last_fired_day !== today && q.avgVolume && q.volume >= a.threshold * q.avgVolume) {
          text = `Alert: ${a.symbol} volume ${vol(q.volume)}, ${(q.volume / q.avgVolume).toFixed(1)}x its average. Price ${fmt(q.price)}.`;
        }
      } else if (a.type === 'news') {
        const [n] = await ctx.market.getNews(a.symbol, 1);
        if (n && n.id !== a.last_news_id) {
          update.last_news_id = n.id;
          // The first check only records the latest story, so setting an alert doesn't text old news.
          if (a.last_news_id) text = `News: ${a.symbol}: ${String(n.headline).slice(0, 200)} (${n.source})`;
        }
      } else if (a.type === 'earnings' && a.last_fired_day !== today) {
        const e = await ctx.market.getEarnings(a.symbol);
        const inDays = e?.date ? Math.round((Date.parse(e.date) - Date.parse(today)) / 86_400_000) : null;
        if (inDays === 1 || inDays === 0) text = `Earnings: ${a.symbol} reports ${inDays === 0 ? 'today' : 'tomorrow'} (${e.date}). Prices can move sharply around earnings.`;
      }
    } catch (err) {
      ctx.log.warn('alert_check_failed', { kind: a.type, err });
      continue;
    }
    if (text) {
      if (!due.has(a.user_id)) due.set(a.user_id, { phone: a.phone, items: [] });
      due.get(a.user_id).items.push({ text, symbol: a.symbol });
      update.last_fired_day = today;
      db.prepare('UPDATE alerts SET fired_count = fired_count + 1 WHERE id = ?').run(a.id);
    }
    for (const [k, v] of Object.entries(update)) db.prepare(`UPDATE alerts SET ${k} = ? WHERE id = ?`).run(v, a.id);
  }
  let fired = 0;
  for (const [memberId, { phone, items }] of due) {
    for (const group of bundle(items)) {
      const body = group.map((i) => i.text).join('\n');
      const symbols = [...new Set(group.map((i) => i.symbol))];
      const r = await ctx.outbound.send({ to: phone, body, kind: 'service', memberId, symbols });
      if (r.status === 'sent' || r.status === 'deferred') fired += group.length;
    }
  }
  return fired;
}

const BUNDLE_MAX_CHARS = 480;
function bundle(items) {
  const groups = [];
  let cur = [];
  let len = 0;
  for (const i of items) {
    if (cur.length && len + 1 + i.text.length > BUNDLE_MAX_CHARS) { groups.push(cur); cur = []; len = 0; }
    cur.push(i);
    len += (len ? 1 : 0) + i.text.length;
  }
  if (cur.length) groups.push(cur);
  return groups;
}
