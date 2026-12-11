/**
 * Pure download routing, native DownloadManager reconciliation, completion
 * detection, and concurrency queue dispatch logic.
 */

const NATIVE_INELIGIBLE_VPS_ROUTES = [
  "/api/anime/download-mp4",
  "/api/anime/video-proxy",
  "/api/anime/hls-proxy",
  "/api/anime/seg-proxy",
  "/api/animation/hls-proxy",
  "/api/animation/video-proxy",
  "/api/dubbed/stream",
  "/api/dubbed/carateen/stream",
  "/api/aw-dubbed/mf-stream",
  "/api/tg-media/stream",
  "/api/tg-stream/",
];

const NATIVE_FRIENDLY_DIRECT_HOSTS = [
  "pixeldrain.com",
  "pixeldrain.net",
  "drive.google.com",
  "googleusercontent.com",
  "buzzheavier.com",
  "buzzheav.com",
];

function safeLower(value) {
  return String(value || "").trim().toLowerCase();
}

const NOVA_VIP_DOWNLOAD_SITES = new Set([
  "nova_tg",
  "nova_tg_dub",
  "nova_vip",
  "tg",
]);

/**
 * Telegram NOVA VIP remains playable in Nova Film, but its media is served
 * from the owner's VPS storage. Hide/block only its download path so no
 * download or automatic fallback can route video bytes through the VPS.
 */
export function isNovaVipDownloadSource(source) {
  if (!source) return false;
  if (typeof source === "string") {
    const value = safeLower(source);
    return NOVA_VIP_DOWNLOAD_SITES.has(value) ||
      value.includes("nova vip") ||
      /(?:^|\/)api\/tg-(?:media\/stream|stream)\//.test(value) ||
      value.startsWith("tg://");
  }
  const site = safeLower(source.site || source.serverId || source.sourceId);
  if (NOVA_VIP_DOWNLOAD_SITES.has(site)) return true;
  const labels = [source.label, source.name, source.server, source.serverName]
    .map(safeLower)
    .join(" ");
  if (labels.includes("nova vip")) return true;
  return [source.url, source.directUrl, source.proxyUrl, source.hlsManifestUrl]
    .some((value) => isNovaVipDownloadSource(String(value || "")));
}

