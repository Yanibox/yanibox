const storageKey = 'yanibox-cassette-v1';
const capacity = 50;

function titleOf(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ').slice(0, 80) : '';
}

function timestamp(value) {
  if (/^\d{1,7}$/.test(value || '')) return Number(value);
  const match = /^(?:(\d{1,5})h)?(?:(\d{1,5})m)?(?:(\d{1,7})s)?$/.exec(value || '');
  return match ? 3600 * Number(match[1] || 0) + 60 * Number(match[2] || 0) + Number(match[3] || 0) : 0;
}

export function twitchMomentLink(value) {
  if (typeof value !== 'string' || value.length > 1000 || !/^https:\/\//i.test(value.trim())) return '';
  let link;
  try { link = new URL(value.trim()); } catch { return ''; }
  if (link.protocol !== 'https:' || link.username || link.password || link.port) return '';
  const slug = '[A-Za-z0-9_-]{1,200}';
  if (link.hostname === 'clips.twitch.tv') {
    const clip = new RegExp('^/(' + slug + ')/?$').exec(link.pathname);
    if (!clip || ['embed', 'create', 'download'].includes(clip[1].toLowerCase())) return '';
    return 'https://clips.twitch.tv/' + clip[1];
  }
  if (!['www.twitch.tv', 'twitch.tv'].includes(link.hostname)) return '';
  const clip = new RegExp('^/[A-Za-z0-9_]{1,25}/clip/(' + slug + ')/?$').exec(link.pathname);
  if (clip) return 'https://clips.twitch.tv/' + clip[1];
  const vod = /^\/videos\/(\d{1,25})\/?$/.exec(link.pathname);
  if (!vod) return '';
  const seconds = timestamp(link.searchParams.get('t'));
  return 'https://www.twitch.tv/videos/' + vod[1] + (seconds ? '?t=' + seconds + 's' : '');
}

export function mountCassette(section) {
  const form = section.querySelector('form');
  const urlField = form.elements.namedItem('moment-url');
  const titleField = form.elements.namedItem('moment-title');
  const list = section.querySelector('ul');
  const empty = section.querySelector('[data-cassette-empty]');
  const status = section.querySelector('[role="status"]');

  function read() {
    const raw = localStorage.getItem(storageKey);
    const data = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(data)) throw new Error('Invalid cassette entries');
    const seen = new Set();
    return data.slice(0, capacity).flatMap(entry => {
      const url = twitchMomentLink(entry?.url);
      const title = titleOf(entry?.title);
      if (!url || !title || seen.has(url)) return [];
      seen.add(url);
      return [{ url, title }];
    });
  }

  function render(entries) {
    empty.hidden = entries.length !== 0;
    list.replaceChildren(...entries.map(entry => {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.textContent = entry.title;
      link.href = entry.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Удалить';
      remove.setAttribute('aria-label', 'Удалить из кассеты: ' + entry.title);
      remove.addEventListener('click', () => {
        if (save(current => current.filter(moment => moment.url !== entry.url), 'Момент удалён.')) {
          (list.querySelector('button') || urlField).focus();
        }
      });
      item.append(link, ' ', remove);
      return item;
    }));
  }

  function save(update, confirmation) {
    try {
      const entries = update(read());
      if (typeof entries === 'string') { status.textContent = entries; return false; }
      localStorage.setItem(storageKey, JSON.stringify(entries));
      render(entries);
      status.textContent = confirmation;
      return true;
    } catch {
      status.textContent = 'Не удалось сохранить изменения в этом браузере.';
      return false;
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const url = twitchMomentLink(urlField.value);
    const title = titleOf(titleField.value);
    if (!url || !title) {
      status.textContent = !url ? 'Вставь HTTPS-ссылку на клип или запись Twitch.' : 'Добавь название момента.';
      (url ? titleField : urlField).focus();
      return;
    }
    const saved = save(entries => entries.some(entry => entry.url === url) ? 'Этот момент уже в кассете.'
      : entries.length >= capacity ? 'В кассете уже 50 моментов. Удали один, чтобы добавить новый.'
        : [{ url, title }, ...entries], 'Момент сохранён в этом браузере.');
    if (saved) form.reset();
  });

  function refresh() {
    try { render(read()); }
    catch {
      empty.hidden = true;
      status.textContent = 'Не удалось прочитать кассету в этом браузере.';
    }
  }
  refresh();
  window.addEventListener('storage', event => {
    if (event.key === storageKey || event.key === null) refresh();
  });
}

if (typeof document !== 'undefined') {
  const section = document.querySelector('[data-cassette]');
  if (section) mountCassette(section);
}
