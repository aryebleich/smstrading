// Moving Brightolio members over. The owner exports a signed file from Brightolio (docs/IMPORT_FORMAT.md) and
// uploads it in Admin. Nothing is texted on import (we have no consent yet): each member gets a claim link,
// which Brightolio sends them through its own channel. Consent is recorded only when the member taps
// "Yes, text me" on the claim page. Opt-outs come over as permanent suppressions. Unclaimed records are
// deleted after 90 days.
import crypto from 'node:crypto';
import { normalizePhone } from '../core/crypto.js';
import { createMember } from './members.js';
import { parseAlert, MAX_ALERTS } from './alerts.js';
import { SYMBOL_RE } from '../market.js';

export const UNCLAIMED_KEEP_MS = 90 * 24 * 3600_000;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

export class ImportError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function signImport(payload, secret) {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/** file = { payload: '<JSON string>', signature: '<hex HMAC-SHA256 of payload with IMPORT_SECRET>' } */
export function importBrightolio(ctx, file) {
  const secret = ctx.config.importSecret;
  if (!secret) throw new ImportError('Set the IMPORT_SECRET GitHub secret first (the same value Brightolio signs with).', 503);
  const payload = String(file?.payload ?? '');
  const given = Buffer.from(String(file?.signature ?? ''), 'hex');
  const want = Buffer.from(signImport(payload, secret), 'hex');
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) throw new ImportError('Signature does not match. The file was changed or signed with another secret.', 401);
  let data;
  try { data = JSON.parse(payload); } catch { throw new ImportError('The payload is not valid JSON.'); }
  if (data?.format !== 'brightolio-members-v1' || !Array.isArray(data.members)) throw new ImportError('Unknown file format.');
  if (data.members.length > 50_000) throw new ImportError('Too many members in one file (max 50,000).');

  const out = { added: 0, suppressed: 0, skipped: 0, alreadyMembers: 0, links: [] };
  for (const m of data.members) {
    const phone = normalizePhone(m?.phone);
    if (!phone) { out.skipped++; continue; }
    if (m.optedOut === true) {
      if (!ctx.consent.isOptedOut(phone)) ctx.consent.optOut(phone, 'brightolio_import');
      out.suppressed++;
      continue;
    }
    if (ctx.consent.isOptedOut(phone)) { out.suppressed++; continue; }
    if (ctx.db.prepare('SELECT 1 FROM users WHERE phone = ?').get(phone)) { out.alreadyMembers++; continue; }
    const token = crypto.randomBytes(24).toString('base64url');
    const watchlist = (Array.isArray(m.watchlist) ? m.watchlist : []).map((x) => String(x).toUpperCase()).filter((x) => SYMBOL_RE.test(x)).slice(0, 100);
    const alerts = (Array.isArray(m.alerts) ? m.alerts : []).map((x) => parseAlert(String(x).toUpperCase().split(/\s+/)))
      .filter((a) => !a.error).slice(0, MAX_ALERTS).map(({ symbol, type, threshold }) => ({ symbol, type, threshold }));
    ctx.db.prepare(`INSERT INTO imports (phone, ref, token_hash, created_at, delete_after, extra) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(phone) DO UPDATE SET token_hash = excluded.token_hash, delete_after = excluded.delete_after, extra = excluded.extra`)
      .run(phone, String(m.id ?? '').slice(0, 64), sha(token), ctx.now(), ctx.now() + UNCLAIMED_KEEP_MS, JSON.stringify({ watchlist, alerts }));
    out.added++;
    out.links.push({ ref: m.id ?? null, phoneLast4: phone.slice(-4), url: `${ctx.config.publicUrl}/claim.html#t=${token}` });
  }
  ctx.audit.record('admin', 'brightolio_import', null, { added: out.added, suppressed: out.suppressed, skipped: out.skipped });
  return out;
}

const findClaim = (ctx, token) => {
  const row = ctx.db.prepare('SELECT * FROM imports WHERE token_hash = ?').get(sha(token ?? ''));
  if (!row || row.claimed_at || row.delete_after < ctx.now()) throw new ImportError('This link is no longer valid. Sign up on the home page instead.', 410);
  return row;
};

export function claimInfo(ctx, token) {
  const row = findClaim(ctx, token);
  return { phoneLast4: row.phone.slice(-4) };
}

/** The member tapped "Yes, text me": create the member and record consent with the exact wording. */
export function claim(ctx, { token, agree, ip = null, userAgent = null }) {
  const row = findClaim(ctx, token);
  if (agree !== true) throw new ImportError('Tick the box to agree to texts, or just close this page.');
  if (ctx.consent.isOptedOut(row.phone)) throw new ImportError('This number opted out. Text START to opt back in.', 409);
  const user = createMember(ctx, { phone: row.phone, source: 'brightolio', verified: 1 });
  ctx.consent.grant({ phone: row.phone, memberId: user.id, version: 'service-claim-v1', source: 'claim_link', ip, userAgent });
  ctx.db.prepare('UPDATE imports SET claimed_at = ?, member_id = ? WHERE id = ?').run(ctx.now(), user.id, row.id);
  // Bring over their watchlist and alerts (switched on only now, after consent).
  const extra = JSON.parse(row.extra || '{}');
  const w = ctx.db.prepare('INSERT OR IGNORE INTO watchlist (user_id, symbol, added_at) VALUES (?, ?, ?)');
  for (const sym of extra.watchlist ?? []) w.run(user.id, sym, ctx.now());
  const a = ctx.db.prepare('INSERT INTO alerts (user_id, symbol, type, threshold, created_at) VALUES (?, ?, ?, ?, ?)');
  for (const al of extra.alerts ?? []) a.run(user.id, al.symbol, al.type, al.threshold ?? null, ctx.now());
  ctx.audit.record(`member:${user.id}`, 'brightolio_claimed', null, {});
  return user;
}

export function purgeImports(ctx) {
  return ctx.db.prepare('DELETE FROM imports WHERE claimed_at IS NULL AND delete_after < ?').run(ctx.now()).changes;
}
