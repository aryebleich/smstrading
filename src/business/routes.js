// Business API (v1). Auth: "Authorization: Bearer tlb_..." Every route is rate-limited per key and per IP.
// Message bodies are never logged or stored.
import express from 'express';
import { rateLimit } from '../core/ratelimit.js';
import { normalizePhone } from '../core/crypto.js';
import { checkContent } from '../compliance/content.js';
import { SYMBOL_RE } from '../market.js';
import { BusinessError } from './index.js';

export function businessApiRouter(ctx) {
  const r = express.Router();
  const biz = ctx.businesses;

  r.use(rateLimit(ctx.limiter, { name: 'biz-ip', max: 120, windowMs: 60_000 }));
  r.use((req, res, next) => {
    if (!ctx.settings.get('business_tier_enabled')) return res.status(503).json({ error: 'The business API is not open.' });
    const key = (req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const b = biz.authenticate(key);
    if (!b) return res.status(401).json({ error: 'Invalid API key.' });
    if (b.status !== 'active') return res.status(403).json({ error: `Account ${b.status}.` });
    req.business = b;
    next();
  });
  r.use(rateLimit(ctx.limiter, { name: 'biz-key', max: 60, windowMs: 60_000, key: (req) => req.business.id }));

  const phoneOf = (v) => {
    const p = normalizePhone(v);
    if (!p) throw new BusinessError('Invalid phone number (use +1XXXXXXXXXX).');
    return p;
  };
  const wrap = (fn) => async (req, res) => {
    try { res.json(await fn(req, res)); } catch (err) {
      if (err instanceof BusinessError) return res.status(err.status).json({ error: err.message });
      ctx.log.error('biz_api_error', { type: err?.constructor?.name });
      res.status(500).json({ error: 'Server error.' });
    }
  };

  r.get('/me', wrap((req) => ({ id: req.business.id, name: req.business.name, status: req.business.status, subscribers: biz.subscribers(req.business.id) })));

  // Record that a person gave you express written consent. You supply the exact wording they agreed to.
  r.post('/subscribers', wrap((req) => {
    const phone = phoneOf(req.body?.phone);
    const wording = String(req.body?.consentWording ?? '').trim();
    if (wording.length < 30 || !/stop/i.test(wording)) {
      throw new BusinessError('consentWording must be the exact text the person agreed to, including how to opt out (STOP).');
    }
    if (ctx.consent.isOptedOut(phone, `business:${req.business.id}`)) {
      throw new BusinessError('This number opted out. Only the person can opt back in by texting START.', 409);
    }
    ctx.consent.grantBusiness({ phone, businessId: req.business.id, wording, source: String(req.body?.source ?? 'api').slice(0, 30), ip: req.body?.ip ?? null });
    return { ok: true };
  }));

  r.delete('/subscribers/:phone', wrap((req) => {
    const phone = phoneOf(req.params.phone);
    ctx.consent.revoke({ phone, kind: `business:${req.business.id}`, source: 'business_api' });
    ctx.consent.optOut(phone, 'business_api', `business:${req.business.id}`);
    return { ok: true };
  }));

  r.post('/messages', wrap(async (req) => {
    const to = phoneOf(req.body?.to);
    const body = String(req.body?.body ?? '');
    if (!body.trim() || body.length > 640) throw new BusinessError('body must be 1-640 characters.');
    const problems = checkContent(body);
    if (problems.length) {
      const suspended = biz.violation(req.business.id, problems);
      throw new BusinessError(`Refused: ${problems.join('; ')}.${suspended ? ' Your account is now suspended.' : ''}`, 422);
    }
    const out = await ctx.outbound.send({ to, body, kind: 'business', businessId: req.business.id });
    return { status: out.status, reason: out.reason ?? null, id: out.id };
  }));

  r.get('/quotes', wrap(async (req) => {
    const symbols = String(req.query.symbols ?? '').toUpperCase().split(',').filter(Boolean).slice(0, 10);
    if (!symbols.length || symbols.some((s) => !SYMBOL_RE.test(s))) throw new BusinessError('symbols=AAPL,MSFT (up to 10).');
    const quotes = [];
    for (const s of symbols) {
      const q = await ctx.market.getQuote(s);
      quotes.push({ symbol: s, price: q.price, changePct: q.changePct, simulated: !!q.simulated });
    }
    return { quotes, note: 'Information only, not advice.' };
  }));

  return r;
}

/** Public: read the terms and apply (rate-limited). */
export function businessPublicRouter(ctx) {
  const r = express.Router();
  r.get('/terms', (req, res) => res.json({ version: ctx.businesses.terms().match(/\(([^)]+)\)/)[1], text: ctx.businesses.terms(), open: ctx.settings.get('business_tier_enabled') }));
  r.post('/apply', rateLimit(ctx.limiter, { name: 'biz-apply', max: 3, windowMs: 60 * 60_000 }), (req, res) => {
    try {
      const b = ctx.businesses.apply({ name: req.body?.name, email: req.body?.email, acceptTerms: req.body?.acceptTerms, ip: req.ip });
      res.json({ ok: true, id: b.id, status: b.status });
    } catch (err) {
      if (err instanceof BusinessError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  });
  return r;
}
