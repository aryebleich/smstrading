import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { handleInbound } from '../src/messaging/inbound.js';
import { signImport, purgeImports, UNCLAIMED_KEEP_MS } from '../src/members/import.js';
import { purgeApplications, KEEP_MS } from '../src/members/applications.js';
import { decrypt } from '../src/core/crypto.js';
import { makeCtx, addUser } from './helpers.js';

const SECRET = 'import-secret-for-tests';
let clock = Date.UTC(2026, 5, 16, 20, 0);

async function setup() {
  const ctx = makeCtx({ now: () => clock, env: { IMPORT_SECRET: SECRET, ADMIN_PASSWORD: 'pw-test-123' } });
  const sent = [];
  ctx.sms = { name: 'fake', live: true, supportsMms: true, async send(to, body) { sent.push({ to, body }); return { id: `f${sent.length}` }; }, verify: () => true, parseInbound: () => null };
  ctx.settings.set('sending_enabled', true, 't');
  const server = await new Promise((r) => { const s = createApp(ctx).listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => {
    const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  return { ctx, sent, post, close: () => server.close() };
}
const FORM = { legalName: 'Ada Lovelace', dateOfBirth: '1990-01-02', ssn: '123-45-6789', street: '1 Main St', city: 'Albany', state: 'NY', zip: '12207', employment: 'employed' };

test('an SSN texted in is never accepted; the reply points to the secure link', async () => {
  const s = await setup();
  try {
    addUser(s.ctx);
    const r = await handleInbound(s.ctx, { from: '+15551234567', body: 'my ssn is 123 45 6789' });
    assert.match(r.reply, /never text an SSN/);
    assert.equal(s.ctx.db.prepare('SELECT COUNT(*) n FROM applications').get().n, 0);
  } finally { s.close(); }
});

test('APPLY: off by default; then a one-time 30-minute link; answers stored encrypted and deleted after 7 days', async () => {
  const s = await setup();
  try {
    addUser(s.ctx);
    let r = await handleInbound(s.ctx, { from: '+15551234567', body: 'APPLY' });
    assert.match(r.reply, /not available yet/);
    s.ctx.settings.set('applications_enabled', true, 't');
    r = await handleInbound(s.ctx, { from: '+15551234567', body: 'apply' });
    const token = r.reply.match(/#t=([\w-]+)/)[1];
    assert.match(r.reply, /^Open your account/);

    assert.equal((await s.post('/api/apply', { token, form: FORM })).status, 400, 'disclosures needed');
    assert.equal((await s.post('/api/apply', { token, form: { ...FORM, ssn: 'x' }, acceptDisclosures: true })).status, 400);
    assert.equal((await s.post('/api/apply', { token, form: FORM, acceptDisclosures: true })).status, 200);
    assert.equal((await s.post('/api/apply', { token, form: FORM, acceptDisclosures: true })).status, 410, 'one use');

    const row = s.ctx.db.prepare('SELECT * FROM applications').get();
    assert.ok(!row.data_enc.includes('6789'), 'encrypted at rest');
    assert.equal(JSON.parse(decrypt(row.data_enc, s.ctx.config.appSecret)).ssn, '123-45-6789');

    // Expired link
    r = await handleInbound(s.ctx, { from: '+15551234567', body: 'APPLY' });
    const t2 = r.reply.match(/#t=([\w-]+)/)[1];
    clock += 31 * 60_000;
    assert.equal((await s.post('/api/apply', { token: t2, form: FORM, acceptDisclosures: true })).status, 410);

    clock += KEEP_MS;
    assert.equal(purgeApplications(s.ctx), 1);
    assert.equal(s.ctx.db.prepare('SELECT COUNT(*) n FROM applications').get().n, 0);
  } finally { s.close(); }
});

test('Brightolio import: signed file only; opt-outs suppressed; no texts until the member says yes', async () => {
  const s = await setup();
  try {
    const payload = JSON.stringify({ format: 'brightolio-members-v1', exportedAt: '2026-06-16', members: [
      { id: 'b1', phone: '+15552220001', watchlist: ['AAPL', 'bad sym'], alerts: ['AAPL ABOVE 300', 'junk'] },
      { id: 'b2', phone: '+15552220002', optedOut: true },
      { id: 'b3', phone: 'nope' },
    ] });
    const { importBrightolio } = await import('../src/members/import.js');
    assert.throws(() => importBrightolio(s.ctx, { payload, signature: signImport(payload, 'wrong') }), /Signature/);
    assert.throws(() => importBrightolio(s.ctx, { payload: payload.replace('b1', 'b9'), signature: signImport(payload, SECRET) }), /Signature/);

    const out = importBrightolio(s.ctx, { payload, signature: signImport(payload, SECRET) });
    assert.deepEqual([out.added, out.suppressed, out.skipped], [1, 1, 1]);
    assert.equal(s.sent.length, 0, 'nothing texted on import');
    assert.equal(s.ctx.consent.isOptedOut('+15552220002'), true);
    assert.equal(s.ctx.consent.has('+15552220001', 'service'), false);

    const token = out.links[0].url.match(/#t=([\w-]+)/)[1];
    const info = await s.post('/api/claim/info', { token });
    assert.equal(info.json.phoneLast4, '0001');
    assert.match(info.json.consentText, /^Yes, text me/);
    assert.equal((await s.post('/api/claim', { token, agree: false })).status, 400);
    assert.equal((await s.post('/api/claim', { token, agree: true })).status, 200);
    const c = s.ctx.consent.history('+15552220001').consents.at(-1);
    assert.equal(c.wording_version, 'service-claim-v1');
    assert.equal(c.wording, info.json.consentText);
    assert.equal(s.sent.length, 1);
    assert.match(s.sent[0].body, /Welcome/);
    const uid = s.ctx.db.prepare('SELECT id FROM users WHERE phone = ?').get('+15552220001').id;
    assert.deepEqual(s.ctx.db.prepare('SELECT symbol FROM watchlist WHERE user_id = ?').all(uid).map((r) => r.symbol), ['AAPL']);
    assert.equal(s.ctx.db.prepare('SELECT COUNT(*) n FROM alerts WHERE user_id = ?').get(uid).n, 1);
    assert.equal((await s.post('/api/claim', { token, agree: true })).status, 410, 'one use');
  } finally { s.close(); }
});

test('unclaimed import records are deleted after 90 days', async () => {
  const s = await setup();
  try {
    const payload = JSON.stringify({ format: 'brightolio-members-v1', members: [{ id: 'x', phone: '+15553330001' }] });
    const { importBrightolio } = await import('../src/members/import.js');
    importBrightolio(s.ctx, { payload, signature: signImport(payload, SECRET) });
    clock += UNCLAIMED_KEEP_MS + 1;
    assert.equal(purgeImports(s.ctx), 1);
  } finally { s.close(); }
});
