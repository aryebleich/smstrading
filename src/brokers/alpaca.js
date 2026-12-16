import { decrypt } from '../core/crypto.js';
import { TradeError } from './paper.js';

/**
 * Routes orders to the user's OWN Alpaca brokerage account using API keys they
 * connected on the website. The money stays in their account at Alpaca.
 */
export function alpacaBroker({ appSecret, fetchImpl = fetch }) {
  async function call(user, method, path, body) {
    const base = user.alpaca_live ? 'https://api.alpaca.markets' : 'https://paper-api.alpaca.markets';
    const res = await fetchImpl(base + path, {
      method,
      headers: {
        'APCA-API-KEY-ID': decrypt(user.alpaca_key_enc, appSecret),
        'APCA-API-SECRET-KEY': decrypt(user.alpaca_secret_enc, appSecret),
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) throw new TradeError('Your Alpaca keys were rejected. Reconnect on the website.');
      if (res.status === 403) throw new TradeError(data.message ? `Alpaca refused the order: ${data.message}` : 'Your Alpaca keys were rejected. Reconnect on the website.');
      throw new TradeError(data.message || `Broker error ${res.status}`);
    }
    return data;
  }

  return {
    name: 'alpaca',

    async getAccount(user) {
      const [acct, positions] = await Promise.all([
        call(user, 'GET', '/v2/account'),
        call(user, 'GET', '/v2/positions'),
      ]);
      return {
        cash: Number(acct.cash),
        equity: Number(acct.equity),
        buyingPower: Number(acct.buying_power),
        positions: positions.map((p) => ({
          symbol: p.symbol,
          qty: Number(p.qty),
          avgCost: Number(p.avg_entry_price),
          price: Number(p.current_price),
          value: Number(p.market_value),
          pl: Number(p.unrealized_pl),
        })),
      };
    },

    /** Throws a clear TradeError when the account can't trade yet (e.g. live account still under review). */
    async checkReady(user) {
      const acct = await call(user, 'GET', '/v2/account');
      const kind = user.alpaca_live ? 'live' : 'paper';
      if (acct.status && acct.status !== 'ACTIVE') {
        throw new TradeError(
          `Your Alpaca account isn't approved for ${kind} trading yet (status: ${String(acct.status).replace(/[^A-Z_]/gi, '')}). ` +
          'Finish your application at Alpaca, or use paper trading on the website meanwhile.');
      }
      if (acct.account_blocked || acct.trading_blocked) {
        throw new TradeError('Alpaca has blocked trading on your account. Contact Alpaca support, or use paper trading meanwhile.');
      }
      return { cash: Number(acct.cash) };
    },

    async placeOrder(user, { side, symbol, qty, notional }) {
      const order = { symbol, side, type: 'market', time_in_force: 'day' };
      if (qty != null) order.qty = String(qty);
      else order.notional = notional.toFixed(2);
      const o = await call(user, 'POST', '/v2/orders', order);
      return {
        status: o.status,
        qty: o.filled_qty ? Number(o.filled_qty) : qty,
        price: o.filled_avg_price ? Number(o.filled_avg_price) : null,
        id: o.id,
      };
    },
  };
}
