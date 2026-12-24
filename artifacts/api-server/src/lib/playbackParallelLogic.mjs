// Playback-only parallel range profile for hosts that throttle each single
// connection below the bitrate the episode needs (measured 2026-12-24:
// Kawaii 1080p needs ~1.21 Mbps but one connection gives ~0.37 Mbps while
// four give ~1.43; AW ~1.9 needed vs 0.77-1.0 single / 3.15 parallel;
// MegaMax 1.15-1.46 needed vs 0.54 single / 1.66-1.70 parallel).
// Downloads keep the existing profile; this module only decides which
// playback hosts may use parallel ranges and bounds the total upstream
// pressure per host across all concurrent viewers.

export const PLAYBACK_PARALLEL_PROFILE = Object.freeze({
  // 4 already cleared the measured bitrates; 5 leaves headroom for one slow
  // chunk without turning every viewer into a download-style fan-out.
  workers: 5,
  minWorkers: 4,
  maxWorkers: 6,
  chunkSize: 256 * 1024,
  // First range is small and streamed piece by piece, so the player sees
  // bytes after the first upstream slice instead of after a whole 512 KB
  // chunk has been buffered (MegaMax first byte was 7-8s).
  firstChunkSize: 64 * 1024,
  maxAheadChunks: 12,
  // Global per-host ceiling across viewers, plus a minimum spacing between
  // new upstream request starts so a burst of viewers cannot stampede a
  // throttled host with simultaneous range opens.
  hostMaxConcurrent: 24,
  hostMinStartIntervalMs: 25,
});

const KAWAII_HOST_SUFFIXES = [
  "kawaii-anime.com",
  "momentoai.dev",
  "mewstream.buzz",
  "nexabloom.top",
  "krussdomi.com",
  "imgnex.top",
  "watching.onl",
  "kryntal.top",
];

// AW (AnimeWitcher dubbed animation) plays from Pixeldrain directly and
// from MediaFire's CDN via mf-stream; both throttle per connection.
const AW_HOST_SUFFIXES = ["pixeldrain.com", "mediafire.com"];

function hostMatchesSuffix(host, suffix) {
  return host === suffix || host.endsWith(`.${suffix}`);
}

/**
 * Classify a media URL's host as one of the measured throttled playback
 * hosts, or null when playback must keep the existing single-connection
 * path. Membership/order of servers is never changed by this; it only
 * selects how bytes for an already-chosen server are fetched.
 */
export function classifyThrottledPlaybackHost(rawUrl) {
  let host;
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (hostMatchesSuffix(host, "mxcontent.net")) return "megamax";
  if (hostMatchesSuffix(host, "foupix.com")) return "foupix";
  if (AW_HOST_SUFFIXES.some((suffix) => hostMatchesSuffix(host, suffix))) return "aw";
  if (KAWAII_HOST_SUFFIXES.some((suffix) => hostMatchesSuffix(host, suffix))) return "kawaii";
  return null;
}

export function clampPlaybackWorkers(workers) {
  const { minWorkers, maxWorkers } = PLAYBACK_PARALLEL_PROFILE;
  const n = Number.isFinite(workers) ? Math.floor(workers) : PLAYBACK_PARALLEL_PROFILE.workers;
  return Math.min(maxWorkers, Math.max(minWorkers, n));
}

/**
 * Per-host upstream gate: at most `maxConcurrent` in-flight upstream
 * requests per hostname across every viewer, and new request starts are
 * spaced by `minStartIntervalMs`. Waiters are abortable so a viewer who
 * closes the player never leaves queued upstream work behind.
 */
export function createHostGate({ maxConcurrent, minStartIntervalMs }) {
  const hosts = new Map();

  function stateFor(host) {
    let state = hosts.get(host);
    if (!state) {
      state = { active: 0, queue: [], lastStartAt: 0, timer: null };
      hosts.set(host, state);
    }
    return state;
  }

  function pump(host, state) {
    if (state.timer) return;
    while (state.active < maxConcurrent && state.queue.length > 0) {
      const waitMs = state.lastStartAt + minStartIntervalMs - Date.now();
      if (waitMs > 0) {
        state.timer = setTimeout(() => {
          state.timer = null;
          pump(host, state);
        }, waitMs);
        if (typeof state.timer.unref === "function") state.timer.unref();
        return;
      }
      const waiter = state.queue.shift();
      if (waiter.settled) continue;
      waiter.settled = true;
      state.active += 1;
      state.lastStartAt = Date.now();
      waiter.cleanup();
      let released = false;
      waiter.resolve(() => {
        if (released) return;
        released = true;
        state.active = Math.max(0, state.active - 1);
        pump(host, state);
      });
    }
    if (state.active === 0 && state.queue.length === 0) hosts.delete(host);
  }

  return {
    acquire(host, signal) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error("aborted"));
          return;
        }
        const state = stateFor(host);
        const waiter = { settled: false, resolve, cleanup: () => {} };
        const onAbort = () => {
          if (waiter.settled) return;
          waiter.settled = true;
          const idx = state.queue.indexOf(waiter);
          if (idx >= 0) state.queue.splice(idx, 1);
          reject(new Error("aborted"));
          pump(host, state);
        };
        waiter.cleanup = () => signal?.removeEventListener("abort", onAbort);
        signal?.addEventListener("abort", onAbort, { once: true });
        state.queue.push(waiter);
        pump(host, state);
      });
    },
    snapshot(host) {
      const state = hosts.get(host);
      return state ? { active: state.active, queued: state.queue.length } : { active: 0, queued: 0 };
    },
  };
}

export const playbackHostGate = createHostGate({
  maxConcurrent: PLAYBACK_PARALLEL_PROFILE.hostMaxConcurrent,
  minStartIntervalMs: PLAYBACK_PARALLEL_PROFILE.hostMinStartIntervalMs,
});
