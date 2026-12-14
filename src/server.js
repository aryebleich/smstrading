import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createMarket } from './market.js';
import { createSms } from './sms.js';
import { createBrokers } from './brokers/index.js';
import { createApp } from './app.js';

const config = loadConfig();
const db = openDb(config.dbPath);
const market = createMarket(config);
const sms = createSms(config.twilio);
const brokerFor = createBrokers({ db, market, config });
const app = createApp({ db, config, market, sms, brokerFor });

app.listen(config.port, () => {
  console.log(`${config.appName} running at ${config.publicUrl} (port ${config.port})`);
  console.log(`  market data: ${market.name}${market.name === 'sim' ? ' (FAKE prices, for development)' : ''}`);
  console.log(`  sms: ${sms.live ? 'Twilio' : 'console only (set TWILIO_* to send real texts)'}`);
  if (config.dev) console.log('  dev phone simulator enabled on the home page');
});
