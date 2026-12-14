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

## Deploy (GitHub Actions to your Oracle Cloud server)

`.github/workflows/deploy.yml` runs the tests on every pull request and push. On every push to `main`, if the tests pass, it copies the code to **one** Oracle server over SSH and runs `deploy/oracle/install.sh` there. It contacts no other server.

### What it does on that server (and what it leaves alone)

- Installs Node.js privately in `/opt/smstrading/node`. Any Node your other apps use is untouched.
- Runs the app as its own `smstrading` user, as a systemd service. Everything it runs (the app and its HTTPS server) shares a **hard total cap of 1 GB of memory** and one CPU core, with the app alone capped at 512 MB and half a core. It can't starve your other apps.
- Creates **nothing new in your Oracle account**: no new instance, disk or IP address, so it doesn't count toward your Always Free totals. It uses about 300 MB of the server's existing disk.
- **Stops instead of clashing** if the app port (default 3000) is already used. To fix that, set the GitHub variable `APP_PORT` to a free port.
- HTTPS: if nothing else uses ports 80/443, it installs its own private Caddy (`smstrading-caddy`) that gets a free certificate automatically, and opens 80/443 in the server's firewall. If another web server already uses 80/443, it doesn't touch it or the firewall. Instead, it prints a snippet to add to that web server.
- Keeps the last 5 versions. If a new version fails its health check, it rolls back automatically.
- The database is in `/opt/smstrading/data` and is kept across deploys.

### Pick which server

Use the server with the most free memory that doesn't already run a website. The app and its HTTPS server together are capped at 1 GB of memory. If another website already uses ports 80/443 on that server, the deploy leaves it alone and doesn't set up HTTPS.

### One-time setup (browser only, no terminal)

The deploy uses two keys, both stored as GitHub secrets:
- an **Oracle API key**, so it can find the server's IP and open ports 80/443 for that server by itself
- the server's **SSH key** (the `.key` file you already have), so it can install the app on it

**A. Create the Oracle API key** (Oracle console)
1. Click your profile icon (top right) > **My profile** (called **User settings** on older consoles).
2. Under **Resources** (or the **Tokens and keys** tab), open **API keys** > **Add API key**.
3. Choose **Generate API key pair**, click **Download private key** (a `.pem` file), then **Add**.
4. A **Configuration file preview** appears. Keep it open: it shows `user`, `fingerprint`, `tenancy` and `region`.

**B. Copy the server's ID**: go to ☰ > Compute > Instances, click your server, and click **Copy** next to **OCID**.

**C. Add the secrets in GitHub**: go to **Settings > Secrets and variables > Actions > New repository secret**, once for each:

| Secret | Value |
|---|---|
| `OCI_CLI_USER` | `user=` from the preview (`ocid1.user…`) |
| `OCI_CLI_TENANCY` | `tenancy=` from the preview (`ocid1.tenancy…`) |
| `OCI_CLI_FINGERPRINT` | `fingerprint=` from the preview |
| `OCI_CLI_REGION` | `region=` from the preview, e.g. `us-ashburn-1` |
| `OCI_CLI_KEY_CONTENT` | the whole `.pem` file from step A, opened in Notepad, including the BEGIN and END lines |
| `OCI_INSTANCE_ID` | the instance OCID from step B |
| `ORACLE_SSH_KEY` | the whole `ssh-key-….key` file you use to log into that server, including the BEGIN and END lines |

**D. Go to Actions > Test and deploy > Run workflow.** The run summary shows your site's address, e.g. `https://129-146-12-34.sslip.io`.

What the API key changes in your Oracle account: it creates one network security group named `smstrading-web` (ports 80 and 443) and attaches it **only to this instance**. It doesn't change shared security lists or any other server, and it creates no new instance, disk or IP address.

Without an API key, you can do it by hand instead. Open ports 80/443 in the instance subnet's Security List, and set `ORACLE_HOST` (the IP) instead of the `OCI_*` secrets.

Optional variables (**Variables** tab): `APP_DOMAIN` (your own domain, pointed at the server), `APP_PORT` (if 3000 is taken), `ORACLE_USER` (if the login user isn't `ubuntu` or `opc`).

### App settings (also in GitHub)

Add these as **secrets**, then run the workflow again. Every deploy copies them to the server. Leave one out to keep the value already there.

| Secret | Example |
|---|---|
| `SMS_PROVIDER` | `android` (or `telnyx`; `console` = no real texts) |
| `SMS_NUMBER` | `+15551234567` (the number users text) |
| `ANDROID_SMS_USERNAME`, `ANDROID_SMS_PASSWORD` | from the app's **Cloud Server** screen |
| `ANDROID_SMS_SIGNING_KEY` | the signing key you set in the app's webhook settings |
| `TELNYX_API_KEY`, `TELNYX_FROM_NUMBER`, `TELNYX_MESSAGING_PROFILE_ID`, `TELNYX_PUBLIC_KEY` | if you use Telnyx |
| `MARKET_DATA`, `ALPACA_DATA_KEY`, `ALPACA_DATA_SECRET` | `alpaca` plus keys, for real prices |
| `APP_NAME` | the name shown on the site |

With `SMS_PROVIDER=android`, each deploy also registers the server with the phone app for incoming texts, so there's nothing to run by hand. Values can't contain spaces, quotes, `$` or backslashes.

If you ever do log into the server, `smstrading status`, `smstrading logs` and `smstrading config` are there too. Back up `/opt/smstrading/data` once you have real users.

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
| `.github/workflows/deploy.yml`, `deploy/oracle/` | Test and deploy pipeline: `oci-prepare.sh` (Oracle API: IP and ports), `install.sh` (on the server) |
| `public/` | Landing page, signup and dashboard |
| `test/` | Tests for parsing, trading flows, the web API and webhooks |
