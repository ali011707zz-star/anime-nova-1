import { execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";
import { load } from "cheerio";
import { isSafeExternalHttpUrl } from "./stardima-playback.mjs";
import { matchesSearchQuery, scoreSearchMatch } from "./searchAliases.mjs";

const ANIMEZID_ORIGIN = "https://animezid.org";
export const ANIMEZID_BROWSER_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
// Third-party embed hosts (e.g. voe.sx / cloudwindow-route) bind CDN tokens to the
// extractor User-Agent; match BASE_HDRS in routes/anime.ts so hls-proxy/seg-proxy succeed.
export const EMBED_PROXY_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const BROWSER_UA = ANIMEZID_BROWSER_UA;

export interface AnimeZidCatalogItem {
  id: string;
  slug: string;
  url: string;
  title: string;
  poster: string;
  badge: string;
  year: string;
  seasonsCount: number;
  episodesCount: number;
  mediaType: "series" | "movie";
}

export interface AnimeZidCatalogResult {
  results: AnimeZidCatalogItem[];
  page: number;
  totalPages: number;
  hasNext: boolean;
  sort: string;
}

export interface AnimeZidSeason {
  seasonNumber: number;
  label: string;
  url: string;
  episodeCount: number;
}

export interface AnimeZidEpisode {
  number: number;
  numberLabel: string;
  vid: string;
  watchUrl: string;
  title: string;
  duration: string;
}

export interface AnimeZidAnilistInfo {
  id: number;
  idMal: number | null;
  title: { romaji?: string | null; english?: string | null; native?: string | null };
  coverImage: { large?: string | null; extraLarge?: string | null };
  bannerImage: string | null;
  description: string | null;
  episodes: number | null;
  duration: number | null;
  status: string | null;
  format: string | null;
  source: string | null;
  averageScore: number | null;
  meanScore: number | null;
  popularity: number | null;
  favourites: number | null;
  rank: number | null;
  genres: string[];
  studios: string[];
  startYear: number | null;
  startDate: { year?: number | null; month?: number | null; day?: number | null } | null;
  endDate: { year?: number | null; month?: number | null; day?: number | null } | null;
  trailer: { id: string; site: string; thumbnail?: string | null } | null;
  characters: {
    id: number;
    role: string;
    name: string;
    image: string | null;
  }[];
  relations: {
    id: number;
    relationType: string;
    title: { romaji?: string | null; english?: string | null };
    coverImage: { large?: string | null };
    averageScore: number | null;
  }[];
  recommendations: {
    id: number;
    title: { romaji?: string | null; english?: string | null };
    coverImage: { large?: string | null };
    averageScore: number | null;
  }[];
}

export interface AnimeZidDetailResult {
  slug: string;
  url: string;
  rawTitle: string;
  titleAr: string;
  englishTitle: string;
  poster: string;
  badge: string;
  year: string;
  views: string;
  seasonsCount: number;
  episodesCount: number;
  rawDescription: string;
  seasons: AnimeZidSeason[];
  activeSeason: number;
  episodes: AnimeZidEpisode[];
  anilist: AnimeZidAnilistInfo | null;
}

export interface AnimeZidServerSource {
  id: string;
  provider: string;
  type: "embedded_web" | "download";
  label: string;
  quality: string;
  supportsNative: boolean;
  priority: number;
  // Server-only: ready-made resolve path handed back by the source in the
  // session response (`jtkop`, since 2026-12-25). Its source segment no
  // longer matches `id`, so building the legacy path 404s for every
  // source. Bound to the playback session — never sent to the client.
  resolvePath?: string;
}

export interface AnimeZidResolvedStream {
  hlsUrl: string;
  rawUrl: string;
  referer: string;
  type: "hls" | "mp4";
  provider: string;
  embedUrl: string;
  quality?: string;
  fallbackFrom?: string;
}

export class AnimeZidPremiereError extends Error {
  readonly code = "animezid_premiere";
  readonly releaseAt: number;
  constructor(releaseAt: number) {
    super("animezid_premiere");
    this.name = "AnimeZidPremiereError";
    this.releaseAt = releaseAt;
  }
}

export class AnimeZidAppExclusiveError extends Error {
  readonly code = "animezid_app_exclusive";
  constructor() {
    super("animezid_app_exclusive");
    this.name = "AnimeZidAppExclusiveError";
  }
}

// Some episodes are locked to the source's own app: the play page carries no
// web playback token and says watch servers exist only inside that app.
// Generic app-promo banners appear on normal pages too, so detection requires
// the exclusivity wording itself, never the mere mention of an app.
export function isAnimeZidAppExclusivePage(html: string): boolean {
  const text = String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[\u064B-\u0652\u0640]/g, "")
    .replace(/\s+/g, " ");
  return (
    /سيرفرات المشاهدة متاحة حصريا عبر تطبيق/.test(text) ||
    /حصريا على تطبيق/.test(text) ||
    /سيرفرات المشاهدة على التطبيق/.test(text) ||
    /متاحة[^.]{0,40}على التطبيق بس/.test(text)
  );
}

export function parseAnimeZidPremiereReleaseAt(html: string, nowMs = Date.now()): number | null {
  const countdown = Number.parseInt(String(html || "").match(/data-az-countdown="(\d{10,13})"/)?.[1] || "", 10);
  if (!Number.isFinite(countdown) || countdown <= 0) return null;
  const releaseAt = countdown < 10_000_000_000 ? countdown * 1000 : countdown;
  return releaseAt > nowMs + 60_000 ? releaseAt : null;
}

interface CachedSession {
  vid: string;
  playUrl: string;
  sessionId: string;
  csrf: string;
  token: string;
  cookieHeader: string;
  sources: AnimeZidServerSource[];
  expiresAt: number;
}

const catalogCache = new Map<string, { expiresAt: number; value: AnimeZidCatalogResult }>();
const detailCache = new Map<string, { expiresAt: number; value: AnimeZidDetailResult }>();
const anilistCache = new Map<string, { expiresAt: number; value: AnimeZidAnilistInfo | null }>();
const sessionCache = new Map<string, CachedSession>();
const sessionInFlight = new Map<string, Promise<CachedSession>>();
const premiereCache = new Map<string, { releaseAt: number; expiresAt: number }>();
const appExclusiveCache = new Map<string, { expiresAt: number }>();
const execFileAsync = promisify(execFile);
const streamCache = new Map<string, { expiresAt: number; value: AnimeZidResolvedStream }>();
const streamInFlight = new Map<string, Promise<AnimeZidResolvedStream | null>>();
// The source grants only 5 server opens per playback session (6th = 429).
// MegaMax tier variants (__mm720/__mm1080/__mmalt) are the same underlying
// source, so cache its embed URL per episode+source: switching tier must
// not burn another open from the session quota.
const embedCache = new Map<string, { expiresAt: number; value: string }>();
const embedInFlight = new Map<string, Promise<string>>();
// Short negative cache (60s) for a failed episode+server extraction: at
// peak, dozens of viewers retrying the same dead mirror each burned session
// opens and amplified the source's 429s (2026-12-31). Session errors
// (403/404/429) are NOT negative-cached — a fresh session may succeed.
const NEGATIVE_CACHE_MS = 60_000;
const negativeCache = new Map<string, { expiresAt: number }>();

export function isAnimeZidNegativelyCached(
  cache: Map<string, { expiresAt: number }>,
  key: string,
  now = Date.now(),
): boolean {
  const entry = cache.get(key);
  if (!entry) return false;
  if (entry.expiresAt <= now) {
    cache.delete(key);
    return false;
  }
  return true;
}

function markAnimeZidNegative(key: string): void {
  negativeCache.set(key, { expiresAt: Date.now() + NEGATIVE_CACHE_MS });
  if (negativeCache.size > 500) {
    const now = Date.now();
    for (const [k, v] of negativeCache) {
      if (v.expiresAt <= now) negativeCache.delete(k);
    }
    while (negativeCache.size > 500) {
      const oldest = negativeCache.keys().next().value;
      if (!oldest) break;
      negativeCache.delete(oldest);
    }
  }
}

