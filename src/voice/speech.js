// Turning what a caller says into a ticker or an order. Speech engines write "Apple", "a a p l",
// "A.A.P.L." or "buy five shares of apple"; this maps all of those.
import { SYMBOL_RE } from '../market.js';

export const NAMES = {
  APPLE: 'AAPL', MICROSOFT: 'MSFT', NVIDIA: 'NVDA', AMAZON: 'AMZN', GOOGLE: 'GOOGL', ALPHABET: 'GOOGL', META: 'META',
  FACEBOOK: 'META', TESLA: 'TSLA', NETFLIX: 'NFLX', DISNEY: 'DIS', 'COCA COLA': 'KO', COKE: 'KO', PEPSI: 'PEP',
  'JP MORGAN': 'JPM', JPMORGAN: 'JPM', AMD: 'AMD', INTEL: 'INTC', WALMART: 'WMT', COSTCO: 'COST', BOEING: 'BA',
  'S AND P': 'SPY', 'S&P': 'SPY', 'S AND P 500': 'SPY', 'S&P 500': 'SPY', SPIDER: 'SPY', NASDAQ: 'QQQ', 'NASDAQ 100': 'QQQ',
  DOW: 'DIA', 'DOW JONES': 'DIA', RUSSELL: 'IWM', 'BERKSHIRE': 'BRK.B', VISA: 'V', MASTERCARD: 'MA', EXXON: 'XOM',
};
const NUM_WORDS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5, SIX: 6, SEVEN: 7, EIGHT: 8, NINE: 9, TEN: 10, TWENTY: 20, FIFTY: 50, HUNDRED: 100 };

const clean = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9&$ .]/g, ' ').replace(/\s+/g, ' ').trim();

/** "Apple" -> AAPL, "a a p l" -> AAPL, "AAPL." -> AAPL. Returns null when unsure. */
export function spokenSymbol(text) {
  const t = clean(text).replace(/\.$/, '').replace(/^(THE |TICKER |SYMBOL )/, '');
  if (!t) return null;
  const named = Object.keys(NAMES).sort((a, b) => b.length - a.length).find((n) => t === n || t.startsWith(`${n} `) || t.endsWith(` ${n}`));
  if (named) return NAMES[named];
  const letters = t.replace(/[ .]/g, '');
  if (/^([A-Z] ?\.? ?){1,5}$/.test(t) && SYMBOL_RE.test(letters)) return letters; // spelled out
  return SYMBOL_RE.test(t.replace(/^\$/, '')) && t.length <= 5 ? t.replace(/^\$/, '') : null;
}

/** "buy five shares of apple" -> BUY 5 AAPL; "sell all tesla" -> SELL ALL TSLA; "buy 100 dollars of nvidia" -> BUY $100 NVDA */
export function spokenOrder(text) {
  const t = clean(text).replace(/\b(PLEASE|SHARES?|OF|STOCK|WORTH)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const m = /^(BUY|SELL|PURCHASE)\s+(ALL|\$?[\d.,]+|[A-Z]+)(\s+DOLLARS?)?\s+(.+)$/.exec(t);
  if (!m) return null;
  const side = m[1] === 'SELL' ? 'SELL' : 'BUY';
  let amount = m[2] === 'ALL' ? 'ALL' : m[2].replace(/[$,]/g, '');
  if (NUM_WORDS[amount]) amount = String(NUM_WORDS[amount]);
  if (amount !== 'ALL' && !/^\d+(\.\d+)?$/.test(amount)) return null;
  const dollars = Boolean(m[3]) || m[2].startsWith('$');
  const symbol = spokenSymbol(m[4]);
  if (!symbol) return null;
  return `${side} ${dollars && amount !== 'ALL' ? `$${amount}` : amount} ${symbol}`;
}
