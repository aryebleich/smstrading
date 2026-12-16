#!/usr/bin/env node
// Restore the database from a backup. On the server:
//   sudo systemctl stop smstrading
//   sudo -u smstrading /opt/smstrading/node/bin/node /opt/smstrading/current/scripts/restore.js list
//   sudo -u smstrading /opt/smstrading/node/bin/node /opt/smstrading/current/scripts/restore.js <backup-file>
//   sudo systemctl start smstrading
// The current database is kept as <db>.before-restore-<time> first.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { listBackups, restoreDb } from '../src/core/backup.js';

const dbFile = process.env.DB_PATH || 'data/smstrading.db';
const dir = process.env.BACKUP_DIR || path.join(path.dirname(dbFile), 'backups');
const arg = process.argv[2];

if (!arg || arg === 'list') {
  for (const b of listBackups(dir)) console.log(`${b.name}  ${(b.bytes / 1e6).toFixed(1)} MB`);
  if (!arg) console.log('\nUsage: restore.js <backup file or name>   (stop the app first)');
  process.exit(0);
}
try {
  const running = execFileSync('systemctl', ['is-active', 'smstrading'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (running === 'active') { console.error('Stop the app first: sudo systemctl stop smstrading'); process.exit(1); }
} catch { /* not active, or no systemd (local) */ }
const file = arg.includes('/') ? arg : path.join(dir, arg);
const version = restoreDb(file, dbFile);
console.log(`Restored ${path.basename(file)} (schema v${version}) into ${dbFile}. Start the app again.`);
