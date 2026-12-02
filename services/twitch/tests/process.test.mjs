import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fixture } from './helpers.mjs';

test('real service starts, serves owner UI/API over HTTP, and preserves SQLite on shutdown', { timeout: 15000 }, async t => {
  const { dir, store } = fixture(t); store.close();
  const probe = createServer();
  probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['services/twitch/main.mjs'], { env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), SERVICE_BASE_URL: base,
    DATA_DIR: dir, ADMIN_TOKEN: 'test'.repeat(16), TWITCH_CLIENT_ID: 'test',
    TWITCH_CLIENT_SECRET: 'test', TWITCH_BROADCASTER_ID: '123', GITHUB_TOKEN: 'test',
    GITHUB_REPOSITORY: 'Yanibox/yanibox', GITHUB_BRANCH: 'main', CHAT_ENABLED: 'false', TRACK_GAMES: 'false'
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exit = once(child, 'exit');
  let output = '';
  child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  let ready = false;
  for (let i=0;i<50;i++) {
    try { if ((await fetch(base + '/healthz')).ok) { ready = true; break; } } catch { /* Starting. */ }
    if (child.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(ready, output);
  assert.match(await (await fetch(base)).text(), /Домашний сервер HP/);
  assert.equal((await fetch(base + '/api/status')).status, 401);
  const login = await fetch(base + '/api/login', { method: 'POST', headers: {
    Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'test'.repeat(16) }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const state = await (await fetch(base + '/api/status', { headers: { Cookie: cookie } })).json();
  assert.equal(state.authorized, false);
  assert.equal(state.orders.pending, 0);
  assert.equal((await fetch(base + '/api/oauth/start', { method: 'POST', headers: { Origin: 'https://evil.example', Cookie: cookie } })).status, 403);
  child.kill('SIGTERM');
  const [code] = await exit;
  if (process.platform !== 'win32') assert.equal(code, 0, output);
});
