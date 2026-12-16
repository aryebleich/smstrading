import { applicationLink, SSN_RE } from './members/applications.js';
import { SYMBOL_RE, UnknownSymbolError } from './market.js';
import { TradeError } from './brokers/paper.js';
import { checkSecret, hashSecret, normalizePhone } from './core/crypto.js';
import { parseAlert, describeAlert, MAX_ALERTS } from './members/alerts.js';
import { textSignup } from './members/textsignup.js';
import { ensureReferralCode } from './members/members.js';
import { chartUrl } from './charts/index.js';
import { validZone } from './compliance/quiet.js';
import { LEVERAGED } from './compliance/content.js';

const money = (n) =>
  `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const shares = (q) => `${+Number(q).toFixed(6)}`;

const HELP =
  'Commands:\n' +
  'PRICE AAPL (up to 5)\n' +
  'CHART AAPL\n' +
  'WATCH AAPL / WATCHLIST\n' +
  'ALERT AAPL ABOVE 200 / ALERTS\n' +
  'SUMMARY AM ON\n' +
  'BUY 5 AAPL / SELL ALL AAPL\n' +
  'PORTFOLIO / ORDERS\n' +
  'TZ PT / REFER\n' +
  'ASK what is an ETF?\n' +
  'Trades need YES + your PIN. STOP to opt out.';

const TZ = {
  ET: 'America/New_York', EST: 'America/New_York', EDT: 'America/New_York', CT: 'America/Chicago', CST: 'America/Chicago',
  CDT: 'America/Chicago', MT: 'America/Denver', MST: 'America/Denver', MDT: 'America/Denver', AZ: 'America/Phoenix',
  PT: 'America/Los_Angeles', PST: 'America/Los_Angeles', PDT: 'America/Los_Angeles', AK: 'America/Anchorage',
  AKT: 'America/Anchorage', HI: 'Pacific/Honolulu', HST: 'Pacific/Honolulu',
};
const pct = (n) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
const vol = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}K` : String(v));
const sym = (s) => String(s ?? '').replace(/^\$/, '');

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
    case 'MENU':
      return { type: 'help' };
    case 'ASK': case 'AI':
      return { type: 'ask' };
    case 'PRICE': case 'QUOTE': case 'P': case 'Q': {
      const symbols = rest.map(sym).filter(Boolean);
      if (!symbols.length) return { type: 'error', message: 'Try: PRICE AAPL' };
      if (symbols.length > 5) return { type: 'error', message: 'Up to 5 symbols at a time.' };
      return { type: 'price', symbol: symbols[0], symbols };
    }
    case 'CHART': case 'C': {
      const days = { '5D': 5, '1W': 5, '1M': 22, '30D': 30, '3M': 66, '90D': 90, '6M': 130, '1Y': 252 }[rest[1] ?? '30D'];
      if (!rest[0] || !SYMBOL_RE.test(sym(rest[0])) || !days) return { type: 'error', message: 'Try: CHART AAPL or CHART AAPL 1Y (5D 1M 3M 6M 1Y)' };
      return { type: 'chart', symbol: sym(rest[0]), days };
    }
    case 'WATCH': case 'ADD':
      return rest.length ? { type: 'watch', symbols: rest.map(sym) } : { type: 'watchlist' };
    case 'UNWATCH': case 'REMOVE':
      return rest.length ? { type: 'unwatch', symbols: rest.map(sym) } : { type: 'error', message: 'Try: UNWATCH AAPL' };
    case 'WATCHLIST': case 'W': case 'LIST':
      return { type: 'watchlist' };
    case 'ALERT':
      if (rest[0] === 'OFF' || rest[0] === 'DELETE' || rest[0] === 'DEL') return { type: 'alert_off', which: rest[1] };
      return { type: 'alert', args: rest };
    case 'ALERTS':
      return { type: 'alerts' };
    case 'SUMMARY': case 'SUMMARIES':
      return { type: 'summary', args: rest };
    case 'TZ': case 'TIMEZONE':
      return { type: 'tz', zone: rest[0] };
    case 'REFER': case 'INVITE':
      return { type: 'refer' };
    case 'APPLY':
      return { type: 'apply' };
    case 'PIN':
      return { type: 'pin', pin: rest[0] ?? '', newPin: rest[1] };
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

/** Handle one inbound text. Returns the reply text ('' for no reply). */
export async function handleSms(ctx, from, body) {
  const r = await handleCommand(ctx, from, body);
  return typeof r === 'string' ? r : r.text;
}

/**
 * Handle one inbound text. Returns '' (no reply), a string, or { text, symbols?, media? }
 * (symbols let the outbound gate add risk notes; media is an MMS picture URL).
 */
