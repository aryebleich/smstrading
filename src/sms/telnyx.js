import crypto from 'node:crypto';

/**
 * Telnyx: a carrier-grade SMS API, typically much cheaper per text than Twilio.
 * Docs: https://developers.telnyx.com (see Messaging).
 */
export function telnyxProvider({ apiKey, from, messagingProfileId, publicKey }, { fetchImpl = fetch, now = Date.now } = {}) {
  let verifyKey = null;
  if (publicKey) {
    const raw = Buffer.from(publicKey, 'base64');
    if (raw.length !== 32) throw new Error('TELNYX_PUBLIC_KEY must be the base64 Ed25519 key from the Telnyx portal');
    verifyKey = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' });
  }

  return {
    name: 'telnyx',
    live: true,
    canVerify: Boolean(verifyKey),

    async send(to, body) {
      const msg = { from, to, text: body };
      if (messagingProfileId) msg.messaging_profile_id = messagingProfileId;
      const res = await fetchImpl('https://api.telnyx.com/v2/messages', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(msg),
      });
      if (!res.ok) throw new Error(`Telnyx send failed: ${res.status} ${await res.text()}`);
    },

    /** Ed25519 signature over `${timestamp}|${rawBody}`, 5-minute tolerance. */
    verify(req) {
      if (!verifyKey) return false;
      const sig = req.get('telnyx-signature-ed25519');
      const ts = req.get('telnyx-timestamp');
      if (!sig || !/^\d+$/.test(ts || '') || Math.abs(now() / 1000 - Number(ts)) > 300) return false;
      const signature = Buffer.from(sig, 'base64');
      if (signature.length !== 64) return false;
      return crypto.verify(null, Buffer.from(`${ts}|${req.rawBody ?? ''}`), verifyKey, signature);
    },

    parseInbound(req) {
      const d = req.body?.data;
      if (d?.event_type !== 'message.received' || !d.payload?.from?.phone_number) return null;
      return { id: d.payload.id || d.id || null, from: d.payload.from.phone_number, body: d.payload.text ?? '' };
    },
  };
}
