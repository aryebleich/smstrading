import { tx } from '../core/db.js';

export class TradeError extends Error {}

const floorQty = (q) => Math.floor(q * 1e6 + 1e-9) / 1e6;

/** Simulated brokerage: virtual cash, fills instantly at the current quote. */
export function paperBroker({ db, market }) {
  return {
    name: 'paper',

    async getAccount(user) {
      const { cash_cents } = db.prepare('SELECT cash_cents FROM users WHERE id = ?').get(user.id);
      const rows = db
        .prepare('SELECT symbol, qty, avg_cost FROM positions WHERE user_id = ? ORDER BY symbol')
        .all(user.id);
      const positions = [];
      for (const r of rows) {
        const { price } = await market.getQuote(r.symbol);
        positions.push({
          symbol: r.symbol,
          qty: r.qty,
          avgCost: r.avg_cost,
          price,
          value: r.qty * price,
          pl: (price - r.avg_cost) * r.qty,
        });
      }
      const cash = cash_cents / 100;
      const equity = cash + positions.reduce((s, p) => s + p.value, 0);
      return { cash, equity, buyingPower: cash, positions };
    },

    async placeOrder(user, { side, symbol, qty, notional }) {
      const { price } = await market.getQuote(symbol);
      let shares = qty ?? floorQty(notional / price);
      shares = floorQty(shares);
      if (!(shares > 0)) throw new TradeError('Order is too small.');
      const amountCents = Math.round(shares * price * 100);

      return tx(db, () => {
        const { cash_cents } = db.prepare('SELECT cash_cents FROM users WHERE id = ?').get(user.id);
        const pos = db
          .prepare('SELECT qty, avg_cost FROM positions WHERE user_id = ? AND symbol = ?')
          .get(user.id, symbol);

        if (side === 'buy') {
          if (amountCents > cash_cents) {
            throw new TradeError(`Not enough cash. Need $${(amountCents / 100).toFixed(2)}, have $${(cash_cents / 100).toFixed(2)}.`);
          }
          const newQty = (pos?.qty ?? 0) + shares;
          const newAvg = ((pos?.qty ?? 0) * (pos?.avg_cost ?? 0) + shares * price) / newQty;
          db.prepare(
            `INSERT INTO positions (user_id, symbol, qty, avg_cost) VALUES (?, ?, ?, ?)
             ON CONFLICT(user_id, symbol) DO UPDATE SET qty = excluded.qty, avg_cost = excluded.avg_cost`,
          ).run(user.id, symbol, newQty, newAvg);
          db.prepare('UPDATE users SET cash_cents = cash_cents - ? WHERE id = ?').run(amountCents, user.id);
        } else {
          if (!pos || pos.qty + 1e-9 < shares) {
            throw new TradeError(`You only hold ${pos ? +pos.qty.toFixed(6) : 0} ${symbol}.`);
          }
          const left = floorQty(pos.qty - shares);
          if (left <= 0) {
            db.prepare('DELETE FROM positions WHERE user_id = ? AND symbol = ?').run(user.id, symbol);
          } else {
            db.prepare('UPDATE positions SET qty = ? WHERE user_id = ? AND symbol = ?').run(left, user.id, symbol);
          }
          db.prepare('UPDATE users SET cash_cents = cash_cents + ? WHERE id = ?').run(amountCents, user.id);
        }
        return { status: 'filled', qty: shares, price, id: null };
      });
    },
  };
}
