// Manifest-driven HLS segment prefetch planning for per-connection
// throttled hosts (Uqload / LuluStream / StarDima mirrors).
//
// The previous implementation only recognised one file-name shape
// (seg-N-vK.m4s on two hosts), so every other naming scheme — plain
// .ts segments, hash-named segments, signed segment URLs — played
// sequentially over a throttled connection and buffered. The manifest
// itself is the authoritative segment list, so planning now starts
// from it; name prediction remains only as a fallback for segment
// requests that arrive without a registered manifest.

const THROTTLED_HOST_PATTERNS = [
  /(^|\.)uqload\.[a-z.]+$/i,
  /(^|\.)lulustream\.[a-z.]+$/i,
  /(^|\.)luluvid\.[a-z.]+$/i,
  /(^|\.)lulu\.[a-z.]+$/i,
  /(^|\.)stardima\.[a-z.]+$/i,
  /(^|\.)latencywriter-uplink\.com$/i,
];

export function isThrottledHlsHost(rawUrl) {
  try {
    const host = new URL(String(rawUrl || "")).hostname.toLowerCase();
    return THROTTLED_HOST_PATTERNS.some((re) => re.test(host));
  } catch {
    return false;
  }
}

/**
 * A manifest counts as throttled when either the playlist host or the
 * page that embedded it belongs to a throttled brand. Segment hosts
 * are usually anonymous CDN subdomains, so the referer is often the
 * only brand signal available.
 */
export function isThrottledHlsManifest(manifestUrl, referer = "") {
  return isThrottledHlsHost(manifestUrl) || isThrottledHlsHost(referer);
}

function resolveUri(uri, baseUrl) {
  try {
    return new URL(uri, baseUrl).toString();
  } catch {
    return null;
  }
}

function isPlaylistUri(uri) {
  return /\.m3u8(?:[?#]|$)/i.test(uri);
}

/**
 * Ordered, de-duplicated absolute segment URLs from a media playlist.
 * Includes the EXT-X-MAP init segment (players need it first) and
 * excludes variant playlists, keys and subtitle renditions.
 */
export function parseManifestSegmentUrls(body, manifestUrl) {
  const out = [];
  const seen = new Set();
  const push = (uri) => {
    if (!uri || uri.startsWith("data:") || uri.startsWith("skd:")) return;
    if (isPlaylistUri(uri)) return;
    const abs = resolveUri(uri, manifestUrl);
    if (!abs || seen.has(abs)) return;
    seen.add(abs);
    out.push(abs);
  };
  let nextIsPlaylist = false;
  for (const rawLine of String(body || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      nextIsPlaylist = false;
      continue;
    }
    if (line.startsWith("#EXT-X-STREAM-INF") || line.startsWith("#EXT-X-I-FRAME-STREAM-INF")) {
      nextIsPlaylist = true;
      continue;
    }
    if (line.startsWith("#EXT-X-MAP")) {
      const m = line.match(/URI="([^"]+)"/i);
      if (m) push(m[1]);
      continue;
    }
    if (line.startsWith("#")) continue;
    if (nextIsPlaylist) {
      nextIsPlaylist = false;
      continue;
    }
    push(line);
  }
  return out;
}

function sameSegment(a, b) {
  if (a === b) return true;
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    // Signed URLs for the same segment can carry different tokens
    // between manifest fetches; host+path still identifies it.
    return ua.hostname === ub.hostname && ua.pathname === ub.pathname;
  } catch {
    return false;
  }
}

/**
 * The `ahead` segment URLs that follow `currentUrl` in the manifest,
 * or [] when the current segment is not listed (live edge, seek past
 * the registered window, unrelated manifest).
 */
export function nextSegmentUrlsFromManifest(body, manifestUrl, currentUrl, ahead) {
  const segments = parseManifestSegmentUrls(body, manifestUrl);
  const idx = segments.findIndex((s) => sameSegment(s, currentUrl));
  if (idx < 0) return [];
  return segments.slice(idx + 1, idx + 1 + Math.max(0, ahead));
}

/**
 * Fallback name prediction for throttled hosts when no manifest was
 * registered. Covers the common numbered shapes, preserving any
 * signed query string. Zero-padded numbers keep their width.
 */
const PREDICTABLE_PATTERNS = [
  /^(.*\/)(seg|segment|chunk|part|frag|fragment)([-_])(\d+)((?:-v\d+)?\.(?:m4s|ts|mp4))$/i,
  /^(.*\/)(\d+)(\.(?:m4s|ts))$/i,
];

export function predictableSegmentUrls(rawUrl, ahead) {
  if (!isThrottledHlsHost(rawUrl)) return [];
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return [];
  }
  for (const pattern of PREDICTABLE_PATTERNS) {
    const m = u.pathname.match(pattern);
    if (!m) continue;
    const numStr = pattern === PREDICTABLE_PATTERNS[0] ? m[4] : m[2];
    const n = Number(numStr);
    if (!Number.isSafeInteger(n)) return [];
    const out = [];
    for (let i = 1; i <= ahead; i++) {
      const nextNum = String(n + i).padStart(numStr.length, "0");
      const next = new URL(rawUrl);
      next.pathname =
        pattern === PREDICTABLE_PATTERNS[0]
          ? `${m[1]}${m[2]}${m[3]}${nextNum}${m[5]}`
          : `${m[1]}${nextNum}${m[3]}`;
      out.push(next.toString());
    }
    return out;
  }
  return [];
}
