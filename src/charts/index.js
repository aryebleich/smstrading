// Chart links for MMS: /c/<token>.png, where the token is signed (symbol, days, expiry), so the
// server renders on request and stores nothing. Links expire after 7 days.
import crypto from 'node:crypto';
import { SYMBOL_RE } from '../market.js';
import { renderLineChart } from './png.js';

const sign = (data, secret) => crypto.createHmac('sha256', secret).update(`chart:${data}`).digest('base64url').slice(0, 16);

export function chartToken(symbol, days, secret, now = Date.now()) {
  const exp = Math.floor(now / 1000) + 7 * 86400;
  const data = `${symbol}.${days}.${exp.toString(36)}`;
  return `${data}.${sign(data, secret)}`;
}

export function readChartToken(token, secret, now = Date.now()) {
  const m = /^([A-Z]{1,5}(?:-[A-Z])?)\.(\d{1,3})\.([0-9a-z]+)\.([\w-]{16})$/.exec(String(token));
  if (!m) return null;
  const data = `${m[1]}.${m[2]}.${m[3]}`;
  const good = sign(data, secret);
  if (!crypto.timingSafeEqual(Buffer.from(good), Buffer.from(m[4]))) return null;
  if (parseInt(m[3], 36) * 1000 < now) return null;
  const symbol = m[1].replace('-', '.');
  const days = Number(m[2]);
  return SYMBOL_RE.test(symbol) && days >= 2 && days <= 365 ? { symbol, days } : null;
}

export function chartUrl(ctx, symbol, days = 30) {
  return `${ctx.config.publicUrl}/c/${chartToken(symbol.replace('.', '-'), days, ctx.config.appSecret, ctx.now())}.png`;
}

export async function chartPng(ctx, symbol, days) {
  const bars = await ctx.market.getBars(symbol, days);
  if (bars.length < 2) return null;
  const first = bars[0].c, last = bars.at(-1).c;
  const pct = (((last - first) / first) * 100).toFixed(1);
  return renderLineChart({ title: `${symbol} $${last.toFixed(2)} ${pct >= 0 ? '+' : ''}${pct}%`, points: bars });
}
