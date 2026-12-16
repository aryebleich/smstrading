import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { MIGRATIONS } from './migrations.js';
import { backupDb } from './backup.js';

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  // Before a deploy changes the schema of an existing database, keep a copy to roll back to.
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (file !== ':memory:' && version > 0 && version < MIGRATIONS.length) {
    backupDb(db, path.join(path.dirname(file), 'backups'), { tag: 'premigrate' });
  }
  migrate(db);
  return db;
}

export function migrate(db, migrations = MIGRATIONS) {
  const current = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = current; v < migrations.length; v++) {
    tx(db, () => {
      db.exec(migrations[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  return migrations.length;
}

/** Run fn in a transaction. Nested calls join the outer transaction. */
export function tx(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
