/** Pure logic for the Nova Film fast server-health gate. No network here. */

export const HEALTH_PROBE_TIMEOUT_MS = 1200;
// Was 4: on top of extraction/EgyWatch/VixSrc that made ~20 simultaneous
// phone fetches during a scan. 2 probes still annotate quickly (1.2s cap)
// without competing with the player start.
export const HEALTH_MAX_CONCURRENT = 2;
export const HEALTH_MAX_QUEUED_PROBES = 24;
export const HEALTH_MAX_SHOWN = 8;
export const HEALTH_MAX_PER_HOST = 2;

const DEAD_HOSTS = [
  "streamtape.com", "streamtape.to", "vidmoly.to", "vidmoly.biz",
  "doodstream.com", "dood.watch", "mixdrop.co", "mixdrop.to",
  "erebus.cursed.st",
];

export function hostOf(url) {
  try { return new URL(String(url || "")).hostname.toLowerCase(); } catch { return ""; }
}

function hostMatches(host, suffix) {
  return host === suffix || host.endsWith(`.${suffix}`);
}

export function isKnownDeadHost(url) {
  const h = hostOf(url);
  return !!h && DEAD_HOSTS.some((d) => hostMatches(h, d));
}

/** Unwrap our own VPS proxy URL to the raw CDN URL so probing never uses VPS bandwidth. */
export function unwrapProxyForProbe(url, headers) {
  const raw = String(url || "").trim();
  const hdrs = { ...(headers || {}) };
  if (!raw) return { url: raw, headers: hdrs };
  try {
    const u = new URL(raw.startsWith("/") ? `https://nova.local${raw}` : raw);
    const isProxy = /\/(hls-proxy|video-proxy|seg-proxy|proxy\/hls)/.test(u.pathname);
    if (isProxy) {
      const inner = u.searchParams.get("url");
      const ref = u.searchParams.get("ref");
      if (inner) {
        if (ref && !hdrs.Referer && !hdrs.referer) {
          hdrs.Referer = ref;
          try { hdrs.Origin = new URL(ref).origin; } catch {}
        }
        return { url: inner, headers: hdrs };
      }
    }
    const ref = u.searchParams.get("ref");
    if (ref && !hdrs.Referer && !hdrs.referer) hdrs.Referer = ref;
  } catch {}
  return { url: raw, headers: hdrs };
}

/** True when a signed URL expiry param is already in the past. */
export function isSignedUrlExpired(url, now = Date.now()) {
  try {
    const u = new URL(String(url || ""));
    for (const key of ["exp", "expires", "expiry", "e", "validuntil", "valid_until"]) {
      const v = u.searchParams.get(key);
      if (!v || !/^\d{9,13}$/.test(v)) continue;
      let ts = Number(v);
      if (ts < 1e12) ts *= 1000;
      if (ts > 0 && ts < now) return true;
    }
  } catch {}
  return false;
}

export function isHlsUrl(url, kind) {
  if (kind === "hls") return true;
  const s = String(url || "").toLowerCase();
  return /\.m3u8(?:[?#]|$)|\/(?:hls|playlist|manifest)(?:\/|[?#]|$)|master\.txt(?:[?#]|$)/.test(s);
}

/** First playable URI inside an HLS playlist (variant or segment), absolute. */
export function firstHlsUri(playlistText, baseUrl) {
  const lines = String(playlistText || "").split(/\r?\n/).map((l) => l.trim());
  if (!lines.some((l) => l.startsWith("#EXTM3U"))) return null;
  for (const line of lines) {
    if (!line || line.startsWith("#")) continue;
    try { return new URL(line, baseUrl).toString(); } catch { return null; }
  }
  return null;
}

export function isPlaylistText(text) {
  return String(text || "").includes("#EXTM3U");
}

/** Zero-network rejection. Returns a reason string or null when probeable. */
export function zeroLayerReject({ url, isEmbed }) {
  const s = String(url || "").trim();
  if (!s) return "empty";
  if (s.startsWith("file://") || s.startsWith("content://")) return null;
  if (!/^https?:\/\//i.test(s)) return "bad_scheme";
  if (isKnownDeadHost(s)) return "dead_host";
  if (isSignedUrlExpired(s)) return "expired";
  if (!isEmbed && /\.(?:html?|php|aspx|jsp)(?:[?#]|$)/i.test(s)) return "html_page";
  return null;
}

/** Host reputation score: higher is better. rec = {ok, fail, avgMs} */
export function hostScore(rec) {
  if (!rec || (!rec.ok && !rec.fail)) return 0;
  const total = rec.ok + rec.fail;
  const rate = rec.ok / total;
  const speedBonus = rec.avgMs ? Math.max(0, 1 - rec.avgMs / 2000) : 0;
  return rate * 10 + speedBonus * 2 - Math.min(3, rec.fail * 0.3);
}

export function qualityRank(q) {
  const s = String(q || "").toLowerCase();
  if (s.includes("2160") || s.includes("4k")) return 5;
  if (s.includes("1080") || s.includes("fhd")) return 4;
  if (s.includes("720") || s.includes("hd")) return 3;
  if (s.includes("480")) return 2;
  if (s.includes("360") || s.includes("sd")) return 1;
  return 0;
}

/** Sort verified servers: reputation, then probe speed, then quality. */
export function sortVerified(list) {
  return [...list].sort((a, b) =>
    (b.healthScore || 0) - (a.healthScore || 0) ||
    (a.verifiedMs ?? 9999) - (b.verifiedMs ?? 9999) ||
    qualityRank(b.quality) - qualityRank(a.quality));
}
