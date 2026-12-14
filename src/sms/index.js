import { consoleProvider } from './console.js';
import { androidProvider } from './android.js';
import { telnyxProvider } from './telnyx.js';

/**
 * Pick the SMS provider from config.sms.provider. Every provider has the same shape:
 *   send(to, body), verify(req) -> bool, parseInbound(req) -> { id, from, body } | null
 */
export function createSms(sms, deps = {}) {
  switch (sms.provider) {
    case 'android':
      need(sms.android, { url: 'ANDROID_SMS_URL', username: 'ANDROID_SMS_USERNAME', password: 'ANDROID_SMS_PASSWORD' });
      return androidProvider(sms.android, deps);
    case 'telnyx':
      need(sms.telnyx, { apiKey: 'TELNYX_API_KEY', from: 'TELNYX_FROM_NUMBER' });
      return telnyxProvider(sms.telnyx, deps);
    case 'console':
      return consoleProvider(deps);
    default:
      throw new Error(`Unknown SMS_PROVIDER "${sms.provider}". Use console, android or telnyx.`);
  }
}

function need(obj, envNames) {
  const missing = Object.keys(envNames).filter((k) => !obj[k]).map((k) => envNames[k]);
  if (missing.length) throw new Error(`Missing SMS settings: ${missing.join(', ')}`);
}
