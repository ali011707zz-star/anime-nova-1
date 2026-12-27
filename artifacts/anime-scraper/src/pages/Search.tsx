import { API_BASE } from "@/lib/apiBase";
import { animeHref } from "@/lib/animeLink";
import { useState, useEffect, useRef } from 'react';
import { Search as SearchIcon, X, Loader2, SlidersHorizontal, ChevronDown, Camera, Upload, ExternalLink } from 'lucide-react';
import { Link, useLocation } from 'wouter';
import SEO from "@/components/SEO";
import { motion, AnimatePresence } from 'framer-motion';
import { Star, LayoutGrid, Grid2X2 } from 'lucide-react';
import AnimeCard from '@/components/anime/AnimeCard';
import { useWebPrefs } from '@/hooks/useWebPrefs';
import { getPosterGridClasses } from '@/lib/webTheme.mjs';

/* ── trace.moe result type ── */
interface TraceResult {
  anilistId: number;
  malId?: number;
  title: string;
  titleEn: string;
  titleNative: string;
  coverImage?: string;
  episode: number | string | null;
  from: number;
  to: number;
  similarity: number;
  previewImage?: string | null;
}

/* ── Types ── */
interface AnimeResult {
  id: number;
  title: { romaji: string; english?: string; native?: string };
  title_ar?: string;
  coverImage: { large: string };
  averageScore?: number;
  episodes?: number;
  format?: string;
  status?: string;
  startDate?: { year?: number };
  genres?: string[];
}

/* ── Filters ── */
const FORMAT_OPTIONS = [
  { label: "الكل",    value: "" },
  { label: "مسلسل",  value: "TV" },
  { label: "فيلم",   value: "MOVIE" },
  { label: "OVA",    value: "OVA" },
  { label: "ONA",    value: "ONA" },
  { label: "خاص",    value: "SPECIAL" },
];
const STATUS_OPTIONS = [
  { label: "الكل",       value: "" },
  { label: "يُبث حالياً", value: "RELEASING" },
  { label: "مكتملة",    value: "FINISHED" },
  { label: "قريباً",    value: "NOT_YET_RELEASED" },
];
const SEASON_OPTIONS = [
  { label: "الكل",  value: "",       emoji: "🌟" },
  { label: "شتاء",  value: "WINTER", emoji: "❄️" },
  { label: "ربيع",  value: "SPRING", emoji: "🌸" },
  { label: "صيف",   value: "SUMMER", emoji: "☀️" },
  { label: "خريف",  value: "FALL",   emoji: "🍂" },
];
const SORT_OPTIONS = [
  { label: "الأشهر",        value: "POPULARITY_DESC" },
  { label: "الأعلى تقييماً", value: "SCORE_DESC" },
  { label: "الأحدث",       value: "START_DATE_DESC" },
  { label: "الأقدم",       value: "START_DATE" },
];
const BLOCKED_GENRES = new Set(["Hentai"]);
// AniList: these are Tags, not Genres — genre:"Isekai" always returns 0.
const TAG_FILTERS = new Set(["Harem", "School", "Isekai"]);
function genreClause(genre: string): string {
  if (!genre) return "";
  return TAG_FILTERS.has(genre) ? `, tag_in: ["${genre}"]` : `, genre: "${genre}"`;
}

// The VPS is the canonical API for the legacy alias domain shown in older builds.
// Keep normal relative routing everywhere else so local previews and the main domain
// continue to use their configured proxy.
const SEARCH_API_URL = `${API_BASE}/api/anilist`;

const GENRES = [
  "Action", "Adventure", "Comedy", "Drama", "Fantasy",
  "Horror", "Mystery", "Romance", "Sci-Fi", "Slice of Life",
  "Sports", "Supernatural", "Thriller", "Mecha", "Music",
  "Psychological", "Harem", "School", "Isekai",
];
const GENRES_AR: Record<string, string> = {
  "Action": "أكشن", "Adventure": "مغامرة", "Comedy": "كوميدي", "Drama": "دراما",
  "Fantasy": "خيال", "Horror": "رعب", "Mystery": "غموض", "Romance": "رومانسي",
  "Sci-Fi": "خيال علمي", "Slice of Life": "حياة يومية", "Sports": "رياضة",
  "Supernatural": "خوارق", "Thriller": "إثارة", "Mecha": "ميكا", "Music": "موسيقى",
  "Psychological": "نفسي", "Harem": "حريم",
  "School": "مدرسي", "Isekai": "إيسيكاي",
};

