import test from "node:test";
import assert from "node:assert/strict";
import {
  buildWatchAndReadOrder,
  resolveMangaChapterBridge,
  buildSpoilerFreeRecap,
  sanitizeCustomListInput,
  normalizeCustomListItem,
} from "./animeDiscoveryLogic.mjs";

test("buildWatchAndReadOrder builds chronological PREQUEL->SEQUEL timeline + Read Order", () => {
  const nodes = new Map([
    [1, { id: 1, type: "ANIME", format: "TV", seasonYear: 2021, title: { romaji: "S1" }, relations: { edges: [{ relationType: "SEQUEL", node: { id: 2, type: "ANIME" } }, { relationType: "ADAPTATION", node: { id: 90, type: "MANGA" } }] } }],
    [2, { id: 2, type: "ANIME", format: "TV", seasonYear: 2023, title: { romaji: "S2" }, relations: { edges: [{ relationType: "PREQUEL", node: { id: 1, type: "ANIME" } }, { relationType: "SEQUEL", node: { id: 3, type: "ANIME" } }] } }],
    [3, { id: 3, type: "ANIME", format: "MOVIE", seasonYear: 2025, title: { romaji: "Movie" }, relations: { edges: [{ relationType: "PREQUEL", node: { id: 2, type: "ANIME" } }] } }],
    [90, { id: 90, type: "MANGA", format: "MANGA", countryOfOrigin: "KR", startDate: { year: 2018 }, title: { english: "Great Manhwa" } }],
  ]);

  const res = buildWatchAndReadOrder(2, nodes);
  assert.equal(res.curated, false);
  assert.deepEqual(res.steps.map((s) => s.id), [1, 2, 3]);
  assert.equal(res.steps[1].isCurrent, true);
  assert.equal(res.readOrder.length, 1);
  assert.equal(res.readOrder[0].formatAr, "مانهوا");
});

test("buildWatchAndReadOrder applies curated override for Fate / JJK / AoT", () => {
  const nodes = new Map([
    [113415, { id: 113415, type: "ANIME", format: "TV", seasonYear: 2020, title: { english: "Jujutsu Kaisen" } }],
    [131573, { id: 131573, type: "ANIME", format: "MOVIE", seasonYear: 2021, title: { english: "Jujutsu Kaisen 0" } }],
    [145064, { id: 145064, type: "ANIME", format: "TV", seasonYear: 2023, title: { english: "Jujutsu Kaisen Season 2" } }],
  ]);
  const res = buildWatchAndReadOrder(145064, nodes);
  assert.equal(res.curated, true);
  assert.deepEqual(res.steps.map((s) => s.id), [113415, 131573, 145064]);
  assert.equal(res.steps[2].isCurrent, true);
});

test("resolveMangaChapterBridge returns exact chapter at season end and matches catalog", () => {
  const catalog = [
    { id: "solo-leveling", title: "Solo Leveling", titleAr: "سولو ليفلينج", type: "manhwa", cover: "https://cdn.example/sl.jpg" },
  ];
  const endRes = resolveMangaChapterBridge({
    animeId: 151807,
    episode: 12,
    totalEpisodes: 12,
    animeTitles: ["Solo Leveling"],
    catalogItems: catalog,
  });
  assert.equal(endRes.found, true);
  assert.equal(endRes.exact, true);
  assert.equal(endRes.targetChapter, 46);
  assert.equal(endRes.manga.id, "solo-leveling");

  const midRes = resolveMangaChapterBridge({
    animeId: 151807,
    episode: 6,
    totalEpisodes: 12,
    animeTitles: ["Solo Leveling"],
    catalogItems: catalog,
  });
  assert.equal(midRes.found, true);
  assert.equal(midRes.exact, false);
  assert.ok(midRes.targetChapter > 1 && midRes.targetChapter < 46);
});

test("buildSpoilerFreeRecap includes only prequels and extracts main characters cleanly", () => {
  const recap = buildSpoilerFreeRecap([
    {
      id: 101,
      title: { romaji: "S1" },
      descriptionAr: "<p>ملخص الموسم الأول</p>",
      seasonYear: 2020,
      episodes: 12,
      characters: {
        edges: [
          { role: "MAIN", node: { id: 1, name: { full: "Sung Jinwoo" }, image: { large: "https://a/1.jpg" } } },
          { role: "SUPPORTING", node: { id: 2, name: { full: "Side" }, image: { large: "https://a/2.jpg" } } },
        ],
      },
    },
  ]);
  assert.equal(recap.hasRecap, true);
  assert.equal(recap.seasons.length, 1);
  assert.equal(recap.seasons[0].synopsisAr, "ملخص الموسم الأول");
  assert.equal(recap.characters.length, 1);
  assert.equal(recap.characters[0].name, "Sung Jinwoo");
});

test("sanitizeCustomListInput & normalizeCustomListItem enforce bounds and clean text", () => {
  assert.equal(sanitizeCustomListInput({ name: "   " }).ok, false);
  const okList = sanitizeCustomListInput({ name: "<b>أفضل أنميات 2026</b>", icon: "flame-outline", color: "#EC4899" });
  assert.equal(okList.ok, true);
  assert.equal(okList.icon, "flame-outline");
  assert.equal(okList.color, "#EC4899");
  assert.equal(okList.name.includes("<"), false);

  const okItem = normalizeCustomListItem({ itemId: "151807", title: "Solo Leveling", mediaType: "anime", score: 8.6 });
  assert.equal(okItem.ok, true);
  assert.equal(okItem.item.mediaType, "anime");
});

test("normalizeCustomListItem accepts film media types and safe film routes", () => {
  const ok = normalizeCustomListItem({
    itemId: "42",
    title: "Film A",
    mediaType: "movie",
    route: "/film/42?type=movie",
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.item.mediaType, "movie");
  assert.equal(ok.item.route, "/film/42?type=movie");
  const bad = normalizeCustomListItem({
    itemId: "43",
    title: "Drama B",
    mediaType: "drama",
    route: "https://evil.example/x",
  });
  assert.equal(bad.item.mediaType, "drama");
  assert.equal(bad.item.route, undefined);
});
