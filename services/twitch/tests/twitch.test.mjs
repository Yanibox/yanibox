import test from 'node:test';
import assert from 'node:assert/strict';
import { TwitchApi } from '../twitch-api.mjs';
import { Receiver } from '../receiver.mjs';
import { config, event, fixture, Socket, tick } from './helpers.mjs';

test('concurrent 401 responses trigger one refresh, rotating token is persisted', async t => {
  const { store } = fixture(t); store.set('oauth', { access_token: 'old', refresh_token: 'old-refresh' });
  let refreshed = 0;
  const api = new TwitchApi(config(), store, async (url, options) => {
    if (url.endsWith('/oauth2/token')) {
      refreshed++; await tick();
      assert.equal(options.body.get('refresh_token'), 'old-refresh');
      return Response.json({ access_token: 'new', refresh_token: 'new-refresh' });
    }
    return options.headers.Authorization.endsWith('old') ? Response.json({}, { status: 401 }) : Response.json({ data: [] });
  });
  await Promise.all([api.helix('a'), api.helix('b')]);
  assert.equal(refreshed, 1); assert.equal(store.get('oauth').refresh_token, 'new-refresh');
});

test('wrong broadcaster OAuth callback does not replace working credentials', async t => {
  const { store } = fixture(t); store.set('oauth', { access_token: 'working', refresh_token: 'refresh' });
  const api = new TwitchApi(config(), store, async url => url.endsWith('/token')
    ? Response.json({ access_token: 'new', refresh_token: 'new-refresh' })
    : Response.json({ client_id: 'testclient', user_id: '999', scopes: ['channel:manage:redemptions'] }));
  await assert.rejects(api.exchange('code'));
  assert.equal(store.get('oauth').access_token, 'working');
});

test('invalid refresh token requires new authorization; transient refresh failure preserves credentials', async t => {
  const { store } = fixture(t); store.set('oauth', { access_token: 'old', refresh_token: 'refresh' });
  let status = 503;
  const api = new TwitchApi(config(), store, async () => Response.json({}, { status }));
  await assert.rejects(api.refresh()); assert.ok(store.get('oauth'));
  status = 400;
  await assert.rejects(api.refresh()); assert.equal(store.get('oauth'), null);
});

test('backfill paginates Helix results and normalizes broadcaster_id for EventSub capture', async t => {
  const { store } = fixture(t); store.set('oauth', { access_token: 'token' }); store.set('rewardIds', ['reward-1']);
  let pages = 0;
  const api = new TwitchApi(config(), store, async url => {
    const params = new URL(url).searchParams; pages++;
    assert.equal(params.get('status'), 'UNFULFILLED');
    assert.equal(params.get('first'), '50');
    const item = event('page-' + pages); delete item.broadcaster_user_id; item.broadcaster_id = '123';
    return Response.json(params.has('after') ? { data: [item], pagination: {} } : { data: [item], pagination: { cursor: 'next' } });
  });
  const receiver = new Receiver(config(), store, api);
  await api.recover('reward-1', item => receiver.capture(item));
  assert.equal(pages, 2); assert.equal(store.pending().length, 2);
});

test('socket captures once, transfers reconnect session without duplicate subscription, stops cleanly', async t => {
  const { store } = fixture(t); store.set('rewardIds', ['reward-1']); store.set('oauth', { access_token: 'token' });
  Socket.instances = []; let subscriptions = 0;
  const api = { validate: async () => {}, subscribe: async () => { subscriptions++; }, rewards: async () => [] };
  const receiver = new Receiver(config(), store, api, Socket); t.after(() => receiver.stop());
  await receiver.start(); const first = Socket.instances[0]; first.welcome(); await tick();
  first.packet('notification', { subscription: { type: 'channel.channel_points_custom_reward_redemption.add' }, event: event() });
  first.packet('notification', { subscription: { type: 'channel.channel_points_custom_reward_redemption.add' }, event: event() });
  assert.equal(store.pending().length, 1);
  first.packet('session_reconnect', { session: { reconnect_url: 'wss://evil.example/ws' } });
  assert.equal(Socket.instances.length, 1);
  first.packet('session_reconnect', { session: { reconnect_url: 'wss://eventsub.wss.twitch.tv/ws?reconnect=1' } });
  const second = Socket.instances[1]; second.welcome(); await tick();
  assert.equal(first.closed, true); assert.equal(subscriptions, 1); assert.equal(receiver.status.state, 'listening');
  second.close(); assert.equal(receiver.status.state, 'reconnecting'); assert.ok(store.get('gapSince'));
  receiver.stop(); assert.equal(receiver.retryTimer, null);
});

test('revocation stops connection and late welcome cannot revive stopped receiver', async t => {
  const { store } = fixture(t); store.set('rewardIds', ['reward-1']);
  Socket.instances = [];
  const receiver = new Receiver(config(), store, { validate: async () => {}, subscribe: async () => {} }, Socket);
  await receiver.start(); const first = Socket.instances[0];
  first.packet('revocation', {}); first.welcome(); await tick();
  assert.equal(receiver.status.state, 'revoked'); assert.equal(receiver.retryTimer, null);
});

test('recovery skips foreign rewards and reports partial coverage', async t => {
  const { store } = fixture(t); store.set('oauth', { access_token: 'token' }); store.set('rewardIds', ['reward-1', 'foreign']);
  const recovered = [];
  const receiver = new Receiver(config(), store, {
    rewards: async () => [{ id: 'reward-1', title: 'ours', manageable: true }, { id: 'foreign', title: 'manual', manageable: false }],
    recover: async id => { recovered.push(id); }
  });
  await receiver.recover();
  assert.deepEqual(recovered, ['reward-1']);
  assert.equal(receiver.recovery.state, 'partial'); assert.deepEqual(receiver.recovery.unavailableRewards, ['manual']);
});