export async function handleCommand(ctx, from, body) {
  const { db, config } = ctx;
  const now = ctx.now ? ctx.now() : Date.now();
  const phone = normalizePhone(from);
  if (SSN_RE.test(String(body))) {
    return `For your safety, never text an SSN, ID or account number. We'll never ask for one by text. If you need to share it, text APPLY for a secure link.`;
  }
  const cmd = parse(body);
  const user = phone && db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);

  // STOP/START/HELP keywords are handled before this, in messaging/inbound.js (opt-out ledger).
  if (cmd.type === 'stop' || cmd.type === 'start') return '';

  if (!user || !user.verified) {
    if (!user) return textSignup(ctx, phone, body);
    return `${config.appName}: finish signing up at ${config.publicUrl}`;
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
      case 'ask':
        return await ctx.assistant.answer(user, String(body).trim().replace(/^\S+\s*/, ''), { channel: 'sms' });
      case 'unknown':
        return `Sorry, I didn't get that. Text HELP for commands.`;
      case 'price': {
        const lines = [];
        for (const s of cmd.symbols) {
          const q = await ctx.market.getQuote(s);
          lines.push(`${q.symbol} ${money(q.price)} ${pct(q.changePct)}${q.volume ? ` Vol ${vol(q.volume)}` : ''}`);
        }
        if (ctx.market.simulated) lines.push('(Simulated prices)');
        return { text: lines.join('\n'), symbols: cmd.symbols };
      }
      case 'chart': {
        const q = await ctx.market.getQuote(cmd.symbol); // proves the symbol exists before we send a picture
        const head = `${q.symbol} ${money(q.price)} ${pct(q.changePct)}, ${cmd.days}-day chart`;
        const url = chartUrl(ctx, q.symbol, cmd.days);
        // Picture texts cost about 2-3x a plain text, so free members get the chart as a link.
        if (ctx.billing.planFor(user.id).code === 'free') return { text: `${head}: ${url}`, symbols: [q.symbol] };
        return { text: head, symbols: [q.symbol], media: [url] };
      }
      case 'watch': return await watch(ctx, user, cmd.symbols);
      case 'unwatch': {
        const del = db.prepare('DELETE FROM watchlist WHERE user_id = ? AND symbol = ?');
        const n = cmd.symbols.reduce((k, s) => k + del.run(user.id, s).changes, 0);
        return n ? `Removed ${cmd.symbols.join(', ')}.` : 'Not on your list. Text WATCHLIST to see it.';
      }
      case 'watchlist': return await watchlist(ctx, user);
      case 'alert': return await addAlert(ctx, user, cmd.args);
      case 'alerts': return listAlerts(db, user);
      case 'alert_off': return alertOff(db, user, cmd.which);
      case 'summary': return summary(db, user, cmd.args);
      case 'tz': {
        const zone = TZ[cmd.zone] ?? (validZone(cmd.zone) ? cmd.zone : null);
        if (!zone) return 'Try: TZ ET, TZ CT, TZ MT, TZ PT, TZ AK or TZ HI';
        db.prepare('UPDATE users SET tz = ? WHERE id = ?').run(zone, user.id);
        return `Time zone set to ${zone}. We only send alerts 8am-9pm your time.`;
      }
      case 'refer': {
        const code = ensureReferralCode(ctx, user);
        return `Invite a friend: they text JOIN ${code} to this number, or sign up at ${config.publicUrl}/?ref=${code}. You both get credit when they join a paid plan.`;
      }
      case 'apply': {
        if (!ctx.settings.get('applications_enabled')) {
          return `Opening a brokerage account here is not available yet. You can connect your own Alpaca account at ${config.publicUrl}/#dashboard`;
        }
        return { text: `Open your account on our secure page (link works once, for 30 min): ${applicationLink(ctx, user)}\nNever text your SSN or ID.` };
      }
      case 'pin': return setPin(db, user, cmd);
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
    ctx.log?.error('sms_handler_failed', { err });
    return 'Something went wrong. Please try again in a moment.';
  }
  return HELP;
}

async function watch(ctx, user, symbols) {
  const { db } = ctx;
  const count = db.prepare('SELECT COUNT(*) n FROM watchlist WHERE user_id = ?').get(user.id).n;
  const limit = ctx.billing?.limitFor?.(user, 'watchlist') ?? 50;
  if (count + symbols.length > limit) return `Your plan allows ${limit} symbols on your list. Text UNWATCH to make room.`;
  for (const s of symbols) {
    if (!SYMBOL_RE.test(s)) return `Couldn't find symbol ${s}.`;
    await ctx.market.getQuote(s);
  }
  const ins = db.prepare('INSERT OR IGNORE INTO watchlist (user_id, symbol, added_at) VALUES (?, ?, ?)');
  for (const s of symbols) ins.run(user.id, s, ctx.now());
  return `Watching ${symbols.join(', ')}. Text WATCHLIST for prices.`;
}

