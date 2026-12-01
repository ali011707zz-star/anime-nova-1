import test from "node:test";
import assert from "node:assert/strict";
import {
  upgradePosterUrl,
  getPosterResizeMethod,
  resolveTmdbPosterSize,
} from "./posterQualityLogic.mjs";

test("phone mode upgrades AniList anime & manga medium covers to large HD", () => {
  assert.equal(
    upgradePosterUrl("https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx20-abc.jpg"),
    "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx20-abc.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://s4.anilist.co/file/anilistcdn/media/manga/cover/small/bx30002-xyz.png"),
    "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx30002-xyz.png",
  );
});

test("phone mode upgrades MyAnimeList anime & manga posters to large l suffix", () => {
  assert.equal(
    upgradePosterUrl("https://cdn.myanimelist.net/images/manga/2/253146.jpg"),
    "https://cdn.myanimelist.net/images/manga/2/253146l.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://cdn.myanimelist.net/images/anime/10/47347t.webp"),
    "https://cdn.myanimelist.net/images/anime/10/47347l.webp",
  );
  assert.equal(
    upgradePosterUrl("https://cdn.myanimelist.net/images/manga/2/253146l.jpg"),
    "https://cdn.myanimelist.net/images/manga/2/253146l.jpg",
  );
});

test("phone mode upgrades MangaDex 256px covers to 512px and TMDB w342 to w500/w780", () => {
  assert.equal(
    upgradePosterUrl("https://uploads.mangadex.org/covers/abc-123/file.jpg.256.jpg"),
    "https://uploads.mangadex.org/covers/abc-123/file.jpg.512.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://image.tmdb.org/t/p/w342/poster.jpg"),
    "https://image.tmdb.org/t/p/w500/poster.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://image.tmdb.org/t/p/w342/poster.jpg", { preferLargeTmdb: true }),
    "https://image.tmdb.org/t/p/w780/poster.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://animenovaa.duckdns.org/api/source-catalog/tmdb-poster/w342/poster.jpg"),
    "https://animenovaa.duckdns.org/api/source-catalog/tmdb-poster/w500/poster.jpg",
  );
});

test("TV mode stays balanced (keeps medium AniList & w342 TMDB and uses resize method)", () => {
  assert.equal(
    upgradePosterUrl("https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx20-abc.jpg", { tvMode: true }),
    "https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx20-abc.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://image.tmdb.org/t/p/w500/poster.jpg", { tvMode: true }),
    "https://image.tmdb.org/t/p/w342/poster.jpg",
  );
  assert.equal(
    upgradePosterUrl("https://animenovaa.duckdns.org/api/source-catalog/tmdb-poster/w500/poster.jpg", { tvMode: true }),
    "https://animenovaa.duckdns.org/api/source-catalog/tmdb-poster/w342/poster.jpg",
  );
  assert.equal(getPosterResizeMethod(true), "resize");
  assert.equal(getPosterResizeMethod(false), "auto");
  assert.equal(resolveTmdbPosterSize("w500", true), "w342");
  assert.equal(resolveTmdbPosterSize("w342", false), "w500");
});

test("leaves unrelated custom manga/manhwa CDN URLs untouched", () => {
  const azora = "https://storage.azorafly.com/upload/series/featured/abc/cover.jpg";
  assert.equal(upgradePosterUrl(azora), azora);
  assert.equal(upgradePosterUrl(azora, { tvMode: true }), azora);
});
