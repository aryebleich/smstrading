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
    // With the public key: Ed25519 signatures. Without it (new accounts may not see it in the
    // portal): every webhook is checked by looking the message up in Telnyx's API with our key.
    canVerify: Boolean(verifyKey || apiKey),
    verifyMode: verifyKey ? 'signature' : 'api-lookup',

    supportsMms: true,

    async send(to, body, { media, statusCallback } = {}) {
      const msg = { from, to, text: body };
      if (messagingProfileId) msg.messaging_profile_id = messagingProfileId;
      if (media?.length) msg.media_urls = media;
      if (statusCallback) msg.webhook_url = statusCallback;
      const res = await fetchImpl('https://api.telnyx.com/v2/messages', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(msg),
      });
      const json = await res.json().catch(() => ({}));
      // Never put the response text in the error: it can echo the message body.
      if (!res.ok) throw Object.assign(new Error(`Telnyx send failed: ${res.status}`), { code: json.errors?.[0]?.code ?? res.status });
      return { id: json.data?.id ?? null };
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

    /**
     * Webhook check used for texts and receipts. Signature when we have the public key; otherwise
     * fetch the message by id from the Telnyx API and trust only that copy: a faker can't make
     * Telnyx hold a message to our number. The fetched record replaces the posted payload.
     */
    async verifyWebhook(req) {
      if (verifyKey) return this.verify(req);
      const d = req.body?.data;
      const id = d?.payload?.id;
      const inbound = d?.event_type === 'message.received';
      if (!inbound && !['message.sent', 'message.finalized'].includes(d?.event_type)) return false;
      if (typeof id !== 'string' || !/^[\w-]{8,64}$/.test(id)) return false;
      let rec;
      try {
        const res = await fetchImpl(`https://api.telnyx.com/v2/messages/${id}`, { headers: { Authorization: `Bearer ${apiKey}` } });
        if (!res.ok) return false;
        rec = (await res.json())?.data;
      } catch {
        return false;
      }
      if (!rec || rec.id !== id) return false;
      if (inbound) {
        if (rec.direction !== 'inbound' || !(rec.to ?? []).some((t) => t.phone_number === from)) return false;
        const at = Date.parse(rec.received_at ?? '');
        if (!Number.isFinite(at) || Math.abs(now() - at) > 15 * 60_000) return false; // no replays of old texts
      } else if (rec.direction !== 'outbound' || rec.from?.phone_number !== from) {
        return false;
      }
      d.payload = rec;
      return true;
    },

    parseInbound(req) {
      const d = req.body?.data;
      if (d?.event_type !== 'message.received' || !d.payload?.from?.phone_number) return null;
      const media = (d.payload.media ?? []).map((m) => m.url).filter(Boolean);
      return { id: d.payload.id || d.id || null, from: d.payload.from.phone_number, body: d.payload.text ?? '', media };
    },

    /** Delivery receipts: message.sent / message.finalized, with the real cost when Telnyx knows it. */
    parseStatus(req) {
      const d = req.body?.data;
      if (!['message.sent', 'message.finalized'].includes(d?.event_type) || !d.payload?.id) return null;
      const st = d.payload.to?.[0]?.status;
      const status = st === 'delivered' ? 'delivered' : ['delivery_failed', 'sending_failed', 'delivery_unconfirmed'].includes(st) ? 'failed' : 'sent';
      const cost = Number(d.payload.cost?.amount);
      return {
        providerMessageId: d.payload.id, status, errorCode: d.payload.errors?.[0]?.code ?? null,
        costUsd: d.payload.cost?.currency === 'USD' && Number.isFinite(cost) ? cost : null,
      };
    },
  };
}
