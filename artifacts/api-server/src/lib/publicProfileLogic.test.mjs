import test from "node:test";
import assert from "node:assert/strict";
import {
  NOVA_META_DELIMITER,
  buildPublicProfilePayload,
  computeSharedFavorites,
  computeServerProfileStats,
  decomposeWatchMinutes,
  mergePublicPrefs,
  sanitizePublicPrefs,
} from "./publicProfileLogic.mjs";

test("sanitizePublicPrefs enforces max 5 works and characters and strips unsafe urls", () => {
  const works = Array.from({ length: 8 }, (_, i) => ({
    id: String(i + 1),
    mediaType: i % 2 === 0 ? "anime" : "manga",
    title: `Work ${i + 1}`,
    cover: i === 0 ? "javascript:alert(1)" : `https://cdn.example.com/${i}.jpg`,
    score: 88,
  }));
  const chars = Array.from({ length: 7 }, (_, i) => ({
    id: `c${i + 1}`,
    name: `Char ${i + 1}`,
    image: `https://cdn.example.com/c${i}.jpg`,
  }));
  const res = sanitizePublicPrefs({
    isPublic: true,
    bio: "  عاشق أنمي  ",
    country: "السعودية",
    birthDate: "2002",
    bannerPreset: "eclipse",
    top5Works: works,
    top5Characters: chars,
  });
  assert.equal(res.isPublic, true);
  assert.equal(res.bio, "عاشق أنمي");
  assert.equal(res.country, "السعودية");
  assert.equal(res.birthDate, "2002");
  assert.equal(res.bannerPreset, "eclipse");
  assert.equal(res.top5Works.length, 5);
  assert.equal(res.top5Works[0].cover, "");
  assert.equal(res.top5Characters.length, 5);
});

test("mergePublicPrefs preserves bio/banner/country when older partial payload updates top5Works", () => {
  const existing = sanitizePublicPrefs({
    isPublic: true,
    bio: "نبذتي",
    country: "كلوفر",
    birthDate: "2002",
    bannerPreset: "sakura-moon",
  });
  const merged = mergePublicPrefs(existing, {
    isPublic: false,
    top5Works: [{ id: "1", mediaType: "anime", title: "Naruto", cover: "https://cdn.example.com/n.jpg" }],
  });
  assert.equal(merged.isPublic, false);
  assert.equal(merged.bio, "نبذتي");
  assert.equal(merged.country, "كلوفر");
  assert.equal(merged.birthDate, "2002");
  assert.equal(merged.bannerPreset, "sakura-moon");
  assert.equal(merged.top5Works.length, 1);
});

test("buildPublicProfilePayload never exposes email/secrets and respects isPublic=false", () => {
  const user = {
    id: "u-42",
    display_name: "علي",
    username: "ali_nova",
    email: "secret@example.com",
    password_hash: "hashed",
    profile_image_custom: "https://cdn.example.com/a.jpg",
  };
  const hidden = buildPublicProfilePayload({
    user,
    prefs: { isPublic: false, bio: "سر", bannerPreset: "tokyo-rain" },
    favoritesRows: [{ anime_id: 21, anime_title: "One Piece" }],
    historyRows: [{ anime_id: 21, episode_number: 5, anime_title: "One Piece" }],
  });
  assert.equal(hidden.isPublic, false);
  assert.equal(hidden.bannerPreset, "tokyo-rain");
  assert.equal("email" in hidden, false);
  assert.equal("password_hash" in hidden, false);
  assert.equal("bio" in hidden, false);
  assert.equal("favorites" in hidden, false);
  assert.equal("watched" in hidden, false);
});

test("buildPublicProfilePayload deduplicates episodes, unpacks meta, and computes watchTime & movies", () => {
  const favMeta = encodeURIComponent(JSON.stringify({ animeType: "anime", titleAr: "ون بيس", watchStatus: "completed", score: 88 }));
  const histMeta = encodeURIComponent(JSON.stringify({ animeType: "anime", titleAr: "ون بيس", english: "One Piece", totalEps: 1100 }));
  const filmMeta = encodeURIComponent(JSON.stringify({ animeType: "film", titleAr: "فيلم تجريبي", english: "Test Movie", totalEps: 1 }));
  const payload = buildPublicProfilePayload({
    user: { id: "u-1", display_name: "نوفا", username: "nova", email: "private@mail.com" },
    prefs: {
      isPublic: true,
      bio: "شغف الأنمي",
      country: "مصر",
      birthDate: "2004",
      showBirthDate: true,
      bannerPreset: "eclipse",
      top5Works: [{ id: "21", mediaType: "anime", title: "One Piece", cover: "https://img/op.jpg" }],
      top5Characters: [{ id: "40", name: "Luffy", image: "https://img/luffy.jpg" }],
    },
    favoritesRows: [
      { anime_id: "21", anime_title: "One Piece", anime_cover: `https://img/op.jpg${NOVA_META_DELIMITER}${favMeta}` },
    ],
    historyRows: [
      { anime_id: "21", episode_number: 1, season_number: 1, anime_cover: `https://img/op.jpg${NOVA_META_DELIMITER}${histMeta}` },
      { anime_id: "21", episode_number: 1, season_number: 1, anime_cover: `https://img/op.jpg${NOVA_META_DELIMITER}${histMeta}` },
      { anime_id: "21", episode_number: 2, season_number: 1, anime_cover: `https://img/op.jpg${NOVA_META_DELIMITER}${histMeta}` },
      { anime_id: "16498", episode_number: 5, season_number: 1, anime_title: "Attack on Titan", anime_cover: "https://img/aot.jpg" },
      { anime_id: "999", episode_number: 1, season_number: 1, anime_cover: `https://img/film.jpg${NOVA_META_DELIMITER}${filmMeta}` },
    ],
  });
  assert.equal(payload.isPublic, true);
  assert.equal("email" in payload, false);
  assert.equal(payload.bio, "شغف الأنمي");
  assert.equal(payload.country, "مصر");
  assert.equal(payload.birthDate, "2004");
  assert.equal(payload.bannerPreset, "eclipse");
  assert.equal(payload.stats.episodesWatched, 4);
  assert.equal(payload.stats.moviesWatched, 1);
  assert.equal(payload.stats.animeCount, 3);
  assert.equal(payload.stats.favoritesCount, 1);
  assert.equal(payload.stats.completedCount, 1);
  assert.equal(payload.stats.watchTime.totalHours, 2); // 3*24 + 90 = 162 min -> 2h
  assert.equal(payload.watched[0].lastEpisode, 2);
  assert.equal(payload.watched[0].titleAr, "ون بيس");
  assert.equal(payload.favorites[0].watchStatus, "completed");
  assert.equal(payload.top5Works.length, 1);
  assert.equal(payload.top5Characters.length, 1);
});

