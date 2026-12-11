/**
 * Pure, unit-tested domain logic for Anime NOVA Smart Discovery & Organization:
 * 1. Watch & Read Order builder (graph traversal + curated franchise overrides)
 * 2. Anime -> Manga/Manhwa Chapter Bridge (curated mappings + fuzzy catalog matching)
 * 3. Spoiler-Free Previous-Seasons Recap builder (strictly PREQUEL ancestors only)
 * 4. Custom Lists validation & normalization
 */

export const CUSTOM_LIST_ICONS = Object.freeze([
  "folder-outline",
  "heart-outline",
  "star-outline",
  "flame-outline",
  "bookmark-outline",
  "sparkles-outline",
  "trophy-outline",
  "book-outline",
  "film-outline",
  "moon-outline",
]);

export const CUSTOM_LIST_COLORS = Object.freeze([
  "#8B5CF6",
  "#06B6D4",
  "#EC4899",
  "#F59E0B",
  "#10B981",
  "#EF4444",
  "#3B82F6",
  "#A855F7",
]);

export const MAX_CUSTOM_LISTS = 30;
export const MAX_ITEMS_PER_LIST = 250;

export function stripHtml(raw) {
  return String(raw || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function normalizeTitleForMatch(raw) {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(season\s*\d+|part\s*\d+|cour\s*\d+|\d+(?:st|nd|rd|th)\s+season|the\s+final\s+season|final\s+season|the\s+animation|tv|ova|ona|movie)\b/gi, " ")
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatDateSortKey(node) {
  const sd = node?.startDate || {};
  const y = Number(sd.year || node?.seasonYear || 9999);
  const m = Number(sd.month || 12);
  const d = Number(sd.day || 31);
  return y * 10000 + m * 100 + d;
}

const FORMAT_LABELS_AR = {
  TV: "مسلسل",
  TV_SHORT: "حلقات قصيرة",
  MOVIE: "فيلم",
  SPECIAL: "حلقة خاصة",
  OVA: "أوفا (OVA)",
  ONA: "أونا (ONA)",
  MANGA: "مانجا",
  ONE_SHOT: "ون شوت",
  NOVEL: "رواية خفيفة",
};

const RELATION_LABELS_AR = {
  PREQUEL: "موسم سابق",
  SEQUEL: "تكملة",
  SIDE_STORY: "قصة جانبية",
  SPIN_OFF: "عمل مشتق",
  ALTERNATIVE: "نسخة بديلة",
  PARENT: "العمل الأصلي",
  SUMMARY: "ملخص",
  ADAPTATION: "العمل المقتبس منه",
  OTHER: "مرتبط",
};

/**
 * Curated chronological watch-order overrides for notoriously tricky franchises.
 * Each array lists ordered AniList anime IDs with optional Arabic step notes.
 */
export const CURATED_WATCH_ORDERS = Object.freeze([
  {
    franchise: "Fate Series (مسار Fate الأساسي)",
    ids: [
      { id: 10087, note: "البداية الزمنية — Fate/Zero (الموسم 1)" },
      { id: 11741, note: "Fate/Zero (الموسم 2)" },
      { id: 19603, note: "Fate/stay night: Unlimited Blade Works (الموسم 1)" },
      { id: 20792, note: "Fate/stay night: Unlimited Blade Works (الموسم 2)" },
      { id: 20791, note: "فيلم Heaven's Feel I" },
      { id: 21718, note: "فيلم Heaven's Feel II" },
      { id: 21719, note: "فيلم Heaven's Feel III" },
    ],
  },
  {
    franchise: "Monogatari Series (ترتيب الرواية الموصى به)",
    ids: [
      { id: 5081, note: "Bakemonogatari — نقطة البداية" },
      { id: 9260, note: "Kizumonogatari I" },
      { id: 21399, note: "Kizumonogatari II" },
      { id: 21400, note: "Kizumonogatari III" },
      { id: 11597, note: "Nisemonogatari" },
      { id: 15689, note: "Nekomonogatari Black" },
      { id: 17074, note: "Monogatari Series: Second Season" },
      { id: 20593, note: "Hanamonogatari" },
      { id: 20918, note: "Tsukimonogatari" },
      { id: 21262, note: "Owarimonogatari" },
      { id: 21520, note: "Koyomimonogatari" },
      { id: 21745, note: "Owarimonogatari 2nd Season" },
      { id: 100815, note: "Zoku Owarimonogatari" },
    ],
  },
  {
    franchise: "Attack on Titan (هجوم العمالقة)",
    ids: [
      { id: 16498, note: "الموسم 1" },
      { id: 20958, note: "الموسم 2" },
      { id: 99147, note: "الموسم 3 — الجزء الأول" },
      { id: 104578, note: "الموسم 3 — الجزء الثاني" },
      { id: 110277, note: "الموسم الأخير — الجزء الأول" },
      { id: 131681, note: "الموسم الأخير — الجزء الثاني" },
      { id: 146984, note: "الموسم الأخير — الحلقتان الخاصتان (النهاية)" },
    ],
  },
  {
    franchise: "Demon Slayer (قاتل الشياطين)",
    ids: [
      { id: 101922, note: "الموسم 1" },
      { id: 112151, note: "فيلم قطار اللانهاية (أو آرك القطار في الموسم 2)" },
      { id: 142329, note: "الموسم 2 — آرك حي الترفيه" },
      { id: 145139, note: "الموسم 3 — آرك قرية صانعي السيوف" },
      { id: 166240, note: "الموسم 4 — آرك تدريب الهاشيرا" },
    ],
  },
  {
    franchise: "Jujutsu Kaisen (جوجوتسو كايسن)",
    ids: [
      { id: 113415, note: "الموسم 1" },
      { id: 131573, note: "فيلم Jujutsu Kaisen 0 (أحداث سابقة يُنصح بمشاهدتها بعد الموسم 1)" },
      { id: 145064, note: "الموسم 2 (الماضي الخفي + شيبويا)" },
    ],
  },
  {
    franchise: "Steins;Gate",
    ids: [
      { id: 9253, note: "Steins;Gate (المسلسل الأصلي)" },
      { id: 10863, note: "حلقة الأوفا (OVA)" },
      { id: 11577, note: "فيلم Load Region of Déjà Vu" },
      { id: 21127, note: "Steins;Gate 0 (المسار البديل المكمّل)" },
    ],
  },
]);

/**
 * Curated high-accuracy Anime -> Manga/Manhwa chapter bridge table.
 * Keyed by AniList Anime ID.
 * - seasonEndChapter: exact chapter to start reading after finishing the season
 * - startChapter: chapter where this anime season starts (used to estimate mid-season episodes)
 * - episodes: total episodes in this season
 * - mangaTitles: canonical search titles to match inside Anime NOVA's manga/manhwa catalog
 * - mediaKind: "manhwa" | "manga"
 */
export const CURATED_ANIME_MANGA_BRIDGES = Object.freeze({
  // Solo Leveling
  151807: { startChapter: 1, seasonEndChapter: 46, episodes: 12, mediaKind: "manhwa", mangaTitles: ["Solo Leveling", "Ore dake Level Up na Ken", "سولو ليفلينج"], note: "نهاية الموسم 1 تقابل الفصل 45 — ابدأ من الفصل 46" },
  176496: { startChapter: 46, seasonEndChapter: 111, episodes: 13, mediaKind: "manhwa", mangaTitles: ["Solo Leveling", "Ore dake Level Up na Ken", "سولو ليفلينج"], note: "نهاية الموسم 2 (آرك جزيرة جيجو) تقابل الفصل 110 — ابدأ من الفصل 111" },
  // Jujutsu Kaisen
  113415: { startChapter: 1, seasonEndChapter: 64, episodes: 24, mediaKind: "manga", mangaTitles: ["Jujutsu Kaisen", "جوجوتسو كايسن"], note: "نهاية الموسم 1 تقابل الفصل 63 — ابدأ من الفصل 64" },
  145064: { startChapter: 65, seasonEndChapter: 138, episodes: 23, mediaKind: "manga", mangaTitles: ["Jujutsu Kaisen", "جوجوتسو كايسن"], note: "نهاية الموسم 2 (شيبويا) تقابل الفصل 137 — ابدأ من الفصل 138" },
  // Demon Slayer
  101922: { startChapter: 1, seasonEndChapter: 54, episodes: 26, mediaKind: "manga", mangaTitles: ["Kimetsu no Yaiba", "Demon Slayer", "قاتل الشياطين"], note: "نهاية الموسم 1 تقابل الفصل 53 — ابدأ من الفصل 54" },
  112151: { startChapter: 54, seasonEndChapter: 70, episodes: 1, mediaKind: "manga", mangaTitles: ["Kimetsu no Yaiba", "Demon Slayer"], note: "بعد فيلم قطار اللانهاية ابدأ من الفصل 70" },
  142329: { startChapter: 70, seasonEndChapter: 98, episodes: 11, mediaKind: "manga", mangaTitles: ["Kimetsu no Yaiba", "Demon Slayer"], note: "نهاية حي الترفيه تقابل الفصل 97 — ابدأ من الفصل 98" },
  145139: { startChapter: 98, seasonEndChapter: 128, episodes: 11, mediaKind: "manga", mangaTitles: ["Kimetsu no Yaiba", "Demon Slayer"], note: "نهاية قرية صانعي السيوف تقابل الفصل 127 — ابدأ من الفصل 128" },
  166240: { startChapter: 128, seasonEndChapter: 140, episodes: 8, mediaKind: "manga", mangaTitles: ["Kimetsu no Yaiba", "Demon Slayer"], note: "نهاية تدريب الهاشيرا تقابل الفصل 139 — ابدأ من الفصل 140 (قلعة اللانهاية)" },
  // Chainsaw Man
  127230: { startChapter: 1, seasonEndChapter: 39, episodes: 12, mediaKind: "manga", mangaTitles: ["Chainsaw Man", "رجل المنشار"], note: "نهاية الموسم 1 تقابل الفصل 38 — ابدأ من الفصل 39" },
  // Blue Lock
  137822: { startChapter: 1, seasonEndChapter: 95, episodes: 24, mediaKind: "manga", mangaTitles: ["Blue Lock", "بلو لوك"], note: "نهاية الموسم 1 تقابل الفصل 94 — ابدأ من الفصل 95" },
  163146: { startChapter: 95, seasonEndChapter: 150, episodes: 14, mediaKind: "manga", mangaTitles: ["Blue Lock", "بلو لوك"], note: "نهاية الموسم 2 (مباراة U-20) تقابل الفصل 149 — ابدأ من الفصل 150" },
  // Dandadan
  171018: { startChapter: 1, seasonEndChapter: 34, episodes: 12, mediaKind: "manga", mangaTitles: ["Dandadan", "DAN DA DAN", "داندادان"], note: "نهاية الموسم 1 تقابل الفصل 33 — ابدأ من الفصل 34" },
  // Kaiju No. 8
  153288: { startChapter: 1, seasonEndChapter: 39, episodes: 12, mediaKind: "manga", mangaTitles: ["Kaiju No. 8", "Kaijuu 8-gou", "كايجو رقم 8"], note: "نهاية الموسم 1 تقابل الفصل 38 — ابدأ من الفصل 39" },
  // Frieren
  154587: { startChapter: 1, seasonEndChapter: 61, episodes: 28, mediaKind: "manga", mangaTitles: ["Sousou no Frieren", "Frieren", "فريرين"], note: "نهاية الموسم 1 تقابل الفصل 60 — ابدأ من الفصل 61" },
  // Oshi no Ko
  150672: { startChapter: 1, seasonEndChapter: 41, episodes: 11, mediaKind: "manga", mangaTitles: ["Oshi no Ko"], note: "نهاية الموسم 1 تقابل الفصل 40 — ابدأ من الفصل 41" },
  166531: { startChapter: 41, seasonEndChapter: 81, episodes: 13, mediaKind: "manga", mangaTitles: ["Oshi no Ko"], note: "نهاية الموسم 2 تقابل الفصل 80 — ابدأ من الفصل 81" },
  // Vinland Saga
  101348: { startChapter: 1, seasonEndChapter: 55, episodes: 24, mediaKind: "manga", mangaTitles: ["Vinland Saga", "فينلاند ساغا"], note: "نهاية الموسم 1 تقابل الفصل 54 — ابدأ من الفصل 55" },
  136430: { startChapter: 55, seasonEndChapter: 101, episodes: 24, mediaKind: "manga", mangaTitles: ["Vinland Saga", "فينلاند ساغا"], note: "نهاية الموسم 2 تقابل الفصل 100 — ابدأ من الفصل 101" },
  // Tower of God
  115230: { startChapter: 1, seasonEndChapter: 79, episodes: 13, mediaKind: "manhwa", mangaTitles: ["Tower of God", "Kami no Tou", "برج الإله"], note: "نهاية الموسم 1 تقابل نهاية الموسم الأول للمانهوا — ابدأ من الموسم 2 (الفصل 80)" },
  153406: { startChapter: 80, seasonEndChapter: 190, episodes: 26, mediaKind: "manhwa", mangaTitles: ["Tower of God", "Kami no Tou", "برج الإله"], note: "نهاية الموسم 2 تقابل الفصل 190 تقريباً" },
  // Sakamoto Days
  177709: { startChapter: 1, seasonEndChapter: 38, episodes: 11, mediaKind: "manga", mangaTitles: ["Sakamoto Days", "أيام ساكاموتو"], note: "نهاية الجزء الأول تقابل الفصل 37 — ابدأ من الفصل 38" },
  // Mashle
  151801: { startChapter: 1, seasonEndChapter: 40, episodes: 12, mediaKind: "manga", mangaTitles: ["Mashle"], note: "نهاية الموسم 1 تقابل الفصل 39 — ابدأ من الفصل 40" },
  166610: { startChapter: 40, seasonEndChapter: 75, episodes: 12, mediaKind: "manga", mangaTitles: ["Mashle"], note: "نهاية الموسم 2 تقابل الفصل 74 — ابدأ من الفصل 75" },
  // Wind Breaker
  163270: { startChapter: 1, seasonEndChapter: 42, episodes: 13, mediaKind: "manga", mangaTitles: ["Wind Breaker", "ويند بريكر"], note: "نهاية الموسم 1 تقابل الفصل 41 — ابدأ من الفصل 42" },
  // Hell's Paradise
  128893: { startChapter: 1, seasonEndChapter: 45, episodes: 13, mediaKind: "manga", mangaTitles: ["Jigokuraku", "Hell's Paradise"], note: "نهاية الموسم 1 تقابل الفصل 44 — ابدأ من الفصل 45" },
  // Black Clover
  97940: { startChapter: 1, seasonEndChapter: 270, episodes: 170, mediaKind: "manga", mangaTitles: ["Black Clover", "بلاك كلوفر"], note: "نهاية الحلقة 170 تقابل الفصل 270" },
  // Hunter x Hunter (2011)
  11061: { startChapter: 1, seasonEndChapter: 340, episodes: 148, mediaKind: "manga", mangaTitles: ["Hunter x Hunter", "هنتر x هنتر"], note: "نهاية الأنمي (الحلقة 148) تقابل الفصل 339 — ابدأ من الفصل 340" },
  // Tokyo Revengers
  120120: { startChapter: 1, seasonEndChapter: 74, episodes: 24, mediaKind: "manga", mangaTitles: ["Tokyo Revengers", "طوكيو ريفنجرز"], note: "نهاية الموسم 1 تقابل الفصل 73 — ابدأ من الفصل 74" },
  142853: { startChapter: 74, seasonEndChapter: 122, episodes: 13, mediaKind: "manga", mangaTitles: ["Tokyo Revengers"], note: "نهاية الموسم 2 تقابل الفصل 121 — ابدأ من الفصل 122" },
  163329: { startChapter: 122, seasonEndChapter: 186, episodes: 13, mediaKind: "manga", mangaTitles: ["Tokyo Revengers"], note: "نهاية الموسم 3 (تينجيكو) تقابل الفصل 185 — ابدأ من الفصل 186" },
  // Spy x Family
  140960: { startChapter: 1, seasonEndChapter: 18, episodes: 12, mediaKind: "manga", mangaTitles: ["Spy x Family", "SPY×FAMILY"], note: "نهاية الجزء 1 تقابل الفصل 17 — ابدأ من الفصل 18" },
  142838: { startChapter: 18, seasonEndChapter: 39, episodes: 13, mediaKind: "manga", mangaTitles: ["Spy x Family", "SPY×FAMILY"], note: "نهاية الموسم 1 كامل تقابل الفصل 38 — ابدأ من الفصل 39" },
  158927: { startChapter: 39, seasonEndChapter: 60, episodes: 12, mediaKind: "manga", mangaTitles: ["Spy x Family", "SPY×FAMILY"], note: "نهاية الموسم 2 تقابل الفصل 59 — ابدأ من الفصل 60" },
  // Shangri-La Frontier
  151970: { startChapter: 1, seasonEndChapter: 59, episodes: 25, mediaKind: "manga", mangaTitles: ["Shangri-La Frontier"], note: "نهاية الموسم 1 تقابل الفصل 58 — ابدأ من الفصل 59" },
  // Dr. Stone
  105333: { startChapter: 1, seasonEndChapter: 60, episodes: 24, mediaKind: "manga", mangaTitles: ["Dr. Stone", "دكتور ستون"], note: "نهاية الموسم 1 تقابل الفصل 59 — ابدأ من الفصل 60" },
  113936: { startChapter: 60, seasonEndChapter: 84, episodes: 11, mediaKind: "manga", mangaTitles: ["Dr. Stone"], note: "نهاية الموسم 2 تقابل الفصل 83 — ابدأ من الفصل 84" },
  // The Apothecary Diaries
  161645: { startChapter: 1, seasonEndChapter: 41, episodes: 24, mediaKind: "manga", mangaTitles: ["Kusuriya no Hitorigoto", "The Apothecary Diaries"], note: "نهاية الموسم 1 تقابل الفصل 40 — ابدأ من الفصل 41" },
  // Blue Box
  170942: { startChapter: 1, seasonEndChapter: 81, episodes: 25, mediaKind: "manga", mangaTitles: ["Ao no Hako", "Blue Box"], note: "نهاية الموسم 1 تقابل الفصل 80 — ابدأ من الفصل 81" },
  // Berserk (1997)
  33: { startChapter: 1, seasonEndChapter: 88, episodes: 25, mediaKind: "manga", mangaTitles: ["Berserk", "بيرسيرك"], note: "يُنصح بالقراءة من الفصل 1 أو الإكمال من الفصل 88 بعد الخسوف" },
  // Vagabond / Kingdom / Haikyuu
  20464: { startChapter: 1, seasonEndChapter: 72, episodes: 25, mediaKind: "manga", mangaTitles: ["Haikyuu!!", "Haikyu!!", "هايكيو"], note: "نهاية الموسم 1 تقابل الفصل 71 — ابدأ من الفصل 72" },
  // Bleach TYBW
  116674: { startChapter: 480, seasonEndChapter: 543, episodes: 13, mediaKind: "manga", mangaTitles: ["Bleach", "بليتش"], note: "نهاية الجزء 1 من حرب الألف عام تقابل الفصل 542 — ابدأ من الفصل 543" },
  159322: { startChapter: 543, seasonEndChapter: 610, episodes: 13, mediaKind: "manga", mangaTitles: ["Bleach", "بليتش"], note: "نهاية الجزء 2 تقابل الفصل 609 — ابدأ من الفصل 610" },
  // Attack on Titan
  16498: { startChapter: 1, seasonEndChapter: 34, episodes: 25, mediaKind: "manga", mangaTitles: ["Shingeki no Kyojin", "Attack on Titan"], note: "نهاية الموسم 1 تقابل الفصل 33 — ابدأ من الفصل 34" },
  20958: { startChapter: 34, seasonEndChapter: 51, episodes: 12, mediaKind: "manga", mangaTitles: ["Shingeki no Kyojin", "Attack on Titan"], note: "نهاية الموسم 2 تقابل الفصل 50 — ابدأ من الفصل 51" },
  99147: { startChapter: 51, seasonEndChapter: 73, episodes: 12, mediaKind: "manga", mangaTitles: ["Shingeki no Kyojin", "Attack on Titan"], note: "نهاية الموسم 3 ج1 تقابل الفصل 72 — ابدأ من الفصل 73" },
  104578: { startChapter: 73, seasonEndChapter: 91, episodes: 10, mediaKind: "manga", mangaTitles: ["Shingeki no Kyojin", "Attack on Titan"], note: "نهاية الموسم 3 ج2 تقابل الفصل 90 — ابدأ من الفصل 91" },
  // The Beginning After the End
  183161: { startChapter: 1, seasonEndChapter: 45, episodes: 12, mediaKind: "manhwa", mangaTitles: ["The Beginning After the End", "TBATE", "البداية بعد النهاية"], note: "يمكنك متابعة المانهوا من الفصول الأولى لتجربة كاملة أو من الفصل 45" },
  // Omniscient Reader / Lookism / God of High School
  116006: { startChapter: 1, seasonEndChapter: 113, episodes: 13, mediaKind: "manhwa", mangaTitles: ["The God of High School", "God of High School"], note: "نهاية الموسم 1 تقابل الفصل 112 — ابدأ من الفصل 113" },
  158530: { startChapter: 1, seasonEndChapter: 28, episodes: 8, mediaKind: "manhwa", mangaTitles: ["Lookism", "لوكيسم"], note: "نهاية الموسم 1 تقابل الفصل 27 — ابدأ من الفصل 28" },
  // My Hero Academia
  21459: { startChapter: 1, seasonEndChapter: 22, episodes: 13, mediaKind: "manga", mangaTitles: ["Boku no Hero Academia", "My Hero Academia"], note: "نهاية الموسم 1 تقابل الفصل 21 — ابدأ من الفصل 22" },
  // One Punch Man
  21087: { startChapter: 1, seasonEndChapter: 38, episodes: 12, mediaKind: "manga", mangaTitles: ["One Punch Man", "One-Punch Man", "ون بنش مان"], note: "نهاية الموسم 1 تقابل الفصل 37 — ابدأ من الفصل 38" },
  97668: { startChapter: 38, seasonEndChapter: 85, episodes: 12, mediaKind: "manga", mangaTitles: ["One Punch Man", "One-Punch Man", "ون بنش مان"], note: "نهاية الموسم 2 تقابل الفصل 84 — ابدأ من الفصل 85" },
});

/**
 * Build chronological Watch Order + Extras + Read Order from a map of AniList nodes.
 * @param {number} currentId
 * @param {Map<number, any>} nodesById - map of AniList Media nodes (ANIME & MANGA)
 */
export function buildWatchAndReadOrder(currentId, nodesById) {
  const numId = Number(currentId);
  const currentNode = nodesById.get(numId);
  const allNodes = Array.from(nodesById.values());

  // 1. Check curated franchise override first
  const curatedMatch = CURATED_WATCH_ORDERS.find((c) => c.ids.some((x) => x.id === numId));
  if (curatedMatch) {
    const steps = [];
    for (let i = 0; i < curatedMatch.ids.length; i++) {
      const entry = curatedMatch.ids[i];
      const node = nodesById.get(entry.id);
      steps.push({
        order: i + 1,
        id: entry.id,
        title: node?.title?.english || node?.title?.romaji || entry.note,
        romaji: node?.title?.romaji || "",
        cover: node?.coverImage?.large || node?.coverImage?.medium || "",
        format: node?.format || "TV",
        formatAr: FORMAT_LABELS_AR[node?.format || "TV"] || (node?.format || "أنمي"),
        year: node?.seasonYear || node?.startDate?.year || null,
        episodes: node?.episodes || null,
        score: node?.averageScore ? Number((node.averageScore / 10).toFixed(1)) : null,
        isCurrent: entry.id === numId,
        note: entry.note,
        relationType: entry.id === numId ? "CURRENT" : "MAIN",
      });
    }

    const mainSet = new Set(curatedMatch.ids.map((x) => x.id));
    const extras = allNodes
      .filter((n) => n && n.type === "ANIME" && !mainSet.has(n.id))
      .sort((a, b) => formatDateSortKey(a) - formatDateSortKey(b))
      .slice(0, 12)
      .map((n) => ({
        id: n.id,
        title: n.title?.english || n.title?.romaji || "",
        romaji: n.title?.romaji || "",
        cover: n.coverImage?.large || n.coverImage?.medium || "",
        format: n.format || "SPECIAL",
        formatAr: FORMAT_LABELS_AR[n.format] || n.format || "إضافي",
        year: n.seasonYear || n.startDate?.year || null,
        episodes: n.episodes || null,
        score: n.averageScore ? Number((n.averageScore / 10).toFixed(1)) : null,
        relationAr: RELATION_LABELS_AR[n._relationFromCurrent] || "عمل مرتبط",
      }));

    const readOrder = extractReadOrder(allNodes);

    return {
      currentId: numId,
      curated: true,
      franchiseTitle: curatedMatch.franchise,
      steps,
      extras,
      readOrder,
    };
  }

  // 2. General graph traversal: follow PREQUEL <-> SEQUEL chain around currentId
  const animeNodes = new Map();
  for (const n of allNodes) {
    if (n && n.type === "ANIME") animeNodes.set(n.id, n);
  }

  // Build directed PREQUEL -> SEQUEL edges
  const nextMap = new Map(); // id -> Set<sequelId>
  const prevMap = new Map(); // id -> Set<prequelId>
  const addLink = (a, b) => {
    if (!animeNodes.has(a) || !animeNodes.has(b) || a === b) return;
    if (!nextMap.has(a)) nextMap.set(a, new Set());
    if (!prevMap.has(b)) prevMap.set(b, new Set());
    nextMap.get(a).add(b);
    prevMap.get(b).add(a);
  };

  for (const node of animeNodes.values()) {
    const edges = node.relations?.edges || [];
    for (const e of edges) {
      const target = e?.node;
      if (!target || target.type !== "ANIME") continue;
      if (e.relationType === "SEQUEL") addLink(node.id, target.id);
      if (e.relationType === "PREQUEL") addLink(target.id, node.id);
    }
  }

  // BFS in undirected PREQUEL/SEQUEL component containing currentId
  const mainComp = new Set();
  if (animeNodes.has(numId)) {
    const q = [numId];
    mainComp.add(numId);
    while (q.length > 0) {
      const cur = q.shift();
      for (const nxt of nextMap.get(cur) || []) {
        if (!mainComp.has(nxt)) { mainComp.add(nxt); q.push(nxt); }
      }
      for (const prv of prevMap.get(cur) || []) {
        if (!mainComp.has(prv)) { mainComp.add(prv); q.push(prv); }
      }
    }
  }

  // Topological sort (Kahn) with chronological tie-breaking
  const inDegree = new Map();
  for (const id of mainComp) {
    let deg = 0;
    for (const p of prevMap.get(id) || []) {
      if (mainComp.has(p)) deg++;
    }
    inDegree.set(id, deg);
  }

  const orderedIds = [];
  const remaining = new Set(mainComp);
  while (remaining.size > 0) {
    const ready = Array.from(remaining)
      .filter((id) => (inDegree.get(id) || 0) === 0)
      .sort((a, b) => formatDateSortKey(animeNodes.get(a)) - formatDateSortKey(animeNodes.get(b)));

    const pick =
      ready.length > 0
        ? ready[0]
        : Array.from(remaining).sort((a, b) => formatDateSortKey(animeNodes.get(a)) - formatDateSortKey(animeNodes.get(b)))[0];

    orderedIds.push(pick);
    remaining.delete(pick);
    for (const nxt of nextMap.get(pick) || []) {
      if (remaining.has(nxt)) {
        inDegree.set(nxt, Math.max(0, (inDegree.get(nxt) || 0) - 1));
      }
    }
  }

  const steps = orderedIds.map((id, idx) => {
    const n = animeNodes.get(id);
    const fmt = n?.format || "TV";
    return {
      order: idx + 1,
      id,
      title: n?.title?.english || n?.title?.romaji || "",
      romaji: n?.title?.romaji || "",
      cover: n?.coverImage?.large || n?.coverImage?.medium || "",
      format: fmt,
      formatAr: FORMAT_LABELS_AR[fmt] || fmt,
      year: n?.seasonYear || n?.startDate?.year || null,
      episodes: n?.episodes || null,
      score: n?.averageScore ? Number((n.averageScore / 10).toFixed(1)) : null,
      isCurrent: id === numId,
      note: idx === 0 ? "نقطة البداية" : id === numId ? "الجزء الحالي" : "",
      relationType: id === numId ? "CURRENT" : "MAIN",
    };
  });

  const extras = Array.from(animeNodes.values())
    .filter((n) => !mainComp.has(n.id))
    .sort((a, b) => formatDateSortKey(a) - formatDateSortKey(b))
    .slice(0, 12)
    .map((n) => ({
      id: n.id,
      title: n.title?.english || n.title?.romaji || "",
      romaji: n.title?.romaji || "",
      cover: n.coverImage?.large || n.coverImage?.medium || "",
      format: n.format || "SPECIAL",
      formatAr: FORMAT_LABELS_AR[n.format] || n.format || "إضافي",
      year: n.seasonYear || n.startDate?.year || null,
      episodes: n.episodes || null,
      score: n.averageScore ? Number((n.averageScore / 10).toFixed(1)) : null,
      relationAr: RELATION_LABELS_AR[n._relationFromCurrent] || "قصة جانبية / فيلم",
    }));

  const readOrder = extractReadOrder(allNodes);

  return {
    currentId: numId,
    curated: false,
    franchiseTitle: currentNode?.title?.english || currentNode?.title?.romaji || "",
    steps,
    extras,
    readOrder,
  };
}

function extractReadOrder(allNodes) {
  const seen = new Set();
  const out = [];
  for (const n of allNodes) {
    if (!n || n.type !== "MANGA" || seen.has(n.id)) continue;
    seen.add(n.id);
    const isManhwa = n.countryOfOrigin === "KR" || n.countryOfOrigin === "CN";
    const fmt = n.format === "NOVEL" ? "رواية خفيفة" : isManhwa ? "مانهوا" : "مانجا";
    out.push({
      anilistId: n.id,
      title: n.title?.english || n.title?.romaji || "",
      romaji: n.title?.romaji || "",
      cover: n.coverImage?.large || n.coverImage?.medium || "",
      format: n.format || "MANGA",
      formatAr: fmt,
      chapters: n.chapters || null,
      volumes: n.volumes || null,
      year: n.startDate?.year || null,
      countryOfOrigin: n.countryOfOrigin || null,
    });
  }
  return out.sort((a, b) => (a.year || 9999) - (b.year || 9999));
}

/**
 * Match candidate titles against Anime NOVA's live manga/manhwa catalog rows.
 */
export function matchCatalogMangaByTitles(candidateTitles, catalogItems) {
  const cleanTargets = (candidateTitles || [])
    .map(normalizeTitleForMatch)
    .filter((t) => t.length >= 2);
  if (cleanTargets.length === 0 || !Array.isArray(catalogItems) || catalogItems.length === 0) {
    return null;
  }

  let best = null;
  let bestScore = 0;

  for (const item of catalogItems) {
    if (!item || !item.id) continue;
    const itemTitles = [
      item.title,
      item.titleAr,
      item.titleEn,
      item.english,
      item.romaji,
      item.name,
      ...(Array.isArray(item.altTitles) ? item.altTitles : []),
    ]
      .map(normalizeTitleForMatch)
      .filter((t) => t.length >= 2);

    for (const target of cleanTargets) {
      for (const cand of itemTitles) {
        let score = 0;
        if (cand === target) {
          score = 100;
        } else if (cand.includes(target) || target.includes(cand)) {
          const ratio = Math.min(cand.length, target.length) / Math.max(cand.length, target.length);
          if (ratio >= 0.55) score = 70 + Math.round(ratio * 25);
        } else {
          const tWords = new Set(target.split(" ").filter((w) => w.length >= 2));
          const cWords = new Set(cand.split(" ").filter((w) => w.length >= 2));
          if (tWords.size > 0 && cWords.size > 0) {
            let inter = 0;
            for (const w of tWords) if (cWords.has(w)) inter++;
            const jaccard = inter / (tWords.size + cWords.size - inter);
            if (jaccard >= 0.6) score = Math.round(jaccard * 80);
          }
        }
        if (score > bestScore) {
          bestScore = score;
          best = item;
        }
      }
    }
  }

  return bestScore >= 65 ? best : null;
}

/**
 * Resolve exact or estimated chapter bridge for an anime + episode number.
 */
export function resolveMangaChapterBridge({ animeId, episode, totalEpisodes, animeTitles, adaptationTitles, catalogItems }) {
  const numId = Number(animeId);
  const ep = Number(episode) || 0;
  const curated = CURATED_ANIME_MANGA_BRIDGES[numId] || null;

  const searchTitles = [
    ...(curated?.mangaTitles || []),
    ...(adaptationTitles || []),
    ...(animeTitles || []),
  ].filter(Boolean);

  const matchedManga = matchCatalogMangaByTitles(searchTitles, catalogItems);
  if (!matchedManga && !curated) {
    return { found: false, exact: false, manga: null, targetChapter: null, seasonEndChapter: null, chapterNote: "" };
  }

  let targetChapter = null;
  let exact = false;
  let chapterNote = "";

  if (curated) {
    const epsTotal = Number(totalEpisodes) || curated.episodes || 12;
    if (ep <= 0 || ep >= epsTotal) {
      targetChapter = curated.seasonEndChapter;
      exact = true;
      chapterNote = curated.note;
    } else {
      const span = Math.max(1, curated.seasonEndChapter - curated.startChapter);
      const est = Math.max(curated.startChapter, Math.round(curated.startChapter + (ep / epsTotal) * span));
      targetChapter = est;
      exact = false;
      chapterNote = `الفصل التقديري بعد الحلقة ${ep} هو الفصل ${est} (ونهاية الموسم تقابل الفصل ${curated.seasonEndChapter})`;
    }
  } else {
    chapterNote = "افتح المانجا/المانهوا المقابلة مباشرة داخل التطبيق لإكمال القصة";
  }

  return {
    found: Boolean(matchedManga),
    exact,
    mediaKind: curated?.mediaKind || (matchedManga?.type === "manhwa" || matchedManga?.origin === "kr" ? "manhwa" : "manga"),
    manga: matchedManga
      ? {
          id: String(matchedManga.id),
          title: String(matchedManga.titleAr || matchedManga.title || matchedManga.name || ""),
          cover: String(matchedManga.cover || matchedManga.image || matchedManga.poster || ""),
          type: String(matchedManga.type || "manga"),
        }
      : null,
    targetChapter,
    seasonEndChapter: curated?.seasonEndChapter || null,
    chapterNote,
  };
}

/**
 * Build a strictly spoiler-free previous-seasons recap (Option A).
 * Only includes strict PREQUEL ancestors — NEVER current season or sequels.
 */
export function buildSpoilerFreeRecap(prequelNodesChronological) {
  if (!Array.isArray(prequelNodesChronological) || prequelNodesChronological.length === 0) {
    return { hasRecap: false, seasons: [], characters: [] };
  }

  const seasons = prequelNodesChronological.map((n, idx) => ({
    order: idx + 1,
    id: n.id,
    title: n.titleAr || n.title?.english || n.title?.romaji || "",
    romaji: n.title?.romaji || "",
    cover: n.coverImage?.large || n.coverImage?.medium || "",
    year: n.seasonYear || n.startDate?.year || null,
    episodes: n.episodes || null,
    synopsisAr: stripHtml(n.descriptionAr || n.description || ""),
  }));

  const seenChars = new Set();
  const characters = [];
  for (const n of prequelNodesChronological) {
    const edges = n.characters?.edges || [];
    for (const e of edges) {
      if (e?.role !== "MAIN") continue;
      const c = e.node;
      if (!c?.id || seenChars.has(c.id)) continue;
      seenChars.add(c.id);
      characters.push({
        id: c.id,
        name: c.name?.full || c.name?.native || "",
        image: c.image?.large || c.image?.medium || "",
      });
      if (characters.length >= 8) break;
    }
    if (characters.length >= 8) break;
  }

  return {
    hasRecap: seasons.some((s) => s.synopsisAr.length > 0) || characters.length > 0,
    seasons,
    characters,
  };
}

/**
 * Validate and sanitize a custom list name/icon/color.
 */
export function sanitizeCustomListInput(raw) {
  const name = String(raw?.name ?? "")
    .replace(/[\r\n\t<>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
  if (name.length < 1) {
    return { ok: false, error: "اسم القائمة مطلوب (1 إلى 40 حرفاً)" };
  }
  const icon = CUSTOM_LIST_ICONS.includes(raw?.icon) ? raw.icon : CUSTOM_LIST_ICONS[0];
  const color = CUSTOM_LIST_COLORS.includes(raw?.color) ? raw.color : CUSTOM_LIST_COLORS[0];
  return { ok: true, name, icon, color };
}

export function normalizeCustomListItem(raw) {
  const itemId = String(raw?.itemId ?? raw?.id ?? "").trim().slice(0, 120);
  const title = String(raw?.title ?? "").replace(/[\r\n<>]+/g, " ").trim().slice(0, 160);
  if (!itemId || !title) {
    return { ok: false, error: "بيانات العمل غير مكتملة" };
  }
  const allowedTypes = new Set(["anime", "manga", "manhwa", "dubbed", "film", "drama", "animation", "movie", "series"]);
  const mediaType = allowedTypes.has(String(raw?.mediaType || "anime"))
    ? String(raw.mediaType || "anime")
    : "anime";
  const titleAr = raw?.titleAr ? String(raw.titleAr).replace(/[\r\n<>]+/g, " ").trim().slice(0, 160) : undefined;
  const cover = typeof raw?.cover === "string" && raw.cover.trim().length <= 1024 ? raw.cover.trim() : "";
  const score = typeof raw?.score === "number" && Number.isFinite(raw.score) ? Number(raw.score.toFixed(1)) : null;
  const routeRaw = typeof raw?.route === "string" ? raw.route.trim() : "";
  const route = routeRaw.length <= 300 && /^\/(film|animation|stardima-title|stardima-servers|anime|dubbed|aw-dubbed|manga)(\/|\?|$)/.test(routeRaw)
    ? routeRaw
    : undefined;
  return {
    ok: true,
    item: {
      itemId,
      mediaType,
      title,
      ...(titleAr ? { titleAr } : {}),
      cover,
      score,
      ...(route ? { route } : {}),
      addedAt: Date.now(),
    },
  };
}
