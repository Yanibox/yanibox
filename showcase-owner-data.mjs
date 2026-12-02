import { film, posterUrl, statuses, viewingDate } from './core.mjs';
import { CatalogChanged, readGithub, writeGithub } from './github.mjs';

export const movieFields = ['title', 'viewer', 'source', 'category', 'status', 'rating', 'runtime',
  'poster', 'autoPoster', 'note', 'watchedOn', 'orderedOn', 'plannedOn', 'plannedTime'];
export class MovieConflict extends Error {}

export function moscowToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Moscow',
    year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = type => parts.find(part => part.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function validateMovie(values) {
  if (!String(values.title ?? '').trim()) throw new Error('Введи название фильма.');
  if (!Object.hasOwn(statuses, values.status)) throw new Error('Выбери статус фильма.');
  if (values.status === 'planned' && !viewingDate(values.plannedOn)) throw new Error('Укажи дату показа.');
  for (const key of ['orderedOn', 'watchedOn']) {
    if (values[key] && !viewingDate(values[key])) throw new Error('Проверь дату заказа или просмотра.');
  }
  if (values.plannedTime && values.status === 'planned' && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(values.plannedTime)) throw new Error('Проверь время показа.');
  if (values.poster && !posterUrl(values.poster)) throw new Error('Для постера нужна HTTPS-ссылка на изображение.');
  const rating = Number(values.rating);
  if (values.rating !== '' && values.rating != null && (!Number.isFinite(rating) || rating < 0 || rating > 10)) throw new Error('Оценка должна быть от 0 до 10.');
  if (values.runtime !== '' && values.runtime != null &&
      (!Number.isInteger(Number(values.runtime)) || Number(values.runtime) < 1 || Number(values.runtime) > 1440)) throw new Error('Укажи длительность от 1 до 1440 минут.');
}

export function movieChange(base, values) {
  const combined = { ...base, ...values };
  validateMovie(combined);
  const item = film(combined, base);
  return { kind: base ? 'edit' : 'add', id: item.id, base, item };
}

// Rebase only the fields the owner changed onto the latest catalogue.
export function applyMovieChange(data, change) {
  const latest = data.items.find(item => item.id === change.id);
  if (change.kind === 'delete') {
    if (!latest) return data;
    if (JSON.stringify(latest) !== JSON.stringify(change.base)) throw new MovieConflict('Фильм изменён в другой вкладке. Открой свежую карточку и повтори удаление.');
    // Keep seen IDs, so HP cannot resurrect a deleted Twitch order.
    return { ...data, items: data.items.filter(item => item.id !== change.id) };
  }
  if (change.kind === 'add') {
    if (latest) {
      if (JSON.stringify(latest) === JSON.stringify(change.item)) return data;
      throw new MovieConflict('Фильм с таким идентификатором уже существует.');
    }
    return { ...data, items: [...data.items, change.item] };
  }
  if (!latest) throw new MovieConflict('Фильм уже удалён. Закрой редактор и обнови витрину.');
  const updated = { ...latest };
  for (const key of movieFields) {
    if (change.item[key] === change.base[key]) continue;
    if (latest[key] !== change.base[key] && latest[key] !== change.item[key]) throw new MovieConflict('Это поле фильма уже изменено в другой вкладке. Твои правки оставлены в форме; закрой её и открой свежую карточку для сравнения.');
    updated[key] = change.item[key];
  }
  if (JSON.stringify(updated) === JSON.stringify(latest)) return data;
  return { ...data, items: data.items.map(item => item.id === change.id ? updated : item) };
}

export async function publishMovieChange(repo, token, change, adapters = {}) {
  if (!token) throw new Error('Включи режим владельца.');
  const read = adapters.read || readGithub, write = adapters.write || writeGithub;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { data } = await read(repo, token, 'main');
      const updated = applyMovieChange(data, change);
      if (updated === data) return data;
      const revision = await write(repo, token, updated);
      return { ...updated, revision };
    } catch (error) {
      if (attempt === 2 || !(error instanceof CatalogChanged || error instanceof TypeError || error.status >= 500)) throw error;
    }
  }
}
