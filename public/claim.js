(async () => {
  const token = new URLSearchParams(location.hash.slice(1)).get('t');
  const f = document.getElementById('claim');
  const msg = document.getElementById('msg');
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const res = await post('/api/claim/info', { token });
  const j = await res.json();
  if (!res.ok) { msg.textContent = j.error; f.querySelector('button').disabled = true; return; }
  document.getElementById('who').textContent = `For the phone number ending ${j.phoneLast4}.`;
  document.getElementById('consent').textContent = j.consentText;
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await post('/api/claim', { token, agree: f.agree.checked });
    const k = await r.json();
    if (r.ok) { f.querySelector('button').disabled = true; msg.textContent = 'Done. Check your phone for a welcome text.'; }
    else msg.textContent = k.error;
  });
})();
