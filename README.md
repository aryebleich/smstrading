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

With no Twilio credentials, the home page shows a **phone simulator**. Codes and replies appear there and in the console, so you can try the whole flow without a phone. Prices are **fake** (`MARKET_DATA=sim`) until you set up real market data.

## Go live

1. Copy `.env.example` to `.env`. Set `NODE_ENV=production`, a long random `APP_SECRET`, and your public `PUBLIC_URL` (HTTPS).
2. **Twilio**: buy a number and set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM_NUMBER`. In the number's settings, set "A message comes in" to `POST https://<your-domain>/sms/inbound`. Inbound requests are checked against Twilio's signature.
3. **US texting registration (A2P 10DLC or toll-free verification)**: carriers block unregistered business texting. Register your brand and campaign in the Twilio console. The signup page already includes the consent language and STOP/HELP wording they look for.
4. **Real prices**: set `MARKET_DATA=alpaca` with `ALPACA_DATA_KEY` and `ALPACA_DATA_SECRET` from a free Alpaca account.
5. Host it anywhere that runs Node with a persistent disk for the SQLite file (`DB_PATH`). Examples are Fly.io, Render or a small VPS.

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
| `src/app.js` | Web API, Twilio webhook, dev simulator |
| `src/brokers/paper.js` | Simulated brokerage (SQLite) |
| `src/brokers/alpaca.js` | Orders to the user's own Alpaca account |
| `src/market.js` | Quotes: simulated, or Alpaca market data |
| `src/sms.js` | Sending texts through Twilio, and signature checks |
| `src/security.js` | PIN hashing (scrypt), key encryption, sessions |
| `public/` | Landing page, signup and dashboard |
| `test/` | Tests for parsing, trading flows, the web API and webhooks |