test("decomposeWatchMinutes converts minutes into months, days, and hours", () => {
  const res = decomposeWatchMinutes((6 * 30 * 24 + 3 * 24 + 13) * 60);
  assert.equal(res.months, 6);
  assert.equal(res.days, 3);
  assert.equal(res.hours, 13);
});

test("computeServerProfileStats counts >100 episodes and full manga chapters + works from user_manga_reads", () => {
  const historyRows = Array.from({ length: 204 }, (_, i) => ({
    anime_id: Math.floor(i / 12) + 1,
    episode_number: (i % 12) + 1,
    season_number: 1,
    anime_type: "anime",
  }));
  const mangaReadsValue = JSON.stringify({
    chapters: {
      "solo-leveling::ch-1": 1700000000000,
      "solo-leveling::ch-2": 1700000001000,
      "one-piece::ch-1000": 1700000002000,
    },
  });
  const res = computeServerProfileStats({
    historyRows,
    favoritesRows: [{ anime_id: 777, anime_type: "manga:berserk", anime_title: "Berserk" }],
    mangaReadsValue,
  });
  assert.equal(res.stats.episodesWatched, 204);
  assert.equal(res.stats.mangaChaptersRead, 3);
  assert.equal(res.stats.mangaCount, 3);
  assert.ok(res.stats.watchTime.totalHours >= 81);
});

test("film scope stats count works/series/animation and film Top5 route", () => {
  const prefs = sanitizePublicPrefs({
    top5Works: [
      { id: "42", mediaType: "movie", title: "Film A", route: "/film/42?type=movie&title=Film%20A" },
      { id: "43", mediaType: "animation", title: "Anim B", route: "https://evil.example/x" },
    ],
  });
  assert.equal(prefs.top5Works[0].mediaType, "movie");
  assert.equal(prefs.top5Works[0].route, "/film/42?type=movie&title=Film%20A");
  assert.equal(prefs.top5Works[1].route, undefined);

  const { stats, watched } = computeServerProfileStats({
    scope: "film",
    historyRows: [
      { anime_id: 11, anime_type: "film:movie%3A11", season_number: 1, episode_number: 1, anime_title: "Movie" },
      { anime_id: 12, anime_type: "film:tv%3A12", season_number: 1, episode_number: 3, anime_title: "Drama" },
      { anime_id: 13, anime_type: "animation:tv%3A13", season_number: 1, episode_number: 2, anime_title: "Anim" },
    ],
    favoritesRows: [],
  });
  assert.equal(stats.worksCount, 3);
  assert.equal(stats.moviesWatched, 1);
  assert.equal(stats.seriesCount, 2);
  assert.equal(stats.animationCount, 1);
  assert.equal(watched.find((w) => w.id === "13").mediaType, "animation");
});

test("per-section privacy toggles hide favorites/watched/comments independently & expose joinedAt", () => {
  const user = { id: "u9", display_name: "Ali", username: "ali", created_at: "2026-05-29T10:00:00Z" };
  const payload = buildPublicProfilePayload({
    user,
    prefs: { isPublic: true, showFavorites: false, showWatched: true, showComments: false },
    favoritesRows: [{ anime_id: 21, anime_title: "One Piece", anime_cover: "https://x.com/a.jpg", anime_type: "anime" }],
    historyRows: [{ anime_id: 21, anime_title: "One Piece", ep: 1, watched_at: "2026-06-01T00:00:00Z" }],
    commentsCount: 12,
  });
  assert.equal(payload.joinedAt, "2026-05-29T10:00:00Z");
  assert.equal(payload.showFavorites, false);
  assert.equal(payload.favorites.length, 0);
  assert.equal(payload.showWatched, true);
  assert.equal(payload.watched.length, 1);
  assert.equal(payload.showComments, false);
  assert.equal(payload.commentsCount, 0);
});

test("computeSharedFavorites finds overlapping works between two users", () => {
  const target = [
    { id: "21", numericId: "21", title: "One Piece" },
    { id: "16498", numericId: "16498", title: "Attack on Titan" },
    { id: "11061", numericId: "11061", title: "Hunter x Hunter" },
  ];
  const viewerRows = [{ anime_id: 21 }, { anime_id: 11061 }, { anime_id: 999 }];
  const res = computeSharedFavorites(target, viewerRows);
  assert.equal(res.sharedCount, 2);
  assert.deepEqual(res.sharedFavorites.map((x) => x.id), ["21", "11061"]);
});
