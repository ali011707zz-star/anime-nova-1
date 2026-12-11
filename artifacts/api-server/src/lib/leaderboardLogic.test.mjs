import test from "node:test";
import assert from "node:assert/strict";
import {
  LEADERBOARD_RANKS,
  MANGA_LEADERBOARD_RANKS,
  computeLeaderboard,
  computeMangaLeaderboard,
  getRankForEpisodes,
  getRankForChapters,
  buildSelfRankPayload,
} from "./leaderboardLogic.mjs";

test("counts episodes across ALL video sections (anime, dubbed, aw-dubbed, stardima, animation) and seasons", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const users = [
    { id: "u1", display_name: "Ali", username: "ali", profile_image_url: null, avatar_color: 1 },
    { id: "u2", display_name: "Sara", username: "sara", profile_image_url: null, avatar_color: 2 },
  ];
  const historyRows = [
    { user_id: "u1", anime_id: 21, season_number: 1, episode_number: 1, anime_type: "anime", watched_at: new Date(now - 3600_000).toISOString() },
    { user_id: "u1", anime_id: 2000001, season_number: 1, episode_number: 1, anime_type: "dubbed", watched_at: new Date(now - 3500_000).toISOString() },
    { user_id: "u1", anime_id: 2000001, season_number: 2, episode_number: 1, anime_type: "dubbed", watched_at: new Date(now - 3400_000).toISOString() },
    { user_id: "u1", anime_id: 3000001, season_number: 1, episode_number: 4, anime_type: "aw-dubbed", watched_at: new Date(now - 3300_000).toISOString() },
    { user_id: "u1", anime_id: 4000001, season_number: 1, episode_number: 2, anime_type: "stardima", watched_at: new Date(now - 3200_000).toISOString() },
    { user_id: "u1", anime_id: 5000001, season_number: 1, episode_number: 1, anime_type: "animation", watched_at: new Date(now - 3100_000).toISOString() },
    { user_id: "u1", anime_id: 21, season_number: 1, episode_number: 1, anime_type: "anime", watched_at: new Date(now - 3000_000).toISOString() },
    { user_id: "u1", anime_id: 999999, season_number: 1, episode_number: 1, anime_type: "manga", watched_at: new Date(now - 2900_000).toISOString() },
    { user_id: "u2", anime_id: 100, season_number: 1, episode_number: 1, anime_type: "anime", watched_at: new Date(now - 20 * 86400_000).toISOString() },
    { user_id: "u2", anime_id: 100, season_number: 1, episode_number: 2, anime_type: "anime", watched_at: new Date(now - 1000_000).toISOString() },
  ];

  const res = computeLeaderboard({ historyRows, users, nowMs: now });
  assert.equal(res.allTime.entries.length, 2);
  assert.equal(res.allTime.entries[0].userId, "u1");
  assert.equal(res.allTime.entries[0].episodesCount, 6);
  assert.equal(res.allTime.entries[1].episodesCount, 2);
  assert.equal(res.weekly.entries[0].episodesCount, 6);
  assert.equal(res.weekly.entries[1].episodesCount, 1);
});

test("computes manga & manhwa leaderboard (all-time, weekly, dedup, reader ranks)", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const users = [
    { id: "u1", display_name: "Luffy", username: "luffy", profile_image_url: null, avatar_color: 0 },
    { id: "u2", display_name: "Sung", username: "sung", profile_image_url: null, avatar_color: 3 },
  ];
  const u1Chapters = {};
  for (let i = 1; i <= 20; i++) {
    u1Chapters[`solo-leveling:ch-${i}`] = i <= 5 ? now - 15 * 86400_000 : now - i * 60_000;
  }
  const u2Chapters = {
    "one-piece:1100": now - 60_000,
    "one-piece:1101": now - 120_000,
  };
  const mangaConfigRows = [
    { key: "user_manga_reads:u1", value: JSON.stringify({ chapters: u1Chapters }) },
    { key: "user_manga_reads:u2", value: JSON.stringify({ chapters: u2Chapters }) },
  ];

  const res = computeMangaLeaderboard({ mangaConfigRows, users, nowMs: now });
  assert.equal(res.allTime.entries.length, 2);
  assert.equal(res.allTime.entries[0].userId, "u1");
  assert.equal(res.allTime.entries[0].episodesCount, 20);
  assert.equal(res.allTime.entries[0].rankId, "m_active");
  assert.equal(res.weekly.entries[0].episodesCount, 15);
  assert.equal(res.weekly.entries[1].episodesCount, 2);

  const self = buildSelfRankPayload({
    userId: "u1",
    userRecord: users[0],
    rankedBundle: res.allTime,
    allTimeBundle: res.allTime,
    ranksList: MANGA_LEADERBOARD_RANKS,
  });
  assert.equal(self.position, 1);
  assert.equal(self.episodesCount, 20);
  assert.equal(self.nextRank.id, "m_fan");
  assert.equal(self.remainingToNext, 40);
});

test("rank helpers expose shortTitle for podium cards", () => {
  assert.ok(LEADERBOARD_RANKS.every((r) => typeof r.shortTitle === "string" && r.shortTitle.length > 0));
  assert.ok(MANGA_LEADERBOARD_RANKS.every((r) => typeof r.shortTitle === "string" && r.shortTitle.length > 0));
  assert.equal(getRankForEpisodes(200).id, "pro");
  assert.equal(getRankForChapters(150).id, "m_manhwa");
});

test("film scope ranks use FILM_LEADERBOARD_RANKS titles", async () => {
  const { FILM_LEADERBOARD_RANKS, getRankForCount } = await import("./leaderboardLogic.mjs");
  const now = Date.parse("2026-12-02T12:00:00Z");
  const users = [{ id: "f1", display_name: "Film Fan", username: "ff", profile_image_url: null, avatar_color: 0 }];
  const historyRows = Array.from({ length: 30 }, (_, i) => ({
    user_id: "f1",
    anime_id: 7000000 + i,
    season_number: 1,
    episode_number: 1,
    anime_type: "film:movie%3A1",
    watched_at: new Date(now - i * 3600_000).toISOString(),
  }));
  const res = computeLeaderboard({ historyRows, users, nowMs: now, ranksList: FILM_LEADERBOARD_RANKS });
  assert.equal(res.allTime.entries[0].episodesCount, 30);
  assert.equal(res.allTime.entries[0].rankTitle, "متابع نشط");
  assert.equal(getRankForCount(600, FILM_LEADERBOARD_RANKS).title, "مخضرم الشاشة");
});
