/**
 * Next-episode prefetch (Anime Nova only, opt-in per watch screen).
 *
 * Shared by the general and black-screen-special builds: this is plain JS
 * above the player, so it never touches the player engine or video surface.
 * Nova Film screens simply never call it (default off).
 *
 * Rules enforced here:
 *  - Start only in the last 60-90s of *advancing* playback (paused = the
 *    position stopped advancing, so no start; callers also cancel on stall
 *    and on AppState background).
 *  - No start on a metered / data-saver connection when the platform
 *    exposes that signal (navigator.connection); absent signal = allowed.
 *  - Exactly one in-flight prefetch at a time, deduped by key, abortable.
 *    A failed key is not retried during the same end-of-episode window.
 *  - Only the source resolution + playlist/manifest are fetched. Media
 *    segments are never downloaded: HLS playlists are read with a byte cap,
 *    progressive files get a HEAD (or a 1-byte range if HEAD is refused).
 *  - Signed-URL expiry is parsed when present; an entry is single-use and
 *    is dropped instead of played when it is expired or about to expire,
 *    so the switch falls back to the normal fresh resolution.
 */

export const PREFETCH_WINDOW_SEC = 90;
export const PREFETCH_MIN_REMAINING_SEC = 3;
export const PREFETCH_ENTRY_TTL_MS = 4 * 60_000;
export const PREFETCH_EXPIRY_MARGIN_MS = 15_000;
export const PREFETCH_FAILURE_COOLDOWN_MS = 120_000;
export const PREFETCH_MAX_ENTRIES = 4;
export const MANIFEST_MAX_BYTES = 262_144;

export function isMeteredConnection(connection) {
  if (!connection) return false;
  if (connection.saveData) return true;
  const type = String(connection.effectiveType || "").toLowerCase();
  return type === "slow-2g" || type === "2g";
}

export function currentConnection() {
  try {
    return globalThis.navigator?.connection ?? null;
  } catch {
    return null;
  }
}

/**
 * Decide whether playback has entered the prefetch window.
 * `previousPosition` is the position seen on the previous progress tick:
 * requiring position > previousPosition is the pause guard, because a
 * paused player either stops reporting progress or reports a frozen one.
 */
export function shouldPrefetchNextEpisode({
  position,
  duration,
  previousPosition,
  hasNextEpisode,
  enabled = true,
  appActive = true,
  metered = false,
  windowSec = PREFETCH_WINDOW_SEC,
} = {}) {
  if (!enabled || !hasNextEpisode || !appActive || metered) return false;
  const pos = Number(position);
  const dur = Number(duration);
  const prev = Number(previousPosition);
  if (!Number.isFinite(pos) || !Number.isFinite(dur) || dur <= 0 || pos <= 0) return false;
  if (!Number.isFinite(prev) || pos <= prev) return false; // paused / stalled / first tick
  const remaining = dur - pos;
  // Short episodes: never start before the halfway point.
  const window = Math.min(windowSec, Math.max(30, dur / 2));
  return remaining <= window && remaining >= PREFETCH_MIN_REMAINING_SEC;
}

function epochToMs(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  // Seconds since epoch are ~1.7e9 today; milliseconds ~1.7e12.
  return n < 1e11 ? n * 1000 : n;
}

/** Best-effort signed-URL expiry (ms epoch) or null when not stated. */
export function parseSignedExpiryMs(url) {
  if (!url || typeof url !== "string") return null;
  let parsed;
  try {
    parsed = new URL(url, "https://placeholder.invalid");
  } catch {
    return null;
  }
  const params = parsed.searchParams;
  for (const name of ["exp", "expires", "expiry", "validUntil", "valid_until", "e"]) {
    const ms = epochToMs(params.get(name));
    // Ignore small values (e.g. e=1 flags) that are not timestamps.
    if (ms && ms > 1_500_000_000_000) return ms;
  }
  // AWS-style: X-Amz-Date + X-Amz-Expires (seconds).
  const amzDate = params.get("X-Amz-Date");
  const amzExpires = Number(params.get("X-Amz-Expires"));
  if (amzDate && Number.isFinite(amzExpires) && amzExpires > 0) {
    const m = amzDate.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
    if (m) {
      const start = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
      return start + amzExpires * 1000;
    }
  }
  // JWT in a token-ish parameter: read exp from the payload (no verification;
  // this only decides freshness, never trust).
  for (const name of ["token", "jwt", "auth", "signature"]) {
    const raw = params.get(name) || "";
    const parts = raw.split(".");
    if (parts.length !== 3) continue;
    try {
      const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      const json = typeof globalThis.atob === "function"
        ? globalThis.atob(b64)
        : Buffer.from(b64, "base64").toString("utf8");
      const payload = JSON.parse(json);
      const ms = epochToMs(payload?.exp);
      if (ms) return ms;
    } catch {
      /* not a JWT */
    }
  }
  return null;
}

