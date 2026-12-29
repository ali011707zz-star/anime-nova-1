import { Router, type Request, type Response } from "express";
import { logger } from "../lib/logger.js";
import { getKnownArabicAnimeTitle } from "../lib/arabicAnimeTitles.js";
import { checkRateLimit, getClientIp } from "../lib/security.js";
import {
  buildSpoilerFreeRecap,
  buildWatchAndReadOrder,
  CURATED_ANIME_MANGA_BRIDGES,
  CURATED_WATCH_ORDERS,
  resolveMangaChapterBridge,
  stripHtml,
} from "../lib/animeDiscoveryLogic.mjs";

const router = Router();

const ANILIST_ENDPOINT = "https://graphql.anilist.co";
const LOCAL_PORT = Number(process.env.PORT || 5000);

// Bounded in-memory caches (TTL-based) to keep responses fast and avoid AniList 429s
const CACHE_TTL_24H = 24 * 60 * 60 * 1000;
const CACHE_TTL_15M = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 400;

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const watchOrderCache = new Map<number, CacheEntry<any>>();
const recapCache = new Map<number, CacheEntry<any>>();
const bridgeCache = new Map<string, CacheEntry<any>>();
const randomPoolCache = new Map<string, CacheEntry<any[]>>();
const popularCharsCache = new Map<string, CacheEntry<any>>();
const characterBioArCache = new Map<number, CacheEntry<{ id: number; descriptionAr: string | null; descriptionEn: string | null; translated: boolean }>>();
const characterDetailCache = new Map<number, CacheEntry<any>>();
const CACHE_TTL_2H = 2 * 60 * 60 * 1000;
const CACHE_TTL_1H = 60 * 60 * 1000;
const arTranslateCache = new Map<string, string>();

function setBoundedCache<K, V>(map: Map<K, CacheEntry<V>>, key: K, data: V, ttlMs: number): void {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
  map.set(key, { data, expiresAt: Date.now() + ttlMs });
}

function getBoundedCache<K, V>(map: Map<K, CacheEntry<V>>, key: K): V | null {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    map.delete(key);
    return null;
  }
  return hit.data;
}

async function queryAniList(query: string, variables: Record<string, any>): Promise<any | null> {
  // Provider 1: Local /api/anilist proxy (has shared cache + proxy fallback + retry)
  try {
    const res = await fetch(`http://127.0.0.1:${LOCAL_PORT}/api/anilist`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-internal": "1",
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const json: any = await res.json();
      if (json?.data) return json.data;
    }
  } catch {}

  // Provider 2: Direct AniList GraphQL fallback
  try {
    const res = await fetch(ANILIST_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "AnimeNOVA/2.0",
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const json: any = await res.json();
    return json?.data ?? null;
  } catch (err: any) {
    logger.warn({ err: err?.message }, "[discover] AniList query failed");
    return null;
  }
}

async function translateToArabicLight(rawText: string): Promise<string> {
  const clean = stripHtml(rawText).slice(0, 700);
  if (!clean) return "";
  if (/[\u0600-\u06FF]/.test(clean) && !/[a-zA-Z]{20,}/.test(clean)) return clean;

  const cached = arTranslateCache.get(clean);
  if (cached) return cached;

  const storeCache = (val: string): string => {
    if (arTranslateCache.size > 500) {
      const first = arTranslateCache.keys().next().value;
      if (first) arTranslateCache.delete(first);
    }
    arTranslateCache.set(clean, val);
    return val;
  };

  // Provider 1: Local multi-provider /api/anime/translate (Postgres cache + node-google-translator + googletrans + MyMemory)
  try {
    const qs = new URLSearchParams({ from: "en", to: "ar", kind: "synopsis", text: clean });
    const res = await fetch(`http://127.0.0.1:${LOCAL_PORT}/api/anime/translate?${qs.toString()}`, {
      headers: { "x-internal": "1", Accept: "application/json" },
      signal: AbortSignal.timeout(7_000),
    });
    if (res.ok) {
      const data: any = await res.json();
      const t = String(data?.translated || "").trim();
      if (t && /[\u0600-\u06FF]/.test(t)) return storeCache(t);
    }
  } catch {}

  // Provider 2: Google Translate direct
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ar&dt=t&q=${encodeURIComponent(clean)}`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(5_500),
    });
    if (res.ok) {
      const data: any = await res.json();
      const translated = Array.isArray(data?.[0])
        ? data[0].map((part: any) => (Array.isArray(part) ? String(part[0] || "") : "")).join("").trim()
        : "";
      if (translated && /[\u0600-\u06FF]/.test(translated)) return storeCache(translated);
    }
  } catch {}

  // Provider 3: MyMemory fallback
  try {
    const mm = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean.slice(0, 480))}&langpair=en|ar`;
    const res = await fetch(mm, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const data: any = await res.json();
      const translated = String(data?.responseData?.translatedText || "").trim();
      if (translated && /[\u0600-\u06FF]/.test(translated)) return storeCache(translated);
    }
  } catch {}

  return clean;
}

