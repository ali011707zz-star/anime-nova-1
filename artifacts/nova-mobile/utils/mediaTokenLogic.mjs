const MEDIA_PATH = /^\/api\/(?:(?:anime|animation|film)\/(?:hls-proxy|video-proxy|seg-proxy|proxy-text|translate-vtt(?:-stream)?|download-mp4)|(?:dubbed|aw-dubbed)\/(?:[^/]+\/)?(?:watch-src|stream|mf-stream)|tg-media\/stream\/|tg-stream\/)|^\/proxy\/hls$/;

export function normalizeLegacyHost(url) {
  const raw = String(url || "");
  if (!/animenovaa\.duckdns\.org/i.test(raw)) return raw;
  return raw.replace(/^https?:\/\/(?:www\.)?animenovaa\.duckdns\.org(?=\/|$|\?|#)/i, "https://anime-nova.top");
}

export function isFirstPartyMediaUrl(url, baseUrl) {
  try {
    const base = new URL(normalizeLegacyHost(baseUrl || "https://anime-nova.top"));
    const parsed = new URL(normalizeLegacyHost(url), base);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const ownHosts = new Set([base.hostname, "anime-nova.top", "www.anime-nova.top", "animenovaa.duckdns.org"]);
    return ownHosts.has(parsed.hostname) && MEDIA_PATH.test(parsed.pathname);
  } catch { return false; }
}

export function withMediaToken(url, token, baseUrl) {
  const normalizedUrl = normalizeLegacyHost(url);
  if (!token || !isFirstPartyMediaUrl(normalizedUrl, baseUrl)) return normalizedUrl;
  try {
    const base = new URL(normalizeLegacyHost(baseUrl || "https://anime-nova.top"));
    const parsed = new URL(normalizedUrl, base);
    parsed.searchParams.set("_tok", token);
    return parsed.toString();
  } catch { return normalizedUrl; }
}

export function shouldRetryWithFreshToken(url, baseUrl, alreadyRetried) {
  return !alreadyRetried && isFirstPartyMediaUrl(url, baseUrl);
}
