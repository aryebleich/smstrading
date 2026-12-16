import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/core/db.js';
import { MIGRATIONS } from '../src/core/migrations.js';
import { backupDb, dailyBackup, listBackups, restoreDb, checkBackup } from '../src/core/backup.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tl-backup-'));
const DAY = 86_400_000;

test('backup, prune and restore round trip', () => {
  const dir = tmp();
  const dbFile = path.join(dir, 'smstrading.db');
  const db = openDb(dbFile);
  db.prepare("INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('support_contact', '\"kept\"', 1, 't')").run();

  const t0 = Date.UTC(2026, 11, 1, 3);
  const b = backupDb(db, path.join(dir, 'backups'), { now: t0 });
  assert.equal(b.version, MIGRATIONS.length);
  assert.equal(fs.statSync(b.file).mode & 0o777, 0o600, 'owner-only file');

  // Later damage: the member is deleted. Restore brings them back and keeps the damaged copy.
  db.prepare('DELETE FROM settings').run();
  db.close();
  assert.equal(restoreDb(b.file, dbFile, { now: t0 + 1000 }), MIGRATIONS.length);
  const back = new DatabaseSync(dbFile);
  assert.equal(back.prepare("SELECT value FROM settings WHERE key = 'support_contact'").get().value, '"kept"');
  back.close();
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('smstrading.db.before-restore-')));

  // Keeps only the newest N daily copies.
  const db2 = openDb(dbFile);
  for (let i = 1; i <= 5; i++) backupDb(db2, path.join(dir, 'backups'), { now: t0 + i * DAY, keep: 3 });
  const names = listBackups(path.join(dir, 'backups')).map((x) => x.name);
  assert.equal(names.length, 3);
  assert.match(names.at(-1), /^smstrading-20261206T030000Z\.db$/);
  db2.close();
});

test('daily job runs at most once a day', () => {
  const dir = tmp();
  const db = openDb(path.join(dir, 'smstrading.db'));
  const bdir = path.join(dir, 'backups');
  assert.ok(dailyBackup(db, bdir, { now: Date.now() }));
  assert.equal(dailyBackup(db, bdir, { now: Date.now() + 3600_000 }), null);
  assert.ok(dailyBackup(db, bdir, { now: Date.now() + DAY }));
  db.close();
});

test('a damaged backup is refused and the database is left alone', () => {
  const dir = tmp();
  const bad = path.join(dir, 'smstrading-20261201T000000Z.db');
  fs.writeFileSync(bad, 'not a database at all, just text');
  assert.throws(() => checkBackup(bad));
  const dbFile = path.join(dir, 'live.db');
  fs.writeFileSync(dbFile, 'current');
  assert.throws(() => restoreDb(bad, dbFile));
  assert.equal(fs.readFileSync(dbFile, 'utf8'), 'current');
});

test('a copy is kept automatically before a schema change', () => {
  const dir = tmp();
  const dbFile = path.join(dir, 'smstrading.db');
  const old = new DatabaseSync(dbFile);
  for (let v = 0; v < 3; v++) old.exec(MIGRATIONS[v]);
  old.exec('PRAGMA user_version = 3');
  old.close();
  const db = openDb(dbFile);
  const pre = listBackups(path.join(dir, 'backups')).filter((b) => b.name.endsWith('-premigrate.db'));
  assert.equal(pre.length, 1);
  assert.equal(checkBackup(pre[0].file), 3, 'copy is of the old schema');
  db.close();
  openDb(dbFile).close(); // already current: no new copy
  assert.equal(listBackups(path.join(dir, 'backups')).length, 1);
});
