import { randomUUID } from 'node:crypto';
import { addRedemption, checkData } from '../../core.mjs';
import { remoteJson } from './http-client.mjs';

export class Publisher {
  constructor(config, store, fetcher = fetch) {
    Object.assign(this, { config, store, fetcher });
    this.status = { state: 'idle', error: '', retryAt: 0 };
  }
  async request(path, options = {}) {
    return remoteJson(`https://api.github.com/repos/${this.config.repo}/contents/${path}`, {
      ...options, headers: { Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.config.githubToken}`, 'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28' }, cache: 'no-store'
    }, this.fetcher, 'GitHub');
  }
  async read(path, branch = this.config.branch) {
    const result = await this.request(`${path}?ref=${encodeURIComponent(branch)}`);
    if (result.encoding !== 'base64' || typeof result.content !== 'string' || !result.sha) {
      throw new Error('GitHub: invalid file response.');
    }
    return { data: JSON.parse(Buffer.from(result.content, 'base64').toString('utf8')), sha: result.sha };
  }
  write(path, data, sha, message, branch = this.config.branch) {
    return this.request(path, { method: 'PUT', body: JSON.stringify({
      message, sha, branch,
      content: Buffer.from(JSON.stringify(data, null, 2) + '\n').toString('base64')
    }) });
  }
  flush() {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.run().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }
  async run() {
    if (Date.now() < this.status.retryAt) return;
    const pending = this.store.pending();
    if (!pending.length) return;
    this.status = { state: 'publishing', error: '', retryAt: 0 };
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const { data: raw, sha } = await this.read('data/movies.json');
        let data = checkData(raw);
        let changed = false;
        for (const { event } of pending) {
          const next = addRedemption(data, event);
          if (next) { data = next; changed = true; }
        }
        if (changed) {
          data.revision = randomUUID();
          try { await this.write('data/movies.json', data, sha, 'Добавить заказы Twitch с HP'); }
          catch (error) {
            if ([409, 422].includes(error.status) && attempt < 2) continue;
            throw error;
          }
        }
        this.store.published(pending.map(row => row.id));
        this.status = { state: 'idle', error: '', retryAt: 0 };
        return;
      }
    } catch (error) {
      this.status = { state: 'error', error: error.message, retryAt: error.retryAt || Date.now() + 30000 };
    }
  }
  async activate(dashboardUrl) {
    // Compare-and-swap also protects an owner editing this configuration concurrently.
    for (let attempt = 0; attempt < 3; attempt++) {
      const { sha } = await this.read('data/twitch-service.json');
      try {
        await this.write('data/twitch-service.json', { mode: 'server', dashboardUrl,
          trackGames: Boolean(this.config.trackGames) }, sha, 'Переключить приём заказов Twitch на HP');
        return;
      } catch (error) { if (![409, 422].includes(error.status) || attempt === 2) throw error; }
    }
  }
}
