import assert from "node:assert/strict";
import test from "node:test";

import {
  isThrottledHlsHost,
  isThrottledHlsManifest,
  nextSegmentUrlsFromManifest,
  parseManifestSegmentUrls,
  predictableSegmentUrls,
} from "./hlsSegmentPrefetchLogic.mjs";

test("classifies Uqload/Lulu/StarDima hosts, not lookalikes", () => {
  assert.equal(isThrottledHlsHost("https://uqload.vc/embed-x.html"), true);
  assert.equal(isThrottledHlsHost("https://cdn1.uqload.is/hls/a.ts"), true);
  assert.equal(isThrottledHlsHost("https://lulustream.com/e/abc"), true);
  assert.equal(isThrottledHlsHost("https://watch.stardima.com/watch/x"), true);
  assert.equal(isThrottledHlsHost("https://latencywriter-uplink.com/seg-1-v1.m4s"), true);
  assert.equal(isThrottledHlsHost("https://notuqload.example.com/a.ts"), false);
  assert.equal(isThrottledHlsHost("https://example.com/uqload/a.ts"), false);
  assert.equal(isThrottledHlsHost("not a url"), false);
});

test("manifest is throttled via referer brand when CDN host is anonymous", () => {
  assert.equal(
    isThrottledHlsManifest("https://cdn99.anonymous.top/hls/index.m3u8", "https://uqload.vc/embed-x.html"),
    true,
  );
  assert.equal(
    isThrottledHlsManifest("https://cdn99.anonymous.top/hls/index.m3u8", "https://example.com/"),
    false,
  );
});

const MANIFEST = [
  "#EXTM3U",
  "#EXT-X-VERSION:7",
  '#EXT-X-MAP:URI="init.mp4"',
  "#EXTINF:6.0,",
  "hash-a1.ts?token=aaa",
  "#EXTINF:6.0,",
  "https://cdn2.example.top/v/hash-b2.ts?token=bbb",
  "#EXTINF:6.0,",
  "hash-c3.ts",
  "#EXT-X-ENDLIST",
].join("\n");

test("parses manifest segments in order including init, excluding playlists", () => {
  const segs = parseManifestSegmentUrls(MANIFEST, "https://cdn1.uqload.is/hls/index.m3u8");
  assert.deepEqual(segs, [
    "https://cdn1.uqload.is/hls/init.mp4",
    "https://cdn1.uqload.is/hls/hash-a1.ts?token=aaa",
    "https://cdn2.example.top/v/hash-b2.ts?token=bbb",
    "https://cdn1.uqload.is/hls/hash-c3.ts",
  ]);
  const master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n720/index.m3u8\n";
  assert.deepEqual(parseManifestSegmentUrls(master, "https://uqload.vc/m.m3u8"), []);
});

test("next segments come from the manifest, not the file name", () => {
  const next = nextSegmentUrlsFromManifest(
    MANIFEST,
    "https://cdn1.uqload.is/hls/index.m3u8",
    "https://cdn1.uqload.is/hls/hash-a1.ts?token=ROTATED",
    2,
  );
  assert.deepEqual(next, [
    "https://cdn2.example.top/v/hash-b2.ts?token=bbb",
    "https://cdn1.uqload.is/hls/hash-c3.ts",
  ]);
  assert.deepEqual(
    nextSegmentUrlsFromManifest(MANIFEST, "https://cdn1.uqload.is/hls/index.m3u8", "https://x.top/nope.ts", 3),
    [],
  );
});

test("name prediction covers common shapes on throttled hosts only", () => {
  assert.deepEqual(
    predictableSegmentUrls("https://latencywriter-uplink.com/v/seg-9-v1.m4s", 2),
    [
      "https://latencywriter-uplink.com/v/seg-10-v1.m4s",
      "https://latencywriter-uplink.com/v/seg-11-v1.m4s",
    ],
  );
  assert.deepEqual(
    predictableSegmentUrls("https://cdn.lulustream.com/hls/segment_0007.ts?sig=z", 2),
    [
      "https://cdn.lulustream.com/hls/segment_0008.ts?sig=z",
      "https://cdn.lulustream.com/hls/segment_0009.ts?sig=z",
    ],
  );
  assert.deepEqual(
    predictableSegmentUrls("https://watch.stardima.com/hls/chunk-3.m4s", 1),
    ["https://watch.stardima.com/hls/chunk-4.m4s"],
  );
  assert.deepEqual(predictableSegmentUrls("https://example.com/hls/seg-1.ts", 3), []);
  assert.deepEqual(predictableSegmentUrls("https://uqload.vc/hls/hashname.ts", 3), []);
});
