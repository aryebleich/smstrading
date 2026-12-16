# PLAN: Tickerline

A separate website and service for the stock market **by text message and phone call**. It takes over every SMS and phone feature of Brightolio (github.com/aryebleich/Tradingapp), which stays a web app. Nothing is ever pushed to the Brightolio repo.

**Name.** The working name was "TextTrade". The proposed name is **Tickerline**: "the stock market on your phone line", covering both texts and calls. The name lives in one setting (`APP_NAME`), so changing it is one line. Before launch, the owner checks the trademark and the domain (see Owner later).

**Ground rules** (carried over from Brightolio's AGENTS.md and LEGAL_REVIEW.md):
- **No real sending.** Real texts and calls stay off behind the Admin sending switch until the owner turns it on. Development and tests use the mock provider and fixtures.
- **No real charges.** Stripe runs in TEST mode only: the server refuses a live key.
- **Prices come from Admin.** The code holds no prices; a plan that has no price can't be bought.
- **Paper first.** Paper trading is always the default. Real trading goes through the member's own broker, and every order waits for a confirmation reply.
- **No hype.** No promised returns and no dark patterns: no countdowns, fake scarcity, invented reviews or hidden fees.
- **Public repo.** Nothing private is committed: no secrets, server addresses or member data.

---

## 1. Architecture

```
                 +-----------------------------------------------+
 carrier  -----> | webhooks /hooks/<provider>/sms|voice|status    |  signature check first,
 (Twilio,        |   -> dedupe (webhook_events) -> router        |  then 200 at once
 Telnyx,         +-----------------------------------------------+
 Android,                 |                        |
 mock)                    v                        v
                  keywords (STOP/HELP/START/   IVR state machine
                  CANCEL) -> consent ledger    (speech + keypad, en/yi)
                          |
                          v
                  command router -> quotes, charts, watchlists, alerts, portfolio,
                                    paper/real trades (confirm step), AI assistant,
                                    sign-up, plan, referral, secure links
                          |
                          v
 +----------------------------------------------------------------------+
 | OUTBOUND GATE (src/messaging/outbound.js): the only way out          |
 |  1 sending switch (Admin)  2 daily spend cap  3 suppression (STOP)   |
 |  4 consent of the right kind  5 quiet hours in recipient's time zone |
 |  6 content rules (banned phrases, risk line, leveraged-ETF note)     |
 |  7 business sender status   -> provider adapter -> messages row      |
 +----------------------------------------------------------------------+
        ^                     ^                       ^
   scheduler jobs        business API            web (members, admin)
   (alerts, summaries,   (white-label            Express + plain JS pages
    deferred queue)       broadcasts)
```

- **Runtime:** Node 22, Express, SQLite (`node:sqlite`) on the server's disk, no build step. It deploys to the owner's Oracle server through GitHub Actions; that pipeline already exists.
- **Modules** (each with tests):
  - `src/core`: config, db and migrations, settings, audit log, rate limiter, safe logger, crypto
  - `src/compliance`: consent ledger, suppression list, keywords, quiet hours, content rules
  - `src/providers`: one adapter interface, with mock, Twilio, Telnyx and Android SMS Gateway
  - `src/messaging`: outbound gate, inbound router, deferred queue, MMS media
  - `src/members`: sign-up (web and text), profile, PIN, referral codes
  - `src/commands`: the text command language, shared with the phone line
  - `src/market`: quotes, bars, news, earnings (simulated or Alpaca), alerts, summaries, chart PNG
  - `src/trading`: paper broker, Alpaca broker, order confirmation
  - `src/billing`: plans and packs (admin-priced), credits, referrals, Stripe (test only)
  - `src/business`: white-label senders, subscriber lists, broadcasts, API keys, violations
  - `src/voice`: IVR flows, TwiML renderer, Yiddish clips
  - `src/ai`: education-only assistant (off by default, $0 cap)
  - `src/admin`: dashboard, switches, prices, members, consent lookup, businesses, import
  - `src/apply`: secure-link brokerage application (no SSN or ID by SMS)
- **Jobs** (in-process scheduler, one server): price, volume and news alerts every few minutes; the deferred-message queue every minute; morning and evening summaries on market days; purging expired secure links and pending bodies.

## 2. Data model (SQLite, versioned migrations)

| Table | Purpose | Notes |
|---|---|---|
| `users` | members: phone (E.164), email, PIN hash, plan, credits, time zone, language, broker settings, referral code, status | Phone is the identity for texting |
| `consents` | **append-only** ledger: phone, member, kind (`service`, `marketing`, `business:<id>`), granted or revoked, source (web, sms, ivr, import), **exact wording** and its version, IP and user agent (web), time | Never updated or deleted |
| `suppressions` | phone + scope (`all` or `business:<id>`), reason, time | **Kept forever**; checked before every send |
| `messages` | one row per message in or out: member, direction, kind, provider and its id, segments, cost, status, error code, times | **No body is stored** |
| `deferred_messages` | messages held for quiet hours: body **encrypted**, not-before time | Deleted after sending or expiry |
| `webhook_events` | provider event ids, for dedupe | Purged after 7 days |
| `watchlists`, `alerts` | watchlist symbols; alerts with kind price, volume, news or earnings, threshold, last-sent key | |
| `positions`, `orders`, `pending_orders` | paper account and the confirm-by-reply step | |
| `plans`, `packs` | names, features, **price set in Admin** (null = not for sale) | |
| `subscriptions`, `payments` | Stripe (test) customer and subscription status; ledger of payments | |
| `credit_ledger` | credits added and spent (packs, referrals, plan allowance) | |
| `referrals` | referrer, referee, credited time | |
| `businesses`, `business_keys`, `business_subscribers`, `broadcasts` | white-label senders, hashed API keys, their own opted-in lists, broadcast records and check results | |
| `secure_links` | hashed one-time tokens: purpose, member, expiry, used time | |
| `applications` | brokerage application data, **encrypted**, deleted after submit or after 7 days | |
| `voice_clips` | owner-recorded Yiddish clips | |
| `settings` | Admin switches and values (sending, spend cap, provider, quiet hours, AI) | |
| `spend` | per-day provider cost, for the cap | |
| `audit_log` | who did what: ids and codes only, no bodies or secrets | |
| `imports` | Brightolio imports: batch, counts, claim-token hashes | |

## 3. Pricing to test (Admin sets every number)

The code ships with **no prices**. These are starting points for the owner to test in Admin → Prices. They are proposals, not market research.

| Offer | What it includes (proposal) | Price to test |
|---|---|---|
| Free | Quotes, watchlist, 3 price alerts, paper trading by text, about 100 replies a month | $0 |
| Pro | Unlimited quotes, 50 alerts of every kind, charts by MMS, morning and evening summary, AI assistant (fair use), real trading through own broker | $7–$12 / month |
| Elite | Pro plus 200 alerts, phone line with speech, priority alerts, earnings alerts on the whole watchlist | $19–$29 / month |
| Text pack | Pay-per-use replies or alerts for members without a plan | $5 per 500 (to test) |
| Business (white-label) | Own sender name and lists, API, per-message pricing plus a monthly fee | $49–$199 / month + cost-plus per segment |

Every price is shown in full before payment, with what it renews at and how to cancel. Members can cancel by texting STOP or CANCEL, or with one click on the web.

## 4. Revenue model (honest estimates; these are ASSUMPTIONS, not forecasts)

**Cost per text** (assumption, check against the provider's current price list): US A2P SMS costs about $0.004–$0.009 per segment in provider fees plus about $0.002–$0.005 in carrier surcharges. That's roughly **$0.01 per segment all-in**, and MMS costs about 2–3× that. A phone number costs about $1–$2 a month. 10DLC registration has one-time and monthly fees (see Owner later). With the Android gateway, the cost is the phone plan, but it's only suitable for low volume.

**Example, to be replaced by real data:** 1,000 members, of whom 5% pay $9 (50 members, $450 a month). Each free member gets about 60 texts a month and each paid member about 300. Outbound volume is then about 74,000 segments, about **$740 a month in carrier cost**, which is more than the revenue. Conclusions the build has to support:
1. Free usage needs a hard cap. The cap is an Admin setting, and replies past the cap say how to upgrade, with no nagging.
2. Alerts must be batched (one text with three symbols, not three texts), and replies kept to one segment where possible.
3. The **business tier** carries the economics: it's priced cost-plus per segment with a monthly fee, so it can't lose money per message.
4. The **daily spend cap** and **cost per message** on the dashboard exist so the owner sees this every day.

Break-even (illustrative): paid conversion × price ≥ average texts per member × cost per segment. At $0.01 a segment and 60 free texts a month, each free member costs about $0.60 a month.

## 5. Compliance checklist (each item is in code and has a test)

**TCPA / CTIA**
- [ ] Express written consent before any marketing text: a web checkbox with the exact wording, or a texted "YES" to a disclosure. Time, wording, wording version and source are stored in `consents`.
- [ ] Service texts (replies and alerts the member set up) need `service` consent, given at sign-up.
- [ ] STOP, STOPALL, UNSUBSCRIBE, CANCEL, END and QUIT opt out at once, with one confirmation text. The opt-out goes in `suppressions` **forever**, and CANCEL also cancels a paid plan.
- [ ] HELP and INFO reply with the brand, contact and how to opt out. START and UNSTOP re-subscribe, recorded as consent.
- [ ] Quiet hours: nothing outside 8:00–21:00 in the **recipient's** time zone. An unknown time zone uses the strictest US window. A direct reply to the member's own text within minutes is allowed.
- [ ] Every outbound message passes the gate. No code path calls a provider directly (a test checks this).
- [ ] A2P 10DLC brand and campaign registration steps for the owner (OWNER_LATER.md), with toll-free verification as the backup.

**Securities**
- [ ] No promised returns: a banned-phrase list ("guaranteed", "can't lose", "risk-free", "double your money" and others) blocks a message.
- [ ] No tips or pump-style texts: urgency plus a ticker plus buy wording, rockets and "to the moon" are blocked.
- [ ] A risk line on every alert, summary or broadcast that mentions a security.
- [ ] Leveraged and inverse ETFs always carry their risk note.
- [ ] No personalized advice: the AI assistant is education-only, with its output checked, and the white-label terms forbid advice unless the sender is registered (the owner flag is off).

**White-label**
- [ ] Senders accept the terms (stored with version and time) before sending.
- [ ] Content is checked for banned phrases. A message that breaks the rules is blocked and recorded as a violation; 3 violations in 30 days suspend the sender automatically.
- [ ] Senders can only text their own subscribers who opted in to that sender (`business:<id>` consent).

**Security**
- [ ] No SSN or ID photos by SMS. The brokerage application texts a one-time secure link to a web form, and the data is stored encrypted and deleted after it's submitted or after 7 days. (This fixes Brightolio's textapply.js.)
- [ ] Every webhook's provider signature is checked: Twilio HMAC-SHA1, Telnyx Ed25519, Android HMAC-SHA256, Stripe HMAC-SHA256.
- [ ] Message bodies and secrets are never logged. The logger keeps only allowed fields; a test checks it.
- [ ] Rate limits on every route: a global per-IP limit, plus per-member and per-phone limits on sign-up, PINs and sending.
- [ ] Live orders need TWO switches: Admin "Real-money trading" and the owner lock `legal_review_approved` (off by default; changing an owner lock needs the admin password re-typed and is audited).
- [ ] No margin (a live buy must fit in the member's cash) and no leveraged/inverse fund buys unless the owner turns those locks on. Options, crypto and non-US symbols are not accepted at all.
- [ ] Per-member limits in Admin (largest buy, orders per 24 hours) and an order kill switch ("Pause ALL new orders") that also stops orders waiting for YES.
- [ ] PINs, passwords and API keys are stored as hashes, broker keys encrypted (AES-256-GCM), and sessions signed and HttpOnly.

**No dark patterns**
- [ ] No countdowns, fake scarcity, invented reviews or hidden fees; cancel is one click or one text.

## 6. Build order (each step is pushed with tests)

1. This plan, README feature list, Owner later, Android gateway steps.
2. Core: migrations, settings (sending switch **off**, spend cap), audit log, global rate limiting, safe logger, CI on every push.
3. Compliance core and the outbound gate.
4. Provider adapters (mock, Twilio, Telnyx, Android) and the inbound router with signature checks.
5. Members: web and text sign-up with consent; commands; watchlists; alerts; paper trading; Alpaca with confirm; MMS charts; summaries.
6. Billing: admin-priced plans and packs, credits, referrals, Stripe test, cancel anywhere.
7. Admin: dashboard (revenue, members, volume, cost per message, failures, opt-outs), switches, prices, consent lookup.
8. Phone line (IVR) with speech, English and Yiddish.
9. AI assistant (education only).
10. White-label business tier and the business API.
11. Secure-link brokerage application; Brightolio import.

### Roadmap to millions of members (the lead-engineer brief)
- Stage 0, fix the deploy: **done** (install.sh blank-line bug, Dec 15).
- Ground rules: owner legal-review lock, margin and leveraged-fund locks, order kill switch: **done**.
- Stage 1, foundation: daily backups + tested restore + health check that tests the database: **done**.
  Next: PostgreSQL behind the data layer (SQLite stays for dev/tests), a durable job queue, stateless web servers,
  the outbound send queue with throughput limits and failover, metrics and owner alerts.
- Stages 2–6: see the brief; not started beyond what the feature table in README.md lists.

## 7. Moving Brightolio members (nobody texted without their own consent)

Consent given to Brightolio is consent to **Brightolio**. Under TCPA it doesn't carry over to a new brand by itself, so the import never turns on texting:

1. Brightolio exports a **signed** file (HMAC-SHA256 with a shared `IMPORT_SECRET`). Per member, it holds the phone, the consent record (time, wording, source), watchlist and alerts. The format is in `docs/IMPORT_FORMAT.md`; the Brightolio side is designed with prompt 2 in that repo.
2. Tickerline checks the signature and stores each member as **pending**, with their alerts and watchlist but no consent. For each one it makes a one-time **claim link**.
3. Brightolio sends each member their claim link through its own channel, under the consent it already has: "Brightolio's texting is moving to Tickerline. To keep your alerts, open this link."
4. On the link, the member sees the new name, the terms and the consent wording, and taps "Yes, text me". Only then is a `service` consent recorded and their alerts switched on. Texting the new number (START or JOIN) works too.
5. Anyone who never claims is never texted. Pending records are deleted after 90 days. Brightolio opt-outs are imported straight into `suppressions`.