async function watchlist(ctx, user) {
  const syms = ctx.db.prepare('SELECT symbol FROM watchlist WHERE user_id = ? ORDER BY added_at').all(user.id).map((r) => r.symbol);
  if (!syms.length) return 'Your list is empty. Try: WATCH AAPL';
  const lines = [];
  for (const s of syms.slice(0, 10)) {
    const q = await ctx.market.getQuote(s).catch(() => null);
    lines.push(q ? `${s} ${money(q.price)} ${pct(q.changePct)}` : `${s} n/a`);
  }
  if (syms.length > 10) lines.push(`+${syms.length - 10} more on the website`);
  return { text: lines.join('\n'), symbols: syms.slice(0, 10) };
}

async function addAlert(ctx, user, args) {
  const a = parseAlert(args);
  if (a.error) return a.error;
  const { db } = ctx;
  const count = db.prepare('SELECT COUNT(*) n FROM alerts WHERE user_id = ? AND active = 1').get(user.id).n;
  const limit = Math.min(ctx.billing?.limitFor?.(user, 'alerts') ?? MAX_ALERTS, MAX_ALERTS);
  if (count >= limit) return `Your plan allows ${limit} alerts. Text ALERTS to see them, ALERT OFF 1 to remove one.`;
  await ctx.market.getQuote(a.symbol);
  db.prepare('INSERT INTO alerts (user_id, symbol, type, threshold, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(user.id, a.symbol, a.type, a.threshold, ctx.now());
  return `Alert set: ${describeAlert(a)}. Text ALERTS to see all.`;
}

function listAlerts(db, user) {
  const rows = db.prepare('SELECT * FROM alerts WHERE user_id = ? AND active = 1 ORDER BY id').all(user.id);
  if (!rows.length) return 'No alerts. Try: ALERT AAPL ABOVE 200';
  return ['Your alerts:', ...rows.map((a, i) => `${i + 1}. ${describeAlert(a)}`), 'ALERT OFF 2 removes #2, ALERT OFF ALL removes all.'].join('\n');
}

function alertOff(db, user, which) {
  if (which === 'ALL') {
    const n = db.prepare('UPDATE alerts SET active = 0 WHERE user_id = ? AND active = 1').run(user.id).changes;
    return n ? `Removed ${n} alert(s).` : 'No alerts to remove.';
  }
  const rows = db.prepare('SELECT * FROM alerts WHERE user_id = ? AND active = 1 ORDER BY id').all(user.id);
  const a = rows[Number(which) - 1];
  if (!a) return 'Try: ALERT OFF 1 (the number from ALERTS) or ALERT OFF ALL';
  db.prepare('UPDATE alerts SET active = 0 WHERE id = ?').run(a.id);
  return `Removed: ${describeAlert(a)}.`;
}

function summary(db, user, args) {
  const [a, b] = args;
  const set = (col, on) => db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(on ? 1 : 0, user.id);
  if ((a === 'ON' || a === 'OFF') && !b) { set('summary_am', a === 'ON'); set('summary_pm', a === 'ON'); }
  else if (['AM', 'PM'].includes(a) && ['ON', 'OFF'].includes(b)) set(a === 'AM' ? 'summary_am' : 'summary_pm', b === 'ON');
  else if (a) return 'Try: SUMMARY AM ON, SUMMARY PM ON, or SUMMARY OFF';
  const u = db.prepare('SELECT summary_am, summary_pm FROM users WHERE id = ?').get(user.id);
  return `Summaries: morning ${u.summary_am ? 'ON' : 'OFF'} (9:00 ET), evening ${u.summary_pm ? 'ON' : 'OFF'} (4:30 ET), weekdays.`;
}

function setPin(db, user, cmd) {
  if (user.pin_hash) {
    // Changing a PIN needs the old one: PIN <old> <new>
    if (!cmd.newPin) return 'To change your PIN: PIN <old> <new>. Forgot it? Reset on the website.';
    if (!checkSecret(cmd.pin, user.pin_hash)) return 'Old PIN is wrong.';
    if (!/^\d{4,8}$/.test(cmd.newPin)) return 'PIN must be 4 to 8 digits.';
    db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(hashSecret(cmd.newPin), user.id);
    return 'PIN changed.';
  }
  if (!/^\d{4,8}$/.test(cmd.pin) || /^(\d)\1+$/.test(cmd.pin) || '0123456789'.includes(cmd.pin)) {
    return 'Pick a 4-8 digit PIN that is not all one digit or a run like 1234: PIN 4826';
  }
  db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(hashSecret(cmd.pin), user.id);
  return 'PIN set. You can trade now: BUY 1 AAPL (paper money by default).';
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
  if (!user.pin_hash) return 'Set a PIN first: reply PIN and 4-8 digits, e.g. PIN 4826';
  if (ctx.settings.get('orders_paused')) return ORDERS_PAUSED;
  if (liveBlocked(ctx, user)) return 'Real-money trading is switched off right now. Use paper trading on the website, or try later.';
  if (cmd.side === 'buy' && LEVERAGED.has(cmd.symbol) && !ctx.settings.get('leveraged_etfs_enabled')) {
    return `${cmd.symbol} is a leveraged or inverse fund. Buying these by text is turned off.`;
  }
  const tooMany = dailyLimitReached(ctx, user, now);
  if (tooMany) return tooMany;
  const broker = ctx.brokerFor(user);
  const ready = broker.checkReady ? await broker.checkReady(user) : null;
  const { price } = await ctx.market.getQuote(cmd.symbol);
  let qty = cmd.qty ?? null;
  if (cmd.all) {
    const acct = await broker.getAccount(user);
    const pos = acct.positions.find((p) => p.symbol === cmd.symbol);
    if (!pos) return `You don't hold any ${cmd.symbol}.`;
    qty = pos.qty;
  }
  const est = qty != null ? qty * price : cmd.notional;
  const maxUsd = ctx.settings.get('max_order_usd');
  if (cmd.side === 'buy' && maxUsd > 0 && est > maxUsd) {
    return `That order (about ${money(est)}) is over the ${money(maxUsd)} limit per order. Try a smaller amount.`;
  }
  // No margin unless the owner allows it: a buy must fit in the member's cash at the broker.
  if (ready && cmd.side === 'buy' && !ctx.settings.get('margin_enabled')) {
    if (!Number.isFinite(ready.cash)) return "Couldn't check your cash at the broker. Try again in a minute.";
    if (est > ready.cash) return `That order (about ${money(est)}) is more than your cash (${money(ready.cash)}). Buying on margin is turned off.`;
  }
  db.prepare(
    `INSERT INTO pending_orders (user_id, side, symbol, qty, notional, quote, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET side = excluded.side, symbol = excluded.symbol, qty = excluded.qty,
       notional = excluded.notional, quote = excluded.quote, expires_at = excluded.expires_at`,
  ).run(user.id, cmd.side, cmd.symbol, qty, qty != null ? null : cmd.notional, price, now + config.confirmWindowSec * 1000);

  const what = qty != null ? `${shares(qty)} ${cmd.symbol}` : `${money(cmd.notional)} of ${cmd.symbol}`;
  const mode = user.broker === 'paper' ? ' (paper)' : user.alpaca_live ? ' (LIVE - real money)' : ' (Alpaca paper)';
  return {
    text: `${cmd.side.toUpperCase()} ${what}${mode} at about ${money(price)}/sh, est. ${money(est)}.\n` +
      `Reply YES <PIN> within ${Math.round(config.confirmWindowSec / 60)} min to confirm, or NO to cancel.`,
    symbols: [cmd.symbol],
  };
}

const ORDERS_PAUSED = 'New orders are paused right now. Try again later.';

/** Live (real-money) orders need BOTH the Admin live-trading switch and the owner's legal-review lock. */
function liveBlocked(ctx, user) {
  if (!(user.broker === 'alpaca' && user.alpaca_live)) return false;
  return !ctx.settings.get('live_trading_enabled') || !ctx.settings.get('legal_review_approved');
}

/** Per-member cap on orders in a rolling 24 hours (Admin: max_orders_per_day). Rejected orders don't count. */
function dailyLimitReached(ctx, user, now) {
  const max = ctx.settings.get('max_orders_per_day');
  if (!max) return null;
  const { n } = ctx.db.prepare("SELECT COUNT(*) n FROM orders WHERE user_id = ? AND created_at > ? AND status != 'rejected'")
    .get(user.id, now - 86_400_000);
  return n >= max ? `You've reached the limit of ${max} orders in 24 hours. Try again later.` : null;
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
  const tooMany = dailyLimitReached(ctx, user, now);
  if (tooMany) return `${tooMany} The order was not sent.`;
  if (ctx.settings.get('orders_paused')) return `${ORDERS_PAUSED} The order was not sent.`;
  if (liveBlocked(ctx, user)) return 'Real-money trading was switched off, so the order was not sent.';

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
