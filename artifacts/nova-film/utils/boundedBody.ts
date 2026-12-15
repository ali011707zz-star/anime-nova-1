/**
 * Shared bounded-body helpers for phone-side extraction/probing.
 * Logic lives in boundedBodyLogic.mjs (unit-tested); this wrapper adds
 * the streaming fetch: React Native's global fetch has no readable
 * response.body on Android, so a byte cap cannot be enforced with it.
 * expo/fetch (OkHttp, already used by EgyWatch + the sources SSE)
 * exposes body.getReader(), which is what makes the cap real.
 */
export {
  BODY_CAPS,
  BoundedBodyError,
  readBoundedBytes,
  readBoundedText,
  readBoundedJson,
  createConcurrencyLimiter,
  mapWithConcurrency,
} from "./boundedBodyLogic.mjs";

let cachedStreamingFetch: typeof fetch | null = null;
let streamingFetchPromise: Promise<typeof fetch> | null = null;

export function getStreamingFetch(): Promise<typeof fetch> {
  if (cachedStreamingFetch) return Promise.resolve(cachedStreamingFetch);
  if (!streamingFetchPromise) {
    streamingFetchPromise = (async () => {
      try {
        const mod = await import("expo/fetch");
        if (typeof mod?.fetch === "function") {
          cachedStreamingFetch = mod.fetch as unknown as typeof fetch;
          return cachedStreamingFetch;
        }
      } catch {}
      return fetch;
    })();
  }
  return streamingFetchPromise;
}

// Pre-warm so the first extraction does not pay module-load latency.
void getStreamingFetch();
