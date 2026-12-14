// Consent and opt-out ledgers. Both are append-only (database triggers refuse UPDATE and DELETE),
// so the full history is kept forever; the current state is the latest row.
import { consentText } from './wording.js';

export function createConsent(db, { now = Date.now, appName = 'Tickerline' } = {}) {
  const latestConsent = db.prepare('SELECT action FROM consents WHERE phone = ? AND kind = ? ORDER BY id DESC LIMIT 1');
  const latestOptout = db.prepare("SELECT action FROM optouts WHERE phone = ? AND scope = ? ORDER BY id DESC LIMIT 1");
  const insConsent = db.prepare(
    'INSERT INTO consents (phone, member_id, kind, action, source, wording, wording_version, ip, user_agent, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const insOptout = db.prepare('INSERT INTO optouts (phone, scope, action, source, at) VALUES (?, ?, ?, ?, ?)');

  return {
    /** Record consent given with an exact wording version (web form, SMS YES, phone line, claim link). */
    grant({ phone, memberId = null, version, source, ip = null, userAgent = null }) {
      const w = consentText(version, { appName });
      insConsent.run(phone, memberId, w.kind, 'grant', source, w.text, w.version, ip, userAgent ? String(userAgent).slice(0, 200) : null, now());
      return w;
    },
    /** Consent for a business sender's list (kind business:<id>); the sender supplies its own wording. */
    grantBusiness({ phone, businessId, wording, source, ip = null }) {
      insConsent.run(phone, null, `business:${businessId}`, 'grant', source, String(wording).slice(0, 1000), 'business', ip, null, now());
    },
    revoke({ phone, kind, source }) {
      insConsent.run(phone, null, kind, 'revoke', source, null, null, null, null, now());
    },
    has(phone, kind) {
      return latestConsent.get(phone, kind)?.action === 'grant';
    },
    optOut(phone, source, scope = 'all') {
      insOptout.run(phone, scope, 'out', source, now());
    },
    optIn(phone, source, scope = 'all') {
      insOptout.run(phone, scope, 'in', source, now());
    },
    /** Opted out of everything, or of this business's list. */
    isOptedOut(phone, scope = 'all') {
      if (latestOptout.get(phone, 'all')?.action === 'out') return true;
      return scope !== 'all' && latestOptout.get(phone, scope)?.action === 'out';
    },
    history(phone) {
      return {
        consents: db.prepare('SELECT kind, action, source, wording, wording_version, ip, at FROM consents WHERE phone = ? ORDER BY id').all(phone),
        optouts: db.prepare('SELECT scope, action, source, at FROM optouts WHERE phone = ? ORDER BY id').all(phone),
      };
    },
  };
}
