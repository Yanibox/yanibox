import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createWeb } from '../web.mjs';
import { configFromEnv } from '../config.mjs';
import { checkReceiverConfig, loadReceiverConfig } from '../../../twitch-service-config.mjs';
import { config, fixture } from './helpers.mjs';

function web(t) {
  const { store } = fixture(t), cfg = config();
  const receiver = { status: { state: 'listening' }, recovery: { unavailableRewards: [] },
    selected: () => new Set(['reward-1']), start: async () => {}, recover: async () => {} };
  const publisher = { status: { state: 'idle' }, flush: async () => {}, activate: async () => {} };
  const api = { rewards: async () => [{ id: 'reward-1', inputRequired: true }], exchange: async () => {} };
  const server = createWeb(cfg, store, api, receiver, publisher);
  t.after(() => server.emit('close'));
  const request = (path, { method = 'GET', body, cookie, origin = cfg.baseUrl, host = '127.0.0.1:3780' } = {}) => new Promise(resolve => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { url: path, method, headers: { host, origin,
      'content-type': 'application/json', cookie }, socket: { remoteAddress: '127.0.0.1' } });
    const headers = {};
    const res = { setHeader: (name, value) => { headers[name.toLowerCase()] = value; },
      writeHead: (status, extra) => { res.status = status; for (const [k,v] of Object.entries(extra || {})) headers[k.toLowerCase()] = v; },
      end: content => resolve({ status: res.status, headers, text: String(content || ''), json: () => JSON.parse(content) }) };
    server.emit('request', req, res);
  });
  const login = async () => {
    const result = await request('/api/login', { method: 'POST', body: { token: cfg.adminToken } });
    assert.equal(result.status, 200);
    return result.headers['set-cookie'].split(';')[0];
  };
  return { request, login, store, cfg, api, receiver, publisher };
}

test('panel requires owner session, rejects foreign origin and host, never exposes tokens', async t => {
  const { request, login, store } = web(t); store.set('oauth', { access_token: 'oauth-secret', refresh_token: 'refresh-secret' });
  assert.equal((await request('/api/status')).status, 401);
  assert.equal((await request('/api/login', { method: 'POST', body: { token: 'wrong' } })).status, 401);
  assert.equal((await request('/api/login', { method: 'POST', body: { token: 'a'.repeat(64) }, origin: 'https://evil.example' })).status, 403);
  const cookie = await login();
  const result = await request('/api/status', { cookie });
  assert.equal(result.status, 200);
  assert.ok(!result.text.includes('oauth-secret') && !result.text.includes('refresh-secret'));
  assert.equal((await request('/api/status', { cookie, host: 'evil.example' })).status, 403);
  assert.equal((await request('/api/logout', { method: 'POST', body: {}, cookie })).status, 200);
  assert.equal((await request('/api/status', { cookie })).status, 401);
});

test('repeated bad login is throttled', async t => {
  const { request } = web(t);
  for (let i=0;i<5;i++) assert.equal((await request('/api/login', { method: 'POST', body: { token: 'bad' } })).status, 401);
  assert.equal((await request('/api/login', { method: 'POST', body: { token: 'bad' } })).status, 429);
});

test('OAuth state is session-bound and one-time; valid callback starts receiver', async t => {
  const { request, login, api, receiver } = web(t); const cookie = await login();
  let exchanges = 0, starts = 0;
  api.exchange = async code => { assert.equal(code, 'good'); exchanges++; };
  receiver.start = async () => { starts++; };
  const start = await request('/api/oauth/start', { method: 'POST', body: {}, cookie });
  const authorization = new URL(start.json().url);
  assert.equal(authorization.searchParams.get('response_type'), 'code');
  assert.equal(authorization.searchParams.get('scope'), 'channel:manage:redemptions');
  const state = authorization.searchParams.get('state');
  const callback = `/oauth/callback?state=${state}&code=good`;
  assert.equal((await request(callback, { cookie })).status, 303);
  assert.equal(exchanges, 1); assert.equal(starts, 1);
  assert.equal((await request(callback, { cookie })).status, 400);
  const next = new URL((await request('/api/oauth/start', { method: 'POST', body: {}, cookie })).json().url);
  const foreignCookie = await login();
  assert.equal((await request(`/oauth/callback?state=${next.searchParams.get('state')}&code=good`, { cookie: foreignCookie })).status, 400);
  assert.equal(exchanges, 1);
});

