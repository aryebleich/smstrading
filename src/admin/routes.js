// Admin area: one owner password (ADMIN_PASSWORD). Without it the admin area is switched off.
// Admin POSTs need the X-Admin header (blocks cross-site form posts) and a same-site cookie.
import crypto from 'node:crypto';
import express from 'express';
import { rateLimit } from '../core/ratelimit.js';
import { SCHEMA, SettingsError } from '../core/settings.js';
import { makeSessionToken, readSessionToken, normalizePhone } from '../core/crypto.js';
import { BillingError } from '../billing/index.js';
import { dashboard } from './metrics.js';
import { phoneHash } from '../messaging/outbound.js';
import { clipAdmin } from '../voice/routes.js';
import { BusinessError } from '../business/index.js';
import { importBrightolio, ImportError } from '../members/import.js';

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const mask = (phone) => `•••-•••-${String(phone).slice(-4)}`;

const adminSecret = (config) => `${config.appSecret}:admin:${sha(config.adminPassword).toString('hex')}:${config.adminEmail}`;

/** Give the browser a 12-hour admin session (password login, or Google as ADMIN_EMAIL). */
export function setAdminCookie(ctx, res) {
  const { config } = ctx;
  res.append('Set-Cookie', `aid=${makeSessionToken(0, adminSecret(config), 12 * 3600)}; HttpOnly; Path=/admin; SameSite=Strict; Max-Age=${12 * 3600}${config.dev ? '' : '; Secure'}`);
}

