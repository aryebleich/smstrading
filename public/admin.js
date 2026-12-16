const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const usd = (n) => (n == null ? '–' : `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`);
const cents = (c) => (c == null ? '' : (c / 100).toFixed(2));

async function api(path, body) {
  const res = await fetch(`/admin/api${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin': '1' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: res.status });
  return data;
}
const run = async (fn) => { $('#err').textContent = ''; try { await fn(); } catch (e) { $('#err').textContent = e.message; } };

async function start() {
  try {
    await loadDash();
    $('#login').hidden = true; $('#app').hidden = false;
  } catch (e) {
    $('#login').hidden = false;
    $('#login-error').textContent = e.status === 503 ? e.message : (new URLSearchParams(location.search).get('signin_error') || '');
    try {
      const o = await api('/login-options');
      $('#admin-email-row').hidden = !o.email;
      $('#login').email.required = o.email;
      $('#admin-google').hidden = !o.google;
    } catch { /* admin switched off */ }
  }
}

$('#login').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('/login', { email: e.target.email.value, password: e.target.password.value }); e.target.reset(); start(); }
  catch (err) { $('#login-error').textContent = err.message; }
});
$('#logout').addEventListener('click', async () => { await api('/logout', {}); location.reload(); });

$('#tabs').addEventListener('click', (e) => {
  const tab = e.target.dataset.tab;
  if (!tab) return;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b === e.target));
  document.querySelectorAll('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== tab));
  run({ dash: loadDash, settings: loadSettings, prices: loadPrices, members: () => loadMembers(''), audit: loadAudit, businesses: loadBusinesses, phone: loadClips, move: loadMove, consent: async () => {} }[tab]);
});

async function loadDash() {
  const d = await api('/dashboard');
  const on = d.sending.enabled;
  $('#sending-bar').className = `bar ${on ? 'on' : 'off'}`;
  $('#sending-text').textContent = on
    ? `Sending is ON (${d.sending.provider}${d.sending.live ? '' : ', mock: nothing real is sent'})`
    : `Sending is OFF. No real texts or calls go out. Provider: ${d.sending.provider}`;
  $('#sending-on').hidden = on;
  $('#spend-text').textContent = `Spend today ${usd(d.spend.todayUsd)} of ${usd(d.spend.capUsd)} cap`;
  const m = (v, l) => `<div class="metric"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`;
  $('#metrics').innerHTML = [
    m(usd(d.revenue.thisMonthCents / 100), 'Revenue this month'),
    m(usd(d.revenue.mrrCents / 100), 'Monthly recurring'),
    m(d.members.total, `Members (+${d.members.new30d} in 30 days)`),
    m(d.revenue.activeSubscriptions, 'Paid plans'),
    m(d.messages.today.outbound, `Texts sent today (${d.messages.today.inbound} received)`),
    m(d.messages.costPerMessageUsd == null ? '–' : usd(d.messages.costPerMessageUsd), 'Cost per message (30 days)'),
    m(`${d.failures.count30d} (${d.failures.rate30d}%)`, 'Delivery failures (30 days)'),
    m(`${d.optouts.last30d}`, `Opt-outs 30 days (${d.optouts.currentlyOptedOut} opted out now)`),
    m(`${usd(d.ai.spentUsd)} / ${usd(d.ai.capUsd)}`, `AI ${d.ai.enabled ? 'on' : 'off'}: ${d.ai.questions} questions this month`),
    m(d.backups.lastAt ? new Date(d.backups.lastAt).toLocaleString() : 'none yet', `Last database backup (${d.backups.count} kept)`),
    m(d.trading.ordersPaused ? 'PAUSED' : d.trading.live ? 'Live + paper' : 'Paper only', 'Orders'),
  ].join('');
  $('#details').textContent = JSON.stringify({ payments: d.payments, members: d.members, messages: d.messages, failures: d.failures, spend: d.spend }, null, 2);
}
$('#sending-on').addEventListener('click', () => run(async () => {
  if (!confirm('Turn on real sending? Texts will go to people who agreed to get them.')) return;
  await api('/settings', { key: 'sending_enabled', value: true });
  loadDash();
}));
$('#kill').addEventListener('click', () => run(async () => { await api('/kill', {}); loadDash(); }));

async function loadSettings() {
  const rows = await api('/settings');
  $('#settings').innerHTML = rows.map((s) => `<tr><td>${esc(s.label)}</td><td>${
    s.type === 'boolean'
      ? `<label class="check"><input type="checkbox" data-key="${s.key}" ${s.owner ? 'data-owner="1"' : ''} ${s.value ? 'checked' : ''}> <span>${s.value ? 'On' : 'Off'}</span></label>`
      : `<input class="s" data-key="${s.key}" data-type="${s.type}" value="${esc(s.value)}"> <button class="btn btn-small" data-save="${s.key}">Save</button>`
  }</td></tr>`).join('');
}
$('#settings').addEventListener('change', (e) => {
  if (e.target.type !== 'checkbox') return;
  const body = { key: e.target.dataset.key, value: e.target.checked };
  if (e.target.dataset.owner) {
    const pw = prompt('Owner lock. Type the admin password to change it:');
    if (!pw) { loadSettings(); return; }
    body.ownerPassword = pw;
  }
  run(async () => { try { await api('/settings', body); } finally { loadSettings(); loadDash(); } });
});
$('#settings').addEventListener('click', (e) => {
  const key = e.target.dataset.save;
  if (!key) return;
  const input = document.querySelector(`input[data-key="${key}"]`);
  run(async () => { await api('/settings', { key, value: input.dataset.type === 'number' ? Number(input.value) : input.value }); loadSettings(); });
});

const toCents = (v) => (String(v).trim() === '' ? null : Math.round(Number(v) * 100));
async function loadPrices() {
  const { plans, packs } = await api('/prices');
  $('#plans').innerHTML = '<tr><th>Plan</th><th>Price $/mo</th><th>Texts/mo</th><th>Alerts</th><th>Watchlist</th><th>AI questions</th><th>Phone line</th><th>On sale</th><th></th></tr>' +
    plans.map((p) => `<tr data-plan="${p.code}"><td><input class="s" name="name" value="${esc(p.name)}"></td>
      <td><input class="s" name="price" value="${cents(p.price_cents)}" ${p.code === 'free' ? 'disabled' : ''}></td>
      <td><input class="s" name="monthly_texts" type="number" value="${p.monthly_texts}"></td>
      <td><input class="s" name="alert_limit" type="number" value="${p.alert_limit}"></td>
      <td><input class="s" name="watchlist_limit" type="number" value="${p.watchlist_limit}"></td>
      <td><input class="s" name="ai_questions" type="number" value="${p.ai_questions}"></td>
      <td><input type="checkbox" name="phone_line" ${p.phone_line ? 'checked' : ''}></td>
      <td><input type="checkbox" name="active" ${p.active ? 'checked' : ''}></td>
      <td><button class="btn btn-small" data-save-plan="${p.code}">Save</button></td></tr>`).join('');
  $('#packs').innerHTML = '<tr><th>Code</th><th>Name</th><th>Texts</th><th>Price $</th><th>On sale</th><th></th></tr>' +
    packs.map((p) => `<tr data-pack="${p.code}"><td>${esc(p.code)}</td><td><input class="s" name="name" value="${esc(p.name)}"></td>
      <td><input class="s" name="texts" type="number" value="${p.texts}"></td><td><input class="s" name="price" value="${cents(p.price_cents)}"></td>
      <td><input type="checkbox" name="active" ${p.active ? 'checked' : ''}></td><td><button class="btn btn-small" data-save-pack="${p.code}">Save</button></td></tr>`).join('');
}
$('#plans').addEventListener('click', (e) => {
  const code = e.target.dataset.savePlan;
  if (!code) return;
  const row = document.querySelector(`tr[data-plan="${code}"]`);
  const v = (n) => row.querySelector(`[name=${n}]`);
  run(async () => {
    await api(`/plans/${code}`, {
      name: v('name').value, price_cents: code === 'free' ? 0 : toCents(v('price').value),
      monthly_texts: Number(v('monthly_texts').value), alert_limit: Number(v('alert_limit').value),
      watchlist_limit: Number(v('watchlist_limit').value), ai_questions: Number(v('ai_questions').value),
      phone_line: v('phone_line').checked, active: v('active').checked,
    });
    loadPrices();
  });
});
$('#packs').addEventListener('click', (e) => {
  const code = e.target.dataset.savePack;
  if (!code) return;
  const row = document.querySelector(`tr[data-pack="${code}"]`);
  const v = (n) => row.querySelector(`[name=${n}]`);
  run(async () => { await api(`/packs/${code}`, { name: v('name').value, texts: Number(v('texts').value), price_cents: toCents(v('price').value), active: v('active').checked }); loadPrices(); });
});
$('#new-pack').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  run(async () => { await api(`/packs/${f.code.value}`, { name: f.name.value || `${f.texts.value} texts`, texts: Number(f.texts.value), price_cents: toCents(f.price.value) }); f.reset(); loadPrices(); });
});

async function loadMembers(q) {
  const rows = await api(`/members?q=${encodeURIComponent(q)}`);
  $('#members').innerHTML = '<tr><th>#</th><th>Phone</th><th>Plan</th><th>Joined</th><th>Source</th><th>Broker</th><th>Status</th></tr>' +
    rows.map((u) => `<tr><td>${u.id}</td><td>${esc(u.phone)}</td><td>${esc(u.plan)}${u.sub_status ? ` (${esc(u.sub_status)})` : ''}</td>
      <td>${new Date(u.created_at).toLocaleDateString()}</td><td>${esc(u.source)}</td><td>${esc(u.broker)}${u.alpaca_live ? ' LIVE' : ''}</td>
      <td>${u.opted_out ? 'opted out' : u.verified ? 'active' : 'unverified'}</td></tr>`).join('');
}
$('#member-search').addEventListener('submit', (e) => { e.preventDefault(); run(() => loadMembers(e.target.q.value)); });

$('#consent-form').addEventListener('submit', (e) => {
  e.preventDefault();
  run(async () => {
    const c = await api(`/consent?phone=${encodeURIComponent(e.target.phone.value)}`);
    const t = (ms) => new Date(ms).toLocaleString();
    $('#consent').textContent = [
      `${c.phone}: ${c.optedOut ? 'OPTED OUT' : 'not opted out'}; service consent: ${c.hasServiceConsent ? 'yes' : 'no'}`,
      '', 'Consent records:',
      ...c.consents.map((x) => `${t(x.at)}  ${x.action} ${x.kind} via ${x.source}${x.ip ? ` from ${x.ip}` : ''} [${x.wording_version ?? ''}]\n    "${x.wording ?? ''}"`),
      '', 'Opt-out records:', ...c.optouts.map((x) => `${t(x.at)}  ${x.action} (${x.scope}) via ${x.source}`),
      '', 'Recent messages (no content is ever stored):', ...c.recentMessages.map((m) => `${t(m.at)}  ${m.direction} ${m.kind} ${m.status}${m.reason ? ` (${m.reason})` : ''}`),
    ].join('\n');
  });
});

async function loadAudit() {
  const rows = await api('/audit');
  $('#audit').innerHTML = '<tr><th>When</th><th>Who</th><th>What</th><th>Target</th><th>Details</th></tr>' +
    rows.map((a) => `<tr><td>${new Date(a.at).toLocaleString()}</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td><td>${esc(a.target)}</td><td>${esc(JSON.stringify(a.meta))}</td></tr>`).join('');
}

async function loadBusinesses() {
  try {
    const rows = await api('/businesses');
    $('#businesses').innerHTML = !rows.length ? '<p class="muted">No business senders yet.</p>' :
      '<table><tr><th>Name</th><th>Email</th><th>Status</th><th>Subscribers</th><th>Violations (30d)</th><th></th></tr>' +
      rows.map((b) => `<tr><td>${esc(b.name)}</td><td>${esc(b.email)}</td><td>${esc(b.status)}${b.suspended_reason ? ` (${esc(b.suspended_reason)})` : ''}</td><td>${b.subscribers}</td><td>${b.violations30d}</td>
        <td>${b.status === 'pending' ? `<button class="btn btn-small" data-approve="${b.id}">Approve</button>`
          : b.status === 'active' ? `<button class="btn btn-small" data-suspend="${b.id}">Suspend</button> <button class="btn btn-small" data-approve="${b.id}">New key</button>`
          : `<button class="btn btn-small" data-reinstate="${b.id}">Reinstate</button>`}</td></tr>`).join('') + '</table>';
  } catch (e) {
    $('#businesses').innerHTML = `<p class="muted">${esc(e.message)}</p>`;
  }
}
$('#businesses').addEventListener('click', (e) => {
  const d = e.target.dataset;
  const id = d.suspend ?? d.reinstate ?? d.approve;
  if (!id) return;
  const action = d.suspend ? 'suspend' : d.reinstate ? 'reinstate' : 'approve';
  run(async () => {
    const r = await api(`/businesses/${id}/${action}`, {});
    if (r.apiKey) prompt('API key: shown only once. Copy it and send it to the business privately (any older key stops working).', r.apiKey);
    loadBusinesses();
  });
});

start();

async function loadClips() {
  const rows = await api('/clips');
  $('#clip-count').textContent = `${rows.filter((r) => r.recorded).length} of ${rows.length} recorded.`;
  $('#clips').innerHTML = '<tr><th>English</th><th>Read in Yiddish</th><th>Recording</th></tr>' + rows.map((c) => `<tr>
    <td>${esc(c.english)}</td><td dir="rtl">${esc(c.yiddish)}</td>
    <td>${c.recorded ? '✓ recorded <button class="btn btn-small" data-clip-del="' + esc(c.key) + '">Delete</button>' : ''}
      <input type="file" accept="audio/mpeg,audio/wav" data-clip="${esc(c.key)}"></td></tr>`).join('');
}
$('#clips').addEventListener('change', (e) => {
  const key = e.target.dataset.clip;
  const file = e.target.files?.[0];
  if (!key || !file) return;
  run(async () => {
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    await api(`/clips/${encodeURIComponent(key)}`, { mime: file.type === 'audio/x-wav' ? 'audio/wav' : file.type, base64: btoa(bin) });
    loadClips();
  });
});
$('#clips').addEventListener('click', (e) => {
  const key = e.target.dataset.clipDel;
  if (key) run(async () => { await api(`/clips/${encodeURIComponent(key)}`, { remove: true }); loadClips(); });
});

async function loadMove() {
  const s = await api('/import');
  $('#move-status').textContent = `${s.total} imported, ${s.claimed ?? 0} claimed.`;
  const a = await api('/applications');
  $('#apps-status').textContent = `Brokerage applications held (encrypted, auto-deleted after 7 days): ${a.reduce((n, r) => n + r.n, 0)}.`;
}
$('#move-file').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  run(async () => {
    const r = await api('/import', JSON.parse(await file.text()));
    const csv = 'ref,phone_last4,claim_url\n' + r.links.map((l) => `${l.ref ?? ''},${l.phoneLast4},${l.url}`).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    $('#move-result').innerHTML = `Added ${r.added}, suppressed ${r.suppressed}, already members ${r.alreadyMembers}, skipped ${r.skipped}. ` +
      `<a href="${url}" download="claim-links.csv">Download claim links (CSV)</a> and give it to Brightolio to send. Keep it private.`;
    loadMove();
  });
});
