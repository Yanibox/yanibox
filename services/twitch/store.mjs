import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

export class Store {
  constructor(directory) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    this.db = new DatabaseSync(join(directory, 'twitch.sqlite'));
    chmodSync(join(directory, 'twitch.sqlite'), 0o600);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY, event TEXT NOT NULL, received_at TEXT NOT NULL,
        published_at TEXT, ignored INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS orders_pending ON orders(published_at, ignored);
      CREATE TABLE IF NOT EXISTS chat_jobs (
        id TEXT PRIMARY KEY, rpc TEXT NOT NULL, payload TEXT NOT NULL,
        received_at TEXT NOT NULL, expires_at TEXT NOT NULL, delivered_at TEXT, expired INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS chat_jobs_pending ON chat_jobs(delivered_at,expired);
      PRAGMA user_version=1;
    `);
  }
  get(key, fallback = null) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  }
  set(key, value) {
    this.db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key, JSON.stringify(value));
  }
  capture(event) {
    if (typeof event.id !== 'string' || !event.id || event.id.length > 200) throw new Error('Invalid redemption ID.');
    const result = this.db.prepare('INSERT OR IGNORE INTO orders(id,event,received_at,ignored) VALUES (?,?,?,?)')
      .run(event.id, JSON.stringify(event), new Date().toISOString(), event.user_input?.trim() ? 0 : 1);
    return result.changes > 0;
  }
  pending(limit = 100) {
    return this.db.prepare('SELECT id,event FROM orders WHERE published_at IS NULL AND ignored=0 ORDER BY received_at,id LIMIT ?')
      .all(limit).map(row => ({ id: row.id, event: JSON.parse(row.event) }));
  }
  published(ids) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const statement = this.db.prepare('UPDATE orders SET published_at=? WHERE id=?');
      const at = new Date().toISOString();
      for (const id of ids) statement.run(at, id);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  summary() {
    return this.db.prepare(`SELECT COUNT(*) AS total,
      COALESCE(SUM(published_at IS NULL AND ignored=0),0) AS pending,
      COALESCE(SUM(ignored),0) AS ignored, MAX(received_at) AS lastCapturedAt,
      MAX(published_at) AS lastPublishedAt FROM orders`).get();
  }
  recent() {
    return this.db.prepare('SELECT id,event,received_at AS receivedAt,published_at AS publishedAt,ignored FROM orders ORDER BY received_at DESC LIMIT 20')
      .all().map(row => { const event = JSON.parse(row.event); return {
        id: row.id, title: event.user_input, viewer: event.user_login || event.user_name,
        receivedAt: row.receivedAt, publishedAt: row.publishedAt, ignored: Boolean(row.ignored)
      }; });
  }
  close() { this.db.close(); }
  queueChat(id, rpc, payload, ttl) {
    const now = Date.now();
    return this.db.prepare('INSERT OR IGNORE INTO chat_jobs(id,rpc,payload,received_at,expires_at) VALUES (?,?,?,?,?)')
      .run(id, rpc, JSON.stringify(payload), new Date(now).toISOString(), new Date(now + ttl).toISOString()).changes > 0;
  }
  pendingChat() {
    const now = new Date().toISOString();
    this.db.prepare("UPDATE chat_jobs SET expired=1,payload='{}' WHERE delivered_at IS NULL AND expired=0 AND expires_at <= ?").run(now);
    return this.db.prepare('SELECT id,rpc,payload FROM chat_jobs WHERE delivered_at IS NULL AND expired=0 ORDER BY received_at LIMIT 100')
      .all().map(row => ({ ...row, payload: JSON.parse(row.payload) }));
  }
  deliveredChat(id) {
    this.db.prepare("UPDATE chat_jobs SET delivered_at=?,payload='{}' WHERE id=?").run(new Date().toISOString(), id);
  }
  chatSummary() {
    return this.db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(delivered_at IS NULL AND expired=0),0) AS pending,
      COALESCE(SUM(expired),0) AS expired, MAX(delivered_at) AS lastDeliveredAt FROM chat_jobs`).get();
  }
}
