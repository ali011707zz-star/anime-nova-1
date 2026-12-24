import assert from "node:assert/strict";
import test from "node:test";
import {
  EPISODE_TITLES_FULL_TTL_MS,
  EPISODE_TITLES_ONGOING_TTL_MS,
  EPISODE_TITLES_SHORT_TTL_MS,
  episodeTitlesCacheTtlMs,
  isIncompleteEpisodeTitlesPayload,
  mergeEpisodeTitlesPayload,
} from "./episodeTitlesLogic.mjs";

const rows = (...eps) => eps.map((episode) => ({ episode, mal_id: episode, title: `Ep ${episode}` }));

test("empty payloads are never cached", () => {
  assert.equal(episodeTitlesCacheTtlMs({ episodes: [], total: 0, releasedTotal: 0 }), 0);
  assert.equal(episodeTitlesCacheTtlMs(null), 0);
});

test("incomplete payloads get a short TTL, not ten minutes", () => {
  // Rows missing despite a known total.
  assert.equal(
    episodeTitlesCacheTtlMs({ episodes: [], total: 12, releasedTotal: 3, anilistAiredEpisode: 3 }),
    EPISODE_TITLES_SHORT_TTL_MS,
  );
  // Released count behind the AniList signal.
  assert.equal(
    episodeTitlesCacheTtlMs({ episodes: rows(1, 2), total: 12, releasedTotal: 2, anilistAiredEpisode: 3 }),
    EPISODE_TITLES_SHORT_TTL_MS,
  );
  // Released episode 3 missing from the page rows.
  assert.equal(
    episodeTitlesCacheTtlMs({ episodes: rows(1, 2), total: 12, releasedTotal: 3, anilistAiredEpisode: 3 }),
    EPISODE_TITLES_SHORT_TTL_MS,
  );
  assert.ok(EPISODE_TITLES_SHORT_TTL_MS < 2 * 60_000);
});

test("still-airing shows refresh sooner than finished ones", () => {
  assert.equal(
    episodeTitlesCacheTtlMs({ episodes: rows(1, 2, 3), total: 12, releasedTotal: 3, anilistAiredEpisode: 3 }),
    EPISODE_TITLES_ONGOING_TTL_MS,
  );
  assert.equal(
    episodeTitlesCacheTtlMs({ episodes: rows(1, 2, 3), total: 3, releasedTotal: 3, anilistAiredEpisode: 3 }),
    EPISODE_TITLES_FULL_TTL_MS,
  );
});

test("monotonic merge never moves counts backwards (Rakshasa 3 -> 2)", () => {
  const previous = {
    episodes: rows(1, 2, 3),
    total: 12,
    releasedTotal: 3,
    latestEpisode: 3,
    anilistAiredEpisode: 3,
    page: 1,
  };
  const freshShort = {
    episodes: rows(1, 2),
    total: 12,
    releasedTotal: 2,
    latestEpisode: 0,
    anilistAiredEpisode: 2,
    page: 1,
  };
  const merged = mergeEpisodeTitlesPayload(previous, freshShort, { page: 1, previousAgeMs: 60_000 });
  assert.equal(merged.releasedTotal, 3);
  assert.equal(merged.total, 12);
  assert.equal(merged.latestEpisode, 3);
  assert.equal(merged.anilistAiredEpisode, 3);
  assert.deepEqual(merged.episodes.map((e) => e.episode), [1, 2, 3]);
});

test("fresh rows win per episode and new counts move up", () => {
  const previous = {
    episodes: [{ episode: 1, title: "old" }, { episode: 2, title: "old2" }],
    total: 12, releasedTotal: 2, latestEpisode: 2, anilistAiredEpisode: 2, page: 1,
  };
  const fresh = {
    episodes: [{ episode: 1, title: "new" }, { episode: 2, title: "new2" }, { episode: 3, title: "new3" }],
    total: 12, releasedTotal: 3, latestEpisode: 3, anilistAiredEpisode: 3, page: 1,
  };
  const merged = mergeEpisodeTitlesPayload(previous, fresh, { page: 1, previousAgeMs: 1000 });
  assert.equal(merged.releasedTotal, 3);
  assert.deepEqual(merged.episodes.map((e) => e.title), ["new", "new2", "new3"]);
});

test("empty fresh payload falls back to the previous entry", () => {
  const previous = {
    episodes: rows(1, 2, 3), total: 12, releasedTotal: 3,
    latestEpisode: 3, anilistAiredEpisode: 3, page: 1,
  };
  const merged = mergeEpisodeTitlesPayload(
    previous,
    { episodes: [], total: 0, releasedTotal: 0, page: 1 },
    { page: 1, previousAgeMs: 1000 },
  );
  assert.equal(merged.releasedTotal, 3);
  assert.equal(merged.episodes.length, 3);
  assert.equal(mergeEpisodeTitlesPayload(null, null, { page: 1 }), null);
});

test("a stale previous entry beyond the merge window no longer floors counts", () => {
  const previous = {
    episodes: rows(1, 2, 3), total: 24, releasedTotal: 3,
    latestEpisode: 3, anilistAiredEpisode: 3, page: 1,
  };
  const fresh = {
    episodes: rows(1, 2, 3), total: 12, releasedTotal: 3,
    latestEpisode: 3, anilistAiredEpisode: 3, page: 1,
  };
  const merged = mergeEpisodeTitlesPayload(previous, fresh, {
    page: 1,
    previousAgeMs: 7 * 60 * 60_000,
  });
  assert.equal(merged.total, 12);
});

test("page 2 rows are unioned within the page range only", () => {
  const previous = {
    episodes: rows(101, 102, 103), total: 150, releasedTotal: 103,
    latestEpisode: 103, anilistAiredEpisode: 103, page: 2,
  };
  const fresh = {
    episodes: rows(101, 102), total: 150, releasedTotal: 102,
    latestEpisode: 102, anilistAiredEpisode: 102, page: 2,
  };
  const merged = mergeEpisodeTitlesPayload(previous, fresh, { page: 2, previousAgeMs: 1000 });
  assert.equal(merged.releasedTotal, 103);
  assert.deepEqual(merged.episodes.map((e) => e.episode), [101, 102, 103]);
  assert.equal(isIncompleteEpisodeTitlesPayload(fresh, 2), false);
});
