import { configFromEnv } from './config.mjs';
import { Store } from './store.mjs';
import { TwitchApi } from './twitch-api.mjs';
import { Receiver } from './receiver.mjs';
import { Publisher } from './publisher.mjs';
import { createWeb } from './web.mjs';
import { ChatBridge } from './chat.mjs';
import { GameTime } from './game-time.mjs';

process.umask(0o077);
const config = configFromEnv();
const store = new Store(config.dataDir);
const api = new TwitchApi(config, store);
const receiver = new Receiver(config, store, api);
const publisher = new Publisher(config, store);
const chat = new ChatBridge(config, store);
receiver.chat = chat;
const gameTime = new GameTime(config, store, api, publisher);
receiver.gameTime = gameTime;
const server = createWeb(config, store, api, receiver, publisher);

server.listen(config.port, config.host, () => console.log(`Afterchat HP listening on port ${config.port}.`));
server.on('error', () => { console.error('Cannot start HP HTTP server. Check bind address and port.'); void shutdown(1); });
void receiver.start();
const timers = [
  setInterval(() => { void publisher.flush(); }, 5000),
  setInterval(() => { void chat.flush(); }, 5000),
  setInterval(() => { void gameTime.tick(); }, 60000),
  setInterval(() => { if (receiver.status.state === 'listening') void receiver.recover(); }, 60000),
  setInterval(() => { void receiver.validate(); }, 55 * 60000)
];
let stopping = false;
async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  timers.forEach(clearInterval);
  receiver.stop();
  const closed = new Promise(resolve => server.close(resolve));
  server.closeIdleConnections();
  await closed;
  receiver.stop();
  await Promise.allSettled([...receiver.tasks, publisher.inFlight, chat.inFlight, gameTime.inFlight].filter(Boolean));
  store.close();
  process.exitCode = code;
}
process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });
