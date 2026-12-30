import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateMp4Probe, planMp4Multipart, multipartDoneBytes, cappedProgress,
  downloadDedupeKey, findDuplicateDownload, checkFreeSpace,
  classifyFetchFailure, retryDelayMs, validateSegmentBytes, parseContentRange,
  computeIdleTimeoutMs,
  shouldTriggerInPlaceLinkRefresh,
  computeAdaptiveMp4ChunkBytes,
  isTransientStreamResetError,
  formatDownloadErrorAr,
  isMovieBoxCdnHost,
  applyDirectDownloadHeaders,
  isExpiredOrRejectedDownloadReason,
  buildFreshRecoveryQueue,
} from "./downloadProbeLogic.mjs";

const ftyp = new Uint8Array([0,0,0,24,102,116,121,112,105,115,111,109,0,0,2,0]);
const html = new TextEncoder().encode("<!DOCTYPE html><html><head><title>403</title>");

test("probe: real MP4 range response is ok", () => {
  const r = evaluateMp4Probe({ status: 206, contentType: "video/mp4",
    contentRange: "bytes 0-16383/734003200", contentLength: 16384, headBytes: ftyp });
  assert.equal(r.verdict, "ok");
  assert.equal(r.totalBytes, 734003200);
  assert.equal(r.rangeSupported, true);
});

test("probe: protection page / tiny file / dead link are fake, never handed off", () => {
  assert.equal(evaluateMp4Probe({ status: 200, contentType: "text/html", contentLength: 4096, headBytes: html }).verdict, "fake");
  assert.equal(evaluateMp4Probe({ status: 206, contentType: "video/mp4", contentRange: "bytes 0-100/5000", headBytes: ftyp }).reason, "too_small");
  assert.equal(evaluateMp4Probe({ status: 403, contentType: "video/mp4", headBytes: ftyp }).verdict, "fake");
  assert.equal(evaluateMp4Probe({ status: 200, contentType: "application/vnd.apple.mpegurl", contentLength: 9999999, headBytes: ftyp }).reason, "hls_not_mp4");
  // HTML disguised as video/mp4 with plausible size: head check catches it.
  assert.equal(evaluateMp4Probe({ status: 200, contentType: "video/mp4", contentLength: 50000000, headBytes: html }).verdict, "fake");
});

test("probe: unknown total or busy server stays internal-only (unknown)", () => {
  assert.equal(evaluateMp4Probe({ status: 200, contentType: "video/mp4", contentLength: 0, headBytes: ftyp }).verdict, "unknown");
  assert.equal(evaluateMp4Probe({ status: 503 }).verdict, "unknown");
  assert.equal(evaluateMp4Probe({ status: 0 }).verdict, "unknown");
});

test("multipart plan: smooth turbo 6 workers, exact chunk coverage, respects maxWorkers", () => {
  const big = planMp4Multipart(700 * 1024 * 1024);
  assert.equal(big.workers, 6);
  assert.equal(big.chunks[0].start, 0);
  assert.equal(big.chunks.at(-1).end, 700 * 1024 * 1024 - 1);
  for (let i = 1; i < big.chunks.length; i += 1) assert.equal(big.chunks[i].start, big.chunks[i-1].end + 1);
  assert.equal(planMp4Multipart(30 * 1024 * 1024).workers, 6);
  assert.equal(planMp4Multipart(30 * 1024 * 1024, { maxWorkers: 4 }).workers, 4);
  assert.equal(planMp4Multipart(12 * 1024 * 1024).workers, 4);
  assert.equal(planMp4Multipart(2 * 1024 * 1024).workers, 0);
  assert.equal(multipartDoneBytes([true, false, true], 12 * 1024 * 1024), 4 * 1024 * 1024);
});

test("progress capped at 99% before verification", () => {
  assert.equal(cappedProgress(100, 100), 0.99);
  assert.equal(cappedProgress(150, 100), 0.99);
  assert.equal(cappedProgress(50, 100), 0.5);
  assert.equal(cappedProgress(0, 100), 0);
});

test("dedupe: same server is one task, another server starts its own", () => {
  const entries = [{ animeId: 21, ep: 5, quality: "1080p", site: "animerift_cr2" }];
  assert.ok(findDuplicateDownload(entries, { animeId: 21, ep: 5, quality: "FHD", site: "animerift_cr2" }));
  assert.equal(findDuplicateDownload(entries, { animeId: 21, ep: 5, quality: "1080p", site: "kawaii" }), null);
  assert.equal(findDuplicateDownload(entries, { animeId: 21, ep: 6, quality: "1080p", site: "animerift_cr2" }), null);
  assert.equal(findDuplicateDownload(entries, { animeId: 21, ep: 5, quality: "720p", site: "animerift_cr2" }), null);
  assert.equal(downloadDedupeKey({ animeId: 21, ep: 5, quality: "HD", site: "kawaii" }), "21_ep5_720_kawaii");
});

