export class RemoteError extends Error {
  constructor(service, status, retryAt = 0) {
    super(`${service}: HTTP ${status}.`);
    this.status = status;
    this.retryAt = retryAt;
  }
}

export async function remoteResponse(url, options = {}, fetcher = fetch, service = 'Remote') {
  let response;
  try {
    response = await fetcher(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error(`${service}: connection unavailable.`);
  }
  if (!response.ok) {
    const seconds = Number(response.headers.get('retry-after'));
    const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
    const retryAt = response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
      ? Math.max(Date.now() + (seconds > 0 ? seconds * 1000 : 60000), Number.isFinite(reset) ? reset : 0) : 0;
    throw new RemoteError(service, response.status, retryAt);
  }
  return response;
}

export async function remoteJson(url, options = {}, fetcher = fetch, service = 'Remote') {
  const response = await remoteResponse(url, options, fetcher, service);
  if (response.status === 204) return null;
  try { return await response.json(); } catch { throw new Error(`${service}: invalid response.`); }
}
