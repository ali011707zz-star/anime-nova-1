import { useState, useEffect, useCallback, useRef } from "react";
import { Link } from "wouter";
import SEO from "@/components/SEO";
import { Search, Star, Loader2, ChevronDown } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { API_BASE } from "@/lib/apiBase";
import { animeHref } from "@/lib/animeLink";

/* AniList cover IDs that reliably have banner images */
const GENRES: { ar: string; en: string; color: string; animeId: number; adult?: boolean }[] = [
  { ar: "أكشن",        en: "Action",        color: "#EF4444", animeId: 21459  },
  { ar: "مغامرة",      en: "Adventure",     color: "#F97316", animeId: 113415 },
  { ar: "كوميدي",      en: "Comedy",        color: "#EAB308", animeId: 21202  },
  { ar: "دراما",       en: "Drama",         color: "#8B5CF6", animeId: 9253   },
  { ar: "فانتازيا",    en: "Fantasy",       color: "#06B6D4", animeId: 101922 },
  { ar: "خيال علمي",   en: "Sci-Fi",        color: "#3B82F6", animeId: 5114   },
  { ar: "رياضة",       en: "Sports",        color: "#10B981", animeId: 124194 },
  { ar: "رومانسي",     en: "Romance",       color: "#EC4899", animeId: 101921 },
  { ar: "رعب",         en: "Horror",        color: "#6B7280", animeId: 98478  },
  { ar: "نفسي",        en: "Psychological", color: "#7C3AED", animeId: 31646  },
  { ar: "إيسيكاي",     en: "Isekai",        color: "#059669", animeId: 108632 },
  { ar: "حياة يومية",  en: "Slice of Life", color: "#F59E0B", animeId: 9756   },
  { ar: "غموض",        en: "Mystery",       color: "#64748B", animeId: 100388 },
  { ar: "ميكا",        en: "Mecha",         color: "#94A3B8", animeId: 30     },
  { ar: "موسيقى",      en: "Music",         color: "#A78BFA", animeId: 100916 },
  { ar: "إثارة",       en: "Thriller",      color: "#DC2626", animeId: 30002  },
  { ar: "إيتشي",       en: "Ecchi",         color: "#F472B6", animeId: 11617  },
];

/* Stable AniList cover URLs — large format, always available */
function coverUrl(id: number) {
  return `https://img.anili.st/media/${id}`;
}

/* Common Arabic titles that AniList does not consistently match directly. */
const ARABIC_SEARCH_ALIASES: Record<string, string> = {
  "ناروتو": "Naruto",
  "هانتر": "Hunter x Hunter",
  "هنتر": "Hunter x Hunter",
  "ون بيس": "One Piece",
  "وان بيس": "One Piece",
  "دراغون بول": "Dragon Ball",
  "دراجون بول": "Dragon Ball",
  "ديمون سلاير": "Demon Slayer",
  "قاتل الشياطين": "Demon Slayer",
  "هجوم العمالقة": "Shingeki no Kyojin",
  "بوكو نو هيرو": "Boku no Hero Academia",
  "أكاديمية بطلي": "Boku no Hero Academia",
  "بليتش": "Bleach",
  "فيري تيل": "Fairy Tail",
  "توكيو غول": "Tokyo Ghoul",
  "ريزيرو": "Re:Zero",
  "سوورد آرت أونلاين": "Sword Art Online",
  "سورد آرت أونلاين": "Sword Art Online",
  "فول ميتال": "Fullmetal Alchemist",
  "جوجوتسو كايسن": "Jujutsu Kaisen",
  "جوجوتسو": "Jujutsu Kaisen",
  "سولو ليفلينج": "Solo Leveling",
  "بلاك كلوفر": "Black Clover",
};

function translateSearchQuery(value: string): string {
  const query = value.trim();
  if (!query) return "";
  if (ARABIC_SEARCH_ALIASES[query]) return ARABIC_SEARCH_ALIASES[query];

  for (const [arabic, english] of Object.entries(ARABIC_SEARCH_ALIASES)) {
    if (query.includes(arabic)) return query.replace(arabic, english);
  }
  return query;
}

