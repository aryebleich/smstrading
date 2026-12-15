// Builds everything the app needs from one place, so the server and the tests wire it the same way.
import { loadConfig } from './config.js';
import { openDb } from './core/db.js';
import { createSettings } from './core/settings.js';
import { createAudit } from './core/audit.js';
import { createLogger } from './core/log.js';
import { createRateLimiter } from './core/ratelimit.js';
import { createMarket } from './market.js';
import { createSms } from './sms/index.js';
import { createBrokers } from './brokers/index.js';
import { createConsent } from './compliance/consent.js';
import { createOutbound } from './messaging/outbound.js';
import { createBilling } from './billing/index.js';
import { createAssistant } from './assistant/index.js';
import { createBusinesses } from './business/index.js';
import { createAccounts } from './auth/accounts.js';

export function createContext(opts = {}) {
  const config = opts.config ?? loadConfig();
  const now = opts.now ?? Date.now;
  const db = opts.db ?? openDb(config.dbPath);
  const log = opts.log ?? createLogger({ now });
  const ctx = { config, db, now, log, fetchImpl: opts.fetchImpl ?? fetch };
  ctx.settings = createSettings(db, { now });
  ctx.audit = createAudit(db, { now });
  ctx.limiter = createRateLimiter({ now });
  ctx.market = opts.market ?? createMarket(config);
  ctx.sms = opts.sms ?? createSms(config.sms, { fetchImpl: ctx.fetchImpl, now, log });
  ctx.brokerFor = createBrokers({ db, market: ctx.market, config, fetchImpl: ctx.fetchImpl });
  ctx.consent = createConsent(db, { now, appName: config.appName });
  ctx.businesses = createBusinesses(ctx);
  ctx.accounts = createAccounts(ctx);
  ctx.outbound = createOutbound(ctx);
  ctx.billing = createBilling(ctx);
  ctx.assistant = createAssistant(ctx, { client: opts.aiClient });
  return ctx;
}
