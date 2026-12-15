import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  BODY_CAPS,
  getStreamingFetch,
  readBoundedBytes,
} from "./boundedBody";
import {
  HEALTH_MAX_CONCURRENT,
  HEALTH_MAX_QUEUED_PROBES,
  HEALTH_PROBE_TIMEOUT_MS,
  firstHlsUri,
  hostOf,
  hostScore,
  isHlsUrl,
  isPlaylistText,
  unwrapProxyForProbe,
  zeroLayerReject,
} from "./serverHealthLogic.mjs";

export type HealthCandidate = {
  url: string;
  headers?: Record<string, string>;
  kind?: string;
  isEmbed?: boolean;
};

export type HealthResult = { ok: boolean; ms: number; reason?: string };

type HostRec = { ok: number; fail: number; avgMs: number; last: number };

const REP_KEY = "nova_film_host_reputation_v1";
let repCache: Record<string, HostRec> | null = null;
let repWriteTimer: ReturnType<typeof setTimeout> | null = null;

async function loadReputation(): Promise<Record<string, HostRec>> {
  if (repCache) return repCache;
  try {
    const raw = await AsyncStorage.getItem(REP_KEY);
    repCache = raw ? JSON.parse(raw) : {};
  } catch {
    repCache = {};
  }
  return repCache!;
}

function recordReputation(host: string, ok: boolean, ms: number) {
  if (!host) return;
  void loadReputation().then((rep) => {
    const rec = rep[host] || { ok: 0, fail: 0, avgMs: 0, last: 0 };
    if (ok) {
      rec.avgMs = rec.ok > 0 ? Math.round((rec.avgMs * rec.ok + ms) / (rec.ok + 1)) : ms;
      rec.ok += 1;
    } else {
      rec.fail += 1;
    }
    rec.last = Date.now();
    rep[host] = rec;
    if (repWriteTimer) clearTimeout(repWriteTimer);
    repWriteTimer = setTimeout(() => {
      AsyncStorage.setItem(REP_KEY, JSON.stringify(repCache || {})).catch(() => {});
    }, 1500);
  });
}

export async function reputationScoreFor(url: string): Promise<number> {
  const rep = await loadReputation();
  return hostScore(rep[hostOf(unwrapProxyForProbe(url).url)]);
}

/**
 * Read at most `limit` bytes then cancel, so a Range-ignoring CDN cannot
 * flood the phone. Shared bounded reader: the old fallback here called
 * a whole-body buffer read when no reader existed.
 */
async function readLimited(res: Response, limit: number): Promise<Uint8Array> {
  return readBoundedBytes(res, {
    maxBytes: Math.min(limit, BODY_CAPS.probe),
    timeoutMs: HEALTH_PROBE_TIMEOUT_MS,
    truncate: true,
  });
}

function looksLikeHtml(bytes: Uint8Array, contentType: string): boolean {
  if (contentType.includes("text/html")) return true;
  const head = new TextDecoder().decode(bytes.subarray(0, 256)).trimStart().toLowerCase();
  return head.startsWith("<!doctype") || head.startsWith("<html");
}

async function probeOnce(
  url: string,
  headers: Record<string, string>,
  kind: string | undefined,
  signal: AbortSignal,
): Promise<boolean> {
  const hls = isHlsUrl(url, kind);
  const streamingFetch = await getStreamingFetch();
  const res = await streamingFetch(url, {
    method: "GET",
    headers: {
      ...headers,
      ...(hls ? {} : { Range: "bytes=0-65535" }),
      Accept: hls ? "application/vnd.apple.mpegurl,*/*" : "video/*,*/*",
    },
    signal,
  });
  if (!(res.status === 200 || res.status === 206)) {
    try { await (res as any).body?.cancel?.(); } catch {}
    return false;
  }
  const ct = String(res.headers.get("content-type") || "").toLowerCase();
  const bytes = await readLimited(res, hls ? 131072 : 65536);
  if (bytes.length === 0) return false;
  if (hls) {
    const text = new TextDecoder().decode(bytes);
    if (!isPlaylistText(text)) return false;
    const next = firstHlsUri(text, url);
    if (!next) return false;
    // Variant playlist -> one more level; segment -> tiny range probe.
    if (isHlsUrl(next)) return probeOnce(next, headers, "hls", signal);
    const seg = await streamingFetch(next, {
      method: "GET",
      headers: { ...headers, Range: "bytes=0-16383" },
      signal,
    });
    if (!(seg.status === 200 || seg.status === 206)) {
      try { await (seg as any).body?.cancel?.(); } catch {}
      return false;
    }
    const segBytes = await readLimited(seg, 16384);
    return segBytes.length > 0 && !looksLikeHtml(segBytes, String(seg.headers.get("content-type") || ""));
  }
  return !looksLikeHtml(bytes, ct);
}

