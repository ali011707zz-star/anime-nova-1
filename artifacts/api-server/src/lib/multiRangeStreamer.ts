import type { Request as ExpressRequest, Response as ExpressResponse } from "express";
import { setMaxListeners } from "node:events";
import {
  PLAYBACK_PARALLEL_PROFILE,
  clampPlaybackWorkers,
  playbackHostGate,
  type HostGate,
} from "./playbackParallelLogic.mjs";

export interface MultiRangeStreamOptions {
  url: string;
  upstreamHeaders: Record<string, string>;
  req: ExpressRequest;
  res: ExpressResponse;
  isDownload?: boolean;
  /**
   * "playback" opts into the throttled-host profile: 4-6 workers, a small
   * first range streamed piece by piece, a per-host upstream gate, and
   * strict chunk validation. Omitted/"download" keeps the exact existing
   * download behaviour (host worker table, 512 KB chunks, buffered first
   * chunk).
   */
  mode?: "playback" | "download";
  chunkSize?: number;
  firstChunkSize?: number;
  workers?: number;
  maxAheadChunks?: number;
  /** Test seam; production playback uses the shared per-host gate. */
  hostGate?: HostGate;
  fallbackCfFetch?: (rangeHeader?: string, signal?: AbortSignal) => Promise<Response | null>;
  /**
   * Called once when the probe is rejected with 400/503 — the signature
   * of an expired/token-bound upstream URL. Return a freshly extracted
   * URL for the same media to retry the probe against it, or null to
   * keep the original failure. Never called after bytes were sent.
   */
  refreshUrl?: (status: number) => Promise<string | null>;
  onUpstreamCheck?: (r: Response, currentUrl: string, headers: Record<string, string>, signal: AbortSignal) => Promise<{ url: string; response: Response } | null>;
}

const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504, 520, 522, 524]);

function pickHostWorkers(url: string, explicitWorkers?: number): number {
  if (typeof explicitWorkers === "number" && explicitWorkers >= 1) return explicitWorkers;
  try {
    const host = new URL(url).hostname.toLowerCase();
    // SAnime rejects concurrent Range requests from one IP.
    if (host === "server.sanime.net" || host.endsWith(".sanime.net")) return 1;
    if (host.includes("pixeldrain.com")) return 20;
    if (host.includes("mediafire.com")) return 16;
    if (host.includes("mxcontent.net")) return 14;
    if (host.includes("krakencloud.net")) return 12;
    // MovieBox CDNs answer HTTP 429 on aggressive parallel bursts.
    if (host.includes("aoneroom.com") || host.includes("movieboxhd.net") || host.includes("hakunaymatata.com") || host.includes("moviebox.ph") || host.includes("themoviebox.xyz")) return 8;
  } catch {}
  return 14;
}

function normalizeContentType(rawCt: string | null, url: string): string {
  let ct = rawCt || "video/mp4";
  if (
    (ct === "application/octet-stream" || ct === "binary/octet-stream") &&
    (/\.mp4(\?|$)/i.test(url) || /pyramid\.surf|buzzheavier|buzzheav\.com|pixeldrain|mediafire|mxcontent/i.test(url))
  ) {
    ct = "video/mp4";
  }
  return ct;
}

async function fetchWithConnectTimeout(
  fetchFn: (signal: AbortSignal) => Promise<Response>,
  parentSignal: AbortSignal,
  timeoutMs: number,
): Promise<Response> {
  const ac = new AbortController();
  const onParentAbort = () => ac.abort();
  if (parentSignal.aborted) ac.abort();
  else parentSignal.addEventListener("abort", onParentAbort, { once: true });
  const tid = setTimeout(() => ac.abort(new Error("connect_timeout")), timeoutMs);
  try {
    return await fetchFn(ac.signal);
  } finally {
    clearTimeout(tid);
    parentSignal.removeEventListener("abort", onParentAbort);
  }
}

