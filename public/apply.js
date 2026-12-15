(() => {
  const token = new URLSearchParams(location.hash.slice(1)).get('t');
  history.replaceState(null, '', location.pathname); // drop the token from the address bar
  const f = document.getElementById('app');
  const msg = document.getElementById('msg');
  if (!token) { msg.textContent = 'This link is missing its code. Text APPLY for a new one.'; f.querySelector('button').disabled = true; }
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = Object.fromEntries(['legalName', 'dateOfBirth', 'ssn', 'street', 'city', 'state', 'zip', 'employment']
      .map((k) => [k, k === 'state' ? f[k].value.trim().toUpperCase() : f[k].value.trim()]));
    const res = await fetch('/api/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, form, acceptDisclosures: f.accept.checked }) });
    const j = await res.json();
    if (res.ok) { f.reset(); f.querySelectorAll('input,select,button').forEach((el) => { el.disabled = true; }); msg.textContent = 'Received. We will text you when your account is ready.'; }
    else msg.textContent = j.error;
  });
})();
