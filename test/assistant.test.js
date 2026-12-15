import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssistant, MODEL } from '../src/assistant/index.js';
import { handleInbound } from '../src/messaging/inbound.js';
import { RISK_LINE } from '../src/compliance/content.js';
import { makeCtx, addUser } from './helpers.js';

// Fake Anthropic client (fixtures only: tests never call the real API).
function fakeClient(reply = 'An ETF is a fund that trades on an exchange like a stock and holds a basket of assets.', extra = {}) {
  const calls = [];
  return {
    calls,
    beta: { messages: { async create(req) {
      calls.push(req);
      if (extra.throws) throw Object.assign(new Error('boom'), { status: 529 });
      return { stop_reason: extra.stop ?? 'end_turn', content: [{ type: 'text', text: reply }], usage: { input_tokens: 1000, output_tokens: 500 } };
    } } },
  };
}

function setup(opts) {
  const ctx = makeCtx();
  const client = fakeClient(...(opts ?? []));
  ctx.assistant = createAssistant(ctx, { client });
  const user = addUser(ctx);
  ctx.billing.setPlan('free', { ai_questions: 2 });
  return { ctx, client, user };
}
const on = (ctx, cap = 10) => { ctx.settings.set('ai_enabled', true, 't'); ctx.settings.set('ai_monthly_cap_usd', cap, 't'); };

test('assistant is off by default and with a $0 cap; no API call is made', async () => {
  const { ctx, client, user } = setup();
  assert.match(await ctx.assistant.answer(user, 'what is an ETF'), /off/);
  ctx.settings.set('ai_enabled', true, 't');
  assert.match(await ctx.assistant.answer(user, 'what is an ETF'), /paused/);
  assert.equal(client.calls.length, 0);
});

test('answers with education rules, the default model, a fallback, and a risk line; counts spend', async () => {
  const { ctx, client, user } = setup();
  on(ctx);
  const a = await ctx.assistant.answer(user, 'what is an ETF?');
  assert.match(a, /basket/);
  assert.ok(a.endsWith(RISK_LINE));
  const req = client.calls[0];
  assert.equal(req.model, MODEL);
  assert.equal(req.fallbacks, 'default');
  assert.match(req.system, /Education only/);
  assert.match(req.system, /300 characters/);
  // 1000 in * $4/M + 500 out * $20/M = $0.014
  assert.equal(ctx.assistant.spentUsd(), 0.014);
});

test('per-plan question limit and monthly spend cap', async () => {
  const { ctx, client, user } = setup();
  on(ctx);
  await ctx.assistant.answer(user, 'q1');
  await ctx.assistant.answer(user, 'q2');
  assert.match(await ctx.assistant.answer(user, 'q3'), /used this month's questions/);
  assert.equal(client.calls.length, 2);
  const other = addUser(ctx, '+15550001111');
  ctx.settings.set('ai_monthly_cap_usd', 0.02, 't');
  assert.match(await ctx.assistant.answer(other, 'q'), /paused/);
});

test('never sends ID numbers or passwords to the model', async () => {
  const { ctx, client, user } = setup();
  on(ctx);
  assert.match(await ctx.assistant.answer(user, 'my ssn is 123-45-6789, can I open an account?'), /never send ID numbers/);
  assert.equal(client.calls.length, 0);
});

test('tips, promises and refusals in the model output are replaced, errors give a safe reply', async () => {
  let s = setup(['Buy $XYZ now, guaranteed returns!!!']);
  on(s.ctx);
  assert.match(await s.ctx.assistant.answer(s.user, 'tip?'), /can't answer that one/);
  s = setup(['x', { stop: 'refusal' }]);
  on(s.ctx);
  assert.match(await s.ctx.assistant.answer(s.user, 'q'), /can't help with that/);
  s = setup(['x', { throws: true }]);
  on(s.ctx);
  assert.match(await s.ctx.assistant.answer(s.user, 'q'), /busy/);
});

test('ASK by text keeps the question case and goes through the outbound gate', async () => {
  const { ctx, client } = setup();
  on(ctx);
  const r = await handleInbound(ctx, { from: '+15551234567', body: 'ask What is a Limit Order?' });
  assert.equal(client.calls[0].messages[0].content, 'What is a Limit Order?');
  assert.match(r.reply, /basket/);
});

test('voice answers are short and spoken without the SMS risk line', async () => {
  const { ctx, client, user } = setup();
  on(ctx);
  const a = await ctx.assistant.answer(user, 'what is an ETF', { channel: 'voice' });
  assert.match(client.calls[0].system, /60 words/);
  assert.match(a, /education only, not advice\.$/);
});
