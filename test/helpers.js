import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { simMarket } from '../src/market.js';
import { createSms } from '../src/sms/index.js';
import { createBrokers } from '../src/brokers/index.js';
import { hashSecret } from '../src/security.js';

export function makeCtx({ now = () => 1_750_000_000_000, fetchImpl } = {}) {
  const config = loadConfig({ NODE_ENV: 'test', PUBLIC_URL: 'https://example.test' });
  const db = openDb(':memory:');
  const market = simMarket({ now });
  const sms = createSms(config.sms, { log: () => {} });
  const brokerFor = createBrokers({ db, market, config, fetchImpl });
  return { config, db, market, sms, brokerFor, now };
}

export function addUser(ctx, phone = '+15551234567', pin = '1234') {
  ctx.db.prepare('INSERT INTO users (phone, pin_hash, verified, cash_cents, created_at) VALUES (?, ?, 1, ?, 0)')
    .run(phone, hashSecret(pin), ctx.config.paperStartingCashCents);
  return ctx.db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
}
