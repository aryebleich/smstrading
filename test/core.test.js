import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openDb, migrate, tx } from '../src/core/db.js';
import { MIGRATIONS } from '../src/core/migrations.js';
import { createSettings, SCHEMA } from '../src/core/settings.js';
import { createLogger, sanitize } from '../src/core/log.js';
import { createAudit } from '../src/core/audit.js';
import { createRateLimiter } from '../src/core/ratelimit.js';
import { makeCtx } from './helpers.js';

test('migrations run once, in order, and are recorded', () => {
  const db = openDb(':memory:');
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length);
  assert.equal(migrate(db), MIGRATIONS.length); // running again changes nothing
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  for (const t of ['users', 'settings', 'audit_log', 'spend_daily']) assert.ok(tables.includes(t), t);
});

test('a database made before migrations upgrades without losing data', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(MIGRATIONS[0]); // the original schema, user_version still 0
  db.prepare("INSERT INTO users (phone, pin_hash, cash_cents, created_at) VALUES ('+15550000001', 'x', 5, 0)").run();
  migrate(db);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 1);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length);
});

test('a failed migration rolls back and is retried next time', () => {
  const db = new DatabaseSync(':memory:');
  assert.throws(() => migrate(db, ['CREATE TABLE a (x INTEGER);', 'CREATE TABLE b (; nonsense']));
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
  assert.equal(migrate(db, ['CREATE TABLE a (x INTEGER);', 'CREATE TABLE b (y INTEGER);']), 2);
});

test('tx nests and rolls back', () => {
  const db = openDb(':memory:');
  assert.throws(() => tx(db, () => {
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('a', '1', 0)").run();
    tx(db, () => { throw new Error('inner'); });
  }));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM settings').get().n, 0);
});

test('settings: safe defaults, validation, persistence', () => {
  const s = createSettings(openDb(':memory:'));
  // Everything that spends money or reaches people starts OFF / zero.
  for (const k of ['sending_enabled', 'ai_enabled', 'live_trading_enabled', 'marketing_enabled', 'business_tier_enabled', 'phone_line_enabled', 'applications_enabled']) {
    assert.equal(s.get(k), false, k);
  }
  assert.equal(s.get('ai_monthly_cap_usd'), 0);
  assert.equal(s.set('daily_spend_cap_usd', '12.5'), 12.5);
  assert.equal(s.get('daily_spend_cap_usd'), 12.5);
  assert.throws(() => s.set('sending_enabled', 'yes'), /true or false/);
  assert.throws(() => s.set('quiet_start_hour', 25), /between/);
  assert.throws(() => s.set('quiet_start_hour', 2.5), /whole number/);
  assert.throws(() => s.set('nope', 1), /Unknown setting/);
  assert.deepEqual(Object.keys(s.all()), Object.keys(SCHEMA));
});

test('logger never writes bodies, phone numbers or secrets', () => {
  const lines = [];
  const log = createLogger({ write: (l) => lines.push(l), now: () => 0 });
  log.info('sms_in', { to: '+15551234567', body: 'BUY 5 AAPL 1234', text: 'secret stuff', pin: '1234', apiKey: 'sk_test_abc', provider: 'mock', status: 'ok' });
  log.error('send_failed', { err: Object.assign(new Error('Bad number +15551234567: PIN 1234'), { code: 'E21211' }) });
  const all = lines.join('\n');
  for (const bad of ['BUY 5', 'secret stuff', 'sk_test', '15551234567']) assert.ok(!all.includes(bad), bad);
  assert.match(lines[0], /"toLast4":"4567"/);
  assert.match(lines[1], /"code":"E21211"/);
  assert.deepEqual(sanitize({ memberId: 3, whatever: 'x' }), { memberId: 3 });
});

test('audit log drops secret-looking fields and masks long numbers', () => {
  const a = createAudit(openDb(':memory:'), { now: () => 5 });
  a.record('admin', 'setting_changed', 'sending_enabled', { value: true, password: 'x', body: 'hi', note: 'call +15551234567' });
  const [row] = a.recent();
  assert.deepEqual(row.meta, { value: true, note: 'call +…4567' });
  assert.equal(row.at, 5);
});

test('rate limiter: fixed window', () => {
  let t = 0;
  const rl = createRateLimiter({ now: () => t });
  assert.ok(rl.hit('k', 2, 1000));
  assert.ok(rl.hit('k', 2, 1000));
  assert.ok(!rl.hit('k', 2, 1000));
  t = 1000;
  assert.ok(rl.hit('k', 2, 1000));
});

test('every route is rate limited', async () => {
  const ctx = makeCtx({ now: Date.now });
  const { createApp } = await import('../src/app.js');
  const server = createApp(ctx).listen(0);
  await new Promise((r) => server.once('listening', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    let last;
    for (let i = 0; i < 301; i++) last = await fetch(`${base}/healthz`);
    assert.equal(last.status, 429);
  } finally {
    server.close();
  }
});
