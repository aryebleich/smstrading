import { loadConfig } from '../src/config.js';
import { openDb } from '../src/core/db.js';
import { createContext } from '../src/context.js';
import { simMarket } from '../src/market.js';
import { silentLogger } from '../src/core/log.js';
import { hashSecret } from '../src/core/crypto.js';

export function makeCtx({ now = () => 1_750_000_000_000, fetchImpl, env = {} } = {}) {
  const config = loadConfig({ NODE_ENV: 'test', PUBLIC_URL: 'https://example.test', ...env });
  return createContext({ config, db: openDb(':memory:'), now, log: silentLogger, market: simMarket({ now }), fetchImpl });
}

export function addUser(ctx, phone = '+15551234567', pin = '1234') {
  ctx.db.prepare('INSERT INTO users (phone, pin_hash, verified, cash_cents, created_at) VALUES (?, ?, 1, ?, 0)')
    .run(phone, hashSecret(pin), ctx.config.paperStartingCashCents);
  return ctx.db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
}