export function isHlsDownloadCandidate({ url, hlsManifestUrl }) {
  if (hlsManifestUrl && String(hlsManifestUrl).trim()) return true;
  const lower = safeLower(url);
  if (!lower) return false;
  if (lower.includes("/api/anime/download-mp4")) return false;
  return (
    /\.m3u8(?:[?#]|$)/i.test(lower) ||
    lower.includes("/api/anime/hls-proxy") ||
    lower.includes("/api/animation/hls-proxy")
  );
}

/**
 * Android's DownloadManager aborts with ERROR_CANNOT_RESUME (1008) or HTTP 400
 * whenever an endpoint omits ETag/Accept-Ranges or runs server-side proxy/ffmpeg
 * conversion. Only direct, progressive external CDN MP4 files belong on DownloadManager;
 * all first-party VPS endpoints & HLS tasks run on DownloadResumable / Phone HLS.
 */
export function shouldUseNativeDownloadManager({
  platformOs,
  hasNativeModule,
  url,
  hlsManifestUrl,
}) {
  if (platformOs !== "android" || !hasNativeModule) return false;
  if (isHlsDownloadCandidate({ url, hlsManifestUrl })) return false;

  const clean = String(url || "").trim();
  if (!/^https?:\/\//i.test(clean)) return false;

  const lower = clean.toLowerCase();
  for (const route of NATIVE_INELIGIBLE_VPS_ROUTES) {
    if (lower.includes(route)) return false;
  }

  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "anime-nova.top" || host === "animenovaa.duckdns.org") {
    return false;
  }

  if (/^download\d*\.mediafire\.com$/i.test(host)) return true;
  for (const h of NATIVE_FRIENDLY_DIRECT_HOSTS) {
    if (host === h || host.endsWith(`.${h}`)) return true;
  }
  return /\.(?:mp4|m4v|mov)(?:[?#]|$)/i.test(parsed.pathname);
}

/**
 * Ensures AppState foreground restore updates existing Android DownloadManager
 * entries in place instead of calling enqueueDownload -> cancelActiveDownload,
 * which previously deleted live jobs and threw "اختفت مهمة التنزيل من Android".
 */
export function canReconcileNativeRecordWithoutCancel(existingEntry, nativeRecord) {
  if (!existingEntry || !nativeRecord) return false;
  return (
    existingEntry.nativeJobId != null &&
    Number(existingEntry.nativeJobId) === Number(nativeRecord.jobId)
  );
}

/**
 * Detects both explicit Android `successful` records and records stuck at 100%
 * (`running`/`pending`/`paused` with `bytesWritten >= totalBytes > 0`) once the
 * file on disk is verified complete across consecutive polls.
 */
export function shouldFinalizeNativeDownload({
  status,
  bytesWritten,
  totalBytes,
  diskBytes,
  stablePolls,
}) {
  if (status === "successful") return true;
  if (status === "failed" || status === "unknown") return false;
  if (totalBytes > 0 && bytesWritten >= totalBytes) {
    const minValidDisk = Math.floor(totalBytes * 0.99);
    if (diskBytes >= minValidDisk && stablePolls >= 1) {
      return true;
    }
  }
  return false;
}

/**
 * Returns queued entries that may start immediately while enforcing maxConcurrent
 * active JS downloads (`downloading` && `!queued` && `nativeJobId == null`).
 */
export function pickQueuedEntriesToStart(entries, maxConcurrent = 2) {
  const list = Array.isArray(entries) ? entries : [];
  const runningJs = list.filter(
    (e) => e.status === "downloading" && !e.queued && e.nativeJobId == null,
  ).length;
  const slotsAvailable = Math.max(0, maxConcurrent - runningJs);
  if (slotsAvailable === 0) return [];
  return list
    .filter((e) => e.status === "downloading" && Boolean(e.queued))
    .slice(0, slotsAvailable);
}

/**
 * Detects Cartoon Dubbed 1 (/api/dubbed/stream -> foupix) proxy URLs.
 * Foupix drops/resets HTTP/2 streams with INTERNAL_ERROR when the VPS opens
 * 14 concurrent Range workers (triggered by dl=1 / X-Download-Token / missing Range / NovaAnime UA).
 */
export function isDubbedStreamProxyUrl(rawUrl) {
  const clean = String(rawUrl || "").trim();
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    return parsed.pathname.includes("/api/dubbed/stream");
  } catch {
    return clean.includes("/api/dubbed/stream");
  }
}

/**
 * Normalizes VPS download URLs:
 * - Adds `dl=1` ONLY for `/api/anime/video-proxy`.
 * - Explicitly strips `dl`, `download`, and `dlToken` from `/api/dubbed/stream`
 *   so the VPS serves it over its resilient single-stream proxy instead of flooding foupix.
 */
export function prepareDownloadRequestUrl(rawUrl) {
  const clean = String(rawUrl || "").trim();
  if (!clean) return clean;
  try {
    const parsed = new URL(clean);
    if (parsed.pathname.includes("/api/dubbed/stream")) {
      parsed.searchParams.delete("dl");
      parsed.searchParams.delete("download");
      parsed.searchParams.delete("dlToken");
      return parsed.toString();
    }
    if (parsed.pathname.includes("/api/anime/video-proxy")) {
      parsed.searchParams.set("dl", "1");
      return parsed.toString();
    }
  } catch {}
  return clean;
}

/**
 * Unwraps a plain first-party proxy/converter URL (hls-proxy, video-proxy,
 * download-mp4, seg-proxy) to the inner direct CDN URL + Referer so the
 * phone downloads straight from the CDN. Opaque/encrypted wrappers and
 * non-proxy URLs return null (caller keeps the original or falls back to
 * another server; Nova Film never routes video through the VPS).
 */
export function unwrapVpsProxyUrl(rawUrl) {
  const clean = String(rawUrl || "").trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean, "https://anime-nova.top");
    const path = parsed.pathname;
    const isWrapper =
      path.includes("/api/anime/hls-proxy") ||
      path.includes("/api/animation/hls-proxy") ||
      path.includes("/api/anime/video-proxy") ||
      path.includes("/api/animation/video-proxy") ||
      path.includes("/api/anime/download-mp4") ||
      path.includes("/api/film/download-mp4") ||
      path.includes("/api/anime/seg-proxy");
    if (!isWrapper) return null;
    const inner = (parsed.searchParams.get("url") || "").trim();
    if (!/^https?:\/\//i.test(inner)) return null;
    const ref = (parsed.searchParams.get("ref") || parsed.searchParams.get("referer") || "").trim();
    const headers = {};
    if (/^https?:\/\//i.test(ref)) {
      headers.Referer = ref;
      try { headers.Origin = new URL(ref).origin; } catch {}
    }
    return { url: inner, headers };
  } catch {
    return null;
  }
}

export function isVpsProxyWrapperUrl(rawUrl) {
  const clean = String(rawUrl || "");
  return /\/api\/(?:anime|animation|film)\/(?:hls-proxy|video-proxy|download-mp4|seg-proxy)/.test(clean);
}

/**
 * Picks download fallback alternatives: same quality bucket first (in the
 * caller's original server order — never reorders the visible list), then
 * any other quality, deduped by URL and capped. Each item: {url, quality}.
 */
export function pickDownloadAlternatives(sources, chosenUrl, chosenQuality, cap = 6) {
  const list = Array.isArray(sources) ? sources : [];
  const seen = new Set([String(chosenUrl || "")]);
  const same = [];
  const other = [];
  for (const src of list) {
    const url = String(src?.url || "").trim();
    if (!url || seen.has(url) || isNovaVipDownloadSource(src)) continue;
    seen.add(url);
    (String(src?.quality || "") === String(chosenQuality || "") ? same : other).push(src);
  }
  return [...same, ...other].slice(0, Math.max(0, cap));
}
