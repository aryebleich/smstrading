// Web accounts: email + password, or Google. Texting and trading always need a verified phone (member);
// an account is linked to one once the person proves the phone.
import { hashSecret, checkSecret } from '../core/crypto.js';

export class AccountError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$/;
// A fixed hash so wrong-email and wrong-password take the same time.
const DUMMY = hashSecret('not-a-real-password');

export function createAccounts(ctx) {
  const { db, now } = ctx;
  const byEmail = (email) => db.prepare('SELECT * FROM accounts WHERE email = ?').get(email);
  const get = (id) => db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);

  return {
    get,
    signup({ email, password }) {
      const e = String(email ?? '').trim().toLowerCase();
      const p = String(password ?? '');
      if (!EMAIL_RE.test(e) || e.length > 200) throw new AccountError('Enter a valid email.');
      if (p.length < 8 || p.length > 200) throw new AccountError('Password must be at least 8 characters.');
      const existing = byEmail(e);
      if (existing) {
        throw new AccountError(existing.google_sub && !existing.password_hash
          ? 'This email signs in with Google. Use "Continue with Google".' : 'This email already has an account. Log in instead.', 409);
      }
      const r = db.prepare('INSERT INTO accounts (email, password_hash, created_at, last_login_at) VALUES (?, ?, ?, ?)')
        .run(e, hashSecret(p), now(), now());
      return get(r.lastInsertRowid);
    },
    login({ email, password }) {
      const a = byEmail(String(email ?? '').trim().toLowerCase());
      const ok = checkSecret(String(password ?? ''), a?.password_hash || DUMMY);
      if (!a || !a.password_hash || !ok) throw new AccountError('Wrong email or password.', 401);
      db.prepare('UPDATE accounts SET last_login_at = ? WHERE id = ?').run(now(), a.id);
      return a;
    },
    /** Google proved the person owns this email. */
    google({ sub, email, emailVerified }) {
      if (!emailVerified) throw new AccountError('Your Google email is not verified.', 403);
      let a = db.prepare('SELECT * FROM accounts WHERE google_sub = ?').get(sub) ?? byEmail(email);
      if (!a) {
        const r = db.prepare('INSERT INTO accounts (email, email_verified, google_sub, created_at, last_login_at) VALUES (?, 1, ?, ?, ?)')
          .run(email, sub, now(), now());
        return get(r.lastInsertRowid);
      }
      if (!a.email_verified) {
        // Someone may have registered this email with a password before its owner arrived: Google proves
        // ownership, so drop that password and phone link (the owner re-links with phone + PIN).
        db.prepare('UPDATE accounts SET password_hash = NULL, user_id = NULL WHERE id = ?').run(a.id);
        ctx.audit.record(`account:${a.id}`, 'account_claimed_by_google', null, {});
      }
      db.prepare('UPDATE accounts SET google_sub = ?, email_verified = 1, last_login_at = ? WHERE id = ?').run(sub, now(), a.id);
      return get(a.id);
    },
    /** Link to the member whose phone was just proven (code or phone + PIN). */
    link(accountId, userId) {
      const a = get(accountId);
      if (!a || a.user_id === userId) return;
      db.prepare('UPDATE accounts SET user_id = NULL WHERE user_id = ?').run(userId); // one account per member
      db.prepare('UPDATE accounts SET user_id = ? WHERE id = ?').run(userId, accountId);
      ctx.audit.record(`member:${userId}`, 'account_linked', `account:${accountId}`, {});
    },
  };
}
