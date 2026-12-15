const $ = (s) => document.querySelector(s);
const money = (n) => (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: res.status });
  return data;
}

function showPanel(name) {
  document.querySelectorAll('#auth [data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== name));
  document.querySelectorAll('[data-tab]').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $('#auth-error').textContent = '';
}
document.querySelectorAll('[data-tab]').forEach((t) => t.addEventListener('click', () => showPanel(t.dataset.tab)));

const formData = (form) => Object.fromEntries(new FormData(form));
let pendingPhone = null;

$('#signup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const d = formData(e.target);
    const r = await api('/api/signup', { ...d, consent: Boolean(d.consent), marketing: Boolean(d.marketing),
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone, ref: new URLSearchParams(location.search).get('ref') || undefined });
    pendingPhone = r.phone;
    $('#verify-phone').textContent = r.phone;
    $('#sim-from').value = r.phone;
    showPanel('verify');
    refreshSim();
  } catch (err) { $('#auth-error').textContent = err.message; }
});

$('#verify-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('/api/verify', { phone: pendingPhone, code: formData(e.target).code }); loadDashboard(); }
  catch (err) { $('#auth-error').textContent = err.message; }
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { const d = formData(e.target); await api('/api/login', d); $('#sim-from').value ||= d.phone; loadDashboard(); }
  catch (err) { $('#auth-error').textContent = err.message; }
});

// Email + password, or Google. The phone is still needed (once) to get texts and trade.
async function afterAccount(r) {
  if (r.linked) return loadDashboard();
  await showAccountNote();
}
async function showAccountNote() {
  let acc;
  try { acc = await api('/api/account'); } catch { return false; }
  if (acc.linked) return false;
  document.querySelectorAll('[data-noaccount]').forEach((el) => { el.hidden = true; });
  $('#account-note').hidden = false;
  $('#account-note').textContent = `Signed in as ${acc.email}. Add your mobile number to finish: we text you a code once. Already a member? Use "Log in" with your phone and PIN to connect it.`;
  showPanel('signup');
  return true;
}
$('#email-signup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await afterAccount(await api('/api/account/signup', formData(e.target))); } catch (err) { $('#auth-error').textContent = err.message; }
});
$('#email-login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await afterAccount(await api('/api/account/login', formData(e.target))); } catch (err) { $('#auth-error').textContent = err.message; }
});

$('#logout').addEventListener('click', async () => {
  await api('/api/logout', {});
  $('#dashboard').hidden = true; $('#auth').hidden = false; $('#nav-account').textContent = 'Log in';
  document.querySelectorAll('[data-noaccount]').forEach((el) => { el.hidden = false; });
  $('#account-note').hidden = true;
  showPanel('login');
});

$('#broker-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#broker-error').textContent = '';
  const d = formData(e.target);
  if (d.live && !confirm('Live keys place REAL orders with REAL money. Continue?')) return;
  try { await api('/api/broker', { broker: 'alpaca', key: d.key, secret: d.secret, live: Boolean(d.live) }); e.target.reset(); loadDashboard(); }
  catch (err) { $('#broker-error').textContent = err.message; }
});
$('#use-paper').addEventListener('click', async () => { await api('/api/broker', { broker: 'paper' }); loadDashboard(); });