export function adminRouter(ctx) {
  const { config, db } = ctx;
  const r = express.Router();
  const secret = () => adminSecret(config);
  const cookie = (req) => (req.headers.cookie || '').match(/(?:^|;\s*)aid=([^;]+)/)?.[1];

  r.get('/login-options', (req, res) => res.json({ email: Boolean(config.adminEmail), google: Boolean(config.adminEmail && config.google.clientId && config.google.clientSecret) }));

  r.use((req, res, next) => {
    if (!config.adminPassword) return res.status(503).json({ error: 'Admin is switched off. Set ADMIN_PASSWORD (a GitHub secret) to turn it on.' });
    next();
  });

  r.post('/login', rateLimit(ctx.limiter, { name: 'admin-login', max: 5, windowMs: 15 * 60_000 }), (req, res) => {
    const passOk = crypto.timingSafeEqual(sha(req.body?.password ?? ''), sha(config.adminPassword));
    // With ADMIN_EMAIL set, the email must match too.
    const emailOk = !config.adminEmail ||
      crypto.timingSafeEqual(sha(String(req.body?.email ?? '').trim().toLowerCase()), sha(config.adminEmail));
    const ok = passOk && emailOk;
    ctx.audit.record('admin', ok ? 'admin_login' : 'admin_login_failed', null, {});
    if (!ok) return res.status(401).json({ error: config.adminEmail ? 'Wrong email or password.' : 'Wrong password.' });
    setAdminCookie(ctx, res);
    res.json({ ok: true });
  });

  r.use((req, res, next) => {
    if (readSessionToken(cookie(req), secret()) !== 0) return res.status(401).json({ error: 'Please log in.' });
    if (req.method !== 'GET' && req.get('X-Admin') !== '1') return res.status(403).json({ error: 'Missing X-Admin header.' });
    next();
  });

  r.post('/logout', (req, res) => {
    res.setHeader('Set-Cookie', 'aid=; HttpOnly; Path=/admin; Max-Age=0');
    res.json({ ok: true });
  });

  r.get('/dashboard', (req, res) => res.json(dashboard(ctx)));

  // Brightolio move: upload the signed export; returns claim links for Brightolio to send through its own channel.
  r.post('/import', (req, res) => {
    try {
      res.json(importBrightolio(ctx, req.body));
    } catch (err) {
      if (err instanceof ImportError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  });
  r.get('/import', (req, res) => res.json(db.prepare(
    'SELECT COUNT(*) total, SUM(claimed_at IS NOT NULL) claimed FROM imports').get()));
  // Applications: counts only. The answers stay encrypted and are never shown here.
  r.get('/applications', (req, res) => res.json(db.prepare(
    'SELECT status, COUNT(*) n, MIN(delete_after) nextDelete FROM applications GROUP BY status').all()));

  r.get('/businesses', (req, res) => {
    if (!ctx.settings.get('business_tier_enabled')) return res.status(409).json({ error: 'Turn on "White-label business tier" in Switches & limits first.' });
    res.json(ctx.businesses.list());
  });
  r.post('/businesses/:id/:action', (req, res) => {
    const id = Number(req.params.id);
    try {
      switch (req.params.action) {
        case 'approve': return res.json({ ok: true, apiKey: ctx.businesses.approve(id).apiKey });
        case 'suspend': ctx.businesses.suspend(id, 'admin'); return res.json({ ok: true });
        case 'reinstate': ctx.businesses.reinstate(id); return res.json({ ok: true });
        default: return res.status(404).json({ error: 'Unknown action.' });
      }
    } catch (err) {
      if (err instanceof BusinessError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  });

  r.get('/settings', (req, res) => {
    res.json(Object.entries(SCHEMA).map(([key, s]) => ({ key, label: s.label, type: s.type, value: ctx.settings.get(key), min: s.min, max: s.max, owner: Boolean(s.owner) })));
  });
  r.post('/settings', (req, res) => {
    const { key, value } = req.body ?? {};
    // Owner locks (legal review, margin, leveraged funds): the owner re-types the admin password.
    if (SCHEMA[key]?.owner) {
      const ok = config.adminPassword && crypto.timingSafeEqual(sha(req.body?.ownerPassword ?? ''), sha(config.adminPassword));
      if (!ok) {
        ctx.audit.record('admin', 'owner_lock_refused', key, {});
        return res.status(403).json({ error: 'This is an owner lock. Type the admin password to change it.' });
      }
    }
    try {
      const before = ctx.settings.get(key);
      const v = ctx.settings.set(key, value, 'admin');
      ctx.audit.record('admin', 'setting_changed', key, { from: before, to: v });
      if (key === 'sending_enabled') ctx.log.warn('sending_switched', { reason: v ? 'on' : 'off' });
      res.json({ ok: true, key, value: v });
    } catch (err) {
      if (err instanceof SettingsError) return res.status(400).json({ error: err.message });
      throw err;
    }
  });
  // The big red button: stops all sending at once.
  r.post('/kill', (req, res) => {
    ctx.settings.set('sending_enabled', false, 'admin');
    ctx.audit.record('admin', 'kill_switch', null, {});
    ctx.log.warn('sending_switched', { reason: 'kill_switch' });
    res.json({ ok: true });
  });

  r.get('/prices', (req, res) => {
    res.json({ plans: db.prepare('SELECT * FROM plans ORDER BY sort').all(), packs: db.prepare('SELECT * FROM packs ORDER BY texts').all() });
  });
  const priceRoute = (fn) => (req, res) => {
    try {
      fn(req.params.code, req.body ?? {}, 'admin');
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof BillingError) return res.status(400).json({ error: err.message });
      throw err;
    }
  };
  r.post('/plans/:code', priceRoute((c, b, a) => ctx.billing.setPlan(c, b, a)));
  r.post('/packs/:code', priceRoute((c, b, a) => ctx.billing.setPack(c, b, a)));

  r.get('/members', (req, res) => {
    const q = String(req.query.q ?? '').replace(/\D/g, '').slice(-10);
    const rows = db.prepare(
      `SELECT u.id, u.phone, u.verified, u.opted_out, u.source, u.broker, u.alpaca_live, u.created_at, u.tz,
         COALESCE(s.plan, 'free') plan, s.status sub_status
       FROM users u LEFT JOIN subscriptions s ON s.user_id = u.id
       WHERE ? = '' OR u.phone LIKE ? ORDER BY u.id DESC LIMIT 100`,
    ).all(q, `%${q}`);
    res.json(rows.map((u) => ({ ...u, phone: mask(u.phone) })));
  });

  // Consent lookup: the full record for one number (for a carrier or legal request). Each lookup is audited.
  r.get('/consent', (req, res) => {
    const phone = normalizePhone(req.query.phone);
    if (!phone) return res.status(400).json({ error: 'Enter a full phone number.' });
    ctx.audit.record('admin', 'consent_lookup', mask(phone), {});
    const h = ctx.consent.history(phone);
    const msgs = db.prepare('SELECT at, direction, kind, status, reason FROM messages WHERE phone_hash = ? ORDER BY id DESC LIMIT 50')
      .all(phoneHash(phone, config.appSecret));
    res.json({ phone: mask(phone), optedOut: ctx.consent.isOptedOut(phone), hasServiceConsent: ctx.consent.has(phone, 'service'), ...h, recentMessages: msgs });
  });

  const clips = clipAdmin(ctx);
  r.get('/clips', (req, res) => res.json(clips.all()));
  r.post('/clips/:key', (req, res) => {
    try {
      if (req.body?.remove) clips.remove(req.params.key);
      else clips.save(req.params.key, req.body?.mime, req.body?.base64);
      res.json({ ok: true });
    } catch (err) {
      res.status(err.status ?? 500).json({ error: err.message });
    }
  });

  r.get('/audit', (req, res) => res.json(ctx.audit.recent(200)));

  r.use((err, req, res, next) => {
    ctx.log.error('admin_error', { err });
    res.status(500).json({ error: 'Something went wrong.' });
  });
  return r;
}