/**
 * ✅ محسّن: filterSafe يزيل الأنميات المزيفة والوهمية
 * - يزيل المحتوى المحظور (Hentai)
 * - يتحقق من وجود البيانات الأساسية (العنوان، الصورة)
 * - يزيل النتائج المكررة
 * - لا يرفض النتائج الاحتياطية التي ينقصها حقل اختياري مثل السنة أو التصنيفات
 */
function filterSafe(list: any[]): any[] {
  const seen = new Set<number>();
  
  return list.filter(a => {
    // تخطي النتائج المكررة
    if (seen.has(a.id)) return false;
    seen.add(a.id);
    
    // AniList fallbacks may return an English/native title or extraLarge art only.
    const title = a.title?.romaji || a.title?.english || a.title?.native;
    const cover = a.coverImage?.large || a.coverImage?.extraLarge;
    if (!a.id || !title || !cover) {
      return false;
    }
    if (!a.title?.romaji) a.title = { ...a.title, romaji: title };
    if (!a.coverImage?.large && cover) a.coverImage = { ...a.coverImage, large: cover };
    
    // حذف المحتوى المحظور
    const genres: string[] = a.genres || [];
    if (genres.some(g => BLOCKED_GENRES.has(g))) {
      return false;
    }
    
    return true;
  });
}

const FORMAT_AR: Record<string, string> = {
  TV: "مسلسل", MOVIE: "فيلم", OVA: "OVA", ONA: "ONA", SPECIAL: "خاص", MUSIC: "موسيقى",
};