test("free space gate", () => {
  assert.equal(checkFreeSpace({ freeBytes: 100 * 1024 * 1024, neededBytes: 700 * 1024 * 1024 }).ok, false);
  assert.equal(checkFreeSpace({ freeBytes: 2 * 1024 ** 3, neededBytes: 700 * 1024 * 1024 }).ok, true);
  assert.equal(checkFreeSpace({ freeBytes: -1, neededBytes: 700 }).ok, true);
});

test("failure classification: expired links re-resolve, busy/network retry", () => {
  assert.equal(classifyFetchFailure({ status: 403 }).reResolve, true);
  assert.equal(classifyFetchFailure({ status: 403 }).retrySameUrl, false);
  assert.equal(classifyFetchFailure({ status: 429 }).retrySameUrl, true);
  assert.equal(classifyFetchFailure({ status: 0, message: "Network request failed" }).kind, "network");
  assert.ok(retryDelayMs(3) > retryDelayMs(0));
  assert.ok(retryDelayMs(0, { retryAfterSec: 5 }) >= 5000);
});

test("segment validation rejects html/playlist/tiny bodies", () => {
  assert.equal(validateSegmentBytes(html).ok, false);
  assert.equal(validateSegmentBytes(new TextEncoder().encode("#EXTM3U\n#EXTINF:6,\nseg.ts")).ok, false);
  const ts = new Uint8Array(376); ts[0] = 0x47; ts[188] = 0x47;
  assert.equal(validateSegmentBytes(ts).ok, true);
  assert.deepEqual(parseContentRange("bytes 0-99/1234"), { start: 0, end: 99, total: 1234 });
});

test("probe: proven 206 range without head bytes is ok, protection page is not", async () => {
  const { isDownloadStalled } = await import("./downloadProbeLogic.mjs");
  const ok = evaluateMp4Probe({
    status: 206, contentType: "video/mp4",
    contentRange: "bytes 0-16383/734003200", headBytes: null,
  });
  assert.equal(ok.verdict, "ok");
  assert.equal(ok.rangeSupported, true);
  const fake = evaluateMp4Probe({
    status: 206, contentType: "text/html",
    contentRange: "bytes 0-16383/734003200", headBytes: null,
  });
  assert.equal(fake.verdict, "fake");
  assert.equal(isDownloadStalled({ lastProgressAt: 1000, now: 1000 + 49_999 }), false);
  assert.equal(isDownloadStalled({ lastProgressAt: 1000, now: 1000 + 50_000 }), true);
  assert.equal(isDownloadStalled({ lastProgressAt: 0, now: 999_999 }), false);
  const { planStallRecovery } = await import("./downloadProbeLogic.mjs");
  assert.equal(planStallRecovery({ attempts: 0 }), "resume_same_engine");
  assert.equal(planStallRecovery({ attempts: 2 }), "resume_same_engine");
  assert.equal(planStallRecovery({ attempts: 3 }), "fallback_keep_partial");
  assert.equal(planStallRecovery({ attempts: 99 }), "fallback_keep_partial");
});


test("computeIdleTimeoutMs grows gracefully with retries and caps reasonably", () => {
  assert.equal(computeIdleTimeoutMs("hls", 0), 15_000);
  assert.equal(computeIdleTimeoutMs("hls", 10), 45_000);
  assert.equal(computeIdleTimeoutMs("mp4", 0), 20_000);
  assert.equal(computeIdleTimeoutMs("mp4", 10), 55_000);
});

test("shouldTriggerInPlaceLinkRefresh catches 401/403/410 and expired messages only", () => {
  assert.equal(shouldTriggerInPlaceLinkRefresh(403), true);
  assert.equal(shouldTriggerInPlaceLinkRefresh(401), true);
  assert.equal(shouldTriggerInPlaceLinkRefresh(410), true);
  assert.equal(shouldTriggerInPlaceLinkRefresh(502), false);
  assert.equal(shouldTriggerInPlaceLinkRefresh(0, "انتهت صلاحية الرابط"), true);
});

test("computeAdaptiveMp4ChunkBytes shrinks chunks on flaky networks", () => {
  assert.equal(computeAdaptiveMp4ChunkBytes(120 * 1024 * 1024, 0), 1536 * 1024);
  assert.equal(computeAdaptiveMp4ChunkBytes(500 * 1024 * 1024, 0), 2 * 1024 * 1024);
  assert.equal(computeAdaptiveMp4ChunkBytes(500 * 1024 * 1024, 2), 768 * 1024);
});

