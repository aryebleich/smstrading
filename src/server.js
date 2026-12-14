import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createMarket } from './market.js';
import { createSms } from './sms/index.js';
import { createBrokers } from './brokers/index.js';
import { createApp } from './app.js';

const config = loadConfig();
const sms = createSms(config.sms);
if (!config.dev && sms.live && !sms.canVerify) {
  throw new Error(
    'Refusing to start: inbound texts can\'t be verified. Set ANDROID_SMS_SIGNING_KEY or TELNYX_PUBLIC_KEY, ' +
    'otherwise anyone could post fake texts to /sms/inbound.',
  );
}
const db = openDb(config.dbPath);
db.prepare('DELETE FROM inbound_seen WHERE at < ?').run(Date.now() - 7 * 24 * 3600_000);
const market = createMarket(config);
const brokerFor = createBrokers({ db, market, config });
const app = createApp({ db, config, market, sms, brokerFor });

app.listen(config.port, () => {
  console.log(`${config.appName} running at ${config.publicUrl} (port ${config.port})`);
  console.log(`  market data: ${market.name}${market.name === 'sim' ? ' (FAKE prices, for development)' : ''}`);
  console.log(`  sms provider: ${sms.name}${sms.live ? '' : ' (no real texts; use the phone simulator on the home page)'}`);
  if (sms.live) console.log(`  inbound webhook: ${config.publicUrl}/sms/inbound`);
  if (sms.live && !sms.canVerify) console.log('  WARNING: inbound webhook signatures are not being checked (dev only)');
});
