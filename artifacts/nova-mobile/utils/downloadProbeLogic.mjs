/**
 * Pure MP4 probe / multipart-plan / dedupe / error-classification logic.
 * No React Native imports: node --test verifies every branch.
 *
 * Rule enforced by callers: NO external handoff (Android DownloadManager,
 * ADM, browser) and no "completed" state without a phone-side Range probe
 * proving status + content-type + plausible total size + MP4/ftyp head.
 */

export const MIN_PLAUSIBLE_EPISODE_BYTES = 1024 * 1024; // 1 MiB
export const MP4_PROBE_RANGE_BYTES = 16 * 1024;
export const MP4_CHUNK_BYTES = 2 * 1024 * 1024;
export const PROGRESS_CAP_BEFORE_VERIFY = 0.99;

function asciiSlice(bytes, start, end) {
  let out = "";
  const lim = Math.min(bytes.length, end);
  for (let i = start; i < lim; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}

export function headLooksLikeVideo(bytes) {
  if (!bytes || bytes.length < 12) return false;
  const box = asciiSlice(bytes, 4, 8);
  if (["ftyp", "styp", "moov", "mdat", "wide", "free", "moof"].includes(box)) return true;
  if (bytes.length >= 189 && bytes[0] === 0x47 && bytes[188] === 0x47) return true; // MPEG-TS
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return true; // MKV
  return false;
}

export function headLooksLikeTextPayload(bytes) {
  if (!bytes || bytes.length < 4) return false;
  const head = asciiSlice(bytes, 0, 96).trimStart().toLowerCase();
  return (
    head.startsWith("<!doctype") || head.startsWith("<html") || head.startsWith("<head") ||
    head.startsWith("<body") || head.startsWith("<?xml") || head.startsWith('{"error"') ||
    head.startsWith('{"message"') || head.startsWith("403 forbidden") ||
    head.startsWith("404 not found") || head.startsWith("access denied") ||
    head.startsWith("#extm3u") || head.startsWith("error") && head.length < 96 && !headLooksLikeVideo(bytes)
  );
}

export function parseContentRange(value) {
  const m = String(value || "").trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!m) return null;
  return {
    start: Number(m[1]),
    end: Number(m[2]),
    total: m[3] === "*" ? 0 : Number(m[3]),
  };
}

/**
 * verdict: "ok" (proven real video, safe for external handoff / multipart),
 * "fake" (protection page / tiny / wrong type / dead link — never hand off,
 * never notify complete), "unknown" (probe inconclusive — internal
 * verifying download only, still never external).
 */
