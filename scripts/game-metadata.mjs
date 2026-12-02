import { gameKey } from '../games-data.mjs';

export function* csvRows(text) {
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(cell.replace(/\r$/, '')); cell = '';
      if (c === '\n') { yield row; row = []; }
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); yield row; }
}
export function matchAverages(csv, names) {
  const wanted = new Set(names.map(gameKey)), result = {};
  const rows = csvRows(csv), header = rows.next().value || [];
  const nameIndex = header.indexOf('name'), mainIndex = header.indexOf('main');
  if (nameIndex < 0 || mainIndex < 0) throw new Error('Unrecognized HLTB dataset');
  for (const row of rows) {
    const key = gameKey(row[nameIndex] || '');
    const minutes = Math.round(Number(row[mainIndex]) * 60);
    if (wanted.has(key) && minutes > 0 && minutes < 1000000 && !result[key]) result[key] = {
      averageMinutes: minutes, source: 'HowLongToBeat / PlayMyData', datasetYear: 2024
    };
  }
  return result;
}
export async function buildGameMetadata(history, plans, cacheUrl, fetcher = fetch) {
  let records = {};
  if (cacheUrl) try {
    const response = await fetcher(cacheUrl, { signal: AbortSignal.timeout(8000) });
    if (response.ok) records = await response.json();
  } catch { /* Rebuild metadata if no previous artifact is available. */ }
  const names = Object.values(history.categories || {}).map(g => g.name).filter(Boolean);
  const pending = names.filter(name => !plans.some(p => gameKey(p.twitchCategory || p.title) === gameKey(name) && p.averageMinutes) &&
    Date.now() - (records[gameKey(name)]?.checkedAt || 0) > 30 * 86400000);
  if (pending.length) try {
    const response = await fetcher('https://raw.githubusercontent.com/riccardoRubei/MSR2024-Data-Showcase/main/final_dataset/all_games_PC.csv', { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error('HLTB dataset unavailable');
    const found = matchAverages(await response.text(), pending);
    for (const name of pending) records[gameKey(name)] = { ...records[gameKey(name)], ...found[gameKey(name)], checkedAt: Date.now() };
  } catch { console.log('Game averages unavailable; keeping previous values.'); }
  return records;
}