test("isTransientStreamResetError detects OkHttp/HTTP2 resets only", () => {
  assert.equal(isTransientStreamResetError(new Error("stream was reset: CANCEL")), true);
  assert.equal(isTransientStreamResetError("stream was reset: INTERNAL_ERROR"), true);
  assert.equal(isTransientStreamResetError("ECONNRESET"), true);
  assert.equal(isTransientStreamResetError("Network request failed"), true);
  assert.equal(isTransientStreamResetError("HTTP 404"), false);
  assert.equal(isTransientStreamResetError("no direct sources"), false);
});

test("formatDownloadErrorAr maps raw English errors and preserves Arabic", () => {
  assert.match(formatDownloadErrorAr(new Error("stream was reset: CANCEL")), /انقطع الاتصال/);
  assert.match(formatDownloadErrorAr("HTTP 404"), /غير متاح/);
  assert.match(formatDownloadErrorAr("HTTP 502"), /مزدحم أو غير متاح/);
  assert.match(formatDownloadErrorAr("animerift download unavailable"), /لم يتم العثور/);
  assert.match(formatDownloadErrorAr("request timed out"), /انتهت مهلة/);
  assert.equal(formatDownloadErrorAr("المساحة غير كافية"), "المساحة غير كافية");
});

test("applyDirectDownloadHeaders adds identity encoding and MovieBox anti-429 headers", () => {
  assert.equal(isMovieBoxCdnHost("https://cdn.aoneroom.com/film.mp4"), true);
  assert.equal(isMovieBoxCdnHost("https://cdn.hakunaymatata.com/film.mp4"), true);
  assert.equal(isMovieBoxCdnHost("https://pixeldrain.com/api/file/abc"), false);

  const mbHeaders = applyDirectDownloadHeaders("https://cdn.aoneroom.com/film.mp4", { "User-Agent": "UA" });
  assert.equal(mbHeaders["Accept-Encoding"], "identity");
  assert.equal(mbHeaders.Referer, "https://movieboxhd.net/");
  assert.equal(mbHeaders.Origin, "https://movieboxhd.net");

  const customHeaders = applyDirectDownloadHeaders("https://pixeldrain.com/api/file/abc", { "accept-encoding": "gzip" });
  assert.equal(customHeaders["accept-encoding"], "gzip");
  assert.equal(customHeaders.Referer, undefined);
});

test("isExpiredOrRejectedDownloadReason detects expired links & fake HTML pages without false positives", () => {
  assert.equal(isExpiredOrRejectedDownloadReason("السيرفر رفض رابط التنزيل أو انتهت صلاحيته. جرّب سيرفراً آخر."), true);
  assert.equal(isExpiredOrRejectedDownloadReason("أعاد السيرفر صفحة حماية بدلاً من ملف الفيديو. جرّب سيرفراً آخر."), true);
  assert.equal(isExpiredOrRejectedDownloadReason("أعاد السيرفر صفحة خطأ بدلاً من ملف الفيديو. جرّب سيرفراً آخر."), true);
  assert.equal(isExpiredOrRejectedDownloadReason("بداية الملف ليست فيديو MP4 صالحاً. جرّب سيرفراً آخر."), true);
  assert.equal(isExpiredOrRejectedDownloadReason("الملف الذي أعاده السيرفر صغير جداً وليس حلقة فيديو حقيقية."), true);
  assert.equal(isExpiredOrRejectedDownloadReason("HTTP 403"), true);
  assert.equal(isExpiredOrRejectedDownloadReason("http_404"), true);
  assert.equal(isExpiredOrRejectedDownloadReason("Connection reset"), true);
  assert.equal(isExpiredOrRejectedDownloadReason("تأخر السيرفر في الاستجابة، جرّب سيرفراً آخر."), true);
  assert.equal(isExpiredOrRejectedDownloadReason("المساحة غير كافية على الهاتف"), false);
  assert.equal(isExpiredOrRejectedDownloadReason("ENOSPC: no space left on device"), false);
  assert.equal(isExpiredOrRejectedDownloadReason("cancelled"), false);
  assert.equal(isExpiredOrRejectedDownloadReason(""), false);
});

test("buildFreshRecoveryQueue expands AnimeRift CR2 sub/dub into dl -> #play -> #altq before fallbacks", () => {
  assert.deepEqual(
    buildFreshRecoveryQueue("animerift_cr2_dub", ["animewitcher"]),
    ["animerift_cr2_dub", "animerift_cr2_dub#play", "animerift_cr2_dub#altq", "animewitcher"],
  );
  assert.deepEqual(
    buildFreshRecoveryQueue("animerift_cr2", ["animerift_bbz", "animerift_cr2"]),
    ["animerift_cr2", "animerift_cr2#play", "animerift_cr2#altq", "animerift_bbz"],
  );
  assert.deepEqual(
    buildFreshRecoveryQueue("animewitcher", ["kawaii", "animewitcher"]),
    ["animewitcher", "kawaii"],
  );
});
