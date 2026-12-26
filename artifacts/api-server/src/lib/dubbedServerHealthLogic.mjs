/**
 * Pure, unit-tested logic for dubbed anime server health ranking,
 * segment retry heuristics, and Arabic-Toons slug normalization.
 */

export function parseQualityRank(quality) {
  const n = parseInt(String(quality || "").replace(/\D/g, "") || "0", 10);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Classify an HTTP probe result for AW-Dubbed sources (Pixeldrain / Mediafire).
 * - "alive": proven 200/206 playable response
 * - "dead": proven 404/410 deleted file (hide/drop!)
 * - "throttled": 403/429 hotlink/quota limit (demote below alive)
 * - "uncertain": timeout / 5xx / network error (keep as fallback below alive)
 */
export function classifyAwProbeStatus(status, ok = false) {
  if (ok || status === 200 || status === 206) return "alive";
  if (status === 404 || status === 410) return "dead";
  if (status === 403 || status === 429) return "throttled";
  return "uncertain";
}

/**
 * Filter proven-dead AW-Dubbed sources (404/410) and rank proven-alive
 * sources first while preserving quality order (1080p > 720p > 480p) within
 * each health tier.
 *
 * Fail-open safety: if every single source is uncertain/throttled (e.g. VPS
 * egress hiccup), keep them rather than returning an empty list. Proven 404/410
 * dead files are always removed when at least one non-dead source exists.
 */
export function rankAndFilterAwSources(sources, probeByUrl) {
  if (!Array.isArray(sources) || sources.length === 0) return [];
  const tierWeight = {
    alive: 0,
    uncertain: 1,
    throttled: 2,
    dead: 3,
  };
  const annotated = sources.map((src, idx) => {
    const key = String(src?.rawUrl || src?.hlsUrl || "");
    const state = probeByUrl && key && probeByUrl[key] ? probeByUrl[key] : "uncertain";
    return { src, idx, state, q: parseQualityRank(src?.quality) };
  });
  const nonDead = annotated.filter((x) => x.state !== "dead");
  const pool = nonDead.length > 0 ? nonDead : annotated.filter((x) => x.state !== "dead");
  pool.sort((a, b) => {
    const tDiff = (tierWeight[a.state] ?? 1) - (tierWeight[b.state] ?? 1);
    if (tDiff !== 0) return tDiff;
    const qDiff = b.q - a.q;
    if (qDiff !== 0) return qDiff;
    return a.idx - b.idx;
  });
  return pool.map((x) => x.src);
}

/**
 * Decide whether /api/anime/seg-proxy should retry an upstream segment request
 * without Origin (or via curl_cffi) after receiving a reject/5xx status.
 */
export function shouldRetrySegmentWithoutOrigin(status, url, referer = "") {
  if (![403, 429, 500, 502, 503, 504].includes(Number(status))) return false;
  const hay = (String(url || "") + " " + String(referer || "")).toLowerCase();
  return /(?:tnmr.org|lulustream|uqload|cdnz.quest|okprimeone|vidoba|anafast|film77|mp4plus|megamax|share4max|dood|ds2play|vidtube|streamruby|hyperwatching)/.test(hay);
}

/**
 * Normalize a bare Arabic-Toons slug (or full URL) into a valid HTTPS URL.
 */
export function normalizeBareArabicToonsSeries(value, base = "https://www.arabic-toons.com", allowedHosts = ["www.arabic-toons.com", "arabic-toons.com"]) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const hostSet = new Set(allowedHosts.map((h) => h.toLowerCase()));
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      if (
        u.protocol !== "https:" ||
        !hostSet.has(u.hostname.toLowerCase()) ||
        u.username ||
        u.password ||
        u.port ||
        !/-anime-streaming\.html$/i.test(u.pathname)
      ) {
        return null;
      }
      return base.replace(/\/+$/, "") + u.pathname;
    } catch {
      return null;
    }
  }
  // Safe bare slug (letters, digits, hyphens, optional trailing .html)
  const cleanSlug = raw.replace(/^\/+/, "");
  if (!/^[a-z0-9][a-z0-9._-]{1,140}$/i.test(cleanSlug) || cleanSlug.includes("..")) {
    return null;
  }
  const suffix = /-anime-streaming\.html$/i.test(cleanSlug)
    ? cleanSlug
    : cleanSlug.replace(/\.html$/i, "") + "-anime-streaming.html";
  return base.replace(/\/+$/, "") + "/" + suffix;
}
