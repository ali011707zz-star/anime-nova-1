import test from "node:test";
import assert from "node:assert/strict";
import {
  computeLeaderboard,
  getRankForEpisodes,
  isGenuineWatchRow,
  buildSelfRankPayload,
  MAX_UNIQUE_EPS_PER_HOUR,
} from "./leaderboardLogic.mjs";

test("getRankForEpisodes maps tiers and next rank progress accurately", () => {
  const novice = getRankForEpisodes(5);
  assert.equal(novice.id, "novice");
  assert.equal(novice.remainingToNext, 15);
  assert.equal(novice.nextRank.id, "active");

  const king = getRankForEpisodes(1200);
  assert.equal(king.id, "king");
  assert.equal(king.nextRank.id, "legend");
  assert.equal(king.remainingToNext, 1300);

  const legend = getRankForEpisodes(3200);
  assert.equal(legend.id, "legend");
  assert.equal(legend.nextRank, null);
  assert.equal(legend.progress, 1);
});

test("isGenuineWatchRow rejects quick-skipped episodes while keeping real & legacy rows", () => {
  const skippedCover = "https://img/a.jpg#__nova_meta__=" + encodeURIComponent(JSON.stringify({ position: 15, duration: 1400 }));
  assert.equal(isGenuineWatchRow({ user_id: "u1", anime_id: 1, episode_number: 1, anime_cover: skippedCover }), false);

  const watchedCover = "https://img/a.jpg#__nova_meta__=" + encodeURIComponent(JSON.stringify({ position: 600, duration: 1400 }));
  assert.equal(isGenuineWatchRow({ user_id: "u1", anime_id: 1, episode_number: 1, anime_cover: watchedCover }), true);

  // Legacy row without duration metadata stays valid
  assert.equal(isGenuineWatchRow({ user_id: "u1", anime_id: 1, episode_number: 2, anime_cover: "https://img/a.jpg" }), true);
});

test("computeLeaderboard deduplicates, splits weekly vs all-time, respects privacy & burst anti-cheat", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const recent = "2026-12-01T10:00:00Z";
  const old = "2026-10-01T10:00:00Z";

  const users = [
    { id: "u1", display_name: "Ali", username: "ali", avatar_color: 1 },
    { id: "u2", display_name: "Sara", username: "sara", avatar_color: 2 },
    { id: "u3", display_name: "PrivateUser", username: "priv", avatar_color: 3 },
  ];

  const historyRows = [
    // Ali: 2 old + 1 recent (plus duplicate of ep 1)
    { user_id: "u1", anime_id: 10, season_number: 1, episode_number: 1, watched_at: old },
    { user_id: "u1", anime_id: 10, season_number: 1, episode_number: 1, watched_at: recent }, // duplicate
    { user_id: "u1", anime_id: 10, season_number: 1, episode_number: 2, watched_at: old },
    { user_id: "u1", anime_id: 10, season_number: 1, episode_number: 3, watched_at: recent },
    // Sara: 2 recent
    { user_id: "u2", anime_id: 20, season_number: 1, episode_number: 1, watched_at: recent },
    { user_id: "u2", anime_id: 20, season_number: 1, episode_number: 2, watched_at: recent },
    // PrivateUser: should be excluded
    { user_id: "u3", anime_id: 30, season_number: 1, episode_number: 1, watched_at: recent },
  ];

  const result = computeLeaderboard({
    historyRows,
    users,
    hiddenUserIds: new Set(["u3"]),
    nowMs: now,
    limit: 50,
  });

  assert.equal(result.allTime.entries.length, 2);
  assert.equal(result.allTime.entries[0].userId, "u1");
  assert.equal(result.allTime.entries[0].episodesCount, 3);
  assert.equal(result.weekly.entries[0].userId, "u2");
  assert.equal(result.weekly.entries[0].episodesCount, 2);

  const self = buildSelfRankPayload({
    userId: "u2",
    userRecord: users[1],
    rankedBundle: result.allTime,
    allTimeBundle: result.allTime,
  });
  assert.equal(self.position, 2);
  assert.equal(self.allTimeEpisodes, 2);
  assert.equal(self.remainingToNext, 18);

  // Burst anti-cheat caps single-hour spam
  const spamRows = Array.from({ length: MAX_UNIQUE_EPS_PER_HOUR + 40 }, (_, i) => ({
    user_id: "u1",
    anime_id: 99,
    season_number: 1,
    episode_number: i + 1,
    watched_at: recent,
  }));
  const capped = computeLeaderboard({ historyRows: spamRows, users, nowMs: now });
  assert.equal(capped.allTime.entries[0].episodesCount, MAX_UNIQUE_EPS_PER_HOUR);
});
