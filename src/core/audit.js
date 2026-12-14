// Audit trail of who did what. Never stores message text, secrets, PINs or tokens.
const FORBIDDEN = /body|text|message|secret|password|pin|token|key|ssn|card|signature/i;

export function cleanMeta(meta = {}) {
  const out = {};
  for (const [k, v] of Object.entries(meta || {})) {
    if (FORBIDDEN.test(k)) continue;
    if (v === null || ['number', 'boolean'].includes(typeof v)) out[k] = v;
    else if (typeof v === 'string') out[k] = v.replace(/\d{7,}/g, (m) => `…${m.slice(-4)}`).slice(0, 120);
  }
  return out;
}

export function createAudit(db, { now = Date.now } = {}) {
  const ins = db.prepare('INSERT INTO audit_log (at, actor, action, target, meta) VALUES (?, ?, ?, ?, ?)');
  return {
    record(actor, action, target = null, meta = {}) {
      ins.run(now(), String(actor).slice(0, 60), String(action).slice(0, 60), target == null ? null : String(target).slice(0, 80), JSON.stringify(cleanMeta(meta)));
    },
    recent(limit = 100) {
      return db.prepare('SELECT at, actor, action, target, meta FROM audit_log ORDER BY id DESC LIMIT ?').all(limit)
        .map((r) => ({ ...r, meta: JSON.parse(r.meta || '{}') }));
    },
  };
}