test('activation needs live receiver and no unpublished orders', async t => {
  const { request, login, receiver, publisher, store, cfg } = web(t); const cookie = await login();
  cfg.baseUrl = 'https://hp.example';
  let activated = 0; publisher.activate = async () => { activated++; };
  receiver.status.state = 'reconnecting';
  assert.equal((await request('/api/activate', { method: 'POST', body: {}, cookie })).status, 409);
  receiver.status.state = 'listening';
  store.capture({ id: 'pending', user_input: 'film' });
  assert.equal((await request('/api/activate', { method: 'POST', body: {}, cookie })).status, 409);
  store.published(['pending']);
  assert.equal((await request('/api/activate', { method: 'POST', body: {}, cookie })).status, 200);
  assert.equal(activated, 1); assert.equal(store.get('siteMode'), 'server');
});

test('direct OAuth navigation retains HP port, uses Twitch and returns to HP after callback', async t => {
  const { request, login, api, cfg } = web(t);
  cfg.baseUrl = 'https://yanibox-1.taild8f8c2.ts.net:10443';
  cfg.redirectUri = cfg.baseUrl + '/oauth/callback';
  const guest = await request('/oauth/start');
  assert.equal(guest.status, 303);
  assert.equal(guest.headers.location, cfg.baseUrl + '/');
  const cookie = await login();
  const start = await request('/oauth/start', { cookie });
  assert.equal(start.status, 303);
  const target = new URL(start.headers.location);
  assert.equal(target.origin, 'https://id.twitch.tv');
  assert.equal(target.pathname, '/oauth2/authorize');
  assert.equal(target.searchParams.get('redirect_uri'), cfg.redirectUri);
  assert.equal(target.searchParams.get('response_type'), 'code');
  api.exchange = async () => {};
  const callback = await request('/oauth/callback?code=good&state=' + target.searchParams.get('state'), { cookie });
  assert.equal(callback.status, 303);
  assert.equal(callback.headers.location, cfg.baseUrl + '/?twitch=connected');
  assert.equal((await request('/oauth/callback?code=good&state=' + target.searchParams.get('state'), { cookie })).status, 400);
});

test('HP connect link goes directly to server OAuth and site admin opens separately', async t => {
  const { request } = web(t);
  const page = await request('/');
  assert.equal(page.status, 200);
  assert.match(page.text, /id="connect"[^>]*href="\/oauth\/start"/);
  assert.match(page.text, /href="https:\/\/yanibox.github.io\/yanibox\/admin.html" target="_blank"/);
});

test('reward configuration rejects unknown reward IDs', async t => {
  const { request, login, store } = web(t); const cookie = await login();
  assert.equal((await request('/api/rewards', { method: 'POST', body: { rewardIds: ['other'] }, cookie })).status, 400);
  assert.equal((await request('/api/rewards', { method: 'POST', body: { rewardIds: ['reward-1'] }, cookie })).status, 200);
  assert.deepEqual(store.get('rewardIds'), ['reward-1']);
});

test('public receiver configuration allows safe links and fails closed on broken config', async () => {
  assert.equal(checkReceiverConfig({ mode: 'server', dashboardUrl: 'https://hp.example' }).mode, 'server');
  for (const url of ['javascript:alert(1)', 'http://hp.example', 'https://key@hp.example', 'https://hp.example/?token=secret']) {
    assert.throws(() => checkReceiverConfig({ mode: 'server', dashboardUrl: url }));
  }
  await assert.rejects(loadReceiverConfig(async () => Response.json({}, { status: 503 })));
  assert.equal((await loadReceiverConfig(async () => Response.json({}, { status: 404 }))).mode, 'browser');
});

test('service env requires secrets and private HTTPS or local origin', () => {
  const env = { SERVICE_BASE_URL: 'https://hp.example', ADMIN_TOKEN: 'a'.repeat(32),
    TWITCH_CLIENT_ID: 'client', TWITCH_CLIENT_SECRET: 'secret', TWITCH_BROADCASTER_ID: '123', GITHUB_TOKEN: 'secret' };
  assert.equal(configFromEnv(env).redirectUri, 'https://hp.example/oauth/callback');
  assert.throws(() => configFromEnv({ ...env, SERVICE_BASE_URL: 'http://hp.example' }));
  assert.throws(() => configFromEnv({ ...env, ADMIN_TOKEN: 'short' }));
  assert.throws(() => configFromEnv({ ...env, TWITCH_BROADCASTER_ID: 'bad' }));
});
