const socketUrl = 'wss://eventsub.wss.twitch.tv/ws';
const redemptionType = 'channel.channel_points_custom_reward_redemption.add';

export class Receiver {
  constructor(config, store, api, Socket = WebSocket) {
    Object.assign(this, { config, store, api, Socket });
    this.status = { state: 'stopped', error: '', connectedAt: null, gapSince: store.get('gapSince') };
    this.recovery = { state: 'idle', error: '', lastCheckedAt: null, unavailableRewards: [] };
    this.delay = 1000;
    this.generation = 0;
    this.tasks = new Set();
  }
  track(task) {
    this.tasks.add(task);
    void task.then(() => this.tasks.delete(task), () => this.tasks.delete(task));
    return task;
  }
  selected() { return new Set(this.store.get('rewardIds', [])); }
  capture(event) {
    if (event?.broadcaster_user_id !== this.config.broadcasterId || !this.selected().has(event.reward?.id)) return false;
    // Keep only fields needed for the order; never persist arbitrary event envelopes.
    const trim = (value, length) => String(value ?? '').slice(0, length);
    return this.store.capture({ id: event.id, broadcaster_user_id: event.broadcaster_user_id,
      user_input: trim(event.user_input, 140), user_login: trim(event.user_login, 60),
      user_name: trim(event.user_name, 60), reward: { id: event.reward.id, title: trim(event.reward.title, 110) },
      redeemed_at: Number.isFinite(Date.parse(event.redeemed_at)) ? new Date(event.redeemed_at).toISOString() : new Date().toISOString()
    });
  }
  start() { return this.track(this.beginStart()); }
  async beginStart() {
    this.stop();
    this.running = true;
    const generation = this.generation;
    this.status.state = 'connecting';
    try {
      await this.api.validate();
      if (!this.running || generation !== this.generation) return;
      if (!this.selected().size && !this.config.chatEnabled) { this.status.state = 'choose_rewards'; return; }
      this.open(socketUrl, generation);
    } catch (error) {
      if (generation !== this.generation) return;
      this.status.error = error.message;
      this.retry(generation);
    }
  }
  markGap() {
    if (!this.status.gapSince) {
      this.status.gapSince = new Date().toISOString();
      this.store.set('gapSince', this.status.gapSince);
    }
  }
  retry(generation) {
    if (!this.running || this.retryTimer || generation !== this.generation) return;
    this.markGap();
    this.status.state = this.store.get('oauth') ? 'reconnecting' : 'needs_login';
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.running && generation === this.generation) void this.start();
    }, this.delay);
    this.delay = Math.min(this.delay * 2, 60000);
    this.retryTimer.unref?.();
  }
  close(connection) {
    if (!connection) return;
    clearTimeout(connection.watchdog);
    try { connection.socket.close(); } catch { /* Already closed. */ }
  }
  stop() {
    this.running = false;
    this.generation++;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const current = this.current, next = this.next;
    this.current = this.next = null;
    this.close(current);
    this.close(next);
    this.status.state = 'stopped';
  }
  open(url, generation, transfer = false) {
    let socket;
    try { socket = new this.Socket(url); }
    catch { this.status.error = 'Twitch: не удалось открыть соединение.'; this.retry(generation); return; }
    const connection = { socket, timeout: 15000, welcomed: false };
    if (transfer) this.next = connection;
    else this.current = connection;
    const active = () => this.running && generation === this.generation &&
      (connection === this.current || connection === this.next);
    const watchdog = () => {
      clearTimeout(connection.watchdog);
      connection.watchdog = setTimeout(() => this.close(connection), connection.timeout + 3000);
      connection.watchdog.unref?.();
    };
    watchdog();
    socket.addEventListener('error', () => { if (active()) this.close(connection); });
    socket.addEventListener('close', () => {
      clearTimeout(connection.watchdog);
      if (!active()) return;
      if (connection === this.next) this.next = null;
      if (connection === this.current) this.current = null;
      if (!this.current && !this.next) this.retry(generation);
    });
    socket.addEventListener('message', message => {
      if (!active()) return;
      // Run capture synchronously, before awaiting any enrichment or publication.
      let packet;
      try { packet = JSON.parse(message.data); }
      catch { return; }
      watchdog();
      const { metadata, payload } = packet;
      if (metadata?.message_type === 'notification') {
        if (connection.welcomed && [redemptionType, 'channel.chat.message'].includes(payload?.subscription?.type)) {
          try {
            if (payload.subscription.type === redemptionType) this.capture(payload.event);
            else this.chat?.capture(payload.event);
          }
          catch {
            this.status.error = 'Заказ не записан на диск. Проверь свободное место и журнал HP.';
            this.store.set('lastCaptureFailure', new Date().toISOString());
            this.close(connection);
          }
        }
      } else if (metadata?.message_type === 'session_welcome' && !connection.welcomed) {
        connection.welcomed = true;
        connection.timeout = (payload?.session?.keepalive_timeout_seconds || 15) * 1000;
        watchdog();
        void this.track((async () => {
          try {
            if (!transfer) await this.api.subscribe(payload.session.id);
            if (!active()) return;
            if (transfer) {
              const old = this.current;
              this.current = connection;
              this.next = null;
              this.close(old);
            }
            this.delay = 1000;
            this.status = { ...this.status, state: 'listening', error: '', connectedAt: new Date().toISOString() };
            void this.recover();
          } catch (error) {
            if (!active()) return;
            this.status.error = error.message;
            this.close(connection);
          }
        })());
      } else if (metadata?.message_type === 'session_reconnect') {
        try {
          const target = new URL(payload.session.reconnect_url);
          if (!this.next && connection === this.current && target.protocol === 'wss:' &&
              target.hostname === 'eventsub.wss.twitch.tv' && !target.port && !target.username && !target.password) {
            this.open(target.href, generation, true);
          }
        } catch { this.close(connection); }
      } else if (metadata?.message_type === 'revocation') {
        this.markGap();
        this.stop();
        this.status = { ...this.status, state: 'revoked', error: 'Twitch отозвал подписку. Проверь доступ и подключи канал заново.' };
      }
    });
  }
  validate() { return this.track(this.runValidation()); }
  async runValidation() {
    if (!this.running) return;
    const generation = this.generation;
    try { await this.api.validate(); }
    catch (error) {
      if (generation !== this.generation) return;
      this.markGap();
      this.stop();
      this.running = true;
      this.status.error = error.message;
      this.retry(this.generation);
    }
  }
  recover() {
    if (this.recovering) return this.recovering;
    this.recovering = this.track(this.runRecovery()).finally(() => { this.recovering = null; });
    return this.recovering;
  }
  async runRecovery() {
    if (!this.store.get('oauth') || !this.selected().size) return;
    this.recovery.state = 'checking';
    try {
      const rewards = await this.api.rewards();
      const selected = this.selected();
      const tracked = rewards.filter(reward => selected.has(reward.id));
      this.recovery.unavailableRewards = tracked.filter(reward => !reward.manageable || reward.skipQueue).map(reward => reward.title);
      for (const id of selected) if (!tracked.some(reward => reward.id === id)) this.recovery.unavailableRewards.push(`Удалённая награда ${id}`);
      for (const reward of tracked.filter(reward => reward.manageable && !reward.skipQueue)) {
        await this.api.recover(reward.id, event => this.capture(event));
      }
      this.recovery.state = this.recovery.unavailableRewards.length ? 'partial' : 'ok';
      this.recovery.error = '';
      this.recovery.lastCheckedAt = new Date().toISOString();
      // A completed scan covers pending rewards only; retain gap history for operator visibility.
    } catch (error) { this.recovery.state = 'error'; this.recovery.error = error.message; }
  }
}
