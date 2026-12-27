import { useState, useEffect, useCallback, useRef } from "react";
import SEO from "@/components/SEO";
import { Search, Loader2, SlidersHorizontal, LayoutGrid, Grid2X2, X } from "lucide-react";
import { API_BASE } from "@/lib/apiBase";
import AnimeCard from "@/components/anime/AnimeCard";
import { useWebPrefs } from "@/hooks/useWebPrefs";
import { getPosterGridClasses } from "@/lib/webTheme.mjs";

const GENRES: { ar: string; en: string }[] = [
  { ar: "أكشن", en: "Action" },
  { ar: "مغامرة", en: "Adventure" },
  { ar: "كوميدي", en: "Comedy" },
  { ar: "دراما", en: "Drama" },
  { ar: "فانتازيا", en: "Fantasy" },
  { ar: "خيال علمي", en: "Sci-Fi" },
  { ar: "رياضة", en: "Sports" },
  { ar: "رومانسي", en: "Romance" },
  { ar: "رعب", en: "Horror" },
  { ar: "نفسي", en: "Psychological" },
  { ar: "إيسيكاي", en: "Isekai" },
  { ar: "حياة يومية", en: "Slice of Life" },
  { ar: "غموض", en: "Mystery" },
  { ar: "ميكا", en: "Mecha" },
  { ar: "موسيقى", en: "Music" },
  { ar: "إثارة", en: "Thriller" },
];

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

const FORMAT_TABS = [
  { id: "", ar: "الكل" },
  { id: "TV", ar: "مسلسلات" },
  { id: "MOVIE", ar: "أفلام" },
  { id: "OVA", ar: "OVA" },
];

const SEASONS_BROWSE = [
  { id: "", label: "كل المواسم" },
  { id: "WINTER", label: "شتاء" },
  { id: "SPRING", label: "ربيع" },
  { id: "SUMMER", label: "صيف" },
  { id: "FALL", label: "خريف" },
];

const CUR_YEAR = new Date().getFullYear();
const YEARS = Array.from({ length: CUR_YEAR - 1989 }, (_, i) => CUR_YEAR - i);

function buildQuery(
  genre: string,
  format: string,
  year: number | "",
  page: number,
  season = "",
  status = "",
) {
  const gf = genre
    ? genre === "Isekai"
      ? `, tag_in: ["Isekai"]`
      : `, genre: "${genre}"`
    : "";
  const ff = format ? `, format: ${format}` : `, format_in: [TV, MOVIE, OVA, ONA]`;
  const effectiveYear = year || (season ? CUR_YEAR : "");
  const yf = effectiveYear ? `, seasonYear: ${effectiveYear}` : "";
  const sf = season && format !== "MOVIE" ? `, season: ${season}` : "";
  const stf = status ? `, status: ${status}` : "";
  const countryFilter = format === "MOVIE" ? "" : `, countryOfOrigin: "JP"`;
  return `query {
    Page(page: ${page}, perPage: 24) {
      pageInfo { hasNextPage }
      media(type: ANIME, sort: POPULARITY_DESC${countryFilter}, isAdult: false, genre_not_in: ["Ecchi", "Hentai"]${gf}${ff}${yf}${sf}${stf}) {
        id title { romaji english } coverImage { large extraLarge } averageScore episodes format status seasonYear
      }
    }
  }`;
}

function buildSearchQuery(
  genre: string,
  format: string,
  year: number | "",
  season = "",
) {
  const gf = genre
    ? genre === "Isekai"
      ? `, tag_in: ["Isekai"]`
      : `, genre: "${genre}"`
    : "";
  const ff = format ? `, format: ${format}` : "";
  const effectiveYear = year || (season ? CUR_YEAR : "");
  const yf = effectiveYear ? `, seasonYear: ${effectiveYear}` : "";
  const sf = season && format !== "MOVIE" ? `, season: ${season}` : "";
  const countryFilter = format === "MOVIE" ? "" : `, countryOfOrigin: "JP"`;
  return `query ($search: String!) {
    Page(page: 1, perPage: 30) {
      media(type: ANIME, search: $search, sort: [SEARCH_MATCH, POPULARITY_DESC]${countryFilter}, isAdult: false, genre_not_in: ["Ecchi", "Hentai"]${gf}${ff}${yf}${sf}) {
        id title { romaji english native } coverImage { large extraLarge } averageScore episodes format status genres seasonYear
      }
    }
  }`;
}

