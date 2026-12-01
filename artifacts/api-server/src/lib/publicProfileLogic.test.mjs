import test from "node:test";
import assert from "node:assert/strict";
import {
  NOVA_META_DELIMITER,
  buildPublicProfilePayload,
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
  const res = sanitizePublicPrefs({ isPublic: true, top5Works: works, top5Characters: chars });
  assert.equal(res.isPublic, true);
  assert.equal(res.top5Works.length, 5);
  assert.equal(res.top5Works[0].cover, "");
  assert.equal(res.top5Characters.length, 5);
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
    prefs: { isPublic: false },
    favoritesRows: [{ anime_id: 21, anime_title: "One Piece" }],
    historyRows: [{ anime_id: 21, episode_number: 5, anime_title: "One Piece" }],
  });
  assert.equal(hidden.isPublic, false);
  assert.equal("email" in hidden, false);
  assert.equal("password_hash" in hidden, false);
  assert.equal("favorites" in hidden, false);
  assert.equal("watched" in hidden, false);
});

test("buildPublicProfilePayload deduplicates episodes, unpacks meta, and computes stats", () => {
  const favMeta = encodeURIComponent(JSON.stringify({ animeType: "anime", titleAr: "ون بيس", watchStatus: "completed", score: 88 }));
  const histMeta = encodeURIComponent(JSON.stringify({ animeType: "anime", titleAr: "ون بيس", english: "One Piece", totalEps: 1100 }));
  const payload = buildPublicProfilePayload({
    user: { id: "u-1", display_name: "نوفا", username: "nova", email: "private@mail.com" },
    prefs: {
      isPublic: true,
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
    ],
  });
  assert.equal(payload.isPublic, true);
  assert.equal("email" in payload, false);
  assert.equal(payload.stats.episodesWatched, 3);
  assert.equal(payload.stats.animeCount, 2);
  assert.equal(payload.stats.favoritesCount, 1);
  assert.equal(payload.stats.completedCount, 1);
  assert.equal(payload.watched[0].lastEpisode, 2);
  assert.equal(payload.watched[0].titleAr, "ون بيس");
  assert.equal(payload.favorites[0].watchStatus, "completed");
  assert.equal(payload.top5Works.length, 1);
  assert.equal(payload.top5Characters.length, 1);
});
