import { SYMBOL_RE, UnknownSymbolError } from './market.js';
import { TradeError } from './brokers/paper.js';
import { checkSecret, normalizePhone } from './core/crypto.js';

const money = (n) =>
  `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const shares = (q) => `${+Number(q).toFixed(6)}`;

const HELP =
  'Commands:\n' +
  'PRICE AAPL\n' +
  'BUY 5 AAPL  (or BUY $100 AAPL)\n' +
  'SELL 5 AAPL  (or SELL ALL AAPL)\n' +
  'PORTFOLIO\n' +
  'ORDERS\n' +
  'Trades need YES + your PIN to confirm. STOP to unsubscribe.';

/** Turn an SMS body into a command object. Pure function. */
export function parse(text) {
  const tokens = String(text || '').trim().toUpperCase().split(/\s+/).filter(Boolean);
  const [head, ...rest] = tokens;
  switch (head) {
    case undefined:
    case 'HELP':
    case 'INFO':
    case '?':
    case 'COMMANDS':
      return { type: 'help' };
    case 'STOP': case 'STOPALL': case 'UNSUBSCRIBE': case 'CANCELALL': case 'END': case 'QUIT':
      return { type: 'stop' };
    case 'START': case 'UNSTOP':
      return { type: 'start' };
    case 'PRICE': case 'QUOTE': case 'P': case 'Q':
      return rest[0] ? { type: 'price', symbol: rest[0].replace(/^\$/, '') } : { type: 'error', message: 'Try: PRICE AAPL' };
    case 'PORTFOLIO': case 'PF': case 'BAL': case 'BALANCE': case 'POSITIONS': case 'ACCOUNT':
      return { type: 'portfolio' };
    case 'ORDERS': case 'HISTORY':
      return { type: 'orders' };
    case 'YES': case 'Y': case 'CONFIRM':
      return { type: 'confirm', pin: rest[0] || '' };
    case 'NO': case 'N': case 'CANCEL':
      return { type: 'cancel' };
    case 'BUY': case 'SELL':
      return parseTrade(head.toLowerCase(), rest);
    default:
      return { type: 'unknown' };
  }
}

function parseTrade(side, args) {
  const usage = { type: 'error', message: `Try: ${side.toUpperCase()} 5 AAPL or ${side.toUpperCase()} $100 AAPL` };
  if (args.length !== 2) return usage;
  let amount, symbol;
  for (const a of args) {
    if (/^\$\d+(\.\d{1,2})?$/.test(a) || /^\d+(\.\d+)?$/.test(a) || a === 'ALL') {
      if (amount) return usage;
      amount = a;
    } else {
      if (symbol) return usage;
      symbol = a;
    }
  }
  if (!amount || !symbol || !SYMBOL_RE.test(symbol)) return usage;
  if (amount === 'ALL') return side === 'sell' ? { type: 'trade', side, symbol, all: true } : usage;
  if (amount.startsWith('$')) {
    const notional = Number(amount.slice(1));
    return notional >= 1 ? { type: 'trade', side, symbol, notional } : { type: 'error', message: 'Minimum dollar order is $1.' };
  }
  const qty = Number(amount);
  return qty > 0 ? { type: 'trade', side, symbol, qty } : usage;
}

/**
 * Handle one inbound text. Returns the reply text ('' for no reply).
 * ctx: { db, config, market, brokerFor, now }
 */
export async function handleSms(ctx, from, body) {
  const { db, config } = ctx;
  const now = ctx.now ? ctx.now() : Date.now();
  const phone = normalizePhone(from);
  const cmd = parse(body);
  const user = phone && db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);

  // Record STOP/START. Carriers may send their own confirmation; we stay silent so users don't get two.
  if (cmd.type === 'stop') {
    if (user) {
      db.prepare('UPDATE users SET opted_out = 1 WHERE id = ?').run(user.id);
      db.prepare('DELETE FROM pending_orders WHERE user_id = ?').run(user.id);
    }
    return '';
  }
  if (cmd.type === 'start') {
    if (user) db.prepare('UPDATE users SET opted_out = 0 WHERE id = ?').run(user.id);
    return '';
  }

  if (!user || !user.verified) {
    return `${config.appName}: trade stocks by text. Sign up at ${config.publicUrl} to get started.`;
  }
  if (user.opted_out) return '';

  if (user.locked_until > now) {
    const mins = Math.ceil((user.locked_until - now) / 60_000);
    return `Too many wrong PINs. Trading is locked for ${mins} more min.`;
  }

  try {
    switch (cmd.type) {
      case 'help':
        return HELP;
      case 'error':
        return cmd.message;
      case 'unknown':
        return `Sorry, I didn't get that. Text HELP for commands.`;
      case 'price': {
        const q = await ctx.market.getQuote(cmd.symbol);
        return `${q.symbol} ${money(q.price)}`;
      }
      case 'portfolio':
        return await portfolio(ctx, user);
      case 'orders':
        return orders(db, user);
      case 'trade':
        return await stageTrade(ctx, user, cmd, now);
      case 'cancel': {
        const r = db.prepare('DELETE FROM pending_orders WHERE user_id = ?').run(user.id);
        return r.changes ? 'Order cancelled.' : 'Nothing to cancel.';
      }
      case 'confirm':
        return await confirmTrade(ctx, user, cmd.pin, now);
    }
  } catch (err) {
    if (err instanceof UnknownSymbolError) return `Couldn't find symbol ${err.symbol}.`;
    if (err instanceof TradeError) return err.message;
    console.error('SMS handler error', err);
    return 'Something went wrong. Please try again in a moment.';
  }
  return HELP;
}

