import assert from "node:assert/strict";
import {
  createNextEpisodePrefetcher,
  isMeteredConnection,
  parseSignedExpiryMs,
  probeManifestOnly,
  selectVariantPlaylist,
  shouldPrefetchNextEpisode,
} from "./nextEpisodePrefetchLogic.mjs";

const base = { duration: 1440, hasNextEpisode: true };

// ── Timing window: last 90s, advancing playback only ──
assert.equal(shouldPrefetchNextEpisode({ ...base, position: 1300, previousPosition: 1299 }), false, "140s left: too early");
assert.equal(shouldPrefetchNextEpisode({ ...base, position: 1351, previousPosition: 1350 }), true, "89s left: start");
assert.equal(shouldPrefetchNextEpisode({ ...base, position: 1380, previousPosition: 1379 }), true, "60s left: start");
assert.equal(shouldPrefetchNextEpisode({ ...base, position: 1439, previousPosition: 1438 }), false, "1s left: too late");
assert.equal(shouldPrefetchNextEpisode({ ...base, position: 1380, previousPosition: 1380 }), false, "paused (frozen position): no start");
assert.equal(shouldPrefetchNextEpisode({ ...base, position: 1380, previousPosition: 1390 }), false, "seeked back: no start");
assert.equal(shouldPrefetchNextEpisode({ ...base, position: 1380, previousPosition: 1379, appActive: false }), false, "background: no start");
assert.equal(shouldPrefetchNextEpisode({ ...base, position: 1380, previousPosition: 1379, metered: true }), false, "metered: no start");
assert.equal(shouldPrefetchNextEpisode({ ...base, position: 1380, previousPosition: 1379, hasNextEpisode: false }), false, "no next episode");
assert.equal(shouldPrefetchNextEpisode({ duration: 120, hasNextEpisode: true, position: 40, previousPosition: 39 }), false, "short episode: not before halfway");
assert.equal(shouldPrefetchNextEpisode({ duration: 120, hasNextEpisode: true, position: 61, previousPosition: 60 }), true, "short episode: inside window");

// ── Metered signal ──
assert.equal(isMeteredConnection(null), false);
assert.equal(isMeteredConnection({ saveData: true }), true);
assert.equal(isMeteredConnection({ effectiveType: "2g" }), true);
assert.equal(isMeteredConnection({ effectiveType: "4g" }), false);

// ── Signed expiry parsing ──
assert.equal(parseSignedExpiryMs("https://cdn.example/x.m3u8?exp=1893456000"), 1893456000000);
assert.equal(parseSignedExpiryMs("https://cdn.example/x.m3u8?e=1"), null);
assert.equal(parseSignedExpiryMs("https://cdn.example/x.m3u8"), null);
const jwtPayload = Buffer.from(JSON.stringify({ exp: 1893456000 })).toString("base64url");
assert.equal(parseSignedExpiryMs(`https://cdn.example/x.m3u8?token=a.${jwtPayload}.c`), 1893456000000);

// ── Variant selection prefers the same quality ──
const master = [
  "#EXTM3U",
  "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480", "480/index.m3u8",
  "#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720", "720/index.m3u8",
  "#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080", "1080/index.m3u8",
].join("\n");
assert.equal(selectVariantPlaylist(master, "720p"), "720/index.m3u8");
assert.equal(selectVariantPlaylist(master, "1080p"), "1080/index.m3u8");

// ── Manifest-only probe: capped playlist, HEAD for progressive ──
{
  const big = "#EXTM3U\n" + "x".repeat(500_000);
  const fetchImpl = async () => new Response(big, { status: 200 });
  const r = await probeManifestOnly("https://cdn.example/master.m3u8", { fetchImpl, maxBytes: 4096 });
  assert.equal(r.ok, true);
  assert.ok(r.bytesRead <= 4096, `manifest read capped, got ${r.bytesRead}`);
}
{
  let method = "";
  const fetchImpl = async (_url, opts) => { method = opts.method; return new Response(null, { status: 200 }); };
  const r = await probeManifestOnly("https://cdn.example/movie.mp4?exp=1893456000", { fetchImpl });
  assert.equal(method, "HEAD");
  assert.equal(r.bytesRead, 0, "no segment bytes downloaded");
}

// ── Dedupe: many progress ticks, one resolver call ──
{
  let calls = 0;
  const p = createNextEpisodePrefetcher();
  const resolver = async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return { value: { id: 1 }, url: "https://cdn.example/a.m3u8" }; };
  const results = await Promise.all([p.start("k", resolver), p.start("k", resolver), p.start("k", resolver)]);
  assert.equal(calls, 1, "deduped to one request");
  assert.equal(results[0].value.id, 1);
  const taken = await p.take("k");
  assert.equal(taken.value.id, 1);
  assert.equal(await p.take("k"), null, "single-use");
}

// ── Cancel aborts the in-flight request; nothing is cached ──
{
  const p = createNextEpisodePrefetcher();
  let aborted = false;
  const promise = p.start("k", (signal) => new Promise((resolve) => {
    signal.addEventListener("abort", () => { aborted = true; resolve(null); });
  }));
  assert.equal(p.cancel(), true);
  assert.equal(await promise, null);
  assert.equal(aborted, true);
  assert.equal(p.peek("k"), null);
}

// ── A different key aborts the previous request (one at a time) ──
{
  const p = createNextEpisodePrefetcher();
  let firstAborted = false;
  const first = p.start("a", (signal) => new Promise((resolve) => {
    signal.addEventListener("abort", () => { firstAborted = true; resolve(null); });
  }));
  const second = p.start("b", async () => ({ value: 2, url: "" }));
  assert.equal(await first, null);
  assert.equal(firstAborted, true);
  assert.equal((await second).value, 2);
}

// ── Failure cooldown: no retry storm inside the same window ──
{
  let calls = 0;
  const p = createNextEpisodePrefetcher();
  const failing = async () => { calls++; return null; };
  assert.equal(await p.start("k", failing), null);
  assert.equal(p.start("k", failing), null, "cooldown blocks retry");
  assert.equal(calls, 1);
}

// ── Expired signed URL is dropped at switch, never returned ──
{
  let t = 1_800_000_000_000;
  const p = createNextEpisodePrefetcher({ now: () => t });
  const expSec = Math.floor((t + 60_000) / 1000); // expires in 60s
  await p.start("k", async () => ({ value: 1, url: `https://cdn.example/a.m3u8?exp=${expSec}` }));
  t += 50_000; // 10s of life left < 15s margin
  assert.equal(await p.take("k"), null, "near-expiry entry dropped");
}

// ── take() waits for an in-flight prefetch instead of re-resolving ──
{
  const p = createNextEpisodePrefetcher();
  void p.start("k", async () => {
    await new Promise((r) => setTimeout(r, 30));
    return { value: "ready", url: "" };
  });
  const taken = await p.take("k", { waitMs: 1000 });
  assert.equal(taken.value, "ready");
}

console.log("nextEpisodePrefetchLogic: all tests passed");
