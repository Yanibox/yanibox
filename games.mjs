import { element, posterUrl } from './core.mjs';
import { checkGames, gameDuration, gameKey } from './games-data.mjs';
import { historyGames } from './game-history-data.mjs';

const $ = id => document.getElementById(id);
const date = new Intl.DateTimeFormat('ru', { dateStyle: 'long', timeZone: 'Europe/Moscow' });
const clock = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
let history = {}, plans = [], metadata = {}, vodArt = {}, selected = '', loading = false;
const formatDate = seconds => seconds ? date.format(seconds * 1000) : 'Нет точной даты';
function link(text, href) { const a = element('a', text); a.href = href; return a; }
function average(game) {
  return link('Сюжет: ' + gameDuration(game.averageMinutes) + ' ↗', game.hltbId ? 'https://howlongtobeat.com/game/' + game.hltbId : 'https://howlongtobeat.com/?q=' + encodeURIComponent(game.title));
}
function games() { return historyGames(history, plans, $('games-from').value, $('games-to').value, metadata); }
function openGame(key) {
  selected = key;
  const game = games().find(g => g.id === key);
  if (!game) return;
  $('game-detail-title').textContent = game.title;
  $('game-detail-summary').replaceChildren(element('p', 'На стримах: ' + gameDuration(game.seconds / 60)), average(game));
  const days = new Map();
  for (const session of game.sessions) {
    if (!days.has(session.day)) days.set(session.day, []);
    days.get(session.day).push(session);
  }
  $('game-days').replaceChildren(...[...days].sort(([a], [b]) => b.localeCompare(a)).map(([day, sessions]) => {
    const section = element('section', null, 'game-day');
    const total = sessions.reduce((sum, s) => sum + s.seconds, 0);
    section.append(element('h3', formatDate(Date.parse(day + 'T12:00:00+03:00') / 1000)), element('p', 'Всего: ' + gameDuration(total / 60)));
    for (const s of sessions.sort((a, b) => a.start - b.start)) {
      const endClock = new Date((s.end + 10800) * 1000).toISOString().slice(11, 16) === '00:00' ? '24:00' : clock.format(s.end * 1000);
      const row = element('p', `${clock.format(s.start * 1000)}–${endClock} · ${gameDuration(s.seconds / 60)}`);
      const vod = history.archives?.find(v => v.streamId && v.streamId === s.streamId && /^\d+$/.test(v.id));
      if (vod) row.append(' · ', link('Запись ↗', 'https://www.twitch.tv/videos/' + vod.id + '?t=' + Math.max(0, Math.floor(s.start - Date.parse(vod.startedAt) / 1000)) + 's'));
      section.append(row);
    }
    return section;
  }));
  if (!days.size) $('game-days').append(element('p', 'Для старого общего счётчика разбивка по дням не сохранилась.'));
  if (!$('game-detail').open) $('game-detail').showModal();
}
function card(game) {
  const item = element('li', null, 'game-card');
  const button = element('button', null, 'game-open');
  const art = element('div', null, 'game-cover');
  art.append(element('span', game.title.slice(0, 1)));
  const poster = posterUrl(game.poster);
  if (poster) { const img = element('img'); img.src = poster; img.alt = ''; img.loading = 'lazy'; img.addEventListener('error', () => img.remove(), { once: true }); art.append(img); }
  const content = element('div', null, 'game-details');
  content.append(element('h2', game.title), element('p', gameDuration(game.seconds / 60), 'game-total'),
    element('p', `Дней: ${game.days} · Последний: ${formatDate(game.lastAt)}`, 'hint'), element('span', 'Подробнее по дням →', 'game-more'));
  button.append(art, content); button.addEventListener('click', () => { location.hash = 'game=' + encodeURIComponent(game.id); openGame(game.id); });
  item.append(button, average(game));
  return item;
}
function archiveCard(video) {
  const item = element('li', null, 'game-card archive-card');
  const anchor = link('', 'https://www.twitch.tv/videos/' + video.id);
  anchor.className = 'archive-open';
  const cover = element('div', null, 'game-cover archive-cover');
  cover.append(element('span', '▶'));
  const poster = posterUrl(video.thumbnail || vodArt[video.id]);
  if (poster) {
    const img = element('img'); img.src = poster; img.alt = ''; img.loading = 'lazy';
    img.addEventListener('error', () => img.remove(), { once: true }); cover.append(img);
  }
  cover.append(element('span', String(video.duration || '').replace(/h/g, ' ч ').replace(/m/g, ' мин ').replace(/\d+s$/, '').trim(), 'archive-duration'));
  const details = element('div', null, 'game-details');
  details.append(element('p', formatDate(Date.parse(video.startedAt) / 1000), 'archive-date'),
    element('h3', video.title), element('span', 'Смотреть запись ↗', 'game-more'));
  anchor.append(cover, details); item.append(anchor); return item;
}
function render() {
  const all = games();
  const term = gameKey($('games-search').value);
  const list = all.filter(g => gameKey(g.title).includes(term));
  const sorters = { recent: (a, b) => b.lastAt - a.lastAt, time: (a, b) => b.seconds - a.seconds,
    title: (a, b) => a.title.localeCompare(b.title, 'ru'), days: (a, b) => b.days - a.days };
  list.sort(sorters[$('games-sort').value]);
  $('games-cards').replaceChildren(...list.map(card));
  $('games-summary').textContent = `${list.length} из ${all.length} · ${gameDuration(list.reduce((n, g) => n + g.seconds, 0) / 60)}`;
  $('games-message').textContent = list.length ? '' : Object.keys(history.categories || {}).length ? 'По этим фильтрам ничего не найдено.' : 'История появится после первых наблюдений на стриме. Игры из прежнего списка сохранены в «Планах».';
  if (!all.length && history.archives?.length && !$('games-search').value && !$('games-from').value && !$('games-to').value) {
    $('games-message').textContent = '';
    $('games-summary').textContent = `${history.archives.length} недавних эфиров`;
  }
  $('games-updated').textContent = history.heartbeatAt ? 'HP: последнее наблюдение ' + new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Moscow' }).format(new Date(history.heartbeatAt)) : 'Ожидаем запуск сбора на HP.';
  if (history.heartbeatAt && Date.now() - Date.parse(history.heartbeatAt) > 10 * 60000) $('games-updated').textContent += ' · данные давно не обновлялись';
  if ($('game-detail').open) openGame(selected);
}
function selectTab(tab) {
  $('game-history').hidden = tab === 'plans'; $('game-plans').hidden = tab !== 'plans';
  for (const button of [$('history-tab'), $('plans-tab')]) button.setAttribute('aria-pressed', String(button.id === (tab === 'plans' ? 'plans-tab' : 'history-tab')));
}
$('history-tab').addEventListener('click', () => { location.hash = ''; selectTab('history'); });
$('plans-tab').addEventListener('click', () => { location.hash = 'plans'; selectTab('plans'); });
$('game-detail-close').addEventListener('click', () => $('game-detail').close());
$('game-detail').addEventListener('close', () => { if (location.hash.startsWith('#game=')) window.history.replaceState(null, '', location.pathname + location.search); });
function readHash() { const key = location.hash.slice(1); selectTab(key === 'plans' ? 'plans' : 'history'); if (key.startsWith('game=')) { try { openGame(decodeURIComponent(key.slice(5))); } catch {} } }
window.addEventListener('hashchange', readHash);
for (const id of ['games-search', 'games-sort', 'games-from', 'games-to']) $(id).addEventListener(id === 'games-search' ? 'input' : 'change', render);
async function load(path) { const r = await fetch('data/' + path, { cache: 'no-cache' }); if (!r.ok) throw new Error('Не удалось загрузить историю.'); return r.json(); }
async function loadHistory() {
  if (location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') try {
    const response = await fetch('https://raw.githubusercontent.com/Yanibox/yanibox/twitch-game-history/twitch-games.json?t=' + Math.floor(Date.now() / 120000), { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
    if (response.ok) return await response.json();
  } catch { /* The published snapshot remains available if GitHub is unreachable. */ }
  return load('twitch-games.json');
}
async function refresh() {
  if (loading) return; loading = true;
  try {
    const results = await Promise.allSettled([loadHistory(), load('games.json'), load('game-metadata.json'), load('twitch-vod-art.json')]);
    if (results[0].status === 'rejected') throw results[0].reason;
    history = results[0].value;
    if (results[1].status === 'fulfilled') plans = checkGames(results[1].value);
    if (results[2].status === 'fulfilled') metadata = results[2].value;
    if (results[3].status === 'fulfilled') vodArt = results[3].value;
    render(); readHash();
    $('game-archives').replaceChildren(...(history.archives || []).filter(v => /^\d+$/.test(v.id)).map(archiveCard));
    $('archives-section').hidden = !history.archives?.length;
  } catch (error) { $('games-message').textContent = error.message; }
  finally { loading = false; }
}
await refresh();
setInterval(() => { if (!document.hidden) void refresh(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
