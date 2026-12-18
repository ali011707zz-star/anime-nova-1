import test from "node:test";
import assert from "node:assert/strict";
import {
  buildHlsManifestCandidates,
  buildRefererHeaders,
  canPhoneFetchHlsDirectly,
  computeHlsSegmentConcurrency,
  decodeBase64Utf8,
  hlsMasterNeedsAudioMux,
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

test("parseMediaM3u8 accepts unencrypted TS and AES-128 playlists, rejects SAMPLE-AES", () => {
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
  const aes = parseMediaM3u8(encrypted, "https://cdn.example.com/1080/index.m3u8");
  assert.equal(aes.supported, true);
  assert.equal(aes.segments[0].key.uri, "https://cdn.example.com/key.bin");

  const sampleAes = parseMediaM3u8(
    "#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"k\"\n#EXTINF:5.0,\nseg-1.ts\n#EXT-X-ENDLIST",
    "https://cdn.example.com/1080/index.m3u8",
  );
  assert.equal(sampleAes.supported, false);
  assert.equal(sampleAes.reason, "encrypted_sample_aes");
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
  assert.equal(computeHlsSegmentConcurrency("direct"), 4);
  assert.equal(computeHlsSegmentConcurrency("direct-unwrapped"), 4);
  assert.equal(computeHlsSegmentConcurrency("vps-direct-segs", true), 4);
  assert.equal(computeHlsSegmentConcurrency("vps-direct-segs", false), 3);
  assert.equal(computeHlsSegmentConcurrency("vps-hls-proxy"), 3);

  const encoded = Buffer.from("https://krussdomi.com/", "utf8").toString("base64");
  assert.equal(decodeBase64Utf8(encoded), "https://krussdomi.com/");
  assert.deepEqual(buildRefererHeaders("https://krussdomi.com/"), {
    Referer: "https://krussdomi.com/",
    Origin: "https://krussdomi.com",
  });
});

test("parseMediaM3u8 supports byterange segments and init map ranges", () => {
  const media = [
    "#EXTM3U", "#EXT-X-MEDIA-SEQUENCE:7",
    '#EXT-X-MAP:URI="init.mp4",BYTERANGE="800@0"',
    "#EXTINF:6,", "#EXT-X-BYTERANGE:1000@800", "movie.mp4",
    "#EXTINF:6,", "#EXT-X-BYTERANGE:1200", "movie.mp4",
    "#EXT-X-ENDLIST",
  ].join("\n");
  const parsed = parseMediaM3u8(media, "https://cdn.example.com/v/list.m3u8");
  assert.equal(parsed.supported, true);
  assert.deepEqual(parsed.initByteRange, { offset: 0, length: 800 });
  assert.deepEqual(parsed.segments[0].byteRange, { offset: 800, length: 1000 });
  assert.deepEqual(parsed.segments[1].byteRange, { offset: 1800, length: 1200 });
  assert.equal(parsed.segments[1].sequence, 8);
});

test("decryptAes128Cbc round-trips a known vector and rankHlsVariants orders fallbacks", async () => {
  const { decryptAes128Cbc, rankHlsVariants, hlsSegmentIv } = await import("./hlsDownloaderLogic.mjs");
  // NIST SP 800-38A F.2.1 first block, no padding removal (pad byte invalid).
  const key = Uint8Array.from(Buffer.from("2b7e151628aed2a6abf7158809cf4f3c", "hex"));
  const iv = Uint8Array.from(Buffer.from("000102030405060708090a0b0c0d0e0f", "hex"));
  const cipher = Uint8Array.from(Buffer.from("7649abac8119b246cee98e9b12e9197d", "hex"));
  const plain = decryptAes128Cbc(cipher, key, iv);
  assert.equal(Buffer.from(plain).toString("hex"), "6bc1bee22e409f96e93d7e117393172a");
  assert.equal(hlsSegmentIv(null, 42)[15], 42);
  const ranked = rankHlsVariants([
    { uri: "1080", height: 1080, bandwidth: 5, codecs: "avc1,mp4a" },
    { uri: "audio", height: 0, bandwidth: 1, codecs: "mp4a.40.2" },
    { uri: "720", height: 720, bandwidth: 3, codecs: "avc1" },
  ], "720p");
  assert.deepEqual(ranked.map((v) => v.uri), ["720", "1080"]);
});

test("separate TYPE=AUDIO rendition needs mux, muxed variant does not", () => {
  const separate = parseMasterM3u8([
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",LANGUAGE="jpn",NAME="Japanese",DEFAULT=YES,AUTOSELECT=YES,URI="audio/jpn.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080,CODECS="avc1.640028",AUDIO="audio"',
    "video_1080.m3u8",
  ].join("\n"), "https://cdn.example.com/master.m3u8");
  assert.equal(separate.audioRenditions.length, 1);
  assert.equal(hlsMasterNeedsAudioMux(separate, "1080p"), true);
  const muxed = parseMasterM3u8([
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",LANGUAGE="eng",NAME="English",URI="audio/eng.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="audio"',
    "video_1080.m3u8",
  ].join("\n"), "https://cdn.example.com/master.m3u8");
  assert.equal(hlsMasterNeedsAudioMux(muxed, "1080p"), false);
});