export function entryExpiresAtMs({ fetchedAtMs, url, ttlMs = PREFETCH_ENTRY_TTL_MS }) {
  const signed = parseSignedExpiryMs(url);
  const ttlExpiry = fetchedAtMs + ttlMs;
  return signed ? Math.min(signed, ttlExpiry) : ttlExpiry;
}

export function isEntryFresh(entry, nowMs, marginMs = PREFETCH_EXPIRY_MARGIN_MS) {
  return Boolean(entry) && entry.expiresAtMs - nowMs > marginMs;
}

function isHlsUrl(url, kindHint) {
  if (kindHint === "hls") return true;
  if (kindHint === "progressive") return false;
  return /\.m3u8(?:[?#]|$)/i.test(String(url || "")) || /\/hls\//i.test(String(url || ""));
}

/**
 * Fetch only the playlist/manifest (HLS, byte-capped) or HEAD (progressive).
 * Never downloads a media segment. Returns { ok, status, kind, bytesRead }.
 */
export async function probeManifestOnly(url, {
  signal,
  fetchImpl = globalThis.fetch,
  headers,
  kindHint,
  maxBytes = MANIFEST_MAX_BYTES,
  timeoutMs = 6_000,
} = {}) {
  if (!url || typeof fetchImpl !== "function") return { ok: false, status: 0, kind: "none", bytesRead: 0 };
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) return { ok: false, status: 0, kind: "aborted", bytesRead: 0 };
    signal.addEventListener?.("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    if (!isHlsUrl(url, kindHint)) {
      let res = await fetchImpl(url, { method: "HEAD", signal: ctrl.signal, headers });
      if (res.status === 405 || res.status === 501) {
        // HEAD refused: a single byte proves the signed URL is alive
        // without pulling the file/segment.
        res = await fetchImpl(url, {
          method: "GET",
          signal: ctrl.signal,
          headers: { ...(headers || {}), Range: "bytes=0-0" },
        });
        try { await res.body?.cancel?.(); } catch { /* already closed */ }
        return { ok: res.ok || res.status === 206, status: res.status, kind: "range1", bytesRead: 0 };
      }
      return { ok: res.ok, status: res.status, kind: "head", bytesRead: 0 };
    }
    const res = await fetchImpl(url, { method: "GET", signal: ctrl.signal, headers });
    if (!res.ok || !res.body?.getReader) {
      return { ok: res.ok, status: res.status, kind: "manifest", bytesRead: 0 };
    }
    const reader = res.body.getReader();
    let bytesRead = 0;
    let head = "";
    const decoder = new TextDecoder();
    while (bytesRead < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      bytesRead += value.byteLength;
      if (head.length < 64) head += decoder.decode(value, { stream: true }).slice(0, 64);
      if (bytesRead >= maxBytes) break;
    }
    try { await reader.cancel(); } catch { /* done */ }
    return {
      ok: head.includes("#EXTM3U"),
      status: res.status,
      kind: "manifest",
      bytesRead: Math.min(bytesRead, maxBytes),
    };
  } catch {
    return { ok: false, status: 0, kind: ctrl.signal.aborted ? "aborted" : "error", bytesRead: 0 };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onAbort);
  }
}

