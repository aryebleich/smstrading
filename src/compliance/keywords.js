// Carrier (CTIA) and FCC opt-out/opt-in/help keywords. The whole message must be the keyword
// (ignoring case, spaces and trailing punctuation), so "stop loss AAPL" is not an opt-out but
// "Stop." is. FCC 2024 rules: revoking consent by any reasonable means, including these words.
const OUT = new Set(['STOP', 'STOPALL', 'STOP ALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT', 'OPT OUT', 'OPT-OUT', 'STOP PLEASE', 'PLEASE STOP']);
const IN = new Set(['START', 'UNSTOP', 'SUBSCRIBE', 'JOIN']);
const HELP = new Set(['HELP', 'INFO']);

export function normalizeKeyword(text) {
  return String(text ?? '').trim().toUpperCase().replace(/[\s.!?]+$/g, '').replace(/\s+/g, ' ');
}

/** 'stop' | 'start' | 'help' | null. `cancel` is true for CANCEL (also ends a paid plan). */
export function classify(text) {
  const k = normalizeKeyword(text);
  if (OUT.has(k)) return { type: 'stop', cancel: k === 'CANCEL' };
  if (IN.has(k)) return { type: 'start', join: k === 'JOIN' };
  if (HELP.has(k)) return { type: 'help' };
  return null;
}
