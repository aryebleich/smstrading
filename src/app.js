import express from 'express';
import { rateLimit } from './core/ratelimit.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleInbound } from './messaging/inbound.js';
import { consentText } from './compliance/wording.js';
import { readChartToken, chartPng } from './charts/index.js';
import { createMember } from './members/members.js';
import { parseAlert, describeAlert, MAX_ALERTS } from './members/alerts.js';
import { validZone } from './compliance/quiet.js';
import { SYMBOL_RE } from './market.js';
import { BillingError, usd } from './billing/index.js';
import { verifyStripeSignature } from './billing/stripe.js';
import { adminRouter } from './admin/routes.js';
import { voiceRouter } from './voice/routes.js';
import { businessApiRouter, businessPublicRouter } from './business/routes.js';
import { submitApplication, ApplicationError } from './members/applications.js';
import { claimInfo, claim, ImportError } from './members/import.js';
import { privacyPage, termsPage } from './legal.js';
import { AccountError } from './auth/accounts.js';
import { googleEnabled, startGoogle, finishGoogle } from './auth/google.js';
import { setAdminCookie } from './admin/routes.js';
import crypto from 'node:crypto';
import { handleCall } from './voice/ivr.js';
import { render } from './voice/twiml.js';
import { clipKeys } from './voice/routes.js';
import {
  hashSecret, checkSecret, encrypt, makeSessionToken, readSessionToken, randomCode, normalizePhone,
} from './core/crypto.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

/** Tiny fixed-window rate limiter keyed by string. */
function limiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.reset < now) { hits.set(key, { n: 1, reset: now + windowMs }); return true; }
    h.n += 1;
    return h.n <= max;
  };
}

function cookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

