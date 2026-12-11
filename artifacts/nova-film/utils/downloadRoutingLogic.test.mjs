import test from "node:test";
import assert from "node:assert/strict";
import {
  canReconcileNativeRecordWithoutCancel,
  isHlsDownloadCandidate,
  pickQueuedEntriesToStart,
  shouldFinalizeNativeDownload,
  isDubbedStreamProxyUrl,
  prepareDownloadRequestUrl,
  shouldUseNativeDownloadManager,
  unwrapVpsProxyUrl,
  isVpsProxyWrapperUrl,
  pickDownloadAlternatives,
  isNovaVipDownloadSource,
} from "./downloadRoutingLogic.mjs";

test("shouldUseNativeDownloadManager keeps VPS proxy/converter and HLS off DownloadManager", () => {
  assert.equal(
    shouldUseNativeDownloadManager({
      platformOs: "android",
      hasNativeModule: true,
      url: "https://anime-nova.top/api/dubbed/stream?url=https%3A%2F%2Fstream.foupix.com%2Fep.mp4",
    }),
    false,
  );
  assert.equal(
    shouldUseNativeDownloadManager({
      platformOs: "android",
      hasNativeModule: true,
      url: "https://anime-nova.top/api/anime/download-mp4?site=kawaii&url=x",
    }),
    false,
  );
  assert.equal(
    shouldUseNativeDownloadManager({
      platformOs: "android",
      hasNativeModule: true,
      url: "https://anime-nova.top/api/tg-media/stream/123?dl=1",
    }),
    false,
  );
  assert.equal(
    shouldUseNativeDownloadManager({
      platformOs: "android",
      hasNativeModule: true,
      url: "https://download2390.mediafire.com/abc/ep1.mp4",
      hlsManifestUrl: "https://cdn.example.com/master.m3u8",
    }),
    false,
  );
});

test("shouldUseNativeDownloadManager allows direct external MP4 CDNs on Android", () => {
  assert.equal(
    shouldUseNativeDownloadManager({
      platformOs: "android",
      hasNativeModule: true,
      url: "https://download2390.mediafire.com/a5k387/ep01.mp4",
    }),
    true,
  );
  assert.equal(
    shouldUseNativeDownloadManager({
      platformOs: "android",
      hasNativeModule: true,
      url: "https://pixeldrain.com/api/file/AbCdEf12",
    }),
    true,
  );
  assert.equal(
    shouldUseNativeDownloadManager({
      platformOs: "android",
      hasNativeModule: true,
      url: "https://vd672.okcdn.ru/?expires=1795&srcAg=CHROME_ANDROID&id=123",
    }),
    false,
  );
  assert.equal(
    isHlsDownloadCandidate({
      url: "https://anime-nova.top/api/anime/download-mp4?url=x",
      hlsManifestUrl: "https://cdn.example.com/playlist.m3u8",
    }),
    true,
  );
});

test("canReconcileNativeRecordWithoutCancel avoids cancelling already-tracked jobs", () => {
  assert.equal(
    canReconcileNativeRecordWithoutCancel({ nativeJobId: 44 }, { jobId: 44 }),
    true,
  );
  assert.equal(
    canReconcileNativeRecordWithoutCancel({ nativeJobId: 44 }, { jobId: 45 }),
    false,
  );
  assert.equal(
    canReconcileNativeRecordWithoutCancel(undefined, { jobId: 44 }),
    false,
  );
});

test("shouldFinalizeNativeDownload resolves 100%-stuck Android DownloadManager entries", () => {
  assert.equal(
    shouldFinalizeNativeDownload({
      status: "running",
      bytesWritten: 252_700_000,
      totalBytes: 252_700_000,
      diskBytes: 252_700_000,
      stablePolls: 0,
    }),
    false,
  );
  assert.equal(
    shouldFinalizeNativeDownload({
      status: "running",
      bytesWritten: 252_700_000,
      totalBytes: 252_700_000,
      diskBytes: 252_700_000,
      stablePolls: 1,
    }),
    true,
  );
  assert.equal(
    shouldFinalizeNativeDownload({
      status: "paused",
      bytesWritten: 398_100_000,
      totalBytes: 398_100_000,
      diskBytes: 398_100_000,
      stablePolls: 1,
    }),
    true,
  );
  assert.equal(
    shouldFinalizeNativeDownload({
      status: "failed",
      bytesWritten: 398_100_000,
      totalBytes: 398_100_000,
      diskBytes: 398_100_000,
      stablePolls: 2,
    }),
    false,
  );
});

