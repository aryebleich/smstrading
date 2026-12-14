import express from 'express';
import { rateLimit } from './core/ratelimit.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleSms } from './commands.js';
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
  const { db, config, sms } = ctx;
  const app = express();
  app.set('trust proxy', 1);
  // Every route is rate limited per client IP; sensitive routes add tighter limits below.
  app.use(rateLimit(ctx.limiter, { name: 'global', max: 300, windowMs: 60_000 }));
  // Keep the raw body: webhook signatures are computed over the exact bytes received.
  app.use(express.json({ limit: '20kb', verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));
  app.use(express.urlencoded({ extended: false, limit: '20kb' }));
  app.use(express.static(publicDir));

  const authLimit = limiter(10, 15 * 60_000);
  const codeLimit = limiter(3, 15 * 60_000);

  const setSession = (res, userId) => {
    res.setHeader('Set-Cookie',
      `sid=${makeSessionToken(userId, config.appSecret)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7 * 24 * 3600}${config.dev ? '' : '; Secure'}`);
  };
  const currentUser = (req) => {
    const id = readSessionToken(cookie(req, 'sid'), config.appSecret);
    return id ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : null;
  };
  const requireUser = (req, res, next) => {
    const user = currentUser(req);
    if (!user || !user.verified) return res.status(401).json({ error: 'Please log in.' });
    req.user = user;
    next();
  };

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  app.get('/api/config', (req, res) => {
    res.json({ appName: config.appName, dev: config.dev, smsLive: sms.live, smsNumber: config.sms.number || null });
  });

  // --- Sign up: phone + PIN, then a 6-digit code by SMS proves they own the phone.
  app.post('/api/signup', async (req, res) => {
    const phone = normalizePhone(req.body.phone);
    const pin = String(req.body.pin || '');
    if (!authLimit(`ip:${req.ip}`)) return res.status(429).json({ error: 'Too many attempts. Try later.' });
    if (!phone) return res.status(400).json({ error: 'Enter a valid mobile number.' });
    if (!/^\d{4,8}$/.test(pin)) return res.status(400).json({ error: 'PIN must be 4 to 8 digits.' });
    if (!req.body.consent) return res.status(400).json({ error: 'Please agree to receive text messages.' });
    const existing = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
    if (existing?.verified) return res.status(409).json({ error: 'That number already has an account. Log in instead.' });
    if (!codeLimit(`phone:${phone}`)) return res.status(429).json({ error: 'Too many codes sent. Try again in 15 min.' });

    if (existing) {
      db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(hashSecret(pin), existing.id);
    } else {
      db.prepare('INSERT INTO users (phone, pin_hash, cash_cents, created_at) VALUES (?, ?, ?, ?)')
        .run(phone, hashSecret(pin), config.paperStartingCashCents, Date.now());
    }
    const code = randomCode();
    db.prepare(
      `INSERT INTO verifications (phone, code_hash, expires_at, attempts) VALUES (?, ?, ?, 0)
       ON CONFLICT(phone) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`,
    ).run(phone, hashSecret(code), Date.now() + 10 * 60_000);
    try {
      await sms.send(phone, `${config.appName} code: ${code}. Msg&data rates may apply. Reply STOP to opt out, HELP for help.`);
    } catch (err) {
      console.error(err);
      return res.status(502).json({ error: 'Could not send the text. Check the number and try again.' });
    }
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
    sms.send(phone, `You're in! Text HELP to this number for commands. Try: PRICE AAPL`).catch(console.error);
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
    setSession(res, user.id);
    res.json({ ok: true });
  });

  app.post('/api/logout', (req, res) => {
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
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
    });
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

  // --- Inbound texts from the SMS provider (Android gateway or Telnyx) arrive here.
  app.post('/sms/inbound', async (req, res) => {
    if (sms.live && !sms.verify(req)) {
      if (!config.dev || sms.canVerify) return res.status(403).send('Invalid signature');
    }
    const msg = sms.parseInbound(req);
    res.sendStatus(200); // acknowledge right away so the provider doesn't retry
    if (!msg) return;
    // Providers retry webhooks; never act on the same text twice.
    if (msg.id && db.prepare('INSERT OR IGNORE INTO inbound_seen (id, at) VALUES (?, ?)').run(msg.id, Date.now()).changes === 0) return;
    try {
      const reply = await handleSms(ctx, msg.from, msg.body);
      if (reply) await sms.send(msg.from, reply);
    } catch (err) {
      console.error('Inbound SMS failed', err);
    }
  });

  // --- Development-only phone simulator (no SMS provider needed).
  if (config.dev) {
    app.post('/api/dev/sms', async (req, res) => {
      const reply = await handleSms(ctx, req.body.from, req.body.body);
      res.json({ reply });
    });
    app.get('/api/dev/outbox', (req, res) => {
      const phone = normalizePhone(req.query.phone);
      res.json((sms.outbox || []).filter((m) => !phone || m.to === phone).slice(-20));
    });
  }

  return app;
}