/** Pick the variant playlist URI closest to the wanted quality height. */
export function selectVariantPlaylist(masterText, quality) {
  const wanted = Number(String(quality || "").match(/(\d{3,4})/)?.[1]) || 720;
  const lines = String(masterText || "").split(/\r?\n/);
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
    const height = Number(lines[i].match(/RESOLUTION=\d+x(\d+)/)?.[1]) || 0;
    const uri = (lines[i + 1] || "").trim();
    if (uri && !uri.startsWith("#")) variants.push({ height, uri });
  }
  if (!variants.length) return null;
  const exact = variants.find((v) => v.height === wanted);
  if (exact) return exact.uri;
  const below = variants.filter((v) => v.height && v.height < wanted)
    .sort((a, b) => b.height - a.height)[0];
  if (below) return below.uri;
  return variants.sort((a, b) => (a.height || 1e9) - (b.height || 1e9))[0].uri;
}

/**
 * Single-flight, deduped, cancellable prefetch store.
 * resolver(signal) must return { value, url } or null; `url` is the signed
 * playback/manifest URL used for expiry. The resolver owns exactly one
 * constrained resolution request plus probeManifestOnly.
 */
export function createNextEpisodePrefetcher({
  now = () => Date.now(),
  ttlMs = PREFETCH_ENTRY_TTL_MS,
  failureCooldownMs = PREFETCH_FAILURE_COOLDOWN_MS,
  maxEntries = PREFETCH_MAX_ENTRIES,
} = {}) {
  const cache = new Map(); // key -> { value, url, fetchedAtMs, expiresAtMs }
  const failedAt = new Map(); // key -> ms
  let inFlight = null; // { key, controller, promise }

  function prune() {
    const t = now();
    for (const [key, entry] of cache) {
      if (!isEntryFresh(entry, t, 0)) cache.delete(key);
    }
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
  }

  function start(key, resolver) {
    if (!key || typeof resolver !== "function") return null;
    prune();
    const cached = cache.get(key);
    if (cached && isEntryFresh(cached, now())) return Promise.resolve(cached);
    if (inFlight?.key === key) return inFlight.promise; // dedupe
    const failed = failedAt.get(key);
    if (failed && now() - failed < failureCooldownMs) return null; // no retry storm
    if (inFlight) inFlight.controller.abort(); // one request at a time

    const controller = new AbortController();
    const promise = (async () => {
      try {
        const result = await resolver(controller.signal);
        if (controller.signal.aborted || !result?.value) {
          if (!controller.signal.aborted) failedAt.set(key, now());
          return null;
        }
        const fetchedAtMs = now();
        const entry = {
          value: result.value,
          url: result.url || "",
          fetchedAtMs,
          expiresAtMs: entryExpiresAtMs({ fetchedAtMs, url: result.url, ttlMs }),
        };
        if (!isEntryFresh(entry, fetchedAtMs)) {
          failedAt.set(key, fetchedAtMs);
          return null;
        }
        cache.set(key, entry);
        prune();
        return entry;
      } catch {
        if (!controller.signal.aborted) failedAt.set(key, now());
        return null;
      } finally {
        if (inFlight?.controller === controller) inFlight = null;
      }
    })();
    inFlight = { key, controller, promise };
    return promise;
  }

  /** Cancel the in-flight prefetch (pause stall, background, unmount). */
  function cancel() {
    if (!inFlight) return false;
    inFlight.controller.abort();
    inFlight = null;
    return true;
  }

  /**
   * Single-use take at switch time. Waits (bounded) for an in-flight
   * prefetch of the same key instead of starting a second resolution.
   * Expired / near-expiry entries are dropped, never returned.
   */
  async function take(key, { waitMs = 20_000 } = {}) {
    if (!key) return null;
    prune();
    let entry = cache.get(key);
    if (!entry && inFlight?.key === key) {
      entry = await Promise.race([
        inFlight.promise,
        new Promise((resolve) => setTimeout(() => resolve(null), waitMs)),
      ]);
    }
    if (!entry) return null;
    cache.delete(key);
    return isEntryFresh(entry, now()) ? entry : null;
  }

  function peek(key) {
    const entry = cache.get(key);
    return entry && isEntryFresh(entry, now()) ? entry : null;
  }

  return {
    start,
    cancel,
    take,
    peek,
    get inFlightKey() { return inFlight?.key ?? null; },
    get size() { return cache.size; },
  };
}

/** Process-wide store: survives router.replace between episodes. */
export const nextEpisodePrefetcher = createNextEpisodePrefetcher();

export function cancelNextEpisodePrefetch() {
  return nextEpisodePrefetcher.cancel();
}
