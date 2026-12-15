(async () => {
  const t = await (await fetch('/api/business/terms')).json();
  document.getElementById('terms').textContent = t.text;
  document.getElementById('closed').hidden = t.open;
  document.getElementById('apply').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const res = await fetch('/api/business/apply', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: f.name.value, email: f.email.value, acceptTerms: f.accept.checked }),
    });
    const j = await res.json();
    document.getElementById('msg').textContent = res.ok ? 'Thanks. We review every application and email you when it is approved.' : j.error;
    if (res.ok) f.reset();
  });
})();
