// Member records shared by web sign-up, text sign-up and the Brightolio move.
import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

export function newReferralCode() {
  const bytes = crypto.randomBytes(6);
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
}

/** Insert a member (or return the existing one). pinHash '' means "no PIN yet": trading asks for one. */
export function createMember(ctx, { phone, pinHash = '', source = 'web', verified = 1, referral = null }) {
  const { db } = ctx;
  const existing = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
  if (existing) return existing;
  const referrer = referral ? db.prepare('SELECT id FROM users WHERE referral_code = ?').get(String(referral).toUpperCase()) : null;
  for (let i = 0; i < 5; i++) {
    try {
      db.prepare(
        `INSERT INTO users (phone, pin_hash, verified, cash_cents, created_at, source, referral_code, referred_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(phone, pinHash, verified, ctx.config.paperStartingCashCents, ctx.now(), source, newReferralCode(), referrer?.id ?? null);
      break;
    } catch (err) {
      if (!/UNIQUE.*referral_code/.test(err.message) || i === 4) throw err;
    }
  }
  const user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
  if (referrer) ctx.audit.record('system', 'referral_signup', `member:${user.id}`, { referrer: referrer.id });
  return user;
}

export function ensureReferralCode(ctx, user) {
  if (user.referral_code) return user.referral_code;
  const code = newReferralCode();
  ctx.db.prepare('UPDATE users SET referral_code = ? WHERE id = ?').run(code, user.id);
  return code;
}
