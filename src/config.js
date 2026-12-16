export function loadConfig(env = process.env) {
  const dev = env.NODE_ENV !== 'production';
  const appSecret = env.APP_SECRET || (dev ? 'dev-insecure-secret' : null);
  if (!appSecret) throw new Error('APP_SECRET must be set in production');
  return {
    dev,
    appName: env.APP_NAME || 'Tickerline',
    port: Number(env.PORT) || 3000,
    publicUrl: (env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, ''),
    appSecret,
    dbPath: env.DB_PATH || 'data/smstrading.db',
    backupDir: env.BACKUP_DIR || `${(env.DB_PATH || 'data/smstrading.db').replace(/[^/]*$/, '')}backups`,
    sms: {
      provider: env.SMS_PROVIDER || 'mock',
      // The number users text, shown on the website. For Android this is the phone's own number.
      number: env.SMS_NUMBER || env.TELNYX_FROM_NUMBER || env.TWILIO_FROM_NUMBER || '',
      android: {
        url: env.ANDROID_SMS_URL || 'https://api.sms-gate.app/3rdparty/v1',
        username: env.ANDROID_SMS_USERNAME || '',
        password: env.ANDROID_SMS_PASSWORD || '',
        signingKey: env.ANDROID_SMS_SIGNING_KEY || '',
      },
      twilio: {
        accountSid: env.TWILIO_ACCOUNT_SID || '',
        authToken: env.TWILIO_AUTH_TOKEN || '',
        from: env.TWILIO_FROM_NUMBER || '',
        messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID || '',
        publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
      },
      telnyx: {
        apiKey: env.TELNYX_API_KEY || '',
        from: env.TELNYX_FROM_NUMBER || '',
        messagingProfileId: env.TELNYX_MESSAGING_PROFILE_ID || '',
        publicKey: env.TELNYX_PUBLIC_KEY || '',
      },
    },
    stripe: { secretKey: env.STRIPE_SECRET_KEY || '', webhookSecret: env.STRIPE_WEBHOOK_SECRET || '' },
    adminPassword: env.ADMIN_PASSWORD || '',
    adminEmail: (env.ADMIN_EMAIL || '').trim().toLowerCase(),
    google: { clientId: env.GOOGLE_CLIENT_ID || '', clientSecret: env.GOOGLE_CLIENT_SECRET || '' },
    anthropicKey: env.ANTHROPIC_API_KEY || '',
    importSecret: env.IMPORT_SECRET || '',
    marketData: env.MARKET_DATA || 'sim',
    alpacaData: { key: env.ALPACA_DATA_KEY || '', secret: env.ALPACA_DATA_SECRET || '' },
    paperStartingCashCents: 100_000_00,
    confirmWindowSec: 120,
    maxPinFailures: 5,
    pinLockMinutes: 15,
  };
}