async function waitDrainOrAbort(res: ExpressResponse, signal: AbortSignal): Promise<void> {
  if (signal.aborted || res.destroyed || res.writableEnded) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error("client_closed"));
    };
    const onErr = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onAbort = () => {
      cleanup();
      reject(new Error("aborted"));
    };
    const cleanup = () => {
      res.removeListener("drain", onDrain);
      res.removeListener("close", onClose);
      res.removeListener("error", onErr);
      signal.removeEventListener("abort", onAbort);
    };
    res.once("drain", onDrain);
    res.once("close", onClose);
    res.once("error", onErr);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const tid = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(tid);
      reject(new Error("aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Pipe an upstream body with an idle watchdog: a single-connection stream
 * that delivers no bytes for idleMs is dead (expired link / hung CDN) and
 * must fail fast instead of holding the phone at 0% for minutes. Slow but
 * trickling hosts keep resetting the timer with every piece.
 */
async function pipeBodyWithIdleTimeout(
  body: ReadableStream<Uint8Array>,
  res: ExpressResponse,
  signal: AbortSignal,
  idleMs = 45_000,
): Promise<void> {
  const reader = body.getReader();
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("upstream_idle_timeout")), idleMs);
      });
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await Promise.race([reader.read(), idle]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (chunk.done) break;
      if (!chunk.value?.byteLength) continue;
      if (signal.aborted || res.destroyed || res.writableEnded) break;
      const ok = res.write(Buffer.from(chunk.value));
      if (!ok) await waitDrainOrAbort(res, signal);
    }
  } finally {
    try { await reader.cancel(); } catch {}
    try { reader.releaseLock(); } catch {}
  }
}

