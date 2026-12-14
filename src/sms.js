import crypto from 'node:crypto';

/**
 * Outbound SMS. With Twilio credentials it sends real texts; without them it
 * records messages in an in-memory outbox (shown by the dev simulator) and logs them.
 */
export function createSms(twilio, { fetchImpl = fetch, log = console.log } = {}) {
  const outbox = [];
  const live = Boolean(twilio.accountSid && twilio.authToken && twilio.from);
  return {
    live,
    outbox,
    async send(to, body) {
      if (!live) {
        outbox.push({ to, body, at: Date.now() });
        if (outbox.length > 200) outbox.shift();
        log(`[sms -> ${to}] ${body}`);
        return;
      }
      const auth = Buffer.from(`${twilio.accountSid}:${twilio.authToken}`).toString('base64');
      const res = await fetchImpl(
        `https://api.twilio.com/2010-04-01/Accounts/${twilio.accountSid}/Messages.json`,
        {
          method: 'POST',
          headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ To: to, From: twilio.from, Body: body }),
        },
      );
      if (!res.ok) throw new Error(`Twilio send failed: ${res.status} ${await res.text()}`);
    },
  };
}

/** Verify the X-Twilio-Signature header on an inbound webhook. */
export function validTwilioSignature(authToken, url, params, signature) {
  if (!signature) return false;
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
  const expected = Buffer.from(crypto.createHmac('sha1', authToken).update(data).digest('base64'));
  const actual = Buffer.from(String(signature));
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export function twiml(message) {
  if (!message) return '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
  const esc = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${esc}</Message></Response>`;
}
