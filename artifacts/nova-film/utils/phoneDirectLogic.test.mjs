import test from "node:test";
import assert from "node:assert/strict";
import {
  extractAflaamMediaFromHtml,
  extractAkwamVideoSources,
  parseCastleVideoStreams,
  pickAflaamSearchResult,
  pickArabicSubtitleUrl,
  pickCastleMovieId,
  processVidlinkPayload,
  expandSearchQueries,
  pickVidlinkPlaybackHeaders,
  scoreTitleMatch,
} from "./phoneDirectLogic.mjs";

test("Aflaam extractor filters out /uploads/v.mp4 promo junk and keeps real MP4 streams", () => {
  const html = `
    <video>
      <source src="https://af3.dl365s.com/download/123/Inception.2010.1080p.mp4" size="1080" />
      <source src="https://af3.dl365s.com/download/123/Inception.2010.720p.mp4" size="720" />
      <source src="https://aflaam.com/uploads/v.mp4" size="720" />
    </video>
  `;
  const list = extractAflaamMediaFromHtml(html, "https://aflaam.com/movie/81/inception", "https://aflaam.com");
  assert.equal(list.length, 2);
  assert.equal(list[0].quality, "1080p");
  assert.equal(list[1].quality, "720p");
  assert.ok(!list.some((x) => x.url.includes("/uploads/v.mp4")));
});

test("Akwam video extractor deduplicates qualities and normalizes http:// when forceHttp=true", () => {
  const html = `
    <video>
      <source src="https://s301d3.downet.net/download/1/Inception.1080p.mp4" size="1080" />
      <source src="https://s301d3.downet.net/download/2/Inception.1080p.mp4" size="1080" />
      <source src="https://s301d3.downet.net/download/3/Inception.720p.mp4" size="720" />
    </video>
  `;
  const list = extractAkwamVideoSources(html, "https://akwam.ss/watch/1/2", true);
  assert.equal(list.length, 2);
  assert.equal(list[0].url, "http://s301d3.downet.net/download/1/Inception.1080p.mp4");
  assert.equal(list[0].quality, "1080p");
  assert.equal(list[1].quality, "720p");
});

test("Castle parser deduplicates identical playlist URLs and detects real URL resolution", () => {
  const sameUrl = "https://img1.hscow.com/hls_mps/abc/720/index_287.m3u8?Expires=999";
  const videoJson = {
    data: {
      videoUrl: sameUrl,
      videos: [
        { url: sameUrl, resolutionDescription: "1080P" },
        { url: sameUrl, resolutionDescription: "720P" },
        { url: sameUrl, resolutionDescription: "480P" },
      ],
      subtitles: [{ url: "https://img1.hscow.com/sub.vtt", abbreviate: "en", title: "English" }],
    },
  };
  const streams = parseCastleVideoStreams(videoJson);
  assert.equal(streams.length, 1);
  assert.equal(streams[0].quality, "720p");
  assert.equal(streams[0].isHls, true);
});

test("VidLink processor picks Arabic subtitle with diacritics and keeps clean quality buckets", () => {
  const subUrl = "https://subs.example/ar.vtt";
  const payload = {
    stream: {
      qualities: {
        "4K": { url: "https://bcdn.hakunaymatata.com/4k.mp4" },
        "1080p": { url: "https://bcdn.hakunaymatata.com/1080.mp4" },
        "480p": { url: "https://bcdn.hakunaymatata.com/480.mp4" },
      },
      captions: [
        { language: "English", url: "https://subs.example/en.vtt" },
        { language: "اَلْعَرَبِيَّةُ", url: subUrl },
      ],
    },
  };
  assert.equal(pickArabicSubtitleUrl(payload.stream.captions), subUrl);
  const res = processVidlinkPayload(payload);
  assert.equal(res.arSubtitleUrl, subUrl);
  assert.equal(res.streams.length, 2);
  assert.equal(res.streams[0].quality, "1080p");
  assert.equal(res.streams[1].quality, "480p");
});

test("Title scoring rejects unrelated series (prevents Run Away matching Breaking Bad)", () => {
  assert.equal(scoreTitleMatch("Run Away", ["Breaking Bad", "اختلال ضال"]), 0);
  assert.equal(scoreTitleMatch("فيلم Inception مترجم 2010", ["Inception"]), 100);
  const picked = pickAflaamSearchResult(
    `<a href="https://aflaam.com/movie/1/other">Other Movie</a><a href="https://aflaam.com/movie/81/inception">Inception 2010</a>`,
    "https://aflaam.com/search?q=Inception",
    ["Inception"],
    "movie",
  );
  assert.equal(picked, "https://aflaam.com/movie/81/inception");
  assert.equal(
    pickCastleMovieId({ data: { rows: [{ id: 99, title: "Deadpool & Wolverine", year: 2024 }] } }, "Deadpool & Wolverine", 2024),
    "99",
  );
});

test("expandSearchQueries generates base queries for colon subtitles and Roman numerals", () => {
  assert.deepEqual(expandSearchQueries(["Venom: The Last Dance"]), ["Venom: The Last Dance", "Venom"]);
  assert.deepEqual(expandSearchQueries(["Gladiator II"]), ["Gladiator II", "Gladiator"]);
});

test("pickAflaamSearchResult matches cards with rating/quality prefixes (e.g. 6.7 Blu-Ray Venom)", () => {
  const html = `<a href="https://aflaam.com/movie/275/venom">6.7\nBlu-Ray\nVenom</a>`;
  assert.equal(pickAflaamSearchResult(html, "https://aflaam.com/search?q=Venom", ["Venom"], "movie"), "https://aflaam.com/movie/275/venom");
});

test("pickVidlinkPlaybackHeaders strips Referer/Mozilla UA for hakunaymatata direct MP4 CDN", () => {
  const h = pickVidlinkPlaybackHeaders("https://bcdn.hakunaymatata.com/test.mp4?sign=1", false);
  assert.equal(h["User-Agent"], "okhttp/4.9.3");
  assert.equal(h.Referer, undefined);
  assert.equal(h.Origin, undefined);
});
