// Privacy policy and terms pages (/privacy, /terms). Carriers check these before approving 10DLC texting.
// DRAFTS: the owner must have them reviewed by a lawyer (OWNER_LATER.md, OWN-10).
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function page(title, appName, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(appName)}</title><link rel="stylesheet" href="/styles.css"></head>
<body><header class="nav"><a class="brand" href="/">${esc(appName)}</a></header>
<main class="container"><section class="card">${body}</section></main></body></html>`;
}

export function privacyPage({ appName, support, updated }) {
  const a = esc(appName); const s = esc(support || 'the support contact on our home page');
  return page('Privacy policy', appName, `
<h1>Privacy policy</h1><p class="muted">Last updated ${esc(updated)}</p>
<h2>What we collect</h2>
<p>Your phone number; your PIN (stored only as a one-way hash); your consent to texts, with the exact wording, time and, on the web, your IP address; your watchlist, alerts, settings and time zone; your plan and payment status (card details are handled by Stripe, never by us); and the date, type and delivery status of each text or call. We do <strong>not</strong> keep the content of your texts or recordings of your calls.</p>
<p>If you connect your own brokerage account, your broker API keys are stored encrypted. If you apply for a brokerage account through our secure form, your answers are encrypted, used only to open that account, and deleted from our systems within 7 days. We never ask for a Social Security number, ID or account number by text.</p>
<h2>How we use it</h2>
<p>To run the service you asked for: replies to your commands, the alerts and summaries you set, account notices, billing, and keeping the service safe (for example, rate limits and fraud checks). If you ask the assistant a question, the question is sent to our AI provider to produce an answer; it is not stored by us.</p>
<h2>Sharing</h2>
<p><strong>We do not sell, rent or share your phone number or your text-message consent with third parties or affiliates for their marketing.</strong> We share data only with service providers that run the service for us (our texting and calling carrier, market-data provider, payment processor Stripe, hosting, and the AI provider for questions you ask), with your broker when you place orders or apply for an account, or when the law requires it.</p>
<h2>Texts</h2>
<p>Reply STOP to any text to stop all texts, HELP for help. Message and data rates may apply. Message frequency varies with the alerts and summaries you set. Opt-outs are kept permanently so we never text you again by mistake.</p>
<h2>Keeping and deleting data</h2>
<p>Consent and opt-out records are kept as long as the law requires. You can ask us to delete your account and other data at any time: ${s}.</p>
<h2>Contact</h2><p>${a}: ${s}.</p>`);
}

export function termsPage({ appName, support, updated }) {
  const a = esc(appName); const s = esc(support || 'the support contact on our home page');
  return page('Terms', appName, `
<h1>Terms of service</h1><p class="muted">Last updated ${esc(updated)}</p>
<h2>What ${a} is</h2>
<p>${a} is software that sends you market information by text and phone and passes orders you confirm to the brokerage account you choose. ${a} is not a broker-dealer or investment adviser, does not hold your money, and does not give investment advice or recommend securities. All information is for information and education only. Investing involves risk, including loss of the money you invest. Leveraged and inverse funds can lose value quickly. Paper-trading results are simulated.</p>
<h2>Texts and calls</h2>
<p>By signing up you agree to receive recurring automated texts from ${a}: replies to your commands, the alerts and summaries you set, and account notices. Consent is not a condition of purchase. Message frequency varies. Message and data rates may apply. Reply <strong>STOP</strong> to cancel, <strong>HELP</strong> for help. Carriers are not liable for delayed or undelivered messages.</p>
<h2>Trades</h2>
<p>A trade is placed only after you confirm it by replying YES with your PIN. Keep your PIN secret. Quotes may be delayed. Orders are executed by your broker under its own terms; we are not responsible for your broker's executions, outages or decisions.</p>
<h2>Plans and payments</h2>
<p>Prices are shown before you pay. Paid plans renew monthly until you cancel. Cancel any time by texting CANCEL or with one click on your account page; your plan stays active until the end of the paid period. Text packs do not expire while your account is open.</p>
<h2>Acceptable use</h2>
<p>Don't misuse the service, try to break it, or use it to send spam or misleading content. Business senders must also follow the business sender terms.</p>
<h2>Limits</h2>
<p>The service is provided as is. To the extent the law allows, ${a} is not liable for trading losses or indirect damages. We may change these terms; we will tell you about important changes before they apply.</p>
<h2>Contact</h2><p>${s}.</p>`);
}
