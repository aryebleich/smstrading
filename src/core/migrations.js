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
  // 5: billing: Admin-priced plans and text packs, subscriptions, text-credit ledger, monthly usage,
  //    Stripe event dedupe. Prices start empty: nothing is for sale until the owner prices it in Admin.
  `
    CREATE TABLE plans (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      price_cents INTEGER,
      monthly_texts INTEGER NOT NULL,
      alert_limit INTEGER NOT NULL,
      watchlist_limit INTEGER NOT NULL,
      ai_questions INTEGER NOT NULL DEFAULT 0,
      phone_line INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      sort INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO plans (code, name, price_cents, monthly_texts, alert_limit, watchlist_limit, ai_questions, phone_line, sort)
    VALUES ('free', 'Free', 0, 100, 3, 10, 0, 0, 0),
           ('pro', 'Pro', NULL, 1000, 25, 50, 50, 1, 1),
           ('elite', 'Elite', NULL, 5000, 25, 100, 300, 1, 2);
    CREATE TABLE packs (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      texts INTEGER NOT NULL,
      price_cents INTEGER,
      active INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO packs (code, name, texts, price_cents) VALUES ('t250', '250 texts', 250, NULL), ('t1000', '1,000 texts', 1000, NULL);
    CREATE TABLE subscriptions (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      plan TEXT NOT NULL,
      status TEXT NOT NULL,
      price_cents INTEGER NOT NULL,
      stripe_customer_id TEXT,
      stripe_subscription_id TEXT,
      current_period_end INTEGER,
      cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE credits (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      texts INTEGER NOT NULL,
      reason TEXT NOT NULL,
      ref TEXT,
      at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX credits_ref ON credits (reason, ref) WHERE ref IS NOT NULL;
    CREATE TABLE usage_monthly (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      month TEXT NOT NULL,
      texts INTEGER NOT NULL DEFAULT 0,
      notified INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, month)
    );
    CREATE TABLE payments (
      id INTEGER PRIMARY KEY,
      user_id INTEGER,
      kind TEXT NOT NULL,
      code TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      stripe_ref TEXT UNIQUE,
      at INTEGER NOT NULL
    );
    CREATE TABLE stripe_events (
      id TEXT PRIMARY KEY,
      at INTEGER NOT NULL
    );
  `,
  // 6: phone line: one row per call (state only, never recordings or transcripts) and the owner's
  //    recorded Yiddish clips.
  `
    CREATE TABLE calls (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      phone_hash TEXT NOT NULL,
      member_id INTEGER,
      lang TEXT NOT NULL DEFAULT 'en',
      state TEXT NOT NULL,
      data TEXT NOT NULL DEFAULT '{}',
      steps INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX calls_started ON calls (started_at);
    CREATE TABLE voice_clips (
      key TEXT PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      mime TEXT NOT NULL,
      data BLOB NOT NULL,
      updated_at INTEGER NOT NULL
    );
    ALTER TABLE users ADD COLUMN phone_lang TEXT;
  `,
  // 7: AI assistant: per-member monthly question counts and the monthly spend (no questions or answers are stored).
  `
    CREATE TABLE ai_usage (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      month TEXT NOT NULL,
      questions INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, month)
    );
    CREATE TABLE ai_spend (
      month TEXT PRIMARY KEY,
      cost_microusd INTEGER NOT NULL DEFAULT 0,
      questions INTEGER NOT NULL DEFAULT 0
    );
  `,
  // 8: white-label business senders, their hashed API keys, and content violations.
  `
    CREATE TABLE businesses (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'suspended')),
      suspended_reason TEXT,
      terms_version TEXT NOT NULL,
      terms_accepted_at INTEGER NOT NULL,
      terms_ip TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE business_keys (
      id INTEGER PRIMARY KEY,
      business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      key_hash TEXT NOT NULL UNIQUE,
      prefix TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      revoked_at INTEGER
    );
    CREATE TABLE business_violations (
      id INTEGER PRIMARY KEY,
      business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      reason TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX business_violations_at ON business_violations (business_id, at);
  `,
  // 9: brokerage applications by one-time secure link (encrypted, deleted after 7 days) and Brightolio imports.
  `
    CREATE TABLE app_links (
      id INTEGER PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      used_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE applications (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      data_enc TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      delete_after INTEGER NOT NULL
    );
    CREATE TABLE imports (
      id INTEGER PRIMARY KEY,
      phone TEXT NOT NULL UNIQUE,
      ref TEXT,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      delete_after INTEGER NOT NULL,
      claimed_at INTEGER,
      member_id INTEGER,
      extra TEXT NOT NULL DEFAULT '{}'
    );
  `,
  // 10: web sign-in with email + password or Google. An account is linked to a member (phone) once the
  //     person proves the phone with a texted code or their phone + PIN; texting always needs that.
  `
    CREATE TABLE accounts (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email_verified INTEGER NOT NULL DEFAULT 0,
      password_hash TEXT,
      google_sub TEXT UNIQUE,
      user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL,
      last_login_at INTEGER
    );
  `,
];
