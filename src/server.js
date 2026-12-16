import { createContext } from './context.js';
import { createApp } from './app.js';
import { runAlerts } from './members/alerts.js';
import { runSummaries } from './members/summaries.js';
import { purgeApplications } from './members/applications.js';
import { purgeImports } from './members/import.js';
import { dailyBackup } from './core/backup.js';

const ctx = createContext();
const { config, sms, market, log, db } = ctx;
if (!config.dev && sms.live && !sms.canVerify) {
  throw new Error(
    "Refusing to start: inbound texts can't be verified. Set ANDROID_SMS_SIGNING_KEY, TELNYX_PUBLIC_KEY, " +
    'or TWILIO_AUTH_TOKEN with PUBLIC_URL; otherwise anyone could post fake texts to /sms/inbound.',
  );
}
db.prepare('DELETE FROM inbound_seen WHERE at < ?').run(Date.now() - 7 * 24 * 3600_000);
const app = createApp(ctx);

// Background jobs: texts held for quiet hours go out once it is daytime for the recipient.
const every = (ms, name, fn) => setInterval(() => fn().catch((err) => log.error('job_failed', { kind: name, err })), ms).unref();
every(60_000, 'deferred', () => ctx.outbound.flushDeferred());
every(120_000, 'alerts', () => runAlerts(ctx));
every(60_000, 'summaries', () => runSummaries(ctx));
every(3600_000, 'purge', async () => { purgeApplications(ctx); purgeImports(ctx); });
const backup = async () => { const b = dailyBackup(db, config.backupDir); if (b) log.info('backup_done', { bytes: b.bytes }); };
every(3600_000, 'backup', backup);
backup().catch((err) => log.error('job_failed', { kind: 'backup', err }));

app.listen(config.port, () => {
  log.info('started', { version: process.env.npm_package_version, provider: sms.name, kind: market.name });
  console.log(`${config.appName} running at ${config.publicUrl} (port ${config.port})`);
  console.log(`  market data: ${market.name}${market.name === 'sim' ? ' (FAKE prices, for development)' : ''}`);
  console.log(`  sms provider: ${sms.name}${sms.verifyMode ? ` (webhook check: ${sms.verifyMode})` : ''}; sending is ${ctx.settings.get('sending_enabled') ? 'ON' : 'OFF (turn it on in Admin)'}`);
});
