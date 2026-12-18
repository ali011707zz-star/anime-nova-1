import test from "node:test";
import assert from "node:assert/strict";
import {
  findExactSeasonEpisode,
  normalizeSourceSeason,
  onlyExactSeasonEpisodes,
  pickStrictSeasonEpisodes,
} from "./filmSeasonLogic.mjs";

const eps = [
  { seasonNumber: 4, episodeNumber: 2 },
  { seasonNumber: 4, episodeNumber: 1 },
  { seasonNumber: 3, episodeNumber: 1 },
];

test("explicit missing season returns no episodes, never another season", () => {
  assert.deepEqual(pickStrictSeasonEpisodes(eps, 1), []);
  assert.deepEqual(pickStrictSeasonEpisodes(eps, 2), []);
  assert.deepEqual(pickStrictSeasonEpisodes(eps, 3), [{ seasonNumber: 3, episodeNumber: 1 }]);
  assert.deepEqual(pickStrictSeasonEpisodes(eps, 4).map((e) => e.episodeNumber), [1, 2]);
});

test("detail default picks first available season only", () => {
  assert.deepEqual(pickStrictSeasonEpisodes(eps).map((e) => e.seasonNumber), [3]);
});

test("episode lookup requires season and episode", () => {
  assert.equal(findExactSeasonEpisode(eps, 1, 1), undefined);
  assert.deepEqual(findExactSeasonEpisode(eps, 4, 1), { seasonNumber: 4, episodeNumber: 1 });
  assert.deepEqual(onlyExactSeasonEpisodes(eps, 1), []);
});

test("Laroza Voice Kids 7 is the real season 4, other seasons untouched", () => {
  assert.equal(normalizeSourceSeason("برنامج ذا فويس كيدز The Voice Kids 7 الحلقة 1", 7), 4);
  assert.equal(normalizeSourceSeason("The Voice Kids", 3), 3);
  assert.equal(normalizeSourceSeason("The Voice", 7), 7);
});