async function fetchLocalMangaCatalog(params: { source: "manga" | "manhwa"; page?: number; search?: string; genre?: string }): Promise<any[]> {
  try {
    const qs = new URLSearchParams();
    qs.set("source", params.source);
    if (params.page) qs.set("page", String(params.page));
    if (params.search) qs.set("search", params.search);
    if (params.genre) qs.set("genre", params.genre);
    const res = await fetch(`http://127.0.0.1:${LOCAL_PORT}/api/manga/catalog?${qs.toString()}`, {
      headers: { "x-internal": "1", Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    const data: any = await res.json();
    return Array.isArray(data?.items) ? data.items : [];
  } catch {
    return [];
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   1. RANDOM PICKER ("فاجئني بعمل") — GET /api/discover/random
   Query: mediaType=all|anime|manhwa|manga & genre=Action|Mystery|... & exclude=id1,id2
═══════════════════════════════════════════════════════════════════════════ */
const ALLOWED_ANIME_GENRES = new Set([
  "Action", "Adventure", "Comedy", "Drama", "Fantasy", "Horror",
  "Mystery", "Psychological", "Romance", "Sci-Fi", "Slice of Life",
  "Sports", "Supernatural", "Thriller",
]);

const ANIME_RANDOM_QUERY = `
query ($page: Int, $genre: String, $minScore: Int) {
  Page(page: $page, perPage: 50) {
    media(
      type: ANIME,
      genre: $genre,
      isAdult: false,
      averageScore_greater: $minScore,
      sort: [POPULARITY_DESC, SCORE_DESC]
    ) {
      id
      title { romaji english }
      coverImage { extraLarge large }
      bannerImage
      averageScore
      episodes
      seasonYear
      format
      genres
      description(asHtml: false)
    }
  }
}
`;

const CURATED_FALLBACK_ANIME = [
  { id: 16498, title: "Attack on Titan", titleAr: "هجوم العمالقة", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx16498-73IhOXpJZiMF.jpg", score: 8.5, episodes: 25, year: 2013, genres: ["Action", "Drama", "Fantasy", "Mystery"], synopsisAr: "يعيش البشر خلف أسوار شاهقة لحماية أنفسهم من عمالقة غامضين، حتى ينهار السور ويبدأ إيرين رحلة كشف الحقيقة والانتقام." },
  { id: 1535, title: "Death Note", titleAr: "مذكرة الموت", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1535-4r88a1tsBEIz.jpg", score: 8.4, episodes: 37, year: 2006, genres: ["Mystery", "Psychological", "Supernatural", "Thriller"], synopsisAr: "يعثر الطالب العبقري لايت ياغامي على مذكرة غامضة تقتل كل من يُكتب اسمه فيها، لتبدأ معركة ذكاء مشوقة مع المحقق الأسطوري إل." },
  { id: 113415, title: "JUJUTSU KAISEN", titleAr: "جوجوتسو كايسن", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx113415-bbBWj4pEFseh.jpg", score: 8.5, episodes: 24, year: 2020, genres: ["Action", "Drama", "Supernatural"], synopsisAr: "يبتلع يوجي إيتادوري إصبعاً ملعوناً لحماية أصدقائه فيتشارك جسده مع ملك اللعنات سوكونا، وينضم إلى مدرسة السحرة لمواجهة الأرواح الملعونة." },
  { id: 151807, title: "Solo Leveling", titleAr: "سولو ليفلينغ (ارتقاء منفرد)", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx151807-it355ZgzquSi.png", score: 8.3, episodes: 12, year: 2024, genres: ["Action", "Adventure", "Fantasy"], synopsisAr: "بعد نجاته من زنزانة مزدوجة قاتلة، يحصل أضعف صياد في العالم سونغ جين-وو على نظام غامض يسمح له وحدَه برفع مستواه بلا حدود." },
  { id: 154587, title: "Frieren: Beyond Journey's End", titleAr: "فريرن: ما بعد نهاية الرحلة", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx154587-g5a21462511f.jpg", score: 9.1, episodes: 28, year: 2023, genres: ["Adventure", "Drama", "Fantasy"], synopsisAr: "بعد هزيمة ملك الشياطين، تنطلق الساحرة الخالدة فريرن في رحلة هادئة ومؤثرة لفهم معنى الحياة والوقت والذكريات مع رفاق جدد." },
  { id: 9253, title: "Steins;Gate", titleAr: "شتاينز غيت", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx9253-7pdcVzQSkTiT.jpg", score: 8.9, episodes: 24, year: 2011, genres: ["Drama", "Psychological", "Sci-Fi", "Thriller"], synopsisAr: "يكتشف عالم غريب الأطوار وأصدقاؤه طريقة لإرسال رسائل إلى الماضي، لكن العبث بالزمن يجرّهم إلى مؤامرة خطيرة تهدد حياة من يحبون." },
  { id: 101922, title: "Demon Slayer: Kimetsu no Yaiba", titleAr: "قاتل الشياطين", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx101922-PEn1CTc93blC.jpg", score: 8.4, episodes: 26, year: 2019, genres: ["Action", "Adventure", "Drama", "Fantasy", "Supernatural"], synopsisAr: "بعد مقتل عائلته وتحوّل أخته نيزوكو إلى شيطانة، ينضم تانجيرو إلى فيلق قاتلي الشياطين بحثاً عن علاج يعيدها بشرية." },
  { id: 11061, title: "Hunter x Hunter (2011)", titleAr: "القناص (هانتر × هانتر)", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx11061-sIpBprNRfzCe.png", score: 8.9, episodes: 148, year: 2011, genres: ["Action", "Adventure", "Fantasy"], synopsisAr: "ينطلق الفتى غون في مغامرة كبرى لاجتياز اختبار الصيادين والعثور على والده، برفقة أصدقاء أوفياء في عالم مليء بالقدرات والأسرار." },
  { id: 5114, title: "Fullmetal Alchemist: Brotherhood", titleAr: "الخيميائي الفولاذي: الأخوة", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx5114-KJTQz9AIm6Wk.jpg", score: 9.0, episodes: 64, year: 2009, genres: ["Action", "Adventure", "Drama", "Fantasy"], synopsisAr: "يبحث الشقيقان إدوارد وألفونس إلريك عن حجر الفلاسفة لاستعادة جسديهما بعد محاولة خيميائية محرّمة، ليكتشفا مؤامرة تهز الدولة." },
  { id: 140960, title: "SPY x FAMILY", titleAr: "عائلة الجاسوس", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx140960-vN39AmOWrVB5.jpg", score: 8.4, episodes: 12, year: 2022, genres: ["Action", "Comedy", "Slice of Life"], synopsisAr: "لتنفيذ مهمة سرية تحفظ السلام، يكوّن جاسوس محترف عائلة مزيفة مع قاتلة مأجورة وطفلة تقرأ الأفكار دون أن يعلم أحد سر الآخر." },
  { id: 101348, title: "Vinland Saga", titleAr: "فينلاند ساغا", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx101348-2b1yB64J2jT1.jpg", score: 8.7, episodes: 24, year: 2019, genres: ["Action", "Adventure", "Drama"], synopsisAr: "ملحمة تاريخية مؤثرة عن الفتى ثورفين الذي يكرّس حياته للانتقام من قاتل والده بين الفايكنغ، قبل أن يكتشف معنى السلام الحقيقي." },
  { id: 20954, title: "A Silent Voice", titleAr: "صوت صامت", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx20954-UMb6Kl7ZL8Ke.jpg", score: 8.8, episodes: 1, year: 2016, genres: ["Drama", "Romance"], synopsisAr: "يحاول شاب نادم على تنمره القديم التكفير عن خطئه وبناء صداقة صادقة مع فتاة صمّاء في قصة إنسانية مؤثرة عن التسامح." },
  { id: 19, title: "Monster", titleAr: "الوحش (مونستر)", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx19-ham53GsLjBSv.jpg", score: 8.8, episodes: 74, year: 2004, genres: ["Drama", "Horror", "Mystery", "Psychological", "Thriller"], synopsisAr: "ينقذ الجرّاح العبقري كينزو تينما حياة طفل صغير، ليكتشف بعد سنوات أن ذلك الطفل أصبح قاتلاً متسلسلاً غامضاً يطارده في أنحاء ألمانيا." },
  { id: 20464, title: "Haikyuu!!", titleAr: "هايكيو!!", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx20464-eW7Zbyxr74XG.jpg", score: 8.4, episodes: 25, year: 2014, genres: ["Comedy", "Drama", "Sports"], synopsisAr: "رغم قصر قامته، يحلم هيناتا بأن يصبح نجم كرة الطائرة وينضم إلى فريق كاراسونو بجانب منافسه العبقري كاغياما." },
  { id: 137822, title: "BLUE LOCK", titleAr: "القفل الأزرق (بلو لوك)", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx137822-4d04628c1607.jpg", score: 8.1, episodes: 24, year: 2022, genres: ["Action", "Drama", "Sports"], synopsisAr: "يجمع مشروع سري 300 مهاجم شاب في منشأة مغلقة لصناعة أعظم مهاجم أناني يقود اليابان للفوز بكأس العالم." },
  { id: 11111, title: "Another", titleAr: "آخر (أناذر)", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx11111-Y4QqxX8j1445.jpg", score: 7.4, episodes: 12, year: 2012, genres: ["Horror", "Mystery", "Supernatural", "Thriller"], synopsisAr: "ينتقل طالب جديد إلى فصل دراسي تحيط به لعنة غامضة ووفيات مرعبة، ويحاول مع فتاة غامضة كشف سر الطالب الإضافي قبل فوات الأوان." },
  { id: 21519, title: "Your Name.", titleAr: "اسمك (كيمي نو نا وا)", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx21519-XIr3PeczUjjF.png", score: 8.6, episodes: 1, year: 2016, genres: ["Drama", "Romance", "Supernatural"], synopsisAr: "يتبادل شاب من طوكيو وفتاة من قرية ريفية جسديهما بشكل غامض أثناء النوم، وتقودهما الرسائل المتبادلة لاكتشاف سر يتعلق بالزمن." },
  { id: 145139, title: "Blue Box", titleAr: "الصندوق الأزرق", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx145139-930797848195.jpg", score: 8.2, episodes: 25, year: 2024, genres: ["Romance", "Slice of Life", "Sports"], synopsisAr: "تجمع الصدفة لاعب كرة الريشة تايكي ونجمة كرة السلة تشيناتسو تحت سقف واحد في قصة شبابية دافئة بين الطموح الرياضي والمشاعر الصادقة." },
  { id: 21087, title: "One-Punch Man", titleAr: "رجل اللكمة الواحدة", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx21087-2OkwiCCgSC4F.jpg", score: 8.3, episodes: 12, year: 2015, genres: ["Action", "Comedy", "Sci-Fi", "Supernatural"], synopsisAr: "سايتاما بطل خارق بلغ من القوة حداً يجعله يهزم أي خصم بلكمة واحدة فقط، فيبحث بملل عن خصم حقيقي يعيد إليه حماس القتال." },
  { id: 1575, title: "Code Geass", titleAr: "كود غياس", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1575-ZJYlg8gnvM6I.jpg", score: 8.6, episodes: 25, year: 2006, genres: ["Action", "Drama", "Psychological", "Sci-Fi", "Thriller"], synopsisAr: "يحصل الأمير المنفي لولوش على قوة غامضة تفرض الطاعة المطلقة، فيقود ثورة ذكية متخفياً لتحرير اليابان وتغيير العالم." },
  { id: 101921, title: "Kaguya-sama: Love is War", titleAr: "كاغويا-ساما: الحب حرب", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx101921-Vcdoy2d26d1c.jpg", score: 8.3, episodes: 12, year: 2019, genres: ["Comedy", "Psychological", "Romance"], synopsisAr: "معركة عقول كوميدية بين رئيس مجلس الطلبة ونائبته، حيث يحاول كل منهما إجبار الآخر على الاعتراف بحبه أولاً." },
  { id: 21355, title: "Re:ZERO", titleAr: "ري:زيرو - بدء الحياة في عالم آخر", cover: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx21355-I37iK5T2A6sI.jpg", score: 8.1, episodes: 25, year: 2016, genres: ["Action", "Adventure", "Drama", "Fantasy", "Psychological", "Thriller"], synopsisAr: "ينتقل سوبارو فجأة إلى عالم خيالي ويكتشف قدرته المؤلمة على العودة بالزمن عند الموت، فيستخدمها لإنقاذ من يحب من مصائر قاتلة." },
];

router.get("/discover/random", async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`disc_rand:${ip}`, 60, 60_000)) {
    res.status(429).json({ error: "طلبات كثيرة، حاول بعد لحظات" });
    return;
  }

  const rawType = String(req.query.mediaType || "all").toLowerCase();
  const mediaType: "all" | "anime" | "manhwa" | "manga" =
    rawType === "anime" || rawType === "manhwa" || rawType === "manga" ? rawType : "all";

  const rawGenre = String(req.query.genre || "").trim();
  const genre = ALLOWED_ANIME_GENRES.has(rawGenre) ? rawGenre : undefined;

  const excludeSet = new Set(
    String(req.query.exclude || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 50),
  );

  let pickedType: "anime" | "manhwa" | "manga" =
    mediaType === "all"
      ? (["anime", "anime", "manhwa", "manga"][Math.floor(Math.random() * 4)] as any)
      : mediaType;

  try {
    if (pickedType === "manga" || pickedType === "manhwa") {
      const poolKey = `${pickedType}:${genre || "ALL"}`;
      let pool = getBoundedCache(randomPoolCache, poolKey);
      if (!pool || pool.length < 5) {
        const randPage = Math.floor(Math.random() * 3) + 1;
        let items = await fetchLocalMangaCatalog({ source: pickedType, page: randPage, genre });
        if (items.length === 0 && genre) {
          items = await fetchLocalMangaCatalog({ source: pickedType, page: 1, genre });
        }
        if (items.length === 0) {
          items = await fetchLocalMangaCatalog({ source: pickedType, page: 1 });
        }
        if (genre && items.length > 0) {
          const gLow = genre.toLowerCase();
          const filtered = items.filter((it: any) => {
            const gs = Array.isArray(it.genres) ? it.genres.map((x: any) => String(x).toLowerCase()) : [];
            return gs.some((x: string) => x.includes(gLow));
          });
          if (filtered.length >= 2) items = filtered;
        }
        pool = items.filter((it: any) => it && it.id && (it.title || it.titleAr));
        if (pool.length > 0) setBoundedCache(randomPoolCache, poolKey, pool, CACHE_TTL_15M);
      }

      if (pool && pool.length > 0) {
        const candidates = pool.filter((m: any) => !excludeSet.has(String(m.id)));
        const sourcePool = candidates.length > 0 ? candidates : pool;
        const picked = sourcePool[Math.floor(Math.random() * sourcePool.length)];
        const rawDesc = String(picked.descriptionAr || picked.description || "");
        const descAr = rawDesc ? await translateToArabicLight(rawDesc) : "";
        res.json({
          item: {
            id: String(picked.id),
            mediaType: pickedType,
            title: String(picked.title || picked.name || ""),
            titleAr: String(picked.titleAr || picked.title || picked.name || ""),
            romaji: String(picked.title || ""),
            cover: String(picked.cover || picked.image || picked.poster || ""),
            banner: String(picked.banner || ""),
            score: typeof picked.score === "number" ? Number(picked.score.toFixed(1)) : null,
            episodes: picked.chaptersCount || picked.chapters || null,
            year: picked.year || null,
            format: pickedType === "manhwa" ? "مانهوا" : "مانجا",
            genres: Array.isArray(picked.genres) ? picked.genres.slice(0, 4) : [],
            synopsisAr: descAr,
            route: `/manga/${encodeURIComponent(String(picked.id))}`,
          },
        });
        return;
      }

      if (mediaType === "all") {
        pickedType = "anime";
      } else {
        res.status(404).json({ error: "لم يُعثر على عمل مطابق حالياً، جرّب تصنيفاً آخر" });
        return;
      }
    }

    const poolKey = `anime:${genre || "ALL"}`;
    let pool = getBoundedCache(randomPoolCache, poolKey);
    if (!pool || pool.length < 10) {
      const randomPage = genre ? Math.floor(Math.random() * 3) + 1 : Math.floor(Math.random() * 6) + 1;
      let list: any[] = [];
      const r1 = await queryAniList(ANIME_RANDOM_QUERY, { page: randomPage, genre: genre || undefined, minScore: 68 });
      if (Array.isArray(r1?.Page?.media)) list = r1.Page.media;
      if (list.length === 0 && randomPage !== 1) {
        const r2 = await queryAniList(ANIME_RANDOM_QUERY, { page: 1, genre: genre || undefined, minScore: 65 });
        if (Array.isArray(r2?.Page?.media)) list = r2.Page.media;
      }
      if (list.length === 0 && genre) {
        const r3 = await queryAniList(ANIME_RANDOM_QUERY, { page: 1, genre, minScore: 50 });
        if (Array.isArray(r3?.Page?.media)) list = r3.Page.media;
      }
      if (list.length > 0) {
        pool = list;
        setBoundedCache(randomPoolCache, poolKey, pool, CACHE_TTL_15M);
      }
    }

    if (pool && pool.length > 0) {
      const candidates = pool.filter((m: any) => !excludeSet.has(String(m.id)));
      const sourcePool = candidates.length > 0 ? candidates : pool;
      const picked = sourcePool[Math.floor(Math.random() * sourcePool.length)];
      const engTitle = picked.title?.english || picked.title?.romaji || "";
      const arTitle = getKnownArabicAnimeTitle(Number(picked.id), picked.title?.english, picked.title?.romaji) || engTitle;
      const descAr = picked.description ? await translateToArabicLight(picked.description) : "";

      res.json({
        item: {
          id: String(picked.id),
          mediaType: "anime",
          title: engTitle,
          titleAr: arTitle,
          romaji: picked.title?.romaji || "",
          cover: picked.coverImage?.extraLarge || picked.coverImage?.large || "",
          banner: picked.bannerImage || "",
          score: picked.averageScore ? Number((picked.averageScore / 10).toFixed(1)) : null,
          episodes: picked.episodes || null,
          year: picked.seasonYear || null,
          format: picked.format || "TV",
          genres: Array.isArray(picked.genres) ? picked.genres.slice(0, 4) : [],
          synopsisAr: descAr,
          route: `/anime/${picked.id}`,
        },
      });
      return;
    }

    const genreMatched = genre
      ? CURATED_FALLBACK_ANIME.filter((a) => a.genres.includes(genre))
      : CURATED_FALLBACK_ANIME;
    const baseFallback = genreMatched.length > 0 ? genreMatched : CURATED_FALLBACK_ANIME;
    const unSeen = baseFallback.filter((a) => !excludeSet.has(String(a.id)));
    const finalList = unSeen.length > 0 ? unSeen : baseFallback;
    const fb = finalList[Math.floor(Math.random() * finalList.length)];
    res.json({
      item: {
        id: String(fb.id),
        mediaType: "anime",
        title: fb.title,
        titleAr: fb.titleAr,
        romaji: fb.title,
        cover: fb.cover,
        banner: "",
        score: fb.score,
        episodes: fb.episodes,
        year: fb.year,
        format: "TV",
        genres: fb.genres.slice(0, 4),
        synopsisAr: fb.synopsisAr,
        route: `/anime/${fb.id}`,
      },
    });
  } catch (err: any) {
    logger.error({ err: err?.message }, "[discover/random] failed");
    const fb = CURATED_FALLBACK_ANIME[Math.floor(Math.random() * CURATED_FALLBACK_ANIME.length)];
    res.json({
      item: {
        id: String(fb.id),
        mediaType: "anime",
        title: fb.title,
        titleAr: fb.titleAr,
        romaji: fb.title,
        cover: fb.cover,
        banner: "",
        score: fb.score,
        episodes: fb.episodes,
        year: fb.year,
        format: "TV",
        genres: fb.genres.slice(0, 4),
        synopsisAr: fb.synopsisAr,
        route: `/anime/${fb.id}`,
      },
    });
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   2. WATCH & READ ORDER — GET /api/anime/:id/watch-order
═══════════════════════════════════════════════════════════════════════════ */
const RELATIONS_BATCH_QUERY = `
query ($ids: [Int]) {
  Page(page: 1, perPage: 30) {
    media(id_in: $ids) {
      id
      type
      format
      countryOfOrigin
      seasonYear
      startDate { year month day }
      episodes
      chapters
      volumes
      averageScore
      title { romaji english }
      coverImage { large medium }
      relations {
        edges {
          relationType
          node {
            id
            type
            format
            countryOfOrigin
            seasonYear
            startDate { year month day }
            episodes
            chapters
            volumes
            averageScore
            title { romaji english }
            coverImage { large medium }
          }
        }
      }
    }
  }
}`;

router.get("/anime/:id/watch-order", async (req: Request, res: Response) => {
  const animeId = parseInt(String(req.params.id || ""), 10);
  if (!Number.isFinite(animeId) || animeId <= 0) {
    res.status(400).json({ error: "معرّف الأنمي غير صالح" });
    return;
  }

  const cached = getBoundedCache(watchOrderCache, animeId);
  if (cached) {
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.json(cached);
    return;
  }

  try {
    const nodesById = new Map<number, any>();

    // Check if part of a curated franchise so we fetch all curated IDs in 1 batch
    const curatedMatch = CURATED_WATCH_ORDERS.find((c) => c.ids.some((x) => x.id === animeId));
    const seedIds = curatedMatch
      ? Array.from(new Set([animeId, ...curatedMatch.ids.map((x) => x.id)]))
      : [animeId];

    // Hop 1: fetch seed node(s)
    const hop1 = await queryAniList(RELATIONS_BATCH_QUERY, { ids: seedIds });
    const hop1Media: any[] = hop1?.Page?.media || [];
    const nextIdsToFetch = new Set<number>();

    for (const m of hop1Media) {
      if (!m?.id) continue;
      nodesById.set(m.id, m);
      for (const e of m.relations?.edges || []) {
        const n = e?.node;
        if (!n?.id) continue;
        if (m.id === animeId) n._relationFromCurrent = e.relationType;
        if (!nodesById.has(n.id)) nodesById.set(n.id, n);
        if (n.type === "ANIME" && (e.relationType === "PREQUEL" || e.relationType === "SEQUEL")) {
          if (!seedIds.includes(n.id)) nextIdsToFetch.add(n.id);
        }
      }
    }

    // Hop 2: expand PREQUEL/SEQUEL chain (capped at 18 nodes for speed)
    if (!curatedMatch && nextIdsToFetch.size > 0) {
      const hop2Ids = Array.from(nextIdsToFetch).slice(0, 18);
      const hop2 = await queryAniList(RELATIONS_BATCH_QUERY, { ids: hop2Ids });
      const hop3Ids = new Set<number>();
      for (const m of hop2?.Page?.media || []) {
        if (!m?.id) continue;
        const prevRel = nodesById.get(m.id)?._relationFromCurrent;
        if (prevRel) m._relationFromCurrent = prevRel;
        nodesById.set(m.id, m);
        for (const e of m.relations?.edges || []) {
          const n = e?.node;
          if (!n?.id) continue;
          if (!nodesById.has(n.id)) nodesById.set(n.id, n);
          if (n.type === "ANIME" && (e.relationType === "PREQUEL" || e.relationType === "SEQUEL") && !nodesById.get(n.id)?.relations) {
            hop3Ids.add(n.id);
          }
        }
      }

      // Hop 3 (handles long multi-season franchises like 4-6 seasons)
      if (hop3Ids.size > 0) {
        const hop3 = await queryAniList(RELATIONS_BATCH_QUERY, { ids: Array.from(hop3Ids).slice(0, 15) });
        for (const m of hop3?.Page?.media || []) {
          if (!m?.id) continue;
          nodesById.set(m.id, m);
          for (const e of m.relations?.edges || []) {
            if (e?.node?.id && !nodesById.has(e.node.id)) {
              nodesById.set(e.node.id, e.node);
            }
          }
        }
      }
    }

    const result = buildWatchAndReadOrder(animeId, nodesById);
    if (nodesById.size > 0) {
      setBoundedCache(watchOrderCache, animeId, result, CACHE_TTL_24H);
    }
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.json(result);
  } catch (err: any) {
    logger.error({ err: err?.message, animeId }, "[discover/watch-order] failed");
    res.status(500).json({ error: "تعذر جلب ترتيب المشاهدة حالياً" });
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   3. SPOILER-FREE PREVIOUS SEASONS RECAP (Option A) — GET /api/anime/:id/recap
═══════════════════════════════════════════════════════════════════════════ */
const PREQUEL_NODE_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    id
    seasonYear
    startDate { year }
    episodes
    title { romaji english }
    coverImage { extraLarge large medium }
    description(asHtml: false)
    characters(role: MAIN, sort: [ROLE, FAVOURITES_DESC], perPage: 6) {
      edges {
        role
        node {
          id
          name { full native }
          image { large medium }
        }
      }
    }
    relations {
      edges {
        relationType
        node {
          id
          type
          format
        }
      }
    }
  }
}`;

router.get("/anime/:id/recap", async (req: Request, res: Response) => {
  const animeId = parseInt(String(req.params.id || ""), 10);
  if (!Number.isFinite(animeId) || animeId <= 0) {
    res.status(400).json({ error: "معرّف الأنمي غير صالح" });
    return;
  }

  const cached = getBoundedCache(recapCache, animeId);
  if (cached) {
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.json(cached);
    return;
  }

  try {
    // Walk strictly backwards along PREQUEL edges (max 5 seasons) — ZERO spoilers for current/future seasons!
    const visited = new Set<number>([animeId]);
    const prequelsReverse: any[] = [];

    let cursorId: number | null = animeId;
    for (let depth = 0; depth < 5 && cursorId !== null; depth++) {
      const data = await queryAniList(PREQUEL_NODE_QUERY, { id: cursorId });
      const media = data?.Media;
      if (!media) break;

      if (depth > 0) {
        prequelsReverse.push(media);
      }

      // Find the next PREQUEL anime
      const prequelEdge = (media.relations?.edges || []).find(
        (e: any) =>
          e?.relationType === "PREQUEL" &&
          e?.node?.type === "ANIME" &&
          e?.node?.id &&
          !visited.has(e.node.id),
      );
      if (!prequelEdge) break;
      cursorId = prequelEdge.node.id;
      visited.add(cursorId!);
    }

    if (prequelsReverse.length === 0) {
      const empty = { hasRecap: false, seasons: [], characters: [] };
      setBoundedCache(recapCache, animeId, empty, CACHE_TTL_24H);
      res.json(empty);
      return;
    }

    const chronological = prequelsReverse.reverse();
    // Translate each prequel's English synopsis to clean Arabic in parallel
    await Promise.all(
      chronological.map(async (node) => {
        node.descriptionAr = node.description ? await translateToArabicLight(node.description) : "";
      }),
    );

    const recap = buildSpoilerFreeRecap(chronological);
    setBoundedCache(recapCache, animeId, recap, CACHE_TTL_24H);
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.json(recap);
  } catch (err: any) {
    logger.error({ err: err?.message, animeId }, "[discover/recap] failed");
    res.status(500).json({ error: "تعذر تجهيز ملخص المواسم السابقة" });
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   4. ANIME -> MANGA/MANHWA BRIDGE — GET /api/anime/:id/manga-bridge?episode=N
═══════════════════════════════════════════════════════════════════════════ */
const ANIME_ADAPTATION_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    id
    episodes
    title { romaji english }
    relations {
      edges {
        relationType
        node {
          id
          type
          format
          countryOfOrigin
          title { romaji english }
        }
      }
    }
  }
}`;

router.get("/anime/:id/manga-bridge", async (req: Request, res: Response) => {
  const animeId = parseInt(String(req.params.id || ""), 10);
  const episode = parseInt(String(req.query.episode || "0"), 10) || 0;
  if (!Number.isFinite(animeId) || animeId <= 0) {
    res.status(400).json({ error: "معرّف الأنمي غير صالح" });
    return;
  }

  const cacheKey = `${animeId}:${episode}`;
  const cached = getBoundedCache(bridgeCache, cacheKey);
  if (cached) {
    res.setHeader("Cache-Control", "public, max-age=1800");
    res.json(cached);
    return;
  }

  try {
    const curated = (CURATED_ANIME_MANGA_BRIDGES as any)[animeId] || null;
    const data = await queryAniList(ANIME_ADAPTATION_QUERY, { id: animeId });
    const media = data?.Media;

    const animeTitles = [media?.title?.english, media?.title?.romaji].filter(Boolean) as string[];
    const adaptationNodes = (media?.relations?.edges || [])
      .filter((e: any) => e?.relationType === "ADAPTATION" && e?.node?.type === "MANGA")
      .map((e: any) => e.node);

    const adaptationTitles: string[] = [];
    let preferManhwa = curated?.mediaKind === "manhwa";
    for (const ad of adaptationNodes) {
      if (ad?.title?.english) adaptationTitles.push(ad.title.english);
      if (ad?.title?.romaji) adaptationTitles.push(ad.title.romaji);
      if (ad?.countryOfOrigin === "KR" || ad?.countryOfOrigin === "CN") preferManhwa = true;
    }

    const searchTerm =
      curated?.mangaTitles?.[0] ||
      adaptationTitles[0] ||
      animeTitles[0] ||
      "";

    if (!searchTerm) {
      const empty = { found: false, exact: false, manga: null, targetChapter: null, seasonEndChapter: null, chapterNote: "" };
      setBoundedCache(bridgeCache, cacheKey, empty, CACHE_TTL_15M);
      res.json(empty);
      return;
    }

    // Search both manhwa and manga catalogs in parallel for best match
    const [primaryItems, secondaryItems] = await Promise.all([
      fetchLocalMangaCatalog({ source: preferManhwa ? "manhwa" : "manga", search: searchTerm, page: 1 }),
      fetchLocalMangaCatalog({ source: preferManhwa ? "manga" : "manhwa", search: searchTerm, page: 1 }),
    ]);

    const combinedCatalog = [...primaryItems, ...secondaryItems];
    const result = resolveMangaChapterBridge({
      animeId,
      episode,
      totalEpisodes: media?.episodes || curated?.episodes,
      animeTitles,
      adaptationTitles,
      catalogItems: combinedCatalog,
    });

    setBoundedCache(bridgeCache, cacheKey, result, result.found ? CACHE_TTL_24H : CACHE_TTL_15M);
    res.setHeader("Cache-Control", "public, max-age=1800");
    res.json(result);
  } catch (err: any) {
    logger.error({ err: err?.message, animeId }, "[discover/manga-bridge] failed");
    res.status(500).json({ error: "تعذر فحص الربط مع المانجا/المانهوا" });
  }
});


// ── Popular Characters (AniList FAVOURITES_DESC with search & pagination) ──
router.get("/discover/popular-characters", async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`discover-chars:${ip}`, 60, 60_000)) {
    return res.status(429).json({ error: "Too many requests" });
  }
  const page = Math.max(1, Math.min(50, Number(req.query.page) || 1));
  const perPage = Math.max(6, Math.min(48, Number(req.query.perPage) || 24));
  const search = String(req.query.search || "").trim().slice(0, 80);
  const cacheKey = `${page}:${perPage}:${search.toLowerCase()}`;
  const cached = getBoundedCache(popularCharsCache, cacheKey);
  if (cached) {
    res.setHeader("Cache-Control", "public, max-age=1800");
    return res.json(cached);
  }
  try {
    const query = search
      ? `query ($page: Int, $perPage: Int, $search: String) {
          Page(page: $page, perPage: $perPage) {
            pageInfo { hasNextPage total }
            characters(search: $search, sort: [FAVOURITES_DESC, SEARCH_MATCH]) {
              id
              name { full native }
              image { large medium }
              favourites
              description(asHtml: false)
              media(sort: POPULARITY_DESC, perPage: 1) {
                nodes { id title { romaji english } }
              }
            }
          }
        }`
      : `query ($page: Int, $perPage: Int) {
          Page(page: $page, perPage: $perPage) {
            pageInfo { hasNextPage total }
            characters(sort: FAVOURITES_DESC) {
              id
              name { full native }
              image { large medium }
              favourites
              description(asHtml: false)
              media(sort: POPULARITY_DESC, perPage: 1) {
                nodes { id title { romaji english } }
              }
            }
          }
        }`;
    const variables: Record<string, any> = { page, perPage };
    if (search) variables.search = search;
    const response = await fetch(ANILIST_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      throw new Error(`AniList status ${response.status}`);
    }
    const json: any = await response.json();
    const pageObj = json?.data?.Page;
    const rawList: any[] = Array.isArray(pageObj?.characters) ? pageObj.characters : [];
    const characters = rawList.map((c) => {
      const topMedia = c?.media?.nodes?.[0] || null;
      const desc = typeof c?.description === "string"
        ? stripHtml(c.description).replace(/~!|!~/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/(\*\*|__|~~|`)/g, "").replace(/(^|\s)[*_](?=\S)|(?<=\S)[*_](?=\s|$)/g, "$1").replace(/\s+/g, " ").trim().slice(0, 420)
        : "";
      return {
        id: Number(c?.id || 0),
        name: String(c?.name?.full || c?.name?.native || "").trim(),
        image: String(c?.image?.large || c?.image?.medium || ""),
        favourites: Number(c?.favourites || 0),
        animeId: topMedia?.id ? Number(topMedia.id) : null,
        animeTitle: String(topMedia?.title?.english || topMedia?.title?.romaji || "").trim() || null,
        description: desc || null,
      };
    }).filter((c) => c.id > 0 && c.name && c.image);
    const payload = {
      characters,
      hasNextPage: Boolean(pageObj?.pageInfo?.hasNextPage),
      total: Number(pageObj?.pageInfo?.total || characters.length),
      page,
    };
    setBoundedCache(popularCharsCache, cacheKey, payload, CACHE_TTL_1H);
    res.setHeader("Cache-Control", "public, max-age=1800");
    return res.json(payload);
  } catch (err: any) {
    logger.error({ err: err?.message, page, search }, "[discover/popular-characters] failed");
    return res.status(502).json({ error: "تعذر تحميل الشخصيات الآن" });
  }
});

router.get("/discover/character-bio-ar", async (req: Request, res: Response) => {
  const id = Number(req.query.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "معرّف الشخصية غير صالح" });
  }
  if (!checkRateLimit(`char-bio:${getClientIp(req)}`, 60, 60_000)) {
    return res.status(429).json({ error: "عدد الطلبات كبير، حاول بعد قليل" });
  }
  const cached = getBoundedCache(characterBioArCache, id);
  if (cached) {
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.json(cached);
  }
  try {
    const query = `query ($id: Int) {
      Character(id: $id) {
        id
        description(asHtml: false)
      }
    }`;
    const response = await fetch(ANILIST_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables: { id } }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`AniList status ${response.status}`);
    }
    const json: any = await response.json();
    const rawDesc = typeof json?.data?.Character?.description === "string"
      ? stripHtml(json.data.Character.description).replace(/~!|!~/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/(\*\*|__|~~|`)/g, "").replace(/(^|\s)[*_](?=\S)|(?<=\S)[*_](?=\s|$)/g, "$1").replace(/\s+/g, " ").trim().slice(0, 700)
      : "";
    if (!rawDesc) {
      const empty = { id, descriptionAr: null, descriptionEn: null, translated: false };
      setBoundedCache(characterBioArCache, id, empty, CACHE_TTL_24H);
      res.setHeader("Cache-Control", "public, max-age=86400");
      return res.json(empty);
    }
    const ar = await translateToArabicLight(rawDesc);
    const hasAr = Boolean(ar && /[\u0600-\u06FF]/.test(ar));
    const payload = {
      id,
      descriptionAr: hasAr ? ar : null,
      descriptionEn: rawDesc,
      translated: hasAr,
    };
    setBoundedCache(characterBioArCache, id, payload, hasAr ? CACHE_TTL_24H : CACHE_TTL_15M);
    res.setHeader("Cache-Control", hasAr ? "public, max-age=86400" : "public, max-age=300");
    return res.json(payload);
  } catch (err: any) {
    logger.error({ err: err?.message, id }, "[discover/character-bio-ar] failed");
    return res.status(502).json({ error: "تعذر ترجمة نبذة الشخصية الآن" });
  }
});


function cleanBioChunk(raw: string): string {
  return stripHtml(raw)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|\s)[*_](?=\S)|(?<=\S)[*_](?=\s|$)/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseBioSegments(raw: string): { segments: Array<{ text: string; isSpoiler: boolean }>; plainNonSpoiler: string } {
  const input = String(raw || "");
  if (!input.trim()) return { segments: [], plainNonSpoiler: "" };
  const segments: Array<{ text: string; isSpoiler: boolean }> = [];
  const spoilerRe = /~!([\s\S]*?)!~/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = spoilerRe.exec(input)) !== null) {
    if (match.index > lastIdx) {
      const before = cleanBioChunk(input.slice(lastIdx, match.index));
      if (before) segments.push({ text: before, isSpoiler: false });
    }
    const spoilerText = cleanBioChunk(match[1] || "");
    if (spoilerText) segments.push({ text: spoilerText, isSpoiler: true });
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < input.length) {
    const rest = cleanBioChunk(input.slice(lastIdx));
    if (rest) segments.push({ text: rest, isSpoiler: false });
  }
  const plainNonSpoiler = segments
    .filter((s) => !s.isSpoiler)
    .map((s) => s.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 700);
  return { segments, plainNonSpoiler };
}

function vaLanguageRank(lang: string): number {
  const l = lang.toLowerCase();
  if (l.includes("japanese")) return 0;
  if (l.includes("arabic")) return 1;
  if (l.includes("english")) return 2;
  if (l.includes("korean")) return 3;
  if (l.includes("chinese")) return 4;
  return 5;
}

router.get("/discover/character/:id", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "معرّف الشخصية غير صالح" });
  }
  if (!checkRateLimit(`char-detail:${getClientIp(req)}`, 60, 60_000)) {
    return res.status(429).json({ error: "عدد الطلبات كبير، حاول بعد قليل" });
  }
  const cached = getBoundedCache(characterDetailCache, id);
  if (cached) {
    const bioHit = getBoundedCache(characterBioArCache, id);
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.json(bioHit?.descriptionAr && !cached.descriptionAr ? { ...cached, descriptionAr: bioHit.descriptionAr } : cached);
  }
  try {
    const query = `query ($id: Int) {
      Character(id: $id) {
        id
        name { full native alternative }
        image { large medium }
        favourites
        siteUrl
        age
        gender
        bloodType
        dateOfBirth { year month day }
        description(asHtml: false)
        media(sort: [POPULARITY_DESC], perPage: 30) {
          edges {
            characterRole
            voiceActors(sort: [RELEVANCE, ID]) {
              id
              name { full native }
              languageV2
              image { large medium }
              siteUrl
            }
            node {
              id
              type
              format
              status
              seasonYear
              startDate { year }
              title { romaji english native }
              coverImage { extraLarge large medium }
              averageScore
              episodes
              chapters
            }
          }
        }
      }
    }`;
    const data = await queryAniList(query, { id });
    const c = data?.Character;
    if (!c?.id) {
      return res.status(404).json({ error: "الشخصية غير موجودة" });
    }

    const { segments, plainNonSpoiler } = parseBioSegments(String(c.description || ""));
    const bioCached = getBoundedCache(characterBioArCache, id);

    const vaMap = new Map<number, {
      id: number;
      name: string;
      nativeName: string | null;
      language: string;
      image: string;
      siteUrl: string | null;
      worksCount: number;
    }>();
    const animeWorks: any[] = [];
    const mangaWorks: any[] = [];
    const seenAnime = new Set<number>();
    const seenManga = new Set<number>();

    const edges: any[] = Array.isArray(c?.media?.edges) ? c.media.edges : [];
    for (const edge of edges) {
      const node = edge?.node;
      if (!node?.id) continue;
      const role = String(edge?.characterRole || "SUPPORTING").toUpperCase();
      const english = String(node?.title?.english || "").trim();
      const romaji = String(node?.title?.romaji || "").trim();
      const nativeTitle = String(node?.title?.native || "").trim();
      const displayTitle = english || romaji || nativeTitle || "";
      const cover = String(node?.coverImage?.large || node?.coverImage?.extraLarge || node?.coverImage?.medium || "");
      const year = Number(node?.seasonYear || node?.startDate?.year || 0) || null;
      const score = Number(node?.averageScore || 0) > 0 ? Number(node.averageScore) : null;

      if (node.type === "ANIME" && !seenAnime.has(Number(node.id))) {
        seenAnime.add(Number(node.id));
        const titleAr = getKnownArabicAnimeTitle(Number(node.id), english, romaji) || null;
        animeWorks.push({
          id: Number(node.id),
          title: displayTitle,
          titleAr,
          english: english || null,
          romaji: romaji || null,
          cover,
          year,
          format: String(node?.format || "").trim() || null,
          status: String(node?.status || "").trim() || null,
          score,
          episodes: Number(node?.episodes || 0) || null,
          role,
        });
      } else if (node.type === "MANGA" && !seenManga.has(Number(node.id))) {
        seenManga.add(Number(node.id));
        mangaWorks.push({
          id: Number(node.id),
          title: displayTitle,
          english: english || null,
          romaji: romaji || null,
          cover,
          year,
          format: String(node?.format || "").trim() || null,
          status: String(node?.status || "").trim() || null,
          score,
          chapters: Number(node?.chapters || 0) || null,
          role,
        });
      }

      const vas: any[] = Array.isArray(edge?.voiceActors) ? edge.voiceActors : [];
      for (const va of vas) {
        const vaId = Number(va?.id || 0);
        if (!vaId) continue;
        const existing = vaMap.get(vaId);
        if (existing) {
          existing.worksCount += 1;
        } else {
          vaMap.set(vaId, {
            id: vaId,
            name: String(va?.name?.full || va?.name?.native || "").trim(),
            nativeName: String(va?.name?.native || "").trim() || null,
            language: String(va?.languageV2 || "").trim() || "Unknown",
            image: String(va?.image?.large || va?.image?.medium || ""),
            siteUrl: String(va?.siteUrl || "").trim() || null,
            worksCount: 1,
          });
        }
      }
    }

    const voiceActors = [...vaMap.values()]
      .filter((v) => v.name)
      .sort((a, b) => {
        const rDiff = vaLanguageRank(a.language) - vaLanguageRank(b.language);
        if (rDiff !== 0) return rDiff;
        return b.worksCount - a.worksCount;
      })
      .slice(0, 24);

    const dobRaw = c?.dateOfBirth || {};
    const dateOfBirth = dobRaw?.day || dobRaw?.month || dobRaw?.year
      ? {
          year: Number(dobRaw.year) || null,
          month: Number(dobRaw.month) || null,
          day: Number(dobRaw.day) || null,
        }
      : null;

    const payload = {
      id: Number(c.id),
      name: String(c?.name?.full || c?.name?.native || "").trim(),
      nativeName: String(c?.name?.native || "").trim() || null,
      alternatives: Array.isArray(c?.name?.alternative) ? c.name.alternative.map((s: any) => String(s || "").trim()).filter(Boolean).slice(0, 5) : [],
      image: String(c?.image?.large || c?.image?.medium || ""),
      favourites: Number(c?.favourites || 0),
      siteUrl: String(c?.siteUrl || "").trim() || `https://anilist.co/character/${id}`,
      age: c?.age ? String(c.age).trim() : null,
      gender: c?.gender ? String(c.gender).trim() : null,
      bloodType: c?.bloodType ? String(c.bloodType).trim() : null,
      dateOfBirth,
      descriptionSegments: segments,
      descriptionEn: plainNonSpoiler || null,
      descriptionAr: bioCached?.descriptionAr || null,
      voiceActors,
      animeWorks,
      mangaWorks,
    };
    setBoundedCache(characterDetailCache, id, payload, CACHE_TTL_2H);
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.json(payload);
  } catch (err: any) {
    logger.error({ err: err?.message, id }, "[discover/character/:id] failed");
    return res.status(502).json({ error: "تعذر تحميل تفاصيل الشخصية الآن" });
  }
});

export default router;