function decodeSlugSafe(raw: string): string {
  const s = String(raw || "").trim().replace(/^\/+|\/+$/g, "");
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function seriesUrlFromSlug(slug: string): string {
  const clean = decodeSlugSafe(slug);
  return `${ANIMEZID_ORIGIN}/series/${encodeURIComponent(clean)}/`;
}

function cleanArabicTitle(raw: string): string {
  return String(raw || "")
    .replace(/^(?:انمي|أنمي|مسلسل|فيلم)\s+/i, "")
    .replace(/\s+(?:مدبلج|مترجم|اون\s*لاين|كامل).*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractEnglishCandidates(desc: string): string[] {
  const matches = desc.match(/[A-Za-z][A-Za-z0-9:'\-!?.&\s]{2,}/g) || [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of matches) {
    const cleaned = m
      .replace(/\s+/g, " ")
      .replace(/^[.\-:;,\s]+|[.\-:;,\s]+$/g, "")
      .trim();
    if (cleaned.length < 3) continue;
    if (/^(?:HD|FHD|SD|TV|OVA|ONA|WEB|WEB-DL|BluRay|Bluray|ar|animezid|anime\s*zid|online|mp4|mkv)$/i.test(cleaned)) continue;
    if (/animezid/i.test(cleaned)) continue;
    if (!seen.has(cleaned.toLowerCase())) {
      seen.add(cleaned.toLowerCase());
      out.push(cleaned);
    }
  }
  return out.slice(0, 4);
}

function slugToEnglishTitle(slug: string): string {
  const clean = decodeSlugSafe(slug).trim();
  if (!/^[a-z0-9-]+$/i.test(clean)) return "";
  const stripped = clean
    .replace(/(?:-ar|-dubbed|-arabic)$/i, "")
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped.length >= 3 ? stripped : "";
}

function cleanAnimeZidDescription(raw: string): string {
  return String(raw || "")
    .replace(/^(?:عن\s+المسلسل|عن\s+الموسم)\s*/i, "")
    .replace(/تحميل\s+ومشاهدة\s+انمي[^.]*عبر\s+موقع\s+انمي\s+زد\.?/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractSpacedMetaText($: ReturnType<typeof load>, el: any): string {
  const spans = $(el)
    .find("span")
    .map((_, s) => $(s).text().replace(/\s+/g, " ").trim())
    .get()
    .filter(Boolean);
  if (spans.length > 0) return spans.join(" ");
  return String($(el).text() || "").replace(/\s+/g, " ").trim();
}

export function parseMetaCounts(text: string): { year: string; seasonsCount: number; episodesCount: number } {
  const normalized = String(text || "").replace(/\s+/g, " ").trim();
  const yearMatch = normalized.match(/\b(19\d{2}|20\d{2})\b/);
  const seasonMatch = normalized.match(/(?:^|\s)(\d{1,3})\s*موسم/);
  const epMatch = normalized.match(/(?:^|\s)(\d{1,4})\s*حلقة/);
  return {
    year: yearMatch ? yearMatch[1] : "",
    seasonsCount: seasonMatch ? Number.parseInt(seasonMatch[1], 10) || 1 : 1,
    episodesCount: epMatch ? Number.parseInt(epMatch[1], 10) || 0 : 0,
  };
}

export function extractAnimeZidSeasonPageUrls($: ReturnType<typeof load>, baseSeasonUrl: string, maxPages = 12): string[] {
  const urls = new Map<number, string>();
  $("a[href*='page=']").each((_, el) => {
    const href = String($(el).attr("href") || "").trim();
    if (!href) return;
    const m = href.match(/[?&]page=(\d+)/);
    if (!m) return;
    const pageNum = Number.parseInt(m[1], 10);
    if (!Number.isInteger(pageNum) || pageNum < 2 || pageNum > maxPages) return;
    try {
      const abs = new URL(href, baseSeasonUrl).toString();
      if (!urls.has(pageNum)) urls.set(pageNum, abs);
    } catch {}
  });
  return [...urls.entries()].sort((a, b) => a[0] - b[0]).map(([, u]) => u);
}

function parseCards($: ReturnType<typeof load>, dubbedOnly = false): AnimeZidCatalogItem[] {
  const results: AnimeZidCatalogItem[] = [];
  const seen = new Set<string>();

  $("article.az-card").each((_, el) => {
    const card = $(el);
    const link = card.find("a.az-card__link").first();
    const href = String(link.attr("href") || card.find("a").first().attr("href") || "").trim();
    if (!href) return;

    const isSeries = href.includes("/series/");
    const vidMatch = href.match(/[?&]vid=([a-zA-Z0-9_-]+)/);
    if (!isSeries && !vidMatch) return;

    const badge = String(card.find(".az-badge--quality").first().text() || "").trim();
    if (dubbedOnly && badge && !badge.includes("مدبلج") && !href.includes("-ar")) {
      return;
    }

    let slug = "";
    if (isSeries) {
      const m = href.match(/\/series\/([^/?#]+)/);
      if (!m) return;
      slug = decodeSlugSafe(m[1]);
    } else if (vidMatch) {
      slug = `watch:${vidMatch[1]}`;
    }
    if (!slug || seen.has(slug)) return;
    seen.add(slug);

    const title =
      String(card.find(".az-card__title").first().text() || "").trim() ||
      String(card.find("img").first().attr("alt") || "").trim();
    if (!title) return;

    const imgEl = card.find("img").first();
    const poster = String(imgEl.attr("data-src") || imgEl.attr("src") || "").trim();
    const metaNode = card.find(".az-card__meta").first();
    const metaText = metaNode.length ? extractSpacedMetaText($, metaNode) : String(card.text() || "");
    const counts = parseMetaCounts(metaText);

    results.push({
      id: slug,
      slug,
      url: href.startsWith("http") ? href : `${ANIMEZID_ORIGIN}/${href.replace(/^\/+/, "")}`,
      title,
      poster: poster.startsWith("http") ? poster : poster ? `${ANIMEZID_ORIGIN}/${poster.replace(/^\/+/, "")}` : "",
      badge: badge || "مدبلج",
      year: counts.year,
      seasonsCount: counts.seasonsCount,
      episodesCount: counts.episodesCount,
      mediaType: isSeries ? "series" : "movie",
    });
  });

  return results;
}

async function fetchHtml(url: string, referer = `${ANIMEZID_ORIGIN}/`): Promise<string> {
  const res = await fetch(url, {
    headers: {
      "User-Agent": BROWSER_UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
      Referer: referer,
    },
    signal: AbortSignal.timeout(15_000),
    redirect: "follow",
  });
  if (!res.ok) {
    throw new Error(`animezid_http_${res.status}`);
  }
  return await res.text();
}

const EXTRA_DUBBED_SLUGS: { slug: string; title: string; year: string; seasonsCount: number; episodesCount: number }[] = [
  { slug: "jigokuraku-ar", title: "أنمي جيغوكُراكُ", year: "2023", seasonsCount: 2, episodesCount: 25 },
  { slug: "diamond-no-ace-ar", title: "بطل الملعب الماسي", year: "2013", seasonsCount: 1, episodesCount: 75 },
  { slug: "beyblade-x-ar", title: "بي بليد إكس", year: "2023", seasonsCount: 1, episodesCount: 63 },
  { slug: "digimon-frontier", title: "أبطال الديجيتال الجزء الرابع", year: "2002", seasonsCount: 1, episodesCount: 50 },
  { slug: "go-astro-boy-go-ar", title: "الفتى آسترو", year: "2019", seasonsCount: 1, episodesCount: 47 },
  { slug: "the-seven-bears", title: "الدببة السبعة", year: "2025", seasonsCount: 1, episodesCount: 10 },
  { slug: "miraculous-tokyo-stellar-force", title: "عالم ميراكولوس: طوكيو، الستيلارز فورس", year: "2025", seasonsCount: 1, episodesCount: 1 },
  { slug: "مطعم-الأصدقاء", title: "مطعم الأصدقاء", year: "2026", seasonsCount: 1, episodesCount: 12 },
];

const ARABIC_TO_ANILIST_SEARCH: Record<string, string> = {
  "جريندايزر": "Grendizer U",
  "دراغون بول سوبر: بيروس": "Dragon Ball Super",
  "دراغون بول سوبر": "Dragon Ball Super",
  "دراغون بول زد كاي": "Dragon Ball Kai",
  "دراغون بول": "Dragon Ball",
  "ون بيس": "One Piece",
  "القناص": "Hunter x Hunter",
  "المحقق كونان": "Case Closed",
  "أكاديمية الأبطال": "My Hero Academia",
  "سلام دانك": "Slam Dunk",
  "داي الشجاع": "Dragon Quest: The Adventure of Dai (2020)",
  "أمير التنس": "The Prince of Tennis",
  "اينيوشا": "Inuyasha",
  "أبطال الديجيتال 2020": "Digimon Adventure: (2020)",
  "أبطال الديجيتال": "Digimon Adventure",
  "أبطال الكرة": "Inazuma Eleven",
  "ابطال الكرة": "Inazuma Eleven",
  "الكابتن ماجد": "Captain Tsubasa",
  "سيف النار": "Fist of the North Star",
  "شعلة ريكا": "Flame of Recca",
  "عهد الأصدقاء": "Romeo and the Black Brothers",
  "هزيم الرعد": "Thunder Jet",
  "صقور الارض": "Sangokushi",
  "صقور الأرض": "Sangokushi",
  "صنع في الهاوية": "Made in Abyss",
  "ميغالو بوكس": "Megalo Box",
  "زلزال طوكيو 8.0": "Tokyo Magnitude 8.0",
  "فصول المجد": "The Great Passage",
  "ماجيك كايتو": "Magic Kaito 1412",
  "دورايمون": "Doraemon (2005)",
  "دورايمون: القط الآلي القادم من المستقبل": "Doraemon (2005)",
  "باكوغان": "Bakugan Battle Brawlers",
  "بي بليد المعركة الحديدية": "Beyblade: Metal Fusion",
  "بي بليد إكس": "Beyblade X",
  "بي بليد": "Beyblade",
  "بي باتل برست كواد درايف": "Beyblade Burst QuadDrive",
  "بي باتل برست": "Beyblade Burst",
  "عدنان ولينا": "Future Boy Conan",
  "جزيرة الكنز": "Treasure Island",
  "الرمية الملتهبة": "Dodge Danpei",
  "سالي": "Princess Sarah",
  "سالي (الدبلجة الجديدة)": "Princess Sarah",
  "البؤساء": "Les Miserables: Shoujo Cosette",
  "دروب ريمي": "Remi, Nobody's Girl",
  "ريمي الفتى الشريد": "Nobody's Boy Remi",
  "هايدي": "Heidi, Girl of the Alps",
  "النمر المقنع": "Tiger Mask W",
  "بوكيمون": "Pokemon",
  "أخي العزيز": "Dear Brother",
  "أسطورة زورو": "The Legend of Zorro",
  "الحديقة السرية": "The Secret Garden",
  "إيميلي فتاة الرياح": "Emily of New Moon",
  "صانع السلام": "Peacemaker Kurogane",
  "قطر الندى": "Bunny Drop",
  "أبطال الرغبي": "All Out!!",
  "عالم الأحلام": "Mewkledreamy",
  "أنا وأخي": "Baby and Me",
  "أنا وأختي": "Mama wa Shougaku 4 Nensei",
  "مغامرات عبقور": "Mojacko",
  "فلونة: روبنسون كروزو": "The Swiss Family Robinson: Flone of the Mysterious Island",
  "المخترع الصغير": "Kiteretsu Daihyakka",
  "كرم المخترع الصغير": "Kiteretsu Daihyakka",
  "مغامرات سميد": "Onegai! Samia Don",
  "مغامرات البطل وتاروو": "Mashin Eiyuuden Wataru",
  "ذات الشعر الأحمر": "Konnichiwa Anne: Before Green Gables",
  "جنى": "Muka Muka Paradise",
  "بطل الملعب الماسي": "Ace of Diamond",
  "أنمي جيغوكُراكُ": "Hell's Paradise",
  "الفتى آسترو": "Go Astro Boy Go!",
  "زفاف اليراعات": "Hotaru no Yomeiri",
  "يوميات الصيدلانية": "The Apothecary Diaries",
  "صراع الحراس": "Rakshasa Street",
  "انمي تونبو": "Oi! Tonbo",
  "كوكو تاما": "KiraKira Happy Hirake! Cocotama",
  "فريرن: ما وراء نهاية الرحلة": "Sousou no Frieren",
  "فريرن": "Sousou no Frieren",
  "مازيكا بارتي": "Mazica Party",
  "دولو دالو": "Douluo Dalu",
  "كاغوراباتشي": "Kagurabachi",
  "موشوكو تينسي": "Mushoku Tensei: Jobless Reincarnation",
  "كايجو رقم 8": "Kaiju No. 8",
  "هوريميا": "Horimiya",
  "أسوار من جليد": "Koori no Jouheki",
  "فاير فورس": "Fire Force",
  "عروس البرابرة": "Hime Kishi wa Barbaroi no Yome",
  "إيرين الأعسر": "Hidarikiki no Eren",
  "الأقوى ليس بطلاً ولا حكيماً بل مقيم !": "Saikyou no Shokugyou wa Yuusha demo Kenja demo naku Kanteishi (Kari) rashii desu yo?",
  "عملاء الفصول الأربعة : رقصة الربيع": "Shunkashuutou Daikousha: Haru no Mai",
  "ورشة قبعة الساحرة": "Witch Hat Atelier",
  "شياطين مملكة الظل": "Daemons of the Shadow Realm",
  "مغامرات جوجو العجيبة": "JoJo's Bizarre Adventure",
  "جوجوتسو كايسن": "Jujutsu Kaisen",
  "جوجتسو كايسن": "Jujutsu Kaisen",
  "باكي-دو: الساموراي الذي لا يقهر": "Baki-Dou",
  "الحساب الميت": "Dead Account",
  "محكوم عليه أن يكون بطلاً": "Sentenced to Be a Hero",
  "بلاك كلوفر": "Black Clover",
  "شيبوجي: ألعاب الموت": "Shibou Yuugi de Meshi wo Kuu.",
  "لعبة الموت": "Shibou Yuugi de Meshi wo Kuu.",
  "هانا كيمي": "Hana-Kimi",
  "ري زيرو": "Re:ZERO -Starting Life in Another World-",
  "ون بيس الدبلجة الجديدة": "One Piece",
  "يوغي يو أرك فايف": "Yu-Gi-Oh! ARC-V",
  "أيام ساكاموتو": "SAKAMOTO DAYS",
  "فارس المظلة": "The Knight in the Area",
  "اكوداما درايف": "Akudama Drive",
  "سلة الفواكة": "Fruits Basket (2019)",
  "المدبرة والبوكيمون": "Pokemon Concierge",
  "نزال الأبطال": "Mazica Party",
  "الأشاوس": "Hakugei: Legend of the Moby Dick",
  "مدرسة الكونغ فو": "Tekken Chinmi",
  "أنا وأخواتي": "Tsuyoshi Shikkari Shinasai",
  "الخدمة الخفية": "The Marginal Service",
  "أسرار المحيط": "Nanatsu no Umi no Tico",
  "مطعم الأصدقاء": "Bananya",
  "فولترون": "Voltron",
  "مونستر هنتر ستوريز": "Monster Hunter Stories: Ride On",
  "أساطير فى قادم الزمان": "Asateer: Mirai no Mukashibanashi",
  "أجنحة الكاندام": "Mobile Suit Gundam Wing",
  "ماشيل: السحر والعضلات": "Mashle: Magic and Muscles",
  "ماشيل": "Mashle: Magic and Muscles",
  "تسوكيميتشي: فانتازيا القمر": "TSUKIMICHI -Moonlit Fantasy-",
  "السلايم": "That Time I Got Reincarnated as a Slime",
  "أبطال الديجيتال الجزء الرابع": "Digimon Frontier",
};

let fullCatalogCache: { expiresAt: number; items: AnimeZidCatalogItem[] } | null = null;
let fullCatalogInFlight: Promise<AnimeZidCatalogItem[]> | null = null;

async function getFullMergedCatalog(): Promise<AnimeZidCatalogItem[]> {
  if (fullCatalogCache && fullCatalogCache.expiresAt > Date.now()) {
    return fullCatalogCache.items;
  }
  if (fullCatalogInFlight) {
    return fullCatalogInFlight;
  }

  fullCatalogInFlight = (async () => {
    try {
      const urls = [
        `${ANIMEZID_ORIGIN}/category.php?cat=dubbed-anime&series_sort=newest&series_page=1`,
        `${ANIMEZID_ORIGIN}/category.php?cat=dubbed-anime&series_sort=newest&series_page=2`,
        `${ANIMEZID_ORIGIN}/category.php?cat=spacetoon&series_sort=newest&series_page=1`,
        `${ANIMEZID_ORIGIN}/category.php?cat=spacetoon&series_sort=newest&series_page=2`,
      ];

      const pages = await Promise.all(
        urls.map((u) => fetchHtml(u).catch(() => "")),
      );

      const merged = new Map<string, AnimeZidCatalogItem>();
      for (const html of pages) {
        if (!html) continue;
        const $ = load(html);
        const cards = parseCards($, false);
        for (const item of cards) {
          if (item.mediaType !== "series") continue;
          // Exclude non-dubbed entries in spacetoon
          if (item.badge === "مترجم" && !item.title.includes("مدبلج") && !item.slug.endsWith("-ar")) {
            continue;
          }
          const cleanTitle = cleanArabicTitle(item.title) || item.title;
          if (!merged.has(item.slug)) {
            merged.set(item.slug, {
              ...item,
              title: cleanTitle,
              badge: item.badge.includes("مدبلج") ? item.badge : "مدبلج",
            });
          }
        }
      }

      // Add extra dubbed anime from cat=anime if not already present
      for (const ex of EXTRA_DUBBED_SLUGS) {
        if (!merged.has(ex.slug)) {
          merged.set(ex.slug, {
            id: ex.slug,
            slug: ex.slug,
            url: seriesUrlFromSlug(ex.slug),
            title: cleanArabicTitle(ex.title) || ex.title,
            poster: "",
            badge: "مدبلج",
            year: ex.year,
            seasonsCount: ex.seasonsCount,
            episodesCount: ex.episodesCount,
            mediaType: "series",
          });
        }
      }

      // Resolve missing posters for the few extra items in parallel
      const missingPosters = [...merged.values()].filter((it) => !it.poster);
      if (missingPosters.length > 0) {
        await Promise.all(
          missingPosters.map(async (it) => {
            try {
              const h = await fetchHtml(seriesUrlFromSlug(it.slug));
              const $ = load(h);
              const og = String(
                $("meta[property='og:image']").attr("content") ||
                  $(".az-series-detail-hero__poster img").first().attr("src") ||
                  "",
              ).trim();
              if (og) {
                it.poster = og.startsWith("http") ? og : `${ANIMEZID_ORIGIN}/${og.replace(/^\/+/, "")}`;
              }
            } catch {}
          }),
        );
      }

      const items = [...merged.values()];
      if (items.length > 0) {
        fullCatalogCache = {
          expiresAt: Date.now() + 25 * 60_000,
          items,
        };
      }
      return items;
    } finally {
      fullCatalogInFlight = null;
    }
  })();

  return fullCatalogInFlight;
}

export async function getAnimeZidCatalog(opts: {
  page?: number;
  sort?: string;
  q?: string;
  upstream?: boolean;
}): Promise<AnimeZidCatalogResult> {
  const page = Math.max(1, Number(opts.page) || 1);
  const sort = ["newest", "oldest", "name"].includes(String(opts.sort || ""))
    ? String(opts.sort)
    : "newest";
  const q = String(opts.q || "").trim();
  const upstream = opts.upstream !== false;
  const cacheKey = `v3|${sort}|${page}|${upstream ? 1 : 0}|${q.toLowerCase()}`;

  const cached = catalogCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const allCatalog = await getFullMergedCatalog();
  let result: AnimeZidCatalogResult;

  if (q.length >= 2) {
    const matchedMap = new Map<string, AnimeZidCatalogItem>();
    for (const item of allCatalog) {
      // Unified token matching: ة/ه, hamza, word order and generic
      // qualifiers no longer zero the dubbed-anime catalog.
      if (matchesSearchQuery(q, item.title, item.slug)) {
        matchedMap.set(item.slug, item);
      }
    }

    if (upstream) try {
      const searchUrl = `${ANIMEZID_ORIGIN}/search.php?keywords=${encodeURIComponent(q)}`;
      const html = await fetchHtml(searchUrl);
      const $ = load(html);
      const allCards = parseCards($, false);
      for (const c of allCards) {
        if (c.mediaType === "series" && (c.badge.includes("مدبلج") || c.slug.endsWith("-ar")) && matchesSearchQuery(q, c.title, c.slug)) {
          if (!matchedMap.has(c.slug)) {
            matchedMap.set(c.slug, {
              ...c,
              title: cleanArabicTitle(c.title) || c.title,
            });
          }
        }
      }
    } catch {}

    result = {
      results: [...matchedMap.values()].sort((a, b) =>
        scoreSearchMatch(q, null, b.title, b.slug) - scoreSearchMatch(q, null, a.title, a.slug)),
      page: 1,
      totalPages: 1,
      hasNext: false,
      sort,
    };
  } else {
    let items = [...allCatalog];
    if (sort === "oldest") {
      items.sort((a, b) => (Number(a.year) || 9999) - (Number(b.year) || 9999));
    } else if (sort === "name") {
      items.sort((a, b) => a.title.localeCompare(b.title, "ar"));
    }

    // Return the entire combined catalog on page 1 so the user sees all 192+ dubbed anime immediately
    result = {
      results: page === 1 ? items : [],
      page: 1,
      totalPages: 1,
      hasNext: false,
      sort,
    };
  }

  catalogCache.set(cacheKey, { expiresAt: Date.now() + 15 * 60_000, value: result });
  if (catalogCache.size > 100) {
    const oldest = catalogCache.keys().next().value;
    if (oldest) catalogCache.delete(oldest);
  }
  return result;
}

const ANILIST_MEDIA_FIELDS = `
  id
  idMal
  title { romaji english native }
  coverImage { large extraLarge }
  bannerImage
  description
  episodes
  duration
  status
  format
  source
  averageScore
  meanScore
  popularity
  favourites
  genres
  startDate { year month day }
  endDate { year month day }
  rankings { rank type allTime }
  studios(isMain: true) { nodes { name isAnimationStudio } }
  trailer { id site thumbnail }
  characters(sort: [ROLE, RELEVANCE], page: 1, perPage: 18) {
    edges {
      role
      node {
        id
        name { full }
        image { large }
      }
    }
  }
  relations {
    edges {
      relationType
      node {
        id
        type
        title { romaji english }
        coverImage { large }
        averageScore
      }
    }
  }
  recommendations(sort: RATING_DESC, page: 1, perPage: 10) {
    nodes {
      mediaRecommendation {
        id
        title { romaji english }
        coverImage { large }
        averageScore
      }
    }
  }
`;

const ANILIST_QUERY = `query ($search: String) {
  Page(page: 1, perPage: 6) {
    media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
      ${ANILIST_MEDIA_FIELDS}
    }
  }
}`;

const ANILIST_BY_MAL_QUERY = `query ($idMal: Int) {
  Media(idMal: $idMal, type: ANIME) {
    ${ANILIST_MEDIA_FIELDS}
  }
}`;

async function fetchJikanTrailer(idMal: number): Promise<{ id: string; site: string; thumbnail?: string | null } | null> {
  try {
    const res = await fetch(`https://api.jikan.moe/v4/anime/${idMal}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(3_500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as any;
    const ytId =
      json?.data?.trailer?.youtube_id ||
      (() => {
        const embed = String(json?.data?.trailer?.embed_url || "");
        const m = embed.match(/\/embed\/([A-Za-z0-9_-]{6,})/);
        return m ? m[1] : "";
      })();
    if (ytId) {
      return {
        id: String(ytId),
        site: "youtube",
        thumbnail: json?.data?.trailer?.images?.maximum_image_url || json?.data?.trailer?.images?.large_image_url || `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`,
      };
    }
  } catch {}
  return null;
}

async function fetchJikanFirstMalId(term: string): Promise<number | null> {
  try {
    const res = await fetch(`https://api.jikan.moe/v4/anime?q=${encodeURIComponent(term)}&limit=5`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(4_500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as any;
    const rows: any[] = Array.isArray(json?.data) ? json.data : [];
    if (!rows.length) return null;
    const preferred = rows.find((r) => String(r?.type || "").toUpperCase() === "TV" && Number(r?.mal_id) > 0)
      || rows.find((r) => Number(r?.mal_id) > 0);
    return preferred?.mal_id ? Number(preferred.mal_id) : null;
  } catch {
    return null;
  }
}

function normTitleMatch(s: unknown): string {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function pickBestAnilistMedia(list: any[], searchTerm: string): any | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  if (list.length === 1) return list[0];
  const needle = normTitleMatch(searchTerm);
  let best = list[0];
  let bestScore = -1e9;
  for (let i = 0; i < list.length; i += 1) {
    const m = list[i];
    if (!m?.id) continue;
    let score = (list.length - i) * 20;
    const fmt = String(m.format || "").toUpperCase();
    if (fmt === "TV") score += 45;
    else if (fmt === "MOVIE" || fmt === "ONA") score += 20;
    else if (fmt === "SPECIAL" || fmt === "MUSIC") score -= 35;

    const charCount = Array.isArray(m.characters?.edges) ? m.characters.edges.length : 0;
    const relCount = Array.isArray(m.relations?.edges) ? m.relations.edges.length : 0;
    const recCount = Array.isArray(m.recommendations?.nodes) ? m.recommendations.nodes.length : 0;
    score += Math.min(charCount, 18) * 3;
    score += Math.min(relCount, 6) * 2;
    score += Math.min(recCount, 6) * 2;
    if (charCount === 0 && recCount === 0 && !m.averageScore) score -= 50;

    const pop = Number(m.popularity || 0);
    if (pop > 0) score += Math.min(35, Math.log10(pop + 1) * 7);

    const tEn = normTitleMatch(m.title?.english);
    const tRo = normTitleMatch(m.title?.romaji);
    if (needle && (tEn === needle || tRo === needle)) score += 60;
    else if (needle && (tEn.includes(needle) || tRo.includes(needle))) score += 20;

    if (score > bestScore) {
      bestScore = score;
      best = m;
    }
  }
  return best;
}

async function queryAnilistGraphql(query: string, variables: Record<string, any>): Promise<any | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(8_000),
      });
      if (res.status === 429 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 700));
        continue;
      }
      if (!res.ok) return null;
      return await res.json();
    } catch {
      if (attempt === 0) await new Promise((r) => setTimeout(r, 350));
    }
  }
  return null;
}

async function buildAnilistInfoFromMedia(media: any): Promise<AnimeZidAnilistInfo> {
  let trailer: { id: string; site: string; thumbnail?: string | null } | null =
    media.trailer?.id && String(media.trailer?.site || "").toLowerCase() === "youtube"
      ? {
          id: String(media.trailer.id),
          site: "youtube",
          thumbnail: media.trailer.thumbnail || `https://img.youtube.com/vi/${media.trailer.id}/hqdefault.jpg`,
        }
      : null;

  const idMal = media.idMal ? Number(media.idMal) : null;
  if (!trailer && idMal) {
    trailer = await fetchJikanTrailer(idMal);
  }

  const allTimeRank =
    media.rankings?.find((r: any) => r?.allTime && r?.type === "RATED")?.rank ||
    media.rankings?.[0]?.rank ||
    null;

  return {
    id: Number(media.id),
    idMal,
    title: {
      romaji: media.title?.romaji ?? null,
      english: media.title?.english ?? null,
      native: media.title?.native ?? null,
    },
    coverImage: {
      large: media.coverImage?.large ?? null,
      extraLarge: media.coverImage?.extraLarge ?? null,
    },
    bannerImage: media.bannerImage ?? null,
    description: media.description
      ? String(media.description)
          .replace(/<br\s*\/?>/gi, "\n")
          .replace(/<[^>]+>/g, "")
          .replace(/\n{3,}/g, "\n\n")
          .trim()
      : null,
    episodes: media.episodes ? Number(media.episodes) : null,
    duration: media.duration ? Number(media.duration) : null,
    status: media.status ?? null,
    format: media.format ?? null,
    source: media.source ?? null,
    averageScore: media.averageScore ? Number(media.averageScore) : null,
    meanScore: media.meanScore ? Number(media.meanScore) : null,
    popularity: media.popularity ? Number(media.popularity) : null,
    favourites: media.favourites ? Number(media.favourites) : null,
    rank: allTimeRank ? Number(allTimeRank) : null,
    genres: Array.isArray(media.genres) ? media.genres.map(String) : [],
    studios: Array.isArray(media.studios?.nodes)
      ? media.studios.nodes.map((n: any) => String(n?.name || "")).filter(Boolean)
      : [],
    startYear: media.startDate?.year ? Number(media.startDate.year) : null,
    startDate: media.startDate ?? null,
    endDate: media.endDate ?? null,
    trailer,
    characters: Array.isArray(media.characters?.edges)
      ? media.characters.edges
          .map((edge: any) => ({
            id: Number(edge?.node?.id || 0),
            role: String(edge?.role || ""),
            name: String(edge?.node?.name?.full || ""),
            image: edge?.node?.image?.large || null,
          }))
          .filter((c: any) => c.id && c.name)
      : [],
    relations: Array.isArray(media.relations?.edges)
      ? media.relations.edges
          .filter((e: any) => e?.node?.id && (!e?.node?.type || e.node.type === "ANIME"))
          .map((e: any) => ({
            id: Number(e.node.id),
            relationType: String(e.relationType || "OTHER"),
            title: {
              romaji: e.node.title?.romaji ?? null,
              english: e.node.title?.english ?? null,
            },
            coverImage: { large: e.node.coverImage?.large ?? null },
            averageScore: e.node.averageScore ? Number(e.node.averageScore) : null,
          }))
      : [],
    recommendations: Array.isArray(media.recommendations?.nodes)
      ? media.recommendations.nodes
          .filter((n: any) => n?.mediaRecommendation?.id)
          .map((n: any) => ({
            id: Number(n.mediaRecommendation.id),
            title: {
              romaji: n.mediaRecommendation.title?.romaji ?? null,
              english: n.mediaRecommendation.title?.english ?? null,
            },
            coverImage: { large: n.mediaRecommendation.coverImage?.large ?? null },
            averageScore: n.mediaRecommendation.averageScore ? Number(n.mediaRecommendation.averageScore) : null,
          }))
      : [],
  };
}

async function fetchAnilistByTitle(candidates: string[], titleAr?: string): Promise<AnimeZidAnilistInfo | null> {
  const expanded: string[] = [];
  if (titleAr) {
    const cleanAr = cleanArabicTitle(titleAr);
    if (ARABIC_TO_ANILIST_SEARCH[titleAr]) expanded.push(ARABIC_TO_ANILIST_SEARCH[titleAr]);
    if (cleanAr && ARABIC_TO_ANILIST_SEARCH[cleanAr] && !expanded.includes(ARABIC_TO_ANILIST_SEARCH[cleanAr])) {
      expanded.push(ARABIC_TO_ANILIST_SEARCH[cleanAr]);
    }
    for (const [k, v] of Object.entries(ARABIC_TO_ANILIST_SEARCH)) {
      if (cleanAr && (cleanAr.includes(k) || k.includes(cleanAr))) {
        if (!expanded.includes(v)) expanded.push(v);
      }
    }
  }
  for (const c of candidates) {
    const t = c.trim();
    if (t.length >= 2 && !expanded.includes(t)) expanded.push(t);
  }
  if (!expanded.length) return null;

  const cacheKey = `v3|${expanded[0].toLowerCase()}`;
  const cached = anilistCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  for (const term of expanded) {
    const json = await queryAnilistGraphql(ANILIST_QUERY, { search: term });
    const mediaList: any[] = Array.isArray(json?.data?.Page?.media) ? json.data.Page.media : [];
    const media = pickBestAnilistMedia(mediaList, term);
    if (media?.id) {
      const info = await buildAnilistInfoFromMedia(media);
      anilistCache.set(cacheKey, { expiresAt: Date.now() + 6 * 3600_000, value: info });
      return info;
    }
  }

  // Fallback via Jikan (MAL ID -> AniList) if AniList search missed
  for (const term of expanded.filter((x) => /[A-Za-z]/.test(x)).slice(0, 2)) {
    const malId = await fetchJikanFirstMalId(term);
    if (malId) {
      const json = await queryAnilistGraphql(ANILIST_BY_MAL_QUERY, { idMal: malId });
      const media = json?.data?.Media;
      if (media?.id) {
        const info = await buildAnilistInfoFromMedia(media);
        anilistCache.set(cacheKey, { expiresAt: Date.now() + 6 * 3600_000, value: info });
        return info;
      }
    }
  }

  // Never poison null for 30m on transient errors — retry again after 45s
  anilistCache.set(cacheKey, { expiresAt: Date.now() + 45_000, value: null });
  return null;
}

// Pre-warm full merged catalog in background
void getFullMergedCatalog().catch(() => {});

function parseEpisodesFromHtml($: ReturnType<typeof load>): AnimeZidEpisode[] {
  const episodes: AnimeZidEpisode[] = [];
  const seenVid = new Set<string>();

  $("a[href*='watch.php?vid=']").each((_, el) => {
    const a = $(el);
    const href = String(a.attr("href") || "").trim();
    const vidMatch = href.match(/[?&]vid=([a-zA-Z0-9_-]+)/);
    if (!vidMatch) return;
    const vid = vidMatch[1];

    if (a.closest(".az-series-start, .az-series-latest-rail, .az-series-latest").length > 0 && seenVid.size === 0) {
      return;
    }
    if (seenVid.has(vid)) return;

    const text = a.text().replace(/\s+/g, " ").trim();
    if (/^(?:أحدث حلقة|ابدأ الموسم)/i.test(text)) return;

    seenVid.add(vid);
    const numMatch =
      text.match(/الحلقة\s+(?:الخاصة\s+)?(\d+(?:\.\d+)?)/) ||
      text.match(/^(\d+(?:\.\d+)?)\b/);
    const numVal = numMatch ? Number.parseFloat(numMatch[1]) : episodes.length + 1;
    const numLabel = numMatch ? numMatch[1] : String(numVal);

    const durMatch = text.match(/\b(\d{1,2}:\d{2}(?::\d{2})?)\b/);
    const watchUrl = href.startsWith("http")
      ? href
      : `${ANIMEZID_ORIGIN}/${href.replace(/^\/+/, "")}`;

    episodes.push({
      number: Number.isFinite(numVal) ? numVal : episodes.length + 1,
      numberLabel: numLabel,
      vid,
      watchUrl,
      title: `الحلقة ${numLabel}`,
      duration: durMatch ? durMatch[1] : "",
    });
  });

  episodes.sort((a, b) => a.number - b.number);
  return episodes;
}

export async function getAnimeZidDetail(
  rawSlug: string,
  requestedSeason?: number,
): Promise<AnimeZidDetailResult> {
  const slug = decodeSlugSafe(rawSlug);
  const seasonKey = requestedSeason && requestedSeason > 0 ? requestedSeason : 0;
  const cacheKey = `${slug}|${seasonKey}`;

  const cached = detailCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const seriesUrl = seriesUrlFromSlug(slug);
  const html = await fetchHtml(seriesUrl);
  const $ = load(html);

  const rawTitle = String($("h1").first().text() || $("meta[property='og:title']").attr("content") || slug).trim();
  const titleAr = cleanArabicTitle(rawTitle) || rawTitle;
  const poster = String(
    $("meta[property='og:image']").attr("content") ||
      $(".az-series-detail-hero__poster img").first().attr("src") ||
      "",
  ).trim();

  const heroNode = $(".az-series-detail-hero").first();
  const heroText = heroNode.length ? extractSpacedMetaText($, heroNode) : "";
  const descRaw = $(".az-series-description__copy").first().text().replace(/\s+/g, " ").trim()
    || String($("meta[name='description']").attr("content") || "").trim();

  const englishCandidates = extractEnglishCandidates(descRaw);
  const slugCandidate = slugToEnglishTitle(slug);
  if (slugCandidate && !englishCandidates.some((c) => c.toLowerCase() === slugCandidate.toLowerCase())) {
    englishCandidates.push(slugCandidate);
  }
  // Start AniList enrichment NOW, in parallel with season/episode paging
  // below, instead of serially after it. Episodes must not wait on it.
  const anilistPromise = fetchAnilistByTitle([...englishCandidates, titleAr], titleAr).catch(() => null);
  const yearMatch = heroText.match(/\b(19\d{2}|20\d{2})\b/);
  const viewsMatch = heroText.match(/([\d,]+)\s*مشاهدة/);
  const counts = parseMetaCounts(heroText);

  const seasons: AnimeZidSeason[] = [];
  const seenSeasons = new Set<number>();
  $("a[href*='/season/']").each((_, el) => {
    const a = $(el);
    const href = String(a.attr("href") || "").trim();
    const m = href.match(/\/season\/(\d+)/);
    if (!m) return;
    const sNum = Number.parseInt(m[1], 10);
    if (!sNum || seenSeasons.has(sNum)) return;
    seenSeasons.add(sNum);
    const metaNode = a.find(".az-card__meta").first();
    const txt = metaNode.length ? extractSpacedMetaText($, metaNode) : a.text().replace(/\s+/g, " ").trim();
    const epM = txt.match(/(?:^|\s)(\d{1,4})\s*حلقة/);
    seasons.push({
      seasonNumber: sNum,
      label: `الموسم ${sNum}`,
      url: href.startsWith("http") ? href : `${ANIMEZID_ORIGIN}/${href.replace(/^\/+/, "")}`,
      episodeCount: epM ? Number.parseInt(epM[1], 10) || 0 : 0,
    });
  });
  seasons.sort((a, b) => a.seasonNumber - b.seasonNumber);

  let activeSeason = seasonKey > 0 ? seasonKey : (seasons[0]?.seasonNumber ?? 1);
  let episodes = parseEpisodesFromHtml($);

  let $activeSeasonDoc = $;
  let activeSeasonUrl = seriesUrl;
  if (seasons.length > 0) {
    const targetSeason = seasons.find((s) => s.seasonNumber === activeSeason) || seasons[0];
    activeSeason = targetSeason.seasonNumber;
    activeSeasonUrl = targetSeason.url;
    if (seasonKey > 0 || seasons.length > 1 || (targetSeason.episodeCount > 0 && episodes.length < targetSeason.episodeCount)) {
      try {
        const sHtml = await fetchHtml(targetSeason.url, seriesUrl);
        const $s = load(sHtml);
        const seasonEps = parseEpisodesFromHtml($s);
        if (seasonEps.length > 0) {
          episodes = seasonEps;
          $activeSeasonDoc = $s;
        }
      } catch {
        // Keep root episodes as fallback
      }
    }
  }
  // Fetch paginated season episodes (AnimeZid shows 60 episodes per page, e.g. Dragon Ball Super has 131 across 3 pages)
  const extraPageUrls = extractAnimeZidSeasonPageUrls($activeSeasonDoc, activeSeasonUrl);
  if (extraPageUrls.length > 0) {
    const pageResults = await Promise.all(
      extraPageUrls.map((pageUrl) =>
        fetchHtml(pageUrl, activeSeasonUrl)
          .then((html) => parseEpisodesFromHtml(load(html)))
          .catch(() => [] as AnimeZidEpisode[]),
      ),
    );
    const mergedByVid = new Map<string, AnimeZidEpisode>();
    for (const ep of episodes) mergedByVid.set(ep.vid, ep);
    for (const list of pageResults) {
      for (const ep of list) {
        if (!mergedByVid.has(ep.vid)) mergedByVid.set(ep.vid, ep);
      }
    }
    episodes = [...mergedByVid.values()].sort((a, b) => a.number - b.number);
  }

  // Return episodes as soon as they are ready: give the parallel AniList
  // enrichment a short grace window, then answer without it and let it
  // fill the detail cache in the background for the next open.
  const anilist = await Promise.race([
    anilistPromise,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
  ]);

  const result: AnimeZidDetailResult = {
    slug,
    url: seriesUrl,
    rawTitle,
    titleAr,
    englishTitle: anilist?.title?.english || anilist?.title?.romaji || englishCandidates[0] || "",
    poster,
    badge: "مدبلج",
    year: yearMatch ? yearMatch[1] : (anilist?.startYear ? String(anilist.startYear) : ""),
    views: viewsMatch ? viewsMatch[1] : "",
    seasonsCount: seasons.length || counts.seasonsCount || 1,
    episodesCount: episodes.length || counts.episodesCount || 0,
    rawDescription: cleanAnimeZidDescription(descRaw),
    seasons,
    activeSeason,
    episodes,
    anilist,
  };

  detailCache.set(cacheKey, { expiresAt: Date.now() + (anilist ? 6 * 3600_000 : 90_000), value: result });
  if (!anilist) {
    void anilistPromise.then((late) => {
      if (!late) return;
      const enriched: AnimeZidDetailResult = {
        ...result,
        englishTitle: late.title?.english || late.title?.romaji || result.englishTitle,
        year: result.year || (late.startYear ? String(late.startYear) : ""),
        anilist: late,
      };
      detailCache.set(cacheKey, { expiresAt: Date.now() + 6 * 3600_000, value: enriched });
    }).catch(() => {});
  }
  if (detailCache.size > 200) {
    const oldest = detailCache.keys().next().value;
    if (oldest) detailCache.delete(oldest);
  }
  return result;
}

export function unsealXorToken(sealedHex: string, maskHex: string): string {
  if (!/^[a-f0-9]{64}$/i.test(sealedHex) || !/^[a-f0-9]{64}$/i.test(maskHex)) return "";
  let out = "";
  for (let i = 0; i < 64; i += 2) {
    const val = Number.parseInt(sealedHex.slice(i, i + 2), 16) ^ Number.parseInt(maskHex.slice(i, i + 2), 16);
    out += val.toString(16).padStart(2, "0");
  }
  return out;
}

export function buildPlaybackAuthHeader(targetUrl: string, csrf: string, token: string): Record<string, string> {
  if (csrf) return { "X-Playback-CSRF": csrf };
  const pathname = new URL(targetUrl).pathname;
  const proof = crypto.createHash("sha256").update(`${token}|${pathname}`).digest("hex");
  return { "X-Playback-Proof": proof };
}

// The source now returns a ready-made per-source resolve path (`jtkop`) in
// the session response; its source segment differs from the source `id`.
// Accept only same-origin web-playback session paths — anything else is
// dropped and the legacy built path is used instead.
export function sanitizeAnimeZidResolvePath(raw: unknown): string | undefined {
  const path = String(raw || "").trim();
  if (!path.startsWith("/web-playback/sessions/")) return undefined;
  if (/[\s\\]/.test(path) || path.includes("://") || path.includes("..")) return undefined;
  return path;
}

// Pick the resolve path for a source: the source-provided `jtkop` path when
// present (looked up by base id, so the MegaMax __mm720/__mm1080/__mmalt
// tiers all resolve through the same base source), else the legacy built
// path. The playback proof is computed over this exact pathname.
export function pickAnimeZidResolvePath(
  session: { sessionId: string; sources: AnimeZidServerSource[] },
  sourceId: string,
): string {
  const baseSourceId = String(sourceId || "").replace(/__(mm720|mm1080|mmalt)$/, "");
  const source = session.sources.find((src) => src.id === baseSourceId);
  const provided = sanitizeAnimeZidResolvePath(source?.resolvePath);
  if (provided) return provided;
  return `/web-playback/sessions/${encodeURIComponent(session.sessionId)}/sources/${encodeURIComponent(baseSourceId)}/resolve`;
}

function mergeCookies(existing: Map<string, string>, res: Response): void {
  const rawList: string[] = typeof (res.headers as any).getSetCookie === "function"
    ? (res.headers as any).getSetCookie()
    : (res.headers.get("set-cookie") ? [res.headers.get("set-cookie") as string] : []);
  for (const raw of rawList) {
    const first = String(raw || "").split(";")[0];
    const eq = first.indexOf("=");
    if (eq > 0) {
      existing.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
    }
  }
}

function formatCookies(cookies: Map<string, string>): string {
  return Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join("; ");
}

function scoreProvider(provider: string): { supportsNative: boolean; priority: number } {
  const p = provider.toLowerCase();
  if (p.includes("megamax")) return { supportsNative: true, priority: 100 };
  if (p.includes("uqload")) return { supportsNative: true, priority: 90 };
  if (p.includes("vidtube")) return { supportsNative: false, priority: 60 };
  if (p.includes("streamruby")) return { supportsNative: false, priority: 55 };
  if (p.includes("streamwish")) return { supportsNative: true, priority: 20 };
  if (p.includes("dood")) return { supportsNative: true, priority: 40 };
  if (p.includes("abyss")) return { supportsNative: false, priority: 35 };
  return { supportsNative: false, priority: 20 };
}

async function createPlaybackSessionOnce(vid: string, cacheSession = true): Promise<CachedSession> {
  if (cacheSession) {
    const existing = sessionCache.get(vid);
    if (existing && existing.expiresAt > Date.now()) return existing;
  }

  const playUrl = `${ANIMEZID_ORIGIN}/play.php?vid=${encodeURIComponent(vid)}`;
  const cookies = new Map<string, string>();
  const pageRes = await fetch(playUrl, {
    headers: {
      "User-Agent": BROWSER_UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      Referer: `${ANIMEZID_ORIGIN}/`,
    },
    signal: AbortSignal.timeout(15_000),
    redirect: "follow",
  });
  if (!pageRes.ok) throw new Error(`animezid_play_http_${pageRes.status}`);
  mergeCookies(cookies, pageRes);
  const html = await pageRes.text();
  const premiereReleaseAt = parseAnimeZidPremiereReleaseAt(html);
  if (premiereReleaseAt) {
    premiereCache.set(vid, {
      releaseAt: premiereReleaseAt,
      expiresAt: Math.min(premiereReleaseAt, Date.now() + 10 * 60_000),
    });
    throw new AnimeZidPremiereError(premiereReleaseAt);
  }

  const csrf = html.match(/data-playback-csrf="([^"]+)"/)?.[1] || "";
  const pbA = html.match(/data-pb-a="([^"]+)"/)?.[1] || "";
  const pbB = html.match(/data-pb-b="([^"]+)"/)?.[1] || "";
  const token = csrf ? "" : unsealXorToken(pbA, pbB);
  if (!csrf && !token) {
    // A missing token on an app-exclusive page is a known, honest state,
    // not a transient failure. Pages that still carry a token never reach
    // here, so real servers are never hidden by this detection.
    if (isAnimeZidAppExclusivePage(html)) {
      appExclusiveCache.set(vid, { expiresAt: Date.now() + 10 * 60_000 });
      throw new AnimeZidAppExclusiveError();
    }
    throw new Error("animezid_playback_token_missing");
  }

  const sessionsUrl = `${ANIMEZID_ORIGIN}/web-playback/sessions`;
  const authHdr = buildPlaybackAuthHeader(sessionsUrl, csrf, token);
  const cookieHeader = formatCookies(cookies);

  const sessRes = await fetch(sessionsUrl, {
    method: "POST",
    headers: {
      "User-Agent": BROWSER_UA,
      "Content-Type": "application/json",
      Accept: "application/json, text/plain, */*",
      Origin: ANIMEZID_ORIGIN,
      "Sec-Fetch-Dest": "empty",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-origin",
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...authHdr,
    },
    body: JSON.stringify({ content_id: vid }),
    signal: AbortSignal.timeout(15_000),
  });
  mergeCookies(cookies, sessRes);
  if (!sessRes.ok) {
    throw new Error(`animezid_session_http_${sessRes.status}`);
  }
  const sessJson = (await sessRes.json()) as any;
  const sessionId = String(sessJson?.session_id || "").trim();
  if (!sessionId) throw new Error("animezid_session_id_missing");

  const rawSources: any[] = Array.isArray(sessJson?.sources) ? sessJson.sources : [];
  const sources: AnimeZidServerSource[] = rawSources
    .map((s) => {
      const provider = String(s?.provider || "سيرفر").trim();
      const type: "embedded_web" | "download" = s?.type === "download" ? "download" : "embedded_web";
      const ranked = scoreProvider(provider);
      const resolvePath = sanitizeAnimeZidResolvePath(s?.jtkop);
      return {
        id: String(s?.id || "").trim(),
        provider,
        type,
        label: String(s?.label || provider).trim(),
        quality: String(s?.quality || (provider.toLowerCase().includes("uqload") ? "1080p" : "720p")),
        supportsNative: ranked.supportsNative,
        priority: ranked.priority,
        ...(resolvePath ? { resolvePath } : {}),
      };
    })
    .filter((s) => s.id)
    .sort((a, b) => b.priority - a.priority);

  const session: CachedSession = {
    vid,
    playUrl,
    sessionId,
    csrf,
    token,
    cookieHeader: formatCookies(cookies),
    sources,
    expiresAt: Date.now() + 8 * 60_000,
  };
  if (cacheSession) sessionCache.set(vid, session);
  return session;
}

