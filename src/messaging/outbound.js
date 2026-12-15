// The ONE way any text leaves the system. Nothing else may call a provider's send():
// a test (test/outbound.test.js) greps the source tree to keep it that way.
//
// Checks, in order:
//   1. kill switch       live providers send only when Admin -> Sending is on
//   2. opt-outs          opted-out numbers get nothing but the one STOP confirmation (and HELP)
//   3. consent           alerts/summaries need service consent; marketing needs marketing consent
//                        and Admin -> Marketing on; business sends need consent for that business
//   4. content           banned phrases / pump-style hype are refused; risk notes are added
//   5. quiet hours       non-reply texts wait for the recipient's daytime (stored encrypted)
//   6. plan allowance   members' replies/alerts count against their plan, then text-pack credits
//   7. daily spend cap   estimated cost of today's live sends may not pass the Admin cap
// Every decision is written to the messages table without the body.
import crypto from 'node:crypto';
import { encrypt, decrypt } from '../core/crypto.js';
import { checkContent, withRiskNotes } from '../compliance/content.js';
import { isQuiet, nextAllowed } from '../compliance/quiet.js';
import { segmentInfo } from './segments.js';

// kind -> rules
export const KINDS = {
  reply: { consent: null, quiet: false, riskLine: false, whenOptedOut: false },
  otp: { consent: null, quiet: false, riskLine: false, whenOptedOut: false },
  help: { consent: null, quiet: false, riskLine: false, whenOptedOut: true },
  optout_confirm: { consent: null, quiet: false, riskLine: false, whenOptedOut: true },
  notice: { consent: null, quiet: false, riskLine: false, whenOptedOut: false }, // e.g. the one "you ran out of texts" notice
  service: { consent: 'service', quiet: true, riskLine: true, whenOptedOut: false, ttlMs: 12 * 3600_000 },
  marketing: { consent: 'marketing', quiet: true, riskLine: true, whenOptedOut: false, ttlMs: 48 * 3600_000 },
  business: { consent: 'business', quiet: true, riskLine: true, whenOptedOut: false, ttlMs: 24 * 3600_000 },
};

export const phoneHash = (phone, secret) => crypto.createHmac('sha256', secret).update(`phone:${phone}`).digest('hex').slice(0, 32);
const today = (ms) => new Date(ms).toISOString().slice(0, 10);

