import test from 'node:test';
import assert from 'node:assert/strict';
import { addRedemption, film } from '../core.mjs';
import { CatalogChanged } from '../github.mjs';
import { applyMovieChange, movieChange, moscowToday, MovieConflict, publishMovieChange } from '../showcase-owner-data.mjs';

const entry = overrides => film({ title: 'Дюна (2021)', status: 'queued', viewer: 'viewer', ...overrides }, {
  id: 'twitch-order-1', created: '2026-12-02T10:00:00Z', rewardTitle: 'Заказ фильма'
});
const catalog = (...items) => ({ revision: 'r1', seen: ['order-1'], items });

test('full film creation preserves all fields and existing HP orders', () => {
  const original = catalog(entry());
  const change = movieChange(undefined, { title: 'Новый фильм', viewer: 'друг', source: 'донат', category: 'Комедия',
    status: 'planned', plannedOn: '2026-12-10', plannedTime: '21:45', rating: '8.5', runtime: '120',
    poster: 'https://example.com/poster.jpg', orderedOn: '2026-12-02', note: 'Посмотреть вместе' });
  const result = applyMovieChange(original, change);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0], original.items[0]);
  assert.equal(result.items[1].plannedTime, '21:45');
  assert.equal(result.items[1].rating, 8.5);
  assert.equal(result.items[1].runtime, 120);
  assert.equal(result.items[1].note, 'Посмотреть вместе');
  assert.deepEqual(result.seen, ['order-1']);
});

test('watched action retains Twitch identity and order date; clears planned date', () => {
  const base = entry({ status: 'planned', plannedOn: '2026-12-10', plannedTime: '21:45' });
  const result = applyMovieChange(catalog(base), movieChange(base, { status: 'watched', watchedOn: '2026-12-02' })).items[0];
  assert.equal(result.status, 'watched'); assert.equal(result.watchedOn, '2026-12-02');
  assert.equal(result.id, base.id); assert.equal(result.created, base.created); assert.equal(result.rewardTitle, base.rewardTitle);
  assert.equal(result.plannedOn, ''); assert.equal(result.plannedTime, '');
});

test('independent edits merge while same-field conflicts preserve original data', () => {
  const base = entry();
  const remote = { ...base, note: 'Правка в другой вкладке' };
  const result = applyMovieChange(catalog(remote), movieChange(base, { rating: '9' }));
  assert.equal(result.items[0].note, remote.note); assert.equal(result.items[0].rating, 9);
  assert.throws(() => applyMovieChange(catalog({ ...base, rating: 7 }), movieChange(base, { rating: '9' })), MovieConflict);
});

test('delete keeps seen and does not resurrect a deleted HP order', () => {
  const base = entry(), original = catalog(base);
  const result = applyMovieChange(original, { kind: 'delete', id: base.id, base });
  assert.equal(result.items.length, 0); assert.deepEqual(result.seen, ['order-1']);
  assert.equal(addRedemption(result, { id: 'order-1', user_input: 'Дюна' }), null);
  assert.equal(original.items.length, 1);
});

test('delete refuses a concurrently edited card and is idempotent after success', () => {
  const base = entry();
  const change = { kind: 'delete', id: base.id, base };
  assert.throws(() => applyMovieChange(catalog({ ...base, note: 'new' }), change), MovieConflict);
  const removed = catalog(); assert.equal(applyMovieChange(removed, change), removed);
});

test('saving never restores a movie that another owner deleted', () => {
  const base = entry();
  assert.throws(() => applyMovieChange(catalog(), movieChange(base, { title: 'Изменено' })), MovieConflict);
});

test('CAS retry includes a new HP order and only changes the selected movie', async () => {
  const base = entry(); let remote = catalog(base), writes = 0;
  const hp = film({ title: 'Новый заказ HP' }, { id: 'twitch-order-2', created: '2026-12-02T11:00:00Z' });
  const result = await publishMovieChange('Yanibox/yanibox', 'test', movieChange(base, { status: 'watched', watchedOn: '2026-12-02' }), {
    read: async () => ({ data: remote }),
    write: async (_repo, _token, data) => {
      writes++;
      if (writes === 1) { remote = { revision: 'r2', items: [base, hp], seen: ['order-1', 'order-2'] }; throw new CatalogChanged(); }
      remote = { ...data, revision: 'r3' }; return 'r3';
    }
  });
  assert.equal(writes, 2); assert.equal(result.items.length, 2); assert.equal(result.items[1], hp);
  assert.equal(result.items[0].status, 'watched'); assert.deepEqual(result.seen, ['order-1', 'order-2']);
});

test('a lost successful add response does not create duplicates on retry', async () => {
  let remote = catalog(), writes = 0;
  const change = movieChange(undefined, { title: 'Новый фильм', status: 'queued' });
  const result = await publishMovieChange('Yanibox/yanibox', 'test', change, {
    read: async () => ({ data: remote }),
    write: async (_repo, _token, data) => { writes++; remote = { ...data, revision: 'r2' }; throw new TypeError('Network response lost'); }
  });
  assert.equal(writes, 1); assert.equal(result.items.length, 1); assert.equal(result.items[0].id, change.id);
});

test('lost delete response retries without deleting another card', async () => {
  const base = entry(), other = { ...entry(), id: 'other' }; let remote = catalog(base, other);
  const result = await publishMovieChange('Yanibox/yanibox', 'test', { kind: 'delete', id: base.id, base }, {
    read: async () => ({ data: remote }),
    write: async (_repo, _token, data) => { remote = { ...data, revision: 'r2' }; throw new TypeError('Network'); }
  });
  assert.deepEqual(result.items.map(item => item.id), ['other']);
});

test('missing credentials and permission errors never publish or retry', async () => {
  const change = movieChange(undefined, { title: 'Новый фильм', status: 'queued' });
  await assert.rejects(publishMovieChange('Yanibox/yanibox', '', change));
  let calls = 0;
  await assert.rejects(publishMovieChange('Yanibox/yanibox', 'test', change, {
    read: async () => { calls++; throw Object.assign(new Error('Unauthorized'), { status: 401 }); }
  }));
  assert.equal(calls, 1);
});

test('Moscow date is correct around midnight and invalid film fields are rejected', () => {
  assert.equal(moscowToday(new Date('2026-12-02T21:30:00Z')), '2026-12-03');
  assert.equal(moscowToday(new Date('2026-12-02T20:30:00Z')), '2026-12-02');
  for (const fields of [{ title: ' ' }, { status: 'planned' }, { watchedOn: '2026-02-31' },
    { rating: 11 }, { runtime: 0 }, { poster: 'javascript:alert(1)' }, { status: 'bogus' }]) {
    assert.throws(() => movieChange(entry(), fields));
  }
});
