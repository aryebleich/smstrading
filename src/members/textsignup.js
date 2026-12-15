// Sign-up by text, with express written consent captured in the conversation itself:
//   1. A new number texts anything (or JOIN <code>): we reply once with the full disclosure and ask for YES.
//   2. YES within 24 hours: consent is recorded with that exact wording, and the member is created.
// Nothing else is sent to the number unless they reply YES.
import { consentText } from '../compliance/wording.js';
import { createMember } from './members.js';

const WINDOW = 24 * 3600_000;

export async function textSignup(ctx, phone, body) {
  const { db, config, settings } = ctx;
  if (!settings.get('signup_by_text')) return `${config.appName}: sign up at ${config.publicUrl}`;
  const words = String(body ?? '').trim().toUpperCase().split(/\s+/);
  const pending = db.prepare('SELECT * FROM text_signups WHERE phone = ? AND expires_at > ?').get(phone, ctx.now());

  if (pending && ['YES', 'Y'].includes(words[0])) {
    db.prepare('DELETE FROM text_signups WHERE phone = ?').run(phone);
    const user = createMember(ctx, { phone, source: 'sms', referral: pending.referral });
    ctx.consent.grant({ phone, memberId: user.id, version: 'service-sms-v1', source: 'sms' });
    ctx.audit.record('sms', 'signup', `member:${user.id}`, { via: 'text' });
    return `Welcome to ${config.appName}! Paper trading is on (fake money). Try: PRICE AAPL, WATCH AAPL, MENU. ` +
      'To trade, set a PIN: reply PIN and 4-8 digits. Set your time zone: TZ ET (or CT, MT, PT). Reply STOP to opt out.';
  }

  const referral = words[0] === 'JOIN' && /^[A-Z0-9]{6}$/.test(words[1] ?? '') ? words[1] : pending?.referral ?? null;
  db.prepare(
    `INSERT INTO text_signups (phone, referral, expires_at) VALUES (?, ?, ?)
     ON CONFLICT(phone) DO UPDATE SET referral = excluded.referral, expires_at = excluded.expires_at`,
  ).run(phone, referral, ctx.now() + WINDOW);
  return consentText('service-sms-v1', { appName: config.appName }).text;
}
