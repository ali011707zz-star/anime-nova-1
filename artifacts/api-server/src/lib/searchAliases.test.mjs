import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSearchText,
  stripGenericSearchWords,
  resolveSearchAlias,
  isRelevantSearchResult,
  parseMovieIntent,
  matchesSearchQuery,
  scoreSearchMatch,
  mergeSearchResults,
  SEARCH_ALIASES,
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

test("unified token matching: ta marbuta, hamza, word order, generics", () => {
  // Old literal includes() zeroed these on every local catalog.
  assert.equal(matchesSearchQuery("هجوم العمالقه", "هجوم العمالقة"), true);
  assert.equal(matchesSearchQuery("أكاديمية بطلي", "اكاديميه بطلي"), true);
  assert.equal(matchesSearchQuery("العمالقة هجوم", "هجوم العمالقة"), true);
  assert.equal(matchesSearchQuery("انمي هجوم العمالقة مدبلج", "هجوم العمالقة"), true);
  assert.equal(matchesSearchQuery("pokemon", "Pokémon"), true);
  assert.equal(matchesSearchQuery("هجوم العمالقة", "قاتل الشياطين"), false);
  // Exact title containing a generic word still matches by raw phrase.
  assert.equal(matchesSearchQuery("فيلم الأسد الملك", "فيلم الأسد الملك"), true);
  assert.equal(matchesSearchQuery("فيلم الأسد الملك", "الأسد الملك"), true);
});

test("movie number survives stripping and ranks its film first", () => {
  assert.equal(stripGenericSearchWords("المحقق كونان الفيلم 16"), "المحقق كونان الفيلم 16");
  assert.equal(stripGenericSearchWords("فيلم الدعسوقة"), "الدعسوقه");
  assert.deepEqual(parseMovieIntent("المحقق كونان الفيلم ١٦"), { wantsMovie: true, movieNumber: 16 });
  assert.deepEqual(parseMovieIntent("detective conan movie 16"), { wantsMovie: true, movieNumber: 16 });
  const q = "المحقق كونان الفيلم 16";
  const entry = resolveSearchAlias(q);
  assert.equal(entry?.canonical, "Detective Conan");
  const film16 = scoreSearchMatch(q, entry, "المحقق كونان الفيلم 16");
  const series = scoreSearchMatch(q, entry, "المحقق كونان");
  const film15 = scoreSearchMatch(q, entry, "المحقق كونان الفيلم 15");
  assert.ok(film16 > series, `${film16} > ${series}`);
  assert.ok(series > film15, `${series} > ${film15}`);
});

test("alias dictionary does not bury dubbed/manga editions", () => {
  const frieren = resolveSearchAlias("فريرين");
  assert.ok(frieren.sections.includes("dubbed"));
  assert.ok(frieren.terms.dubbed.length > 0);
  const chainsaw = resolveSearchAlias("تشينسو مان");
  assert.ok(chainsaw.sections.includes("dubbed"));
  const slime = resolveSearchAlias("سلايم");
  assert.ok(slime.sections.includes("dubbed"));
  const yugioh = resolveSearchAlias("يوغي");
  assert.ok(yugioh.sections.includes("manga"));
  assert.equal(yugioh.terms.manga, "Yu-Gi-Oh");
  // Boruto is its own work, not a Naruto alias buried under Naruto.
  assert.equal(resolveSearchAlias("بوروتو")?.canonical, "Boruto");
  assert.equal(resolveSearchAlias("boruto")?.canonical, "Boruto");
  assert.equal(resolveSearchAlias("ناروتو")?.canonical, "Naruto");
  assert.equal(SEARCH_ALIASES.length, 66);
});

test("merge interleaves sources fairly, exact first, dedupes cards", () => {
  const mk = (key, title, badge) => ({ key, title, badge });
  const sourceA = [mk("a1", "عمل أ1", "dubbed"), mk("a2", "عمل أ2", "dubbed"), mk("a3", "عمل أ3", "dubbed"), mk("a4", "عمل أ4", "dubbed")];
  const sourceB = [mk("b1", "المحقق كونان الفيلم 16", "cartoon"), mk("b2", "عمل ب2", "cartoon")];
  const sourceC = [mk("c1", "عمل ج1", "animation"), mk("a1", "عمل أ1", "dubbed"), mk("c2", "عمل أ2", "dubbed")];
  const merged = mergeSearchResults([sourceA, sourceB, sourceC], {
    limit: 6, query: "المحقق كونان الفيلم 16", entry: resolveSearchAlias("المحقق كونان الفيلم 16"),
  });
  // Exact film first even though it came from the second source.
  assert.equal(merged[0].key, "b1");
  // Round-robin: every source appears before the cut, A cannot fill it.
  const keys = merged.map((i) => i.key);
  assert.ok(keys.includes("a1") && keys.includes("c1") && keys.includes("b2"), keys.join(","));
  assert.equal(new Set(keys).size, keys.length);
  // Same title+badge duplicate card removed, limit applied after merge.
  assert.equal(merged.length, 6);
  assert.equal(keys.filter((k) => k === "a2").length, 1);
});