export function evaluateMp4Probe({ status, contentType, contentRange, contentLength, headBytes } = {}) {
  const ct = String(contentType || "").toLowerCase();
  const range = parseContentRange(contentRange);
  const declared = Number(contentLength) > 0 ? Number(contentLength) : 0;
  const totalBytes = range?.total > 0 ? range.total : status === 200 ? declared : 0;
  const rangeSupported = status === 206 && Boolean(range) && range.start === 0;
  const base = { totalBytes, rangeSupported, status: Number(status) || 0 };

  if (status === 401 || status === 403 || status === 404 || status === 410 || status === 451) {
    return { ...base, verdict: "fake", reason: `http_${status}`,
      messageAr: "السيرفر رفض رابط التنزيل أو انتهت صلاحيته. جرّب سيرفراً آخر أو أعد المحاولة لاحقاً." };
  }
  if (status === 429 || status >= 500) {
    return { ...base, verdict: "unknown", reason: `http_${status}`,
      messageAr: "السيرفر مشغول مؤقتاً. أعد المحاولة بعد قليل أو جرّب سيرفراً آخر." };
  }
  if (status !== 200 && status !== 206) {
    return { ...base, verdict: status ? "fake" : "unknown", reason: `http_${status || 0}`,
      messageAr: "تعذر التحقق من رابط التنزيل. جرّب سيرفراً آخر." };
  }
  if (/mpegurl|dash\+xml/.test(ct)) {
    return { ...base, verdict: "fake", reason: "hls_not_mp4",
      messageAr: "هذا السيرفر يبث بصيغة HLS وليس ملف MP4 مباشراً." };
  }
  if (/text\/html|application\/json|application\/xml|text\/xml/.test(ct)) {
    return { ...base, verdict: "fake", reason: "protection_page",
      messageAr: "أعاد السيرفر صفحة حماية بدلاً من ملف الفيديو. جرّب سيرفراً آخر." };
  }
  if (/text\/plain/.test(ct) && !(headBytes && headLooksLikeVideo(headBytes))) {
    return { ...base, verdict: "fake", reason: "protection_page",
      messageAr: "أعاد السيرفر صفحة حماية بدلاً من ملف الفيديو. جرّب سيرفراً آخر." };
  }
  if (headBytes && headBytes.length >= 4 && headLooksLikeTextPayload(headBytes)) {
    return { ...base, verdict: "fake", reason: "text_payload",
      messageAr: "أعاد السيرفر صفحة خطأ بدلاً من ملف الفيديو. جرّب سيرفراً آخر." };
  }
  if (totalBytes > 0 && totalBytes < MIN_PLAUSIBLE_EPISODE_BYTES) {
    return { ...base, verdict: "fake", reason: "too_small",
      messageAr: "الملف الذي أعاده السيرفر صغير جداً وليس حلقة فيديو حقيقية. جرّب سيرفراً آخر." };
  }
  const headOk = headBytes ? headLooksLikeVideo(headBytes) : false;
  // A 206 answer to our Range probe with a plausible total and a video (or
  // octet-stream) content type already proves a real ranged file even when
  // the head bytes could not be read without downloading a huge body.
  // Protection pages answer text/html or tiny bodies and are rejected above.
  if (!headBytes && rangeSupported && totalBytes >= MIN_PLAUSIBLE_EPISODE_BYTES &&
      (!ct || /video\/|octet-stream|mp4/.test(ct))) {
    return { ...base, verdict: "ok", reason: "range_proven", messageAr: "" };
  }
  if (headBytes && headBytes.length >= 12 && !headOk) {
    return { ...base, verdict: "fake", reason: "bad_container_head",
      messageAr: "بداية الملف ليست فيديو MP4 صالحاً. جرّب سيرفراً آخر." };
  }
  if (!headOk) {
    return { ...base, verdict: "unknown", reason: "no_head_bytes",
      messageAr: "تعذر التحقق من بداية ملف الفيديو." };
  }
  if (totalBytes <= 0) {
    // Real video head but unknown total: internal verifying path only.
    return { ...base, verdict: "unknown", reason: "unknown_total",
      messageAr: "لم يعلن السيرفر حجم الملف." };
  }
  return { ...base, verdict: "ok", reason: "ok", messageAr: "" };
}

/** 4–8 parallel Range workers, scaled by size; 0 = not worth multipart. */
export function planMp4Multipart(totalBytes, { chunkBytes = MP4_CHUNK_BYTES, maxWorkers = 6 } = {}) {
  const total = Math.floor(Number(totalBytes) || 0);
  if (total < 4 * 1024 * 1024) return { workers: 0, chunkBytes, chunkCount: 0, chunks: [] };
  const targetWorkers = total >= 20 * 1024 * 1024 ? 6 : 4;
  const workers = Math.max(1, Math.min(targetWorkers, Number(maxWorkers) || 6));
  const chunkCount = Math.ceil(total / chunkBytes);
  const chunks = [];
  for (let i = 0; i < chunkCount; i += 1) {
    const start = i * chunkBytes;
    chunks.push({ index: i, start, end: Math.min(total, start + chunkBytes) - 1 });
  }
  return { workers: Math.min(workers, chunkCount), chunkBytes, chunkCount, chunks };
}

export function multipartDoneBytes(doneFlags, totalBytes, chunkBytes = MP4_CHUNK_BYTES) {
  if (!Array.isArray(doneFlags)) return 0;
  let bytes = 0;
  for (let i = 0; i < doneFlags.length; i += 1) {
    if (!doneFlags[i]) continue;
    const start = i * chunkBytes;
    bytes += Math.max(0, Math.min(totalBytes, start + chunkBytes) - start);
  }
  return Math.min(bytes, totalBytes || bytes);
}

/** Progress is capped at 99% until the file on disk is verified. */
export function cappedProgress(bytesWritten, totalBytes) {
  if (!(totalBytes > 0) || !(bytesWritten > 0)) return 0;
  return Math.max(0.01, Math.min(bytesWritten / totalBytes, PROGRESS_CAP_BEFORE_VERIFY));
}

