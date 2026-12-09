import test from "node:test";
import assert from "node:assert/strict";
import {
  buildHlsManifestCandidates,
  buildRefererHeaders,
  canPhoneFetchHlsDirectly,
  computeHlsSegmentConcurrency,
  decodeBase64Utf8,
  parseMasterM3u8,
  parseMediaM3u8,
  selectBestHlsVariant,
} from "./hlsDownloaderLogic.mjs";

test("parseMasterM3u8 ignores I-FRAME streams and picks requested quality", () => {
  const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720
video_720.m3u8
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=500000,RESOLUTION=1280x720,URI="iframes.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080
https://cdn.example.com/1080/index.m3u8`;

  const parsed = parseMasterM3u8(master, "https://cdn.example.com/root/master.m3u8");
  assert.equal(parsed.isMaster, true);
  assert.equal(parsed.variants.length, 2);
  assert.equal(parsed.variants[0].uri, "https://cdn.example.com/root/video_720.m3u8");
  assert.equal(selectBestHlsVariant(parsed.variants, "1080p")?.height, 1080);
  assert.equal(selectBestHlsVariant(parsed.variants, "720p")?.height, 720);
  assert.equal(selectBestHlsVariant(parsed.variants, "480p")?.height, 720);
});

test("parseMediaM3u8 accepts unencrypted TS playlists and rejects AES-128", () => {
  const media = `#EXTM3U
#EXT-X-TARGETDURATION:6
#EXTINF:5.0,
seg-1.ts
#EXTINF:5.0,
seg-2.ts
#EXT-X-ENDLIST`;

  const ok = parseMediaM3u8(media, "https://cdn.example.com/1080/index.m3u8");
  assert.equal(ok.supported, true);
  assert.equal(ok.segments.length, 2);
  assert.equal(ok.segments[0].uri, "https://cdn.example.com/1080/seg-1.ts");
  assert.equal(ok.totalDurationSec, 10);

  const encrypted = `#EXTM3U
#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example.com/key.bin"
#EXTINF:5.0,
seg-1.ts
#EXT-X-ENDLIST`;
  const bad = parseMediaM3u8(encrypted, "https://cdn.example.com/1080/index.m3u8");
  assert.equal(bad.supported, false);
  assert.equal(bad.reason, "encrypted_aes-128");
});

test("canPhoneFetchHlsDirectly blocks VPS-IP-bound and VPS-only hosts", () => {
  assert.equal(
    canPhoneFetchHlsDirectly("https://fetch.nexabloom.top/anime/abc/index.m3u8?token=xyz"),
    true,
  );
  assert.equal(
    canPhoneFetchHlsDirectly("https://strm11.uqload.vc/hls2/04/index.m3u8?i=203.0.113&e=14400"),
    false,
  );
  assert.equal(
    canPhoneFetchHlsDirectly("https://pegasus.5387692.xyz/api/sp/hls/123/playlist.m3u8"),
    false,
  );
});

test("buildHlsManifestCandidates prefers direct, then vps-direct-segs, then vps-hls-proxy", () => {
  const candidates = buildHlsManifestCandidates({
    manifestUrl:
      "https://anime-nova.top/api/anime/hls-proxy?url=https%3A%2F%2Ffetch8.flixcloud.cc%2Fmaster.m3u8&ref=https%3A%2F%2Fflixcloud.cc%2F",
    baseUrl: "https://anime-nova.top",
  });
  assert.equal(candidates.length, 3);
  assert.equal(candidates[0].mode, "direct-unwrapped");
  assert.equal(candidates[0].url, "https://fetch8.flixcloud.cc/master.m3u8");
  assert.equal(candidates[0].headers?.Referer, "https://flixcloud.cc/");
  assert.equal(candidates[1].mode, "vps-direct-segs");
  assert.match(candidates[1].url, /directSegs=1/);
  assert.equal(candidates[2].mode, "vps-hls-proxy");
  assert.doesNotMatch(candidates[2].url, /directSegs=1/);
});

test("buildHlsManifestCandidates adds vps-direct-segs before vps-hls-proxy for encrypted proxy URLs", () => {
  const candidates = buildHlsManifestCandidates({
    manifestUrl: "https://anime-nova.top/api/anime/hls-proxy?url=enc_abc123&ref=enc_ref456",
    baseUrl: "https://anime-nova.top",
  });
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].mode, "vps-direct-segs");
  assert.match(candidates[0].url, /directSegs=1/);
  assert.equal(candidates[1].mode, "vps-hls-proxy");
  assert.doesNotMatch(candidates[1].url, /directSegs=1/);
});

test("buildHlsManifestCandidates skips directSegs for known VPS-only unwrapped URLs", () => {
  const candidates = buildHlsManifestCandidates({
    manifestUrl:
      "https://anime-nova.top/api/anime/hls-proxy?url=https%3A%2F%2Fpegasus.5387692.xyz%2Fmaster.m3u8",
    baseUrl: "https://anime-nova.top",
  });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].mode, "vps-hls-proxy");
});

test("computeHlsSegmentConcurrency & decodeBase64Utf8 work accurately", () => {
  assert.equal(computeHlsSegmentConcurrency("direct"), 10);
  assert.equal(computeHlsSegmentConcurrency("direct-unwrapped"), 10);
  assert.equal(computeHlsSegmentConcurrency("vps-direct-segs", true), 10);
  assert.equal(computeHlsSegmentConcurrency("vps-direct-segs", false), 6);
  assert.equal(computeHlsSegmentConcurrency("vps-hls-proxy"), 6);

  const encoded = Buffer.from("https://krussdomi.com/", "utf8").toString("base64");
  assert.equal(decodeBase64Utf8(encoded), "https://krussdomi.com/");
  assert.deepEqual(buildRefererHeaders("https://krussdomi.com/"), {
    Referer: "https://krussdomi.com/",
    Origin: "https://krussdomi.com",
  });
});
