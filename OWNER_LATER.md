# Owner later

Things only the owner can do. None of them blocks the build: everything runs with the mock provider, simulated prices and Stripe test mode until these are done.

| # | What | Why | Status |
|---|---|---|---|
| OWN-1 | Check the name **Tickerline**: USPTO trademark search, and buy the domain | Avoid a name conflict before marketing | open |
| OWN-2 | Point the domain's DNS (an A record) at the Oracle server, then set the GitHub variable `APP_DOMAIN` | A real domain instead of `*.sslip.io` | open |
| OWN-3 | Buy a phone number (Telnyx or Twilio), or connect an Android phone (docs/ANDROID_GATEWAY.md) for testing only (see "Before you file" under OWN-4) | A number to text and call | open |
| OWN-4 | **A2P 10DLC registration** (below), or toll-free verification as the backup | US carriers block unregistered business texting | open |
| OWN-5 | Stripe: create the account, add the **test** keys as secrets, then set prices in Admin → Prices. Going live later is a separate decision (it needs a code change: the server refuses live keys) | Taking payments | open |
| OWN-6 | Turn on **Sending** in Admin when the number and registration are ready | Real texts and calls | open |
| OWN-7 | Market data: an Alpaca account's data keys (`ALPACA_DATA_KEY`, `ALPACA_DATA_SECRET`); optionally an earnings-calendar key | Real prices, news, earnings dates | open |
| OWN-8 | AI assistant: an Anthropic API key and a monthly cap above $0 in Admin | The assistant is off and capped at $0 until then | open |
| OWN-9 | Record the Yiddish phone-line clips in Admin → Phone line | Yiddish callers otherwise hear English for missing pieces | open |
| OWN-10 | Legal review: terms, privacy policy, consent wording, the white-label terms, and whether any feature needs registration (adviser or broker-dealer) | Securities and texting rules | open |
| OWN-11 | Brightolio: build the export (prompt 2 in that repo) and set the same `IMPORT_SECRET` on both sides | Moving members safely | open |
| OWN-12 | Alpaca Broker API partnership, if brokerage accounts are to be opened from Tickerline | The secure application form stays in sandbox until then | open |
| OWN-13 | Set the `ADMIN_PASSWORD` secret (long and random) | The Admin page is switched off without it | open |
| OWN-14 | Webhook URLs in the provider consoles: texts `https://YOUR-DOMAIN/sms/inbound`, delivery receipts `/sms/status`, voice `/voice/incoming` (Twilio: "A call comes in"; Telnyx: TeXML app). Stripe: `/stripe/webhook`, events checkout.session.completed, invoice.paid, customer.subscription.updated, customer.subscription.deleted | Inbound texts, receipts, calls and payments | open |
| OWN-15 | Admin sign-in: secrets `ADMIN_EMAIL` and `ADMIN_PASSWORD` | Admin then asks for email + password (or Google for that email) | open |
| OWN-16 | Google sign-in (steps below): secrets `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | "Continue with Google" appears only once these are set | open |
| OWN-17 | Email provider for verification and password-reset emails | Until then, a member who forgets their password logs in with phone + PIN | open |
| OWN-18 | **Only after the lawyer approves live trading (OWN-10):** Admin → Switches & limits → "Owner lock: lawyer approved live trading", then type the admin password. Live orders need this AND "Real-money trading". Margin and leveraged-fund buying are separate owner locks; leave them off unless the lawyer approves those too | Real-money orders stay blocked until both are on | open |
| OWN-19 | Off-server backup copy: the server keeps 14 daily database backups in `/opt/smstrading/data/backups` (and one before each schema change). For a copy that survives losing the server, add an Oracle Object Storage bucket and tell Claude to add the upload. Restore steps: docs/BACKUP_RESTORE.md | A lost disk would otherwise lose the backups too | open |
| OWN-20 | Options, crypto, margin and non-US markets stay blocked. Options, crypto and non-US symbols can't be parsed at all; margin is an owner lock. Ask Claude to build any of them only after the lawyer approves it | Securities rules | open |

## OWN-4: A2P 10DLC registration (exact steps)

Carriers (AT&T, T-Mobile, Verizon) require every business that texts from a normal 10-digit number to register a **brand** (who you are) and a **campaign** (what you send). Registration goes through your provider's console. The steps are the same on Telnyx and Twilio, and the fields are the same. Fees are charged by the provider and carriers: one-time brand vetting, a campaign fee, and a small monthly fee. Check the current amounts on the provider's pricing page.

**Before you start, have ready:**
- The legal business name exactly as on your EIN letter, the **EIN**, the business address, a website, and a support email and phone. Without an EIN, a "Sole proprietor" brand is possible, but it has low limits.
- The site live with a **Privacy Policy** and **Terms** page (`/privacy`, `/terms`). The privacy policy must say that phone numbers and consent are not shared with third parties for marketing.
- The sign-up page live, showing the consent checkbox and wording. Carriers check this.

**1. Register the brand**
- Telnyx: **Messaging → 10DLC → Brands → Create Brand**. Twilio: **Messaging → Regulatory Compliance → A2P 10DLC → Register**.
- Entity type "Private for-profit" (or Sole proprietor). Enter the legal name, EIN, address, website, vertical "Financial", and contact.
- Submit and wait for "Verified". This often takes minutes, sometimes days.

**2. Register the campaign**
- Use case: **Mixed** (account notifications plus customer care), or **Account Notification** if you won't send marketing. Add **Marketing** only if you will send promotional texts, and only to people with marketing consent.
- Description: "Members sign up on our website or by texting our number to get stock quotes, price alerts they set, account notices and replies to their own commands. Information only, not investment advice."
- **Sample messages** (2–5), for example:
  - `AAPL $232.71 (+0.8% today). Info only, not advice. Reply STOP to opt out.`
  - `Alert: MSFT crossed $450. Info only, not advice. Investing involves risk. Reply STOP to opt out.`
  - `Tickerline: confirm BUY 2 KO (paper) at about $62.10? Reply YES and your PIN.`
- **How users opt in:** "Users check an unchecked box on https://YOUR-DOMAIN/ that reads: [paste the consent wording from the sign-up page], or text JOIN to our number and reply YES to a disclosure. Consent is recorded with time and wording."
- Opt-out keywords: STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT. Opt-out message: "You're unsubscribed from Tickerline and won't get more texts. Reply START to resubscribe."
- Help keywords: HELP, INFO. Help message: "Tickerline: stock info by text. Help: YOUR-SUPPORT-EMAIL. Msg & data rates may apply. Reply STOP to opt out."
- Check the boxes for: embedded links (yes, secure links), age-gated (no), direct lending (no), number pooling (no).
- Submit. Campaign review takes days to a few weeks.

**3. Attach the number**
- Assign your phone number to the campaign: on Telnyx through the Messaging Profile, on Twilio through the Messaging Service.

**Before you file: two limits to know**
- **The Android phone gateway is for testing only.** Real member texts sent from an ordinary phone SIM look like unregistered business texting to carriers and tend to get filtered. Use it with test numbers; before real members, move to a Telnyx or Twilio number registered here.
- **White-label businesses need their own registration.** When a business tier customer sends under its own name, to its own subscriber list, or broadcasts through the API, carriers treat those texts as coming from that business. Each such business generally needs its own 10DLC brand under its own EIN (and its own campaign); it can't send under Tickerline's campaign. Keep the business tier switched off (Admin, "White-label business tier") until you've decided how each business will register. Your own Tickerline registration (steps 1 to 3 above) covers only Tickerline's own texts.

**Backup: toll-free verification.** Buy a toll-free number. Then go to Telnyx **Messaging → Toll-free verification** (Twilio: **Regulatory Compliance → Toll-Free Verification**) and submit the same business details, use case, sample messages, opt-in description (with a screenshot of the sign-up page) and expected monthly volume. Until it's verified, toll-free texting is heavily limited.


## OWN-16: Google sign-in (exact steps)

1. Go to **console.cloud.google.com**, sign in, and create a project (top bar → **New project**, name it Tickerline).
2. **APIs & Services → OAuth consent screen** (called **Google Auth Platform → Branding** on newer consoles): choose **External**, enter the app name Tickerline and your support email, and add the authorized domain (e.g. `sslip.io` while you use the IP address, or your own domain). Save, then under **Audience** click **Publish app**.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID** (newer consoles: **Clients → Create client**). Application type **Web application**.
4. Under **Authorized redirect URIs** add exactly: `https://167-234-222-187.sslip.io/auth/google/callback` (use your own domain instead if you set `APP_DOMAIN`). Click **Create**.
5. Copy the **Client ID** and **Client secret** into GitHub secrets `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then run the deploy workflow.
