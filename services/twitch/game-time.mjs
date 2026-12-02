import { recordSample } from '../../scripts/twitch-game-history.mjs';
import { mergeHistory } from '../../game-history-data.mjs';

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
      // Game history is independent of the film receiver and browser sessions.
      let state = this.store.get('gameTime');
      if (!state) {
        const { data } = await this.publisher.read('twitch-games.json', this.config.gameHistoryBranch);
        state = data;
      }
      const { data } = await this.api.helix('streams?' + new URLSearchParams({ user_id: this.config.broadcasterId }));
      const stream = data[0];
      const now = Math.floor(Date.now() / 1000);
      const sample = stream && stream.game_name ? { category: stream.game_name, gameId: stream.game_id,
        streamId: stream.id, maxGap: 150, uptime: now - Math.floor(Date.parse(stream.started_at) / 1000) } : null;
      state = recordSample(state, sample, now);
      state = { ...state, collector: 'hp', heartbeatAt: new Date().toISOString() };
      this.store.set('gameTime', state);
      this.status.lastSampleAt = new Date().toISOString();
      if (Date.now() - this.store.get('gameTimePublishedAt', 0) >= 2 * 60000) {
        // Archive metadata cannot reliably assign a whole VOD to one category.
        // Preserve dates and links separately, without inventing gameplay hours.
        if (Date.now() - this.store.get('gameArchivesCheckedAt', 0) >= 6 * 3600000) {
          try {
            const result = await this.api.helix('videos?' + new URLSearchParams({ user_id: this.config.broadcasterId, type: 'archive', first: '100' }));
            if (Array.isArray(result.data) && result.data.every(video => video.id && video.created_at)) {
              state.archives = result.data.map(video => ({ id: video.id, title: video.title,
                startedAt: video.created_at, duration: video.duration, streamId: video.stream_id,
                thumbnail: video.thumbnail_url?.replace('%{width}', '320').replace('%{height}', '180') || '' }));
              state.archivesCheckedAt = new Date().toISOString();
              this.store.set('gameArchivesCheckedAt', Date.now());
            }
          } catch { /* Retry archive discovery later; live sampling remains available. */ }
        }
        this.store.set('gameTime', state);
        const { data: remote, sha } = await this.publisher.read('twitch-games.json', this.config.gameHistoryBranch);
        const merged = mergeHistory(remote, state);
        await this.publisher.write('twitch-games.json', merged, sha, 'Sample Twitch categories from HP', this.config.gameHistoryBranch);
        this.store.set('gameTime', merged);
        this.store.set('gameTimePublishedAt', Date.now());
        this.status.lastPublishedAt = new Date().toISOString();
      }
      this.status.state = 'sampling'; this.status.error = '';
    } catch (error) { this.status.state = 'error'; this.status.error = error.message; }
  }
}
