// Renders phone-line actions as TwiML (Twilio). Telnyx TeXML reads the same verbs.
import crypto from 'node:crypto';
import { PHRASES, decimalKeys } from './phrases.js';

export const xml = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
export const clipId = (key) => crypto.createHash('sha256').update(`clip:${key}`).digest('hex').slice(0, 20);

function english(token) {
  if (typeof token === 'string') return PHRASES[token]?.[0] ?? token;
  if (token.text != null) return token.text;
  if (token.spell != null) return token.spell.split('').join(' ');
  if (token.money != null) {
    const [d, c] = Math.abs(token.money).toFixed(2).split('.');
    return `${Number(d).toLocaleString('en-US')} dollars${c !== '00' ? ` and ${Number(c)} cents` : ''}`;
  }
  if (token.num != null) return `${+Number(token.num).toFixed(2)}`;
  return '';
}

/**
 * render(actions, { lang, base, voice, clips: Set(keys with a recording) })
 * In Yiddish every phrase or number with a recording is <Play>ed; the rest is <Say>d in English.
 */
export function render(actions, { lang = 'en', base, voice = 'Polly.Joanna', clips = new Set() } = {}) {
  const sayEn = (text) => (text.trim() ? `<Say voice="${xml(voice)}">${xml(text.trim())}</Say>` : '');
  const play = (key) => `<Play>${xml(`${base}/voice/clip/${clipId(key)}`)}</Play>`;

  const speak = (tokens) => {
    if (lang !== 'yi') return sayEn(tokens.map(english).join(' ').replace(/\s+([,.])/g, '$1'));
    let out = '';
    let pending = [];
    const flush = () => { out += sayEn(pending.join(' ')); pending = []; };
    for (const t of tokens) {
      if (typeof t === 'string' && clips.has(t)) { flush(); out += play(t); continue; }
      const num = t?.money ?? t?.num;
      if (num != null) {
        const keys = [...decimalKeys(num), ...(t.money != null ? ['dollars'] : [])];
        if (keys.every((k) => clips.has(k))) { flush(); out += keys.map(play).join(''); continue; }
      }
      pending.push(english(t));
    }
    flush();
    return out;
  };

  let out = '';
  for (const a of actions) {
    if (a.say) out += speak(a.say);
    else if (a.gather) {
      const g = a.gather;
      const attrs = [
        `input="${g.input}"`, `action="${xml(`${base}/voice/step`)}"`, 'method="POST"', `timeout="${g.timeout}"`,
        g.numDigits ? `numDigits="${g.numDigits}"` : '', g.finishOnKey ? `finishOnKey="${xml(g.finishOnKey)}"` : '',
        g.input.includes('speech') ? `speechTimeout="auto" language="en-US"${g.hints ? ` hints="${xml(g.hints)}"` : ''}` : '',
      ].filter(Boolean).join(' ');
      out += `<Gather ${attrs}>${a.prompt.map((p) => speak(p.say)).join('')}</Gather>`;
      // No answer: come back to the same step with empty input (the state machine decides what to do).
      out += `<Redirect method="POST">${xml(`${base}/voice/step`)}</Redirect>`;
    } else if (a.hangup) {
      out += '<Hangup/>';
    }
  }
  // A Gather followed by Hangup: the Redirect after it would never run, so drop the dead Redirect.
  out = out.replace(/<Redirect[^>]*>[^<]*<\/Redirect><Hangup\/>/g, '<Hangup/>');
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${out}</Response>`;
}
