// Disposable local browser fixture; no Twitch/GitHub credentials or writes.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { historyTotals } from '../game-history-data.mjs';
const root = resolve('.');
const start = Date.parse('2026-12-01T23:30:00+03:00') / 1000;
const segments = [
  { category: 'deadcells', start, end: start + 7200, streamId: '123' },
  { category: 'justchatting', start: start + 7200, end: start + 9000, streamId: '123' },
  { category: 'deadcells', start: start + 86400, end: start + 90000, streamId: '456' }
];
const history = { version: 2, segments, seconds: historyTotals({}, segments), heartbeatAt: new Date().toISOString(),
  categories: { deadcells: { name: 'Dead Cells', id: '490100', poster: 'https://static-cdn.jtvnw.net/ttv-boxart/490100-285x380.jpg' }, justchatting: { name: 'Just Chatting' } },
  archives: [{ id: '123456789', streamId: '123', title: 'Тестовый эфир', startedAt: new Date(start * 1000).toISOString(), duration: '2h30m' }] };
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = data => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)); };
  if (url.pathname === '/data/twitch-games.json') return json(history);
  if (url.pathname === '/data/game-metadata.json') return json({});
  const path = resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/games.html' : url.pathname));
  if (!path.startsWith(root + sep)) { res.writeHead(403); return res.end(); }
  try { const content = await readFile(path); res.setHeader('Content-Type', ({ '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.css': 'text/css' })[extname(path)] || 'application/octet-stream'); res.end(content); }
  catch { res.writeHead(404); res.end(); }
}).listen(8792, '127.0.0.1', () => console.log('Game preview: http://127.0.0.1:8792/games.html'));
