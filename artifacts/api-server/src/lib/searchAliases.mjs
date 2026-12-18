/**
 * Expandable alternate-title dictionary for Anime Nova unified search.
 * Add one entry per work: canonical title, the terms each section should
 * search with, and every spelling users actually type (Arabic, English,
 * Persian, romaji, common typos). Sections omitted from `sections` are
 * skipped for that work so a cartoon never pollutes manga results.
 */

const A = (canonical, sections, terms, aliases) => ({ canonical, sections, terms, aliases });

export const SEARCH_ALIASES = [
  A("Ben 10", ["dubbed"], { dubbed: ["بن 10", "Ben 10"] },
    ["بن 10", "بن تن", "بن١٠", "ben10", "ben 10", "ben ten", "بن 10 ألتيمت إليين", "بن تن التميت الين", "ben 10 ultimate alien", "بن تن أومنيفرس", "ben 10 omniverse", "بن تن إلين فورس", "ben 10 alien force"]),
  A("Miraculous Ladybug", ["dubbed"], { dubbed: ["الدعسوقة", "Miraculous"] },
    ["الدعسوقة", "الدعسوقه", "ميراكولوس", "ميراكيلوس", "الدعسوقة والقط الأسود", "الدعسوقه والقط الاسود", "الفتاة الدعسوقة والقط الأسود", "miraculous", "miraculous ladybug", "miraculous ladybug awakening", "miraculous ladybug & cat noir", "miraculous ladybug and cat noir", "ladybug and cat noir", "دختر کفشدوزکی و پسر گربه ای بیداری", "دختر کفشدوزکی", "پسر گربه ای"]),
  A("Attack on Titan", ["anime", "dubbed", "manga"], { anime: "Attack on Titan", dubbed: ["هجوم العمالقة"], manga: "Shingeki no Kyojin" },
    ["هجوم العمالقة", "هجوم العمالقه", "عمالقة", "attack on titan", "shingeki no kyojin", "aot", "snk"]),
  A("Demon Slayer", ["anime", "dubbed", "manga"], { anime: "Demon Slayer", dubbed: ["قاتل الشياطين"], manga: "Kimetsu no Yaiba" },
    ["قاتل الشياطين", "ديمون سلاير", "demon slayer", "kimetsu no yaiba"]),
  A("One Punch Man", ["anime", "dubbed", "manga"], { anime: "One Punch Man", dubbed: ["ون بنش مان", "One Punch Man"], manga: "One Punch Man" },
    ["رجل القبضة الواحدة", "ون بنش مان", "وان بانش مان", "one punch man", "one-punch man", "opm", "saitama", "سايتاما"]),
  A("My Hero Academia", ["anime", "dubbed", "manga"], { anime: "My Hero Academia", dubbed: ["أكاديمية بطلي", "My Hero Academia"], manga: "My Hero Academia" },
    ["بوكونوهيرو", "بوكو نو هيرو", "أكاديمية بطلي", "اكاديميه بطلي", "ماي هيرو أكاديميا", "my hero academia", "boku no hero academia", "mha", "bnha"]),
  A("Hunter x Hunter", ["anime", "dubbed", "manga"], { anime: "Hunter x Hunter", dubbed: ["هنتر", "Hunter x Hunter"], manga: "Hunter x Hunter" },
    ["هنتر", "هانتر", "هنتر اكس هنتر", "هانتر إكس هانتر", "القناص", "hunter x hunter", "hxh"]),
  A("Cyberpunk Edgerunners", ["anime"], { anime: "Cyberpunk Edgerunners" },
    ["سايبر بانك", "cyber punk", "cyber punkk", "cyberpunk", "cyberpunk edgerunners"]),
  A("Vinland Saga", ["anime", "dubbed", "manga"], { anime: "Vinland Saga", dubbed: ["فينلاند ساغا", "Vinland Saga"], manga: "Vinland Saga" },
    ["فينلاند ساغا", "فينلاند", "vinland saga", "viland saga", "vinland"]),
  A("Ninjago", ["dubbed"], { dubbed: ["نينجاغو", "Ninjago"] },
    ["نينجاغو", "نينجا جو", "ninjago", "ninja go", "lego ninjago"]),
  A("Inazuma Eleven", ["anime", "dubbed"], { anime: "Inazuma Eleven", dubbed: ["أبطال الكرة"] },
    ["أبطال الكرة", "ابطال كره", "ابطال الكرة", "inazuma eleven", "inazuma"]),
  A("The Prince of Tennis", ["anime", "dubbed", "manga"], { anime: "The Prince of Tennis", dubbed: ["نبيل التنس"], manga: "Prince of Tennis" },
    ["نبيل التنس", "أمير التنس", "prince of tennis", "tennis no oujisama"]),
  A("Mashle", ["anime", "manga"], { anime: "Mashle", manga: "Mashle" },
    ["ما شيل", "ماشيل", "ماشل", "mashle", "mashle magic and muscles"]),
  A("Akatsuki no Yona", ["anime", "dubbed", "manga"], { anime: "Akatsuki no Yona", dubbed: ["فجر يونا", "Akatsuki no Yona"], manga: "Akatsuki no Yona" },
    ["فجر يونا", "يونا", "akatsuki no yona", "yona of the dawn"]),
  A("Black Clover", ["anime", "dubbed", "manga"], { anime: "Black Clover", dubbed: ["بلاك كلوفر"], manga: "Black Clover" },
    ["بلاك كلوفر", "المشبك الأسود", "البرسيم الأسود", "black clover"]),
  A("Teenage Mutant Ninja Turtles", ["dubbed"], { dubbed: ["سلاحف النينجا", "Ninja Turtles"] },
    ["سلاحف نينجا", "سلاحف النينجا", "teenage mutant ninja turtles", "ninja turtles", "tmnt"]),
  A("Samurai Jack", ["dubbed"], { dubbed: ["ساموراي جاك"] },
    ["ساموراي جاك", "samurai jack"]),
  A("Mechamato", ["dubbed"], { dubbed: ["المنقذ والآليات", "المنقذ والاليات"] },
    ["المنقذ والآليات", "المنقذ والاليات", "mechamato"]),
  A("Winx Club", ["dubbed"], { dubbed: ["نادي وينكس", "Winx"] },
    ["نادي وينكس", "وينكس", "winx club", "winx"]),
  A("Totally Spies", ["dubbed"], { dubbed: ["الجاسوسات"] },
    ["الجاسوسات", "totally spies"]),
  A("My Little Pony", ["dubbed"], { dubbed: ["ماي ليتل بوني", "My Little Pony"] },
    ["ماي ليتل بوني", "المهر الصغير", "my little pony", "mlp"]),
  A("Doraemon", ["anime", "dubbed", "manga"], { anime: "Doraemon", dubbed: ["دورايمون"], manga: "Doraemon" },
    ["دورايمون", "عبقور", "doraemon"]),
  A("Jewelpet", ["dubbed"], { dubbed: ["رنين الجواهر", "Jewelpet"] },
    ["رنين الجواهر", "jewelpet", "jewel pet"]),
  A("Slugterra", ["dubbed"], { dubbed: ["سلغتيرا", "Slugterra"] },
    ["سلغتيرا", "slugterra"]),
  A("D.Gray-man", ["anime", "dubbed", "manga"], { anime: "D.Gray-man", dubbed: ["دي جراي مان", "D.Gray-man"], manga: "D.Gray-man" },
    ["دي جراي مان", "d.gray-man", "d gray man", "dgrayman"]),
  A("Belle and Sebastian", ["dubbed"], { dubbed: ["بيل وسبستيان"] },
    ["بيل وسبستيان", "belle and sebastian"]),
  A("Pippi Longstocking", ["dubbed"], { dubbed: ["بيبي الشقية", "Pippi"] },
    ["بيبي الشقية", "pippi longstocking", "pippi"]),
  A("Sendokai Champions", ["dubbed"], { dubbed: ["تحدي أبطال السندوكاي", "Sendokai"] },
    ["تحدي أبطال السندوكاي", "السندوكاي", "sendokai champions", "sendokai"]),
  A("Detective Conan", ["anime", "dubbed", "manga"], { anime: "Detective Conan", dubbed: ["المحقق كونان", "كونان"], manga: "Detective Conan" },
    ["المحقق كونان", "كونان", "detective conan", "case closed", "meitantei conan"]),
  A("One Piece", ["anime", "dubbed", "manga"], { anime: "One Piece", dubbed: ["ون بيس"], manga: "One Piece" },
    ["ون بيس", "وان بيس", "ون بيسي", "one piece", "لوفي"]),
  A("Naruto", ["anime", "dubbed", "manga"], { anime: "Naruto", dubbed: ["ناروتو"], manga: "Naruto" },
    ["ناروتو", "naruto", "boruto", "بوروتو"]),
  A("Dragon Ball", ["anime", "dubbed", "manga"], { anime: "Dragon Ball", dubbed: ["دراغون بول"], manga: "Dragon Ball" },
    ["دراغون بول", "دراجون بول", "dragon ball", "dragonball", "غوكو"]),
  A("Bleach", ["anime", "dubbed", "manga"], { anime: "Bleach", dubbed: ["بليتش"], manga: "Bleach" },
    ["بليتش", "bleach", "إيتشيغو"]),
  A("Jujutsu Kaisen", ["anime", "dubbed", "manga"], { anime: "Jujutsu Kaisen", dubbed: ["جوجوتسو كايسن"], manga: "Jujutsu Kaisen" },
    ["جوجوتسو كايسن", "جوجوتسو", "jujutsu kaisen", "jjk"]),
  A("Solo Leveling", ["anime", "dubbed", "manga"], { anime: "Solo Leveling", dubbed: ["سولو ليفلينج"], manga: "Solo Leveling" },
    ["سولو ليفلينج", "سولو لفلينج", "solo leveling", "ore dake level up"]),
  A("Fairy Tail", ["anime", "dubbed", "manga"], { anime: "Fairy Tail", dubbed: ["فيري تيل"], manga: "Fairy Tail" },
    ["فيري تيل", "ذيل الجنية", "fairy tail"]),
  A("Tokyo Ghoul", ["anime", "dubbed", "manga"], { anime: "Tokyo Ghoul", dubbed: ["توكيو غول"], manga: "Tokyo Ghoul" },
    ["توكيو غول", "طوكيو غول", "tokyo ghoul"]),
  A("Re:Zero", ["anime", "manga"], { anime: "Re:Zero", manga: "Re:Zero" },
    ["ريزيرو", "ري زيرو", "re:zero", "rezero"]),
  A("Sword Art Online", ["anime", "dubbed", "manga"], { anime: "Sword Art Online", dubbed: ["سورد آرت أونلاين"], manga: "Sword Art Online" },
    ["سورد آرت أونلاين", "سوورد آرت أونلاين", "sword art online", "sao"]),
  A("Fullmetal Alchemist", ["anime", "dubbed", "manga"], { anime: "Fullmetal Alchemist", dubbed: ["الخيميائي الفولاذي"], manga: "Fullmetal Alchemist" },
    ["فول ميتال", "الخيميائي الفولاذي", "fullmetal alchemist", "fma"]),
  A("Death Note", ["anime", "dubbed", "manga"], { anime: "Death Note", dubbed: ["مذكرة الموت"], manga: "Death Note" },
    ["ديث نوت", "مذكرة الموت", "death note"]),
  A("Pokemon", ["anime", "dubbed"], { anime: "Pokemon", dubbed: ["بوكيمون"] },
    ["بوكيمون", "pokemon", "pokémon"]),
  A("Yu-Gi-Oh", ["anime", "dubbed"], { anime: "Yu-Gi-Oh", dubbed: ["يوغي"] },
    ["يوغي", "يو غي يو", "yu-gi-oh", "yugioh"]),
  A("Digimon", ["anime", "dubbed"], { anime: "Digimon", dubbed: ["أبطال الديجيتال"] },
    ["أبطال الديجيتال", "ديجيمون", "digimon"]),
  A("Captain Tsubasa", ["anime", "dubbed", "manga"], { anime: "Captain Tsubasa", dubbed: ["كابتن ماجد"], manga: "Captain Tsubasa" },
    ["كابتن ماجد", "captain tsubasa", "tsubasa"]),
  A("SpongeBob", ["dubbed"], { dubbed: ["سبونج بوب"] },
    ["سبونج بوب", "سبونجبوب", "spongebob", "sponge bob"]),
  A("Tom and Jerry", ["dubbed"], { dubbed: ["توم وجيري"] },
    ["توم وجيري", "tom and jerry", "tom & jerry"]),
  A("Gumball", ["dubbed"], { dubbed: ["غامبول"] },
    ["غامبول", "عالم غامبول", "gumball", "the amazing world of gumball"]),
  A("Adventure Time", ["dubbed"], { dubbed: ["وقت المغامرة"] },
    ["وقت المغامرة", "adventure time"]),
  A("Avatar The Last Airbender", ["dubbed"], { dubbed: ["أفاتار", "Avatar"] },
    ["أفاتار اسطورة انج", "اسطورة انج", "avatar the last airbender", "avatar aang"]),
  A("Yo-kai Watch", ["anime", "dubbed", "manga"], { anime: "Yo-kai Watch", dubbed: ["يوكاي واتش", "Yo-kai Watch"], manga: "Yo-kai Watch" },
    ["يوكاي واتش", "يو كاي واتش", "yo-kai watch", "youkai watch", "yokai watch"]),
  A("Chainsaw Man", ["anime", "manga"], { anime: "Chainsaw Man", manga: "Chainsaw Man" },
    ["تشينسو مان", "رجل المنشار", "chainsaw man"]),
  A("Spy x Family", ["anime", "dubbed", "manga"], { anime: "Spy x Family", dubbed: ["سباي فاميلي"], manga: "Spy x Family" },
    ["سباي فاميلي", "spy x family", "spy family"]),
  A("Frieren", ["anime", "manga"], { anime: "Frieren", manga: "Frieren" },
    ["فريرين", "frieren", "sousou no frieren"]),
  A("Berserk", ["anime", "manga"], { anime: "Berserk", manga: "Berserk" },
    ["بيرسيرك", "berserk", "غاتس"]),
  A("Mob Psycho 100", ["anime", "dubbed", "manga"], { anime: "Mob Psycho 100", dubbed: ["موب سايكو"], manga: "Mob Psycho 100" },
    ["موب سايكو", "mob psycho", "mob psycho 100"]),
  A("Dr Stone", ["anime", "dubbed", "manga"], { anime: "Dr. Stone", dubbed: ["دكتور ستون"], manga: "Dr. Stone" },
    ["دكتور ستون", "dr stone", "dr. stone"]),
  A("Mushoku Tensei", ["anime", "manga"], { anime: "Mushoku Tensei", manga: "Mushoku Tensei" },
    ["موشوكو تنسي", "تناسخ العاطل", "mushoku tensei"]),
  A("That Time I Got Reincarnated as a Slime", ["anime", "manga"], { anime: "That Time I Got Reincarnated as a Slime", manga: "Reincarnated as a Slime" },
    ["سلايم", "ريمورو", "reincarnated as a slime", "tensei shitara slime"]),
  A("Kaiju No 8", ["anime", "manga"], { anime: "Kaiju No. 8", manga: "Kaiju No. 8" },
    ["كايجو 8", "كايجو رقم 8", "kaiju no 8", "kaiju no. 8"]),
  A("Dandadan", ["anime", "manga"], { anime: "Dandadan", manga: "Dandadan" },
    ["دان دا دان", "داندادان", "dandadan"]),
  A("Haikyuu", ["anime", "dubbed", "manga"], { anime: "Haikyuu", dubbed: ["هايكيو"], manga: "Haikyuu" },
    ["هايكيو", "haikyuu", "haikyu"]),
  A("Slam Dunk", ["anime", "dubbed", "manga"], { anime: "Slam Dunk", dubbed: ["سلام دانك"], manga: "Slam Dunk" },
    ["سلام دانك", "slam dunk"]),
  A("Gintama", ["anime", "manga"], { anime: "Gintama", manga: "Gintama" },
    ["غينتاما", "جينتاما", "gintama"]),
  A("Inuyasha", ["anime", "dubbed", "manga"], { anime: "Inuyasha", dubbed: ["إينوياشا"], manga: "Inuyasha" },
    ["إينوياشا", "انوياشا", "inuyasha"]),
];

