// Structured logging that cannot leak message bodies, phone numbers or secrets: only the fields
// on the allow-list are written; a phone number becomes its last four digits; error messages
// have long digit runs masked and are cut short.
const ALLOWED = new Set([
  'route', 'method', 'status', 'ms', 'code', 'reason', 'kind', 'provider', 'count', 'segments',
  'memberId', 'businessId', 'messageId', 'providerMessageId', 'job', 'outcome', 'action', 'setting', 'version', 'bytes',
]);

export const last4 = (phone) => (phone ? String(phone).replace(/\D/g, '').slice(-4) : undefined);
export const maskDigits = (s) => String(s ?? '').replace(/\d{5,}/g, (m) => `…${m.slice(-2)}`).slice(0, 200);

export function sanitize(meta = {}) {
  const out = {};
  for (const [k, v] of Object.entries(meta || {})) {
    if (k === 'phone' || k === 'to' || k === 'from') {
      if (v) out[`${k}Last4`] = last4(v);
    } else if (k === 'err' || k === 'error') {
      if (v) {
        out.error = v.name || 'Error';
        if (v.code) out.code = String(v.code).slice(0, 40);
        out.detail = maskDigits(v.message);
      }
    } else if (ALLOWED.has(k) && v !== undefined) {
      out[k] = typeof v === 'string' ? maskDigits(v).slice(0, 80) : v;
    }
  }
  return out;
}

export function createLogger({ write = (line) => console.log(line), now = Date.now } = {}) {
  const emit = (level, event, meta) =>
    write(JSON.stringify({ at: new Date(now()).toISOString(), level, event: String(event).slice(0, 60), ...sanitize(meta) }));
  return {
    info: (event, meta) => emit('info', event, meta),
    warn: (event, meta) => emit('warn', event, meta),
    error: (event, meta) => emit('error', event, meta),
  };
}

export const silentLogger = { info() {}, warn() {}, error() {} };
