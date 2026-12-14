import crypto from 'node:crypto';

/**
 * "SMS Gateway for Android" (open source, github.com/capcom6/android-sms-gateway).
 * Turns an Android phone into the SMS server: texts are sent from the phone's own
 * SIM, so the cost is just your phone plan.
 *
 * url: cloud mode  https://api.sms-gate.app/3rdparty/v1
 *      local mode  http://<phone-ip>:8080
 */
export function androidProvider({ url, username, password, signingKey }, { fetchImpl = fetch, now = Date.now } = {}) {
  const base = url.replace(/\/$/, '');
  const auth = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;

  return {
    name: 'android',
    live: true,
    canVerify: Boolean(signingKey),

    // The gateway sends plain SMS only; the outbound gate turns MMS into a text with a link.
    supportsMms: false,

    async send(to, body) {
      const res = await fetchImpl(`${base}/message`, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ textMessage: { text: body }, phoneNumbers: [to] }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(`Android SMS gateway send failed: ${res.status}`), { code: res.status });
      return { id: json.id ?? null };
    },

    /** The app signs webhooks with hex HMAC-SHA256(signingKey, rawBody + timestamp). */
    verify(req) {
      if (!signingKey) return false;
      const sig = req.get('X-Signature');
      const ts = req.get('X-Timestamp');
      if (!sig || !/^\d+$/.test(ts || '') || Math.abs(now() / 1000 - Number(ts)) > 300) return false;
      const expected = crypto.createHmac('sha256', signingKey).update((req.rawBody ?? '') + ts).digest('hex');
      return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
    },

    parseInbound(req) {
      const e = req.body;
      if (e?.event !== 'sms:received' || !e.payload?.sender) return null;
      return { id: e.payload.messageId || e.id || null, from: e.payload.sender, body: e.payload.message ?? '' };
    },

    parseStatus(req) {
      const e = req.body;
      const map = { 'sms:sent': 'sent', 'sms:delivered': 'delivered', 'sms:failed': 'failed' };
      if (!map[e?.event] || !e.payload?.messageId) return null;
      return { providerMessageId: e.payload.messageId, status: map[e.event], errorCode: e.payload.reason ? 'device_failed' : null };
    },

    /** Register our inbound URL with the gateway (run once: npm run sms:setup). */
    async registerWebhook(webhookUrl) {
      const out = [];
      for (const [id, event] of [['smstrading-inbound', 'sms:received'], ['smstrading-delivered', 'sms:delivered'], ['smstrading-failed', 'sms:failed']]) {
        const res = await fetchImpl(`${base}/webhooks`, {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, url: webhookUrl, event }),
        });
        if (!res.ok) throw new Error(`Webhook registration failed for ${event}: ${res.status}`);
        out.push(await res.json().catch(() => ({})));
      }
      return out;
    },
  };
}
