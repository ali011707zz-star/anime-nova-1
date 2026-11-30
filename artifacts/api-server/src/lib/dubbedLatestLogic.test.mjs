import test from "node:test";
import assert from "node:assert/strict";
import {
  getDubbedSeriesKey,
  dedupeDubbedLatestItems,
  hasPlayableEpisodesPayload,
  extractStardimaV2WatchUrlFromHtml,
} from "./dubbedLatestLogic.mjs";

test("dedupeDubbedLatestItems collapses repeated Mushoku Tensei, Jaadugar, and Delfi entries to 1 per series", () => {
  const input = [
    { id: "dubbed-anime:jaadugar:5", dubbedKind: "dubbed-anime", dubbedSlug: "jaadugar-a-witch-in-mongolia-ar", name: "جادوجار", episode: 5, updatedAt: "2026-11-30T10:00:00Z" },
    { id: "dubbed-anime:jaadugar:4", dubbedKind: "dubbed-anime", dubbedSlug: "jaadugar-a-witch-in-mongolia-ar", name: "جادوجار", episode: 4, updatedAt: "2026-11-29T10:00:00Z" },
    { id: "dubbed-anime:موشوكو-تينسي:63", dubbedKind: "dubbed-anime", dubbedSlug: "موشوكو-تينسي", name: "موشوكو تينسي", episode: 63, updatedAt: "2026-11-30T09:00:00Z" },
    { id: "dubbed-anime:jaadugar:1", dubbedKind: "dubbed-anime", dubbedSlug: "jaadugar-a-witch-in-mongolia-ar", name: "جادوجار", episode: 1, updatedAt: "2026-11-28T10:00:00Z" },
    { id: "dubbed-anime:موشوكو-تينسي:56", dubbedKind: "dubbed-anime", dubbedSlug: "موشوكو-تينسي", name: "موشوكو تينسي", episode: 56, updatedAt: "2026-11-27T09:00:00Z" },
    { id: "sd2:6b086f680e412:1", dubbedKind: "sd2", sd2Slug: "6b086f680e412", name: "دلفي والأصدقاء", episode: 1, updatedAt: "2026-11-30T08:00:00Z" },
    { id: "sd2:6b086f680e412:21", dubbedKind: "sd2", sd2Slug: "6b086f680e412", name: "دلفي والأصدقاء", episode: 21, updatedAt: "2026-11-25T08:00:00Z" },
  ];

  const out = dedupeDubbedLatestItems(input);
  assert.equal(out.length, 3);
  assert.equal(out[0].dubbedSlug, "jaadugar-a-witch-in-mongolia-ar");
  assert.equal(out[0].episode, 5);
  assert.equal(out[1].dubbedSlug, "موشوكو-تينسي");
  assert.equal(out[1].episode, 63);
  assert.equal(out[2].sd2Slug, "6b086f680e412");
  assert.equal(out[2].episode, 21);
  assert.equal(out[2].updatedAt, "2026-11-30T08:00:00Z");
});

test("getDubbedSeriesKey ignores episode number suffixes and diacritics", () => {
  const a = getDubbedSeriesKey({ id: "sd2:abc123:1", dubbedKind: "sd2", sd2Slug: "abc123" });
  const b = getDubbedSeriesKey({ id: "sd2:abc123:45", dubbedKind: "sd2", sd2Slug: "ABC123" });
  assert.equal(a, b);
});

test("hasPlayableEpisodesPayload rejects empty payloads and accepts playable movies/series", () => {
  assert.equal(hasPlayableEpisodesPayload(null), false);
  assert.equal(hasPlayableEpisodesPayload({ seasons: [] }), false);
  assert.equal(hasPlayableEpisodesPayload({ seasons: [{ episodes: [] }] }), false);
  assert.equal(
    hasPlayableEpisodesPayload({
      seasons: [{ episodes: [{ epId: "movie-1", watchUrl: "https://v2.hyperwatching.com/watch/xyz" }] }],
    }),
    true,
  );
});

test("extractStardimaV2WatchUrlFromHtml returns empty for blank iframe and extracts hyperwatching URLs", () => {
  assert.equal(extractStardimaV2WatchUrlFromHtml('<iframe src=""></iframe> "embedUrl": null'), "");
  assert.equal(
    extractStardimaV2WatchUrlFromHtml('<iframe data-src="https://v2.hyperwatching.com/watch/Abc_123-9"></iframe>'),
    "https://v2.hyperwatching.com/watch/Abc_123-9",
  );
  assert.equal(
    extractStardimaV2WatchUrlFromHtml('"embedUrl": "https:\\/\\/v2.hyperwatching.com\\/watch\\/Test99"'),
    "https://v2.hyperwatching.com/watch/Test99",
  );
});
