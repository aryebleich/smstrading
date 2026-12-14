# smstrading (TextTrade)

Trade stocks by text message. Users sign up on the website with their phone number and a PIN, then text commands to your number:

```
PRICE AAPL          -> AAPL $232.71
BUY 5 AAPL          -> asks you to confirm
BUY $100 AAPL       -> dollar amounts, fractional shares
SELL ALL AAPL
YES 1234            -> confirms the pending trade with your PIN
NO                  -> cancels it
PORTFOLIO / ORDERS / HELP
```

Every trade needs `YES <PIN>` within 2 minutes. Caller ID can be spoofed, so the PIN is what actually authorizes a trade. Five wrong PINs lock trading for 15 minutes.

## How the money works

The app **never holds user money**. Each user trades in one of two places:

- **Built-in paper account**: $100,000 of virtual money. This is free, and good for trying the service.
- **Their own Alpaca brokerage account**: the user pastes their Alpaca API keys (paper or live), and orders go straight to their account. Keys are encrypted at rest with AES-256-GCM.

You earn money by charging for the software (the page shows a $9.99/mo "Pro" plan for connecting a real brokerage). **Billing is not wired up yet.** Adding Stripe Checkout and gating `POST /api/broker` on an active subscription is the next step.

## Run it locally

Requires Node 22.13+.

```bash
npm install
npm start          # http://localhost:3000
npm test
```

With `SMS_PROVIDER=console` (the default), the home page shows a **phone simulator**. Codes and replies appear there and in the console, so you can try the whole flow without a phone. Prices are **fake** (`MARKET_DATA=sim`) until you set up real market data.

## Texting: pick a provider

There's no SMS API that's free at real volume: carriers charge for every text. These are the two cheapest routes. Switch between them with `SMS_PROVIDER`; the rest of the app doesn't change.

### Option A: your own Android phone (cheapest, about $0 per text)

[SMS Gateway for Android](https://github.com/capcom6/android-sms-gateway) is a free, open-source app that turns an Android phone into the SMS server. Texts go out from the phone's SIM, so a plan with unlimited texting makes each message effectively free.

1. Install the app on a spare Android phone with a SIM. Keep it plugged in and online.
2. In the app, turn on **Cloud Server** and note the username and password it shows.
3. In the app's settings, set a **webhook signing key** (any long random string).
4. Set `SMS_PROVIDER=android`, `ANDROID_SMS_USERNAME`, `ANDROID_SMS_PASSWORD`, `ANDROID_SMS_SIGNING_KEY`, and `SMS_NUMBER` (the phone's own number).
5. Once the site is live on HTTPS, run `npm run sms:setup` once with the same settings. This tells the phone to forward incoming texts to `/sms/inbound`.

The limits:
- One phone handles about one text every few seconds. That's fine for hundreds of users, not thousands.
- Carriers watch for business traffic on personal lines. High volume can get the SIM flagged or blocked, and it may break your phone plan's terms.
- If the phone is off or loses signal, the service is down.

Use it to launch and validate, then move to Option B.

### Option B: Telnyx (cheap carrier-grade API)

Telnyx usually costs much less per text than Twilio, and it's built for business traffic.

1. Create a Telnyx account, buy a number, and create a Messaging Profile.
2. In the Messaging Profile, set the inbound webhook URL to `https://<your-domain>/sms/inbound`.
3. Set `SMS_PROVIDER=telnyx`, `TELNYX_API_KEY`, `TELNYX_FROM_NUMBER`, `TELNYX_MESSAGING_PROFILE_ID`, and `TELNYX_PUBLIC_KEY` (the base64 public key from the portal, used to verify webhooks).
4. US business texting must be registered (10DLC or toll-free verification) in the Telnyx portal, or carriers will block it. The signup page already includes the consent language and STOP/HELP wording they look for.

In both options, every incoming text is signature-checked (HMAC for Android, Ed25519 for Telnyx). In production the server refuses to start without the signing key, because otherwise anyone could post fake "texts" to the webhook. Webhook retries are de-duplicated, so the same text is never acted on twice.

## Deploy (GitHub Actions to Fly.io)

`.github/workflows/deploy.yml` runs the tests on every pull request and push. On every push to `main`, it deploys to [Fly.io](https://fly.io) if the tests pass. Fly runs the Docker image with a persistent volume for the SQLite database.

One-time setup (on your computer, with [flyctl](https://fly.io/docs/flyctl/install/) installed):

```bash
fly auth login
fly apps create <your-app-name>        # then put that name in fly.toml's "app" line
fly volumes create smstrading_data --region iad --size 1 -a <your-app-name>
fly secrets set -a <your-app-name> \
  APP_SECRET="$(openssl rand -hex 32)" \
  PUBLIC_URL="https://<your-app-name>.fly.dev" \
  SMS_PROVIDER=android SMS_NUMBER=+1... \
  ANDROID_SMS_USERNAME=... ANDROID_SMS_PASSWORD=... ANDROID_SMS_SIGNING_KEY=...
fly tokens create deploy -a <your-app-name>   # copy the token it prints
```

Then, in GitHub, go to **Settings > Secrets and variables > Actions** and add a secret named `FLY_API_TOKEN` with that token. After that, every merge to `main` deploys automatically. Until the secret exists, the deploy step is skipped with a warning rather than failing.

Notes:
- The app runs as a **single machine** (`--ha=false`) because SQLite can't be shared between machines. Move to Postgres before you need more than one.
- Back up the volume (`fly volumes snapshots`) before you have real users.
- `MARKET_DATA=sim` means fake prices. Set `MARKET_DATA=alpaca` with data keys for real quotes.

## Before taking real users: legal

This isn't legal advice, but these points matter:

- Keep the model above: users trade in **their own** brokerage accounts. If you take people's money to invest it for them, pool funds, or promise returns, you need SEC/FINRA registration (broker-dealer or investment adviser). Doing that without registration is a serious offense.
- Don't recommend specific stocks or promise profits in your marketing.
- Check Alpaca's terms for third-party apps. For a real product, ask Alpaca about their OAuth integration or Broker API instead of having users paste API keys.
- Talk to a securities lawyer before launch, and add Terms of Service and a Privacy Policy.

## Code map

| Path | What it does |
|---|---|
| `src/commands.js` | SMS command parser and handler (the core) |
| `src/app.js` | Web API, inbound SMS webhook, dev simulator |
| `src/brokers/paper.js` | Simulated brokerage (SQLite) |
| `src/brokers/alpaca.js` | Orders to the user's own Alpaca account |
| `src/market.js` | Quotes: simulated, or Alpaca market data |
| `src/sms/` | SMS providers: Android gateway, Telnyx, console |
| `src/security.js` | PIN hashing (scrypt), key encryption, sessions |
| `.github/workflows/deploy.yml`, `Dockerfile`, `fly.toml` | Test and deploy pipeline |
| `public/` | Landing page, signup and dashboard |
| `test/` | Tests for parsing, trading flows, the web API and webhooks |