export function qualityBucket(quality) {
  const q = String(quality || "").toLowerCase();
  const m = q.match(/(2160|1440|1080|720|576|480|420|360|240)/);
  if (m) return m[1];
  if (q.includes("4k")) return "2160";
  if (q.includes("fhd")) return "1080";
  if (/\bhd\b/.test(q)) return "720";
  if (/\bsd\b/.test(q)) return "480";
  return "auto";
}

/**
 * One task per work + episode + quality + SERVER. Pressing a second server
 * for the same episode/quality is an explicit user choice and must start
 * its own task (its file path is per-site too); treating it as a duplicate
 * made the button spin then silently return to "تنزيل" while another
 * server was downloading, and overwrote the running task URL.
 */
export function downloadDedupeKey({ animeId, ep, quality, site }) {
  const siteKey = String(site || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return `${Number(animeId) || 0}_ep${Number(ep) || 0}_${qualityBucket(quality)}_${siteKey}`;
}

export function findDuplicateDownload(entries, candidate) {
  const key = downloadDedupeKey(candidate);
  return (Array.isArray(entries) ? entries : []).find(
    (e) => e && downloadDedupeKey(e) === key,
  ) || null;
}

export function checkFreeSpace({ freeBytes, neededBytes, marginBytes = 64 * 1024 * 1024 }) {
  const free = Number(freeBytes);
  const needed = Number(neededBytes) || 0;
  if (!Number.isFinite(free) || free < 0) return { ok: true, reason: "unknown_free" };
  if (needed > 0 && free < needed + marginBytes) {
    return { ok: false, reason: "insufficient_space",
      messageAr: "مساحة التخزين غير كافية لتنزيل هذه الحلقة. حرّر مساحة ثم أعد المحاولة." };
  }
  if (needed <= 0 && free < 256 * 1024 * 1024) {
    return { ok: false, reason: "insufficient_space",
      messageAr: "مساحة التخزين المتبقية قليلة جداً. حرّر مساحة ثم أعد المحاولة." };
  }
  return { ok: true, reason: "ok" };
}

/**
 * Classify a segment/MP4 fetch failure: expired signed URLs must trigger a
 * manifest re-resolve immediately instead of retrying the dead URL;
 * 429/5xx/network retry with backoff; other 4xx fail the candidate.
 */
export function classifyFetchFailure({ status, errorName, message } = {}) {
  const s = Number(status) || 0;
  if (s === 401 || s === 403 || s === 404 || s === 410) {
    return { kind: "expired_or_rejected", retrySameUrl: false, reResolve: true,
      messageAr: "انتهت صلاحية روابط البث أو رفضها السيرفر. تتم إعادة جلب روابط جديدة…" };
  }
  if (s === 429 || s >= 500) {
    return { kind: "server_busy", retrySameUrl: true, reResolve: false,
      messageAr: "السيرفر مشغول مؤقتاً، تتم إعادة المحاولة…" };
  }
  if (s >= 400) {
    return { kind: "http_error", retrySameUrl: false, reResolve: true,
      messageAr: `رفض السيرفر طلب التنزيل (HTTP ${s}). جرّب سيرفراً آخر.` };
  }
  const text = `${errorName || ""} ${message || ""}`.toLowerCase();
  if (text.includes("abort")) {
    return { kind: "aborted", retrySameUrl: false, reResolve: false, messageAr: "" };
  }
  return { kind: "network", retrySameUrl: true, reResolve: false,
    messageAr: "انقطع الاتصال أثناء التنزيل، تتم إعادة المحاولة دون فقدان التقدم…" };
}

export function retryDelayMs(attempt, { baseMs = 350, capMs = 8000, retryAfterSec = 0 } = {}) {
  const ra = Number(retryAfterSec) > 0 ? Math.min(Number(retryAfterSec) * 1000, 30000) : 0;
  const backoff = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt));
  // Deterministic jitter (attempt-derived) avoids thundering herd in tests.
  const jitter = ((attempt + 1) * 137) % 300;
  return Math.max(ra, backoff + jitter);
}