async function loadDashboard() { // returns false when not signed in
  let me;
  try { me = await api('/api/me'); } catch { return false; }
  $('#auth').hidden = true; $('#dashboard').hidden = false; $('#nav-account').textContent = 'My account';
  $('#dash-sub').textContent = `Signed in as ${me.phone}. Text HELP to ${window.smsNumber || 'our number'} to trade.`;
  $('#broker').textContent = me.broker === 'paper' ? 'Paper' : me.alpacaLive ? 'Alpaca (live)' : 'Alpaca (paper)';
  $('#account-error').textContent = me.accountError || '';
  const a = me.account;
  $('#equity').textContent = a ? money(a.equity) : '–';
  $('#cash').textContent = a ? money(a.cash) : '–';
  $('#positions').innerHTML = a && a.positions.length
    ? a.positions.map((p) => `<tr><td>${esc(p.symbol)}</td><td>${+p.qty.toFixed(6)}</td><td>${money(p.price)}</td><td>${money(p.value)}</td><td class="${p.pl >= 0 ? 'up' : 'down'}">${p.pl >= 0 ? '+' : ''}${money(p.pl)}</td></tr>`).join('')
    : '<tr><td colspan="5" class="muted">No positions yet. Text BUY 1 AAPL to get started.</td></tr>';
  $('#orders').innerHTML = me.orders.length
    ? me.orders.map((o) => `<tr><td>${new Date(o.created_at).toLocaleString()}</td><td>${esc(o.side.toUpperCase())}</td><td>${esc(o.symbol)}</td><td>${o.qty != null ? +o.qty.toFixed(6) : '–'}</td><td>${o.price ? money(o.price) : '–'}</td><td>${esc(o.status)}</td></tr>`).join('')
    : '<tr><td colspan="6" class="muted">No orders yet.</td></tr>';
  $('#watchlist').innerHTML = me.watchlist.length
    ? me.watchlist.map((s) => `<li>${esc(s)} <button class="link" data-unwatch="${esc(s)}" aria-label="Remove ${esc(s)}">×</button></li>`).join('')
    : '<li class="muted">Empty. Add a ticker below or text WATCH AAPL.</li>';
  $('#alerts').innerHTML = me.alerts.length
    ? me.alerts.map((a) => `<li>${esc(a.text)} <button class="link" data-alert="${a.id}">Remove</button></li>`).join('')
    : '<li class="muted">No alerts yet.</li>';
  $('#pref-am').checked = me.prefs.summaryAm;
  $('#pref-pm').checked = me.prefs.summaryPm;
  loadBilling().catch(() => {});
  $('#referral').textContent = me.referralCode ? `Invite friends: ${location.origin}/?ref=${me.referralCode} (or they text JOIN ${me.referralCode}).` : '';
  return true;
}

async function loadPlans() {
  const d = await api('/api/plans');
  const loggedIn = !$('#dashboard').hidden;
  const card = (item, kind) => `<div class="card price"><h3>${esc(item.name)}</h3>
      <div class="amt">${item.priceCents === 0 ? 'Free' : esc(item.price)}${kind === 'plan' && item.priceCents ? '<span>/mo</span>' : ''}</div>
      ${kind === 'plan' ? `<p>${item.monthlyTexts} texts a month, ${item.alerts} alerts, ${item.watchlist} on your watchlist${item.aiQuestions ? `, ${item.aiQuestions} learning questions` : ''}${item.phoneLine ? ', phone line' : ''}.</p>` : ''}
      <p class="muted small">${esc(item.terms)}</p>
      ${item.priceCents ? `<button class="btn" data-buy="${kind}:${esc(item.code)}:${item.priceCents}" ${d.paymentsReady ? '' : 'disabled'}>${kind === 'plan' ? `Subscribe for ${esc(item.price)}/month` : `Buy for ${esc(item.price)}`}</button>` : ''}
    </div>`;
  $('#plans').innerHTML = d.plans.map((p) => card(p, 'plan')).join('');
  $('#packs').innerHTML = d.packs.map((p) => card(p, 'pack')).join('');
  $('#packs-wrap').hidden = !d.packs.length;
  if (!d.paymentsReady) $('#pricing-note').textContent += ' (Payments are not switched on yet.)';
  else $('#pricing-note').textContent += ' Test mode: no real card is charged.';
}
$('#pricing').addEventListener('click', async (e) => {
  const b = e.target.dataset.buy;
  if (!b) return;
  const [kind, code, cents] = b.split(':');
  try {
    const r = await api('/api/billing/checkout', { kind, code, confirmPriceCents: Number(cents) });
    location.href = r.url;
  } catch (err) {
    if (err.status === 401) { location.hash = '#account'; return; }
    alert(err.message);
    loadPlans();
  }
});