export function createOutbound(ctx) {
  const { db, settings, consent, log } = ctx;
  const secret = ctx.config.appSecret;
  const provider = () => ctx.sms;

  const insMsg = db.prepare(
    `INSERT INTO messages (at, direction, phone_hash, phone_last4, member_id, business_id, kind, provider, provider_message_id,
       segments, media, cost_microusd, status, reason, error_code, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const addSpend = db.prepare(
    `INSERT INTO spend_daily (day, cost_microusd, segments) VALUES (?, ?, ?)
     ON CONFLICT(day) DO UPDATE SET cost_microusd = cost_microusd + excluded.cost_microusd, segments = segments + excluded.segments`,
  );
  const spentToday = db.prepare('SELECT cost_microusd FROM spend_daily WHERE day = ?');
  const memberByPhone = db.prepare('SELECT id, tz FROM users WHERE phone = ?');

  function record(dir, m, status, extra = {}) {
    const t = ctx.now();
    const r = insMsg.run(
      t, dir, phoneHash(m.to ?? m.from, secret), String(m.to ?? m.from).slice(-4), m.memberId ?? null, m.businessId ?? null,
      m.kind ?? 'reply', provider().name, extra.providerId ?? null, extra.segments ?? 0, m.media?.length ? 1 : 0,
      extra.cost ?? 0, status, extra.reason ?? null, extra.errorCode ?? null, t,
    );
    return Number(r.lastInsertRowid);
  }

  function costMicro(segments, media) {
    const usd = media ? settings.get('cost_per_mms_usd') : segments * settings.get('cost_per_segment_usd');
    return Math.round(usd * 1e6);
  }

  /**
   * send({ to, body, kind, memberId?, businessId?, media?: [url], symbols?: [ticker] })
   * Returns { status: 'sent'|'blocked'|'deferred'|'failed', reason?, id }
   */
  async function send(msg) {
    const rules = KINDS[msg.kind ?? 'reply'];
    if (!rules) throw new Error(`Unknown message kind: ${msg.kind}`);
    const m = { ...msg, kind: msg.kind ?? 'reply' };
    const member = memberByPhone.get(m.to);
    if (m.memberId == null && member) m.memberId = member.id;
    const block = (reason) => {
      log.info('sms_blocked', { to: m.to, kind: m.kind, reason });
      return { status: 'blocked', reason, id: record('out', m, 'blocked', { reason }) };
    };
    const p = provider();

    if (p.live && !settings.get('sending_enabled')) return block('sending_off');

    const scope = m.kind === 'business' ? `business:${m.businessId}` : 'all';
    if (!rules.whenOptedOut && consent.isOptedOut(m.to, scope)) return block('opted_out');

    if (rules.consent === 'service' && !consent.has(m.to, 'service')) return block('no_consent');
    if (rules.consent === 'marketing') {
      if (!settings.get('marketing_enabled')) return block('marketing_off');
      if (!consent.has(m.to, 'marketing')) return block('no_consent');
    }
    if (rules.consent === 'business') {
      if (!settings.get('business_tier_enabled')) return block('business_tier_off');
      if (ctx.businesses && !ctx.businesses.canSend(m.businessId)) return block('business_suspended');
      if (!consent.has(m.to, `business:${m.businessId}`)) return block('no_consent');
    }

    const problems = checkContent(m.body);
    if (problems.length) {
      log.warn('sms_content_refused', { kind: m.kind, reason: problems.join('; ') });
      return { ...block('content'), problems };
    }
    let body = withRiskNotes(m.body, { riskLine: rules.riskLine, symbols: m.symbols ?? [] });
    const p0 = provider();
    if (m.media?.length && !p0.supportsMms) {
      // Plain-SMS carriers (the Android gateway): send the picture as a link instead.
      body = `${body}\n${m.media[0]}`;
      m.media = undefined;
    }

    const quiet = { startHour: settings.get('quiet_start_hour'), endHour: settings.get('quiet_end_hour') };
    if (rules.quiet && !m.ignoreQuiet && isQuiet(ctx.now(), member?.tz, quiet)) {
      const when = nextAllowed(ctx.now(), member?.tz, quiet);
      if (when == null) return block('quiet_hours');
      db.prepare(
        `INSERT INTO deferred_messages (phone, body_enc, kind, member_id, business_id, meta, not_before, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(m.to, encrypt(m.body, secret), m.kind, m.memberId ?? null, m.businessId ?? null,
        JSON.stringify({ media: m.media ?? null, symbols: m.symbols ?? null }), when, ctx.now() + rules.ttlMs, ctx.now());
      return { status: 'deferred', until: when, id: record('out', m, 'deferred', { reason: 'quiet_hours' }) };
    }

    // Plan allowance: replies and alerts to members count; STOP/HELP/codes/notices never do.
    const metered = m.memberId != null && ctx.billing && (m.kind === 'reply' || m.kind === 'service');
    if (metered && ctx.billing.check(m.memberId) === 'quota') return block('quota');

    const { segments } = segmentInfo(body);
    const cost = costMicro(segments, m.media?.length);
    if (p.live) {
      const cap = Math.round(settings.get('daily_spend_cap_usd') * 1e6);
      const spent = spentToday.get(today(ctx.now()))?.cost_microusd ?? 0;
      if (spent + cost > cap) return block('spend_cap');
    }

    try {
      const statusCallback = p.live ? `${ctx.config.publicUrl}/sms/status` : undefined;
      const res = await p.send(m.to, body, { media: m.media, statusCallback });
      if (p.live) addSpend.run(today(ctx.now()), cost, segments);
      if (metered) ctx.billing.charge(m.memberId);
      const id = record('out', m, 'sent', { segments, cost: p.live ? cost : 0, providerId: res?.id ?? null });
      return { status: 'sent', id, segments };
    } catch (err) {
      log.error('sms_send_failed', { to: m.to, kind: m.kind, err });
      return { status: 'failed', id: record('out', m, 'failed', { segments, errorCode: String(err.code ?? err.status ?? 'error').slice(0, 40) }) };
    }
  }

  /** Send deferred texts that are due; drop ones past their expiry. Run every minute by the scheduler. */
  async function flushDeferred() {
    const t = ctx.now();
    db.prepare('DELETE FROM deferred_messages WHERE expires_at < ?').run(t);
    const due = db.prepare('SELECT * FROM deferred_messages WHERE not_before <= ? ORDER BY id LIMIT 200').all(t);
    let sent = 0;
    for (const d of due) {
      db.prepare('DELETE FROM deferred_messages WHERE id = ?').run(d.id);
      const meta = JSON.parse(d.meta || '{}');
      const r = await send({
        to: d.phone, body: decrypt(d.body_enc, secret), kind: d.kind, memberId: d.member_id, businessId: d.business_id,
        media: meta.media ?? undefined, symbols: meta.symbols ?? undefined,
      });
      if (r.status === 'sent') sent++;
    }
    return { due: due.length, sent };
  }

  function recordInbound({ from, kind = 'inbound', memberId = null, segments = 1 }) {
    return record('in', { from, kind, memberId }, 'received', { segments });
  }

  /** Delivery receipt from the provider: update the message row (and the real cost when given). */
  function applyStatus({ providerMessageId, status, errorCode = null, costUsd = null }) {
    if (!providerMessageId || !['sent', 'delivered', 'failed'].includes(status)) return 0;
    const row = db.prepare('SELECT id, cost_microusd, at, status FROM messages WHERE provider = ? AND provider_message_id = ?')
      .get(provider().name, String(providerMessageId));
    if (!row || row.status === 'delivered' && status === 'sent') return 0; // receipts can arrive out of order
    let cost = row.cost_microusd;
    if (costUsd != null) {
      cost = Math.round(costUsd * 1e6);
      db.prepare('UPDATE spend_daily SET cost_microusd = MAX(0, cost_microusd + ?) WHERE day = ?').run(cost - row.cost_microusd, today(row.at));
    }
    db.prepare('UPDATE messages SET status = ?, error_code = ?, cost_microusd = ?, updated_at = ? WHERE id = ?')
      .run(status, errorCode ? String(errorCode).slice(0, 40) : null, cost, ctx.now(), row.id);
    if (status === 'failed') log.warn('sms_delivery_failed', { code: errorCode });
    return 1;
  }

  return { send, flushDeferred, recordInbound, applyStatus };
}
