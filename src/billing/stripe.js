// Minimal Stripe client (form-encoded REST) and webhook signature check. TEST MODE ONLY:
// a live key (sk_live_/rk_live_) is refused, so no real card can be charged from this build.
import crypto from 'node:crypto';

export function isTestKey(key) {
  return /^(sk|rk)_test_[A-Za-z0-9]+$/.test(String(key ?? ''));
}

/** Stripe's bracket form encoding: { a: { b: 1 }, c: [ { d: 2 } ] } -> a[b]=1&c[0][d]=2 */
export function encodeForm(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') encodeForm(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export function createStripe({ secretKey, fetchImpl = fetch }) {
  if (!isTestKey(secretKey)) throw new Error('Stripe is TEST mode only: STRIPE_SECRET_KEY must start with sk_test_');
  const call = async (method, path, params) => {
    const res = await fetchImpl(`https://api.stripe.com/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params ? encodeForm(params).toString() : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`Stripe error ${res.status}`), { code: json.error?.code ?? res.status });
    if (json.livemode) throw new Error('Stripe returned a live-mode object; refusing.');
    return json;
  };
  return {
    createCheckoutSession: (params) => call('POST', '/checkout/sessions', params),
    cancelAtPeriodEnd: (subId) => call('POST', `/subscriptions/${encodeURIComponent(subId)}`, { cancel_at_period_end: true }),
  };
}

/** Stripe-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, `${t}.${rawBody}`)> (several v1 allowed). */
export function verifyStripeSignature(rawBody, header, secret, nowMs = Date.now(), toleranceSec = 300) {
  if (!secret || !header) return false;
  const parts = String(header).split(',').map((p) => p.split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!/^\d+$/.test(t ?? '') || !sigs.length || Math.abs(nowMs / 1000 - Number(t)) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody ?? ''}`).digest('hex');
  return sigs.some((s) => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

export function signStripePayload(rawBody, secret, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')}`;
}