export default function Browse() {
  const { posterSize, togglePosterSize } = useWebPrefs();
  const _sp = new URLSearchParams(window.location.search);
  const [selectedGenre, setSelectedGenre] = useState(_sp.get("genre") || "");
  const [selectedFormat, setSelectedFormat] = useState(_sp.get("format") || "");
  const [selectedStatus, setSelectedStatus] = useState(_sp.get("status") || "");
  const [selectedYear, setSelectedYear] = useState<number | "">(
    _sp.get("year") ? Number(_sp.get("year")) : "",
  );
  const [selectedSeason, setSelectedSeason] = useState(_sp.get("season") || "");
  const [showGenres, setShowGenres] = useState(false);

  const [animeList, setAnimeList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(true);
  const [page, setPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);

  const [searchQ, setSearchQ] = useState("");
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchRequestRef = useRef(0);
  const loaderRef = useRef<HTMLDivElement | null>(null);

  const fetch$ = async (query: string) => {
    const r = await fetch(API_BASE + "/api/anilist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
    return (await r.json()).data?.Page;
  };

  const loadAnime = useCallback(
    async (
      genre: string,
      format: string,
      year: number | "",
      p: number,
      append: boolean,
      season = "",
      status = "",
    ) => {
      if (!append) setLoading(true);
      else setLoadingMore(true);
      try {
        const data = await fetch$(buildQuery(genre, format, year, p, season, status));
        const list = data?.media || [];
        setAnimeList((prev) => (append ? [...prev, ...list] : list));
        setHasMore(data?.pageInfo?.hasNextPage ?? false);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [],
  );

  useEffect(() => {
    setPage(1);
    setAnimeList([]);
    loadAnime(selectedGenre, selectedFormat, selectedYear, 1, false, selectedSeason, selectedStatus);
  }, [selectedGenre, selectedFormat, selectedYear, selectedSeason, selectedStatus, loadAnime]);

  useEffect(() => {
    searchAbortRef.current?.abort();
    if (searchTimer.current) clearTimeout(searchTimer.current);
    if (!searchQ.trim()) {
      setSearchResults([]);
      return;
    }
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
            query: buildSearchQuery(selectedGenre, selectedFormat, selectedYear, selectedSeason),
            variables: { search: translated },
          }),
          signal: ctrl.signal,
        });
        const d = await r.json();
        if (!ctrl.signal.aborted && requestId === searchRequestRef.current) {
          setSearchResults(d?.data?.Page?.media || []);
        }
      } catch {
        if (!ctrl.signal.aborted && requestId === searchRequestRef.current) {
          setSearchResults([]);
        }
      } finally {
        if (!ctrl.signal.aborted && requestId === searchRequestRef.current) {
          setSearchLoading(false);
        }
      }
    }, 400);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
      ctrl.abort();
    };
  }, [searchQ, selectedGenre, selectedFormat, selectedYear, selectedSeason]);

  const loadMore = () => {
    const next = page + 1;
    setPage(next);
    loadAnime(selectedGenre, selectedFormat, selectedYear, next, true, selectedSeason, selectedStatus);
  };

  useEffect(() => {
    if (!loaderRef.current) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasMore && !loading && !loadingMore && !searchQ.trim()) {
          loadMore();
        }
      },
      { threshold: 0.1 },
    );
    obs.observe(loaderRef.current);
    return () => obs.disconnect();
  }, [hasMore, loading, loadingMore, searchQ, page, selectedGenre, selectedFormat, selectedYear, selectedSeason, selectedStatus]);

  const displayList = searchQ.trim() ? searchResults : animeList;
  const hasFilter = !!(selectedGenre || selectedFormat || selectedYear || selectedSeason || selectedStatus);
  const gridClasses = getPosterGridClasses(posterSize);

  const clearFilters = () => {
    setSelectedGenre("");
    setSelectedFormat("");
    setSelectedYear("");
    setSelectedSeason("");
    setSelectedStatus("");
  };

  return (
    <main
      dir="rtl"
      className="min-h-screen pb-16"
      style={{ backgroundColor: "var(--bg-base)", color: "var(--text-main)" }}
    >
      <SEO
        title="تصفح مكتبة الأنمي المترجم | انمي نوفا"
        description="تصفح آلاف مسلسلات وأفلام الأنمي المترجمة بالعربية على انمي نوفا مع فلاتر مرتبة حسب التصنيف والسنة والموسم."
        path="/browse"
      />

      <div className="nova-container pt-6 space-y-6">
        {/* Top Title + Size Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-extrabold" style={{ color: "var(--text-main)" }}>
              تصفح مكتبة الأنمي
            </h1>
            <p className="text-[13px] mt-1" style={{ color: "var(--text-muted)" }}>
              فلترة سريعة حسب التصنيف، النوع، الموسم، وسنة العرض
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

        {/* Calm Unified Filter Bar */}
        <div
          className="rounded-2xl border p-4 space-y-3.5"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex flex-col md:flex-row gap-3">
            {/* Search input */}
            <div className="relative flex-1">
              <Search
                className="absolute right-3.5 top-1/2 -translate-y-1/2 w-4 h-4"
                style={{ color: "var(--text-muted)" }}
              />
              <input
                type="text"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="ابحث بالاسم العربي أو الإنجليزي..."
                className="w-full h-11 rounded-xl border pr-10 pl-10 text-[13.5px] font-semibold focus:outline-none"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-main)",
                }}
              />
              {searchLoading ? (
                <Loader2
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin"
                  style={{ color: "var(--accent-primary)" }}
                />
              ) : searchQ ? (
                <button
                  type="button"
                  onClick={() => setSearchQ("")}
                  aria-label="مسح البحث"
                  className="absolute left-3 top-1/2 -translate-y-1/2 p-1"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="w-4 h-4" />
                </button>
              ) : null}
            </div>

            {/* Clean Select Controls for Season & Year */}
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                aria-label="الموسم"
                value={selectedSeason}
                onChange={(e) => setSelectedSeason(e.target.value)}
                className="h-11 px-3.5 rounded-xl border text-[13px] font-bold cursor-pointer"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-main)",
                }}
              >
                {SEASONS_BROWSE.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>

              <select
                aria-label="سنة العرض"
                value={selectedYear}
                onChange={(e) =>
                  setSelectedYear(e.target.value ? Number(e.target.value) : "")
                }
                className="h-11 px-3.5 rounded-xl border text-[13px] font-bold tabular-nums cursor-pointer"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-main)",
                }}
              >
                <option value="">كل السنوات</option>
                {YEARS.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => setShowGenres((p) => !p)}
                className="h-11 px-4 rounded-xl border text-[13px] font-bold inline-flex items-center gap-2"
                style={{
                  backgroundColor:
                    showGenres || selectedGenre ? "var(--accent-soft)" : "var(--bg-surface)",
                  borderColor:
                    showGenres || selectedGenre ? "var(--accent-primary)" : "var(--border-subtle)",
                  color:
                    showGenres || selectedGenre ? "var(--accent-primary)" : "var(--text-main)",
                }}
              >
                <SlidersHorizontal className="w-4 h-4" />
                <span>
                  {selectedGenre
                    ? GENRES.find((g) => g.en === selectedGenre)?.ar || selectedGenre
                    : "التصنيفات"}
                </span>
              </button>

              {hasFilter && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="h-11 px-3.5 rounded-xl border text-[13px] font-bold text-rose-400 border-rose-500/30 bg-rose-500/10"
                >
                  مسح الفلاتر
                </button>
              )}
            </div>
          </div>

          {/* Clean Format Segmented Row */}
          <div className="flex flex-wrap items-center gap-2">
            {FORMAT_TABS.map((f) => {
              const active = selectedFormat === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSelectedFormat(f.id)}
                  className="px-3.5 py-1.5 rounded-lg text-[13px] font-bold border transition-colors"
                  style={{
                    backgroundColor: active ? "var(--accent-btn)" : "var(--bg-surface)",
                    borderColor: active ? "var(--accent-btn)" : "var(--border-subtle)",
                    color: active ? "var(--accent-btn-text)" : "var(--text-secondary)",
                  }}
                >
                  {f.ar}
                </button>
              );
            })}
          </div>

          {/* Expandable Clean Genre Picker (Zero neon candy colors) */}
          {showGenres && (
            <div
              className="pt-3 border-t flex flex-wrap gap-2"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              {GENRES.map((g) => {
                const active = selectedGenre === g.en;
                return (
                  <button
                    key={g.en}
                    type="button"
                    onClick={() => setSelectedGenre(active ? "" : g.en)}
                    className="px-3 py-1.5 rounded-lg text-[12.5px] font-bold border transition-colors"
                    style={{
                      backgroundColor: active ? "var(--accent-btn)" : "var(--bg-surface)",
                      borderColor: active ? "var(--accent-btn)" : "var(--border-subtle)",
                      color: active ? "var(--accent-btn-text)" : "var(--text-secondary)",
                    }}
                  >
                    {g.ar}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Results Grid */}
        {loading && displayList.length === 0 ? (
          <div className={gridClasses}>
            {Array.from({ length: 12 }).map((_, idx) => (
              <div key={idx} className="space-y-2">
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
        ) : displayList.length === 0 ? (
          <div
            className="rounded-2xl border py-16 px-6 text-center space-y-3"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <p className="text-base font-bold" style={{ color: "var(--text-main)" }}>
              لا توجد نتائج مطابقة لخيارات البحث الحالية
            </p>
            {hasFilter && (
              <button
                type="button"
                onClick={clearFilters}
                className="px-5 py-2.5 rounded-xl font-bold text-sm nova-btn-primary"
              >
                إعادة ضبط الفلاتر
              </button>
            )}
          </div>
        ) : (
          <div className={gridClasses}>
            {displayList.map((anime: any, idx: number) => (
              <AnimeCard
                key={anime.id}
                anime={anime}
                eager={idx < 8}
                badgeText={anime.format === "MOVIE" ? "فيلم" : undefined}
              />
            ))}
          </div>
        )}

        {/* Infinite scroll sentinel */}
        {!searchQ.trim() && (
          <div ref={loaderRef} className="py-6 flex items-center justify-center">
            {loadingMore && (
              <Loader2
                className="w-6 h-6 animate-spin"
                style={{ color: "var(--accent-primary)" }}
              />
            )}
          </div>
        )}
      </div>
    </main>
  );
}
