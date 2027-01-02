// Pure guards preventing blank/placeholder posters from ever being sent
// to the Anime NOVA Telegram channel (or stored in dubbed latest feeds).

const PLACEHOLDER_HOST_RE = /(?:^|\.)(?:placehold\.co|via\.placeholder\.com|placeholder\.com|dummyimage\.com|fakeimg\.pl|loremflickr\.com|picsum\.photos|sanime\.net)$/i;
const PLACEHOLDER_PATH_RE = /(?:favicon|site-icon|cropped-logo|logo[_-]|\/logo\.|f9063b0f\.png|no[-_]?poster|placeholder|blank\.(?:png|jpe?g|webp|gif))/i;
const TRUSTED_POSTER_HOST_RE = /(?:^|\.)(?:anilist\.co|myanimelist\.net|kitsu\.app|kitsu\.io|tmdb\.org|tvmaze\.com)$/i;

export const MIN_REAL_POSTER_BYTES = 6_000;
export const MIN_REAL_POSTER_WIDTH = 200;
export const MIN_REAL_POSTER_HEIGHT = 240;

export function isPlaceholderPosterUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s || !/^https?:\/\//i.test(s)) return true;
  if (s.toLowerCase().startsWith("data:")) return true;
  try {
    const parsed = new URL(s);
    if (PLACEHOLDER_HOST_RE.test(parsed.hostname.toLowerCase())) return true;
    if (PLACEHOLDER_PATH_RE.test(parsed.pathname.toLowerCase())) return true;
    if (parsed.search.toLowerCase().includes("placehold.co") || parsed.search.toLowerCase().includes("sanime.net")) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function isTrustedHighResPosterUrl(rawUrl) {
  if (isPlaceholderPosterUrl(rawUrl)) return false;
  try {
    const host = new URL(String(rawUrl).trim()).hostname.toLowerCase();
    return TRUSTED_POSTER_HOST_RE.test(host);
  } catch {
    return false;
  }
}

export function isValidRealPosterBuffer({ buffer, width = 0, height = 0, url = "", contentType = "" } = {}) {
  if (url && isPlaceholderPosterUrl(url)) return false;
  const ct = String(contentType || "").toLowerCase();
  if (ct.includes("svg") || ct.includes("html") || ct.includes("xml") || ct.includes("json")) return false;
  if (!buffer || typeof buffer.length !== "number") return false;
  if (buffer.length < MIN_REAL_POSTER_BYTES || buffer.length > 9_500_000) return false;
  if (width > 0 && height > 0) {
    if (width < MIN_REAL_POSTER_WIDTH || height < MIN_REAL_POSTER_HEIGHT) return false;
  }
  return true;
}

export function pickBestKitsuPoster(payload, query, scoreFn, minScore = 72) {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  let best = null;
  for (const row of rows) {
    const attrs = row?.attributes || {};
    const poster = attrs?.posterImage || {};
    const url = String(poster.original || poster.large || poster.medium || "").trim();
    if (!url || isPlaceholderPosterUrl(url)) continue;
    const titles = attrs?.titles || {};
    const candidates = [
      attrs?.canonicalTitle,
      titles.en,
      titles.en_jp,
      titles.en_us,
      titles.ja_jp,
      ...(Array.isArray(attrs?.abbreviatedTitles) ? attrs.abbreviatedTitles : []),
    ].filter((t) => typeof t === "string" && t.trim().length >= 2);
    let score = 0;
    for (const c of candidates) {
      const s = scoreFn(query, c);
      if (s > score) score = s;
    }
    if (score >= minScore && (!best || score > best.score)) {
      best = { url, score, title: String(attrs?.canonicalTitle || candidates[0] || "") };
    }
  }
  return best ? best.url : null;
}

export function shouldAllowTelegramUrlFallback({ fallbackUrl, downloadedValid = false } = {}) {
  if (!fallbackUrl || isPlaceholderPosterUrl(fallbackUrl)) return false;
  return Boolean(downloadedValid || isTrustedHighResPosterUrl(fallbackUrl));
}