/** A segment body that is HTML/JSON/a playlist/tiny is never written. */
export function validateSegmentBytes(bytes, { expectInit = false } = {}) {
  if (!bytes || bytes.length === 0) return { ok: false, reason: "empty" };
  if (bytes.length < 188 && !expectInit) return { ok: false, reason: "too_small" };
  if (headLooksLikeTextPayload(bytes)) return { ok: false, reason: "text_payload" };
  return { ok: true, reason: "ok" };
}

/** True when a running download made no byte/segment progress for stallMs. */
export function isDownloadStalled({ lastProgressAt, now, stallMs = 50_000 } = {}) {
  const last = Number(lastProgressAt) || 0;
  const current = Number(now) || 0;
  return last > 0 && current - last >= stallMs;
}

/**
 * Stall recovery must never delete partial progress. The native cancel
 * path deletes the workspace and .part/.mpart files, so a stall first
 * pauses and restarts the SAME native engine (cached segments/chunks
 * resume) a few times; only then may the caller fall back to another
 * engine, still keeping the partial files on disk.
 */
export const MAX_STALL_RESUME_ATTEMPTS = 3;
export function planStallRecovery({ attempts = 0 } = {}) {
  const n = Math.max(0, Number(attempts) || 0);
  return n < MAX_STALL_RESUME_ATTEMPTS
    ? "resume_same_engine"
    : "fallback_keep_partial";
}


/**
 * Activity/idle timeout (ms) that resets whenever bytes arrive on the socket.
 * Replaces fixed total request timeouts that killed healthy slow-network chunks.
 */
export function computeIdleTimeoutMs(kind = "mp4", attempt = 0) {
  const a = Math.max(0, Number(attempt) || 0);
  if (kind === "hls") {
    return Math.min(45_000, 15_000 + a * 5_000);
  }
  return Math.min(55_000, 20_000 + a * 7_500);
}

/**
 * True when an HTTP error or message indicates a signed link/token expired
 * mid-download and should be refreshed IN-PLACE without wiping partial bytes.
 */
export function shouldTriggerInPlaceLinkRefresh(status, message = "") {
  const s = Number(status) || 0;
  if (s === 401 || s === 403 || s === 410) return true;
  return /expired|انتهت صلاحية|رفضها السيرفر|HTTP (401|403|410)/i.test(String(message || ""));
}

/**
 * Build adaptive multipart chunk size for weak vs fast connections while
 * keeping persisted .mpart state compatible when chunkBytes matches saved state.
 */
export function computeAdaptiveMp4ChunkBytes(totalBytes, failedAttempts = 0) {
  const total = Math.max(0, Number(totalBytes) || 0);
  const fails = Math.max(0, Number(failedAttempts) || 0);
  if (fails >= 2) return 768 * 1024; // 768 KiB on flaky networks
  if (total > 0 && total < 300 * 1024 * 1024) return 1536 * 1024; // 1.5 MiB
  return MP4_CHUNK_BYTES; // 2 MiB
}

/**
 * True when an error represents a transient HTTP/2 / OkHttp stream reset or
 * connection drop that is safe to retry once cleanly.
 */
export function isTransientStreamResetError(errOrMsg) {
  const msg = String(errOrMsg instanceof Error ? errOrMsg.message : errOrMsg || "").toLowerCase();
  return /stream was reset|rst_stream|econnreset|socket hang up|network request failed|unexpected end of stream|broken pipe|connection reset/.test(msg);
}

/**
 * Converts raw English HTTP / OkHttp / fetch errors into clear Arabic copy for
 * download alerts and queue cards, while preserving already-Arabic messages.
 */
