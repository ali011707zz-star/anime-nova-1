import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanTitleForLookup,
  hasArabicText,
  translateGenresToArabic,
  pickBestYoutubeTrailer,
  normalizeCharactersList,
} from "./dubbedRichMetaLogic.mjs";

test("cleanTitleForLookup strips dubbed noise cleanly", () => {
  assert.equal(cleanTitleForLookup("عالم غامبول المدهش مدبلج الموسم الأول"), "عالم غامبول المدهش");
  assert.equal(cleanTitleForLookup("Avatar The Last Airbender (Arabic Dubbed) Season 1"), "Avatar The Last Airbender");
});

test("hasArabicText strictly rejects English-only descriptions", () => {
  assert.equal(hasArabicText("A young boy discovers he is the Avatar and must master all four elements."), false);
  assert.equal(hasArabicText("تدور الأحداث حول فتى صغير يكتشف أنه الأفاتار وعليه إتقان العناصر الأربعة لإنقاذ العالم."), true);
});

test("translateGenresToArabic translates TMDB and AniList genres", () => {
  const genres = translateGenresToArabic([
    { id: 16, name: "Animation" },
    { id: 35, name: "Comedy" },
    "Action",
    "عائلي",
  ]);
  assert.deepEqual(genres, ["أنيميشن", "كوميديا", "أكشن", "عائلي"]);
});

test("pickBestYoutubeTrailer prefers official YouTube trailer over clip", () => {
  const key = pickBestYoutubeTrailer([
    { site: "YouTube", type: "Clip", official: true, key: "clip123456" },
    { site: "Vimeo", type: "Trailer", official: true, key: "vimeo12345" },
    { site: "YouTube", type: "Trailer", official: true, key: "trail98765" },
  ]);
  assert.equal(key, "trail98765");
});

test("normalizeCharactersList merges AniList and TMDB cast cleanly", () => {
  const chars = normalizeCharactersList({
    anilistCharacters: [{ id: 1, name: "Conan Edogawa", role: "MAIN", image: "https://img/c.jpg" }],
    tmdbCast: [{ id: 9, name: "Actor A", character: "Gumball (voice)", profile_path: "/abc.jpg" }],
  });
  assert.equal(chars.length, 2);
  assert.equal(chars[0].role, "شخصية رئيسية");
  assert.equal(chars[1].name, "Gumball");
  assert.equal(chars[1].image, "https://image.tmdb.org/t/p/w185/abc.jpg");
});