/**
 * Fast on-phone health probe. Embed pages cannot be media-verified without a
 * WebView, so they pass the zero layer only (film UI hides embeds anyway;
 * animation keeps its embed section). Direct/HLS must prove bytes flow.
 */
async function probeServerHealthInner(
  cand: HealthCandidate,
  outerSignal?: AbortSignal,
): Promise<HealthResult> {
  const started = Date.now();
  const { url, headers } = unwrapProxyForProbe(cand.url, cand.headers);
  const host = hostOf(url);
  const reject = zeroLayerReject({ url, isEmbed: cand.isEmbed });
  if (reject) {
    recordReputation(host, false, 0);
    return { ok: false, ms: 0, reason: reject };
  }
  if (url.startsWith("file://") || url.startsWith("content://")) {
    return { ok: true, ms: 0 };
  }
  if (cand.isEmbed) return { ok: true, ms: 0, reason: "embed_zero_layer" };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HEALTH_PROBE_TIMEOUT_MS);
  const onOuter = () => ctrl.abort();
  outerSignal?.addEventListener("abort", onOuter, { once: true });
  try {
    const ok = await probeOnce(url, headers, cand.kind, ctrl.signal);
    const ms = Date.now() - started;
    recordReputation(host, ok, ms);
    return { ok, ms, reason: ok ? undefined : "probe_failed" };
  } catch {
    const ms = Date.now() - started;
    if (!outerSignal?.aborted) recordReputation(host, false, ms);
    return { ok: false, ms, reason: "probe_error" };
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onOuter);
  }
}

// In-flight probe dedup: the health gate and the watch screen probe the
// same freshly emitted server at the same time. One shared probe (its own
// 1.2s deadline) serves both; reputation is recorded once.
const inflightProbes = new Map<string, Promise<HealthResult>>();

export function probeServerHealth(
  cand: HealthCandidate,
  outerSignal?: AbortSignal,
): Promise<HealthResult> {
  const key = `${cand.kind || ""}|${cand.url}`;
  const existing = inflightProbes.get(key);
  if (existing) return existing;
  const job = probeServerHealthInner(cand, outerSignal).finally(() => {
    if (inflightProbes.get(key) === job) inflightProbes.delete(key);
  });
  inflightProbes.set(key, job);
  return job;
}

/**
 * Smooth-appearance gate (user directive): NEVER deletes a server, NEVER
 * reorders the list, NEVER delays appearance. Each candidate is emitted
 * immediately in original arrival order; the fast probe runs in background
 * (max 2 concurrent) purely for prewarming, fastest-start choice and
 * failover, then annotates the already-shown item in place.
 */
export class ServerHealthGate<T> {
  private running = 0;
  private queue: Array<() => void> = [];
  private pending = new Set<Promise<void>>();
  candidates = 0;
  shownCount = 0;

  constructor(
    private emit: (item: T, result: HealthResult, score: number) => void,
    private signal?: AbortSignal,
    private annotate?: (item: T, result: HealthResult, score: number) => void,
  ) {}

  submit(item: T, cand: HealthCandidate): void {
    if (this.signal?.aborted) return;
    this.candidates += 1;
    this.shownCount += 1;
    this.emit(item, { ok: false, ms: 0, reason: "probing" }, 0);
    // Probe budget: the server is already shown (never deleted/reordered);
    // beyond the queue cap we simply skip its background probe instead of
    // piling unbounded jobs behind a slow scan.
    if (this.queue.length >= HEALTH_MAX_QUEUED_PROBES) return;
    const job = new Promise<void>((resolve) => {
      const run = async () => {
        this.running += 1;
        try {
          const [result, score] = await Promise.all([
            probeServerHealth(cand, this.signal),
            reputationScoreFor(cand.url),
          ]);
          if (!this.signal?.aborted) this.annotate?.(item, result, score);
        } finally {
          this.running -= 1;
          const next = this.queue.shift();
          if (next) next();
          resolve();
        }
      };
      if (this.running < HEALTH_MAX_CONCURRENT) void run();
      else this.queue.push(() => void run());
    });
    this.pending.add(job);
    void job.finally(() => this.pending.delete(job));
  }

  async waitIdle(capMs: number): Promise<void> {
    if (this.pending.size === 0) return;
    await Promise.race([
      Promise.allSettled([...this.pending]),
      new Promise((r) => setTimeout(r, capMs)),
    ]);
  }
}
