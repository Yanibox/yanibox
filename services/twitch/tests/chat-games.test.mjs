import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ChatBridge } from '../chat.mjs';
import { GameTime } from '../game-time.mjs';
import { TwitchApi } from '../twitch-api.mjs';
import { fixture, config, tick } from './helpers.mjs';

const message = overrides => ({ broadcaster_user_id: '123', chatter_user_id: '456', chatter_user_login: 'viewer',
  message_id: '12345678-1234-1234-1234-123456789abc', message: { text: '!привязать abcdef1234567890',
    fragments: [{ type: 'text' }, { type: 'emote' }, { type: 'emote' }] }, ...overrides });

test('chat persists only emote counts and hashed link codes; duplicates are delivered once', async t => {
  const { store } = fixture(t); const cfg = { ...config(), chatEnabled: true, supabaseUrl: 'https://test.supabase.co', supabaseKey: 'secret' };
  const calls = [];
  const chat = new ChatBridge(cfg, store, async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return new Response(null, { status: 204 });
  });
  chat.capture(message()); chat.capture(message());
  const rows = store.pendingChat(); assert.equal(rows.length, 2);
  assert.ok(!JSON.stringify(rows).includes('abcdef1234567890'));
  assert.ok(!JSON.stringify(rows).includes('!привязать'));
  await Promise.all([chat.flush(), chat.flush()]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.emotes, 2);
  assert.equal(calls[1].body.digest, createHash('sha256').update('abcdef1234567890').digest('hex'));
  assert.equal(store.chatSummary().pending, 0);
  assert.deepEqual(store.db.prepare('SELECT DISTINCT payload FROM chat_jobs').all().map(row => row.payload), ['{}']);
});

test('foreign/shared-chat messages are ignored; delayed chat jobs expire before Supabase dedup window', async t => {
  const { store } = fixture(t); const chat = new ChatBridge({ ...config(), chatEnabled: true }, store);
  chat.capture(message({ source_broadcaster_user_id: '999' }));
  chat.capture(message({ broadcaster_user_id: '999' }));
  assert.equal(store.chatSummary().total, 0);
  chat.capture(message());
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 21 * 60 * 60 * 1000 });
  assert.equal(store.pendingChat().length, 0);
  assert.equal(store.chatSummary().expired, 2);
});

test('chat delivery failure is retried and does not lose pending work', async t => {
  const { store } = fixture(t); let fail = true;
  const chat = new ChatBridge({ ...config(), chatEnabled: true, supabaseUrl: 'https://test.supabase.co' }, store,
    async () => fail ? new Response(null, { status: 503 }) : new Response(null, { status: 204 }));
  chat.capture(message()); await chat.flush();
  assert.equal(store.chatSummary().pending, 2);
  fail = false; chat.status.retryAt = 0;
  await chat.flush(); assert.equal(store.chatSummary().pending, 0);
});

test('chat-enabled OAuth requires scope and subscribes using broadcaster identity', async t => {
  const { store } = fixture(t); store.set('oauth', { access_token: 'token' });
  const cfg = { ...config(), chatEnabled: true }; const subscriptions = [];
  const api = new TwitchApi(cfg, store, async (_url, options) => { subscriptions.push(JSON.parse(options.body)); return Response.json({ data: [] }); });
  assert.throws(() => api.checkIdentity({ client_id: cfg.clientId, user_id: cfg.broadcasterId, scopes: ['channel:manage:redemptions'] }));
  api.checkIdentity({ client_id: cfg.clientId, user_id: cfg.broadcasterId, scopes: ['channel:manage:redemptions', 'user:read:chat'] });
  await api.subscribe('session');
  assert.equal(subscriptions.length, 2);
  const chat = subscriptions.find(item => item.type === 'channel.chat.message');
  assert.equal(chat.condition.user_id, cfg.broadcasterId);
});

test('HP game tracking stays idle before activation, then preserves existing history', async t => {
  const { store } = fixture(t); store.set('oauth', { access_token: 'token' });
  const cfg = { ...config(), trackGames: true, gameHistoryBranch: 'twitch-game-history' };
  const now = Math.floor(Date.now() / 1000);
  let active = false, writes = 0, streamReads = 0;
  let history = { seconds: { dune: 120, other: 300 }, startedAt: '2026-01-01T00:00:00Z', last: { category: 'dune', at: now - 60, uptime: 540 } };
  const publisher = {
    read: async path => path === 'data/twitch-service.json'
      ? { data: { mode: active ? 'server' : 'browser', trackGames: true, dashboardUrl: cfg.baseUrl } }
      : { data: history, sha: 'original' },
    write: async (path, data, sha, _message, branch) => {
      assert.equal(path, 'twitch-games.json'); assert.equal(sha, 'original'); assert.equal(branch, 'twitch-game-history');
      history = data; writes++;
    }
  };
  const api = { helix: async () => { streamReads++; return { data: [{ game_name: 'Dune', started_at: new Date((now - 600) * 1000).toISOString() }] }; } };
  const games = new GameTime(cfg, store, api, publisher);
  await games.tick(); assert.equal(streamReads, 0);
  active = true; await games.tick();
  assert.equal(writes, 1); assert.equal(history.seconds.dune, 180); assert.equal(history.seconds.other, 300);
  await games.tick(); assert.equal(writes, 1);
});

test('game history CAS failure retains sample for retry, no extra time after long outage', async t => {
  const { store } = fixture(t); store.set('oauth', { access_token: 'token' });
  const cfg = { ...config(), trackGames: true }; const now = Math.floor(Date.now() / 1000);
  const history = { seconds: { dune: 120 }, last: { category: 'dune', at: now - 3600, uptime: 0 } };
  const games = new GameTime(cfg, store, { helix: async () => ({ data: [{ game_name: 'Dune', started_at: new Date((now - 3600) * 1000).toISOString() }] }) }, {
    read: async path => ({ data: path === 'data/twitch-service.json' ? { mode: 'server', trackGames: true, dashboardUrl: cfg.baseUrl } : history, sha: 'original' }),
    write: async () => { throw new Error('GitHub: HTTP 409.'); }
  });
  await games.tick(); assert.equal(store.get('gameTime').seconds.dune, 120);
  assert.equal(games.status.state, 'error');
});

test('game tracking clears old 404 when configuration becomes available in browser mode', async t => {
  const { store } = fixture(t); store.set('oauth', { access_token: 'token' });
  let published = false;
  const games = new GameTime({ ...config(), trackGames: true }, store, {
    helix: async () => { throw new Error('Must not sample before handover'); }
  }, {
    read: async () => {
      if (!published) throw new Error('GitHub: HTTP 404.');
      return { data: { mode: 'browser' } };
    }
  });
  await games.tick(); assert.equal(games.status.state, 'error');
  published = true;
  await games.tick();
  assert.equal(games.status.state, 'standby');
  assert.equal(games.status.error, '');
});

test('online SQLite backup is consistent and contains pending orders', t => {
  const { store, dir } = fixture(t); store.capture({ id: 'backup-order', user_input: 'film' });
  execFileSync(process.execPath, ['services/twitch/backup.mjs'], { env: { ...process.env, DATA_DIR: dir }, stdio: 'pipe' });
  const files = readdirSync(join(dir, 'backups')); assert.equal(files.length, 1);
  const backup = new DatabaseSync(join(dir, 'backups', files[0]), { readOnly: true });
  try {
    assert.equal(backup.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(backup.prepare('SELECT COUNT(*) AS count FROM orders').get().count, 1);
  } finally { backup.close(); }
});
