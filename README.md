# Tickerline

The stock market by text message and phone call. Members get quotes, charts, watchlists, alerts, daily summaries, paper trading, and real trading in their **own** broker account (Alpaca), which they confirm by text with a PIN. The site never holds anyone's money. Everything is information only, not investment advice.

- **Plan:** [PLAN.md](PLAN.md)
- **What the owner still has to do:** [OWNER_LATER.md](OWNER_LATER.md)
- **Android phone as the SMS server:** [docs/ANDROID_GATEWAY.md](docs/ANDROID_GATEWAY.md)
- **Brightolio member file:** [docs/IMPORT_FORMAT.md](docs/IMPORT_FORMAT.md)

## Safe by default

Nothing real goes out until the owner turns it on in **Admin**. Sending is OFF; the AI assistant is off with a $0 cap; the phone line, Yiddish, business tier, marketing, live trading and brokerage applications are all off; Stripe accepts **test** keys only. The default provider is `mock`, which sends nothing.

## Features

| Feature | Status |
|---|---|
| Web sign-up (verify code, PIN, consent checkbox with exact wording saved) | done |
| Sign up / sign in with email + password or Google (phone still proven once for texting) | done (Google needs OWN-16) |
| Admin sign-in with email + password, or Google for the admin email | done (OWN-15) |
| Text sign-up (JOIN, then YES to a disclosure) | done |
| STOP / START / HELP, opt-outs kept forever, quiet hours in the recipient's time zone | done |
| Quotes (up to 5), MMS charts (link on plain-SMS), watchlists | done |
| Alerts: price above/below, % move, volume, news, earnings | done (earnings dates need a data source, OWN-7) |
| Morning and evening summaries | done |
| Paper trading; real trading in the member's own Alpaca account with YES + PIN | done (live accounts also need Admin → Live trading) |
| Per-member limits on buy size and orders per 24 hours (Admin → Switches & limits); clear reply when an Alpaca account isn't approved yet | done (defaults $10,000 and 25) |
| Owner locks: live trading needs the lawyer-approved lock too; no margin, no leveraged-fund buys unless allowed; order kill switch | done (all off/blocked by default) |
| Daily database backups (14 kept, plus one before each schema change), tested restore script, `/healthz` checks the database | done (docs/BACKUP_RESTORE.md) |
| Alerts that fire together are bundled into one text per member; free-plan charts come as a link, paid plans get the picture text | done |
| Risk line on texts naming a security; leveraged-ETF note; banned-phrase and pump checks | done |
| Plans (Free/Pro/Elite) and text packs, priced only in Admin; referral credits; cancel by STOP, CANCEL or one click | done (Stripe test mode) |
| Admin: revenue, members, volume, cost per message, failures, opt-outs, kill switch, daily spend cap, prices, consent lookup, audit | done |
| Provider adapter: mock, Android phone, Telnyx, Twilio (signatures checked on every webhook) | done |
| Phone line with speech and keypad: quotes, watchlist, account, market, trades with PIN, questions | done (needs a voice number, OWN-3) |
| Yiddish on the phone line (owner-recorded clips, English fallback) | done (clips to record, OWN-9) |
| AI assistant by text (`ASK …`) and phone: education only | done (needs a key and a cap, OWN-8) |
| White-label business senders: terms, approval, API keys, own consent lists, auto-suspend on violations | done |
| Business API: subscribers, messages, quotes | done |
| Brokerage application by one-time secure link (never by SMS), encrypted, deleted after 7 days | done (broker partnership, OWN-12) |
| Brightolio move: signed import, claim links, consent only on "Yes, text me" | done (export on the Brightolio side, OWN-11) |

## Text commands

```
PRICE AAPL MSFT     CHART AAPL 3M       WATCH AAPL / WATCHLIST
ALERT AAPL ABOVE 200 / ALERTS / ALERT OFF 1
SUMMARY AM ON       TZ PT               REFER
BUY 5 AAPL / BUY $100 AAPL / SELL ALL AAPL, then YES <PIN>
PORTFOLIO / ORDERS  PIN 1234            ASK what is an ETF?
APPLY               HELP / STOP / START
```

## Run and test

Requires Node 22.13+.

```bash
npm install
npm test           # every push runs this in GitHub Actions
npm start          # http://localhost:3000, with a phone simulator on the home page
```

## Deploy

On every push to `main`, `.github/workflows/deploy.yml` runs the tests and then deploys to **one** Oracle Cloud server. The app runs as its own service with a hard total cap of 1 GB of memory, so the other servers are untouched. Settings are GitHub secrets: the OCI keys and SSH key (set once), plus `ADMIN_PASSWORD`, the SMS provider keys, `STRIPE_SECRET_KEY` (test), `STRIPE_WEBHOOK_SECRET`, `ANTHROPIC_API_KEY`, `IMPORT_SECRET`, `ADMIN_EMAIL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `APP_NAME`. Each deploy copies them to the server.

Webhook URLs: texts `POST /sms/inbound`, delivery receipts `POST /sms/status`, calls `POST /voice/incoming`, Stripe `POST /stripe/webhook`.

## Code map

| Path | What it does |
|---|---|
| `src/messaging/` | Inbound router (STOP/HELP first) and the outbound gate, the only place that sends |
| `src/compliance/` | Consent and opt-out ledgers, keywords, quiet hours, content rules, wording |
| `src/sms/` | Provider adapters |
| `src/commands.js` | Text commands |
| `src/members/` | Sign-up, alerts, summaries, applications, Brightolio import |
| `src/billing/` | Plans, packs, credits, Stripe (test only) |
| `src/voice/` | Phone line |
| `src/assistant/` | AI assistant |
| `src/business/` | White-label business tier and API |
| `src/admin/` | Admin API and dashboard metrics |
| `deploy/`, `.github/workflows/` | Oracle deploy |
