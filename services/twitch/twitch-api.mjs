import { remoteJson } from './http-client.mjs';

export class TwitchApi {
  constructor(config, store, fetcher = fetch) { Object.assign(this, { config, store, fetcher }); }
  async tokenRequest(values) {
    const token = await remoteJson('https://id.twitch.tv/oauth2/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.config.clientId, client_secret: this.config.clientSecret, ...values })
    }, this.fetcher, 'Twitch OAuth');
    if (!token.access_token || !token.refresh_token) throw new Error('Twitch OAuth: no renewable token.');
    return token;
  }
  async exchange(code) {
    const token = await this.tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: this.config.redirectUri });
    // Do not replace a working connection when another Twitch account authorizes the application.
    await this.validateToken(token.access_token);
    this.store.set('oauth', token);
  }
  refresh() {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      const old = this.store.get('oauth');
      if (!old?.refresh_token) throw new Error('Twitch: требуется вход на HP.');
      let token;
      try { token = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: old.refresh_token }); }
      catch (error) {
        if ([400, 401].includes(error.status) && this.store.get('oauth')?.access_token === old.access_token) this.store.set('oauth', null);
        throw error;
      }
      // Persist rotating refresh tokens before any later network call.
      if (this.store.get('oauth')?.access_token === old.access_token) this.store.set('oauth', token);
      return this.store.get('oauth')?.access_token;
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }
  async authorized(url, options = {}, prefix = 'Bearer', service = 'Twitch') {
    const run = token => remoteJson(url, { ...options, headers: {
      'Client-Id': this.config.clientId, ...options.headers, Authorization: `${prefix} ${token}`
    } }, this.fetcher, service);
    const token = this.store.get('oauth')?.access_token;
    if (!token) throw new Error('Twitch: требуется вход на HP.');
    try { return await run(token); } catch (error) {
      if (error.status !== 401) throw error;
      return run(await this.refresh());
    }
  }
  async validateToken(token) {
    const info = await remoteJson('https://id.twitch.tv/oauth2/validate', {
      headers: { Authorization: `OAuth ${token}` }
    }, this.fetcher, 'Twitch validation');
    this.checkIdentity(info);
    return info;
  }
  checkIdentity(info) {
    if (info.client_id !== this.config.clientId || info.user_id !== this.config.broadcasterId ||
        !info.scopes?.some(scope => ['channel:read:redemptions', 'channel:manage:redemptions'].includes(scope))) {
      throw new Error('Twitch: войди владельцем указанного канала и разреши доступ к наградам.');
    }
    if (this.config.chatEnabled && !info.scopes?.includes('user:read:chat')) {
      throw new Error('Twitch: войди заново и разреши чтение чата для HP.');
    }
  }
  async validate() {
    const info = await this.authorized('https://id.twitch.tv/oauth2/validate', {}, 'OAuth', 'Twitch validation');
    try { this.checkIdentity(info); }
    catch (error) { this.store.set('oauth', null); throw error; }
    return info;
  }
  helix(path, options = {}) {
    return this.authorized('https://api.twitch.tv/helix/' + path, { ...options,
      headers: { 'Content-Type': 'application/json', ...options.headers }
    });
  }
  async rewards() {
    const all = await this.helix('channel_points/custom_rewards?' + new URLSearchParams({ broadcaster_id: this.config.broadcasterId }));
    const manageable = await this.helix('channel_points/custom_rewards?' + new URLSearchParams({
      broadcaster_id: this.config.broadcasterId, only_manageable_rewards: 'true'
    }));
    const ids = new Set(manageable.data.map(reward => reward.id));
    return all.data.map(reward => ({ id: reward.id, title: reward.title, cost: reward.cost,
      enabled: reward.is_enabled, inputRequired: reward.is_user_input_required,
      skipQueue: reward.should_redemptions_skip_request_queue, manageable: ids.has(reward.id) }));
  }
  async createReward(title, cost) {
    const result = await this.helix('channel_points/custom_rewards?' + new URLSearchParams({ broadcaster_id: this.config.broadcasterId }), {
      method: 'POST', body: JSON.stringify({ title, cost, is_enabled: true,
        is_user_input_required: true, should_redemptions_skip_request_queue: false })
    });
    return result.data[0];
  }
  async subscribe(sessionId) {
    const subscriptions = [{ type: 'channel.channel_points_custom_reward_redemption.add',
      condition: { broadcaster_user_id: this.config.broadcasterId } }];
    if (this.config.chatEnabled) subscriptions.push({ type: 'channel.chat.message',
      condition: { broadcaster_user_id: this.config.broadcasterId, user_id: this.config.broadcasterId } });
    await Promise.all(subscriptions.map(subscription => this.helix('eventsub/subscriptions', {
      method: 'POST', body: JSON.stringify({ ...subscription, version: '1',
        transport: { method: 'websocket', session_id: sessionId } })
    })));
  }
  async recover(rewardId, onEvent) {
    let cursor = '';
    const visited = new Set();
    do {
      const params = new URLSearchParams({ broadcaster_id: this.config.broadcasterId,
        reward_id: rewardId, status: 'UNFULFILLED', sort: 'OLDEST', first: '50' });
      if (cursor) params.set('after', cursor);
      const result = await this.helix('channel_points/custom_rewards/redemptions?' + params);
      for (const event of result.data) onEvent({ ...event, broadcaster_user_id: event.broadcaster_id });
      cursor = result.pagination?.cursor || '';
      if (cursor && visited.has(cursor)) throw new Error('Twitch: повтор страницы сверки.');
      visited.add(cursor);
    } while (cursor);
  }
}
