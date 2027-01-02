import test from "node:test";
import assert from "node:assert/strict";
import {
  isPlaceholderPosterUrl,
  isValidRealPosterBuffer,
  pickBestKitsuPoster,
  shouldAllowTelegramUrlFallback,
} from "./telegramPosterGuard.mjs";
import { scorePosterTitleMatch } from "./telegramPosterLogic.mjs";

test("rejects placehold.co, sanime, data URIs, and generic logos", () => {
  assert.equal(isPlaceholderPosterUrl("https://placehold.co/300x450/111827/FFFFFF/png?text=Yume"), true);
  assert.equal(isPlaceholderPosterUrl("https://sanime.net/poster.jpg"), true);
  assert.equal(isPlaceholderPosterUrl("https://via.placeholder.com/300x450"), true);
  assert.equal(isPlaceholderPosterUrl("data:image/png;base64,abc"), true);
  assert.equal(isPlaceholderPosterUrl(""), true);
  assert.equal(isPlaceholderPosterUrl("https://media.kitsu.app/anime/poster_images/5735/large.jpg"), false);
  assert.equal(isPlaceholderPosterUrl("https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.jpg"), false);
});

test("rejects tiny 3.1KB dummy posters and tiny icons", () => {
  assert.equal(
    isValidRealPosterBuffer({
      buffer: Buffer.alloc(3174),
      width: 300,
      height: 450,
      url: "https://example.com/poster.png",
      contentType: "image/png",
    }),
    false,
  );
  assert.equal(
    isValidRealPosterBuffer({
      buffer: Buffer.alloc(45_000),
      width: 300,
      height: 450,
      url: "https://placehold.co/300x450/111827/FFFFFF/png?text=X",
      contentType: "image/png",
    }),
    false,
  );
  assert.equal(
    isValidRealPosterBuffer({
      buffer: Buffer.alloc(45_000),
      width: 120,
      height: 160,
      url: "https://example.com/tiny.jpg",
      contentType: "image/jpeg",
    }),
    false,
  );
  assert.equal(
    isValidRealPosterBuffer({
      buffer: Buffer.alloc(48_000),
      width: 460,
      height: 650,
      url: "https://media.kitsu.app/anime/poster_images/5735/large.jpg",
      contentType: "image/jpeg",
    }),
    true,
  );
});

test("pickBestKitsuPoster matches Yume iro and rejects unrelated Zootopia results", () => {
  const yume = {
    data: [
      {
        attributes: {
          canonicalTitle: "Yume-iro Pâtissière SP Professional",
          posterImage: { large: "https://media.kitsu.app/anime/poster_images/5735/large.jpg" },
        },
      },
    ],
  };
  assert.equal(
    pickBestKitsuPoster(yume, "Yume iro Pâtissière SP Professional", scorePosterTitleMatch),
    "https://media.kitsu.app/anime/poster_images/5735/large.jpg",
  );

  const zootopiaFalseHits = {
    data: [
      {
        attributes: {
          canonicalTitle: "SD Gundam Force",
          posterImage: { large: "https://media.kitsu.app/anime/poster_images/2168/large.jpg" },
        },
      },
    ],
  };
  assert.equal(pickBestKitsuPoster(zootopiaFalseHits, "Zootopia", scorePosterTitleMatch), null);
});

test("URL fallback blocks placeholders and untrusted unverified URLs", () => {
  assert.equal(shouldAllowTelegramUrlFallback({ fallbackUrl: "https://placehold.co/300x450/111827/FFFFFF/png?text=X" }), false);
  assert.equal(shouldAllowTelegramUrlFallback({ fallbackUrl: "https://unknown-site.example/broken.jpg", downloadedValid: false }), false);
  assert.equal(shouldAllowTelegramUrlFallback({ fallbackUrl: "https://media.kitsu.app/anime/poster_images/5735/large.jpg" }), true);
  assert.equal(shouldAllowTelegramUrlFallback({ fallbackUrl: "https://unknown-site.example/ok.jpg", downloadedValid: true }), true);
});