/* ── Arabic transliteration ── */
const AR_TO_EN: Record<string, string> = {
  "ناروتو": "Naruto", "هانتر": "Hunter x Hunter", "هنتر": "Hunter x Hunter", "ون بيس": "One Piece",
  "ون بيسي": "One Piece", "دراغون بول": "Dragon Ball", "دراجون بول": "Dragon Ball",
  "ديمون سلاير": "Demon Slayer", "كيميتسو": "Kimetsu", "هجوم العمالقة": "Shingeki no Kyojin",
  "بوكو نو هيرو": "Boku no Hero", "بلاتش": "Bleach", "بليتش": "Bleach", "هانتر إكس هانتر": "Hunter x Hunter",
  "فيري تيل": "Fairy Tail", "الكيميائي": "Fullmetal Alchemist",
  "سوورد ارت": "Sword Art Online", "توكيو غول": "Tokyo Ghoul",
  "ريزيرو": "Re:Zero", "تيتان": "Titan", "ابطال": "Hero Academia",
};
function normalizeArabicSearch(value: string): string {
  return value.normalize("NFKC")
    .replace(/[ًٌٍَُِّْـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/يٰ/g, "ي")
    .replace(/\s+/g, " ")
    .trim();
}

async function translateQuery(q: string): Promise<string> {
  const trimmed = q.trim();
  if (!/[؀-ۿ]/.test(trimmed)) return trimmed;

  const normalized = normalizeArabicSearch(trimmed);
  const exact = Object.entries(AR_TO_EN).find(([ar]) => normalizeArabicSearch(ar) === normalized);
  if (exact) return exact[1];

  const phrase = Object.entries(AR_TO_EN)
    .filter(([ar]) => normalized.includes(normalizeArabicSearch(ar)))
    .sort((a, b) => b[0].length - a[0].length)[0];
  if (phrase) return trimmed.replace(phrase[0], phrase[1]);

  try {
    const r = await fetch(`${API_BASE}/api/anime/translate?text=${encodeURIComponent(trimmed)}&from=ar&to=en&kind=search`);
    if (r.ok) {
      const d = await r.json();
      const translated = String(d?.translated || "").trim();
      if (translated && translated !== trimmed && !/[؀-ۿ]/.test(translated)) return translated;
    }
  } catch { /* keep the original for the final fallback */ }
  return trimmed;
}


/* ── GraphQL query builders ── */
function buildQuery(sort: string, format: string, status: string, genre: string, season: string) {
  const sortArr = sort ? `[SEARCH_MATCH, ${sort}]` : "[SEARCH_MATCH, POPULARITY_DESC]";
  const formatFilter = format ? `, format: ${format}` : "";
  const statusFilter = status ? `, status: ${status}` : "";
  const genreFilter  = genreClause(genre);
  const seasonFilter = season ? `, season: ${season}` : "";
  return `
query ($search: String, $page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    media(search: $search, type: ANIME, sort: ${sortArr}${formatFilter}${statusFilter}${genreFilter}${seasonFilter}, isAdult: false, genre_not_in: ["Hentai"]) {
      id title { romaji english native } coverImage { large }
      averageScore episodes format status startDate { year } genres
    }
  }
}`;
}

function buildIdQuery(ids: number[], sort: string, format: string, status: string, genre: string, season: string) {
  return buildQuery(sort, format, status, genre, season)
    .replace("query ($search: String, $page: Int, $perPage: Int) {", "query ($page: Int, $perPage: Int) {")
    .replace(
      "media(search: $search, type: ANIME, sort:",
      `media(id_in: [${ids.join(",")}], type: ANIME, sort:`,
    );
}

async function findArabicTitleIds(query: string, signal: AbortSignal): Promise<number[]> {
  if (!/[\u0600-\u06FF]/.test(query)) return [];
  try {
    const response = await fetch(
      `${API_BASE}/api/anime/title-ar/search?q=${encodeURIComponent(query)}`,
      { signal },
    );
    if (!response.ok) return [];
    const payload = await response.json();
    return Array.isArray(payload?.items)
      ? payload.items.map((item: any) => Number(item.id)).filter((id: number) => Number.isSafeInteger(id) && id > 0)
      : [];
  } catch (error: any) {
    if (error?.name === "AbortError") throw error;
    return [];
  }
}

function buildBrowseQuery(sort: string, format: string, status: string, genre: string, season: string) {
  const formatFilter = format ? `, format: ${format}` : "";
  const statusFilter = status ? `, status: ${status}` : "";
  const genreFilter  = genreClause(genre);
  const seasonFilter = season ? `, season: ${season}` : "";
  return `
query ($page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    media(type: ANIME, sort: [${sort || "POPULARITY_DESC"}], countryOfOrigin: "JP"${formatFilter}${statusFilter}${genreFilter}${seasonFilter}, isAdult: false, genre_not_in: ["Hentai"]) {
      id title { romaji english native } coverImage { large }
      averageScore episodes format status startDate { year } genres
    }
  }
}`;
}

/* ── Small anime card ── */
function AnimeCardSmall({ anime }: { anime: AnimeResult }) {
  const fmt    = anime.format ? FORMAT_AR[anime.format] || anime.format : null;
  const isFilm = anime.format === "MOVIE";
  return (
    <Link href={animeHref(anime)}>
      <motion.div whileTap={{ scale: 0.93 }} className="cursor-pointer">
        <div className="relative w-full aspect-[2/3] rounded-2xl overflow-hidden bg-[#18181B] border border-white/[0.07] shadow-lg shadow-black/50">
          {anime.coverImage?.large
            ? <img src={anime.coverImage.large} alt="" className="w-full h-full object-cover" loading="lazy" />
            : <div className="w-full h-full bg-violet-900/20 flex items-center justify-center"><div className="w-8 h-8 rounded-full bg-violet-600/20" /></div>
          }
          <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/10 to-transparent" />
          {anime.averageScore && (
            <div className="absolute top-2 right-2 flex items-center gap-0.5 bg-black/70 backdrop-blur-md text-yellow-400 text-[7px] px-1.5 py-0.5 rounded-lg font-black border border-yellow-500/20">
              <Star className="w-1.5 h-1.5 fill-current" /> {(anime.averageScore / 10).toFixed(1)}
            </div>
          )}
          {fmt && (
            <div className={`absolute top-2 left-2 text-white text-[7px] px-1.5 py-0.5 rounded-md font-black shadow-md ${isFilm ? "bg-blue-500 shadow-blue-500/40" : "bg-violet-600 shadow-violet-500/40"}`}>
              {fmt}
            </div>
          )}
          <div className="absolute bottom-0 left-0 right-0 px-2 pb-2">
            {anime.title_ar ? (
              <>
                <p dir="rtl" lang="ar" className="text-[10.5px] text-white font-bold line-clamp-2 leading-tight font-['Cairo']">
                  {anime.title_ar}
                </p>
                {(anime.title?.english || anime.title?.romaji) && (
                  <p dir="ltr" lang="en" className="text-[8.5px] text-white/70 line-clamp-1 leading-tight text-right font-['Cairo'] mt-0.5">
                    {anime.title?.english || anime.title?.romaji}
                  </p>
                )}
              </>
            ) : (
              <p className="text-[9.5px] text-white/90 font-bold line-clamp-2 leading-tight font-['Cairo']">
                {anime.title?.english || anime.title?.romaji}
              </p>
            )}
            {anime.startDate?.year && (
              <p className="text-[8px] text-white/35 mt-0.5 font-['Cairo']">{anime.startDate.year}</p>
            )}
          </div>
        </div>
      </motion.div>
    </Link>
  );
}

/* ── Genre pill ── */
function GenreChip({ genre, selected, onToggle }: { genre: string; selected: boolean; onToggle: () => void }) {
  return (
    <button onClick={onToggle}
      className={`shrink-0 text-[11px] font-black font-['Cairo'] px-3 py-1.5 rounded-xl border transition-all active:scale-95 ${
        selected
          ? "bg-violet-500/20 text-violet-300 border-violet-500/40 shadow-sm shadow-violet-500/20"
          : "bg-[#18181B] text-white/45 border-white/5 hover:border-white/12"
      }`}>
      {GENRES_AR[genre] || genre}
    </button>
  );
}

/* ── Filter pill ── */
function FilterPill({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick}
      className={`shrink-0 text-[11px] font-black font-['Cairo'] px-3.5 py-1.5 rounded-xl border transition-all active:scale-95 ${
        active
          ? "bg-primary text-white border-primary shadow-md shadow-primary/25"
          : "bg-[#18181B] text-white/45 border-white/5 hover:border-white/12"
      }`}>
      {label}
    </button>
  );
}

