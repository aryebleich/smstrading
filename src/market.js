import crypto from 'node:crypto';

export const SYMBOL_RE = /^[A-Z]{1,5}(\.[A-Z])?$/;

export class UnknownSymbolError extends Error {
  constructor(symbol) {
    super(`Unknown symbol ${symbol}`);
    this.symbol = symbol;
  }
}

const SIM_BASE = {
  AAPL: 230, MSFT: 440, NVDA: 140, AMZN: 210, GOOGL: 180, META: 600, TSLA: 350,
  SPY: 600, QQQ: 520, VOO: 550, AMD: 130, NFLX: 900, DIS: 115, KO: 62, JPM: 245,
  DIA: 440, IWM: 225, TQQQ: 80, SOXL: 30,
};

function seeded(str) {
  const h = crypto.createHash('sha256').update(str).digest();
  return h.readUInt32BE(0) / 0xffffffff;
}
const round2 = (n) => Math.round(n * 100) / 100;
const DAY = 86_400_000;

/**
 * Market data shape (every source):
 *   getQuote(sym)          -> { symbol, price, prevClose, changePct, volume, avgVolume }
 *   getBars(sym, days)     -> [{ t, c }] daily closes, oldest first
 *   getNews(sym, n)        -> [{ id, headline, source, at }]
 *   getEarnings(sym)       -> { date } | null   (next report date, if the source knows it)
 */
/** Fake but stable-looking data for development and tests. Never use for real trading. */
export function simMarket({ now = () => Date.now() } = {}) {
  const priceAt = (symbol, ms) => {
    const base = SIM_BASE[symbol] ?? 10 + seeded(symbol) * 290;
    const minute = Math.floor(ms / 60_000);
    const day = Math.floor(minute / 1440);
    const wave = Math.sin(minute / 14400 + seeded(`${symbol}:p`) * 6.28) * 0.06 + Math.sin(minute / 3100) * 0.01;
    const noise = (seeded(`${symbol}:d${day}`) - 0.5) * 0.02 + (seeded(`${symbol}:${minute}`) - 0.5) * 0.003;
    return round2(base * (1 + wave + noise));
  };
  const check = (s) => { if (!SYMBOL_RE.test(s)) throw new UnknownSymbolError(s); };
  return {
    name: 'sim',
    simulated: true,
    async getQuote(symbol) {
      check(symbol);
      const t = now();
      const price = priceAt(symbol, t);
      const prevClose = priceAt(symbol, Math.floor(t / DAY) * DAY - 1);
      const avgVolume = Math.round((1 + seeded(`${symbol}:v`) * 40) * 1e6);
      const volume = Math.round(avgVolume * (0.4 + seeded(`${symbol}:v:${Math.floor(t / 3_600_000)}`) * 1.2));
      return { symbol, price, prevClose, changePct: round2(((price - prevClose) / prevClose) * 100), volume, avgVolume };
    },
    async getBars(symbol, days = 30) {
      check(symbol);
      const end = Math.floor(now() / DAY) * DAY;
      return Array.from({ length: days }, (_, i) => {
        const t = end - (days - 1 - i) * DAY;
        return { t, c: priceAt(symbol, t + DAY - 60_000) };
      });
    },
    async getNews(symbol, n = 3) {
      check(symbol);
      const hour = Math.floor(now() / 3_600_000);
      return Array.from({ length: n }, (_, i) => ({
        id: `sim-${symbol}-${hour - i * 7}`,
        headline: `${symbol}: sample headline ${hour - i * 7} (simulated news)`,
        source: 'Simulated',
        at: (hour - i * 7) * 3_600_000,
      }));
    },
    async getEarnings(symbol) {
      check(symbol);
      const days = 3 + Math.floor(seeded(`${symbol}:e`) * 80);
      return { date: new Date(Math.floor(now() / DAY) * DAY + days * DAY).toISOString().slice(0, 10) };
    },
  };
}

/** Real data from Alpaca's market-data API (free account). Alpaca has no earnings calendar. */
export function alpacaMarket({ key, secret, fetchImpl = fetch }) {
  const headers = { 'APCA-API-KEY-ID': key, 'APCA-API-SECRET-KEY': secret };
  const get = async (url, symbol) => {
    const res = await fetchImpl(url, { headers });
    if (res.status === 404 || res.status === 422) throw new UnknownSymbolError(symbol);
    if (!res.ok) throw new Error(`Market data error ${res.status}`);
    return res.json();
  };
  const check = (s) => { if (!SYMBOL_RE.test(s)) throw new UnknownSymbolError(s); };
  return {
    name: 'alpaca',
    async getQuote(symbol) {
      check(symbol);
      const s = await get(`https://data.alpaca.markets/v2/stocks/${encodeURIComponent(symbol)}/snapshot`, symbol);
      const price = s.latestTrade?.p;
      if (!price) throw new UnknownSymbolError(symbol);
      const prevClose = s.prevDailyBar?.c ?? price;
      return {
        symbol, price, prevClose, changePct: round2(((price - prevClose) / prevClose) * 100),
        volume: s.dailyBar?.v ?? 0, avgVolume: s.prevDailyBar?.v ?? 0,
      };
    },
    async getBars(symbol, days = 30) {
      check(symbol);
      const start = new Date(Date.now() - days * 1.6 * DAY).toISOString();
      const b = await get(`https://data.alpaca.markets/v2/stocks/${encodeURIComponent(symbol)}/bars?timeframe=1Day&limit=${days}&start=${start}`, symbol);
      return (b.bars ?? []).slice(-days).map((x) => ({ t: Date.parse(x.t), c: x.c }));
    },
    async getNews(symbol, n = 3) {
      check(symbol);
      const r = await get(`https://data.alpaca.markets/v1beta1/news?symbols=${encodeURIComponent(symbol)}&limit=${n}`, symbol);
      return (r.news ?? []).map((x) => ({ id: String(x.id), headline: x.headline, source: x.source, at: Date.parse(x.created_at) }));
    },
    async getEarnings() {
      return null;
    },
  };
}

export function createMarket(config) {
  if (config.marketData === 'alpaca') return alpacaMarket(config.alpacaData);
  return simMarket();
}
