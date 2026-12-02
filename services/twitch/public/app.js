const byId = id => document.getElementById(id);
const labels = { stopped: 'Остановлен', connecting: 'Подключение', reconnecting: 'Переподключение',
  needs_login: 'Нужен вход Twitch', choose_rewards: 'Выбери награды', listening: 'Слушает', revoked: 'Подписка отозвана',
  idle: 'Ожидание', publishing: 'Публикация', error: 'Ошибка', checking: 'Сверка', ok: 'Проверено', partial: 'Частичная сверка' };
const time = value => value ? new Date(value).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }) : '—';
let authenticated = false;
let polling = false;
let rewardsLoaded = false;

async function request(path, data) {
  const response = await fetch(path, { cache: 'no-store', ...(data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  }) });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401) showLogin();
    throw new Error(result.error || 'Сервис недоступен.');
  }
  return result;
}
function showLogin() {
  authenticated = false;
  rewardsLoaded = false;
  byId('workspace').hidden = true;
  byId('login').hidden = false;
}
async function status() {
  if (polling) return;
  polling = true;
  try {
    const data = await request('/api/status');
    authenticated = true;
    byId('workspace').hidden = false;
    byId('login').hidden = true;
    byId('redirect').textContent = data.redirectUri;
    const rows = [
      ['Twitch', labels[data.receiver.state] || data.receiver.state],
      ['Награды', String(data.rewardIds.length)],
      ['Ждут публикации', String(data.orders.pending)],
      ['Последний заказ', time(data.orders.lastCapturedAt)],
      ['Последняя публикация', time(data.orders.lastPublishedAt)],
      ['GitHub', `${data.repo} · ${data.branch} · ${labels[data.publisher.state] || data.publisher.state}`],
      ['Сверка пропусков', `${labels[data.recovery.state] || data.recovery.state} · ${time(data.recovery.lastCheckedAt)}`],
      ['Последний отмеченный обрыв', time(data.receiver.gapSince)],
      ['Чат: смайлы и привязка Twitch', data.chat.enabled ? `${data.chat.pending} в очереди · ${data.chat.expired} истекли` : 'Не включён'],
      ['Учёт времени игр', data.gameTime.enabled ? `${labels[data.gameTime.state] || data.gameTime.state} · ${time(data.gameTime.lastSampleAt)}` : 'На GitHub Actions'],
      ['Сайт', data.mode === 'server' ? 'Переключён на HP' : 'Переключение ещё не выполнено из этой панели']
    ];
    byId('status').replaceChildren(...rows.flatMap(([label, value]) => {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = label; dd.textContent = value; return [dt, dd];
    }));
    byId('problem').textContent = [data.receiver.error, data.publisher.error, data.recovery.error,
      data.chat.error, data.gameTime.error, data.lastCaptureFailure ? 'Была ошибка записи на диск: ' + time(data.lastCaptureFailure) : '',
      data.recovery.unavailableRewards.length ? 'Без полной сверки: ' + data.recovery.unavailableRewards.join(', ') : ''].filter(Boolean).join(' ');
    byId('activate').disabled = data.receiver.state !== 'listening' || !data.rewardIds.length || data.orders.pending > 0;
    byId('orders').replaceChildren(...data.recent.map(order => {
      const li = document.createElement('li');
      li.textContent = `${order.title || '(пустой заказ)'} · ${order.viewer} · ${time(order.receivedAt)} · ${order.ignored ? 'Пропущен: нет названия' : order.publishedAt ? 'На GitHub' : 'В очереди публикации'}`;
      return li;
    }));
    if (data.authorized && !rewardsLoaded) {
      await loadRewards(data.rewardIds);
      rewardsLoaded = true;
    }
  } catch (error) { if (authenticated) byId('message').textContent = error.message; }
  finally { polling = false; }
}
async function loadRewards(selected) {
  const { rewards } = await request('/api/rewards');
  if (!selected) selected = (await request('/api/status')).rewardIds;
  const legend = document.createElement('legend'); legend.textContent = 'Награды';
  byId('rewards').replaceChildren(legend, ...rewards.map(reward => {
    const label = document.createElement('label'), input = document.createElement('input'), text = document.createElement('span');
    input.type = 'checkbox'; input.value = reward.id; input.checked = selected.includes(reward.id); input.disabled = !reward.inputRequired;
    text.textContent = `${reward.title} · ${reward.cost} баллов · ${reward.manageable && !reward.skipQueue ? 'Есть сверка' : 'Только новые события'}${reward.enabled ? '' : ' · выключена'}${reward.inputRequired ? '' : ' · нет ввода текста'}`;
    label.append(input, text); return label;
  }));
}
function action(id, handler, eventName = 'click') {
  byId(id).addEventListener(eventName, async event => {
    event.preventDefault();
    const button = event.submitter || event.currentTarget;
    button.disabled = true;
    byId('message').textContent = '';
    try { await handler(event); }
    catch (error) { byId('message').textContent = error.message; }
    finally { button.disabled = false; }
  });
}
action('login-form', async () => {
  const token = byId('token').value; byId('token').value = '';
  await request('/api/login', { token }); await status();
}, 'submit');
action('logout', async () => { await request('/api/logout', {}); showLogin(); });
action('connect', async () => { const { url } = await request('/api/oauth/start', {}); location.assign(url); });
action('rewards-form', async () => {
  const rewardIds = [...byId('rewards').querySelectorAll('input:checked')].map(input => input.value);
  await request('/api/rewards', { rewardIds });
  byId('message').textContent = 'Выбор сохранён. HP подключается к Twitch.';
  await status();
}, 'submit');
action('reload-rewards', async () => { await loadRewards(); rewardsLoaded = true; });
action('create-reward', async event => {
  const data = new FormData(event.currentTarget);
  if (!confirm('Создать новую награду в Twitch? Существующие награды останутся.')) return;
  await request('/api/rewards/create', { title: data.get('title'), cost: Number(data.get('cost')) });
  event.currentTarget.reset(); await loadRewards(); await status();
  byId('message').textContent = 'Новая награда создана и выбрана для приёма заказов.';
}, 'submit');
action('activate', async () => {
  await request('/api/activate', {}); await status();
  byId('message').textContent = 'Настройка сохранена на GitHub. Дождись публикации сайта и перезагрузи старые вкладки админки.';
});
action('recover', async () => { await request('/api/recover', {}); await status(); });
void status();
setInterval(() => { if (authenticated) void status(); }, 5000);