function fmtTime(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function Search() {
  const [,navigate]      = useLocation();
  const [query,       setQuery]      = useState(() => new URLSearchParams(window.location.search).get('q') || '');
  const [results,     setResults]    = useState<AnimeResult[]>([]);
  const [loading,     setLoading]    = useState(false);
  const [searchError, setSearchError] = useState("");
  const [sort,        setSort]       = useState('POPULARITY_DESC');
  const [format,      setFormat]     = useState('');
  const [status,      setStatus]     = useState('');
  const [genre,       setGenre]      = useState('');
  const [season,      setSeason]     = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [showGenres,  setShowGenres]  = useState(false);
  const [history,     setHistory]    = useState<string[]>(
    () => JSON.parse(localStorage.getItem('searchHistory') || '[]')
  );

  /* ── trace.moe state ── */
  const [showTrace,     setShowTrace]    = useState(false);
  const [traceUrl,      setTraceUrl]     = useState('');
  const [traceLoading,  setTraceLoading] = useState(false);
  const [traceResults,  setTraceResults] = useState<TraceResult[]>([]);
  const [traceError,    setTraceError]   = useState('');
  const traceFileRef = useRef<HTMLInputElement>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchRequestRef = useRef(0);

  const activeFilterCount = [format, status, genre, season].filter(Boolean).length;

  useEffect(() => {
    if (searchAbortRef.current) searchAbortRef.current.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    const requestId = ++searchRequestRef.current;
    const timer = setTimeout(async () => {
      setLoading(true);
      setSearchError("");
      try {
        let q: object;
        let usedArabicIds = false;
        if (query.trim()) {
          const arabicIds = await findArabicTitleIds(query, controller.signal);
          if (arabicIds.length) {
            usedArabicIds = true;
            q = {
              query: buildIdQuery(arabicIds, sort, format, status, genre, season),
              variables: { page: 1, perPage: 30 },
            };
          } else {
            const searchTerm = await translateQuery(query);
            q = { query: buildQuery(sort, format, status, genre, season), variables: { search: searchTerm, page: 1, perPage: 30 } };
          }
          const updated = [query, ...history.filter(h => h !== query)].slice(0, 8);
          setHistory(updated);
          localStorage.setItem('searchHistory', JSON.stringify(updated));
        } else {
          q = { query: buildBrowseQuery(sort, format, status, genre, season), variables: { page: 1, perPage: 30 } };
        }
        const res  = await fetch(SEARCH_API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(q),
          signal: controller.signal,
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(json?.error || `Search failed (${res.status})`);
        }
        if (Array.isArray(json?.errors) && json.errors.length > 0) {
          throw new Error(json.errors[0]?.message || "Search failed");
        }
        let media = json.data?.Page?.media || [];
        // Arabic id_in has no server fallback when AniList degrades and
        // returns empty — retry once via translated text search.
        if (usedArabicIds && media.length === 0 && !controller.signal.aborted) {
          const searchTerm = await translateQuery(query);
          const retry = await fetch(SEARCH_API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: buildQuery(sort, format, status, genre, season), variables: { search: searchTerm, page: 1, perPage: 30 } }),
            signal: controller.signal,
          });
          const retryJson = await retry.json().catch(() => ({}));
          if (retry.ok && Array.isArray(retryJson.data?.Page?.media)) {
            media = retryJson.data.Page.media;
          }
        }
        if (!controller.signal.aborted && requestId === searchRequestRef.current) {
          setResults(filterSafe(media));
        }
      } catch (e: any) {
        if (e?.name !== "AbortError" && requestId === searchRequestRef.current) {
          setResults([]);
          setSearchError("تعذّر تنفيذ البحث الآن. حاول مرة أخرى.");
        }
      } finally {
        if (!controller.signal.aborted && requestId === searchRequestRef.current) setLoading(false);
      }
    }, query.trim() ? 400 : 100);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, sort, format, status, genre, season]);

  function clearFilters() {
    setFormat('');
    setStatus('');
    setGenre('');
    setSeason('');
  }

  /* ── trace.moe handlers ── */
  async function runTraceSearch(urlOrFile: string | File) {
    setTraceLoading(true);
    setTraceResults([]);
    setTraceError('');
    try {
      let resp: Response;
      if (typeof urlOrFile === 'string') {
        resp = await fetch(`${API_BASE}/api/anime/trace-search?url=${encodeURIComponent(urlOrFile)}`);
      } else {
        // Send as raw binary — trace.moe expects raw image bytes, not multipart
        const arrayBuf = await urlOrFile.arrayBuffer();
        resp = await fetch('/api/anime/trace-search', {
          method: 'POST',
          headers: { 'Content-Type': urlOrFile.type || 'image/jpeg' },
          body: arrayBuf,
        });
      }
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({})) as { error?: string };
        setTraceError(err.error || `خطأ ${resp.status}`);
        return;
      }
      const data = await resp.json() as { results: TraceResult[] };
      if (!data.results?.length) {
        setTraceError('لم يُعثر على نتائج. جرّب صورة أوضح من مشهد الأنمي.');
      } else {
        setTraceResults(data.results);
      }
    } catch (e: any) {
      setTraceError('تعذّر الاتصال بـ trace.moe. تحقق من اتصالك.');
    } finally {
      setTraceLoading(false);
    }
  }

  function handleTraceUrl(e: React.FormEvent) {
    e.preventDefault();
    if (!traceUrl.trim()) return;
    runTraceSearch(traceUrl.trim());
  }

  function handleTraceFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    runTraceSearch(f);
    e.target.value = '';
  }

  function openTrace() {
    setShowTrace(true);
    setTraceResults([]);
    setTraceError('');
    setTraceUrl('');
  }

  const { posterSize, togglePosterSize } = useWebPrefs();
  const gridClasses = getPosterGridClasses(posterSize);
  const activeSeason = SEASON_OPTIONS.find(s => s.value === season);

  return (
    <main
      dir="rtl"
      className="min-h-screen pb-16"
      style={{ backgroundColor: "var(--bg-base)", color: "var(--text-main)" }}
    >
      <SEO
        title="البحث في مكتبة الأنمي | انمي نوفا"
        description="ابحث بالعربية أو الإنجليزية أو بالصورة عن أي أنمي مترجم في مكتبة انمي نوفا."
        path="/search"
        noIndex
      />

      <div className="nova-container pt-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-extrabold" style={{ color: "var(--text-main)" }}>
              البحث في مكتبة الأنمي
            </h1>
            <p className="text-[13px] mt-1" style={{ color: "var(--text-muted)" }}>
              ابحث بالاسم العربي أو الإنجليزي أو عبر لقطة شاشة من الحلقة
            </p>
          </div>

          <button
            type="button"
            onClick={togglePosterSize}
            className="h-10 px-3.5 rounded-xl border text-[13px] font-bold inline-flex items-center gap-2 hover:opacity-90"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            {posterSize === "large" ? (
              <>
                <LayoutGrid className="w-4 h-4" style={{ color: "var(--accent-primary)" }} />
                <span>عرض متوسط</span>
              </>
            ) : (
              <>
                <Grid2X2 className="w-4 h-4" style={{ color: "var(--accent-primary)" }} />
                <span>تكبير الأغلفة</span>
              </>
            )}
          </button>
        </div>

        {/* Search & Filter Container */}
        <div
          className="rounded-2xl border p-4 space-y-3.5"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-3 rounded-xl px-4 border"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <SearchIcon className="w-4 h-4 shrink-0" style={{ color: "var(--text-muted)" }} />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="ابحث عن أنمي..."
              className="flex-1 bg-transparent py-3 outline-none text-[14px] font-semibold"
              style={{ color: "var(--text-main)" }}
              autoFocus
            />
            {query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                aria-label="مسح البحث"
                className="p-1.5"
                style={{ color: "var(--text-muted)" }}
              >
                <X className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={openTrace}
                title="ابحث بالصورة (trace.moe)"
                aria-label="ابحث بالصورة"
                className="p-2 rounded-lg hover:opacity-80"
                style={{ color: "var(--accent-primary)" }}
              >
                <Camera className="w-4 h-4" />
              </button>
            )}
          </div>

          <input
            ref={traceFileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleTraceFile}
          />

          {/* Sort & Filter Row */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowFilters((f) => !f)}
              className="flex items-center gap-1.5 text-[12.5px] font-bold px-3.5 py-1.5 rounded-lg border"
              style={{
                backgroundColor:
                  showFilters || activeFilterCount > 0 ? "var(--accent-soft)" : "var(--bg-surface)",
                borderColor:
                  showFilters || activeFilterCount > 0 ? "var(--accent-primary)" : "var(--border-subtle)",
                color:
                  showFilters || activeFilterCount > 0 ? "var(--accent-primary)" : "var(--text-main)",
              }}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>فلاتر متقدمة</span>
              {activeFilterCount > 0 && (
                <span className="tabular-nums">({activeFilterCount})</span>
              )}
            </button>

            <div className="flex flex-wrap gap-2 flex-1">
              {SORT_OPTIONS.map((opt) => (
                <FilterPill
                  key={opt.value}
                  label={opt.label}
                  active={sort === opt.value}
                  onClick={() => setSort(opt.value)}
                />
              ))}
            </div>

            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={clearFilters}
                className="text-[12.5px] font-bold text-rose-400 px-3 py-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10"
              >
                مسح الفلاتر
              </button>
            )}
          </div>

          {/* Season Row */}
          <div className="flex flex-wrap items-center gap-2">
            {SEASON_OPTIONS.map((opt) => (
              <FilterPill
                key={opt.value}
                label={opt.label}
                active={season === opt.value}
                onClick={() => setSeason(opt.value)}
              />
            ))}
          </div>

          <AnimatePresence>
            {showFilters && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.18 }}
                className="overflow-hidden border-t pt-3.5 space-y-3.5"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div>
                  <p className="text-[12px] font-bold mb-2" style={{ color: "var(--text-muted)" }}>
                    النوع
                  </p>
                  <div className="flex gap-2 flex-wrap">
                    {FORMAT_OPTIONS.map((opt) => (
                      <FilterPill
                        key={opt.value}
                        label={opt.label}
                        active={format === opt.value}
                        onClick={() => setFormat(opt.value)}
                      />
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-[12px] font-bold mb-2" style={{ color: "var(--text-muted)" }}>
                    الحالة
                  </p>
                  <div className="flex gap-2 flex-wrap">
                    {STATUS_OPTIONS.map((opt) => (
                      <FilterPill
                        key={opt.value}
                        label={opt.label}
                        active={status === opt.value}
                        onClick={() => setStatus(opt.value)}
                      />
                    ))}
                  </div>
                </div>
                <div>
                  <button
                    type="button"
                    onClick={() => setShowGenres((g) => !g)}
                    className="flex items-center gap-1.5 text-[12px] font-bold mb-2"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <span>التصنيف</span>
                    {genre && (
                      <span style={{ color: "var(--accent-primary)" }}>
                        · {GENRES_AR[genre] || genre}
                      </span>
                    )}
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform ${showGenres ? "rotate-180" : ""}`}
                    />
                  </button>
                  {showGenres && (
                    <div className="flex gap-2 flex-wrap">
                      <GenreChip genre="الكل" selected={!genre} onToggle={() => setGenre("")} />
                      {GENRES.map((g) => (
                        <GenreChip
                          key={g}
                          genre={g}
                          selected={genre === g}
                          onToggle={() => setGenre(genre === g ? "" : g)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Search History */}
        {!query && !format && !status && !genre && !season && history.length > 0 && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-[13px] font-bold" style={{ color: "var(--text-muted)" }}>
                عمليات البحث الأخيرة
              </h2>
              <button
                type="button"
                onClick={() => {
                  setHistory([]);
                  localStorage.removeItem("searchHistory");
                }}
                className="text-[12px] font-bold hover:underline"
                style={{ color: "var(--accent-primary)" }}
              >
                مسح السجل
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {history.map((h, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setQuery(h)}
                  className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold px-3 py-1.5 rounded-lg border"
                  style={{
                    backgroundColor: "var(--bg-card)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <SearchIcon className="w-3.5 h-3.5 opacity-60" />
                  <span>{h}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Loading */}
        {loading && (
          <div className={gridClasses}>
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="space-y-2">
                <div
                  className="aspect-[2/3] rounded-xl animate-pulse border"
                  style={{
                    backgroundColor: "var(--bg-card)",
                    borderColor: "var(--border-subtle)",
                  }}
                />
                <div
                  className="h-3.5 w-3/4 rounded animate-pulse"
                  style={{ backgroundColor: "var(--bg-elevated)" }}
                />
              </div>
            ))}
          </div>
        )}

        {/* Results */}
        {!loading && results.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-[13px] font-semibold" style={{ color: "var(--text-muted)" }}>
              <span className="tabular-nums">{results.length} نتيجة</span>
              {activeSeason && activeSeason.value && (
                <span>الموسم: {activeSeason.label}</span>
              )}
            </div>
            <div className={gridClasses}>
              {results.map((anime) => (
                <AnimeCardSmall key={anime.id} anime={anime} />
              ))}
            </div>
          </div>
        )}

        {/* Error / Empty states */}
        {!loading && searchError && (
          <div
            className="rounded-2xl border py-16 px-6 text-center"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <p className="font-bold text-sm text-rose-400">{searchError}</p>
          </div>
        )}

        {!loading && !searchError && results.length === 0 && (query || format || status || genre || season) && (
          <div
            className="rounded-2xl border py-16 px-6 text-center space-y-3"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <p className="font-bold text-base" style={{ color: "var(--text-main)" }}>
              {query ? `لا توجد نتائج لـ "${query}"` : "لا توجد نتائج بهذه الفلاتر"}
            </p>
            {(format || status || genre || season) && (
              <button
                type="button"
                onClick={clearFilters}
                className="px-5 py-2.5 rounded-xl font-bold text-sm nova-btn-primary"
              >
                إزالة الفلاتر
              </button>
            )}
          </div>
        )}
      </div>

      {/* trace.moe Image Search Modal */}
      <AnimatePresence>
        {showTrace && (
          <motion.div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-xs p-0 sm:p-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowTrace(false);
            }}
          >
            <motion.div
              className="rounded-t-2xl sm:rounded-2xl border w-full sm:max-w-lg max-h-[88vh] overflow-y-auto p-5 space-y-4"
              style={{
                backgroundColor: "var(--bg-card)",
                borderColor: "var(--border-strong)",
              }}
              initial={{ y: 40, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 40, opacity: 0 }}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center"
                    style={{
                      backgroundColor: "var(--accent-soft)",
                      color: "var(--accent-primary)",
                    }}
                  >
                    <Camera className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-extrabold" style={{ color: "var(--text-main)" }}>
                      البحث بالصورة
                    </h2>
                    <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                      اعثر على الأنمي من لقطة شاشة
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowTrace(false)}
                  aria-label="إغلاق"
                  className="w-8 h-8 rounded-lg flex items-center justify-center"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => traceFileRef.current?.click()}
                disabled={traceLoading}
                className="w-full h-12 rounded-xl font-bold text-sm flex items-center justify-center gap-2 nova-btn-primary disabled:opacity-50"
              >
                <Upload className="w-4 h-4" />
                <span>ارفع لقطة شاشة من جهازك</span>
              </button>

              {traceLoading && (
                <div className="flex items-center justify-center gap-2 py-4">
                  <Loader2 className="w-5 h-5 animate-spin" style={{ color: "var(--accent-primary)" }} />
                  <span className="text-xs font-semibold" style={{ color: "var(--text-muted)" }}>
                    جارٍ التعرف على المشهد...
                  </span>
                </div>
              )}

              {traceError && !traceLoading && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs font-bold text-rose-400 text-center">
                  {traceError}
                </div>
              )}

              {traceResults.length > 0 && !traceLoading && (
                <div className="space-y-2.5">
                  {traceResults.map((r, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        setShowTrace(false);
                        navigate(
                          `/anime/${r.anilistId}?title=${encodeURIComponent(r.title)}&english=${encodeURIComponent(r.titleEn)}`,
                        );
                      }}
                      className="w-full flex gap-3 rounded-xl p-3 border text-right hover:opacity-90"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div className="w-14 h-20 rounded-lg overflow-hidden shrink-0 bg-black/30">
                        {r.previewImage || r.coverImage ? (
                          <img
                            src={r.previewImage || r.coverImage || ""}
                            alt=""
                            className="w-full h-full object-cover"
                          />
                        ) : null}
                      </div>
                      <div className="flex-1 min-w-0 flex flex-col justify-between">
                        <div>
                          <p className="text-[13px] font-bold line-clamp-2" style={{ color: "var(--text-main)" }}>
                            {r.title}
                          </p>
                          {r.titleEn && r.titleEn !== r.title && (
                            <p className="text-[11px] truncate" style={{ color: "var(--text-muted)" }}>
                              {r.titleEn}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold tabular-nums" style={{ color: "var(--text-muted)" }}>
                          {r.episode != null && (
                            <span style={{ color: "var(--accent-primary)" }}>الحلقة {r.episode}</span>
                          )}
                          <span>
                            {fmtTime(r.from)} – {fmtTime(r.to)}
                          </span>
                          <span className="text-emerald-400">{r.similarity}% تطابق</span>
                        </div>
                      </div>
                      <ExternalLink className="w-4 h-4 shrink-0 opacity-40" />
                    </button>
                  ))}
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </main>
  );
}
