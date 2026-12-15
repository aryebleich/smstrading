// White-label business senders: they apply and accept the terms, the owner approves them in Admin,
// they get an API key (shown once, stored hashed), keep their own opt-in lists (consent kind business:<id>),
// and every message is checked for banned phrases. 3 violations in 30 days = automatic suspension.
import crypto from 'node:crypto';

export const TERMS_VERSION = 'business-terms-v1';
export const MAX_VIOLATIONS = 3;
const WINDOW = 30 * 24 * 3600_000;

export function businessTerms(appName) {
  return [
    `${appName} business sender terms (${TERMS_VERSION}):`,
    '1. You text only people who gave you express written consent to get texts from you, and you keep proof of it.',
    '2. Every first message says who you are and that replying STOP opts out. STOP, HELP and quiet hours are enforced for you.',
    '3. No investment tips, buy/sell calls, promised or guaranteed returns, "can\'t lose", pump-style hype or urgency, and no content about securities without our risk line.',
    '4. Never ask for Social Security numbers, account numbers, passwords or ID photos by text.',
    '5. We check every message. Messages with banned content are refused; 3 refusals in 30 days suspend your account. We may suspend you at any time for abuse.',
    '6. You pay the prices shown in your agreement before sending. Your API key is secret: keep it safe and tell us if it leaks.',
  ].join('\n');
}

export class BusinessError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const keyHash = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');

export function createBusinesses(ctx) {
  const { db, now } = ctx;
  const get = (id) => db.prepare('SELECT * FROM businesses WHERE id = ?').get(id);
  const violations30d = (id) =>
    db.prepare('SELECT COUNT(*) n FROM business_violations WHERE business_id = ? AND at > ?').get(id, now() - WINDOW).n;

  return {
    terms: () => businessTerms(ctx.config.appName),

    /** A business applies. Terms must be accepted; the application waits for the owner's approval. */
    apply({ name, email, acceptTerms, ip = null }) {
      if (!ctx.settings.get('business_tier_enabled')) throw new BusinessError('Business accounts are not open yet.', 403);
      const n = String(name ?? '').trim().slice(0, 80);
      const e = String(email ?? '').trim().slice(0, 120);
      if (n.length < 2) throw new BusinessError('Enter your business name.');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new BusinessError('Enter a valid email.');
      if (acceptTerms !== true) throw new BusinessError('You must accept the business sender terms.');
      const r = db.prepare(`INSERT INTO businesses (name, email, status, terms_version, terms_accepted_at, terms_ip, created_at)
        VALUES (?, ?, 'pending', ?, ?, ?, ?)`).run(n, e, TERMS_VERSION, now(), ip, now());
      ctx.audit.record('business', 'business_applied', String(r.lastInsertRowid), { terms: TERMS_VERSION });
      return get(r.lastInsertRowid);
    },

    /** Owner approves: the business becomes active and gets a new API key (returned once). */
    approve(id, actor = 'admin') {
      const b = get(id);
      if (!b) throw new BusinessError('No such business.', 404);
      const key = `tlb_${crypto.randomBytes(24).toString('base64url')}`;
      db.prepare('UPDATE business_keys SET revoked_at = ? WHERE business_id = ? AND revoked_at IS NULL').run(now(), id);
      db.prepare('INSERT INTO business_keys (business_id, key_hash, prefix, created_at) VALUES (?, ?, ?, ?)')
        .run(id, keyHash(key), key.slice(0, 8), now());
      db.prepare("UPDATE businesses SET status = 'active', suspended_reason = NULL WHERE id = ?").run(id);
      ctx.audit.record(actor, 'business_approved', String(id), { key: key.slice(0, 8) });
      return { business: get(id), apiKey: key };
    },

    suspend(id, reason = 'admin', actor = 'admin') {
      if (!get(id)) throw new BusinessError('No such business.', 404);
      db.prepare("UPDATE businesses SET status = 'suspended', suspended_reason = ? WHERE id = ?").run(String(reason).slice(0, 200), id);
      ctx.audit.record(actor, 'business_suspended', String(id), { reason });
    },

    reinstate(id, actor = 'admin') {
      const b = get(id);
      if (!b) throw new BusinessError('No such business.', 404);
      if (b.status === 'pending') throw new BusinessError('Approve the application instead.');
      db.prepare("UPDATE businesses SET status = 'active', suspended_reason = NULL WHERE id = ?").run(id);
      ctx.audit.record(actor, 'business_reinstated', String(id), {});
    },

    /** Find the active-or-not business for an API key (null when unknown or revoked). */
    authenticate(key) {
      if (!key || !String(key).startsWith('tlb_')) return null;
      const row = db.prepare('SELECT business_id FROM business_keys WHERE key_hash = ? AND revoked_at IS NULL').get(keyHash(key));
      return row ? get(row.business_id) : null;
    },

    canSend(id) {
      return ctx.settings.get('business_tier_enabled') && get(id)?.status === 'active';
    },

    /** Record refused content; suspends at MAX_VIOLATIONS within 30 days. Returns true when now suspended. */
    violation(id, problems) {
      db.prepare('INSERT INTO business_violations (business_id, reason, at) VALUES (?, ?, ?)').run(id, problems.join('; ').slice(0, 300), now());
      ctx.audit.record('system', 'business_violation', String(id), { problems });
      if (violations30d(id) >= MAX_VIOLATIONS && get(id)?.status === 'active') {
        this.suspend(id, `${MAX_VIOLATIONS} content violations in 30 days`, 'system');
        return true;
      }
      return false;
    },

    subscribers(id) {
      return db.prepare(`SELECT COUNT(*) n FROM (
        SELECT phone, action FROM consents c WHERE kind = ? AND id = (SELECT MAX(id) FROM consents WHERE phone = c.phone AND kind = c.kind)
      ) WHERE action = 'grant'`).get(`business:${id}`).n;
    },

    list() {
      return db.prepare('SELECT id, name, email, status, suspended_reason, terms_version, terms_accepted_at, created_at FROM businesses ORDER BY id DESC').all()
        .map((b) => ({ ...b, subscribers: this.subscribers(b.id), violations30d: violations30d(b.id) }));
    },
    get,
  };
}