const GENERIC_WORDS = new Set([
  "انمي", "أنمي", "كرتون", "فيلم", "افلام", "أفلام", "مسلسل", "مدبلج", "مترجم",
  "مدبلجه", "مترجمه", "الحلقه", "حلقه", "الموسم", "موسم", "الجزء", "جزء",
  "anime", "cartoon", "movie", "film", "series", "dubbed", "subbed", "episode",
  "season", "part", "the", "a", "an", "of", "and",
]);

export function normalizeSearchText(value) {
  let s = String(value || "").normalize("NFKC").toLowerCase();
  s = s.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  s = s.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)));
  s = s
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/[ىی]/g, "ي")
    .replace(/ک/g, "ك")
    .replace(/گ/g, "ك")
    .replace(/ؤ/g, "و")
    .replace(/[ئ]/g, "ي")
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s;
}

export function stripGenericSearchWords(value) {
  let s = normalizeSearchText(value);
  // Attached Arabic qualifier: مدبلجakatsuki / مترجمnaruto
  s = s.replace(/^(مدبلج|مترجم)(?=[a-z])/, "");
  // Season/episode markers and years carry no title identity.
  s = s.replace(/\b(?:s|season|الموسم|موسم)\s*\d+\b/g, " ");
  s = s.replace(/\b(?:e|ep|episode|الحلقه|حلقه)\s*\d+\b/g, " ");
  s = s.replace(/\b(?:19|20)\d{2}\b/g, " ");
  const words = s.split(" ").filter(Boolean);
  const kept = words.filter((w, i) => {
    if (!GENERIC_WORDS.has(w)) return true;
    // Keep a generic word only when it is the whole query.
    return words.length === 1;
  });
  return kept.join(" ").replace(/\s+/g, " ").trim() || s;
}

