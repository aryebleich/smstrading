// AI assistant by text and phone: education only, never personal advice.
// Off unless Admin turns on "AI assistant" AND sets a monthly spend cap above $0 AND ANTHROPIC_API_KEY is set.
// Never logs questions or answers.
import Anthropic from '@anthropic-ai/sdk';
import { checkContent, RISK_LINE } from '../compliance/content.js';

export const MODEL = 'claude-opus-5-5';
// Claude Opus 5.5 list price, USD per million tokens (input, output). Used for the monthly cap.
const PRICE = { input: 4, output: 20 };

const SYSTEM = `You are the education helper for {APP}, a stock-market-by-text service in the United States.
You explain investing ideas in plain words: what a term means, how a kind of order works, how markets and funds work, what risks exist.
Rules you always follow:
- Education only. Never tell this person (or anyone) to buy, sell or hold a specific security, never say what to do with their money, never predict prices, never promise or estimate returns, never rank securities as good or bad picks. If asked, say you can't give personal advice and explain the idea in general instead.
- Never ask for or repeat a Social Security number, account number, password, PIN or ID document.
- Leveraged and inverse funds: say they reset daily and can lose value fast; never call them safe.
- No hype, no urgency, no emojis, no exclamation marks.
- Plain text only, no markdown. {LENGTH}`;
const LENGTH = {
  sms: 'Answer in at most 300 characters.',
  voice: 'Your answer is read aloud on a phone call: at most 60 words, no symbols, spell out numbers naturally.',
};

const SENSITIVE = /\b\d{3}[- ]?\d{2}[- ]?\d{4}\b|\bssn\b|social security|passport|driver'?s? licen[cs]e|password/i;
const month = (ms) => new Date(ms).toISOString().slice(0, 7);

export function createAssistant(ctx, { client } = {}) {
  const { db, settings, config } = ctx;
  let api = client ?? null;
  const getClient = () => (api ??= new Anthropic({ apiKey: config.anthropicKey, maxRetries: 1, timeout: 20_000 }));

  const spentUsd = () =>
    (db.prepare('SELECT cost_microusd c FROM ai_spend WHERE month = ?').get(month(ctx.now()))?.c ?? 0) / 1e6;
  const usedBy = (userId) =>
    db.prepare('SELECT questions q FROM ai_usage WHERE user_id = ? AND month = ?').get(userId, month(ctx.now()))?.q ?? 0;

  /** Why the assistant can't answer right now, or null when it can. */
  function blocked(member) {
    if (!settings.get('ai_enabled')) return 'off';
    if (!client && !config.anthropicKey) return 'off';
    const cap = Number(settings.get('ai_monthly_cap_usd')) || 0;
    if (cap <= 0 || spentUsd() >= cap) return 'budget';
    if (member && usedBy(member.id) >= (ctx.billing.limitFor(member, 'ai') ?? 0)) return 'quota';
    return null;
  }

  function record(member, usage) {
    const m = month(ctx.now());
    const cost = Math.ceil(((usage?.input_tokens ?? 0) * PRICE.input + (usage?.output_tokens ?? 0) * PRICE.output));
    db.prepare(`INSERT INTO ai_spend (month, cost_microusd, questions) VALUES (?, ?, 1)
      ON CONFLICT(month) DO UPDATE SET cost_microusd = cost_microusd + excluded.cost_microusd, questions = questions + 1`).run(m, cost);
    if (member) {
      db.prepare(`INSERT INTO ai_usage (user_id, month, questions) VALUES (?, ?, 1)
        ON CONFLICT(user_id, month) DO UPDATE SET questions = questions + 1`).run(member.id, m);
    }
  }

  /** Answer one question. Always returns text that is safe to send (never throws). */
  async function answer(member, question, { channel = 'sms' } = {}) {
    const q = String(question ?? '').trim().slice(0, 500);
    if (!q) return 'Ask a question after ASK, e.g. ASK what is a limit order?';
    const why = blocked(member);
    if (why === 'off') return 'The question line is off right now. Text HELP for commands.';
    if (why === 'budget') return 'The question line is paused for the rest of the month. Text HELP for commands.';
    if (why === 'quota') {
      return `You've used this month's questions on your plan. More at ${config.publicUrl}/#billing`;
    }
    if (SENSITIVE.test(q)) {
      return 'Please never send ID numbers, passwords or account details by text or phone. Ask your question without them.';
    }

    let text = '';
    try {
      const res = await getClient().beta.messages.create({
        model: MODEL,
        max_tokens: 4000,
        output_config: { effort: 'low' },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: SYSTEM.replace('{APP}', config.appName).replace('{LENGTH}', LENGTH[channel] ?? LENGTH.sms),
        messages: [{ role: 'user', content: q }],
      });
      record(member, res.usage);
      if (res.stop_reason === 'refusal') return "I can't help with that one. Try a general question about how investing works.";
      text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').replace(/\s+/g, ' ').trim();
    } catch (err) {
      ctx.log?.warn?.('assistant_error', { status: err?.status ?? null, type: err?.constructor?.name });
      return 'The question line is busy. Please try again later.';
    }

    if (!text || checkContent(text).length) {
      return "I can't answer that one here. I can explain general ideas, like what an ETF or a stop order is.";
    }
    const max = channel === 'voice' ? 600 : 320;
    if (text.length > max) text = `${text.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
    return channel === 'voice' ? `${text} This is education only, not advice.` : `${text}\n${RISK_LINE}`;
  }

  return { answer, blocked, spentUsd, MODEL };
}
