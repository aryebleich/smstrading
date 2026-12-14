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
};

function seeded(str) {
  const h = crypto.createHash('sha256').update(str).digest();
  return h.readUInt32BE(0) / 0xffffffff;
}

/** Fake but stable-looking prices for development. Never use for real trading. */
export function simMarket({ now = () => Date.now() } = {}) {
  return {
    name: 'sim',
    async getQuote(symbol) {
      if (!SYMBOL_RE.test(symbol)) throw new UnknownSymbolError(symbol);
      const base = SIM_BASE[symbol] ?? 10 + seeded(symbol) * 290;
      const minute = Math.floor(now() / 60_000);
      const wave = Math.sin(minute / 90 + seeded(`${symbol}:p`) * 6.28) * 0.03;
      const noise = (seeded(`${symbol}:${minute}`) - 0.5) * 0.004;
      return { symbol, price: Math.round(base * (1 + wave + noise) * 100) / 100 };
    },
  };
}

/** Real quotes from Alpaca's market-data API (needs a free Alpaca account). */
export function alpacaMarket({ key, secret, fetchImpl = fetch }) {
  return {
    name: 'alpaca',
    async getQuote(symbol) {
      if (!SYMBOL_RE.test(symbol)) throw new UnknownSymbolError(symbol);
      const res = await fetchImpl(
        `https://data.alpaca.markets/v2/stocks/${encodeURIComponent(symbol)}/trades/latest`,
        { headers: { 'APCA-API-KEY-ID': key, 'APCA-API-SECRET-KEY': secret } },
      );
      if (res.status === 404 || res.status === 422) throw new UnknownSymbolError(symbol);
      if (!res.ok) throw new Error(`Market data error ${res.status}`);
      const body = await res.json();
      if (!body.trade?.p) throw new UnknownSymbolError(symbol);
      return { symbol, price: body.trade.p };
    },
  };
}

export function createMarket(config) {
  if (config.marketData === 'alpaca') return alpacaMarket(config.alpacaData);
  return simMarket();
}
