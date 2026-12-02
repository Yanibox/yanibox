import { recordSample } from '../../scripts/twitch-game-history.mjs';

export class GameTime {
  constructor(config, store, api, publisher) {
    Object.assign(this, { config, store, api, publisher });
    this.status = { enabled: Boolean(config.trackGames), state: 'idle', error: '', lastSampleAt: null, lastPublishedAt: null };
  }
  tick() {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.run().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }
  async run() {
    if (!this.config.trackGames || !this.store.get('oauth')) return;
    try {
      // Sampling moves only after the actual GitHub configuration switches to HP.
      const { data: receiver } = await this.publisher.read('data/twitch-service.json');
      if (receiver.mode !== 'server' || !receiver.trackGames || receiver.dashboardUrl !== this.config.baseUrl) {
        this.status.state = 'standby'; this.status.error = ''; return;
      }
      let state = this.store.get('gameTime');
      if (!state) {
        const { data } = await this.publisher.read('twitch-games.json', this.config.gameHistoryBranch);
        state = data;
      }
      const { data } = await this.api.helix('streams?' + new URLSearchParams({ user_id: this.config.broadcasterId }));
      const stream = data[0];
      const now = Math.floor(Date.now() / 1000);
      const sample = stream ? { category: stream.game_name, uptime: now - Math.floor(Date.parse(stream.started_at) / 1000) } : null;
      state = recordSample(state, sample, now);
      this.store.set('gameTime', state);
      this.status.lastSampleAt = new Date().toISOString();
      if (Date.now() - this.store.get('gameTimePublishedAt', 0) >= 10 * 60000) {
        const { data: remote, sha } = await this.publisher.read('twitch-games.json', this.config.gameHistoryBranch);
        // During handover a last Actions sample can overlap HP's first interval.
        const seconds = { ...remote.seconds };
        for (const [key, count] of Object.entries(state.seconds || {})) seconds[key] = Math.max(seconds[key] || 0, count);
        const merged = { ...state, startedAt: remote.startedAt || state.startedAt, seconds };
        await this.publisher.write('twitch-games.json', merged, sha, 'Sample Twitch categories from HP', this.config.gameHistoryBranch);
        this.store.set('gameTime', merged);
        this.store.set('gameTimePublishedAt', Date.now());
        this.status.lastPublishedAt = new Date().toISOString();
      }
      this.status.state = 'sampling'; this.status.error = '';
    } catch (error) { this.status.state = 'error'; this.status.error = error.message; }
  }
}
