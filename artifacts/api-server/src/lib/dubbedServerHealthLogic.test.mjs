import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyAwProbeStatus,
  rankAndFilterAwSources,
  shouldRetrySegmentWithoutOrigin,
  normalizeBareArabicToonsSeries,
} from "./dubbedServerHealthLogic.mjs";

test("classifyAwProbeStatus distinguishes alive, dead 404/410, throttled 403/429, uncertain", () => {
  assert.equal(classifyAwProbeStatus(200, true), "alive");
  assert.equal(classifyAwProbeStatus(206, true), "alive");
  assert.equal(classifyAwProbeStatus(404, false), "dead");
  assert.equal(classifyAwProbeStatus(410, false), "dead");
  assert.equal(classifyAwProbeStatus(403, false), "throttled");
  assert.equal(classifyAwProbeStatus(429, false), "throttled");
  assert.equal(classifyAwProbeStatus(502, false), "uncertain");
  assert.equal(classifyAwProbeStatus(0, false), "uncertain");
});

test("rankAndFilterAwSources removes dead 404 Pixeldrain and promotes working MediaFire", () => {
  const sources = [
    { quality: "1080p", name: "Pixeldrain", rawUrl: "https://pixeldrain.com/api/file/dead404" },
    { quality: "720p", name: "Mediafire", rawUrl: "/api/aw-dubbed/mf-stream?link=good720" },
    { quality: "1080p", name: "Mediafire", rawUrl: "/api/aw-dubbed/mf-stream?link=good1080" },
    { quality: "1080p", name: "Pixeldrain", rawUrl: "https://pixeldrain.com/api/file/rate429" },
  ];
  const probes = {
    "https://pixeldrain.com/api/file/dead404": "dead",
    "/api/aw-dubbed/mf-stream?link=good720": "alive",
    "/api/aw-dubbed/mf-stream?link=good1080": "alive",
    "https://pixeldrain.com/api/file/rate429": "throttled",
  };
  const out = rankAndFilterAwSources(sources, probes);
  assert.equal(out.length, 3);
  assert.equal(out[0].rawUrl, "/api/aw-dubbed/mf-stream?link=good1080");
  assert.equal(out[1].rawUrl, "/api/aw-dubbed/mf-stream?link=good720");
  assert.equal(out[2].rawUrl, "https://pixeldrain.com/api/file/rate429");
});

test("shouldRetrySegmentWithoutOrigin triggers on tnmr/cdnz/uqload 403/502 only", () => {
  assert.equal(shouldRetrySegmentWithoutOrigin(502, "https://uwtltavtqodn.tnmr.org/hls2/seg.ts", "https://lulustream.com/"), true);
  assert.equal(shouldRetrySegmentWithoutOrigin(403, "https://vroba-eco3-exa.cdnz.quest/hls2/seg.ts", "https://vidoba.org/"), true);
  assert.equal(shouldRetrySegmentWithoutOrigin(404, "https://uwtltavtqodn.tnmr.org/hls2/seg.ts", ""), false);
  assert.equal(shouldRetrySegmentWithoutOrigin(502, "https://example.com/seg.ts", ""), false);
});

test("normalizeBareArabicToonsSeries accepts full URLs and bare slugs safely", () => {
  assert.equal(
    normalizeBareArabicToonsSeries("https://www.arabic-toons.com/conan-anime-streaming.html"),
    "https://www.arabic-toons.com/conan-anime-streaming.html",
  );
  assert.equal(
    normalizeBareArabicToonsSeries("conan-s1"),
    "https://www.arabic-toons.com/conan-s1-anime-streaming.html",
  );
  assert.equal(normalizeBareArabicToonsSeries("https://evil.com/conan-anime-streaming.html"), null);
  assert.equal(normalizeBareArabicToonsSeries("../etc/passwd"), null);
});
