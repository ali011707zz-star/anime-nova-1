import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCanonicalMedia,
  externalMappingCacheTtlMs,
  parseKitsuMappings,
  selectCanonicalByTitle,
  verifyMappedCandidate,
} from "./externalAnimeMappingLogic.mjs";

test("parses Kitsu mappings for AniList and MAL", () => {
  const payload = {
    data: { id: "44218", type: "anime" },
    included: [
      { id: "1", type: "mappings", attributes: { externalSite: "anilist/anime", externalId: "130512" } },
      { id: "2", type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "48583" } },
      { id: "3", type: "mappings", attributes: { externalSite: "thetvdb/series", externalId: "999" } },
      { id: "4", type: "categories", attributes: { externalSite: "anilist/anime", externalId: "1" } },
    ],
  };
  assert.deepEqual(parseKitsuMappings(payload), { anilistId: 130512, malId: 48583 });
  assert.deepEqual(parseKitsuMappings(null), { anilistId: 0, malId: 0 });
  assert.deepEqual(parseKitsuMappings({ included: [] }), { anilistId: 0, malId: 0 });
});

test("Mazica Party: exact title + year/format resolves the AniList entry", () => {
  const external = {
    id: 44218,
    idSource: "kitsu",
    title: { romaji: "Mazica Party", english: "Mazica Party", native: "マジカパーティー" },
    format: "TV",
    startDate: { year: 2021 },
    episodes: 17,
  };
  const candidates = [
    { id: 999, title: { romaji: "Mazica Party Special" }, format: "SPECIAL", seasonYear: 2021, episodes: 1 },
    { id: 130512, title: { romaji: "Mazica Party", native: "マジカパーティー" }, format: "TV", seasonYear: 2021, episodes: 17 },
  ];
  assert.equal(selectCanonicalByTitle(external, candidates)?.id, 130512);
});

test("same-title collision: year separates Hunter x Hunter 1999 from 2011", () => {
  const candidates = [
    { id: 11061, title: { romaji: "Hunter x Hunter (2011)", english: "Hunter x Hunter" }, format: "TV", seasonYear: 2011, episodes: 148 },
    { id: 136, title: { romaji: "Hunter x Hunter", english: "Hunter x Hunter" }, format: "TV", seasonYear: 1999, episodes: 62 },
  ];
  const external1999 = {
    title: { romaji: "Hunter x Hunter", english: "Hunter x Hunter" },
    format: "TV",
    startDate: { year: 1999 },
    episodes: 62,
  };
  assert.equal(selectCanonicalByTitle(external1999, candidates)?.id, 136);

  const external2011 = { ...external1999, startDate: { year: 2011 }, episodes: 148 };
  assert.equal(selectCanonicalByTitle(external2011, candidates)?.id, 11061);
});

test("ambiguous exact matches without year/episode tiebreak resolve to null", () => {
  const external = { title: { romaji: "Hunter x Hunter" }, format: "TV" };
  const candidates = [
    { id: 136, title: { romaji: "Hunter x Hunter" }, format: "TV", seasonYear: 1999, episodes: 62 },
    { id: 11061, title: { romaji: "Hunter x Hunter" }, format: "TV", seasonYear: 2011, episodes: 148 },
  ];
  assert.equal(selectCanonicalByTitle(external, candidates), null);
});

test("episode count breaks a tie when the year is unknown", () => {
  const external = { title: { romaji: "Hunter x Hunter" }, format: "TV", episodes: 62 };
  const candidates = [
    { id: 136, title: { romaji: "Hunter x Hunter" }, format: "TV", seasonYear: 1999, episodes: 62 },
    { id: 11061, title: { romaji: "Hunter x Hunter" }, format: "TV", seasonYear: 2011, episodes: 148 },
  ];
  assert.equal(selectCanonicalByTitle(external, candidates)?.id, 136);
});

test("format mismatch and non-exact titles never match", () => {
  const external = {
    title: { romaji: "Some Movie" },
    format: "movie",
    startDate: { year: 2020 },
  };
  const candidates = [
    { id: 1, title: { romaji: "Some Movie" }, format: "TV", seasonYear: 2020 },
    { id: 2, title: { romaji: "Some Movie 2" }, format: "MOVIE", seasonYear: 2020 },
  ];
  assert.equal(selectCanonicalByTitle(external, candidates), null);
});

test("synonyms participate in exact matching on both sides", () => {
  const external = {
    title: { romaji: "Mazica Party" },
    synonyms: ["マジカパーティー"],
    format: "TV",
    startDate: { year: 2021 },
  };
  const candidates = [
    { id: 130512, title: { romaji: "Majika Party" }, synonyms: ["Mazica Party"], format: "TV", seasonYear: 2021 },
  ];
  assert.equal(selectCanonicalByTitle(external, candidates)?.id, 130512);
});

test("mapped candidates must carry the mapped ID", () => {
  assert.equal(verifyMappedCandidate({ id: 130512, idMal: 48583 }, { anilistId: 130512 }), true);
  assert.equal(verifyMappedCandidate({ id: 44218, idMal: 48583 }, { anilistId: 130512 }), false);
  assert.equal(verifyMappedCandidate({ id: 130512, idMal: 48583 }, { malId: 48583 }), true);
  assert.equal(verifyMappedCandidate({ id: 130512, idMal: null }, { malId: 48583 }), false);
  assert.equal(verifyMappedCandidate(null, { malId: 48583 }), false);
  assert.equal(verifyMappedCandidate({ id: 130512 }, {}), false);
});

test("canonical media carries full client fields and no idSource", () => {
  const media = buildCanonicalMedia(
    {
      id: 130512,
      idMal: 48583,
      title: { romaji: "Mazica Party", english: null, native: "マジカパーティー" },
      coverImage: { large: "https://img/large.jpg" },
      episodes: 17,
      status: "FINISHED",
      format: "TV",
      seasonYear: 2021,
      startDate: { year: 2021, month: 4, day: 4 },
      genres: ["Action"],
      averageScore: 65,
      countryOfOrigin: "JP",
    },
    "kitsu",
    44218,
  );
  assert.equal(media.id, 130512);
  assert.equal(media.idMal, 48583);
  assert.equal(media.idSource, null);
  assert.equal(media.externalId, 44218);
  assert.equal(media.externalSource, "kitsu");
  assert.equal(media.coverImage.extraLarge, "https://img/large.jpg");
  assert.deepEqual(media.synonyms, []);
  assert.deepEqual(media.relations, { edges: [] });
  assert.equal(media.nextAiringEpisode, null);
  assert.equal(media.isAdult, false);
  assert.equal(buildCanonicalMedia({ id: 0 }, "mal", 1), null);
});

test("success mappings cache long, failures cache short", () => {
  assert.ok(externalMappingCacheTtlMs(true) >= 7 * 24 * 60 * 60_000);
  assert.ok(externalMappingCacheTtlMs(false) <= 10 * 60_000);
});