async function createPlaybackSession(vid: string, fresh = false): Promise<CachedSession> {
  if (fresh) return createPlaybackSessionOnce(vid, false);
  const existing = sessionCache.get(vid);
  if (existing && existing.expiresAt > Date.now()) return existing;
  const premiere = premiereCache.get(vid);
  if (premiere && premiere.expiresAt > Date.now() && premiere.releaseAt > Date.now()) {
    throw new AnimeZidPremiereError(premiere.releaseAt);
  }
  const appExclusive = appExclusiveCache.get(vid);
  if (appExclusive && appExclusive.expiresAt > Date.now()) {
    throw new AnimeZidAppExclusiveError();
  }
  let pending = sessionInFlight.get(vid);
  if (!pending) {
    pending = (async () => {
      try {
        return await createPlaybackSessionOnce(vid);
      } catch (err) {
        const msg = String((err as any)?.message || err || "");
        // A stale page/token pair can make the source answer 403/404 once;
        // one fresh page+session attempt separates that from a real outage.
        if (msg === "animezid_session_http_403" || msg === "animezid_session_http_404") {
          return createPlaybackSessionOnce(vid);
        }
        throw err;
      }
    })().finally(() => sessionInFlight.delete(vid));
    sessionInFlight.set(vid, pending);
  }
  return pending;
}

