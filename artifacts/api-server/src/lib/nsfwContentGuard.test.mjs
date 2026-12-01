import test from "node:test";
import assert from "node:assert/strict";
import {
  isBlockedNewsImageUrl,
  isExplicitNewsArticle,
  isSafeAniListMedia,
  hasSufficientTitleOverlap,
} from "./nsfwContentGuard.mjs";

test("blocks offending bx172768 image URL and adult hosts", () => {
  assert.equal(
    isBlockedNewsImageUrl("https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx172768-ztaICUc8qMZd.png"),
    true
  );
  assert.equal(isBlockedNewsImageUrl("https://cdn.myanimelist.net/images/anime/1234.jpg"), false);
});

test("blocks explicit/NSFW articles while keeping normal anime news", () => {
  assert.equal(isExplicitNewsArticle({ title: "New Hentai OVA Announced", description: "" }), true);
  assert.equal(isExplicitNewsArticle({ title: "Ecchi Comedy Manga Gets Uncensored Blu-ray", description: "" }), true);
  assert.equal(isExplicitNewsArticle({ title: "One Piece Episode 1150 Preview Reveals Cast", description: "Action adventure" }), false);
  assert.equal(isExplicitNewsArticle({ title: "30th Meitantei Conan Movie Announced for 2027", description: "Detective Conan film" }), false);
});

test("rejects adult, ecchi, nudity-tagged, or unrelated AniList media", () => {
  assert.equal(
    isSafeAniListMedia(
      {
        isAdult: true,
        genres: ["Hentai"],
        title: { romaji: "Trapped in a Dating Sim" },
        coverImage: { large: "https://s4.anilist.co/x.png" },
      },
      "Trapped in a Dating Sim"
    ),
    false
  );
  assert.equal(
    isSafeAniListMedia(
      {
        isAdult: false,
        genres: ["Comedy", "Ecchi"],
        title: { romaji: "Some Ecchi Show" },
      },
      "Some Ecchi Show"
    ),
    false
  );
  assert.equal(
    isSafeAniListMedia(
      {
        isAdult: false,
        genres: ["Romance"],
        tags: [{ name: "Nudity", isAdult: false, rank: 80 }],
        title: { romaji: "Risky Romance" },
      },
      "Risky Romance"
    ),
    false
  );
  // Rejects completely unrelated title even if SFW
  assert.equal(
    isSafeAniListMedia(
      {
        isAdult: false,
        genres: ["Action"],
        tags: [],
        title: { romaji: "Unrelated Random Manga" },
      },
      "Trapped in a Dating Sim"
    ),
    false
  );
  // Accepts real SFW matching anime
  assert.equal(
    isSafeAniListMedia(
      {
        isAdult: false,
        genres: ["Action", "Fantasy", "Mecha"],
        tags: [{ name: "Isekai", isAdult: false, rank: 90 }],
        title: {
          romaji: "Otomege Sekai wa Mob ni Kibishii Sekai desu",
          english: "Trapped in a Dating Sim: The World of Otome Games is Tough for Mobs",
        },
        bannerImage: "https://s4.anilist.co/file/anilistcdn/media/anime/banner/142074.jpg",
      },
      "Trapped in a Dating Sim: The World of Otome Games is Tough for Mobs"
    ),
    true
  );
  assert.equal(hasSufficientTitleOverlap("One-Punch Man", ["One Punch Man"]), true);
});
