import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { makeCtx } from './helpers.js';

test('/privacy and /terms carry what carriers check, with the support contact escaped', async () => {
  const ctx = makeCtx();
  ctx.settings.set('support_contact', 'help@example.test <b>', 't');
  const server = await new Promise((r) => { const s = createApp(ctx).listen(0, () => r(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const privacy = await (await fetch(`${base}/privacy`)).text();
    assert.match(privacy, /do not sell, rent or share your phone number or your text-message consent/);
    assert.match(privacy, /help@example\.test &lt;b&gt;/);
    assert.ok(!privacy.includes('<b>'));
    const terms = await (await fetch(`${base}/terms`)).text();
    assert.match(terms, /Reply <strong>STOP<\/strong> to cancel/);
    assert.match(terms, /not a broker-dealer or investment adviser/);
    assert.match(terms, /Consent is not a condition of purchase/);
  } finally { server.close(); }
});