async function portfolio(ctx, user) {
  const acct = await ctx.brokerFor(user).getAccount(user);
  const lines = [`${user.broker === 'paper' ? 'Paper' : 'Alpaca'} account`, `Value ${money(acct.equity)}`, `Cash ${money(acct.cash)}`];
  for (const p of acct.positions.slice(0, 8)) {
    lines.push(`${p.symbol} ${shares(p.qty)} @ ${money(p.price)} (${p.pl >= 0 ? '+' : ''}${money(p.pl)})`);
  }
  if (acct.positions.length > 8) lines.push(`+${acct.positions.length - 8} more on the website`);
  if (!acct.positions.length) lines.push('No positions yet. Try: BUY 1 AAPL');
  return lines.join('\n');
}

function orders(db, user) {
  const rows = db
    .prepare('SELECT side, symbol, qty, price, status FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 5')
    .all(user.id);
  if (!rows.length) return 'No orders yet.';
  return ['Recent orders:', ...rows.map((o) =>
    `${o.side.toUpperCase()} ${o.qty != null ? shares(o.qty) : ''} ${o.symbol}${o.price ? ` @ ${money(o.price)}` : ''} ${o.status}`.replace(/\s+/g, ' '),
  )].join('\n');
}

async function stageTrade(ctx, user, cmd, now) {
  const { db, config } = ctx;
  const { price } = await ctx.market.getQuote(cmd.symbol);
  let qty = cmd.qty ?? null;
  if (cmd.all) {
    const acct = await ctx.brokerFor(user).getAccount(user);
    const pos = acct.positions.find((p) => p.symbol === cmd.symbol);
    if (!pos) return `You don't hold any ${cmd.symbol}.`;
    qty = pos.qty;
  }
  const est = qty != null ? qty * price : cmd.notional;
  db.prepare(
    `INSERT INTO pending_orders (user_id, side, symbol, qty, notional, quote, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET side = excluded.side, symbol = excluded.symbol, qty = excluded.qty,
       notional = excluded.notional, quote = excluded.quote, expires_at = excluded.expires_at`,
  ).run(user.id, cmd.side, cmd.symbol, qty, qty != null ? null : cmd.notional, price, now + config.confirmWindowSec * 1000);

  const what = qty != null ? `${shares(qty)} ${cmd.symbol}` : `${money(cmd.notional)} of ${cmd.symbol}`;
  const mode = user.broker === 'paper' ? ' (paper)' : user.alpaca_live ? ' (LIVE - real money)' : ' (Alpaca paper)';
  return `${cmd.side.toUpperCase()} ${what}${mode} at about ${money(price)}/sh, est. ${money(est)}.\n` +
    `Reply YES <PIN> within ${Math.round(config.confirmWindowSec / 60)} min to confirm, or NO to cancel.`;
}

async function confirmTrade(ctx, user, pin, now) {
  const { db, config } = ctx;
  const pending = db.prepare('SELECT * FROM pending_orders WHERE user_id = ?').get(user.id);
  if (!pending || pending.expires_at < now) {
    if (pending) db.prepare('DELETE FROM pending_orders WHERE user_id = ?').run(user.id);
    return 'No order waiting for confirmation. Text BUY or SELL to start one.';
  }
  if (!pin) return 'Reply YES followed by your PIN, e.g. YES 1234';

  if (!checkSecret(pin, user.pin_hash)) {
    const failures = user.failed_pins + 1;
    if (failures >= config.maxPinFailures) {
      db.prepare('UPDATE users SET failed_pins = 0, locked_until = ? WHERE id = ?')
        .run(now + config.pinLockMinutes * 60_000, user.id);
      db.prepare('DELETE FROM pending_orders WHERE user_id = ?').run(user.id);
      return `Wrong PIN. Trading is locked for ${config.pinLockMinutes} min and the order was cancelled.`;
    }
    db.prepare('UPDATE users SET failed_pins = ? WHERE id = ?').run(failures, user.id);
    return `Wrong PIN. ${config.maxPinFailures - failures} tries left.`;
  }

  db.prepare('UPDATE users SET failed_pins = 0 WHERE id = ?').run(user.id);
  db.prepare('DELETE FROM pending_orders WHERE user_id = ?').run(user.id);

  const broker = ctx.brokerFor(user);
  const order = { side: pending.side, symbol: pending.symbol, qty: pending.qty ?? undefined, notional: pending.notional ?? undefined };
  let result;
  try {
    result = await broker.placeOrder(user, order);
  } catch (err) {
    db.prepare(
      'INSERT INTO orders (user_id, broker, side, symbol, qty, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(user.id, broker.name, pending.side, pending.symbol, pending.qty, 'rejected', now);
    throw err;
  }
  db.prepare(
    'INSERT INTO orders (user_id, broker, broker_order_id, side, symbol, qty, price, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(user.id, broker.name, result.id, pending.side, pending.symbol, result.qty ?? null, result.price, result.status, now);

  const verb = pending.side === 'buy' ? 'Bought' : 'Sold';
  if (result.status === 'filled' && result.price) {
    return `${verb} ${shares(result.qty)} ${pending.symbol} @ ${money(result.price)} = ${money(result.qty * result.price)}.`;
  }
  return `Order sent: ${pending.side.toUpperCase()} ${pending.symbol} (status: ${result.status}). Text ORDERS to check it.`;
}
