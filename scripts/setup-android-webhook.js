// One-time setup: tell the Android SMS gateway to forward incoming texts to this server.
// Usage: npm run sms:setup   (reads the same environment variables as the server)
import { loadConfig } from '../src/config.js';
import { androidProvider } from '../src/sms/android.js';

const config = loadConfig();
if (config.sms.provider !== 'android') {
  console.error('SMS_PROVIDER is not "android"; nothing to set up. (Telnyx webhooks are set in the Telnyx portal.)');
  process.exit(1);
}
const url = `${config.publicUrl}/sms/inbound`;
if (!url.startsWith('https://')) console.warn(`Warning: ${url} is not HTTPS. The gateway expects an HTTPS webhook URL.`);
const result = await androidProvider(config.sms.android).registerWebhook(url);
console.log(`Registered ${url} for incoming texts.`, result);