function displayTitle(anime: any): string {
  return anime.title?.english || anime.title?.romaji || anime.title?.native || "أنمي";
}

const FORMAT_TABS = [
  { id: "",      ar: "الكل" },
  { id: "TV",    ar: "مسلسلات" },
  { id: "MOVIE", ar: "أفلام" },
  { id: "OVA",   ar: "OVA" },
];

const SEASONS_BROWSE = [
  { id: "",       label: "كل المواسم", emoji: "🌟" },
  { id: "WINTER", label: "شتاء",   emoji: "❄️" },
  { id: "SPRING", label: "ربيع",   emoji: "🌸" },
  { id: "SUMMER", label: "صيف",    emoji: "☀️" },
  { id: "FALL",   label: "خريف",   emoji: "🍂" },
];

const CUR_YEAR = new Date().getFullYear();
const YEARS = Array.from({ length: CUR_YEAR - 1989 }, (_, i) => CUR_YEAR - i);

function buildQuery(genre: string, format: string, year: number | "", page: number, season = "") {
  const gf = genre  ? `, genre: "${genre}"` : "";
  const ff = format ? `, format: ${format}` : `, format_in: [TV, MOVIE, OVA, ONA]`;
  /* AniList يحتاج seasonYear عند تصفية الموسم — إذا لم يختر المستخدم عاماً نستخدم العام الحالي */
  const effectiveYear = year || (season ? CUR_YEAR : "");
  const yf = effectiveYear ? `, seasonYear: ${effectiveYear}` : "";
  /* الأفلام ليس لها موسم في AniList */
  const sf = (season && format !== "MOVIE") ? `, season: ${season}` : "";
  /* الأفلام غالباً ليست يابانية فقط — نزيل القيد للحصول على نتائج أكثر */
  const countryFilter = format === "MOVIE" ? "" : `, countryOfOrigin: "JP"`;
  const notIn = genre === "Ecchi" ? `["Hentai"]` : `["Ecchi", "Hentai"]`;
  return `query {
  Page(page: ${page}, perPage: 24) {
    pageInfo { hasNextPage }
    media(type: ANIME, sort: POPULARITY_DESC${countryFilter}, isAdult: false, genre_not_in: ${notIn}${gf}${ff}${yf}${sf}) {
      id title { romaji } coverImage { large } averageScore episodes format status
    }
  }
}`;
}

function buildSearchQuery(search: string, genre: string, format: string, year: number | "", season = "") {
  const gf = genre ? `, genre: "${genre}"` : "";
  const ff = format ? `, format: ${format}` : "";
  const effectiveYear = year || (season ? CUR_YEAR : "");
  const yf = effectiveYear ? `, seasonYear: ${effectiveYear}` : "";
  const sf = (season && format !== "MOVIE") ? `, season: ${season}` : "";
  const countryFilter = format === "MOVIE" ? "" : `, countryOfOrigin: "JP"`;
  return `query ($search: String!) {
  Page(page: 1, perPage: 30) {
    media(type: ANIME, search: $search, sort: [SEARCH_MATCH, POPULARITY_DESC]${countryFilter}, isAdult: false, genre_not_in: ["Ecchi", "Hentai"]${gf}${ff}${yf}${sf}) {
      id title { romaji english native } coverImage { large } averageScore episodes format status genres
    }
  }
}`;
}