test("pickQueuedEntriesToStart enforces maxConcurrent=2", () => {
  const entries = [
    { id: "1", status: "downloading", queued: false },
    { id: "2", status: "downloading", queued: true },
    { id: "3", status: "downloading", queued: true },
    { id: "4", status: "downloading", queued: true },
  ];
  const picked = pickQueuedEntriesToStart(entries, 2);
  assert.deepEqual(picked.map((x) => x.id), ["2"]);
});

test("prepareDownloadRequestUrl strips dl=1 from /api/dubbed/stream but keeps dl=1 on /api/anime/video-proxy", () => {
  const dubbedUrl = "https://anime-nova.top/api/dubbed/stream?url=https%3A%2F%2Fstream.foupix.com%2Fep.mp4&dl=1&dlToken=abc";
  assert.equal(isDubbedStreamProxyUrl(dubbedUrl), true);
  const cleaned = prepareDownloadRequestUrl(dubbedUrl);
  assert.equal(cleaned.includes("dl=1"), false);
  assert.equal(cleaned.includes("dlToken"), false);

  const vpUrl = "https://anime-nova.top/api/anime/video-proxy?url=https%3A%2F%2Fcdn.example%2Fv.mp4";
  assert.equal(isDubbedStreamProxyUrl(vpUrl), false);
  assert.equal(prepareDownloadRequestUrl(vpUrl).includes("dl=1"), true);
});

test("unwrapVpsProxyUrl extracts direct CDN + referer from plain wrappers only", () => {
  const inner = "https://cdn.example.com/master.m3u8";
  const wrapped = `https://anime-nova.top/api/anime/download-mp4?url=${encodeURIComponent(inner)}&ref=${encodeURIComponent("https://host.example/")}`;
  assert.equal(isVpsProxyWrapperUrl(wrapped), true);
  const out = unwrapVpsProxyUrl(wrapped);
  assert.equal(out.url, inner);
  assert.equal(out.headers.Referer, "https://host.example/");
  assert.equal(unwrapVpsProxyUrl("https://anime-nova.top/api/anime/hls-proxy?url=enc_abc"), null);
  assert.equal(unwrapVpsProxyUrl(inner), null);
});

test("isNovaVipDownloadSource detects Telegram VIP by site, label, and stream URL", () => {
  assert.equal(isNovaVipDownloadSource({ site: "nova_tg", url: "https://cdn.example/v.mp4" }), true);
  assert.equal(isNovaVipDownloadSource({ label: "NOVA VIP · 1080p", url: "https://cdn.example/v.mp4" }), true);
  assert.equal(isNovaVipDownloadSource("https://anime-nova.top/api/tg-media/stream/123?sig=x"), true);
  assert.equal(isNovaVipDownloadSource("https://anime-nova.top/api/tg-stream/123?sig=x"), true);
  assert.equal(isNovaVipDownloadSource({ site: "egywatch_eg", label: "EgyWatch", url: "https://cdn.example/v.mp4" }), false);
});

test("pickDownloadAlternatives keeps order, same quality first, dedupes", () => {
  const alts = pickDownloadAlternatives([
    { url: "https://a/720.m3u8", quality: "720p" },
    { url: "https://b/1080.m3u8", quality: "1080p" },
    { url: "https://c/1080.m3u8", quality: "1080p" },
    { url: "https://b/1080.m3u8", quality: "1080p" },
    { url: "https://chosen/1080.m3u8", quality: "1080p" },
  ], "https://chosen/1080.m3u8", "1080p");
  assert.deepEqual(alts.map((x) => x.url), ["https://b/1080.m3u8", "https://c/1080.m3u8", "https://a/720.m3u8"]);
});

test("pickDownloadAlternatives never selects NOVA VIP as fallback", () => {
  const alts = pickDownloadAlternatives([
    { site: "nova_vip", url: "https://anime-nova.top/api/tg-media/stream/9", quality: "1080p" },
    { site: "egywatch_eg", url: "https://cdn.example/1080.m3u8", quality: "1080p" },
  ], "https://chosen/1080.m3u8", "1080p");
  assert.deepEqual(alts.map((x) => x.url), ["https://cdn.example/1080.m3u8"]);
});
