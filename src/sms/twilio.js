import crypto from 'node:crypto';

/**
 * Twilio Programmable Messaging. Sends with Basic auth (Account SID : Auth Token), from a
 * Messaging Service (recommended for 10DLC) or a number. Webhooks are form-encoded and signed:
 * X-Twilio-Signature = base64(HMAC-SHA1(authToken, fullUrl + sorted key/value pairs)).
 */
export function twilioSignature(authToken, url, params = {}) {
  const data = Object.keys(params).sort().reduce((s, k) => s + k + (params[k] ?? ''), url);
  return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64');
}

export function twilioProvider({ accountSid, authToken, from, messagingServiceSid, publicUrl }, { fetchImpl = fetch } = {}) {
  const auth = `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`;
  const base = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}`;
  return {
    name: 'twilio',
    live: true,
    canVerify: Boolean(authToken && publicUrl),
    supportsMms: true,

    async send(to, body, { media, statusCallback } = {}) {
      const form = new URLSearchParams({ To: to, Body: body });
      if (messagingServiceSid) form.set('MessagingServiceSid', messagingServiceSid);
      else form.set('From', from);
      for (const url of media ?? []) form.append('MediaUrl', url);
      if (statusCallback) form.set('StatusCallback', statusCallback);
      const res = await fetchImpl(`${base}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(`Twilio send failed: ${res.status}`), { code: json.code ?? res.status });
      return { id: json.sid ?? null };
    },

    verify(req) {
      const sig = req.get('X-Twilio-Signature');
      if (!sig || !authToken || !publicUrl) return false;
      const expected = twilioSignature(authToken, publicUrl.replace(/\/$/, '') + req.originalUrl, req.body ?? {});
      return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
    },

    parseInbound(req) {
      const b = req.body ?? {};
      if (!b.From || b.Body === undefined || b.MessageStatus) return null;
      const media = [];
      for (let i = 0; i < Number(b.NumMedia || 0); i++) if (b[`MediaUrl${i}`]) media.push(b[`MediaUrl${i}`]);
      return { id: b.MessageSid || b.SmsSid || null, from: b.From, body: b.Body ?? '', media };
    },

    parseStatus(req) {
      const b = req.body ?? {};
      if (!b.MessageSid || !b.MessageStatus) return null;
      return { providerMessageId: b.MessageSid, status: mapStatus(b.MessageStatus), errorCode: b.ErrorCode || null };
    },
  };
}

function mapStatus(s) {
  if (s === 'delivered') return 'delivered';
  if (s === 'undelivered' || s === 'failed') return 'failed';
  return 'sent';
}