export async function streamMultiRangeMediaVPS(opts: MultiRangeStreamOptions): Promise<void> {
  const { upstreamHeaders, req, res, isDownload = false, fallbackCfFetch, onUpstreamCheck, refreshUrl } = opts;
  const isPlayback = opts.mode === "playback" && !isDownload;
  const chunkSize = opts.chunkSize ?? (isPlayback ? PLAYBACK_PARALLEL_PROFILE.chunkSize : 512 * 1024);
  const firstChunkSize = isPlayback
    ? Math.min(opts.firstChunkSize ?? PLAYBACK_PARALLEL_PROFILE.firstChunkSize, chunkSize)
    : chunkSize;
  const maxAheadChunks = opts.maxAheadChunks ?? (isPlayback ? PLAYBACK_PARALLEL_PROFILE.maxAheadChunks : 24);
  const hostGate = isPlayback ? (opts.hostGate ?? playbackHostGate) : null;
  let targetUrl = opts.url;

  const clientAbort = new AbortController();
  // Every upstream request (probe, first chunk, workers, retries, gate
  // waiters) hangs off this controller: closing the player aborts all of
  // them, and a fatal chunk error aborts its siblings instead of letting
  // them keep pulling bytes nobody will receive.
  const upstreamAbort = new AbortController();
  try { setMaxListeners(64, clientAbort.signal); } catch {}
  try { setMaxListeners(64, upstreamAbort.signal); } catch {}
  const abortAll = () => {
    clientAbort.abort();
    upstreamAbort.abort();
  };
  res.once("close", abortAll);
  req.once("aborted", abortAll);

  let releaseProbeGate: (() => void) | null = null;
  const gateHost = () => {
    try { return new URL(targetUrl).hostname.toLowerCase(); } catch { return "unknown"; }
  };
  /** Run one upstream fetch+body unit under the per-host playback gate. */
  const withHostGate = async <T,>(fn: () => Promise<T>): Promise<T> => {
    if (!hostGate) return fn();
    const release = await hostGate.acquire(gateHost(), upstreamAbort.signal);
    try {
      return await fn();
    } finally {
      release();
    }
  };

  try {
    const rawRange = typeof req.headers.range === "string" ? req.headers.range.trim() : "";
    const rangeMatch = rawRange ? /^bytes=(\d+)-(\d*)$/i.exec(rawRange) : null;
    const isUnsupportedRangeSyntax = Boolean(rawRange && !rangeMatch);

    const workers = isUnsupportedRangeSyntax
      ? 1
      : isPlayback
        ? clampPlaybackWorkers(opts.workers)
        : pickHostWorkers(targetUrl, opts.workers);

    const baseHeaders: Record<string, string> = { ...upstreamHeaders };
    delete baseHeaders.Range;
    delete baseHeaders.range;
    // Prevent wasted gzip/brotli negotiation and keep Content-Length byte-exact.
    if (!Object.keys(baseHeaders).some((k) => k.toLowerCase() === "accept-encoding")) {
      baseHeaders["Accept-Encoding"] = "identity";
    }
    try {
      const mbHost = new URL(targetUrl).hostname.toLowerCase();
      if (
        mbHost.includes("aoneroom.com") ||
        mbHost.includes("movieboxhd.net") ||
        mbHost.includes("hakunaymatata.com") ||
        mbHost.includes("moviebox.ph") ||
        mbHost.includes("themoviebox.xyz")
      ) {
        if (!Object.keys(baseHeaders).some((k) => k.toLowerCase() === "referer")) {
          baseHeaders["Referer"] = "https://movieboxhd.net/";
        }
        if (!Object.keys(baseHeaders).some((k) => k.toLowerCase() === "origin")) {
          baseHeaders["Origin"] = "https://movieboxhd.net";
        }
      }
    } catch {}

    const reqStart = rangeMatch ? Number(rangeMatch[1]) : 0;
    const reqEnd = rangeMatch?.[2] ? Number(rangeMatch[2]) : null;
    const hasClientRange = Boolean(rangeMatch);

    const fetchUpstreamRange = async (rangeStr: string | undefined, timeoutMs: number): Promise<Response> => {
      const hdrs = rangeStr ? { ...baseHeaders, Range: rangeStr } : { ...baseHeaders };
      const attemptDirect = async () =>
        fetchWithConnectTimeout(
          (sig) => fetch(targetUrl, { headers: hdrs, signal: sig, redirect: "follow" }),
          upstreamAbort.signal,
          timeoutMs,
        );

      let resp: Response;
      try {
        resp = await attemptDirect();
        if ((TRANSIENT_STATUSES.has(resp.status) || resp.status === 403) && !upstreamAbort.signal.aborted && fallbackCfFetch) {
          try { await resp.body?.cancel(); } catch {}
          await sleepAbortable(200, upstreamAbort.signal);
          const cfResp = await fallbackCfFetch(rangeStr, upstreamAbort.signal);
          if (cfResp && (cfResp.ok || cfResp.status === 206)) return cfResp;
          try { await cfResp?.body?.cancel(); } catch {}
          resp = await attemptDirect();
        }
      } catch (err) {
        if (upstreamAbort.signal.aborted) throw err;
        if (fallbackCfFetch) {
          const cfResp = await fallbackCfFetch(rangeStr, upstreamAbort.signal);
          if (cfResp && (cfResp.ok || cfResp.status === 206)) return cfResp;
          try { await cfResp?.body?.cancel(); } catch {}
        }
        throw err;
      }
      return resp;
    };

    // Single-connection mode (e.g. Sanime or suffix byte-ranges)
    if (workers <= 1) {
      const hdrs = rawRange ? { ...baseHeaders, Range: rawRange } : { ...baseHeaders };
      if (hostGate) releaseProbeGate = await hostGate.acquire(gateHost(), upstreamAbort.signal);
      let r = await fetchUpstreamRange(rawRange || undefined, 35_000);
      if (
        refreshUrl && !upstreamAbort.signal.aborted &&
        [400, 401, 403, 410, 503].includes(r.status)
      ) {
        try { await r.body?.cancel(); } catch {}
        const freshUrl = await refreshUrl(r.status).catch(() => null);
        if (freshUrl && freshUrl !== targetUrl && !upstreamAbort.signal.aborted) {
          targetUrl = freshUrl;
          r = await fetchUpstreamRange(rawRange || undefined, 35_000);
        } else if (!upstreamAbort.signal.aborted) {
          r = await fetchUpstreamRange(rawRange || undefined, 35_000);
        }
      }
      if (onUpstreamCheck) {
        const checked = await onUpstreamCheck(r, targetUrl, hdrs, upstreamAbort.signal);
        if (checked) {
          targetUrl = checked.url;
          r = checked.response;
        }
      }
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Expose-Headers", "Content-Length,Content-Range,Content-Type,Content-Disposition");
      res.setHeader("Content-Type", normalizeContentType(r.headers.get("content-type"), targetUrl));
      const ar = r.headers.get("accept-ranges");
      if (ar) res.setHeader("Accept-Ranges", ar);
      const cl = r.headers.get("content-length");
      if (cl) res.setHeader("Content-Length", cl);
      if (r.status === 206) {
        const cr = r.headers.get("content-range");
        if (cr) res.setHeader("Content-Range", cr);
      }
      if (isDownload) {
        res.setHeader("Content-Disposition", 'attachment; filename="nova-episode.mp4"');
      }
      res.status(r.status === 206 ? 206 : (r.ok ? 200 : r.status));
      if (!r.body) {
        res.end();
        return;
      }
      await pipeBodyWithIdleTimeout(r.body as any, res, clientAbort.signal);
      return;
    }

    // Probe chunk 0 using Range to test partial-content acceleration support.
    // Playback probes only firstChunkSize so first byte is not gated on a
    // full chunk arriving over a throttled connection.
    const firstRangeEnd = reqEnd !== null ? Math.min(reqEnd, reqStart + firstChunkSize - 1) : reqStart + firstChunkSize - 1;
    if (hostGate) releaseProbeGate = await hostGate.acquire(gateHost(), upstreamAbort.signal);
    let r0: Response;
    let refreshedUrl = false;
    for (let attempt = 0; ; attempt++) {
      try {
        r0 = await fetchUpstreamRange(`bytes=${reqStart}-${firstRangeEnd}`, 30_000);
      } catch (err) {
        if (!isPlayback || upstreamAbort.signal.aborted || attempt >= 2) throw err;
        await sleepAbortable(250 * (attempt + 1), upstreamAbort.signal);
        continue;
      }
      // 400/503 from a token-bound CDN (foupix) means the extracted URL
      // expired or its token no longer matches: retrying the same URL
      // cannot succeed, so re-extract once and probe the fresh URL.
      if (
        refreshUrl && !refreshedUrl && !upstreamAbort.signal.aborted &&
        [400, 401, 403, 410, 503].includes(r0.status)
      ) {
        refreshedUrl = true;
        try { await r0.body?.cancel(); } catch {}
        const freshUrl = await refreshUrl(r0.status).catch(() => null);
        if (freshUrl && freshUrl !== targetUrl && !upstreamAbort.signal.aborted) {
          targetUrl = freshUrl;
          continue;
        }
        // Re-extraction failed: fall through to the normal retry policy
        // with a fresh probe of the original URL.
        if (!upstreamAbort.signal.aborted && attempt < 2) {
          await sleepAbortable(250 * (attempt + 1), upstreamAbort.signal);
          continue;
        }
        r0 = await fetchUpstreamRange(`bytes=${reqStart}-${firstRangeEnd}`, 30_000);
        break;
      }
      const retryableProbe =
        isPlayback && attempt < 2 && !upstreamAbort.signal.aborted &&
        (r0.status === 401 || r0.status === 403 || TRANSIENT_STATUSES.has(r0.status));
      if (!retryableProbe) break;
      try { await r0.body?.cancel(); } catch {}
      await sleepAbortable(250 * (attempt + 1), upstreamAbort.signal);
    }
    if (onUpstreamCheck) {
      const checked = await onUpstreamCheck(r0, targetUrl, { ...baseHeaders, Range: `bytes=${reqStart}-${firstRangeEnd}` }, upstreamAbort.signal);
      if (checked) {
        targetUrl = checked.url;
        r0 = checked.response;
      }
    }

    const ct = normalizeContentType(r0.headers.get("content-type"), targetUrl);
    const crHeader = r0.headers.get("content-range") || "";
    const crMatch = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(crHeader.trim());
    const crStart = crMatch ? Number(crMatch[1]) : -1;
    const crEnd = crMatch ? Number(crMatch[2]) : -1;
    const totalSize = crMatch ? Number(crMatch[3]) : -1;

    // Fallback to direct piping if server did not honor Range 206 or it's a playlist/non-range response
    if (
      r0.status !== 206 ||
      !crMatch ||
      crStart !== reqStart ||
      !Number.isSafeInteger(totalSize) ||
      totalSize <= 0 ||
      /m3u8|mpegurl/i.test(ct)
    ) {
      // Playback probed only a small first range: if the host answered
      // with a partial body that does not cover the client's whole range
      // (mismatched Content-Range, playlist, ...), piping it would hand
      // the player a truncated stream. Re-fetch the client's exact range
      // on one connection and pipe that instead. A 200 already carries
      // the full body, and error statuses keep their status/body.
      const probeIsPartial206 = r0.status === 206 && (!crMatch || crEnd < (reqEnd ?? totalSize - 1));
      if (isPlayback && probeIsPartial206 && !upstreamAbort.signal.aborted) {
        try { await r0.body?.cancel(); } catch {}
        r0 = await fetchUpstreamRange(rawRange || undefined, 35_000);
      }
      const fallbackCt = normalizeContentType(r0.headers.get("content-type"), targetUrl);
      const fallbackCr = r0.headers.get("content-range") || "";
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Expose-Headers", "Content-Length,Content-Range,Content-Type,Content-Disposition");
      res.setHeader("Content-Type", isPlayback ? fallbackCt : ct);
      const ar = r0.headers.get("accept-ranges");
      if (ar) res.setHeader("Accept-Ranges", ar);
      const cl = r0.headers.get("content-length");
      if (cl) res.setHeader("Content-Length", cl);
      if (r0.status === 206 && (isPlayback ? fallbackCr : crHeader)) {
        res.setHeader("Content-Range", isPlayback ? fallbackCr : crHeader);
      }
      if (isDownload) {
        res.setHeader("Content-Disposition", 'attachment; filename="nova-episode.mp4"');
      }
      res.status(r0.status === 206 ? 206 : (r0.ok ? 200 : r0.status));
      if (!r0.body) {
        res.end();
        return;
      }
      await pipeBodyWithIdleTimeout(r0.body as any, res, clientAbort.signal);
      return;
    }

    const effectiveEnd = reqEnd !== null ? Math.min(reqEnd, totalSize - 1) : totalSize - 1;
    if (reqStart > effectiveEnd || reqStart >= totalSize) {
      try { await r0.body?.cancel(); } catch {}
      res.status(416).setHeader("Content-Range", `bytes */${totalSize}`).end();
      return;
    }

    const totalOutBytes = effectiveEnd - reqStart + 1;

    // Download keeps the historical order: buffer the whole first chunk,
    // then send headers and bytes. Playback sends headers immediately and
    // streams the small first range piece by piece (below) while workers
    // already fetch the following chunks in parallel.
    let firstBuf: Buffer | null = null;
    let nextByte: number;
    if (isPlayback) {
      nextByte = Math.min(crEnd, effectiveEnd) + 1;
    } else {
      firstBuf = Buffer.from(await r0.arrayBuffer());
      const expectedFirst = Math.min(crEnd, effectiveEnd) - reqStart + 1;
      if (firstBuf.length !== expectedFirst) {
        throw new Error(`short_first_chunk ${firstBuf.length}/${expectedFirst}`);
      }
      nextByte = reqStart + firstBuf.length;
    }

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Expose-Headers", "Content-Length,Content-Range,Content-Type,Content-Disposition");
    res.setHeader("Content-Type", ct);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Length", String(totalOutBytes));
    if (isDownload) {
      res.setHeader("Content-Disposition", 'attachment; filename="nova-episode.mp4"');
    }
    if (hasClientRange) {
      res.setHeader("Content-Range", `bytes ${reqStart}-${effectiveEnd}/${totalSize}`);
      res.status(206);
    } else {
      res.status(200);
    }

    if (firstBuf && firstBuf.length > 0) {
      const ok = res.write(firstBuf);
      if (!ok) await waitDrainOrAbort(res, clientAbort.signal);
    }

    const chunks: Array<{ start: number; end: number }> = [];
    for (let s = nextByte; s <= effectiveEnd; s += chunkSize) {
      chunks.push({ start: s, end: Math.min(effectiveEnd, s + chunkSize - 1) });
    }

    const ready = new Map<number, Buffer>();
    let nextFetchIdx = 0;
    let nextWriteIdx = 0;
    let fatalError: Error | null = null;
    let activeWorkersLimit = Math.min(workers, chunks.length);
    let throttleCount = 0;

    const spaceWaiters: Array<() => void> = [];
    const dataWaiters: Array<() => void> = [];

    const wakeSpace = () => {
      while (spaceWaiters.length) spaceWaiters.shift()?.();
    };
    const wakeData = () => {
      while (dataWaiters.length) dataWaiters.shift()?.();
    };
    const setFatal = (err: unknown) => {
      if (fatalError || clientAbort.signal.aborted) return;
      fatalError = err instanceof Error ? err : new Error(String(err));
      // Stop sibling workers, gate waiters and the first-chunk reader:
      // their bytes can no longer be written in order.
      upstreamAbort.abort();
      wakeData();
      wakeSpace();
    };

    const waitForWindowSpace = (idx: number) =>
      new Promise<void>((resolve) => {
        if (upstreamAbort.signal.aborted || fatalError || idx < nextWriteIdx + maxAheadChunks) {
          resolve();
          return;
        }
        const onAbort = () => resolve();
        upstreamAbort.signal.addEventListener("abort", onAbort, { once: true });
        spaceWaiters.push(() => {
          upstreamAbort.signal.removeEventListener("abort", onAbort);
          resolve();
        });
      });

    const waitForReadyChunk = (idx: number) =>
      new Promise<void>((resolve) => {
        if (upstreamAbort.signal.aborted || fatalError || ready.has(idx)) {
          resolve();
          return;
        }
        const onAbort = () => resolve();
        upstreamAbort.signal.addEventListener("abort", onAbort, { once: true });
        dataWaiters.push(() => {
          upstreamAbort.signal.removeEventListener("abort", onAbort);
          resolve();
        });
      });

    const REFRESHABLE_CHUNK_STATUSES = new Set([400, 401, 403, 410, 503]);
    let chunkRefreshInFlight: Promise<string | null> | null = null;
    let lastChunkRefreshAt = 0;
    let chunkRefreshCount = 0;
    const maybeRefreshChunkUrl = async (status: number, failedUrl: string): Promise<boolean> => {
      if (!refreshUrl || upstreamAbort.signal.aborted) return false;
      if (targetUrl !== failedUrl) return true; // another worker already refreshed targetUrl
      if (chunkRefreshCount >= 3) return false;
      const now = Date.now();
      if (!chunkRefreshInFlight && now - lastChunkRefreshAt < 4_000) return false;
      if (!chunkRefreshInFlight) {
        chunkRefreshCount++;
        lastChunkRefreshAt = now;
        chunkRefreshInFlight = refreshUrl(status)
          .catch(() => null)
          .finally(() => {
            chunkRefreshInFlight = null;
          });
      }
      const freshUrl = await chunkRefreshInFlight;
      if (freshUrl && freshUrl !== targetUrl && !upstreamAbort.signal.aborted) {
        targetUrl = freshUrl;
        return true;
      }
      return targetUrl !== failedUrl;
    };

    const fetchChunkWithRetry = async (start: number, end: number): Promise<Buffer> => {
      const expectedLen = end - start + 1;
      let lastErr: unknown = null;
      const maxChunkAttempts = isPlayback ? 4 : 6;
      for (let attempt = 0; attempt < maxChunkAttempts; attempt++) {
        if (upstreamAbort.signal.aborted) throw new Error("aborted");
        if (attempt > 0) {
          await sleepAbortable(Math.min(1800, 300 * attempt), upstreamAbort.signal);
        }
        const ac = new AbortController();
        const onParentAbort = () => ac.abort();
        upstreamAbort.signal.addEventListener("abort", onParentAbort, { once: true });
        const tid = setTimeout(
          () => ac.abort(new Error("chunk_timeout")),
          isPlayback ? 25_000 : 28_000,
        );
        try {
          return await withHostGate(async () => {
            const urlBefore = targetUrl;
            let r = await fetch(urlBefore, {
              headers: { ...baseHeaders, Range: `bytes=${start}-${end}` },
              signal: ac.signal,
              redirect: "follow",
            });
            if (REFRESHABLE_CHUNK_STATUSES.has(r.status) && refreshUrl && !upstreamAbort.signal.aborted) {
              const badStatus = r.status;
              try { await r.body?.cancel(); } catch {}
              const refreshed = await maybeRefreshChunkUrl(badStatus, urlBefore);
              if (refreshed && !upstreamAbort.signal.aborted) {
                r = await fetch(targetUrl, {
                  headers: { ...baseHeaders, Range: `bytes=${start}-${end}` },
                  signal: ac.signal,
                  redirect: "follow",
                });
              }
            }
            if ((r.status === 403 || TRANSIENT_STATUSES.has(r.status)) && fallbackCfFetch && !upstreamAbort.signal.aborted) {
              try { await r.body?.cancel(); } catch {}
              if (r.status === 429 || r.status === 503) {
                throttleCount++;
                if (throttleCount % 3 === 0 && activeWorkersLimit > 4) {
                  activeWorkersLimit = Math.max(4, Math.floor(activeWorkersLimit * 0.7));
                }
              }
              const cfR = await fallbackCfFetch(`bytes=${start}-${end}`, ac.signal);
              if (cfR && (cfR.ok || cfR.status === 206)) r = cfR;
            } else if (isPlayback && (r.status === 429 || r.status === 503)) {
              throttleCount++;
              if (throttleCount % 3 === 0 && activeWorkersLimit > 4) {
                activeWorkersLimit = Math.max(4, Math.floor(activeWorkersLimit * 0.7));
              }
            }
            if (r.status !== 206 && r.status !== 200) {
              try { await r.body?.cancel(); } catch {}
              throw new Error(`HTTP ${r.status}`);
            }
            if (r.status !== 206) {
              // Probe proved ranges work; a 200 here would mean pulling the
              // whole file per chunk (download mode used to slice a full
              // body per 512KB chunk). Retry instead, in both modes.
              try { await r.body?.cancel(); } catch {}
              throw new Error("range_not_honored");
            }
            {
              const chunkCr = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec((r.headers.get("content-range") || "").trim());
              if (chunkCr && Number(chunkCr[1]) !== start) {
                try { await r.body?.cancel(); } catch {}
                throw new Error("chunk_range_mismatch");
              }
            }
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length === 0) throw new Error("empty_chunk");
            if (buf.length !== expectedLen) {
              // A short/overlong chunk would silently shift every
              // following byte (download mode previously accepted it).
              throw new Error(`short_chunk ${buf.length}/${expectedLen}`);
            }
            return buf;
          });
        } catch (err) {
          lastErr = err;
          if (upstreamAbort.signal.aborted) break;
        } finally {
          clearTimeout(tid);
          upstreamAbort.signal.removeEventListener("abort", onParentAbort);
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || "chunk_failed"));
    };

    const workerPool = Promise.all(
      Array.from({ length: Math.min(workers, chunks.length) }, async (_, workerId) => {
        while (!upstreamAbort.signal.aborted && !fatalError) {
          if (workerId >= activeWorkersLimit) {
            try {
              await sleepAbortable(200, upstreamAbort.signal);
            } catch {
              break;
            }
            if (workerId >= activeWorkersLimit) continue;
          }
          const idx = nextFetchIdx++;
          if (idx >= chunks.length) break;
          while (!upstreamAbort.signal.aborted && !fatalError && idx >= nextWriteIdx + maxAheadChunks) {
            await waitForWindowSpace(idx);
          }
          if (upstreamAbort.signal.aborted || fatalError) break;
          try {
            const buf = await fetchChunkWithRetry(chunks[idx].start, chunks[idx].end);
            if (upstreamAbort.signal.aborted || fatalError) break;
            ready.set(idx, buf);
            wakeData();
          } catch (err) {
            setFatal(err);
            break;
          }
        }
      }),
    );

    // Playback: stream the small first range as its pieces arrive, in
    // parallel with the workers above, so first byte reaches the player
    // after the first upstream slice instead of a whole buffered chunk.
    if (isPlayback) {
      const expectedFirst = nextByte - reqStart;
      let sentFirst = 0;
      try {
        if (!r0.body) throw new Error("empty_first_chunk");
        const reader = r0.body.getReader();
        try {
          while (sentFirst < expectedFirst) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value?.byteLength) continue;
            const piece = value.byteLength > expectedFirst - sentFirst
              ? value.subarray(0, expectedFirst - sentFirst)
              : value;
            sentFirst += piece.byteLength;
            const ok = res.write(piece);
            if (!ok) await waitDrainOrAbort(res, clientAbort.signal);
          }
        } finally {
          try { await reader.cancel(); } catch {}
          try { reader.releaseLock(); } catch {}
        }
        if (sentFirst !== expectedFirst && !clientAbort.signal.aborted) {
          throw new Error(`short_first_chunk ${sentFirst}/${expectedFirst}`);
        }
      } catch (err) {
        if (!clientAbort.signal.aborted) setFatal(err);
      } finally {
        releaseProbeGate?.();
        releaseProbeGate = null;
      }
    }

    while (nextWriteIdx < chunks.length && !clientAbort.signal.aborted && !fatalError) {
      if (!ready.has(nextWriteIdx)) {
        await waitForReadyChunk(nextWriteIdx);
        continue;
      }
      const buf = ready.get(nextWriteIdx)!;
      ready.delete(nextWriteIdx);
      nextWriteIdx++;
      wakeSpace();
      const ok = res.write(buf);
      if (!ok) {
        try {
          await waitDrainOrAbort(res, clientAbort.signal);
        } catch {
          break;
        }
      }
    }

    if (clientAbort.signal.aborted || fatalError) upstreamAbort.abort();
    await workerPool;
    if (fatalError && !res.destroyed && !res.writableEnded) {
      res.destroy(fatalError);
      return;
    }
    if (!clientAbort.signal.aborted && !res.destroyed && !res.writableEnded) {
      res.end();
    }
  } finally {
    releaseProbeGate?.();
    res.removeListener("close", abortAll);
    req.removeListener("aborted", abortAll);
  }
}
