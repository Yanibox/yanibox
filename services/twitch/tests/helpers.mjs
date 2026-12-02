import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../store.mjs';

export const config = () => ({ repo: 'Yanibox/yanibox', branch: 'main', githubToken: 'github-test-secret',
  clientId: 'testclient', clientSecret: 'twitch-test-secret', broadcasterId: '123',
  adminToken: 'a'.repeat(64), baseUrl: 'http://127.0.0.1:3780', port: 3780,
  redirectUri: 'http://127.0.0.1:3780/oauth/callback' });
export const event = (id = 'order-1', overrides = {}) => ({ id, broadcaster_user_id: '123', user_input: 'Дюна (2021)',
  user_login: 'viewer', user_name: 'Viewer', reward: { id: 'reward-1', title: 'Заказ фильма' },
  redeemed_at: '2026-12-02T10:00:00Z', ...overrides });
export const emptyCatalog = () => ({ revision: 'original', items: [], seen: [] });
export function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'afterchat-hp-'));
  const store = new Store(dir);
  t.after(() => { try { store.close(); } catch { /* Test may have reopened it. */ } rmSync(dir, { recursive: true, force: true }); });
  return { dir, store };
}
export const fileResponse = (data, sha = 'sha-1') => Response.json({ encoding: 'base64', sha,
  content: Buffer.from(JSON.stringify(data)).toString('base64') });
export const tick = () => new Promise(resolve => setImmediate(resolve));

export class Socket extends EventTarget {
  static instances = [];
  constructor(url) { super(); this.url = url; Socket.instances.push(this); }
  packet(type, payload) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ metadata: { message_type: type }, payload }) })); }
  close() { if (this.closed) return; this.closed = true; this.dispatchEvent(new Event('close')); }
  welcome(id = 'session-1') { this.packet('session_welcome', { session: { id, keepalive_timeout_seconds: 10 } }); }
}
