// Brokerage account applications by secure link. Sensitive data (SSN, date of birth, ID) is NEVER asked for or
// accepted by text: a member texts APPLY and gets a one-time link (30 minutes) to a web form. The form's answers
// are encrypted at rest, never logged, and deleted 7 days after they were sent.
import crypto from 'node:crypto';
import { encrypt } from '../core/crypto.js';

export const LINK_TTL_MS = 30 * 60_000;
export const KEEP_MS = 7 * 24 * 3600_000;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/** Looks like someone texted an SSN or similar ID number. */
export const SSN_RE = /(?<!\d)\d{3}[- .]?\d{2}[- .]?\d{4}(?!\d)/;

export class ApplicationError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/** Make a one-time link for a member. Returns the URL (the token rides in the #fragment, so it is never in server logs). */
export function applicationLink(ctx, user) {
  const token = crypto.randomBytes(24).toString('base64url');
  ctx.db.prepare('INSERT INTO app_links (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(sha(token), user.id, ctx.now() + LINK_TTL_MS, ctx.now());
  return `${ctx.config.publicUrl}/apply.html#t=${token}`;
}

const FIELDS = {
  legalName: (v) => /^[\p{L} .'-]{3,80}$/u.test(v),
  dateOfBirth: (v) => /^\d{4}-\d{2}-\d{2}$/.test(v),
  ssn: (v) => /^\d{3}-?\d{2}-?\d{4}$/.test(v),
  street: (v) => v.length >= 3 && v.length <= 120,
  city: (v) => v.length >= 2 && v.length <= 60,
  state: (v) => /^[A-Z]{2}$/.test(v),
  zip: (v) => /^\d{5}(-\d{4})?$/.test(v),
  employment: (v) => ['employed', 'self_employed', 'unemployed', 'retired', 'student'].includes(v),
};

/** Submit the web form. The link works once. */
export function submitApplication(ctx, { token, form, acceptDisclosures }) {
  const link = ctx.db.prepare('SELECT * FROM app_links WHERE token_hash = ?').get(sha(token ?? ''));
  if (!link || link.used_at || link.expires_at < ctx.now()) throw new ApplicationError('This link has expired. Text APPLY for a new one.', 410);
  if (acceptDisclosures !== true) throw new ApplicationError('Please read and accept the disclosures.');
  const clean = {};
  for (const [k, ok] of Object.entries(FIELDS)) {
    const v = String(form?.[k] ?? '').trim().slice(0, 200);
    if (!ok(v)) throw new ApplicationError(`Please check: ${k}.`);
    clean[k] = v;
  }
  const used = ctx.db.prepare('UPDATE app_links SET used_at = ? WHERE id = ? AND used_at IS NULL').run(ctx.now(), link.id);
  if (!used.changes) throw new ApplicationError('This link was already used.', 410);
  ctx.db.prepare('INSERT INTO applications (user_id, data_enc, status, created_at, delete_after) VALUES (?, ?, ?, ?, ?)')
    .run(link.user_id, encrypt(JSON.stringify(clean), ctx.config.appSecret), 'received', ctx.now(), ctx.now() + KEEP_MS);
  ctx.audit.record(`member:${link.user_id}`, 'application_received', null, {});
  return { ok: true };
}

/** Delete old applications and links (run by the server every hour). */
export function purgeApplications(ctx) {
  const a = ctx.db.prepare('DELETE FROM applications WHERE delete_after < ?').run(ctx.now()).changes;
  ctx.db.prepare('DELETE FROM app_links WHERE expires_at < ?').run(ctx.now() - 24 * 3600_000);
  return a;
}
