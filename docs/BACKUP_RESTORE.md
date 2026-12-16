# Backups and restore

## What is backed up
- Every day the app writes a consistent copy of its database to `/opt/smstrading/data/backups/`
  (`smstrading-<UTC time>.db`). The newest 14 are kept.
- Before a deploy changes the database schema, it keeps one extra copy (`...-premigrate.db`, newest 5 kept).
- Each copy is checked with SQLite's integrity check when it is made, and is readable only by the app's user.
- Admin → Dashboard shows when the last backup was made.

Backups contain member data. They never leave the server unless the owner sets up an
off-server copy (OWNER_LATER.md, OWN-19). Never commit a backup to the repository.

## Restore (tested by `test/backup.test.js`)
On the server, as a user with sudo:

```bash
sudo systemctl stop smstrading
cd /opt/smstrading/current
sudo -u smstrading env DB_PATH=/opt/smstrading/data/smstrading.db /opt/smstrading/node/bin/node scripts/restore.js list
sudo -u smstrading env DB_PATH=/opt/smstrading/data/smstrading.db /opt/smstrading/node/bin/node scripts/restore.js smstrading-YYYYMMDDTHHMMSSZ.db
sudo systemctl start smstrading
curl -fsS https://YOUR-DOMAIN/healthz
```

The restore checks the backup first and refuses a damaged one. The database it replaces is kept
next to it as `smstrading.db.before-restore-<time>`, so a restore can itself be undone.
Messages sent and orders placed after the backup time are not in the restored copy; check the
broker's own order history before members trade again.
