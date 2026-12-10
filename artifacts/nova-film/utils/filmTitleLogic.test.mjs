import test from "node:test";
import assert from "node:assert/strict";
import {
  hasUntranslatedCjkTitle,
  resolveFilmDisplayTitles,
  filterDisplayableFilms,
} from "./filmTitleLogic.mjs";

test("untranslated CJK titles are hidden from catalog lists", () => {
  const items = [
    { id: 1, titleAr: "무한도전" },
    { id: 2, titleAr: "الرجل الجاري" },
    { id: 3, titleAr: "Squid Game" },
    { id: 4, titleAr: "千と千尋の神隠し" },
  ];
  assert.deepEqual(filterDisplayableFilms(items).map((x) => x.id), [2, 3]);
  assert.equal(hasUntranslatedCjkTitle("لعبة الحبار"), false);
});

test("display titles prefer Arabic/English and drop CJK subtitles", () => {
  assert.deepEqual(resolveFilmDisplayTitles("الرجل الجاري", "런닝맨"), {
    titleAr: "الرجل الجاري",
    titleEn: "الرجل الجاري",
  });
  assert.deepEqual(resolveFilmDisplayTitles("千と千尋の神隠し", "Spirited Away"), {
    titleAr: "Spirited Away",
    titleEn: "Spirited Away",
  });
  // Explicit search for a CJK-only work still shows its real title.
  assert.deepEqual(resolveFilmDisplayTitles("무한도전", "무한도전"), {
    titleAr: "무한도전",
    titleEn: "무한도전",
  });
});
