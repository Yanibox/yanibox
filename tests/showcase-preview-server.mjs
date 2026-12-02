// Local, in-memory fixture for browser checks. No real GitHub or Twitch writes.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { film } from '../core.mjs';
const root = resolve('.');
let state = { revision: 'preview-1', seen: ['preview-order'], items: [
  film({ title: 'Дюна (2021)', viewer: 'Тестовый зритель', status: 'queued' }, { id: 'twitch-preview-order', created: '2026-12-01T10:00:00Z' }),
  film({ title: 'Матрица (1999)', status: 'watched', watchedOn: '2026-12-01', rating: 9 }, { id: 'preview-watched', created: '2026-12-01T10:00:00Z' })
] };
const shim = `export class CatalogChanged extends Error {}
export async function checkOwner(repo,token) {if(token!=='preview-only')throw Error('Use preview-only');}
export async function readGithub() {return {data:await (await fetch('/mock/catalog')).json()};}
export async function writeGithub(repo,token,data) {const r=await fetch('/mock/catalog',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});if(r.status===409)throw new CatalogChanged();return (await r.json()).revision;}`;
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  res.setHeader('Cache-Control', 'no-store');
  const json = (value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  if (url.pathname === '/mock/catalog' && req.method === 'POST') {
    let body = ''; for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    if (data.revision !== state.revision) return json({}, 409);
    state = { ...data, revision: crypto.randomUUID() }; return json(state);
  }
  if (['/mock/catalog', '/data/movies.json'].includes(url.pathname)) return json(state);
  if (url.pathname === '/data/movie-info.json') return json({ records: {} });
  if (url.pathname === '/data/rating-config.json') return json(null);
  if (url.pathname === '/github.mjs') { res.setHeader('Content-Type', 'text/javascript'); return res.end(shim); }
  const path = resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/films.html' : url.pathname));
  if (!path.startsWith(root + sep)) return json({}, 403);
  try {
    const content = await readFile(path);
    const types = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.css': 'text/css' };
    res.setHeader('Content-Type', types[extname(path)] || 'application/octet-stream'); res.end(content);
  } catch { json({}, 404); }
}).listen(8791, '127.0.0.1', () => console.log('Showcase fixture: http://127.0.0.1:8791/films.html; token: preview-only'));