function AnimeCard({ anime }: { anime: any }) {
  const primaryTitle = displayTitle(anime);
  const secondaryTitle =
    anime.title?.english && anime.title.romaji !== anime.title.english
      ? anime.title.romaji
      : "";

  return (
    <Link href={animeHref(anime)}>
      <motion.div whileTap={{ scale: 0.93 }} className="cursor-pointer group">
        <div className="relative aspect-[2/3] rounded-2xl overflow-hidden bg-[#18181B] border border-white/[0.07]">
          <img
            src={anime.coverImage?.large} alt={primaryTitle}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
            loading="lazy"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
          {anime.averageScore && (
            <div className="absolute top-2 right-2 bg-black/75 backdrop-blur-sm text-yellow-400 text-[8px] px-1.5 py-0.5 rounded-lg font-black flex items-center gap-0.5">
              <Star className="w-2 h-2 fill-current" /> {(anime.averageScore / 10).toFixed(1)}
            </div>
          )}
          {anime.format === "MOVIE" && (
            <div className="absolute top-2 left-2 bg-primary/80 text-white text-[7px] px-1.5 py-0.5 rounded-lg font-black">فيلم</div>
          )}
          {anime.status === "FINISHED" && (
            <div className="absolute bottom-1.5 right-1.5 bg-red-500/80 text-white text-[7px] px-1.5 py-0.5 rounded-md font-black">مكتملة</div>
          )}
          {anime.status === "RELEASING" && (
            <div className="absolute bottom-1.5 right-1.5 bg-emerald-500/80 text-white text-[7px] px-1.5 py-0.5 rounded-md font-black">يُبث</div>
          )}
        </div>
        {anime.title_ar ? (
          <>
            <p dir="rtl" lang="ar" className="mt-1.5 text-[10.5px] text-white/95 truncate font-bold font-['Cairo'] group-hover:text-primary transition-colors">
              {anime.title_ar}
            </p>
            <p dir="ltr" lang="en" className="text-[9px] text-white/55 truncate text-right font-['Cairo'] mt-0.5">
              {primaryTitle}
            </p>
          </>
        ) : (
          <>
            <p className="mt-1.5 text-[10px] text-white/80 truncate font-bold group-hover:text-primary transition-colors">{primaryTitle}</p>
            {secondaryTitle && (
              <p dir="ltr" lang="ja-Latn" className="text-[8px] text-white/30 truncate font-['Cairo']">{secondaryTitle}</p>
            )}
          </>
        )}
      </motion.div>
    </Link>
  );
}

