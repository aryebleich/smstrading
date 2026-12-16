// Admin-controlled settings, stored in the database. Every key has a type and a safe default;
// anything that spends money or reaches real people defaults to OFF or zero.
export const SCHEMA = {
  sending_enabled: { type: 'boolean', default: false, label: 'Sending (real texts and calls)' },
  daily_spend_cap_usd: { type: 'number', default: 5, min: 0, max: 100000, label: 'Daily spend cap (USD)' },
  quiet_start_hour: { type: 'number', default: 21, min: 0, max: 23, integer: true, label: 'Quiet hours start (recipient local hour)' },
  quiet_end_hour: { type: 'number', default: 8, min: 0, max: 23, integer: true, label: 'Quiet hours end (recipient local hour)' },
  signup_by_text: { type: 'boolean', default: true, label: 'Allow sign-up by text' },
  referral_bonus_texts: { type: 'number', default: 100, min: 0, max: 10000, integer: true, label: 'Bonus texts for both people when a referral pays' },
  ai_enabled: { type: 'boolean', default: false, label: 'AI assistant' },
  ai_monthly_cap_usd: { type: 'number', default: 0, min: 0, max: 100000, label: 'AI monthly spend cap (USD)' },
  max_order_usd: { type: 'number', default: 10000, min: 0, max: 10000000, label: 'Largest buy per order, per member (USD, 0 = no limit)' },
  max_orders_per_day: { type: 'number', default: 25, min: 0, max: 10000, integer: true, label: 'Orders per member per 24 hours (0 = no limit)' },
  orders_paused: { type: 'boolean', default: false, label: 'Pause ALL new orders (order kill switch)' },
  legal_review_approved: { type: 'boolean', default: false, owner: true, label: 'Owner lock: lawyer approved live trading (live orders need this AND the live-trading switch)' },
  margin_enabled: { type: 'boolean', default: false, owner: true, label: 'Owner lock: allow buys larger than the member\'s cash (margin)' },
  leveraged_etfs_enabled: { type: 'boolean', default: false, owner: true, label: 'Owner lock: allow buying leveraged and inverse ETFs' },
  live_trading_enabled: { type: 'boolean', default: false, label: 'Real-money trading through members\' own brokers' },
  business_tier_enabled: { type: 'boolean', default: false, label: 'White-label business tier' },
  marketing_enabled: { type: 'boolean', default: false, label: 'Marketing texts (needs marketing consent)' },
  phone_line_enabled: { type: 'boolean', default: false, label: 'Phone line (IVR)' },
  yiddish_enabled: { type: 'boolean', default: false, label: 'Yiddish on the phone line' },
  applications_enabled: { type: 'boolean', default: false, label: 'Brokerage applications (secure link)' },
  support_contact: { type: 'string', default: '', max: 120, label: 'Support contact shown in HELP replies' },
  cost_per_segment_usd: { type: 'number', default: 0.01, min: 0, max: 1, label: 'Estimated cost per SMS segment (USD)' },
  cost_per_mms_usd: { type: 'number', default: 0.025, min: 0, max: 1, label: 'Estimated cost per MMS (USD)' },
};

export class SettingsError extends Error {}

export function validate(key, value) {
  const s = SCHEMA[key];
  if (!s) throw new SettingsError(`Unknown setting: ${key}`);
  if (s.type === 'boolean') {
    if (typeof value !== 'boolean') throw new SettingsError(`${key} must be true or false`);
    return value;
  }
  if (s.type === 'number') {
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new SettingsError(`${key} must be a number`);
    if (s.integer && !Number.isInteger(n)) throw new SettingsError(`${key} must be a whole number`);
    if (n < s.min || n > s.max) throw new SettingsError(`${key} must be between ${s.min} and ${s.max}`);
    return n;
  }
  const str = String(value ?? '');
  if (str.length > s.max) throw new SettingsError(`${key} is too long`);
  return str;
}

export function createSettings(db, { now = Date.now } = {}) {
  const read = db.prepare('SELECT value FROM settings WHERE key = ?');
  const write = db.prepare(
    `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
  );
  return {
    get(key) {
      if (!SCHEMA[key]) throw new SettingsError(`Unknown setting: ${key}`);
      const row = read.get(key);
      return row ? JSON.parse(row.value) : SCHEMA[key].default;
    },
    set(key, value, actor = 'system') {
      const v = validate(key, value);
      write.run(key, JSON.stringify(v), now(), actor);
      return v;
    },
    all() {
      return Object.fromEntries(Object.keys(SCHEMA).map((k) => [k, this.get(k)]));
    },
  };
}