export async function getAnimeZidServers(vid: string): Promise<{
  vid: string;
  watchSources: AnimeZidServerSource[];
  downloadSources: AnimeZidServerSource[];
}> {
  const session = await createPlaybackSession(vid);
  // No warm-up resolve here: listing servers must not burn one of the
  // session's 5 source opens (2026-12-30 dubbed failure: shared session
  // quota exhausted by list warm-ups + tier variants -> 429 for viewers).
  const rawWatch = session.sources.filter((s) => s.type === "embedded_web");
  const expandedWatch: AnimeZidServerSource[] = [];
  for (const s of rawWatch) {
    if (s.provider.toLowerCase().includes("megamax") || s.label.toLowerCase().includes("megamax")) {
      expandedWatch.push({
        ...s,
        id: s.id + "__mm720",
        label: "MegaMax HD",
        provider: "MegaMax HD",
        quality: "720p",
        priority: 100,
        supportsNative: true,
      });
      expandedWatch.push({
        ...s,
        id: s.id + "__mm1080",
        label: "MegaMax FHD",
        provider: "MegaMax FHD",
        quality: "1080p",
        priority: 97,
        supportsNative: true,
      });
      expandedWatch.push({
        ...s,
        id: s.id + "__mmalt",
        label: "MegaMax احتياطي",
        provider: "MegaMax احتياطي",
        quality: "720p",
        priority: 92,
        supportsNative: true,
      });
    } else {
      expandedWatch.push(s);
    }
  }
  expandedWatch.sort((a, b) => b.priority - a.priority);
  // resolvePath is bound to the server-side playback session; the client
  // only ever picks a source by id, so it never leaves the server.
  const forClient = (src: AnimeZidServerSource): AnimeZidServerSource => {
    const { resolvePath: _resolvePath, ...rest } = src;
    return rest;
  };
  return {
    vid,
    watchSources: expandedWatch.map(forClient),
    downloadSources: session.sources.filter((src) => src.type === "download").map(forClient),
  };
}

