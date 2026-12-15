// Versioned schema. Each entry runs once, in order, inside a transaction; PRAGMA user_version
// records how many have run. Never edit a migration that has shipped to main: add a new one.
export const MIGRATIONS = [
  // 1: the original schema (IF NOT EXISTS, so databases created before migrations upgrade cleanly).
  `
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      phone TEXT NOT NULL UNIQUE,
      pin_hash TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      opted_out INTEGER NOT NULL DEFAULT 0,
      broker TEXT NOT NULL DEFAULT 'paper',
      alpaca_key_enc TEXT,
      alpaca_secret_enc TEXT,
      alpaca_live INTEGER NOT NULL DEFAULT 0,
      cash_cents INTEGER NOT NULL,
      failed_pins INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS verifications (
      phone TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS positions (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      qty REAL NOT NULL,
      avg_cost REAL NOT NULL,
      PRIMARY KEY (user_id, symbol)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      broker TEXT NOT NULL,
      broker_order_id TEXT,
      side TEXT NOT NULL,
      symbol TEXT NOT NULL,
      qty REAL,
      price REAL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS inbound_seen (
      id TEXT PRIMARY KEY,
      at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pending_orders (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      side TEXT NOT NULL,
      symbol TEXT NOT NULL,
      qty REAL,
      notional REAL,
      quote REAL NOT NULL,
      expires_at INTEGER NOT NULL
    );
  `,
  // 2: core platform: Admin settings, audit log, daily provider spend.
  `
    CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      updated_by TEXT
    );
    CREATE TABLE audit_log (
      id INTEGER PRIMARY KEY,
      at INTEGER NOT NULL,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT,
      meta TEXT
    );
    CREATE INDEX audit_log_at ON audit_log (at);
    CREATE TABLE spend_daily (
      day TEXT PRIMARY KEY,
      cost_microusd INTEGER NOT NULL DEFAULT 0,
      segments INTEGER NOT NULL DEFAULT 0
    );
  `,
  // 3: compliance: consent ledger, opt-out ledger (both append-only, kept forever), message log
  //    without bodies, quiet-hours queue (bodies encrypted), member time zone and language.
  `
    CREATE TABLE consents (
      id INTEGER PRIMARY KEY,
      phone TEXT NOT NULL,
      member_id INTEGER,
      kind TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('grant', 'revoke')),
      source TEXT NOT NULL,
      wording TEXT,
      wording_version TEXT,
      ip TEXT,
      user_agent TEXT,
      at INTEGER NOT NULL
    );
    CREATE INDEX consents_phone ON consents (phone, kind, id);
    CREATE TRIGGER consents_no_update BEFORE UPDATE ON consents BEGIN SELECT RAISE(ABORT, 'consents are append-only'); END;
    CREATE TRIGGER consents_no_delete BEFORE DELETE ON consents BEGIN SELECT RAISE(ABORT, 'consents are kept forever'); END;
    CREATE TABLE optouts (
      id INTEGER PRIMARY KEY,
      phone TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'all',
      action TEXT NOT NULL CHECK (action IN ('out', 'in')),
      source TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX optouts_phone ON optouts (phone, scope, id);
    CREATE TRIGGER optouts_no_update BEFORE UPDATE ON optouts BEGIN SELECT RAISE(ABORT, 'opt-outs are append-only'); END;
    CREATE TRIGGER optouts_no_delete BEFORE DELETE ON optouts BEGIN SELECT RAISE(ABORT, 'opt-outs are kept forever'); END;
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY,
      at INTEGER NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
      phone_hash TEXT NOT NULL,
      phone_last4 TEXT,
      member_id INTEGER,
      business_id INTEGER,
      kind TEXT NOT NULL,
      provider TEXT,
      provider_message_id TEXT,
      segments INTEGER NOT NULL DEFAULT 0,
      media INTEGER NOT NULL DEFAULT 0,
      cost_microusd INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      reason TEXT,
      error_code TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX messages_at ON messages (at);
    CREATE INDEX messages_phone ON messages (phone_hash, direction, at);
    CREATE INDEX messages_provider ON messages (provider, provider_message_id);
    CREATE TABLE deferred_messages (
      id INTEGER PRIMARY KEY,
      phone TEXT NOT NULL,
      body_enc TEXT NOT NULL,
      kind TEXT NOT NULL,
      member_id INTEGER,
      business_id INTEGER,
      meta TEXT,
      not_before INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX deferred_due ON deferred_messages (not_before);
    ALTER TABLE users ADD COLUMN tz TEXT;
    ALTER TABLE users ADD COLUMN lang TEXT NOT NULL DEFAULT 'en';
  `,
  // 4: members: text sign-up, referrals, watchlists, alerts, summaries, scheduled-job ledger.
  `
    ALTER TABLE users ADD COLUMN source TEXT NOT NULL DEFAULT 'web';
    ALTER TABLE users ADD COLUMN referral_code TEXT;
    ALTER TABLE users ADD COLUMN referred_by INTEGER;
    ALTER TABLE users ADD COLUMN summary_am INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN summary_pm INTEGER NOT NULL DEFAULT 0;
    CREATE UNIQUE INDEX users_referral_code ON users (referral_code) WHERE referral_code IS NOT NULL;
    CREATE TABLE watchlist (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, symbol)
    );
    CREATE TABLE alerts (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('above', 'below', 'move', 'volume', 'news', 'earnings')),
      threshold REAL,
      active INTEGER NOT NULL DEFAULT 1,
      last_fired_day TEXT,
      last_news_id TEXT,
      fired_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX alerts_active ON alerts (active, symbol);
    CREATE TABLE text_signups (
      phone TEXT PRIMARY KEY,
      referral TEXT,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE job_runs (
      key TEXT PRIMARY KEY,
      at INTEGER NOT NULL
    );
  `,
];