export function formatDownloadErrorAr(
  errOrMsg,
  fallbackAr = "تعذر إكمال التنزيل. جرّب سيرفراً آخر أو أعد المحاولة.",
) {
  const raw = String(errOrMsg instanceof Error ? errOrMsg.message : errOrMsg || "").trim();
  if (!raw) return fallbackAr;
  const low = raw.toLowerCase();
  if (/stream was reset|rst_stream|econnreset|socket hang up|unexpected end of stream|connection reset/.test(low)) {
    return "انقطع الاتصال أثناء تجهيز الرابط. أعد المحاولة أو جرّب سيرفراً آخر.";
  }
  if (/network request failed|failed to fetch|fetch failed|unable to resolve host|no address associated/.test(low)) {
    return "تعذر الاتصال بالسيرفر. تحقق من الإنترنت وأعد المحاولة.";
  }
  if (/timeout|timed out|aborted|abort/.test(low)) {
    return "انتهت مهلة الاتصال بالسيرفر. أعد المحاولة أو جرّب سيرفراً آخر.";
  }
  if (/http\s*(404|410)|404 not found/.test(low)) {
    return "الرابط غير متاح حالياً على هذا السيرفر. جرّب سيرفراً آخر.";
  }
  if (/http\s*(401|403)|forbidden|unauthorized/.test(low)) {
    return "رفض السيرفر طلب التنزيل أو انتهت صلاحية الرابط. جرّب سيرفراً آخر.";
  }
  if (/http\s*(429|500|502|503|504)|bad gateway|service unavailable/.test(low)) {
    return "السيرفر مزدحم أو غير متاح حالياً. أعد المحاولة أو جرّب سيرفراً آخر.";
  }
  if (/no direct sources|no playable source|animerift download unavailable|donghua download unavailable|empty upstream|empty response/.test(low)) {
    return "لم يتم العثور على رابط تنزيل صالح من هذا السيرفر. جرّب سيرفراً آخر.";
  }
  if (/[؀-ۿ]/.test(raw)) return raw;
  return fallbackAr;
}

const MOVIEBOX_DIRECT_HOSTS = [
  "aoneroom.com",
  "movieboxhd.net",
  "moviebox.ph",
  "themoviebox.xyz",
  "fmoviesunblocked.net",
  "hakunaymatata.com",
];

export function isMovieBoxCdnHost(url) {
  try {
    const host = new URL(String(url || "").trim()).hostname.toLowerCase();
    return MOVIEBOX_DIRECT_HOSTS.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}

/**
 * Normalizes direct download headers for speed & CDN compatibility:
 * - Always sends `Accept-Encoding: identity` so video transfers skip compression
 *   and keep byte-exact Content-Length resume accounting.
 * - For MovieBox CDNs, guarantees `Referer`/`Origin` for movieboxhd.net to avoid HTTP 429.
 */
export function applyDirectDownloadHeaders(targetUrl, headers = {}) {
  const out = { ...(headers || {}) };
  const hasHeader = (name) => Object.keys(out).some((k) => k.toLowerCase() === name);
  if (!hasHeader("accept-encoding")) {
    out["Accept-Encoding"] = "identity";
  }
  if (isMovieBoxCdnHost(targetUrl)) {
    if (!hasHeader("referer")) out["Referer"] = "https://movieboxhd.net/";
    if (!hasHeader("origin")) out["Origin"] = "https://movieboxhd.net";
  }
  return out;
}

/**
 * Returns true when a download error message indicates an expired signed URL,
 * rejected CDN link, fake HTML protection/error page, or dead upstream stream
 * that should trigger automatic fresh-link renewal before giving up.
 */
export function isExpiredOrRejectedDownloadReason(reason) {
  const raw = String(reason || "").trim();
  if (!raw) return false;
  if (/المساحة|no space|enospc|تم الإلغاء|cancelled|canceled|aborted/i.test(raw)) {
    return false;
  }
  return /انتهت صلاحية|رفضها السيرفر|رفض رابط|صفحة حماية|صفحة خطأ|ليست فيديو|صغير جداً|ملفاً غير صالح|تأخر السيرفر|غير متاح|expired|http[_ ]?(401|403|404|410|451)|connection reset|unknownhost|تعذر تنزيل مقاطع البث|فشل التنزيل/i.test(raw);
}

/**
 * Builds the ordered, deduplicated site recovery queue for expired/rejected links.
 * For AnimeRift CR2 (sub/dub), tries fresh download link -> playback link (#play)
 * -> nearest alternate quality on the same server (#altq) before other servers.
 */
export function buildFreshRecoveryQueue(primarySite, fallbackSites = []) {
  const rawSites = [primarySite, ...(Array.isArray(fallbackSites) ? fallbackSites : [])]
    .map((site) => String(site || "").trim())
    .filter(Boolean);
  const expanded = [];
  for (const s of rawSites) {
    expanded.push(s);
    if (s === "animerift_cr2" || s === "animerift_cr2_dub") {
      expanded.push(`${s}#play`);
      expanded.push(`${s}#altq`);
    }
  }
  return [...new Set(expanded)];
}
