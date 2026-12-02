import { posterUrl } from '../core.mjs';

export function extractVodArt(html) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    if (!/(?:property|name)=["'](?:og:image|twitter:image)["']/i.test(tag)) continue;
    const url = tag.match(/\bcontent=["']([^"']+)["']/i)?.[1]?.replaceAll('&amp;', '&');
    if (posterUrl(url) && /\/(?:cf_vods|[^/]*vod[^/]*)\//i.test(url)) return url;
  }
  return '';
}
export async function buildVodArt(archives = [], cacheUrl, fetcher = fetch) {
  let cached = {};
  if (cacheUrl) try {
    const r = await fetcher(cacheUrl, { signal: AbortSignal.timeout(6000) });
    if (r.ok) cached = await r.json();
  } catch {}
  const result = {};
  await Promise.all(archives.slice(0, 100).map(async video => {
    if (!/^\d+$/.test(video.id)) return;
    const known = video.thumbnail || cached[video.id];
    if (posterUrl(known)) { result[video.id] = known; return; }
    try {
      const response = await fetcher('https://www.twitch.tv/videos/' + video.id, {
        headers: { 'User-Agent': 'Twitterbot/1.0' }, signal: AbortSignal.timeout(8000)
      });
      if (response.ok) {
        const art = extractVodArt(await response.text());
        if (art) result[video.id] = art;
      }
    } catch { /* Missing/deleted recordings keep the styled fallback. */ }
  }));
  console.log(`VOD artwork: ${Object.keys(result).length}/${archives.length}`);
  return result;
}
