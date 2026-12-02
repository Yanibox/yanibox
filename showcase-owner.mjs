import { element, statuses } from './core.mjs';
import { checkOwner, readGithub } from './github.mjs';
import { movieChange, moscowToday, MovieConflict, publishMovieChange } from './showcase-owner-data.mjs';

const repo = 'Yanibox/yanibox';
const editorFields = ['title', 'viewer', 'source', 'category', 'status', 'rating', 'runtime',
  'poster', 'note', 'watchedOn', 'orderedOn', 'plannedOn', 'plannedTime'];

export function ownerTools(onChange, onCatalog) {
  const byId = id => document.getElementById(id);
  const toggle = byId('owner-toggle'), add = byId('owner-add');
  const dialog = byId('owner-dialog'), title = byId('owner-title');
  const message = byId('owner-message'), feedback = byId('owner-feedback');
  const login = byId('owner-login'), editor = byId('owner-editor');
  const fields = editor.elements;
  let token = '', active, busy = false, stagedChange, stagedValues;

  for (const [value, label] of Object.entries(statuses)) fields.status.add(new Option(label, value));
  function updateDates(defaultDate = false) {
    const planned = fields.status.value === 'planned', watched = fields.status.value === 'watched';
    byId('owner-plan').hidden = !planned;
    fields.plannedOn.required = planned;
    fields.plannedOn.disabled = fields.plannedTime.disabled = !planned;
    byId('owner-watched').hidden = !watched;
    fields.watchedOn.disabled = !watched;
    if (defaultDate && watched && !fields.watchedOn.value) fields.watchedOn.value = moscowToday();
  }
  fields.status.addEventListener('change', () => updateDates(true));

  function open(item, preset) {
    if (busy) return;
    active = item;
    stagedChange = stagedValues = undefined;
    title.textContent = item ? 'Редактировать фильм' : token ? 'Добавить фильм' : 'Режим владельца';
    message.textContent = '';
    login.hidden = Boolean(token);
    editor.hidden = !token;
    if (token) {
      editor.reset();
      for (const field of editorFields) fields[field].value = item?.[field] ?? '';
      fields.status.value = preset || item?.status || 'queued';
      byId('owner-delete').hidden = !item;
      byId('owner-reward').textContent = item?.rewardTitle ? 'Награда Twitch: ' + item.rewardTitle : '';
      updateDates(Boolean(preset));
    }
    dialog.showModal();
    if (token) (preset === 'planned' ? fields.plannedOn : fields.title).focus();
  }
  function updateOwner() {
    toggle.textContent = token ? 'Выйти из режима владельца' : 'Режим владельца';
    toggle.setAttribute('aria-pressed', String(Boolean(token)));
    add.hidden = !token;
    byId('owner-controls-hint').hidden = !token;
    onChange();
  }
  toggle.addEventListener('click', () => {
    if (busy) return;
    if (!token) return open();
    token = ''; active = undefined;
    feedback.textContent = 'Режим владельца выключен.';
    updateOwner();
  });
  add.addEventListener('click', () => open());

  async function run(action) {
    if (busy) return;
    busy = true;
    toggle.disabled = add.disabled = true;
    editor.inert = login.inert = true;
    if (dialog.open) message.textContent = 'Сохраняем на GitHub…';
    feedback.textContent = 'Сохраняем на GitHub…';
    onChange();
    try { await action(); }
    catch (error) {
      if (error instanceof MovieConflict && token) {
        try { onCatalog((await readGithub(repo, token, 'main')).data, false); } catch { /* Keep the editable draft. */ }
      }
      feedback.textContent = error.message;
      if (dialog.open) message.textContent = error.message;
    } finally {
      busy = false;
      toggle.disabled = add.disabled = false;
      editor.inert = login.inert = false;
      onChange();
    }
  }
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  byId('owner-close').addEventListener('click', () => { if (!busy) dialog.close(); });
  byId('owner-login-close').addEventListener('click', () => { if (!busy) dialog.close(); });

  login.addEventListener('submit', event => {
    event.preventDefault();
    const candidate = login.elements.credential.value.trim();
    login.elements.credential.value = '';
    void run(async () => {
      await checkOwner(repo, candidate);
      const { data } = await readGithub(repo, candidate, 'main');
      token = candidate;
      dialog.close();
      onCatalog(data, false);
      feedback.textContent = 'Режим владельца включён. Управление доступно на карточках.';
      updateOwner();
    });
  });
  async function publish(action, text) {
    const data = await publishMovieChange(repo, token, action);
    onCatalog(data, true);
    feedback.textContent = text + ' Сохранено на GitHub; публичная витрина обновится после публикации.';
    if (dialog.open) dialog.close();
  }
  editor.addEventListener('submit', event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(editor));
    values.watchedOn = values.status === 'watched' ? values.watchedOn || moscowToday() : '';
    if (active && values.title.trim() !== active.title) values.autoPoster = '';
    let change;
    try {
      const signature = JSON.stringify(values);
      if (!stagedChange || stagedValues !== signature) {
        stagedChange = movieChange(active, values);
        stagedValues = signature;
      }
      change = stagedChange;
    }
    catch (error) { message.textContent = error.message; return; }
    void run(() => publish(change, active ? 'Фильм обновлён.' : 'Фильм добавлен.'));
  });
  function remove(item) {
    if (busy || !token || !confirm(`Удалить «${item.title}» из витрины? Заказ с этим ID повторно не добавится с HP.`)) return;
    void run(() => publish({ kind: 'delete', id: item.id, base: item }, 'Фильм удалён.'));
  }
  byId('owner-delete').addEventListener('click', () => { if (active) remove(active); });

  return {
    get active() { return Boolean(token); },
    get busy() { return busy; },
    async readCatalog() { return token ? (await readGithub(repo, token, 'main')).data : null; },
    forMovie(item) {
      if (!token) return null;
      const actions = element('div', null, 'owner-card-actions');
      const button = (label, action, className = '') => {
        const node = element('button', label, 'quiet-button ' + className);
        node.type = 'button'; node.disabled = busy;
        node.addEventListener('click', action);
        return node;
      };
      if (item.status !== 'watched') actions.append(button('✓ Посмотрели', () => {
        const change = movieChange(item, { status: 'watched', watchedOn: item.watchedOn || moscowToday() });
        void run(() => publish(change, 'Фильм отмечен просмотренным.'));
      }, 'owner-watched-button'));
      if (item.status === 'queued') actions.append(button('Запланировать', () => open(item, 'planned')));
      if (item.status !== 'queued') actions.append(button('В очередь', () => {
        const change = movieChange(item, { status: 'queued', watchedOn: '' });
        void run(() => publish(change, 'Фильм возвращён в очередь.'));
      }));
      actions.append(button('Изменить', () => open(item)), button('Удалить', () => remove(item), 'owner-danger'));
      return actions;
    }
  };
}
