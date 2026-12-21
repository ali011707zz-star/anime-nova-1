import assert from "node:assert/strict";
import test from "node:test";
import {
  catalogTotalFromEpisodeTitles,
  releasedEpisodeTotal,
} from "./episodeReleaseLogic.mjs";

test("server-corroborated episode shows ahead of the AniList schedule", () => {
  // Rakshasa Street S5 shape: AniList next is ep3 (2 aired) while the
  // server probed ep3 as really released with Arabic subtitles.
  assert.equal(releasedEpisodeTotal({
    status: "RELEASING",
    nextAiringEpisode: 3,
    episodeCatalogTotal: 3,
    listedEpisodes: 30,
  }), 3);
});

test("schedule still floors the list when the catalog lags", () => {
  assert.equal(releasedEpisodeTotal({
    status: "RELEASING",
    nextAiringEpisode: 3,
    episodeCatalogTotal: 0,
    listedEpisodes: 30,
  }), 2);
});

test("not-yet-released shows only corroborated episodes, never the plan", () => {
  assert.equal(releasedEpisodeTotal({
    status: "NOT_YET_RELEASED",
    nextAiringEpisode: 1,
    episodeCatalogTotal: 0,
    listedEpisodes: 30,
  }), 0);
  assert.equal(releasedEpisodeTotal({
    status: "NOT_YET_RELEASED",
    nextAiringEpisode: 1,
    episodeCatalogTotal: 2,
    listedEpisodes: 30,
  }), 2);
});

test("finished series keep their full listed count", () => {
  assert.equal(releasedEpisodeTotal({
    status: "FINISHED",
    nextAiringEpisode: 0,
    episodeCatalogTotal: 0,
    listedEpisodes: 24,
  }), 24);
});

test("catalog total uses released counts while airing, total when finished", () => {
  assert.equal(catalogTotalFromEpisodeTitles("RELEASING", {
    releasedTotal: 3, latestEpisode: 0, anilistAiredEpisode: 2, total: 30,
  }), 3);
  assert.equal(catalogTotalFromEpisodeTitles("NOT_YET_RELEASED", {
    releasedTotal: 0, latestEpisode: 0, anilistAiredEpisode: 0, total: 30,
  }), 0);
  assert.equal(catalogTotalFromEpisodeTitles("FINISHED", {
    releasedTotal: 24, total: 24,
  }), 24);
});