export function createApp(ctx) {
  const { db, config } = ctx;
  ctx.pendingConsent ??= new Map(); // phone -> form details until the code is verified
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
    next();
  });
  // Every route is rate limited per client IP; sensitive routes add tighter limits below.
  app.use(rateLimit(ctx.limiter, { name: 'global', max: 300, windowMs: 60_000 }));
  // Keep the raw body: webhook signatures are computed over the exact bytes received.
  // Stripe events can be large; only that route gets a bigger body limit.
  app.use('/stripe/webhook', express.json({ limit: '512kb', verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));
  app.use('/admin/api/clips', express.json({ limit: '2.2mb' })); // recorded Yiddish clips (base64)
  app.use('/admin/api/import', express.json({ limit: '12mb' })); // signed Brightolio member file
  app.use(express.json({ limit: '20kb', verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));
  app.use(express.urlencoded({ extended: false, limit: '20kb', verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));
  app.use(express.static(publicDir));

  const authLimit = limiter(10, 15 * 60_000);
  const codeLimit = limiter(3, 15 * 60_000);

  const setSession = (res, userId) => {
    res.append('Set-Cookie',
      `sid=${makeSessionToken(userId, config.appSecret)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7 * 24 * 3600}${config.dev ? '' : '; Secure'}`);
  };
  const currentUser = (req) => {
    const id = readSessionToken(cookie(req, 'sid'), config.appSecret);
    return id ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : null;
  };
  // Web account (email/password or Google) session; separate from the member (phone) session.
  const accSecret = `${config.appSecret}:account`;
  const secure = config.dev ? '' : '; Secure';
  const setAccount = (res, accountId) => res.append('Set-Cookie',
    `acc=${makeSessionToken(accountId, accSecret)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7 * 24 * 3600}${secure}`);
  const currentAccount = (req) => {
    const id = readSessionToken(cookie(req, 'acc'), accSecret);
    return id ? ctx.accounts.get(id) : null;
  };
  /** After the phone is proven: link it to the signed-in web account, if any. */
  const linkAccount = (req, userId) => {
    const a = currentAccount(req);
    if (a) ctx.accounts.link(a.id, userId);
  };
  /** Signed in with email/Google: also start the member session when the account has a verified phone. */
  const signedIn = (res, account) => {
    setAccount(res, account.id);
    const user = account.user_id && db.prepare('SELECT * FROM users WHERE id = ? AND verified = 1').get(account.user_id);
    if (user) setSession(res, user.id);
    return { ok: true, email: account.email, linked: Boolean(user) };
  };
  // Small signed cookie for the Google round trip (state, nonce, PKCE verifier).
  const sealCookie = (obj) => {
    const body = Buffer.from(JSON.stringify(obj)).toString('base64url');
    return `${body}.${crypto.createHmac('sha256', `${config.appSecret}:oauth`).update(body).digest('base64url')}`;
  };
  const openCookie = (v) => {
    const [body, mac] = String(v ?? '').split('.');
    if (!body || !mac) return null;
    const want = crypto.createHmac('sha256', `${config.appSecret}:oauth`).update(body).digest('base64url');
    if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
    const o = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return o.exp > Date.now() ? o : null;
  };

  const requireUser = (req, res, next) => {
    const user = currentUser(req);
    if (!user || !user.verified) return res.status(401).json({ error: 'Please log in.' });
    req.user = user;
    next();
  };

  // Load balancers and the deploy check this: it answers ok only if the database answers.
  app.get('/healthz', (req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  app.get('/api/config', (req, res) => {
    res.json({
      appName: config.appName, dev: config.dev, smsLive: ctx.sms.live, smsNumber: config.sms.number || null,
      google: googleEnabled(config),
      consent: {
        service: consentText('service-web-v1', { appName: config.appName }).text,
        marketing: consentText('marketing-web-v1', { appName: config.appName }).text,
      },
    });
  });

  // --- Sign up: phone + PIN, then a 6-digit code by SMS proves they own the phone.
  app.post('/api/signup', async (req, res) => {
    const phone = normalizePhone(req.body.phone);
    const pin = String(req.body.pin || '');
    if (!authLimit(`ip:${req.ip}`)) return res.status(429).json({ error: 'Too many attempts. Try later.' });
    if (!phone) return res.status(400).json({ error: 'Enter a valid mobile number.' });
    if (!/^\d{4,8}$/.test(pin)) return res.status(400).json({ error: 'PIN must be 4 to 8 digits.' });
    if (!req.body.consent) return res.status(400).json({ error: 'Please agree to receive text messages.' });
    if (ctx.consent.isOptedOut(phone)) {
      return res.status(409).json({ error: `This number opted out. Text START to ${config.sms.number || 'our number'} first, then try again.` });
    }
    const existing = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
    if (existing?.verified) return res.status(409).json({ error: 'That number already has an account. Log in instead.' });
    if (!codeLimit(`phone:${phone}`)) return res.status(429).json({ error: 'Too many codes sent. Try again in 15 min.' });

    if (existing) {
      db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(hashSecret(pin), existing.id);
    } else {
      const ref = /^[A-Z0-9]{6}$/i.test(String(req.body.ref ?? '')) ? req.body.ref : null;
      createMember(ctx, { phone, pinHash: hashSecret(pin), source: 'web', verified: 0, referral: ref });
    }
    // The browser's time zone, so alerts respect the member's own quiet hours.
    if (validZone(req.body.tz)) db.prepare('UPDATE users SET tz = ? WHERE phone = ?').run(req.body.tz, phone);
    const code = randomCode();
    db.prepare(
      `INSERT INTO verifications (phone, code_hash, expires_at, attempts) VALUES (?, ?, ?, 0)
       ON CONFLICT(phone) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`,
    ).run(phone, hashSecret(code), Date.now() + 10 * 60_000);
    const sent = await ctx.outbound.send({
      to: phone, kind: 'otp', body: `${config.appName} code: ${code}. Msg&data rates may apply. Reply STOP to opt out, HELP for help.`,
    });
    if (sent.status !== 'sent') {
      const why = sent.reason === 'sending_off' ? 'Texting is paused right now. Please try again later.' : 'Could not send the text. Check the number and try again.';
      return res.status(503).json({ error: why });
    }
    // The exact wording they agreed to on the form, with time, IP and browser, kept forever.
    ctx.pendingConsent.set(phone, { ip: req.ip, userAgent: req.get('user-agent'), marketing: Boolean(req.body.marketing) });
    res.json({ ok: true, phone });
  });

  app.post('/api/verify', (req, res) => {
    const phone = normalizePhone(req.body.phone);
    const v = phone && db.prepare('SELECT * FROM verifications WHERE phone = ?').get(phone);
    if (!v || v.expires_at < Date.now() || v.attempts >= 5) {
      return res.status(400).json({ error: 'Code expired. Sign up again to get a new one.' });
    }
    if (!checkSecret(String(req.body.code || '').trim(), v.code_hash)) {
      db.prepare('UPDATE verifications SET attempts = attempts + 1 WHERE phone = ?').run(phone);
      return res.status(400).json({ error: 'Wrong code.' });
    }
    db.prepare('DELETE FROM verifications WHERE phone = ?').run(phone);
    db.prepare('UPDATE users SET verified = 1, opted_out = 0 WHERE phone = ?').run(phone);
    const user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
    // Consent counts only once they proved the phone is theirs.
    const pc = ctx.pendingConsent.get(phone) ?? {};
    ctx.pendingConsent.delete(phone);
    ctx.consent.grant({ phone, memberId: user.id, version: 'service-web-v1', source: 'web', ip: pc.ip ?? req.ip, userAgent: pc.userAgent });
    if (pc.marketing) ctx.consent.grant({ phone, memberId: user.id, version: 'marketing-web-v1', source: 'web', ip: pc.ip ?? req.ip, userAgent: pc.userAgent });
    linkAccount(req, user.id);
    ctx.outbound.send({ to: phone, kind: 'reply', body: `You're in! Text HELP to this number for commands. Try: PRICE AAPL` }).catch(() => {});
    setSession(res, user.id);
    res.json({ ok: true });
  });

  app.post('/api/login', (req, res) => {
    const phone = normalizePhone(req.body.phone);
    if (!authLimit(`ip:${req.ip}`)) return res.status(429).json({ error: 'Too many attempts. Try later.' });
    const user = phone && db.prepare('SELECT * FROM users WHERE phone = ? AND verified = 1').get(phone);
    if (!user || !checkSecret(String(req.body.pin || ''), user.pin_hash)) {
      return res.status(401).json({ error: 'Wrong phone number or PIN.' });
    }
    linkAccount(req, user.id);
    setSession(res, user.id);
    res.json({ ok: true });
  });

  // --- Email + password, or Google. Texting still needs the phone proven once (then it's linked).
  app.post('/api/account/signup', (req, res) => {
    if (!authLimit(`ip:${req.ip}`)) return res.status(429).json({ error: 'Too many attempts. Try later.' });
    try { res.json(signedIn(res, ctx.accounts.signup(req.body ?? {}))); } catch (err) {
      if (err instanceof AccountError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  });
  app.post('/api/account/login', (req, res) => {
    if (!authLimit(`ip:${req.ip}`)) return res.status(429).json({ error: 'Too many attempts. Try later.' });
    try { res.json(signedIn(res, ctx.accounts.login(req.body ?? {}))); } catch (err) {
      if (err instanceof AccountError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  });
  app.get('/api/account', (req, res) => {
    const a = currentAccount(req);
    if (!a) return res.status(401).json({ error: 'Not signed in.' });
    res.json({ email: a.email, google: Boolean(a.google_sub), linked: Boolean(a.user_id) });
  });

  const googleLimit = rateLimit(ctx.limiter, { name: 'google', max: 20, windowMs: 15 * 60_000 });
  app.get('/auth/google', googleLimit, (req, res) => {
    if (!googleEnabled(config)) return res.status(503).send('Google sign-in is not set up yet.');
    const purpose = req.query.for === 'admin' ? 'admin' : 'member';
    const { url, pending } = startGoogle(config, purpose);
    res.append('Set-Cookie', `g=${sealCookie({ ...pending, exp: Date.now() + 10 * 60_000 })}; HttpOnly; Path=/auth/google; SameSite=Lax; Max-Age=600${secure}`);
    res.redirect(302, url);
  });
  app.get('/auth/google/callback', googleLimit, async (req, res) => {
    const pending = openCookie(cookie(req, 'g'));
    res.append('Set-Cookie', `g=; HttpOnly; Path=/auth/google; Max-Age=0${secure}`);
    const back = pending?.purpose === 'admin' ? '/admin' : '/#account';
    const fail = (msg) => res.redirect(302, `${back.split('#')[0]}?signin_error=${encodeURIComponent(msg)}${back.includes('#') ? '#account' : ''}`);
    if (!googleEnabled(config) || !pending || typeof req.query.state !== 'string' || req.query.state !== pending.state) {
      return fail('Sign-in expired. Please try again.');
    }
    if (typeof req.query.code !== 'string') return fail('Google sign-in was cancelled.');
    let g;
    try { g = await finishGoogle(config, ctx.fetchImpl, { code: req.query.code, pending }); } catch (err) {
      ctx.log.warn('google_signin_failed', { reason: err.message });
      return fail('Google sign-in failed. Please try again.');
    }
    if (pending.purpose === 'admin') {
      const ok = config.adminPassword && config.adminEmail && g.emailVerified && g.email === config.adminEmail;
      ctx.audit.record('admin', ok ? 'admin_login_google' : 'admin_login_failed', null, { via: 'google' });
      if (!ok) return fail('This Google account is not the admin.');
      setAdminCookie(ctx, res);
      return res.redirect(302, '/admin');
    }
    try { signedIn(res, ctx.accounts.google(g)); } catch (err) {
      if (err instanceof AccountError) return fail(err.message);
      throw err;
    }
    res.redirect(302, '/#account');
  });

  app.post('/api/logout', (req, res) => {
    res.append('Set-Cookie', `acc=; HttpOnly; Path=/; Max-Age=0`);
    res.append('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
    res.json({ ok: true });
  });

  app.get('/api/me', requireUser, async (req, res) => {
    const u = req.user;
    let account = null, accountError = null;
    try {
      account = await ctx.brokerFor(u).getAccount(u);
    } catch (err) {
      accountError = err.message;
    }
    const orders = db
      .prepare('SELECT side, symbol, qty, price, status, created_at FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 20')
      .all(u.id);
    res.json({
      phone: u.phone, broker: u.broker, alpacaLive: Boolean(u.alpaca_live),
      account, accountError, orders,
      watchlist: db.prepare('SELECT symbol FROM watchlist WHERE user_id = ? ORDER BY added_at').all(u.id).map((r) => r.symbol),
      alerts: db.prepare('SELECT * FROM alerts WHERE user_id = ? AND active = 1 ORDER BY id').all(u.id)
        .map((a) => ({ id: a.id, text: describeAlert(a) })),
      prefs: { summaryAm: Boolean(u.summary_am), summaryPm: Boolean(u.summary_pm), tz: u.tz },
      referralCode: u.referral_code,
    });
  });

  app.post('/api/watchlist', requireUser, async (req, res) => {
    const symbol = String(req.body.symbol ?? '').trim().toUpperCase().replace(/^\$/, '');
    if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: 'Enter a ticker like AAPL.' });
    if (req.body.remove) {
      db.prepare('DELETE FROM watchlist WHERE user_id = ? AND symbol = ?').run(req.user.id, symbol);
      return res.json({ ok: true });
    }
    const n = db.prepare('SELECT COUNT(*) n FROM watchlist WHERE user_id = ?').get(req.user.id).n;
    const limit = ctx.billing?.limitFor?.(req.user, 'watchlist') ?? 50;
    if (n >= limit) return res.status(400).json({ error: `Your plan allows ${limit} symbols.` });
    try { await ctx.market.getQuote(symbol); } catch { return res.status(400).json({ error: `Couldn't find ${symbol}.` }); }
    db.prepare('INSERT OR IGNORE INTO watchlist (user_id, symbol, added_at) VALUES (?, ?, ?)').run(req.user.id, symbol, ctx.now());
    res.json({ ok: true });
  });

  app.post('/api/alerts', requireUser, async (req, res) => {
    if (req.body.removeId) {
      db.prepare('UPDATE alerts SET active = 0 WHERE id = ? AND user_id = ?').run(Number(req.body.removeId), req.user.id);
      return res.json({ ok: true });
    }
    const a = parseAlert(String(req.body.text ?? '').trim().toUpperCase().split(/\s+/));
    if (a.error) return res.status(400).json({ error: a.error.replace('Try: ALERT ', 'Try: ') });
    const n = db.prepare('SELECT COUNT(*) n FROM alerts WHERE user_id = ? AND active = 1').get(req.user.id).n;
    const limit = Math.min(ctx.billing?.limitFor?.(req.user, 'alerts') ?? MAX_ALERTS, MAX_ALERTS);
    if (n >= limit) return res.status(400).json({ error: `Your plan allows ${limit} alerts.` });
    db.prepare('INSERT INTO alerts (user_id, symbol, type, threshold, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(req.user.id, a.symbol, a.type, a.threshold, ctx.now());
    res.json({ ok: true, text: describeAlert(a) });
  });

  app.post('/api/prefs', requireUser, (req, res) => {
    const { summaryAm, summaryPm, tz } = req.body;
    if (tz !== undefined && tz !== null && !validZone(tz)) return res.status(400).json({ error: 'Unknown time zone.' });
    db.prepare('UPDATE users SET summary_am = COALESCE(?, summary_am), summary_pm = COALESCE(?, summary_pm), tz = COALESCE(?, tz) WHERE id = ?')
      .run(summaryAm === undefined ? null : summaryAm ? 1 : 0, summaryPm === undefined ? null : summaryPm ? 1 : 0, tz ?? null, req.user.id);
    res.json({ ok: true });
  });

  // --- Billing: prices come from Admin; the exact terms are shown before any payment.
  app.get('/api/plans', (req, res) => {
    const { plans, packs } = ctx.billing.forSale();
    res.json({
      paymentsReady: ctx.billing.stripeReady(),
      testMode: true,
      plans: plans.map((p) => ({
        code: p.code, name: p.name, priceCents: p.price_cents, price: usd(p.price_cents), monthlyTexts: p.monthly_texts,
        alerts: p.alert_limit, watchlist: p.watchlist_limit, aiQuestions: p.ai_questions, phoneLine: Boolean(p.phone_line),
        terms: p.code === 'free' ? 'Free. No card needed.' : ctx.billing.terms('plan', p),
      })),
      packs: packs.map((p) => ({ code: p.code, name: p.name, texts: p.texts, priceCents: p.price_cents, price: usd(p.price_cents), terms: ctx.billing.terms('pack', p) })),
    });
  });

  app.get('/api/billing', requireUser, (req, res) => res.json(ctx.billing.summaryFor(req.user.id)));

  app.post('/api/billing/checkout', requireUser, rateLimit(ctx.limiter, { name: 'checkout', max: 10, windowMs: 15 * 60_000 }), async (req, res) => {
    try {
      res.json(await ctx.billing.checkout(req.user, req.body));
    } catch (err) {
      if (err instanceof BillingError) return res.status(400).json({ error: err.message });
      ctx.log.error('checkout_failed', { err });
      res.status(502).json({ error: 'Payments are unavailable right now. You have not been charged.' });
    }
  });

  // One click, no questions, no retention screens.
  app.post('/api/billing/cancel', requireUser, async (req, res) => {
    try {
      const message = await ctx.billing.cancelForMember(req.user.id, 'web');
      res.json({ ok: true, message: message ?? 'You have no plan to cancel.' });
    } catch (err) {
      ctx.log.error('cancel_failed', { err });
      ctx.audit.record(`member:${req.user.id}`, 'cancel_needs_followup', 'web', {});
      res.status(502).json({ error: 'We could not reach the payment system. Your request is saved and we will cancel within 1 business day.' });
    }
  });

  app.post('/stripe/webhook', rateLimit(ctx.limiter, { name: 'stripe-webhook', max: 300, windowMs: 60_000 }), (req, res) => {
    if (!verifyStripeSignature(req.rawBody, req.get('Stripe-Signature'), config.stripe.webhookSecret, ctx.now())) {
      ctx.log.warn('stripe_bad_signature', {});
      return res.status(400).json({ error: 'Invalid signature' });
    }
    try {
      res.json({ received: true, result: ctx.billing.handleEvent(req.body) });
    } catch (err) {
      ctx.log.error('stripe_event_failed', { err });
      res.status(500).json({ error: 'failed' }); // Stripe retries
    }
  });

  app.use('/voice', voiceRouter(ctx));
  app.use('/admin/api', adminRouter(ctx));
  app.use('/api/biz/v1', businessApiRouter(ctx));
  app.use('/api/business', businessPublicRouter(ctx));

  // Brokerage application form (secure one-time link from APPLY). The body is never logged.
  app.post('/api/apply', rateLimit(ctx.limiter, { name: 'apply', max: 5, windowMs: 15 * 60_000 }), (req, res) => {
    if (!ctx.settings.get('applications_enabled')) return res.status(503).json({ error: 'Applications are not open yet.' });
    try {
      res.json(submitApplication(ctx, { token: req.body?.token, form: req.body?.form, acceptDisclosures: req.body?.acceptDisclosures }));
    } catch (err) {
      if (err instanceof ApplicationError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  });

  // Brightolio members: claim link -> "Yes, text me" (records consent with the exact wording).
  const claimLimit = rateLimit(ctx.limiter, { name: 'claim', max: 10, windowMs: 15 * 60_000 });
  const claimErr = (res, err) => {
    if (err instanceof ImportError) return res.status(err.status).json({ error: err.message });
    throw err;
  };
  app.post('/api/claim/info', claimLimit, (req, res) => {
    try {
      res.json({ ...claimInfo(ctx, req.body?.token), consentText: consentText('service-claim-v1', { appName: config.appName }).text });
    } catch (err) { claimErr(res, err); }
  });
  app.post('/api/claim', claimLimit, async (req, res) => {
    try {
      const user = claim(ctx, { token: req.body?.token, agree: req.body?.agree, ip: req.ip, userAgent: req.get('User-Agent') });
      await ctx.outbound.send({ to: user.phone, kind: 'service', memberId: user.id,
        body: `Welcome to ${config.appName}, the new home of Brightolio texts. Text MENU for commands, PIN 1234 to set a trading PIN (pick your own). HELP for help, STOP to opt out.` });
      res.json({ ok: true });
    } catch (err) { claimErr(res, err); }
  });
  app.get('/admin', (req, res) => res.sendFile(path.join(publicDir, 'admin.html')));
  const legal = () => ({ appName: config.appName, support: ctx.settings.get('support_contact'), updated: '2026-12-15' });
  app.get('/privacy', (req, res) => res.type('html').send(privacyPage(legal())));
  app.get('/terms', (req, res) => res.type('html').send(termsPage(legal())));

  // MMS chart pictures. The signed token is the only key: no member data in the URL.
  app.get('/c/:token.png', rateLimit(ctx.limiter, { name: 'chart', max: 60, windowMs: 60_000 }), async (req, res) => {
    const t = readChartToken(req.params.token, config.appSecret, ctx.now());
    if (!t) return res.status(404).send('Not found');
    try {
      const png = await chartPng(ctx, t.symbol, t.days);
      if (!png) return res.status(404).send('Not found');
      res.set('Cache-Control', 'public, max-age=300').type('png').send(png);
    } catch (err) {
      ctx.log.warn('chart_failed', { err });
      res.status(502).send('Chart unavailable');
    }
  });

  app.post('/api/broker', requireUser, async (req, res) => {
    const { broker } = req.body;
    if (broker === 'paper') {
      db.prepare('UPDATE users SET broker = ? WHERE id = ?').run('paper', req.user.id);
      return res.json({ ok: true });
    }
    if (broker !== 'alpaca') return res.status(400).json({ error: 'Unknown broker.' });
    const key = String(req.body.key || '').trim();
    const secret = String(req.body.secret || '').trim();
    if (!key || !secret) return res.status(400).json({ error: 'Enter your Alpaca API key and secret.' });
    const live = req.body.live ? 1 : 0;
    const candidate = {
      ...req.user, broker: 'alpaca', alpaca_live: live,
      alpaca_key_enc: encrypt(key, config.appSecret), alpaca_secret_enc: encrypt(secret, config.appSecret),
    };
    try {
      await ctx.brokerFor(candidate).getAccount(candidate); // proves the keys work
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    db.prepare('UPDATE users SET broker = ?, alpaca_key_enc = ?, alpaca_secret_enc = ?, alpaca_live = ? WHERE id = ?')
      .run('alpaca', candidate.alpaca_key_enc, candidate.alpaca_secret_enc, live, req.user.id);
    res.json({ ok: true });
  });

  // --- Webhooks from the SMS provider: incoming texts and delivery receipts. Every request must
  // carry a valid provider signature (the mock provider has none and is never live).
  const webhook = async (req, res) => {
    const sms = ctx.sms;
    if (sms.live && !(await (sms.verifyWebhook ? sms.verifyWebhook(req) : sms.verify(req)))) {
      ctx.log.warn('sms_webhook_bad_signature', { provider: sms.name });
      return res.status(403).send('Invalid signature');
    }
    const status = sms.parseStatus?.(req);
    if (status) {
      res.sendStatus(200);
      ctx.outbound.applyStatus(status);
      return;
    }
    const msg = sms.parseInbound(req);
    // Twilio expects TwiML back; an empty response means "no reply here" (we reply through the API).
    if (sms.name === 'twilio') res.type('text/xml').send('<Response/>');
    else res.sendStatus(200); // acknowledge right away so the provider doesn't retry
    if (!msg) return;
    // Providers retry webhooks; never act on the same text twice.
    if (msg.id && db.prepare('INSERT OR IGNORE INTO inbound_seen (id, at) VALUES (?, ?)').run(`${sms.name}:${msg.id}`, ctx.now()).changes === 0) return;
    try {
      await handleInbound(ctx, msg);
    } catch (err) {
      ctx.log.error('sms_inbound_failed', { err });
    }
  };
  app.post('/sms/inbound', rateLimit(ctx.limiter, { name: 'sms-webhook', max: 600, windowMs: 60_000 }), webhook);
  app.post('/sms/status', rateLimit(ctx.limiter, { name: 'sms-webhook', max: 600, windowMs: 60_000 }), webhook);

  // --- Development-only phone simulator (no SMS provider needed).
  if (config.dev) {
    app.post('/api/dev/sms', async (req, res) => {
      const { reply } = await handleInbound(ctx, { from: req.body.from, body: req.body.body });
      res.json({ reply });
    });
    // Phone-line simulator: { callId, from, digits?, speech? } -> the actions and the TwiML a carrier would get.
    app.post('/api/dev/call', async (req, res) => {
      const { actions, lang } = await handleCall(ctx, { callId: `dev-${req.body.callId}`, from: req.body.from, digits: req.body.digits, speech: req.body.speech, provider: 'mock' });
      res.json({ actions, twiml: render(actions, { lang, base: config.publicUrl, clips: clipKeys(db) }) });
    });
    app.get('/api/dev/outbox', (req, res) => {
      const phone = normalizePhone(req.query.phone);
      res.json((ctx.sms.outbox || []).filter((m) => !phone || m.to === phone).slice(-20));
    });
  }

  return app;
}