const compact = (s) => normalizeSearchText(s).replace(/\s+/g, "");

const ALIAS_INDEX = [];
for (const entry of SEARCH_ALIASES) {
  for (const alias of entry.aliases) {
    ALIAS_INDEX.push({ entry, key: stripGenericSearchWords(alias), compactKey: compact(alias) });
  }
}
ALIAS_INDEX.sort((a, b) => b.key.length - a.key.length);

/** Resolve a user query to a known work, or null. Longest alias wins. */
export function resolveSearchAlias(query) {
  const cleaned = stripGenericSearchWords(query);
  if (!cleaned) return null;
  const cleanedCompact = compact(cleaned);
  for (const { entry, key, compactKey } of ALIAS_INDEX) {
    if (cleaned === key || cleanedCompact === compactKey) return entry;
  }
  // Phrase inside a longer query, e.g. افلام كرتون الدعسوقه والقط الاسود.
  for (const { entry, key } of ALIAS_INDEX) {
    if (key.length >= 4 && (` ${cleaned} `).includes(` ${key} `)) return entry;
  }
  return null;
}

const STOP_TOKENS = new Set(["the", "a", "an", "of", "and", "no", "x", "في", "من", "الى", "علي", "ال"]);

function significantTokens(text) {
  return normalizeSearchText(text)
    .split(" ")
    .filter((t) => t.length >= 2 && !STOP_TOKENS.has(t) && !/^\d+$/.test(t));
}

