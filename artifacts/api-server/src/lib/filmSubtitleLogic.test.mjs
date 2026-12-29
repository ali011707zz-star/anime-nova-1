import test from "node:test";
import assert from "node:assert/strict";
import {
  classifySubtitleRelease,
  rankStremioSubtitles,
  cleanSubtitleTextToVtt,
  filmArabicTrackPriority,
} from "./filmSubtitleLogic.mjs";

test("rankStremioSubtitles prefers WEB-DL over DCPRIP/CAM (Toy Story 5 regression)", () => {
  const rows = [
    {
      url: "https://subs5.strem.io/file/dcp",
      subtitleFileName: "Toy.Story.5.2026.1080p.DCPRIP.x264-FS.ar.srt",
      fpsMilli: 23976,
    },
    {
      url: "https://subs5.strem.io/file/webdl",
      subtitleFileName: "Toy.Story.5.2026.2160p.iTunes.WEB-DL.DDP.7.1.Atmos-CHDWEB.ar.srt",
      fpsMilli: 24000,
    },
    {
      url: "https://subs5.strem.io/file/webrip",
      subtitleFileName: "Toy.Story.5.2026.WEB-DL.srt",
      movieReleaseName: "Toy.story.5.2026.720p.WEBRip.x264-YIFY",
    },
  ];
  const ranked = rankStremioSubtitles(rows);
  assert.equal(ranked[0].row.url, "https://subs5.strem.io/file/webdl");
  assert.equal(ranked[0].tier, "web");
  assert.equal(ranked[1].row.url, "https://subs5.strem.io/file/webrip");
  assert.equal(ranked[2].row.url, "https://subs5.strem.io/file/dcp");
  assert.equal(ranked[2].tier, "cam");
});

test("cleanSubtitleTextToVtt strips ASS override tags and converts SRT timestamps", () => {
  const raw = "\uFEFF1\r\n00:00:01,000 --> 00:00:03,500\r\n{\\fad(777,777)}{\\an8}مرحباً بكم\r\n{\\3c&H00C5D2&\\fnArabic Typesetting}سطر ثانٍ";
  const vtt = cleanSubtitleTextToVtt(raw);
  assert.ok(vtt.startsWith("WEBVTT\n\n"));
  assert.ok(vtt.includes("00:00:01.000 --> 00:00:03.500"));
  assert.ok(vtt.includes("مرحباً بكم"));
  assert.ok(vtt.includes("سطر ثانٍ"));
  assert.ok(!vtt.includes("\\fad"));
  assert.ok(!vtt.includes("\\3c"));
});

test("filmArabicTrackPriority puts IMDB-exact WEB-DL Stremio ahead of VDRK and CAM", () => {
  assert.ok(filmArabicTrackPriority({ id: "ar-stremio-web-0" }) < filmArabicTrackPriority({ id: "ar-cdn-v2" }));
  assert.ok(filmArabicTrackPriority({ id: "ar-stremio-web-0" }) < filmArabicTrackPriority({ id: "ar-vdrk-0" }));
  assert.ok(filmArabicTrackPriority({ id: "ar-cdn-v2" }) < filmArabicTrackPriority({ id: "ar-stremio-cam-0" }));
});
