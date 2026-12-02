import { createHash } from 'node:crypto';
import { remoteResponse } from './http-client.mjs';

export class ChatBridge {
  constructor(config, store, fetcher = fetch) {
    Object.assign(this, { config, store, fetcher });
    this.status = { enabled: Boolean(config.chatEnabled), state: 'idle', error: '', retryAt: 0 };
  }
  capture(event) {
    if (!this.config.chatEnabled || event?.broadcaster_user_id !== this.config.broadcasterId ||
        (event.source_broadcaster_user_id && event.source_broadcaster_user_id !== this.config.broadcasterId) ||
        !/^[a-f0-9-]{36}$/i.test(event.message_id || '') || !/^\d{1,25}$/.test(event.chatter_user_id || '')) return;
    const emotes = event.message?.fragments?.filter(fragment => fragment.type === 'emote').length || 0;
    if (emotes > 0 && emotes <= 500) this.store.queueChat(`emotes:${event.message_id}`, 'record_twitch_emotes', {
      message_id: event.message_id, viewer_id: event.chatter_user_id, emotes
    }, 20 * 60 * 60 * 1000);
    const code = /^!привязать\s+([a-f0-9]{16})$/i.exec(event.message?.text?.trim() || '')?.[1].toLowerCase();
    if (code && /^[a-z0-9_]{1,25}$/i.test(event.chatter_user_login || '')) {
      this.store.queueChat(`link:${event.message_id}`, 'yanibox_confirm_twitch', {
        digest: createHash('sha256').update(code).digest('hex'), sender_id: event.chatter_user_id,
        sender_login: event.chatter_user_login.toLowerCase()
      }, 5 * 60000);
    }
    // Neither message texts nor plaintext account-link codes are stored.
  }
  flush() {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.run().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }
  async run() {
    if (!this.config.chatEnabled || this.status.retryAt > Date.now()) return;
    try {
      for (const job of this.store.pendingChat()) {
        if (!['record_twitch_emotes', 'yanibox_confirm_twitch'].includes(job.rpc)) throw new Error('Invalid chat job.');
        await remoteResponse(`${this.config.supabaseUrl}/rest/v1/rpc/${job.rpc}`, {
          method: 'POST', headers: { apikey: this.config.supabaseKey,
            Authorization: `Bearer ${this.config.supabaseKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(job.payload)
        }, this.fetcher, 'Supabase');
        this.store.deliveredChat(job.id);
      }
      this.status = { ...this.status, state: 'idle', error: '', retryAt: 0 };
    } catch (error) {
      this.status = { ...this.status, state: 'error', error: error.message, retryAt: error.retryAt || Date.now() + 30000 };
    }
  }
}
