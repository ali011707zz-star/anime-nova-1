import test from "node:test";
import assert from "node:assert/strict";
import { extractExplicitMangaChapters, formatMangaChapterLabel } from "./episodeMangaChaptersLogic.mjs";

test("extracts the 3-gatsu no Lion episode 21 chapters from English and Arabic titles", () => {
  assert.deepEqual(
    extractExplicitMangaChapters("Chapter 43 When the Cherry Blossoms Bloom / Chapter 44 Small Murmur"),
    [43, 44],
  );
  assert.deepEqual(
    extractExplicitMangaChapters("الفصل: 43 عندما تتفتح أزهار الكرز / الفصل:44 همس خفيف"),
    [43, 44],
  );
  assert.equal(formatMangaChapterLabel([43, 44]), "الفصول 43–44");
});

test("extracts ranges and Arabic-Indic digits without inventing mappings", () => {
  assert.deepEqual(extractExplicitMangaChapters("Chapters 10-12"), [10, 11, 12]);
  assert.deepEqual(extractExplicitMangaChapters("الفصول ٤٣–٤٥"), [43, 44, 45]);
  assert.deepEqual(extractExplicitMangaChapters("The Cherry Blossoms Bloom"), []);
  assert.deepEqual(extractExplicitMangaChapters("Episode 21"), []);
  assert.deepEqual(extractExplicitMangaChapters("Chapter 43.5 Side Story"), []);
});

test("formats single and non-contiguous chapters", () => {
  assert.equal(formatMangaChapterLabel([45]), "الفصل 45");
  assert.equal(formatMangaChapterLabel([39, 40, 42]), "الفصول 39–40، 42");
  assert.equal(formatMangaChapterLabel([]), "");
});

import { arcChapterRangeForEpisode, formatMangaArcChapterLabel } from "./episodeMangaChaptersLogic.mjs";

test("arc chapter range is cumulative and labelled as an arc, not exact chapters", () => {
  const arcs = [[1, 3, 1, 7], [4, 8, 8, 21], [62, 63, 101, 105]];
  assert.deepEqual(arcChapterRangeForEpisode(arcs, 1), [1, 7]);
  assert.deepEqual(arcChapterRangeForEpisode(arcs, 8), [8, 21]);
  assert.equal(arcChapterRangeForEpisode(arcs, 54), null); // filler gap stays hidden
  assert.equal(formatMangaArcChapterLabel([8, 21]), "أرك الفصول 8–21");
  assert.equal(formatMangaArcChapterLabel([45, 45]), "أرك الفصل 45");
  assert.equal(formatMangaArcChapterLabel(null), "");
});
