import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSubtitleFileCandidates,
  subtitleFileBaseName,
  parseSubtitleCues,
  cuesToSrt,
} from "./subtitleFileLogic.mjs";

const BASE = "https://anime-nova.top";

test("machine Arabic + English from a raw English track", () => {
  const list = buildSubtitleFileCandidates({
    subtitleTracks: [{ lang: "en", label: "English", url: "https://cdn.site/en.vtt" }],
    baseUrl: BASE,
  });
  assert.deepEqual(list.map((c) => c.kind), ["ar-auto", "en"]);
  assert.ok(list[0].url.includes("/api/anime/translate-vtt?"));
  assert.ok(!list[0].url.includes("translate-vtt-stream"));
});

test("native Arabic suppresses machine Arabic, English kept", () => {
  const list = buildSubtitleFileCandidates({
    subtitleTracks: [
      { lang: "en", url: "https://cdn.site/en.vtt" },
      { lang: "ar", url: "https://cdn.site/ar.vtt" },
    ],
    baseUrl: BASE,
  });
  assert.deepEqual(list.map((c) => c.kind), ["ar", "en"]);
});

test("translate-vtt primary yields ar-auto plus inner English", () => {
  const inner = "https://cdn.site/en.srt";
  const list = buildSubtitleFileCandidates({
    subtitleUrl: `${BASE}/api/anime/translate-vtt-stream?url=${encodeURIComponent(inner)}&from=en&to=ar`,
    baseUrl: BASE,
  });
  assert.deepEqual(list.map((c) => c.kind), ["ar-auto", "en"]);
  assert.ok(list[0].url.includes("/translate-vtt?"));
  assert.equal(list[1].url, inner);
});

test("hardsubbed and local files yield nothing", () => {
  assert.deepEqual(buildSubtitleFileCandidates({ subtitleUrl: "https://x/en.vtt", hardsubbed: true, baseUrl: BASE }), []);
  assert.deepEqual(buildSubtitleFileCandidates({ subtitleUrl: "file:///data/sub.vtt", baseUrl: BASE }), []);
});

test("file name carries title, episode and kind suffix", () => {
  assert.equal(subtitleFileBaseName("فيلم: الاختبار/1", 3, "ar-auto"), "فيلم الاختبار 1 - حلقة 3.ar-auto");
  assert.equal(subtitleFileBaseName("", undefined, "en"), "Anime NOVA.en");
});

test("parse translate-vtt JSON and emit complete SRT", () => {
  const body = JSON.stringify({ cues: [
    { timing: "00:00:01.000 --> 00:00:03.500", text: "مرحبا" },
    { timing: "00:01:02.250 --> 00:01:04.000", text: "سطر\nثانٍ" },
  ]});
  const srt = cuesToSrt(parseSubtitleCues(body));
  assert.ok(srt.startsWith("1\n00:00:01,000 --> 00:00:03,500\nمرحبا\n"));
  assert.ok(srt.includes("2\n00:01:02,250 --> 00:01:04,000"));
});

test("parse VTT and SRT bodies", () => {
  const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello <i>world</i>\n";
  assert.equal(parseSubtitleCues(vtt)[0].text, "Hello world");
  const srtIn = "1\n00:00:01,000 --> 00:00:02,000\nHello\n";
  assert.equal(parseSubtitleCues(srtIn).length, 1);
});
