import assert from "node:assert/strict";
import test from "node:test";
import {
  catalogTotalFromEpisodeTitles,
  episodeCatalogFloorTotal,
  episodePageRetryDelayForResult,
  episodePageRetryDelayMs,
  isEpisodePageResultAcceptable,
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

test("schedule floor ignores the catalog probe", () => {
  assert.equal(episodeCatalogFloorTotal({
    status: "RELEASING", nextAiringEpisode: 3, listedEpisodes: 30,
  }), 2);
  assert.equal(episodeCatalogFloorTotal({
    status: "FINISHED", nextAiringEpisode: 0, listedEpisodes: 51,
  }), 51);
  assert.equal(episodeCatalogFloorTotal({
    status: "NOT_YET_RELEASED", nextAiringEpisode: 1, listedEpisodes: 30,
  }), 0);
});

test("empty or missing page 1 is not acceptable and retries bounded", () => {
  const base = { page: 1, status: "RELEASING", floorTotal: 2 };
  assert.equal(isEpisodePageResultAcceptable({ ...base, payload: null }), false);
  assert.equal(isEpisodePageResultAcceptable({
    ...base, payload: { episodes: [], releasedTotal: 0 },
  }), false);
  assert.equal(episodePageRetryDelayForResult({ ...base, attempt: 0, payload: null }), 1500);
  assert.equal(episodePageRetryDelayForResult({
    ...base, attempt: 1, payload: { episodes: [], releasedTotal: 0 },
  }), 4000);
  // Attempts exhausted: no further retry, never an endless loop.
  assert.equal(episodePageRetryDelayForResult({ ...base, attempt: 2, payload: null }), null);
  assert.equal(episodePageRetryDelayMs(3), null);
});

test("page 1 catalog below the schedule floor retries, at/above floor accepts", () => {
  const base = { page: 1, status: "RELEASING", floorTotal: 2 };
  const short = { episodes: [{ episode: 1 }], releasedTotal: 1, anilistAiredEpisode: 1 };
  assert.equal(isEpisodePageResultAcceptable({ ...base, payload: short }), false);
  assert.equal(episodePageRetryDelayForResult({ ...base, attempt: 0, payload: short }), 1500);

  const atFloor = {
    episodes: [{ episode: 1 }, { episode: 2 }],
    releasedTotal: 2, anilistAiredEpisode: 2,
  };
  assert.equal(isEpisodePageResultAcceptable({ ...base, payload: atFloor }), true);
  assert.equal(episodePageRetryDelayForResult({ ...base, attempt: 0, payload: atFloor }), null);

  const ahead = { episodes: [{ episode: 3 }], releasedTotal: 3, anilistAiredEpisode: 2 };
  assert.equal(isEpisodePageResultAcceptable({ ...base, payload: ahead }), true);
});

test("finished page 1 below the listed total retries", () => {
  const base = { page: 1, status: "FINISHED", floorTotal: 51 };
  assert.equal(episodePageRetryDelayForResult({
    ...base, attempt: 0, payload: { episodes: [{ episode: 1 }], total: 12 },
  }), 1500);
  assert.equal(episodePageRetryDelayForResult({
    ...base, attempt: 0, payload: { episodes: [{ episode: 1 }], total: 51 },
  }), null);
});

test("later pages never retry, even when empty (end of catalog)", () => {
  assert.equal(isEpisodePageResultAcceptable({
    page: 2, payload: { episodes: [] }, status: "FINISHED", floorTotal: 51,
  }), true);
  assert.equal(episodePageRetryDelayForResult({
    page: 2, attempt: 0, payload: null, status: "FINISHED", floorTotal: 51,
  }), null);
});

test("page 1 with no schedule floor accepts any non-empty page", () => {
  assert.equal(isEpisodePageResultAcceptable({
    page: 1,
    payload: { episodes: [{ episode: 1 }], releasedTotal: 1 },
    status: "NOT_YET_RELEASED",
    floorTotal: 0,
  }), true);
});
