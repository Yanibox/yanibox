import { gameKey } from './games-data.mjs';

export const moscowDay = seconds => new Date((seconds + 10800) * 1000).toISOString().slice(0, 10);
export function mergeSegments(...lists) {
  const sorted = lists.flat().filter(s => s && typeof s.category === 'string' &&
    Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .map(s => ({ category: s.category, start: s.start, end: s.end, streamId: String(s.streamId || '') }))
    .sort((a, b) => a.category.localeCompare(b.category) || a.streamId.localeCompare(b.streamId) || a.start - b.start);
  const merged = [];
  for (const segment of sorted) {
    const last = merged.at(-1);
    if (last && last.category === segment.category && last.streamId === segment.streamId && segment.start <= last.end) last.end = Math.max(last.end, segment.end);
    else merged.push({ ...segment });
  }
  return merged.sort((a, b) => a.start - b.start);
}
export function historyTotals(legacy = {}, segments = []) {
  const seconds = { ...legacy };
  for (const s of mergeSegments(segments)) seconds[s.category] = (Object.hasOwn(seconds, s.category) ? seconds[s.category] : 0) + s.end - s.start;
  return seconds;
}
export function mergeHistory(remote, local) {
  const segments = mergeSegments(remote.segments || [], local.segments || []);
  const legacySeconds = { ...(remote.legacySeconds || (!remote.version ? remote.seconds : {}) || {}) };
  for (const [key, count] of Object.entries(local.legacySeconds || (!local.version ? local.seconds : {}) || {})) legacySeconds[key] = Math.max(Object.hasOwn(legacySeconds, key) ? legacySeconds[key] : 0, count);
  return { ...remote, ...local, version: 2, startedAt: remote.startedAt || local.startedAt,
    categories: { ...remote.categories, ...local.categories }, legacySeconds, segments,
    seconds: historyTotals(legacySeconds, segments) };
}
export function dayIntervals(segments, from = '', to = '') {
  const result = [];
  for (const segment of mergeSegments(segments)) {
    let start = segment.start;
    while (start < segment.end) {
      const day = moscowDay(start);
      const midnight = Date.parse(day + 'T00:00:00+03:00') / 1000 + 86400;
      const end = Math.min(segment.end, midnight);
      if ((!from || day >= from) && (!to || day <= to)) result.push({ ...segment, start, end, day, seconds: end - start });
      start = end;
    }
  }
  return result;
}
export function historyGames(history, plans = [], from = '', to = '', metadata = {}) {
  const intervals = dayIntervals(history.segments || [], from, to);
  const keys = new Set([...Object.keys(history.categories || {}), ...Object.keys(history.seconds || {}), ...intervals.map(s => s.category)]);
  return [...keys].map(key => {
    const category = history.categories?.[key] || { name: key };
    const plan = plans.find(p => gameKey(p.twitchCategory) === key || gameKey(p.title) === gameKey(category.name));
    const sessions = intervals.filter(s => s.category === key);
    const total = sessions.reduce((sum, s) => sum + s.seconds, 0);
    return { ...metadata[gameKey(category.name)], ...plan,
      averageMinutes: plan?.averageMinutes || metadata[gameKey(category.name)]?.averageMinutes || null,
      id: key, title: category.name || plan?.title || key,
      poster: category.poster || plan?.poster || '', seconds: from || to ? total : Object.hasOwn(history.seconds || {}, key) ? history.seconds[key] : total,
      sessions, days: new Set(sessions.map(s => s.day)).size,
      lastAt: sessions.length ? Math.max(...sessions.map(s => s.end - 1)) : 0,
      firstAt: sessions.length ? Math.min(...sessions.map(s => s.start)) : 0 };
  }).filter(game => !(from || to) || game.sessions.length);
}
