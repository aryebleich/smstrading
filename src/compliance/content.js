// Securities and carrier content rules for every outbound text.
// - No promised returns, no "guaranteed", no tips or pump-style hype (FINRA 2210, SEC 10b-5, CTIA).
// - Every alert, summary, business or marketing text that names a security gets a risk line.
// - Leveraged and inverse funds always get the leveraged-fund note.
export const RISK_LINE = 'Info only, not advice. Investing risks loss.';
export const LEV_NOTE = 'Leveraged fund: it resets daily and can lose value fast over several days; high risk, never a safe holding.';

export const LEVERAGED = new Set([
  'TQQQ', 'SQQQ', 'QLD', 'QID', 'UPRO', 'SPXU', 'SPXL', 'SPXS', 'SSO', 'SDS', 'SH', 'PSQ', 'UDOW', 'SDOW', 'DDM', 'DXD',
  'SOXL', 'SOXS', 'TNA', 'TZA', 'LABU', 'LABD', 'FNGU', 'FNGD', 'TECL', 'TECS', 'FAS', 'FAZ', 'TMF', 'TMV', 'TBT', 'UBT',
  'UVXY', 'SVXY', 'SVIX', 'UVIX', 'VIXY', 'BOIL', 'KOLD', 'UCO', 'SCO', 'NUGT', 'DUST', 'JNUG', 'JDST', 'YINN', 'YANG',
  'TSLL', 'TSLQ', 'TSLZ', 'NVDL', 'NVDU', 'NVD', 'NVDQ', 'CONL', 'MSTU', 'MSTX', 'MSTZ', 'AMDL', 'AAPU', 'AMZU', 'GGLL',
  'METU', 'MSFU', 'BITX', 'BITU', 'SBIT', 'ETHU', 'ERX', 'ERY', 'DRN', 'DRV', 'CURE', 'DPST', 'WEBL', 'WEBS', 'HIBL',
  'BULZ', 'TARK', 'SARK', 'NAIL', 'DFEN', 'UTSL', 'MIDU', 'URTY', 'SRTY', 'TWM', 'UWM', 'RWM', 'DOG', 'SPDN',
]);

// Phrases no outbound text may contain. Each entry: [regex, reason shown to Admin/business senders].
export const BANNED = [
  [/\bguarantee(d|s)?\b/i, 'promises a result ("guaranteed")'],
  [/\brisk[\s-]?free\b/i, 'claims no risk'],
  [/\b(can'?t|cannot|won'?t) (lose|go wrong|miss)\b/i, 'claims it cannot lose'],
  [/\bno[\s-]?lose\b/i, 'claims it cannot lose'],
  [/\b(sure|safe) (thing|bet|win)\b/i, 'promises a result'],
  [/\b(double|triple) your (money|cash|account)\b/i, 'promises returns'],
  [/\b\d{2,}\s?(%|percent|x)\s+(returns?|gains?|profit)\b/i, 'promises returns'],
  [/\b(\d{2,}|ten|hundred)x\b(?!\s*(leverag|etf))/i, 'pump-style hype ("10x")'],
  [/\bto the moon\b|🚀/i, 'pump-style hype'],
  [/\b(easy|free|fast|quick) money\b/i, 'promises returns'],
  [/\b(insider|inside) (tip|info|information)\b/i, 'claims inside information'],
  [/\bhot (tip|stock|pick)s?\b/i, 'stock tip'],
  [/\b(next|the next) (amazon|tesla|nvidia|apple|bitcoin)\b/i, 'pump-style hype'],
  [/\bbefore it (explodes|rockets|moons|takes off|skyrockets)\b/i, 'pump-style hype'],
  [/\b(load up|back the truck)\b/i, 'pump-style hype'],
  [/\b(act|buy|get in) (now|today|immediately)\b|\blast chance\b|\bdon'?t miss (out|this)\b/i, 'pressure to trade now'],
  [/\b(strong|must) buy\b|\bbuy (alert|signal)\b/i, 'trade recommendation'],
  [/\bsocial security number\b|\bssn\b|\b(id|license|passport) (photo|picture|scan)\b/i, 'asks for identity data by text'],
];

const TICKER_RE = /\$([A-Z]{1,5}(?:\.[A-Z])?)\b/g;
const BARE_TICKER_RE = /\b([A-Z]{2,5})\b/g;

/** Tickers named in text: $AAPL style always; bare AAPL style only when known (e.g. leveraged list). */
export function tickersIn(text, known = LEVERAGED) {
  const out = new Set();
  for (const m of String(text).matchAll(TICKER_RE)) out.add(m[1]);
  for (const m of String(text).matchAll(BARE_TICKER_RE)) if (known.has(m[1])) out.add(m[1]);
  return [...out];
}

/** Returns the list of problems (empty when the text is allowed). */
export function checkContent(text) {
  const problems = [];
  for (const [re, why] of BANNED) if (re.test(text) && !problems.includes(why)) problems.push(why);
  // Pump shape: several exclamation marks with a ticker, or a ticker in a shouted sentence.
  const t = String(text);
  if (tickersIn(t).length && (/!{3,}/.test(t) || /\b[A-Z]{4,}\b(?:\s+\b[A-Z]{4,}\b){3,}/.test(t.replace(TICKER_RE, '')))) {
    problems.push('pump-style hype (shouting about a ticker)');
  }
  return problems;
}

/**
 * Add the risk line (when a security is named and `riskLine`) and the leveraged-fund note (always, when a leveraged fund is named).
 * `symbols` lets callers pass tickers they know the text names (e.g. "AAPL 190.12" from PRICE).
 */
export function withRiskNotes(text, { riskLine = true, symbols = [] } = {}) {
  let out = String(text);
  const named = new Set([...tickersIn(out), ...symbols.map((s) => String(s).toUpperCase())]);
  if ([...named].some((s) => LEVERAGED.has(s)) && !out.includes(LEV_NOTE)) out += `\n${LEV_NOTE}`;
  if (riskLine && named.size && !out.includes(RISK_LINE)) out += `\n${RISK_LINE}`;
  return out;
}