/**
 * Relevance gate for catalog rows. A row passes when its title/slug shares
 * a distinctive token with the query or with the resolved canonical title.
 * Pure numbers never count, so "بن 10" cannot match every "10th" manhwa.
 */
export function isRelevantSearchResult(query, entry, ...titleFields) {
  const haystack = normalizeSearchText(titleFields.filter(Boolean).join(" "));
  if (!haystack) return false;
  const hayCompact = haystack.replace(/\s+/g, "");
  const needles = new Set();
  for (const t of significantTokens(stripGenericSearchWords(query))) needles.add(t);
  if (entry) {
    for (const t of significantTokens(entry.canonical)) needles.add(t);
    for (const alias of entry.aliases) {
      for (const t of significantTokens(alias)) needles.add(t);
    }
    if (hayCompact.includes(compact(entry.canonical))) return true;
  }
  const hayTokens = new Set(haystack.split(" "));
  if (entry) {
    // Known work: require the full canonical/alias phrase, or every
    // significant canonical token. One shared word (Hunter, Saga, Titan)
    // is not enough and pulled unrelated catalog rows before.
    const phrases = [entry.canonical, ...entry.aliases];
    for (const phrase of phrases) {
      const np = normalizeSearchText(phrase);
      const phraseTokens = np.split(" ").filter(Boolean);
      // A lone Latin word (cyberpunk, hunter) inside a longer canonical
      // title is not identity; multi-word phrases and full titles are.
      if (phraseTokens.length < 2 && np !== normalizeSearchText(entry.canonical)) continue;
      if (np.length >= 4 && haystack.includes(np)) return true;
      if (np.length >= 4 && haystack.split(" ").includes(np.replace(/\s+/g, ""))) return true;
    }
    const canonTokens = [...new Set(significantTokens(entry.canonical))];
    const canonWords = normalizeSearchText(entry.canonical).split(" ").filter(Boolean);
    if (canonTokens.length >= 2 && canonTokens.every((t) => hayTokens.has(t))) return true;
    if (canonTokens.length === 1 && canonWords.length === 1 && hayTokens.has(canonTokens[0])) return true;
    // Distinctive single-word Arabic aliases (الدعسوقة، هنتر، يونا).
    for (const alias of entry.aliases) {
      const toks = significantTokens(alias);
      if (toks.length === 1 && /[\u0600-\u06FF]/.test(toks[0]) && toks[0].length >= 5 && hayTokens.has(toks[0])) return true;
    }
    return false;
  }
  if (!needles.size) return true;
  for (const t of needles) {
    if (hayTokens.has(t)) return true;
    if (t.length >= 4 && haystack.includes(t)) return true;
  }
  return false;
}
