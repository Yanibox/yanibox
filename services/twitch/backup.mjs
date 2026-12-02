import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';

process.umask(0o077);
const directory = resolve(process.env.DATA_DIR || 'services/twitch/data');
const backupDir = join(directory, 'backups');
mkdirSync(backupDir, { recursive: true, mode: 0o700 });
const target = join(backupDir, `twitch-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
const database = new DatabaseSync(join(directory, 'twitch.sqlite'), { readOnly: true });
try {
  database.exec('PRAGMA busy_timeout=10000');
  database.prepare('VACUUM INTO ?').run(target);
  chmodSync(target, 0o600);
  console.log(target);
} finally { database.close(); }
