import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../store.mjs';
import { Publisher } from '../publisher.mjs';
import { Receiver } from '../receiver.mjs';
import { addRedemption } from '../../../core.mjs';
import { config, event, emptyCatalog, fixture, fileResponse } from './helpers.mjs';

test('orders and rotating tokens survive restart, duplicate event is ignored', t => {
  const { dir, store } = fixture(t);
  store.set('oauth', { access_token: 'secret', refresh_token: 'refresh' });
  assert.equal(store.capture(event()), true);
  assert.equal(store.capture(event()), false);
  store.close();
  const reopened = new Store(dir);
  try {
    assert.equal(reopened.pending().length, 1);
    assert.equal(reopened.get('oauth').refresh_token, 'refresh');
    reopened.published(['order-1']);
    assert.equal(reopened.pending().length, 0);
    assert.equal(reopened.capture(event()), false);
  } finally { reopened.close(); }
});

test('wrong channel and unselected rewards are rejected; empty title is recorded but not published', t => {
  const { store } = fixture(t); store.set('rewardIds', ['reward-1']);
  const receiver = new Receiver(config(), store, {});
  assert.equal(receiver.capture(event('wrong', { broadcaster_user_id: '999' })), false);
  assert.equal(receiver.capture(event('wrong', { reward: { id: 'other' } })), false);
  assert.equal(receiver.capture(event('blank', { user_input: '  ' })), true);
  assert.equal(store.pending().length, 0);
  assert.equal(store.summary().ignored, 1);
});

test('publishing retries CAS conflict and preserves owner edits plus concurrent orders', async t => {
  const { store } = fixture(t); store.capture(event());
  const existing = addRedemption(emptyCatalog(), event('other'));
  existing.items[0].note = 'Правка владельца';
  let gets = 0, puts = 0, result;
  const publisher = new Publisher(config(), store, async (_url, options) => {
    if (options.method !== 'PUT') return fileResponse(++gets === 1 ? emptyCatalog() : existing, 'sha-' + gets);
    const body = JSON.parse(options.body); puts++;
    if (puts === 1) return Response.json({}, { status: 409 });
    assert.equal(body.sha, 'sha-2');
    result = JSON.parse(Buffer.from(body.content, 'base64'));
    return Response.json({ content: { sha: 'new' } });
  });
  await Promise.all([publisher.flush(), publisher.flush()]);
  assert.equal(puts, 2);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].note, 'Правка владельца');
  assert.equal(store.summary().pending, 0);
});

test('ambiguous successful PUT is reconciled after restart without duplicate order', async t => {
  const { store } = fixture(t); store.capture(event());
  let remote = emptyCatalog(), puts = 0;
  const fetcher = async (_url, options) => {
    if (options.method !== 'PUT') return fileResponse(remote);
    puts++; remote = JSON.parse(Buffer.from(JSON.parse(options.body).content, 'base64'));
    throw new Error('Socket lost after remote commit');
  };
  await new Publisher(config(), store, fetcher).flush();
  assert.equal(store.summary().pending, 1);
  await new Publisher(config(), store, fetcher).flush();
  assert.equal(store.summary().pending, 0);
  assert.equal(puts, 1);
  assert.equal(remote.items.length, 1);
});

test('deleted order with seen ID is never resurrected', async t => {
  const { store } = fixture(t); store.capture(event());
  const remote = { ...emptyCatalog(), seen: ['order-1'] };
  await new Publisher(config(), store, async (_url, options) => {
    assert.notEqual(options.method, 'PUT'); return fileResponse(remote);
  }).flush();
  assert.equal(store.summary().pending, 0);
});

test('GitHub rate limit retains durable queue and delays retry', async t => {
  const { store } = fixture(t); store.capture(event()); let calls = 0;
  const publisher = new Publisher(config(), store, async () => {
    calls++; return Response.json({}, { status: 429, headers: { 'Retry-After': '120' } });
  });
  await publisher.flush(); await publisher.flush();
  assert.equal(calls, 1);
  assert.equal(store.summary().pending, 1);
  assert.ok(publisher.status.retryAt > Date.now() + 100000);
});

test('malformed catalogue is never overwritten', async t => {
  const { store } = fixture(t); store.capture(event());
  const publisher = new Publisher(config(), store, async (_url, options) => {
    assert.notEqual(options.method, 'PUT'); return fileResponse({ broken: true });
  });
  await publisher.flush();
  assert.equal(store.summary().pending, 1);
  assert.equal(publisher.status.state, 'error');
});
