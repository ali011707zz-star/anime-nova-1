import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSearchText,
  stripGenericSearchWords,
  resolveSearchAlias,
  isRelevantSearchResult,
} from "./searchAliases.mjs";

test("normalizes hamza, ta marbuta, Persian letters and Arabic-Indic digits", () => {
  assert.equal(normalizeSearchText("هجوم العمالقة"), "هجوم العمالقه");
  assert.equal(normalizeSearchText("بن ١٠"), "بن 10");
  assert.equal(normalizeSearchText("دختر کفشدوزکی"), "دختر كفشدوزكي");
});

test("strips generic qualifiers, season/episode markers and years", () => {
  assert.equal(stripGenericSearchWords("انمي قاتل الشياطين"), "قاتل الشياطين");
  assert.equal(stripGenericSearchWords("black clover s2 e10"), "black clover");
  assert.equal(stripGenericSearchWords("مدبلجakatsuki no yona"), "akatsuki no yona");
  assert.equal(stripGenericSearchWords("سلاحف نينجا سنة 2012"), "سلاحف نينجا سنه");
});

test("resolves requested works in Arabic, English, Persian and typos", () => {
  const cases = [
    ["بن 10", "Ben 10"], ["بن تن", "Ben 10"], ["ben10", "Ben 10"],
    ["الدعسوقة", "Miraculous Ladybug"], ["ميراكولوس", "Miraculous Ladybug"],
    ["Miraculous Ladybug Awakening", "Miraculous Ladybug"],
    ["دختر کفشدوزکی و پسر گربه ای بیداری", "Miraculous Ladybug"],
    ["افلام كرتون الدعسوقه والقط الاسود", "Miraculous Ladybug"],
    ["هجوم العمالقه", "Attack on Titan"], ["هجوم العمالقة مدبلج", "Attack on Titan"],
    ["رجل القبضة الواحدة", "One Punch Man"], ["بوكونوهيرو", "My Hero Academia"],
    ["HXH", "Hunter x Hunter"], ["Cyber punkk", "Cyberpunk Edgerunners"],
    ["Viland Saga", "Vinland Saga"], ["Ninja go", "Ninjago"],
    ["ابطال كره", "Inazuma Eleven"], ["انمي نبيل التنس", "The Prince of Tennis"],
    ["ما شيل", "Mashle"], ["مدبلجakatsuki no yona", "Akatsuki no Yona"],
  ];
  for (const [q, canonical] of cases) {
    assert.equal(resolveSearchAlias(q)?.canonical, canonical, q);
  }
});

test("relevance gate rejects unrelated popular manga rows", () => {
  const ben = resolveSearchAlias("بن 10");
  assert.equal(isRelevantSearchResult("بن 10", ben, "The Margrave’s 10th-Class Scoundrel", "the-margraves-10th-class-scoundrel"), false);
  assert.equal(isRelevantSearchResult("بن 10", ben, "بن 10", "ben-10"), true);
  const opm = resolveSearchAlias("رجل القبضة الواحدة");
  assert.equal(isRelevantSearchResult("رجل القبضة الواحدة", opm, "The Villainess Protects The Young Lady!"), false);
  assert.equal(isRelevantSearchResult("رجل القبضة الواحدة", opm, "ون بنش مان", "one-punch-man"), true);
  assert.equal(isRelevantSearchResult("هجوم العمالقة", resolveSearchAlias("هجوم العمالقة"), "السوق السوداء هي مكان العمل الذهبي", "the-black-market-is-a-golden-workplace"), false);
});
