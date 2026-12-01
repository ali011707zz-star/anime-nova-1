import test from "node:test";
import assert from "node:assert/strict";
import {
  upgradePosterUrl,
  getPosterResizeMethod,
  resolveTmdbPosterSize,
} from "./posterQualityLogic.mjs";

test("card mode gently upgrades only blurry thumbnails while keeping standard cards lightweight", () => {
  // AniList small -> medium (GraphQL large), while medium stays medium (lightweight)
  assert.equal(
    upgradePosterUrl("https://s4.anilist.co/file/anilistcdn/media/anime/cover/small/bx20-abc.jpg", { tvMode: false }),
    "https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx20-abc.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx20-abc.jpg", { tvMode: false }),
    "https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx20-abc.jpg",
  );
  // MAL tiny t.jpg -> .jpg, while .jpg stays lightweight .jpg on cards
  assert.equal(
    upgradePosterUrl("https://cdn.myanimelist.net/images/manga/1/12345t.jpg", { tvMode: false }),
    "https://cdn.myanimelist.net/images/manga/1/12345.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://cdn.myanimelist.net/images/manga/1/12345.jpg", { tvMode: false }),
    "https://cdn.myanimelist.net/images/manga/1/12345.jpg",
  );
  // MangaDex stays .256.jpg on cards
  assert.equal(
    upgradePosterUrl("https://uploads.mangadex.org/covers/abc/def.jpg.256.jpg", { tvMode: false }),
    "https://uploads.mangadex.org/covers/abc/def.jpg.256.jpg",
  );
  // TMDB normalizes both blurry w185 and heavy w500 to lightweight w342 on cards
  assert.equal(
    upgradePosterUrl("https://image.tmdb.org/t/p/w185/xyz.jpg", { tvMode: false }),
    "https://image.tmdb.org/t/p/w342/xyz.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://animenovaa.duckdns.org/api/source-catalog/tmdb-poster/w500/xyz.jpg", { tvMode: false }),
    "https://animenovaa.duckdns.org/api/source-catalog/tmdb-poster/w342/xyz.jpg",
  );
});

test("hero/detail showcase mode upgrades to crisp HD on phones/tablets", () => {
  assert.equal(
    upgradePosterUrl("https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx20-abc.jpg", { tvMode: false, surface: "hero" }),
    "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx20-abc.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://cdn.myanimelist.net/images/manga/1/12345.jpg", { tvMode: false, surface: "hero" }),
    "https://cdn.myanimelist.net/images/manga/1/12345l.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://uploads.mangadex.org/covers/abc/def.jpg.256.jpg", { tvMode: false, surface: "hero" }),
    "https://uploads.mangadex.org/covers/abc/def.jpg.512.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://animenovaa.duckdns.org/api/source-catalog/tmdb-poster/w342/xyz.jpg", { tvMode: false, surface: "hero" }),
    "https://animenovaa.duckdns.org/api/source-catalog/tmdb-poster/w500/xyz.jpg",
  );
});

test("TV mode stays balanced even on hero surfaces", () => {
  assert.equal(
    upgradePosterUrl("https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx20-abc.jpg", { tvMode: true, surface: "hero" }),
    "https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx20-abc.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://image.tmdb.org/t/p/w500/xyz.jpg", { tvMode: true, surface: "hero" }),
    "https://image.tmdb.org/t/p/w342/xyz.jpg",
  );
});

test("getPosterResizeMethod uses resize on all cards and auto only on phone/tablet hero showcase", () => {
  assert.equal(getPosterResizeMethod(false), "resize");
  assert.equal(getPosterResizeMethod(false, "card"), "resize");
  assert.equal(getPosterResizeMethod(true, "card"), "resize");
  assert.equal(getPosterResizeMethod(false, "hero"), "auto");
  assert.equal(getPosterResizeMethod(true, "hero"), "resize");
});

test("resolveTmdbPosterSize keeps cards/TV at w342 and phone hero at w500", () => {
  assert.equal(resolveTmdbPosterSize("w500", false, "card"), "w342");
  assert.equal(resolveTmdbPosterSize("w185", false, "card"), "w342");
  assert.equal(resolveTmdbPosterSize("w342", false, "hero"), "w500");
  assert.equal(resolveTmdbPosterSize("w500", true, "hero"), "w342");
});

test("leaves custom manga/manhwa CDN URLs untouched", () => {
  const custom = "https://cdn.olympustaff.com/uploads/series/poster-123.webp";
  assert.equal(upgradePosterUrl(custom, { tvMode: false, surface: "card" }), custom);
  assert.equal(upgradePosterUrl(custom, { tvMode: false, surface: "hero" }), custom);
});
