import { resolve } from 'node:path';

export function configFromEnv(env = process.env) {
  const required = name => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Set ${name}.`);
    return value;
  };
  const base = new URL(required('SERVICE_BASE_URL'));
  if (base.username || base.password || base.search || base.hash || base.pathname !== '/' ||
      !(base.protocol === 'https:' || (base.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(base.hostname)))) {
    throw new Error('SERVICE_BASE_URL must be an HTTPS origin or an HTTP loopback origin.');
  }
  const adminToken = required('ADMIN_TOKEN');
  if (adminToken.length < 32) throw new Error('ADMIN_TOKEN must have at least 32 characters.');
  const repo = env.GITHUB_REPOSITORY || 'Yanibox/yanibox';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Invalid GITHUB_REPOSITORY.');
  const port = Number(env.PORT || 3780);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.');
  const broadcasterId = required('TWITCH_BROADCASTER_ID');
  if (!/^\d+$/.test(broadcasterId)) throw new Error('Invalid TWITCH_BROADCASTER_ID.');
  const chatEnabled = env.CHAT_ENABLED === 'true';
  const supabaseUrl = env.SUPABASE_URL?.replace(/\/$/, '') || '';
  if (chatEnabled && (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(supabaseUrl) || !env.SUPABASE_SERVICE_ROLE_KEY?.trim())) {
    throw new Error('CHAT_ENABLED requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
  }
  return {
    baseUrl: base.origin, redirectUri: `${base.origin}/oauth/callback`,
    host: env.HOST || '127.0.0.1', port, adminToken, repo,
    branch: env.GITHUB_BRANCH || 'main', githubToken: required('GITHUB_TOKEN'),
    clientId: required('TWITCH_CLIENT_ID'), clientSecret: required('TWITCH_CLIENT_SECRET'),
    broadcasterId, dataDir: resolve(env.DATA_DIR || 'services/twitch/data'),
    chatEnabled, supabaseUrl, supabaseKey: env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '',
    trackGames: env.TRACK_GAMES === 'true', gameHistoryBranch: env.GAME_HISTORY_BRANCH || 'twitch-game-history'
  };
}
