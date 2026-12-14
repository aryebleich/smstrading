export function loadConfig(env = process.env) {
  const dev = env.NODE_ENV !== 'production';
  const appSecret = env.APP_SECRET || (dev ? 'dev-insecure-secret' : null);
  if (!appSecret) throw new Error('APP_SECRET must be set in production');
  return {
    dev,
    appName: env.APP_NAME || 'TextTrade',
    port: Number(env.PORT) || 3000,
    publicUrl: (env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, ''),
    appSecret,
    dbPath: env.DB_PATH || 'data/smstrading.db',
    twilio: {
      accountSid: env.TWILIO_ACCOUNT_SID || '',
      authToken: env.TWILIO_AUTH_TOKEN || '',
      from: env.TWILIO_FROM_NUMBER || '',
    },
    marketData: env.MARKET_DATA || 'sim',
    alpacaData: { key: env.ALPACA_DATA_KEY || '', secret: env.ALPACA_DATA_SECRET || '' },
    paperStartingCashCents: 100_000_00,
    confirmWindowSec: 120,
    maxPinFailures: 5,
    pinLockMinutes: 15,
  };
}
