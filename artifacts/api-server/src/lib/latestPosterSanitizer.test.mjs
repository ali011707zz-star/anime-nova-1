import test from "node:test";
import assert from "node:assert/strict";
import {
  isBlockedHotlinkPoster,
  sanitizeLatestEpisodeCovers,
} from "./latestPosterSanitizer.mjs";

test("isBlockedHotlinkPoster flags sanime.net and subdomains while keeping AniList/MAL/Animeify", () => {
  assert.equal(isBlockedHotlinkPoster("https://app.sanime.net/api/anime/12026/image.jpg"), true);
  assert.equal(isBlockedHotlinkPoster("https://sanime.net/img/1.jpg"), true);
  assert.equal(isBlockedHotlinkPoster("https://cdn.sanime.net/poster.webp"), true);
  assert.equal(isBlockedHotlinkPoster("https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx21.jpg"), false);
  assert.equal(isBlockedHotlinkPoster("https://animeify.net/animeify/files/thumbnails/DevilsCrest.jpg"), false);
  assert.equal(isBlockedHotlinkPoster(""), false);
});

test("sanitizeLatestEpisodeCovers upgrades blocked sanime posters to AniList covers and strips unresolved ones", () => {
  const coverMap = new Map([
    [204011, "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx204011.jpg"],
  ]);
  const out = sanitizeLatestEpisodeCovers(
    [
      {
        name: "PSYREN",
        anilistId: 204011,
        cover: "https://app.sanime.net/api/anime/12026/image.jpg",
      },
      {
        name: "Unmatched Anime",
        anilistId: null,
        cover: "https://app.sanime.net/api/anime/99999/image.jpg",
      },
      {
        name: "Devils Crest",
        anilistId: 203275,
        cover: "https://animeify.net/animeify/files/thumbnails/DevilsCrest.jpg",
      },
    ],
    coverMap,
  );
  assert.equal(out[0].cover, "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx204011.jpg");
  assert.equal(out[1].cover, "");
  assert.equal(out[2].cover, "https://animeify.net/animeify/files/thumbnails/DevilsCrest.jpg");
});