function unpackDeanEdwards(html: string): string[] {
  const out: string[] = [];
  const regex = /eval\(function\(p,a,c,k,e,[dr]\)\{.*?\}\('([\s\S]*?)',\s*(\d+),\s*(\d+),\s*'([\s\S]*?)'\.split\('\|'\)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(html)) !== null) {
    try {
      const payload = m[1];
      const radix = Number.parseInt(m[2], 10);
      const count = Number.parseInt(m[3], 10);
      const symtab = m[4].split("|");
      const encode = (num: number): string => {
        const prefix = num < radix ? "" : encode(Math.floor(num / radix));
        const rem = num % radix;
        return prefix + (rem > 35 ? String.fromCharCode(rem + 29) : rem.toString(36));
      };
      const lookup = new Map<string, string>();
      for (let i = 0; i < count; i++) {
        const key = encode(i);
        lookup.set(key, symtab[i] || key);
      }
      out.push(payload.replace(/\b\w+\b/g, (w) => lookup.get(w) ?? w));
    } catch {
      // ignore malformed block
    }
  }
  return out;
}

function extractDirectFromTexts(texts: string[]): { url: string; type: "hls" | "mp4" } | null {
  for (const t of texts) {
    const mdCore = t.match(/MDCore\.wurl\s*=\s*['"]((?:https?:)?\/\/[^"'\s]+)['"]/i);
    if (mdCore?.[1]) {
      const raw = mdCore[1].startsWith("//") ? "https:" + mdCore[1] : mdCore[1];
      return { url: raw, type: raw.includes(".m3u8") ? "hls" : "mp4" };
    }
    const m3u8 =
      t.match(/(?:file|src)\s*[:=]\s*['"](https?:\/\/[^"'\s]+\.m3u8[^"'\s]*)['"]/i) ||
      t.match(/(https?:\/\/[^"'\s\\]+\.m3u8[^"'\s\\]*)/i);
    if (m3u8?.[1]) return { url: m3u8[1], type: "hls" };
    const mp4 =
      t.match(/(?:file|src)\s*[:=]\s*['"](https?:\/\/[^"'\s]+\.mp4[^"'\s]*)['"]/i) ||
      t.match(/(https?:\/\/[^"'\s\\]+\.mp4[^"'\s\\]*)/i);
    if (mp4?.[1]) return { url: mp4[1], type: "mp4" };
  }
  return null;
}

async function extractOkRuDirect(videoId: string): Promise<{ url: string; type: "hls" | "mp4" } | null> {
  const url = `https://ok.ru/videoembed/${encodeURIComponent(videoId)}`;
  const res = await fetch(url, {
    headers: { "User-Agent": EMBED_PROXY_UA, Referer: "https://ok.ru/" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const html = await res.text();
  const dataOptions = html.match(/data-options="([^"]+)"/)?.[1];
  if (!dataOptions) return null;
  const decoded = dataOptions
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'");
  const outer = JSON.parse(decoded);
  const metaRaw = outer?.flashvars?.metadata;
  const meta = typeof metaRaw === "string" ? JSON.parse(metaRaw) : metaRaw;
  const hlsUrl = meta?.hlsManifestUrl || meta?.hlsMasterPlaylistUrl;
  if (hlsUrl && typeof hlsUrl === "string") {
    return { url: hlsUrl, type: "hls" };
  }
  const videos: any[] = Array.isArray(meta?.videos) ? meta.videos : [];
  const preferred = ["full", "hd", "sd", "low", "lowest"];
  for (const q of preferred) {
    const v = videos.find((x) => String(x?.name || "").toLowerCase() === q && x?.url);
    if (v?.url) return { url: String(v.url), type: "mp4" };
  }
  return videos[0]?.url ? { url: String(videos[0].url), type: "mp4" } : null;
}

async function extractVoeDirect(
  embedUrl: string,
  referer: string,
): Promise<{ url: string; type: "hls" | "mp4"; referer: string; mirrorEmbedUrl?: string; probed?: boolean } | null> {
  try {
    const res1 = await fetch(embedUrl, {
      headers: { "User-Agent": EMBED_PROXY_UA, Referer: referer },
      signal: AbortSignal.timeout(7_000),
      redirect: "follow",
    });
    if (!res1.ok) return null;
    let html = await res1.text();
    let finalUrl = res1.url || embedUrl;

    const jsRedir = html.match(/window\.location\.href\s*=\s*['"](https?:\/\/[^'"]+)['"]/i)?.[1];
    if (jsRedir && isSafeExternalHttpUrl(jsRedir)) {
      const res2 = await fetch(jsRedir, {
        headers: { "User-Agent": EMBED_PROXY_UA, Referer: finalUrl },
        signal: AbortSignal.timeout(7_000),
        redirect: "follow",
      });
      if (res2.ok) {
        html = await res2.text();
        finalUrl = res2.url || jsRedir;
      }
    }

    const originRef = new URL(finalUrl).origin + "/";
    const jsonScript = html.match(/<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
    if (jsonScript) {
      try {
        let raw = jsonScript.trim();
        if (raw.startsWith("[") && raw.endsWith("]")) {
          const arr = JSON.parse(raw);
          if (typeof arr?.[0] === "string") raw = arr[0];
        }
        const rot13 = raw.replace(/[A-Za-z]/g, (c) => {
          const code = c.charCodeAt(0);
          const limit = c <= "Z" ? 90 : 122;
          const shifted = code + 13;
          return String.fromCharCode(limit >= shifted ? shifted : shifted - 26);
        });
        const step2 = rot13
          .replace(/(@\$|\^\^|~@|@\?|\*%|\^!|#\$)/g, "")
          .replace(/_/g, "");
        const step3 = Buffer.from(step2, "base64").toString("utf8");
        const step4 = [...step3]
          .map((ch) => String.fromCharCode(ch.charCodeAt(0) - 3))
          .reverse()
          .join("");
        const decoded = JSON.parse(Buffer.from(step4, "base64").toString("utf8"));
        const hlsSource = typeof decoded?.source === "string" ? decoded.source.trim() : "";
        if (hlsSource && isSafeExternalHttpUrl(hlsSource)) {
          return { url: hlsSource, type: hlsSource.includes(".mp4") && !hlsSource.includes(".m3u8") ? "mp4" : "hls", referer: originRef };
        }
        const directMp4 = typeof decoded?.direct_access_url === "string" ? decoded.direct_access_url.trim() : "";
        if (directMp4 && isSafeExternalHttpUrl(directMp4)) {
          return { url: directMp4, type: "mp4", referer: originRef };
        }
      } catch {}
    }

    const directFallback = extractDirectFromTexts([...unpackDeanEdwards(html), html]);
    if (directFallback) return { ...directFallback, referer: originRef };
  } catch {}
  return null;
}

// mp4upload embed pages carry the direct MP4 in the <video> tag src
// (https://aN.mp4upload.com:183/d/<token>/video.mp4). Verified live
// 2026-12-30 on the two highest-failure dubbed episodes, all three
// qualities: Range probe returned 206 with real ftyp bytes. The other
// mirrors on those episodes are not honestly extractable server-side:
// doodstream/byse/mixdrop are captcha-gated, savefiles files expired,
// krakenfiles 404, lulustream 521 — so they stay unattempted/untrusted
// and the playback probe still gates whatever this returns.
export function parseMp4UploadDirect(html: string): string | null {
  const m = html.match(/<video[^>]*\bsrc=["'](https?:\/\/[^"'\s]+\/video\.mp4[^"'\s]*)["']/i)
    || html.match(/\bsrc=["'](https?:\/\/[^"'\s]*mp4upload[^"'\s]*\/video\.mp4[^"'\s]*)["']/i);
  const url = m?.[1]?.replace(/&amp;/g, "&") || "";
  return url && isSafeExternalHttpUrl(url) ? url : null;
}

async function extractMp4UploadDirect(
  embedUrl: string,
  referer: string,
): Promise<{ url: string; type: "mp4"; referer: string; mirrorEmbedUrl?: string } | null> {
  try {
    const res = await fetch(embedUrl, {
      headers: {
        "User-Agent": EMBED_PROXY_UA,
        Referer: referer,
        "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
        "Sec-Fetch-Dest": "iframe",
        "Sec-Fetch-Mode": "navigate",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(7_000),
    });
    if (!res.ok) return null;
    const url = parseMp4UploadDirect(await res.text());
    if (!url) return null;
    const finalOrigin = new URL(res.url || embedUrl).origin + "/";
    return { url, type: "mp4", referer: finalOrigin, mirrorEmbedUrl: res.url || embedUrl };
  } catch { return null; }
}

async function extractMegaMaxStream(
  embedUrl: string,
  tier: "mm720" | "mm1080" | "mmalt" | "default" = "default",
  preferNonUqload = true,
): Promise<{ url: string; type: "hls" | "mp4"; referer: string; mirrorEmbedUrl?: string; probed?: boolean } | null> {
  if (!isSafeExternalHttpUrl(embedUrl)) return null;
  const pageRes = await fetch(embedUrl, {
    headers: { "User-Agent": EMBED_PROXY_UA, Referer: `${ANIMEZID_ORIGIN}/`, Accept: "text/html" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!pageRes.ok) return null;
  const pageHtml = await pageRes.text();
  const version = pageHtml.match(/"version"\s*:\s*"([a-f0-9]{16,})"/)?.[1] || "d98bcc9c79d1c5ff36a86cc41dfcd275";
  const cookies = new Map<string, string>();
  mergeCookies(cookies, pageRes);
  const cookieHeader = formatCookies(cookies);

  const reloadRes = await fetch(embedUrl, {
    headers: {
      "User-Agent": EMBED_PROXY_UA,
      "X-Inertia": "true",
      "X-Inertia-Version": version,
      "X-Inertia-Partial-Data": "streams",
      "X-Inertia-Partial-Component": "files/mirror/video",
      Referer: embedUrl,
      Accept: "application/json, text/plain, */*",
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!reloadRes.ok) return null;
  const data = (await reloadRes.json()) as any;
  const rawQualities: any[] = Array.isArray(data?.props?.streams?.data) ? data.props.streams.data : [];

  const qualityRank = (q: any) => {
    const lbl = String(q?.label || "").toLowerCase();
    if (tier === "mm1080") {
      if (lbl.includes("1080")) return 100;
      if (lbl.includes("720")) return 80;
      if (lbl.includes("480")) return 60;
      return 40;
    }
    if (tier === "mmalt") {
      if (lbl.includes("480")) return 100;
      if (lbl.includes("720")) return 90;
      if (lbl.includes("1080")) return 70;
      return 40;
    }
    if (lbl.includes("720")) return 100;
    if (lbl.includes("1080")) return 80;
    if (lbl.includes("480")) return 60;
    return 40;
  };
  const qualities = [...rawQualities].sort((a, b) => qualityRank(b) - qualityRank(a));

  const mirrorScore = (drv: string) => {
    if (tier === "mmalt") {
      if (drv === "voe") return 100;
      if (drv === "streamhg") return 95;
      if (drv === "mixdrop") return 90;
      if (drv === "mp4upload") return 88;
      if (drv === "lulustream") return 85;
      if (drv === "ok") return 80;
      if (drv === "uqload") return 75;
      return 10;
    }
    if (drv === "ok") return 100;
    if (drv === "voe") return 96;
    if (drv === "lulustream") return 92;
    if (drv === "mp4upload") return 88;
    if (drv === "streamhg") return 85;
    if (drv === "mixdrop") return 75;
    if (drv === "uqload") return preferNonUqload ? 20 : 95;
    return 10;
  };

  const attemptMirror = async (mirror: any) => {
    const validated = async <T extends { url: string; type: "hls" | "mp4"; referer: string }>(found: T | null) => {
      if (!found) return null;
      const probe = await probeExtractedStream(found);
      if (!probe.ok) {
        console.warn("[animezid] MegaMax mirror failed playback probe", new URL(found.url).hostname, probe.reason);
        return null;
      }
      return { ...found, probed: true };
    };
    let link = String(mirror?.link || "").trim();
    if (link.startsWith("//")) link = "https:" + link;
    if (!isSafeExternalHttpUrl(link)) return null;
    const drv = String(mirror?.driver || "").toLowerCase();
    if (drv === "ok" || link.includes("ok.ru/videoembed/")) {
      const okId = link.match(/\/videoembed\/(\d+)/)?.[1];
      if (!okId) return null;
      try {
        const okStream = await extractOkRuDirect(okId);
        return validated(okStream ? { ...okStream, referer: "https://ok.ru/", mirrorEmbedUrl: link } : null);
      } catch { return null; }
    }
    if (drv === "voe" || link.includes("voe.sx/")) {
      const voeStream = await extractVoeDirect(link, embedUrl);
      return validated(voeStream ? { ...voeStream, mirrorEmbedUrl: link } : null);
    }
    if (drv === "mp4upload" || link.includes("mp4upload.com/")) {
      const found = await extractMp4UploadDirect(link, embedUrl);
      return validated(found);
    }
    if (
      drv === "uqload" || drv === "lulustream" || drv === "streamhg" || drv === "mixdrop" ||
      link.includes("uqload") || link.includes("lulustream") || link.includes("streamwish")
    ) {
      try {
        const r = await fetch(link, {
          headers: {
            "User-Agent": EMBED_PROXY_UA,
            Referer: embedUrl,
            "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
          },
          redirect: "follow",
          signal: AbortSignal.timeout(7_000),
        });
        if (!r.ok) return null;
        const h = await r.text();
        const found = extractDirectFromTexts([...unpackDeanEdwards(h), h]);
        if (!found) return null;
        const finalOrigin = (() => {
          try { return new URL(r.url || link).origin + "/"; }
          catch { return new URL(link).origin + "/"; }
        })();
        return validated({ ...found, referer: finalOrigin, mirrorEmbedUrl: r.url || link });
      } catch { return null; }
    }
    return null;
  };

  for (const q of qualities) {
    const mirrors = [...(q?.mirrors || [])].sort(
      (a: any, b: any) => mirrorScore(String(b?.driver || "").toLowerCase()) - mirrorScore(String(a?.driver || "").toLowerCase()),
    );
    // Race the best mirrors of the preferred quality instead of paying each
    // dead/slow mirror's full timeout in sequence. Batches of three keep
    // upstream pressure bounded; first playable mirror wins.
    for (let i = 0; i < mirrors.length; i += 3) {
      const batch = mirrors.slice(i, i + 3);
      const winner = await Promise.any(
        batch.map(async (mirror: any) => {
          const found = await attemptMirror(mirror);
          if (!found) throw new Error("mirror_unavailable");
          return found;
        }),
      ).catch(() => null);
      if (winner) return winner;
    }
  }
  return null;
}

async function resolveLaunchRedirect(session: CachedSession, sourceId: string): Promise<string> {
  const baseSourceId = sourceId.replace(/__(mm720|mm1080|mmalt)$/, "");
  const provider = session.sources.find((src) => src.id === baseSourceId)?.provider || "unknown";
  // Since 2026-12-25 the source hands back a ready-made resolve path per
  // source (`jtkop`) whose segment differs from the source id; the legacy
  // built path 404s for every source. Prefer the provided path (the proof
  // is computed over its exact pathname), keep the built path as fallback.
  const resolveUrl = `${ANIMEZID_ORIGIN}${pickAnimeZidResolvePath(session, sourceId)}`;
  const authHdr = buildPlaybackAuthHeader(resolveUrl, session.csrf, session.token);

  const res = await fetch(resolveUrl, {
    method: "POST",
    headers: {
      "User-Agent": BROWSER_UA,
      "Content-Type": "application/json",
      Accept: "application/json, text/plain, */*",
      Origin: ANIMEZID_ORIGIN,
      "Sec-Fetch-Dest": "empty",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-origin",
      ...(session.cookieHeader ? { Cookie: session.cookieHeader } : {}),
      ...authHdr,
    },
    body: "{}",
    signal: AbortSignal.timeout(12_000),
  });

  if (res.status === 403 || res.status === 404) {
    sessionCache.delete(session.vid);
  }
  if (!res.ok) {
    // Never swallow a resolve failure silently: a protocol change at the
    // source (2026-12-25) hid behind generic 502s for hours.
    console.warn("[animezid] resolve failed", `status=${res.status}`, `provider=${provider}`, `vid=${session.vid}`);
    throw new Error(`animezid_resolve_http_${res.status}`);
  }
  const json = (await res.json()) as any;
  const launchUrl = String(json?.launch_url || "").trim();
  if (!launchUrl) {
    console.warn("[animezid] resolve failed", `status=${res.status}`, `provider=${provider}`, `vid=${session.vid}`, "launch_url empty");
    throw new Error("animezid_launch_url_empty");
  }

  const args = [
    "-sS",
    "-i",
    "--max-time",
    "12",
    "-H",
    `User-Agent: ${BROWSER_UA}`,
    "-H",
    `Referer: ${session.playUrl}`,
    "-H",
    "Sec-Fetch-Dest: iframe",
    "-H",
    "Sec-Fetch-Mode: navigate",
    "-H",
    "Sec-Fetch-Site: same-origin",
    ...(session.cookieHeader ? ["-H", `Cookie: ${session.cookieHeader}`] : []),
    launchUrl,
  ];
  const { stdout } = await execFileAsync("curl", args, { timeout: 14_000, maxBuffer: 512 * 1024 });
  const loc = stdout.match(/^location:\s*(.+)$/im)?.[1]?.trim() || "";
  if (loc) return loc.startsWith("http") ? loc : new URL(loc, ANIMEZID_ORIGIN).href;
  const metaLoc = stdout.match(/url=([^"'\s>]+)/i)?.[1] || "";
  if (metaLoc) return metaLoc;
  throw new Error("animezid_embed_redirect_missing");
}

async function extractDoodStream(embedUrl: string): Promise<{ url: string; type: "hls" | "mp4"; referer: string } | null> {
  try {
    const pageRes = await fetch(embedUrl, {
      headers: { "User-Agent": EMBED_PROXY_UA, Referer: `${ANIMEZID_ORIGIN}/`, "Accept-Language": "ar,en-US;q=0.9,en;q=0.8" },
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
    });
    if (!pageRes.ok) { console.warn("[dood] embed http", pageRes.status, new URL(embedUrl).hostname); return null; }
    const html = await pageRes.text();
    const found = extractDirectFromTexts([...unpackDeanEdwards(html), html]);
    const finalUrl = pageRes.url || embedUrl;
    const origin = new URL(finalUrl).origin;
    if (found) return { ...found, referer: origin + "/" };
    const passPath = html.match(/(\/pass_md5\/[^'"\s<>]+)/)?.[1];
    if (!passPath) { console.warn("[dood] no pass_md5", new URL(finalUrl).hostname, html.length); return null; }
    const token = passPath.split("/").filter(Boolean).pop() || "";
    const passRes = await fetch(origin + passPath, {
      headers: { "User-Agent": EMBED_PROXY_UA, Referer: finalUrl },
      signal: AbortSignal.timeout(10_000),
    });
    if (!passRes.ok) { console.warn("[dood] pass http", passRes.status); return null; }
    const base = (await passRes.text()).trim();
    if (!isSafeExternalHttpUrl(base)) { console.warn("[dood] bad base", base.slice(0, 60)); return null; }
    const rand = Array.from({ length: 10 }, () => "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[Math.floor(Math.random() * 62)]).join("");
    const url = `${base}${rand}?token=${encodeURIComponent(token)}&expiry=${Date.now()}`;
    return { url, type: url.includes(".m3u8") ? "hls" : "mp4", referer: origin + "/" };
  } catch {
    return null;
  }
}

// Extraction success is not playback success: some mirrors (e.g. a dead
// StreamWish CDN host) return a well-formed URL that times out or 403s,
// and returning it blocks the automatic fallback to a live server.
// Probe the first bytes with the same UA/referer the proxy will use;
// a dead mirror then falls through to the next fallback candidate.
export function isPlayableProbeResponse(status: number, contentType: string, bodyStart: string, type: "hls" | "mp4"): boolean {
  if (status !== 200 && status !== 206) return false;
  if (/text\/html/i.test(contentType)) return false;
  if (type === "hls") return bodyStart.includes("#EXTM3U") || bodyStart.includes("#EXT-X-");
  return bodyStart.length > 0;
}

async function probeExtractedStream(
  extracted: { url: string; type: "hls" | "mp4"; referer: string },
): Promise<{ ok: boolean; reason: string }> {
  // Match hls-proxy exactly for manifests: no Range header (several MegaMax/
  // VOE CDNs reject Range on .m3u8 with 403/416 even though the manifest
  // itself plays fine through the proxy), plus Origin beside Referer.
  // MP4 keeps a bounded Range probe, with one no-Range retry on rejection.
  let reason = "network";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const headers: Record<string, string> = {
        "User-Agent": EMBED_PROXY_UA,
        Referer: extracted.referer,
        Accept: "*/*",
        "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
      };
      try { headers.Origin = new URL(extracted.referer).origin; } catch {}
      if (extracted.type === "mp4" && attempt === 0) headers.Range = "bytes=0-2047";
      const res = await fetch(extracted.url, {
        headers,
        redirect: "follow",
        signal: AbortSignal.timeout(5_000),
      });
      let bodyStart = "";
      if (res.body) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
          while (total < 8192) {
            const { value, done } = await reader.read();
            if (done || !value?.length) break;
            chunks.push(value);
            total += value.length;
            if (extracted.type === "hls" && new TextDecoder().decode(value).includes("#EXT")) break;
          }
        } finally {
          try { await reader.cancel(); } catch {}
        }
        const merged = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { merged.set(c.subarray(0, Math.min(c.length, total - off)), off); off += c.length; if (off >= total) break; }
        bodyStart = new TextDecoder().decode(merged).slice(0, 4096);
      }
      const contentType = res.headers.get("content-type") || "";
      if (isPlayableProbeResponse(res.status, contentType, bodyStart, extracted.type)) {
        return { ok: true, reason: `status=${res.status}` };
      }
      reason = `status=${res.status} type=${contentType.split(";")[0] || "?"} body=${bodyStart.slice(0, 24).replace(/\s+/g, " ")}`;
      const retryable = [403, 408, 416, 429, 502, 503, 504].includes(res.status);
      if (!retryable || attempt === 1) break;
      await new Promise((r) => setTimeout(r, 300));
    } catch (err: any) {
      reason = `network:${String(err?.name || err || "error")}`;
      break; // dead-host timeout: do not double fallback latency
    }
  }
  return { ok: false, reason };
}

async function resolveSingleSourceOnce(session: CachedSession, source: AnimeZidServerSource): Promise<AnimeZidResolvedStream | null> {
  const cacheKey = `${session.vid}|${source.id}`;
  const cached = streamCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const tierMatch = source.id.match(/__(mm720|mm1080|mmalt)$/);
  const tier = (tierMatch?.[1] as "mm720" | "mm1080" | "mmalt" | undefined) || "default";
  const baseId = source.id.replace(/__(mm720|mm1080|mmalt)$/, "");

  const embedKey = `${session.vid}|${baseId}`;
  const cachedEmbed = embedCache.get(embedKey);
  let embedUrl: string;
  if (cachedEmbed && cachedEmbed.expiresAt > Date.now()) {
    embedUrl = cachedEmbed.value;
  } else {
    let pendingEmbed = embedInFlight.get(embedKey);
    if (!pendingEmbed) {
      pendingEmbed = resolveLaunchRedirect(session, baseId)
        .then((url) => {
          embedCache.set(embedKey, { expiresAt: Date.now() + 5 * 60_000, value: url });
          return url;
        })
        .finally(() => embedInFlight.delete(embedKey));
      embedInFlight.set(embedKey, pendingEmbed);
    }
    embedUrl = await pendingEmbed;
  }
  if (!isSafeExternalHttpUrl(embedUrl)) return null;
  const host = new URL(embedUrl).hostname.toLowerCase();
  let extracted: { url: string; type: "hls" | "mp4"; referer: string; mirrorEmbedUrl?: string; probed?: boolean } | null = null;

  if (host.includes("uqload")) {
    const embedRes = await fetch(embedUrl, {
      headers: {
        "User-Agent": EMBED_PROXY_UA,
        Referer: `${ANIMEZID_ORIGIN}/`,
        "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(12_000),
    });
    if (embedRes.ok) {
      const html = await embedRes.text();
      const found = extractDirectFromTexts([...unpackDeanEdwards(html), html]);
      const referer = new URL(embedRes.url || embedUrl).origin + "/";
      if (found) extracted = { ...found, referer };
    }
  } else if (host.includes("megamax") || host.includes("share4max")) {
    extracted = await extractMegaMaxStream(embedUrl, tier);
  } else if (source.provider.toLowerCase().includes("dood") || host.includes("dood") || host.includes("ds2play") || host.includes("d000d") || host.includes("playmogo")) {
    extracted = await extractDoodStream(embedUrl);
  } else {
    const embedRes = await fetch(embedUrl, {
      headers: {
        "User-Agent": EMBED_PROXY_UA,
        Referer: `${ANIMEZID_ORIGIN}/`,
        "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
    });
    if (embedRes.ok) {
      const html = await embedRes.text();
      const found = extractDirectFromTexts([...unpackDeanEdwards(html), html]);
      const referer = new URL(embedRes.url || embedUrl).origin + "/";
      if (found) extracted = { ...found, referer };
    }
  }

  if (!extracted?.url || !isSafeExternalHttpUrl(extracted.url)) {
    return null;
  }
  if (!extracted.probed) {
    const probe = await probeExtractedStream(extracted);
    if (!probe.ok) {
      console.warn("[animezid] extracted stream failed playback probe", source.provider, new URL(extracted.url).hostname, probe.reason);
      return null;
    }
  }

  const proxyPath = extracted.type === "hls" ? "/api/anime/hls-proxy" : "/api/anime/video-proxy";
  const hlsUrl = `${proxyPath}?url=${encodeURIComponent(extracted.url)}&ref=${encodeURIComponent(extracted.referer)}`;

  const resolved: AnimeZidResolvedStream = {
    hlsUrl,
    rawUrl: extracted.url,
    referer: extracted.referer,
    type: extracted.type,
    provider: source.provider,
    embedUrl: extracted.mirrorEmbedUrl || embedUrl,
    quality: tier === "mm1080" ? "1080p" : tier === "mm720" || tier === "mmalt" ? "720p" : source.quality,
  };

  streamCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60_000, value: resolved });
  return resolved;
}

async function resolveSingleSource(session: CachedSession, source: AnimeZidServerSource): Promise<AnimeZidResolvedStream | null> {
  const cacheKey = `${session.vid}|${source.id}`;
  const cached = streamCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  if (isAnimeZidNegativelyCached(negativeCache, cacheKey)) return null;
  let pending = streamInFlight.get(cacheKey);
  if (!pending) {
    pending = resolveSingleSourceOnce(session, source)
      .then((resolved) => {
        if (resolved) negativeCache.delete(cacheKey);
        else markAnimeZidNegative(cacheKey);
        return resolved;
      })
      .catch((err) => {
        // Session exhaustion (429) is not this server's fault: a renewed
        // session may open it, so never negative-cache session errors.
        if (!shouldRetryAnimeZidSessionError(err)) markAnimeZidNegative(cacheKey);
        throw err;
      })
      .finally(() => streamInFlight.delete(cacheKey));
    streamInFlight.set(cacheKey, pending);
  }
  return pending;
}

export function parseAnimeZidSourceTier(sourceId: string): {
  baseId: string;
  tier: "mm720" | "mm1080" | "mmalt" | "default";
} {
  const tierMatch = String(sourceId || "").match(/__(mm720|mm1080|mmalt)$/);
  const tier = (tierMatch?.[1] as "mm720" | "mm1080" | "mmalt" | undefined) || "default";
  const baseId = String(sourceId || "").replace(/__(mm720|mm1080|mmalt)$/, "");
  return { baseId, tier };
}

export function shouldRetryAnimeZidSessionError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || "");
  return msg === "animezid_resolve_http_403" || msg === "animezid_resolve_http_404" || msg === "animezid_resolve_http_429";
}

export async function resolveAnimeZidWatchSrc(
  vid: string,
  sourceId?: string,
): Promise<AnimeZidResolvedStream> {
  // A still-valid resolved stream needs no session at all.
  if (sourceId) {
    const cachedStream = streamCache.get(`${vid}|${sourceId}`);
    if (cachedStream && cachedStream.expiresAt > Date.now()) return cachedStream.value;
  }
  // Fresh unshared session per playback request: the source allows only
  // 5 server opens per session, so a cached session shared across viewers
  // (reintroduced 2026-12-26) starves popular episodes with 429s.
  let session = await createPlaybackSession(vid, true);
  const watchSources = session.sources.filter((s) => s.type === "embedded_web");
  if (!watchSources.length) {
    throw new Error("animezid_no_sources");
  }

  if (sourceId) {
    const { baseId } = parseAnimeZidSourceTier(sourceId);
    const target = watchSources.find((s) => s.id === sourceId || s.id === baseId);
    if (!target) throw new Error("animezid_source_not_found");
    let resolved: AnimeZidResolvedStream | null = null;
    // True when the current session's open quota is exhausted (429): the
    // next fallback must run on a renewed session, never on this one —
    // trying fallbacks on an exhausted session only multiplies 429s
    // (2026-12-31: 1,069 rejects for far fewer failed requests).
    let sessionExhausted = false;
    try {
      resolved = await resolveSingleSource(session, { ...target, id: sourceId });
    } catch (err) {
      if (shouldRetryAnimeZidSessionError(err)) {
        session = await createPlaybackSession(vid, true);
        const retrySources = session.sources.filter((s) => s.type === "embedded_web");
        const retryTarget = retrySources.find((s) => s.id === sourceId || s.id === baseId);
        if (!retryTarget) throw new Error("animezid_source_not_found");
        try {
          resolved = await resolveSingleSource(session, { ...retryTarget, id: sourceId });
        } catch (retryErr) {
          if (retryErr instanceof AnimeZidPremiereError) throw retryErr;
          sessionExhausted = shouldRetryAnimeZidSessionError(retryErr);
          resolved = null;
        }
      } else if (err instanceof AnimeZidPremiereError) {
        throw err;
      } else {
        resolved = null;
      }
    }
    if (resolved) return resolved;
    // The picked server failed extraction: fall back automatically to the
    // other native servers (same quality family first) instead of leaving
    // the viewer on a manual retry. Announced server order is unchanged;
    // this only runs after a proven failure of the chosen source.
    const expanded: AnimeZidServerSource[] = [];
    for (const src of watchSources.filter((x) => x.supportsNative)) {
      if (src.provider.toLowerCase().includes("megamax")) {
        expanded.push(
          { ...src, id: src.id + "__mm720", provider: "MegaMax HD", quality: "720p", priority: 100 },
          { ...src, id: src.id + "__mm1080", provider: "MegaMax FHD", quality: "1080p", priority: 97 },
          { ...src, id: src.id + "__mmalt", provider: "MegaMax احتياطي", quality: "720p", priority: 92 },
        );
      } else {
        expanded.push(src);
      }
    }
    const wantedQuality = sourceId.includes("__mm1080") || target.quality === "1080p" ? "1080p" : "720p";
    const fallbacks = expanded
      .filter((x) => x.id !== sourceId)
      .sort((a, b) => {
        const aq = a.quality === wantedQuality ? 0 : 1;
        const bq = b.quality === wantedQuality ? 0 : 1;
        return aq - bq || b.priority - a.priority;
      })
      .slice(0, 3);
    for (const candidate of fallbacks) {
      if (sessionExhausted) {
        session = await createPlaybackSession(vid, true);
        sessionExhausted = false;
      }
      try {
        const alt = await resolveSingleSource(session, candidate);
        if (alt) return { ...alt, fallbackFrom: sourceId };
      } catch (err) {
        if (err instanceof AnimeZidPremiereError) throw err;
        sessionExhausted = shouldRetryAnimeZidSessionError(err);
        // try next fallback, on a renewed session if this one is exhausted
      }
    }
    throw new Error("animezid_stream_extract_failed");
  }

  const candidates = watchSources.filter((s) => s.supportsNative);
  const pool = candidates.length ? candidates : watchSources.slice(0, 2);
  // Pass 1: a single tier per MegaMax source. Pass 2 (only if all failed):
  // the remaining tiers, reusing the cached embed URL so no extra opens.
  const passes: AnimeZidServerSource[][] = [
    pool.map((src) =>
      src.provider.toLowerCase().includes("megamax")
        ? { ...src, id: src.id + "__mm720", provider: "MegaMax HD", quality: "720p" }
        : src,
    ),
    pool.flatMap((src) =>
      src.provider.toLowerCase().includes("megamax")
        ? [
            { ...src, id: src.id + "__mm1080", provider: "MegaMax FHD", quality: "1080p" },
            { ...src, id: src.id + "__mmalt", provider: "MegaMax احتياطي", quality: "720p" },
          ]
        : [],
    ),
  ];
  for (const pass of passes) {
    for (const candidate of pass) {
      try {
        const resolved = await resolveSingleSource(session, candidate);
        if (resolved) return resolved;
      } catch (err) {
        if (err instanceof AnimeZidPremiereError) throw err;
        if (shouldRetryAnimeZidSessionError(err)) {
          // Renew on EVERY 429, not just the first: each later candidate
          // tried on an exhausted session is a guaranteed extra reject.
          session = await createPlaybackSession(vid, true);
          try {
            const resolved = await resolveSingleSource(session, candidate);
            if (resolved) return resolved;
          } catch (retryErr) {
            if (retryErr instanceof AnimeZidPremiereError) throw retryErr;
            if (shouldRetryAnimeZidSessionError(retryErr)) {
              session = await createPlaybackSession(vid, true);
            }
            // try next candidate on the renewed session
          }
        }
        // try next candidate
      }
    }
  }
  throw new Error("animezid_stream_unavailable");
}
