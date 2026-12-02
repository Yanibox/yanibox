export function checkReceiverConfig(value) {
  if (value?.mode === 'browser') return { mode: 'browser', dashboardUrl: '' };
  if (value?.mode !== 'server') throw new Error('Неизвестный режим приёма заказов.');
  const url = new URL(value.dashboardUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Неверный адрес панели HP.');
  }
  return { mode: 'server', dashboardUrl: url.origin };
}

export async function loadReceiverConfig(fetcher = fetch) {
  const response = await fetcher(new URL('data/twitch-service.json', import.meta.url), {
    cache: 'no-store', signal: AbortSignal.timeout(8000)
  });
  // An old deployment without the new configuration remains compatible.
  if (response.status === 404) return { mode: 'browser', dashboardUrl: '' };
  if (!response.ok) throw new Error('Не удалось проверить режим приёма Twitch. Обнови страницу.');
  return checkReceiverConfig(await response.json());
}