async function loadBilling() {
  const b = await api('/api/billing');
  const sub = b.subscription;
  let text = `${b.plan.name} plan: ${b.usedThisMonth} of ${b.plan.monthlyTexts} texts used this month.`;
  if (b.credits) text += ` ${b.credits} extra texts left.`;
  if (sub?.cancelAtPeriodEnd) text += ` Cancelled; it stays on until ${new Date(sub.renewsOn).toLocaleDateString()}.`;
  else if (sub && sub.status === 'active') text += ` Renews ${sub.renewsOn ? new Date(sub.renewsOn).toLocaleDateString() : 'monthly'} at ${money(sub.priceCents / 100)}.`;
  $('#billing-summary').textContent = text;
  $('#cancel-plan').hidden = !(sub && sub.status === 'active' && !sub.cancelAtPeriodEnd);
}
$('#cancel-plan').addEventListener('click', async () => {
  try { $('#billing-msg').textContent = (await api('/api/billing/cancel', {})).message; } catch (err) { $('#billing-msg').textContent = err.message; }
  loadBilling();
});

async function tool(fn) {
  $('#tools-error').textContent = '';
  try { await fn(); loadDashboard(); } catch (err) { $('#tools-error').textContent = err.message; }
}
$('#watch-form').addEventListener('submit', (e) => { e.preventDefault(); tool(async () => { await api('/api/watchlist', formData(e.target)); e.target.reset(); }); });
$('#alert-form').addEventListener('submit', (e) => { e.preventDefault(); tool(async () => { await api('/api/alerts', formData(e.target)); e.target.reset(); }); });
$('#watchlist').addEventListener('click', (e) => { const s = e.target.dataset.unwatch; if (s) tool(() => api('/api/watchlist', { symbol: s, remove: true })); });
$('#alerts').addEventListener('click', (e) => { const id = e.target.dataset.alert; if (id) tool(() => api('/api/alerts', { removeId: id })); });
$('#pref-am').addEventListener('change', (e) => tool(() => api('/api/prefs', { summaryAm: e.target.checked })));
$('#pref-pm').addEventListener('change', (e) => tool(() => api('/api/prefs', { summaryPm: e.target.checked })));

// ---- Dev phone simulator
const seen = new Set();
function bubble(text, who) {
  const div = document.createElement('div');
  div.className = `bubble ${who}`;
  div.textContent = text;
  $('#sim-log').append(div);
  $('#sim-log').scrollTop = 1e9;
}
async function refreshSim() {
  if ($('#simulator').hidden) return;
  const msgs = await api('/api/dev/outbox?phone=' + encodeURIComponent($('#sim-from').value));
  for (const m of msgs) {
    const k = m.at + m.body;
    if (!seen.has(k)) { seen.add(k); bubble(m.body, 'them'); }
  }
}
$('#sim-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = $('#sim-body').value.trim();
  const from = $('#sim-from').value.trim();
  if (!body || !from) return;
  $('#sim-body').value = '';
  bubble(body, 'me');
  const r = await api('/api/dev/sms', { from, body });
  if (r.reply) bubble(r.reply, 'them');
  if (/^(y|yes|confirm)\b/i.test(body)) loadDashboard();
});

(async () => {
  const cfg = await api('/api/config');
  document.querySelectorAll('[data-app-name]').forEach((el) => (el.textContent = cfg.appName));
  document.title = `${cfg.appName}: the stock market by text`;
  loadPlans();
  window.smsNumber = cfg.smsNumber;
  // Show the exact consent wording the server records when the member agrees.
  document.querySelectorAll('[data-consent]').forEach((el) => { if (cfg.consent?.[el.dataset.consent]) el.textContent = cfg.consent[el.dataset.consent]; });
  if (cfg.dev && !cfg.smsLive) { $('#simulator').hidden = false; setInterval(refreshSim, 2000); }
  document.querySelectorAll('[data-google]').forEach((el) => { el.hidden = !cfg.google; });
  const signinError = new URLSearchParams(location.search).get('signin_error');
  if (signinError) { $('#auth-error').textContent = signinError; history.replaceState(null, '', location.pathname + location.hash); }
  if ((await loadDashboard()) === false) await showAccountNote();
})();
