// Database backups: a consistent snapshot with VACUUM INTO (safe while the app runs), checked
// with PRAGMA integrity_check, owner-only file permissions, and the newest KEEP copies kept.
// Backups hold member data: they stay on the server (see OWNER_LATER.md for an off-server copy).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const NAME_RE = /^smstrading-(\d{8}T\d{6}Z)(-[a-z]+)?\.db$/;
const stamp = (t) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/** Throws unless the file is a readable, intact SQLite database. Returns its schema version. */
export function checkBackup(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare('PRAGMA integrity_check').all();
    if (rows.length !== 1 || Object.values(rows[0])[0] !== 'ok') throw new Error(`Backup ${path.basename(file)} failed its integrity check`);
    return db.prepare('PRAGMA user_version').get().user_version;
  } finally {
    db.close();
  }
}

export function listBackups(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => NAME_RE.test(f)).sort().map((f) => {
    const st = fs.statSync(path.join(dir, f));
    return { file: path.join(dir, f), name: f, bytes: st.size, at: st.mtimeMs };
  });
}

/** Snapshot the open database into dir; prune to the newest `keep` regular backups. */
export function backupDb(db, dir, { now = Date.now(), keep = 14, tag = '' } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `smstrading-${stamp(now)}${tag ? `-${tag}` : ''}.db`);
  if (fs.existsSync(file)) fs.rmSync(file);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  fs.chmodSync(file, 0o600);
  const version = checkBackup(file);
  // Daily copies keep `keep`; tagged ones (e.g. before a schema change) keep the newest 5.
  const same = listBackups(dir).filter((b) => (NAME_RE.exec(b.name)[2] ?? '') === (tag ? `-${tag}` : ''));
  const limit = tag ? 5 : keep;
  for (const old of same.slice(0, Math.max(0, same.length - limit))) fs.rmSync(old.file);
  return { file, version, bytes: fs.statSync(file).size };
}

/** Daily job: back up unless the newest regular backup is under ~a day old. */
export function dailyBackup(db, dir, { now = Date.now(), keep } = {}) {
  const last = listBackups(dir).filter((b) => !NAME_RE.exec(b.name)[2]).at(-1);
  if (last && now - last.at < 23 * 3600_000) return null;
  return backupDb(db, dir, { now, keep });
}

/**
 * Restore: check the backup, keep a copy of the current database next to it, then put the
 * backup in place. Run only while the app is stopped (scripts/restore.js does the checks).
 */
export function restoreDb(backupFile, dbFile, { now = Date.now() } = {}) {
  checkBackup(backupFile);
  if (fs.existsSync(dbFile)) fs.copyFileSync(dbFile, `${dbFile}.before-restore-${stamp(now)}`);
  for (const ext of ['-wal', '-shm']) if (fs.existsSync(dbFile + ext)) fs.rmSync(dbFile + ext);
  fs.copyFileSync(backupFile, dbFile);
  fs.chmodSync(dbFile, 0o600);
  return checkBackup(dbFile);
}
