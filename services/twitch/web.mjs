import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const equal = (a, b) => {
  const left = Buffer.from(a || ''), right = Buffer.from(b || '');
  return left.length === right.length && timingSafeEqual(left, right);
};
const secret = () => randomBytes(32).toString('hex');
const unauthorized = () => Object.assign(new Error('Войди в панель HP.'), { status: 401 });

async function jsonBody(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw Object.assign(new Error('Нужен JSON.'), { status: 415 });
  let content = '';
  for await (const chunk of request) {
    content += chunk;
    if (Buffer.byteLength(content) > 16384) throw Object.assign(new Error('Слишком большой запрос.'), { status: 413 });
  }
  try { return JSON.parse(content); }
  catch { throw Object.assign(new Error('Некорректный JSON.'), { status: 400 }); }
}

export function createWeb(config, store, api, receiver, publisher) {
  const sessions = new Map(), attempts = new Map(), oauth = new Map();
  const secure = config.baseUrl.startsWith('https:') ? '; Secure' : '';
  const cookie = (value, age) => `afterchat_hp=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`;
  const purge = () => {
    for (const map of [sessions, attempts, oauth]) for (const [key, entry] of map) if (entry.expires < Date.now()) map.delete(key);
  };
  const authorizationUrl = sid => {
    purge();
    // Both entry points use the same session-bound, one-time authorization.
    for (const [key, entry] of oauth) if (entry.sid === sid) oauth.delete(key);
    const state = secret();
    oauth.set(state, { sid, expires: Date.now() + 10 * 60000 });
    const params = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.redirectUri,
      response_type: 'code', scope: 'channel:manage:redemptions' + (config.chatEnabled ? ' user:read:chat' : ''), state, force_verify: 'true' });
    return 'https://id.twitch.tv/oauth2/authorize?' + params;
  };
  const cleanup = setInterval(purge, 60000);
  cleanup.unref();
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const send = (status, data) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(data));
    };
    try {
      const url = new URL(request.url, config.baseUrl);
      // No forwarded host/origin is trusted. Tailscale Serve retains the configured Host.
      const allowedHosts = new Set([new URL(config.baseUrl).host, `127.0.0.1:${config.port}`, `localhost:${config.port}`]);
      if (!allowedHosts.has(request.headers.host)) return send(403, { error: 'Неверный адрес панели.' });
      if (request.method === 'GET' && url.pathname === '/healthz') return send(200, { ok: true });
      if (request.method === 'GET' && ['/', '/app.js', '/style.css'].includes(url.pathname)) {
        const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        const content = await readFile(new URL(`public/${name}`, import.meta.url));
        response.writeHead(200, { 'Content-Type': name.endsWith('.html') ? 'text/html; charset=utf-8' :
          name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8' });
        return response.end(content);
      }
      if (request.method === 'POST' && request.headers.origin !== config.baseUrl) return send(403, { error: 'Неверный источник запроса.' });
      const sid = request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('afterchat_hp='))?.slice(13);
      const session = sid && sessions.get(sid);
      const authenticated = session && session.expires > Date.now();
      if (request.method === 'GET' && url.pathname === '/oauth/start' && !authenticated) {
        response.writeHead(303, { Location: config.baseUrl + '/' });
        return response.end();
      }
      if (request.method === 'POST' && url.pathname === '/api/login') {
        purge();
        const address = request.socket.remoteAddress;
        const attempt = attempts.get(address) || { count: 0, expires: Date.now() + 60000 };
        if (attempt.count >= 5) return send(429, { error: 'Подожди минуту перед следующим входом.' });
        attempt.count++; attempts.set(address, attempt);
        const { token } = await jsonBody(request);
        if (typeof token !== 'string' || !equal(token, config.adminToken)) throw unauthorized();
        attempts.delete(address);
        if (sid) sessions.delete(sid);
        const id = secret();
        sessions.set(id, { expires: Date.now() + 8 * 60 * 60 * 1000 });
        response.setHeader('Set-Cookie', cookie(id, 28800));
        return send(200, { ok: true });
      }
      if (request.method === 'GET' && url.pathname === '/oauth/callback') {
        const state = url.searchParams.get('state');
        const pending = oauth.get(state);
        oauth.delete(state);
        if (!authenticated || !pending || pending.expires < Date.now() || pending.sid !== sid || !url.searchParams.get('code')) {
          return send(400, { error: 'Вход Twitch отменён или устарел. Открой панель HP и повтори вход.' });
        }
        await api.exchange(url.searchParams.get('code'));
        void receiver.start();
        response.writeHead(303, { Location: config.baseUrl + '/?twitch=connected' });
        return response.end();
      }
      if (!authenticated) throw unauthorized();
      if (request.method === 'POST' && url.pathname === '/api/logout') {
        sessions.delete(sid);
        response.setHeader('Set-Cookie', cookie('', 0));
        return send(200, { ok: true });
      }
      if (request.method === 'GET' && url.pathname === '/api/status') return send(200, {
        receiver: receiver.status, recovery: receiver.recovery, publisher: publisher.status,
        orders: store.summary(), recent: store.recent(), rewardIds: [...receiver.selected()],
        authorized: Boolean(store.get('oauth')), repo: config.repo, branch: config.branch,
        redirectUri: config.redirectUri, baseUrl: config.baseUrl, mode: store.get('siteMode', 'unknown'),
        chat: receiver.chat ? { ...receiver.chat.status, ...store.chatSummary() } : { enabled: false },
        gameTime: receiver.gameTime?.status || { enabled: false }, lastCaptureFailure: store.get('lastCaptureFailure')
      });
      if ((request.method === 'GET' && url.pathname === '/oauth/start') ||
          (request.method === 'POST' && url.pathname === '/api/oauth/start')) {
        const target = authorizationUrl(sid);
        if (request.method === 'GET') {
          response.writeHead(303, { Location: target });
          return response.end();
        }
        return send(200, { url: target });
      }
      if (request.method === 'GET' && url.pathname === '/api/rewards') return send(200, { rewards: await api.rewards() });
      if (request.method === 'POST' && url.pathname === '/api/rewards') {
        const { rewardIds } = await jsonBody(request);
        if (!Array.isArray(rewardIds) || rewardIds.length > 50 || rewardIds.some(id => typeof id !== 'string')) {
          return send(400, { error: 'Выбери награды из списка.' });
        }
        const available = await api.rewards();
        if (rewardIds.some(id => !available.some(reward => reward.id === id && reward.inputRequired))) {
          return send(400, { error: 'Нужны награды с обязательным вводом текста.' });
        }
        store.set('rewardIds', [...new Set(rewardIds)]);
        void receiver.start();
        return send(200, { ok: true });
      }
      if (request.method === 'POST' && url.pathname === '/api/rewards/create') {
        const { title, cost } = await jsonBody(request);
        if (typeof title !== 'string' || !title.trim() || title.trim().length > 45 ||
            !Number.isInteger(cost) || cost < 1 || cost > 1000000000) return send(400, { error: 'Укажи название до 45 символов и целую стоимость от 1 до 1 000 000 000.' });
        const reward = await api.createReward(title.trim(), cost);
        store.set('rewardIds', [...new Set([...receiver.selected(), reward.id])]);
        void receiver.start();
        return send(200, { ok: true });
      }
      if (request.method === 'POST' && url.pathname === '/api/recover') {
        await receiver.recover();
        return send(200, { recovery: receiver.recovery });
      }
      if (request.method === 'POST' && url.pathname === '/api/activate') {
        if (!config.baseUrl.startsWith('https:')) return send(409, { error: 'Для переключения сайта настрой HTTPS-адрес панели через Tailscale Serve.' });
        if (receiver.status.state !== 'listening' || !receiver.selected().size) {
          return send(409, { error: 'Сначала подключи Twitch и выбери награды. Дождись состояния «Слушает».' });
        }
        await publisher.flush();
        if (store.summary().pending || publisher.status.state === 'error') return send(409, { error: 'Сначала дождись успешной публикации очереди.' });
        await publisher.activate(config.baseUrl);
        store.set('siteMode', 'server');
        return send(200, { ok: true });
      }
      return send(404, { error: 'Не найдено.' });
    } catch (error) {
      // Remote errors contain only a service name/status. Never return OAuth payloads or secrets.
      send(error.status === 401 ? 401 : [400, 413, 415].includes(error.status) ? error.status : 502,
        { error: error.message?.startsWith('Twitch') || error.message?.startsWith('GitHub') || error.status
          ? error.message : 'Ошибка сервиса HP. Проверь его состояние и свободное место.' });
    }
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 20000;
  server.on('close', () => clearInterval(cleanup));
  return server;
}
