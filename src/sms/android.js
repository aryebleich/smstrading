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

    async send(to, body) {
      const res = await fetchImpl(`${base}/message`, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ textMessage: { text: body }, phoneNumbers: [to] }),
      });
      if (!res.ok) throw new Error(`Android SMS gateway send failed: ${res.status} ${await res.text()}`);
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

    /** Register our inbound URL with the gateway (run once: npm run sms:setup). */
    async registerWebhook(webhookUrl) {
      const res = await fetchImpl(`${base}/webhooks`, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'smstrading-inbound', url: webhookUrl, event: 'sms:received' }),
      });
      if (!res.ok) throw new Error(`Webhook registration failed: ${res.status} ${await res.text()}`);
      return res.json().catch(() => ({}));
    },
  };
}
