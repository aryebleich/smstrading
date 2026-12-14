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
];
