// Every inbound text goes through here: record it (no body), honor STOP/START/HELP first and
// instantly, then hand anything else to the command handler and reply through the outbound gate.
import { classify } from '../compliance/keywords.js';
import { replies } from '../compliance/wording.js';
import { normalizePhone } from '../core/crypto.js';
import { handleCommand } from '../commands.js';
import { textSignup } from '../members/textsignup.js';

export async function handleInbound(ctx, { from, body }) {
  const phone = normalizePhone(from);
  if (!phone) return { reply: '' };
  const { db, consent, outbound, settings, config } = ctx;
  const user = db.prepare('SELECT id, opted_out FROM users WHERE phone = ?').get(phone);
  outbound.recordInbound({ from: phone, memberId: user?.id ?? null });
  const r = replies({ appName: config.appName, support: settings.get('support_contact') });
  const say = async (text, kind) => {
    await outbound.send({ to: phone, body: text, kind, memberId: user?.id });
    return { reply: text, kind };
  };

  const kw = classify(body);
  if (kw?.type === 'stop') {
    // Opt-outs take effect before anything else and are kept forever.
    consent.optOut(phone, kw.cancel ? 'sms:CANCEL' : 'sms:STOP');
    if (user) {
      db.prepare('UPDATE users SET opted_out = 1 WHERE id = ?').run(user.id);
      db.prepare('DELETE FROM pending_orders WHERE user_id = ?').run(user.id);
    }
    let cancelled = null;
    if (user && kw.cancel) {
      try {
        cancelled = await ctx.billing?.cancelForMember?.(user.id, 'sms:CANCEL');
      } catch (err) {
        ctx.log.error('cancel_failed', { err });
        cancelled = `We couldn't cancel your plan automatically; cancel at ${config.publicUrl}/#billing or we'll do it within 1 business day.`;
        ctx.audit.record('sms', 'cancel_needs_followup', `member:${user.id}`, {});
      }
    }
    ctx.audit.record('sms', 'opt_out', user ? `member:${user.id}` : 'non-member', { via: kw.cancel ? 'CANCEL' : 'STOP' });
    return say(cancelled ? `${r.stop} ${cancelled}` : r.stop, 'optout_confirm');
  }
  if (kw?.type === 'start') {
    consent.optIn(phone, 'sms:START');
    if (user) db.prepare('UPDATE users SET opted_out = 0 WHERE id = ?').run(user.id);
    ctx.audit.record('sms', 'opt_in', user ? `member:${user.id}` : 'non-member', {});
    if (!user && kw.join) return say(await textSignup(ctx, phone, body), 'reply');
    return say(user ? r.start : `${r.start} New here? Sign up at ${config.publicUrl}`, 'reply');
  }
  if (kw?.type === 'help') return say(r.help, 'help');

  if (consent.isOptedOut(phone)) return { reply: '' }; // silence until START

  if (user && ctx.billing?.check(user.id) === 'quota') {
    const notice = ctx.billing.quotaNotice(user.id);
    return notice ? say(notice, 'notice') : { reply: '' };
  }

  const reply = await handleCommand(ctx, phone, body);
  if (!reply) return { reply: '' };
  const text = typeof reply === 'string' ? reply : reply.text;
  const res = await outbound.send({ to: phone, body: text, kind: 'reply', memberId: user?.id, symbols: reply.symbols, media: reply.media });
  return { reply: text, status: res.status };
}
