import { mockProvider } from './mock.js';
import { androidProvider } from './android.js';
import { telnyxProvider } from './telnyx.js';
import { twilioProvider } from './twilio.js';

/**
 * The provider adapter: switch carriers with one setting (SMS_PROVIDER). Every provider has the same shape:
 *   send(to, body, { media, statusCallback }) -> { id }
 *   verify(req) -> bool                      webhook signature check
 *   parseInbound(req) -> { id, from, body, media } | null
 *   parseStatus(req) -> { providerMessageId, status, errorCode, costUsd? } | null
 * Only messaging/outbound.js may call send().
 */
export const PROVIDERS = ['mock', 'android', 'telnyx', 'twilio'];

export function createSms(sms, deps = {}) {
  switch (sms.provider) {
    case 'android':
      need(sms.android, { url: 'ANDROID_SMS_URL', username: 'ANDROID_SMS_USERNAME', password: 'ANDROID_SMS_PASSWORD' });
      return androidProvider(sms.android, deps);
    case 'telnyx':
      need(sms.telnyx, { apiKey: 'TELNYX_API_KEY', from: 'TELNYX_FROM_NUMBER' });
      return telnyxProvider(sms.telnyx, deps);
    case 'twilio':
      need(sms.twilio, { accountSid: 'TWILIO_ACCOUNT_SID', authToken: 'TWILIO_AUTH_TOKEN' });
      if (!sms.twilio.from && !sms.twilio.messagingServiceSid) throw new Error('Missing SMS settings: TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID');
      return twilioProvider(sms.twilio, deps);
    case 'mock':
    case 'console':
      return mockProvider(deps);
    default:
      throw new Error(`Unknown SMS_PROVIDER "${sms.provider}". Use ${PROVIDERS.join(', ')}.`);
  }
}

function need(obj, envNames) {
  const missing = Object.keys(envNames).filter((k) => !obj[k]).map((k) => envNames[k]);
  if (missing.length) throw new Error(`Missing SMS settings: ${missing.join(', ')}`);
}