export default function Browse() {
  const _sp = new URLSearchParams(window.location.search);
  const [selectedGenre, setSelectedGenre] = useState(_sp.get("genre") || "");
  const [selectedFormat, setSelectedFormat] = useState(_sp.get("format") || "");
  const [selectedYear, setSelectedYear] = useState<number | "">(_sp.get("year") ? Number(_sp.get("year")) : "");
  const [selectedSeason, setSelectedSeason] = useState(_sp.get("season") || "");
  const [showGenreGrid, setShowGenreGrid] = useState(false);
  const [animeList, setAnimeList] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [page, setPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchRequestRef = useRef(0);
  const loaderRef   = useRef<HTMLDivElement | null>(null);

  const fetch$ = async (query: string) => {
    const r = await fetch(API_BASE + "/api/anilist", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
    return (await r.json()).data?.Page;
  };

  const loadAnime = useCallback(async (genre: string, format: string, year: number | "", p: number, append: boolean, season = "") => {
    if (!append) setLoading(true); else setLoadingMore(true);
    try {
      const data = await fetch$(buildQuery(genre, format, year, p, season));
      const list = data?.media || [];
      setAnimeList(prev => append ? [...prev, ...list] : list);
      setHasMore(data?.pageInfo?.hasNextPage ?? false);
    } finally { setLoading(false); setLoadingMore(false); }
  }, []);

  useEffect(() => {
    setPage(1); setAnimeList([]);
    loadAnime(selectedGenre, selectedFormat, selectedYear, 1, false, selectedSeason);
    if (selectedGenre || selectedFormat || selectedYear || selectedSeason) setShowGenreGrid(false);
  }, [selectedGenre, selectedFormat, selectedYear, selectedSeason]);

  useEffect(() => {
    searchAbortRef.current?.abort();
    if (searchTimer.current) clearTimeout(searchTimer.current);
    if (!searchQ.trim()) { setSearchResults([]); return; }
    const ctrl = new AbortController();
    searchAbortRef.current = ctrl;
    const requestId = ++searchRequestRef.current;
    searchTimer.current = setTimeout(async () => {
      setSearchLoading(true);
      try {
        const translated = translateSearchQuery(searchQ);
        const r = await fetch(API_BASE + "/api/anilist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: buildSearchQuery(translated, selectedGenre, selectedFormat, selectedYear, selectedSeason),
            variables: { search: translated },
          }),
          signal: ctrl.signal,
        });
        if (!r.ok) throw new Error(`search ${r.status}`);
        const json = await r.json();
        if (!ctrl.signal.aborted && requestId === searchRequestRef.current) {
          setSearchResults(json.data?.Page?.media || []);
        }
      } catch (e: any) {
        if (e?.name !== "AbortError" && requestId === searchRequestRef.current) setSearchResults([]);
      } finally {
        if (!ctrl.signal.aborted && requestId === searchRequestRef.current) setSearchLoading(false);
      }
    }, 450);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
      ctrl.abort();
    };
  }, [searchQ, selectedGenre, selectedFormat, selectedYear, selectedSeason]);

  const loadMore = () => {
    const next = page + 1;
    setPage(next);
    loadAnime(selectedGenre, selectedFormat, selectedYear, next, true, selectedSeason);
  };

  /* ── Infinite scroll ── */
  useEffect(() => {
    if (!loaderRef.current) return;
    const obs = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting && hasMore && !loading && !loadingMore && !searchQ.trim()) {
        loadMore();
      }
    }, { threshold: 0.1 });
    obs.observe(loaderRef.current);
    return () => obs.disconnect();
  }, [hasMore, loading, loadingMore, searchQ, page, selectedGenre, selectedFormat, selectedYear, selectedSeason]);

  const displayList = searchQ.trim() ? searchResults : animeList;
  const currentGenreLabel = GENRES.find(g => g.en === selectedGenre)?.ar || "";
  const seasonLabel: Record<string, string> = { SPRING: "ربيع", SUMMER: "صيف", FALL: "خريف", WINTER: "شتاء" };
  const hasFilter = !!(selectedGenre || selectedFormat || selectedYear || selectedSeason);

  return (
    <main className="bg-[#09090B] min-h-screen text-white pb-28" dir="rtl">
      <SEO
        title="تصفح مكتبة الأنمي المترجم | انمي نوفا - Anime Nova"
        description="تصفح آلاف مسلسلات وأفلام الأنمي المترجمة بالعربية على انمي نوفا مع فلترة حسب التصنيف والسنة والحالة والتقييم العالمي بجودة FHD مجاناً."
        path="/browse"
      />

      {/* Sticky header matching mobile app/(tabs)/browse.tsx */}
      <div
        className="sticky top-0 z-20 backdrop-blur-xl border-b px-4 pt-3.5 pb-3"
        style={{
          backgroundColor: "var(--bg-base, #090A0C)",
          borderColor: "var(--border-subtle, rgba(255,255,255,0.08))",
        }}
      >
        <div className="max-w-7xl mx-auto">
          {/* Top Mode Switcher Row: [تصفح | بحث] + Genre Grid Toggle */}
          <div className="flex items-center justify-between gap-2.5 mb-3">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setShowGenreGrid((p) => !p)}
                className="px-3 h-[38px] rounded-[11px] border text-[12px] font-bold font-['Cairo'] flex items-center gap-1.5 transition-colors"
                style={{
                  backgroundColor: showGenreGrid
                    ? "rgba(118, 84, 200, 0.16)"
                    : "var(--bg-surface, #111317)",
                  borderColor: showGenreGrid
                    ? "var(--accent-primary, #7654C8)"
                    : "var(--border-subtle, rgba(255,255,255,0.08))",
                  color: showGenreGrid
                    ? "var(--accent-primary, #7654C8)"
                    : "var(--text-secondary, #CBD5E1)",
                }}
              >
                <span>التصنيفات</span>
              </button>
              {hasFilter && (
                <button
                  onClick={() => {
                    setSelectedGenre("");
                    setSelectedFormat("");
                    setSelectedYear("");
                    setSelectedSeason("");
                  }}
                  className="px-3 h-[38px] rounded-[11px] border text-[12px] font-bold font-['Cairo'] text-rose-400 border-rose-500/30 bg-rose-500/10"
                >
                  × مسح
                </button>
              )}
            </div>

            {/* Mode Switcher matching mobile modeSwitcher */}
            <div
              className="flex items-center p-[3px] rounded-[13px] border flex-1 max-w-[240px]"
              style={{
                backgroundColor: "var(--bg-surface, #111317)",
                borderColor: "var(--border-subtle, rgba(255,255,255,0.08))",
              }}
            >
              <button
                className="flex-1 py-1.5 rounded-[10px] text-[13px] font-extrabold font-['Cairo'] text-white text-center"
                style={{ backgroundColor: "var(--accent-primary, #7654C8)" }}
              >
                تصفح
              </button>
              <Link href="/search" className="flex-1">
                <button
                  className="w-full py-1.5 rounded-[10px] text-[13px] font-bold font-['Cairo'] text-center"
                  style={{ color: "var(--text-muted, #94A3B8)" }}
                >
                  بحث
                </button>
              </Link>
            </div>
          </div>

          {/* Horizontal GenreCard Rail matching mobile GenreCard */}
          {!searchQ.trim() && (
            <div
              className="flex items-center gap-2.5 overflow-x-auto pb-2.5 pt-1"
              style={{ scrollbarWidth: "none" }}
            >
              {GENRES.map((g) => {
                const active = selectedGenre === g.en;
                return (
                  <button
                    key={g.en}
                    onClick={() => setSelectedGenre(active ? "" : g.en)}
                    className="relative shrink-0 w-[128px] h-[54px] rounded-2xl overflow-hidden flex items-center justify-end px-3 transition-transform active:scale-95"
                    style={{
                      backgroundColor: g.color,
                      boxShadow: active ? "0 0 0 2px #fff" : "none",
                    }}
                  >
                    <div
                      className="w-[40px] h-[52px] rounded-[10px] overflow-hidden border border-white/25 absolute left-2 top-1 bg-black/25"
                      style={{ transform: "rotate(-9deg)" }}
                    >
                      <img
                        src={coverUrl(g.animeId)}
                        alt=""
                        className="w-full h-full object-cover"
                        loading="lazy"
                      />
                    </div>
                    <span
                      className="relative z-10 text-white font-extrabold text-[13px] font-['Cairo']"
                      style={{ textShadow: "0 1px 4px rgba(0,0,0,0.45)" }}
                    >
                      {g.ar}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Search bar */}
          <div className="relative mb-2.5">
            <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
            <input
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="ابحث عن أنمي..."
              className="w-full bg-[#18181B] border border-white/8 rounded-xl px-4 py-2 pr-9 text-sm text-white placeholder:text-white/25 font-['Cairo'] focus:outline-none focus:border-primary/40"
            />
            {searchLoading && (
              <Loader2 className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-primary animate-spin" />
            )}
          </div>

        {/* Format tabs */}
        {!searchQ.trim() && (
          <div className="flex gap-1.5 overflow-x-auto pb-1.5" style={{ scrollbarWidth: "none" }}>
            {FORMAT_TABS.map(f => (
              <button key={f.id} onClick={() => setSelectedFormat(f.id)}
                className={`shrink-0 py-1.5 px-3 rounded-xl text-[11px] font-black font-['Cairo'] transition-all
                  ${selectedFormat === f.id ? "bg-primary text-white shadow-lg shadow-primary/20" : "bg-[#18181B] text-white/40 border border-white/6"}`}>
                {f.ar}
              </button>
            ))}
          </div>
        )}

        {/* Season filter */}
        {!searchQ.trim() && (
          <div className="flex gap-1.5 overflow-x-auto pt-1.5 pb-0.5" style={{ scrollbarWidth: "none" }}>
            {SEASONS_BROWSE.map(s => (
              <button key={s.id} onClick={() => setSelectedSeason(s.id)}
                className={`shrink-0 flex items-center gap-1 py-1.5 px-3 rounded-xl text-[11px] font-black font-['Cairo'] transition-all
                  ${selectedSeason === s.id ? "bg-primary text-white shadow-lg shadow-primary/20" : "bg-[#18181B] text-white/35 border border-white/6"}`}>
                <span className="text-[12px]">{s.emoji}</span>
                {s.label}
              </button>
            ))}
          </div>
        )}

        {/* Year filter */}
        {!searchQ.trim() && (
          <div className="flex gap-1.5 overflow-x-auto pt-0.5" style={{ scrollbarWidth: "none" }}>
            <button
              onClick={() => setSelectedYear("")}
              className={`shrink-0 py-1.5 px-3 rounded-xl text-[11px] font-black font-['Cairo'] transition-all
                ${selectedYear === "" ? "bg-white/12 text-white border border-white/20" : "bg-[#18181B] text-white/30 border border-white/6"}`}>
              كل الأعوام
            </button>
            {YEARS.map(y => (
              <button key={y} onClick={() => setSelectedYear(y)}
                className={`shrink-0 py-1.5 px-3 rounded-xl text-[11px] font-black font-mono transition-all
                  ${selectedYear === y ? "bg-primary text-white shadow-lg shadow-primary/20" : "bg-[#18181B] text-white/30 border border-white/6"}`}>
                {y}
              </button>
            ))}
          </div>
        )}
        </div>
      </div>

      {/* Genre grid — shown when no genre/format selected */}
      <AnimatePresence>
        {showGenreGrid && !searchQ.trim() && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="px-4 pt-5">
            <p className="text-[10px] font-black text-white/30 mb-3 font-['Cairo'] tracking-[0.1em] uppercase">التصنيفات</p>
            <div className="grid grid-cols-2 gap-2.5 mb-6">
              {GENRES.map((g, i) => (
                <motion.button
                  key={g.en}
                  initial={{ opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ delay: i * 0.03 }}
                  whileTap={{ scale: 0.95 }}
                  onClick={() => { setSelectedGenre(g.en); setShowGenreGrid(false); }}
                  className="relative h-[80px] rounded-2xl overflow-hidden active:border-white/20"
                  style={{ border: g.adult ? `1px solid ${g.color}55` : "1px solid rgba(255,255,255,0.08)" }}
                >
                  {/* Cover image */}
                  <img
                    src={coverUrl(g.animeId)}
                    alt=""
                    className="absolute inset-0 w-full h-full object-cover"
                    loading="lazy"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = "none";
                    }}
                  />
                  {/* Color gradient overlay */}
                  <div
                    className="absolute inset-0"
                    style={{
                      background: `linear-gradient(135deg, ${g.color}CC 0%, ${g.color}88 40%, ${g.color}44 100%)`,
                    }}
                  />
                  {/* Frosted glass label */}
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-1">
                    <span className="text-white font-black text-[17px] font-['Cairo'] drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
                      {g.ar}
                    </span>
                    {g.adult && (
                      <span className="text-[8px] font-black px-2 py-0.5 rounded-full"
                        style={{ background: "rgba(0,0,0,0.65)", color: "#fda4af", border: "1px solid rgba(244,114,182,0.45)" }}>
                        +17 · محتوى حساس
                      </span>
                    )}
                  </div>
                </motion.button>
              ))}
            </div>
            <div className="h-px bg-white/5 mb-4" />
            <p className="text-[10px] font-black text-white/30 mb-3 font-['Cairo'] tracking-[0.1em] uppercase">الأكثر شعبية</p>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Anime grid */}
      <div className="px-4 pt-2">
        {loading ? (
          <div className="grid grid-cols-3 gap-3">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="aspect-[2/3] rounded-2xl bg-white/5 animate-pulse" style={{ animationDelay: `${i * 50}ms` }} />
            ))}
          </div>
        ) : (
          <AnimatePresence mode="wait">
            <motion.div key={`${selectedGenre}-${selectedFormat}-${searchQ}`}
              initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }} className="grid grid-cols-3 gap-3">
              {displayList.map(a => <AnimeCard key={a.id} anime={a} />)}
            </motion.div>
          </AnimatePresence>
        )}
        {!searchQ.trim() && (
          <div ref={loaderRef} className="h-16 flex items-center justify-center mt-2">
            {(loading || loadingMore) && <Loader2 className="w-5 h-5 text-primary animate-spin" />}
          </div>
        )}
      </div>
    </main>
  );
}
