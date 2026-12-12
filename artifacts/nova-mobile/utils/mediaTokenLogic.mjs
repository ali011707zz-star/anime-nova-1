const MEDIA_PATH = /^\/api\/(?:(?:anime|animation|film)\/(?:hls-proxy|video-proxy|seg-proxy|proxy-text|translate-vtt(?:-stream)?|download-mp4)|(?:dubbed|aw-dubbed)\/(?:[^/]+\/)?(?:watch-src|stream|mf-stream)|tg-media\/stream\/|tg-stream\/)|^\/proxy\/hls$/;
export function isFirstPartyMediaUrl(url, baseUrl) {
  try {
    const base = new URL(baseUrl || "https://anime-nova.top");
    const parsed = new URL(String(url || ""), base);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const ownHosts = new Set([base.hostname, "anime-nova.top", "www.anime-nova.top", "animenovaa.duckdns.org"]);
    return ownHosts.has(parsed.hostname) && MEDIA_PATH.test(parsed.pathname);
  } catch { return false; }
}
export function withMediaToken(url, token, baseUrl) {
  if (!token || !isFirstPartyMediaUrl(url, baseUrl)) return url;
  try {
    const base = new URL(baseUrl || "https://anime-nova.top");
    const parsed = new URL(String(url), base);
    parsed.searchParams.set("_tok", token);
    return parsed.toString();
  } catch { return url; }
}
export function shouldRetryWithFreshToken(url, baseUrl, alreadyRetried) {
  return !alreadyRetried && isFirstPartyMediaUrl(url, baseUrl);
}
