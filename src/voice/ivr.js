// The phone line as a provider-neutral state machine. Each step takes what the caller pressed or
// said and returns actions ({ say }, { gather }, { hangup }); twiml.js turns those into TwiML/TeXML.
// The call's state lives in the calls table (no recordings or transcripts are kept).
import { normalizePhone } from '../core/crypto.js';
import { phoneHash } from '../messaging/outbound.js';
import { LEVERAGED, LEV_NOTE } from '../compliance/content.js';
import { handleCommand } from '../commands.js';
import { spokenSymbol, spokenOrder, NAMES } from './speech.js';

const MAX_STEPS = 40;
const SPEECH_HINTS = [...Object.keys(NAMES).map((n) => n.toLowerCase()), 'buy', 'sell', 'shares', 'all'].join(', ');
const NAME_OF = Object.fromEntries(Object.entries(NAMES).reverse().map(([n, s]) => [s, n.toLowerCase()]));

const say = (...tokens) => ({ say: tokens });
const gather = (input, prompt, opts = {}) => ({ gather: { input, timeout: 7, ...opts }, prompt });
const hangup = (...tokens) => [...(tokens.length ? [say(...tokens)] : []), { hangup: true }];

export async function handleCall(ctx, { callId, from, digits, speech, provider = ctx.sms.name }) {
  const { db, settings } = ctx;
  if (!settings.get('phone_line_enabled') || (ctx.sms.live && !settings.get('sending_enabled'))) return { actions: hangup('closed'), lang: 'en' };
  const phone = normalizePhone(from);
  const t = ctx.now();
  let call = db.prepare('SELECT * FROM calls WHERE id = ?').get(String(callId));
  const member = phone ? db.prepare('SELECT * FROM users WHERE phone = ? AND verified = 1').get(phone) : null;
  if (!call) {
    const lang = member?.phone_lang ?? 'en';
    db.prepare('INSERT INTO calls (id, provider, phone_hash, member_id, lang, state, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(String(callId), provider, phoneHash(phone ?? 'unknown', ctx.config.appSecret), member?.id ?? null, lang, 'start', t, t);
    call = db.prepare('SELECT * FROM calls WHERE id = ?').get(String(callId));
    ctx.audit.record('voice', 'call_started', member ? `member:${member.id}` : 'non-member', {});
  }
  if (call.steps >= MAX_STEPS) return { actions: hangup('too_long'), lang: call.lang };
  const data = JSON.parse(call.data);
  const save = (state, patch = {}, lang = call.lang) => {
    Object.assign(data, patch);
    db.prepare('UPDATE calls SET state = ?, data = ?, lang = ?, steps = steps + 1, updated_at = ? WHERE id = ?').run(state, JSON.stringify(data), lang, ctx.now(), call.id);
    call.lang = lang;
  };
  const input = { digits: String(digits ?? '').trim(), speech: String(speech ?? '').trim() };

  let actions;
  try {
    actions = await step(ctx, { call, data, member, phone, input, save });
  } catch (err) {
    ctx.log.error('voice_step_failed', { err });
    actions = hangup('error');
  }
  return { actions, lang: call.lang };
}

function menu(ctx, lead = []) {
  const items = ['menu_quote', 'menu_watchlist', 'menu_portfolio', 'menu_market', 'menu_trade'];
  if (ctx.settings.get('ai_enabled') && ctx.assistant) items.push('menu_assistant');
  return [gather('dtmf', [say(...lead, 'main_menu', ...items, 'menu_end')], { numDigits: 1 })];
}

async function step(ctx, { call, data, member, phone, input, save }) {
  const yiddish = ctx.settings.get('yiddish_enabled');

  switch (call.state) {
    case 'start': {
      const greet = ['welcome', { text: ctx.config.appName }];
      if (yiddish && !member?.phone_lang) {
        save('lang');
        return [gather('dtmf', [say(...greet, 'choose_language', 'choose_yiddish')], { numDigits: 1 })];
      }
      return afterLanguage(ctx, { member, save, lead: greet });
    }

    case 'lang': {
      const lang = input.digits === '2' && yiddish ? 'yi' : 'en';
      if (member) ctx.db.prepare('UPDATE users SET phone_lang = ? WHERE id = ?').run(lang, member.id);
      save('lang', {}, lang);
      return afterLanguage(ctx, { member, save });
    }

    case 'signup': {
      if (input.digits !== '1' || !phone) return hangup('goodbye');
      // Spoken consent, recorded with the exact words the caller heard and the key they pressed.
      ctx.consent.grant({ phone, version: 'service-ivr-v1', source: 'ivr' });
      ctx.consent.optIn(phone, 'ivr');
      await ctx.outbound.send({
        to: phone, kind: 'reply',
        body: `${ctx.config.appName}: sign up at ${ctx.config.publicUrl} or reply JOIN. Msg & data rates may apply. Reply STOP to opt out.`,
      });
      save('done');
      return hangup('signup_sent');
    }

    case 'menu': {
      const d = input.digits;
      if (d === '1') { save('quote'); return [gather('speech', [say('say_symbol')], { hints: SPEECH_HINTS })]; }
      if (d === '2') { save('menu'); return [...(await watchlistActions(ctx, member, data, save)), ...menu(ctx)]; }
      if (d === '3') { save('menu'); return [...(await portfolioActions(ctx, member)), ...menu(ctx)]; }
      if (d === '4') { save('menu'); return [...(await marketActions(ctx, data, save)), ...menu(ctx)]; }
      if (d === '5') {
        if (!member.pin_hash) { save('menu'); return [say('no_pin'), ...menu(ctx)]; }
        save('trade');
        return [gather('speech', [say('say_order')], { hints: SPEECH_HINTS })];
      }
      if (d === '6' && ctx.settings.get('ai_enabled') && ctx.assistant) {
        save('ask');
        return [gather('speech', [say('ask_question')], { timeout: 8 })];
      }
      if (d === '0') return hangup('goodbye');
      save('menu');
      return menu(ctx, d && d !== '9' ? ['not_understood'] : []);
    }

    case 'quote': {
      const sym = spokenSymbol(input.speech);
      save('menu');
      if (!sym) return [say('not_understood'), ...menu(ctx)];
      const q = await ctx.market.getQuote(sym).catch(() => null);
      if (!q) return [say('unknown_symbol'), ...menu(ctx)];
      return [...quoteActions(q, data, save), ...menu(ctx)];
    }

    case 'trade': {
      const order = spokenOrder(input.speech);
      if (!order) { save('menu'); return [say('not_understood'), ...menu(ctx)]; }
      const reply = await handleCommand(ctx, phone, order);
      const text = typeof reply === 'string' ? reply : reply.text;
      const pending = ctx.db.prepare('SELECT * FROM pending_orders WHERE user_id = ?').get(member.id);
      if (!pending) { save('menu'); return [say({ text: text.split('\n')[0] }), ...menu(ctx)]; }
      save('confirm');
      const what = pending.qty != null ? `${+pending.qty.toFixed(4)} shares of` : `${pending.notional} dollars of`;
      const live = member.broker === 'alpaca' && member.alpaca_live ? 'real money, ' : member.broker === 'paper' ? 'paper money, ' : '';
      return [gather('dtmf', [say(
        { text: `${pending.side === 'buy' ? 'Buy' : 'Sell'} ${what}` }, { spell: pending.symbol },
        { text: `, ${live}at about` }, { money: pending.quote }, 'confirm_order',
      )], { finishOnKey: '#', numDigits: 9, timeout: 12 })];
    }

    case 'confirm': {
      save('menu');
      if (!input.digits || input.digits.startsWith('*')) {
        await handleCommand(ctx, phone, 'NO');
        return [say('order_cancelled'), ...menu(ctx)];
      }
      const reply = await handleCommand(ctx, phone, `YES ${input.digits.replace(/\D/g, '')}`);
      return [say({ text: (typeof reply === 'string' ? reply : reply.text).replace(/\$/g, '') }), ...menu(ctx)];
    }

    case 'ask': {
      save('menu');
      if (!input.speech) return [say('not_understood'), ...menu(ctx)];
      const answer = await ctx.assistant.answer(member, input.speech, { channel: 'voice' });
      return [say({ text: answer }), ...menu(ctx)];
    }

    default:
      return hangup('goodbye');
  }
}

function afterLanguage(ctx, { member, save, lead = [] }) {
  if (!member) {
    save('signup');
    return [gather('dtmf', [say(...lead, 'not_member', 'signup_offer')], { numDigits: 1 }), ...hangup('goodbye')];
  }
  const plan = ctx.billing.planFor(member.id);
  if (!plan.phone_line) return hangup(...lead, 'not_paid', 'goodbye');
  save('menu');
  return menu(ctx, lead);
}

function riskOnce(data, save) {
  if (data.riskSaid) return [];
  save('menu', { riskSaid: true });
  return [say('risk')];
}

function quoteActions(q, data, save) {
  const name = NAME_OF[q.symbol];
  const out = [say(name ? { text: name } : { spell: q.symbol }, 'is_at', { money: q.price }, ',', q.changePct >= 0 ? 'up' : 'down', { num: Math.abs(q.changePct) }, 'percent_today')];
  if (LEVERAGED.has(q.symbol)) out.push(say({ text: LEV_NOTE }));
  return [...out, ...riskOnce(data, save)];
}

async function watchlistActions(ctx, member, data, save) {
  const syms = ctx.db.prepare('SELECT symbol FROM watchlist WHERE user_id = ? ORDER BY added_at LIMIT 8').all(member.id).map((r) => r.symbol);
  if (!syms.length) return [say('watchlist_empty')];
  const out = [];
  for (const s of syms) {
    const q = await ctx.market.getQuote(s).catch(() => null);
    if (q) out.push(...quoteActions(q, data, save).filter((a) => !a.say?.includes('risk')));
  }
  return [...out, ...riskOnce(data, save)];
}

async function portfolioActions(ctx, member) {
  const acct = await ctx.brokerFor(member).getAccount(member);
  const out = [say('account_value', { money: acct.equity }, 'cash', { money: acct.cash })];
  if (member.broker === 'paper') out.push(say('paper_note'));
  return out;
}

async function marketActions(ctx, data, save) {
  const out = [say('market_summary')];
  for (const s of ['SPY', 'QQQ', 'DIA']) {
    const q = await ctx.market.getQuote(s).catch(() => null);
    if (q) out.push(say({ text: { SPY: 'The S and P 500 fund', QQQ: 'The Nasdaq 100 fund', DIA: 'The Dow fund' }[s] }, q.changePct >= 0 ? 'up' : 'down', { num: Math.abs(q.changePct) }, 'percent_today'));
  }
  return [...out, ...riskOnce(data, save)];
}
