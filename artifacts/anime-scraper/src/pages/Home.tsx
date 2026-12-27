import { API_BASE } from "@/lib/apiBase";
import { animeHref, episodesHref } from "@/lib/animeLink";
import { useEffect, useState, useMemo, useRef } from "react";
import { Link } from "wouter";
import {
  Play,
  Star,
  ChevronLeft,
  ChevronRight,
  Info,
  BookOpen,
  Tv,
  Download,
  Film,
} from "lucide-react";
import SEO from "@/components/SEO";
import AnimeCard from "@/components/anime/AnimeCard";
import { useWebPrefs } from "@/hooks/useWebPrefs";

const TODAY_EPS_STORAGE_KEY = "nova-latest-episodes-v4";
const TODAY_EPS_CLIENT_TTL = 2 * 60_000;
let _cachedTodayEps: any[] | null = null;
let _cachedTodayEpsAt = 0;

const GENRE_AR: Record<string, string> = {
  Action: "أكشن",
  Adventure: "مغامرة",
  Comedy: "كوميدي",
  Drama: "دراما",
  Fantasy: "فانتازيا",
  "Sci-Fi": "خيال علمي",
  Sports: "رياضة",
  Romance: "رومانسي",
  Isekai: "إيسيكاي",
  Psychological: "نفسي",
  Horror: "رعب",
  Mystery: "غموض",
  Supernatural: "خوارق",
  "Slice of Life": "حياة يومية",
  Thriller: "إثارة",
};

function normalizeLatestEpisodeItem(item: any): any {
  const rawAniListId = Number(item?.anilistId ?? item?.anilist_id ?? 0);
  const rawAnimeSlayerId = Number(
    item?.anslayerId ??
      item?.anime_id ??
      (item?.source === "anslayer" ? item?.animeId : 0) ??
      0,
  );
  const rawAwAnimeId =
    item?.awAnimeId ??
    item?.aw_anime_id ??
    (item?.source === "animewitcher" ? item?.anime_id : "");
  const rawAnifoxId =
    item?.anifoxId ??
    item?.providerTitleId ??
    (item?.source === "anifox" ? item?.content_id : "");
  const anilistId =
    Number.isInteger(rawAniListId) && rawAniListId > 0 ? rawAniListId : null;
  const anslayerId =
    Number.isInteger(rawAnimeSlayerId) && rawAnimeSlayerId > 0
      ? rawAnimeSlayerId
      : null;
  const name = item?.name ?? item?.title ?? "";
  const titleVariants = Array.from(
    new Set(
      [
        ...(Array.isArray(item?.titleVariants) ? item.titleVariants : []),
        item?.romaji,
        item?.english,
        item?.native,
        name,
      ].filter(
        (value): value is string =>
          typeof value === "string" && value.trim().length > 1,
      ),
    ),
  );
  const title_ar =
    typeof item?.title_ar === "string" && /[\u0600-\u06FF]/.test(item.title_ar)
      ? item.title_ar.trim()
      : "";
  return {
    ...item,
    animeId: anilistId,
    anilistId,
    anslayerId,
    awAnimeId: String(rawAwAnimeId || "").trim(),
    anifoxId: String(rawAnifoxId || "").trim(),
    providerTitleId: String(rawAnifoxId || "").trim(),
    source: ["anifox", "animewitcher"].includes(String(item?.source))
      ? item.source
      : "anslayer",
    name,
    titleAr: title_ar,
    titleVariants,
    title_ar,
  };
}

interface MergedContinueItem {
  key: string;
  id: string | number;
  title: string;
  cover: string;
  ep: number;
  date: string;
  watchTimeSec: number;
  durationSec: number;
  href: string;
}

function loadMergedContinue(): MergedContinueItem[] {
  const out: MergedContinueItem[] = [];
  try {
    const h: any[] = JSON.parse(localStorage.getItem("watch-history") || "[]");
    for (const item of h) {
      const t =
        parseFloat(localStorage.getItem(`wp-${item.id}-${item.ep}`) || "0") || 0;
      const href = `/watch?anime=${item.id}&ep=${item.ep}&title=${encodeURIComponent(item.title)}&cover=${encodeURIComponent(item.cover || "")}${item.src ? `&src=${encodeURIComponent(item.src)}` : ""}${item.totalEps ? `&totalEps=${item.totalEps}&episodes=${item.totalEps}` : ""}`;
      out.push({
        key: `anime-${item.id}-${item.ep}`,
        id: item.id,
        title: item.title,
        cover: item.cover || "",
        ep: item.ep,
        date: item.date || "",
        watchTimeSec: t,
        durationSec: 24 * 60,
        href,
      });
    }
  } catch {}
  out.sort((a, b) => (b.date > a.date ? 1 : -1));
  return out.slice(0, 12);
}

const POPULAR_QUERY = `query ($page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    media(type: ANIME, sort: POPULARITY_DESC, countryOfOrigin: "JP", format_in: [TV, ONA], isAdult: false, genre_not_in: ["Hentai", "Music"]) {
      id title { romaji english } coverImage { large extraLarge }
      bannerImage averageScore episodes genres status format seasonYear
    }
  }
}`;

const RELEASING_QUERY = `query {
  Page(perPage: 16) {
    media(type: ANIME, status: RELEASING, sort: POPULARITY_DESC, countryOfOrigin: "JP", format_in: [TV, ONA], isAdult: false, genre_not_in: ["Hentai"]) {
      id title { romaji english } coverImage { large extraLarge } averageScore episodes status format seasonYear
    }
  }
}`;

const MOVIES_QUERY = `query {
  Page(perPage: 16) {
    media(type: ANIME, sort: POPULARITY_DESC, format: MOVIE, countryOfOrigin: "JP", isAdult: false, genre_not_in: ["Hentai"]) {
      id title { romaji english } coverImage { large extraLarge } averageScore format status seasonYear
    }
  }
}`;

const ISEKAI_QUERY = `query {
  Page(perPage: 16) {
    media(type: ANIME, sort: POPULARITY_DESC, genre_in: ["Isekai"], countryOfOrigin: "JP", format_in: [TV, ONA, MOVIE], isAdult: false) {
      id title { romaji english } coverImage { large extraLarge } averageScore format status seasonYear
    }
  }
}`;

function SectionRail({
  title,
  href,
  seeAllLabel = "عرض الكل",
  children,
}: {
  title: string;
  href?: string;
  seeAllLabel?: string;
  children: React.ReactNode;
}) {
  const railRef = useRef<HTMLDivElement | null>(null);

  const scrollRail = (dir: -1 | 1) => {
    if (!railRef.current) return;
    railRef.current.scrollBy({ left: dir * 520, behavior: "smooth" });
  };

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span
            className="w-1 h-5 rounded-full shrink-0"
            style={{ backgroundColor: "var(--accent-primary)" }}
          />
          <h2
            className="text-[18px] sm:text-[20px] font-extrabold tracking-tight"
            style={{ color: "var(--text-main)" }}
          >
            {title}
          </h2>
        </div>

        <div className="flex items-center gap-2">
          <div className="hidden md:flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => scrollRail(1)}
              aria-label={`تمرير ${title} لليمين`}
              className="w-8 h-8 rounded-lg border flex items-center justify-center hover:opacity-90"
              style={{
                backgroundColor: "var(--bg-card)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => scrollRail(-1)}
              aria-label={`تمرير ${title} لليسار`}
              className="w-8 h-8 rounded-lg border flex items-center justify-center hover:opacity-90"
              style={{
                backgroundColor: "var(--bg-card)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          </div>

          {href && (
            <Link
              href={href}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border text-[12.5px] font-bold hover:opacity-90 whitespace-nowrap"
              style={{
                backgroundColor: "var(--bg-card)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <span>{seeAllLabel}</span>
              <ChevronLeft className="w-3.5 h-3.5" />
            </Link>
          )}
        </div>
      </div>

      <div
        ref={railRef}
        className="flex gap-3.5 sm:gap-4 overflow-x-auto pb-2 nova-scrollbar-hide"
      >
        {children}
      </div>
    </section>
  );
}

function LatestEpisodeCard({
  item,
  href,
  cardWidthClass,
}: {
  item: any;
  href: string;
  cardWidthClass: string;
}) {
  const [imgErr, setImgErr] = useState(false);
  const primaryTitle = item.titleAr || item.name || item.english || "حلقة جديدة";
  const secondaryTitle =
    item.titleAr && item.name && item.titleAr !== item.name ? item.name : "";

  return (
    <Link href={href} className={`shrink-0 ${cardWidthClass} group block`}>
      <div
        className="relative aspect-[2/3] w-full rounded-xl overflow-hidden border transition-transform duration-200 group-hover:-translate-y-0.5"
        style={{
          backgroundColor: "var(--bg-card)",
          borderColor: "var(--border-subtle)",
        }}
      >
        {item.cover && !imgErr ? (
          <img
            src={item.cover}
            alt={primaryTitle}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setImgErr(true)}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
        ) : (
          <div
            className="w-full h-full flex flex-col items-center justify-center gap-2 p-3 text-center"
            style={{ backgroundColor: "var(--bg-elevated)" }}
          >
            <Film className="w-7 h-7 opacity-40" style={{ color: "var(--text-muted)" }} />
            <span className="text-[11px] font-bold line-clamp-2" style={{ color: "var(--text-secondary)" }}>
              {primaryTitle}
            </span>
          </div>
        )}

        <div
          className="absolute top-2 right-2 px-2 py-0.5 rounded-md text-[11px] font-bold text-white tabular-nums"
          style={{ backgroundColor: "var(--accent-btn)" }}
        >
          الحلقة {item.episode}
        </div>
      </div>

      <div className="pt-2 px-0.5 text-right">
        <h3
          className="text-[13px] sm:text-[13.5px] font-bold leading-snug line-clamp-2"
          style={{ color: "var(--text-main)" }}
        >
          {primaryTitle}
        </h3>
        {secondaryTitle && (
          <p className="mt-0.5 text-[11.5px] truncate" style={{ color: "var(--text-muted)" }}>
            {secondaryTitle}
          </p>
        )}
      </div>
    </Link>
  );
}

export default function Home() {
  const { posterSize } = useWebPrefs();
  const [popular, setPopular] = useState<any[]>([]);
  const [releasing, setReleasing] = useState<any[]>([]);
  const [movies, setMovies] = useState<any[]>([]);
  const [isekaiList, setIsekaiList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [heroIdx, setHeroIdx] = useState(0);
  const [mergedContinue, setMergedContinue] = useState<MergedContinueItem[]>([]);
  const [todayEps, setTodayEps] = useState<any[]>(() => {
    if (_cachedTodayEps?.length) return _cachedTodayEps;
    try {
      const stored = JSON.parse(localStorage.getItem(TODAY_EPS_STORAGE_KEY) || "[]");
      return Array.isArray(stored) ? stored.map(normalizeLatestEpisodeItem) : [];
    } catch {
      return [];
    }
  });

  const cardWidthClass =
    posterSize === "large"
      ? "w-[162px] sm:w-[186px] md:w-[204px]"
      : "w-[138px] sm:w-[154px] md:w-[168px]";

  useEffect(() => {
    setMergedContinue(loadMergedContinue());
  }, []);

  useEffect(() => {
    const post = (query: string, variables?: any) =>
      fetch(`${API_BASE}/api/anilist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables }),
      })
        .then((r) => r.json())
        .then((d) => d?.data?.Page?.media || []);

    post(POPULAR_QUERY, { page: 1, perPage: 16 })
      .then((list) => {
        setPopular(list);
        setLoading(false);
      })
      .catch(() => setLoading(false));
    post(RELEASING_QUERY).then(setReleasing).catch(() => {});
    post(MOVIES_QUERY).then(setMovies).catch(() => {});
    post(ISEKAI_QUERY).then(setIsekaiList).catch(() => {});
  }, []);

  useEffect(() => {
    if (_cachedTodayEps?.length && Date.now() - _cachedTodayEpsAt < TODAY_EPS_CLIENT_TTL) {
      return;
    }
    fetch(`${API_BASE}/api/anime/anslayer-latest`, { cache: "no-store" })
      .then((r) => r.json())
      .then((payload) => {
        const raw = Array.isArray(payload) ? payload : payload?.items || [];
        const items = raw
          .map((item: any) => normalizeLatestEpisodeItem({ ...item, source: "anslayer" }))
          .map((item: any) => ({ ...item, cover: item.cover ?? item.poster ?? "" }))
          .filter(
            (item: any) =>
              (item.animeId || item.anslayerId || item.awAnimeId) &&
              item.name &&
              item.episode,
          );
        _cachedTodayEps = items;
        _cachedTodayEpsAt = Date.now();
        setTodayEps(items);
        try {
          localStorage.setItem(TODAY_EPS_STORAGE_KEY, JSON.stringify(items));
        } catch {}
      })
      .catch(() => {});
  }, []);

  const heroList = useMemo(
    () => popular.filter((a) => a.bannerImage || a.coverImage?.extraLarge).slice(0, 6),
    [popular],
  );
  const currentHero = heroList[heroIdx] || popular[0] || null;

  useEffect(() => {
    if (heroList.length <= 1) return;
    const timer = setInterval(() => {
      setHeroIdx((prev) => (prev + 1) % heroList.length);
    }, 6500);
    return () => clearInterval(timer);
  }, [heroList.length]);

  const heroTitle = currentHero
    ? currentHero.title_ar || currentHero.title?.english || currentHero.title?.romaji
    : "";
  const heroSubtitle =
    currentHero?.title?.english &&
    currentHero?.title?.romaji &&
    currentHero.title.english !== currentHero.title.romaji
      ? currentHero.title.romaji
      : currentHero?.title_ar
        ? currentHero.title?.english || currentHero.title?.romaji
        : "";

  const heroMetaParts: string[] = [];
  if (currentHero?.averageScore) {
    heroMetaParts.push(`★ ${(currentHero.averageScore / 10).toFixed(1)}`);
  }
  if (currentHero?.seasonYear) heroMetaParts.push(String(currentHero.seasonYear));
  if (currentHero?.episodes) heroMetaParts.push(`${currentHero.episodes} حلقة`);
  if (currentHero?.format) heroMetaParts.push(currentHero.format);

  return (
    <main
      dir="rtl"
      className="min-h-screen pb-16"
      style={{ backgroundColor: "var(--bg-base)", color: "var(--text-main)" }}
    >
      <SEO
        title="انمي نوفا | مشاهدة الأنمي المترجم بجودة عالية"
        description="شاهد الأنمي المترجم وأحدث الحلقات بجودة عالية وتجربة مريحة على موقع انمي نوفا، وحمّل التطبيق الرسمي للمانجا والمانهوا والكرتون وسبيستون."
        path="/"
      />

      <div className="nova-container pt-5 sm:pt-6 space-y-10">
        {/* ── Hero Banner (Balanced, Readable, Non-Overpowering) ── */}
        {currentHero ? (
          <section className="relative">
            <div
              className="relative h-[340px] sm:h-[400px] lg:h-[440px] rounded-2xl overflow-hidden border"
              style={{
                backgroundColor: "var(--bg-card)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <img
                src={
                  currentHero.bannerImage ||
                  currentHero.coverImage?.extraLarge ||
                  currentHero.coverImage?.large
                }
                alt={heroTitle}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover object-center"
              />
              {/* Measured cinematic scrim strictly protecting right-side text legibility */}
              <div
                className="absolute inset-0"
                style={{
                  background:
                    "linear-gradient(to left, rgba(8,11,18,0.92) 0%, rgba(8,11,18,0.68) 42%, rgba(8,11,18,0.18) 100%)",
                }}
              />
              <div
                className="absolute inset-0"
                style={{
                  background:
                    "linear-gradient(to top, rgba(8,11,18,0.90) 0%, rgba(8,11,18,0.15) 45%, transparent 100%)",
                }}
              />

              <div className="absolute inset-0 p-6 sm:p-9 lg:p-11 flex flex-col justify-end">
                <div className="max-w-xl text-right space-y-3">
                  {/* Quiet metadata kicker — zero pill sandwiches */}
                  <div className="flex flex-wrap items-center gap-2 text-[12.5px] font-bold text-slate-200 tabular-nums">
                    <span style={{ color: "var(--accent-primary)" }}>
                      مختارات الموسم #{heroIdx + 1}
                    </span>
                    {heroMetaParts.map((part) => (
                      <span key={part} className="inline-flex items-center gap-2">
                        <span className="opacity-40">·</span>
                        <span>{part}</span>
                      </span>
                    ))}
                  </div>

                  <h1
                    className="text-2xl sm:text-4xl font-extrabold text-white leading-tight"
                    style={{ textWrap: "balance" }}
                  >
                    {heroTitle}
                  </h1>

                  {heroSubtitle && (
                    <p className="text-[13px] sm:text-[14px] text-slate-300 truncate">
                      {heroSubtitle}
                    </p>
                  )}

                  {currentHero.genres?.length > 0 && (
                    <p className="text-[12.5px] text-slate-300/90 font-semibold">
                      {currentHero.genres
                        .slice(0, 4)
                        .map((g: string) => GENRE_AR[g] || g)
                        .join(" · ")}
                    </p>
                  )}

                  {/* Balanced CTA buttons — never stretched full-width on desktop */}
                  <div className="pt-2 flex flex-wrap items-center gap-3">
                    <Link
                      href={episodesHref(currentHero)}
                      className="h-11 px-6 rounded-xl font-bold text-[14px] inline-flex items-center justify-center gap-2 nova-btn-primary active:scale-[0.98]"
                    >
                      <Play className="w-4 h-4 fill-current" />
                      <span>مشاهدة الآن</span>
                    </Link>

                    <Link
                      href={animeHref(currentHero)}
                      className="h-11 px-5 rounded-xl font-bold text-[14px] inline-flex items-center justify-center gap-2 bg-white/12 hover:bg-white/20 text-white border border-white/20 backdrop-blur-xs"
                    >
                      <Info className="w-4 h-4" />
                      <span>التفاصيل</span>
                    </Link>
                  </div>
                </div>
              </div>

              {/* Hero Slide Navigation Controls */}
              {heroList.length > 1 && (
                <div className="hidden sm:flex items-center gap-2 absolute bottom-6 left-6">
                  <button
                    type="button"
                    onClick={() =>
                      setHeroIdx((prev) => (prev - 1 + heroList.length) % heroList.length)
                    }
                    aria-label="الشريحة السابقة"
                    className="w-9 h-9 rounded-xl bg-black/50 hover:bg-black/75 border border-white/15 text-white flex items-center justify-center"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setHeroIdx((prev) => (prev + 1) % heroList.length)}
                    aria-label="الشريحة التالية"
                    className="w-9 h-9 rounded-xl bg-black/50 hover:bg-black/75 border border-white/15 text-white flex items-center justify-center"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>

            {/* Clean slide indicator dots */}
            {heroList.length > 1 && (
              <div className="flex items-center justify-center gap-1.5 mt-3" dir="ltr">
                {heroList.map((_, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setHeroIdx(i)}
                    aria-label={`شريحة ${i + 1}`}
                    className="h-1.5 rounded-full transition-all"
                    style={{
                      width: i === heroIdx ? 22 : 7,
                      backgroundColor:
                        i === heroIdx ? "var(--accent-primary)" : "var(--border-strong)",
                    }}
                  />
                ))}
              </div>
            )}
          </section>
        ) : loading ? (
          <div
            className="h-[340px] sm:h-[420px] rounded-2xl animate-pulse border"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-subtle)",
            }}
          />
        ) : null}

        {/* ── 1. متابعة المشاهدة ── */}
        {mergedContinue.length > 0 && (
          <SectionRail
            title="متابعة المشاهدة"
            href="/library?tab=continue"
            seeAllLabel="السجل الكامل"
          >
            {mergedContinue.map((item) => {
              const progress = Math.min(
                1,
                Math.max(0.06, item.watchTimeSec / (item.durationSec || 1440)),
              );
              const remainingMin = Math.max(
                1,
                Math.ceil(((1 - progress) * (item.durationSec || 1440)) / 60),
              );
              return (
                <Link
                  key={item.key}
                  href={item.href}
                  className="shrink-0 w-[236px] sm:w-[264px] group block"
                >
                  <div
                    className="relative h-[134px] rounded-xl overflow-hidden border"
                    style={{
                      backgroundColor: "var(--bg-card)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    {item.cover && (
                      <img
                        src={item.cover}
                        alt={item.title}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                      />
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent" />
                    <div className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-md text-[11px] font-bold text-white bg-black/70 tabular-nums">
                      الحلقة {item.ep}
                    </div>
                    <div className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-md text-[11px] font-semibold text-slate-200 bg-black/70 tabular-nums">
                      متبقي {remainingMin} د
                    </div>
                    <div className="absolute inset-0 flex items-center justify-center">
                      <div
                        className="w-10 h-10 rounded-full flex items-center justify-center text-white shadow-md"
                        style={{ backgroundColor: "var(--accent-btn)" }}
                      >
                        <Play className="w-4 h-4 fill-current" />
                      </div>
                    </div>
                    <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20">
                      <div
                        className="h-full"
                        style={{
                          width: `${Math.round(progress * 100)}%`,
                          backgroundColor: "var(--accent-primary)",
                        }}
                      />
                    </div>
                  </div>
                  <p
                    className="mt-2 text-[13px] font-bold truncate"
                    style={{ color: "var(--text-main)" }}
                  >
                    {item.title}
                  </p>
                </Link>
              );
            })}
          </SectionRail>
        )}

        {/* ── 2. أحدث الحلقات ── */}
        <SectionRail title="أحدث الحلقات" href="/latest">
          {todayEps.length === 0
            ? Array.from({ length: 7 }).map((_, idx) => (
                <div key={idx} className={`shrink-0 ${cardWidthClass} space-y-2`}>
                  <div
                    className="aspect-[2/3] w-full rounded-xl animate-pulse border"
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
              ))
            : todayEps.slice(0, 18).map((it: any, i: number) => {
                const titleVariants = Array.from(
                  new Set(
                    [
                      ...(Array.isArray(it.titleVariants) ? it.titleVariants : []),
                      it.romaji,
                      it.english,
                      it.native,
                      it.name,
                    ].filter(
                      (value: unknown): value is string =>
                        typeof value === "string" && value.trim().length > 1,
                    ),
                  ),
                );
                const canonicalTitle = it.romaji || it.name || "";
                const canonicalEnglish = it.english || "";
                const href = `/watch?anime=${encodeURIComponent(String(it.animeId || 0))}&anilistId=${encodeURIComponent(String(it.anilistId || it.animeId || 0))}&anslayerId=${encodeURIComponent(String(it.anslayerId || ""))}&awAnimeId=${encodeURIComponent(String(it.awAnimeId || ""))}&anifoxId=${encodeURIComponent(String(it.anifoxId || ""))}&season=${encodeURIComponent(String(it.season || 1))}&ep=${it.episode}&totalEps=${it.episode}&title=${encodeURIComponent(canonicalTitle)}&english=${encodeURIComponent(canonicalEnglish)}&native=${encodeURIComponent(String(it.native || ""))}&titles=${encodeURIComponent(JSON.stringify(titleVariants))}&cover=${encodeURIComponent(it.cover || "")}&titleAr=${encodeURIComponent(it.titleAr || "")}&site=${encodeURIComponent(it.source || "anslayer")}&fromLatest=1&latestSource=${encodeURIComponent(it.source || "anslayer")}`;
                return (
                  <LatestEpisodeCard
                    key={`${it.source}-${it.anslayerId || it.animeId || i}-${it.episode}`}
                    item={it}
                    href={href}
                    cardWidthClass={cardWidthClass}
                  />
                );
              })}
        </SectionRail>

        {/* ── 3. يُعرض حالياً ── */}
        {releasing.length > 0 && (
          <SectionRail title="يُعرض حالياً" href="/browse?status=RELEASING">
            {releasing.map((anime) => (
              <div key={anime.id} className={`shrink-0 ${cardWidthClass}`}>
                <AnimeCard anime={anime} />
              </div>
            ))}
          </SectionRail>
        )}

        {/* ── 4. الأقسام الحصرية للتطبيق (المانجا والمانهوا + جميع أقسام الكرتون وسبيستون) ── */}
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span
                className="w-1 h-5 rounded-full shrink-0"
                style={{ backgroundColor: "var(--accent-primary)" }}
              />
              <h2
                className="text-[18px] sm:text-[20px] font-extrabold tracking-tight"
                style={{ color: "var(--text-main)" }}
              >
                حصري في تطبيق انمي نوفا
              </h2>
            </div>
            <Link
              href="/app"
              className="inline-flex items-center gap-1.5 text-[13px] font-bold hover:underline"
              style={{ color: "var(--accent-primary)" }}
            >
              <Download className="w-4 h-4" />
              <span>تحميل التطبيق</span>
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Link
              href="/manga"
              className="group rounded-2xl border p-5 sm:p-6 flex items-start justify-between gap-4 hover:opacity-95"
              style={{
                backgroundColor: "var(--bg-card)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="space-y-2 text-right">
                <p
                  className="text-[12px] font-bold"
                  style={{ color: "var(--accent-primary)" }}
                >
                  حصري للتطبيق · أندرويد و TV
                </p>
                <h3
                  className="text-[17px] sm:text-[18px] font-extrabold"
                  style={{ color: "var(--text-main)" }}
                >
                  قسم المانجا والمانهوا الملونة
                </h3>
                <p
                  className="text-[13.5px] leading-relaxed"
                  style={{ color: "var(--text-muted)" }}
                >
                  قراءة آلاف فصول المانجا والمانهوا بجودة عالية وحفظ التقدم متوفرة حصرياً داخل التطبيق الرسمي.
                </p>
              </div>
              <div
                className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent-primary)",
                }}
              >
                <BookOpen className="w-6 h-6" />
              </div>
            </Link>

            <Link
              href="/cartoon"
              className="group rounded-2xl border p-5 sm:p-6 flex items-start justify-between gap-4 hover:opacity-95"
              style={{
                backgroundColor: "var(--bg-card)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="space-y-2 text-right">
                <p
                  className="text-[12px] font-bold"
                  style={{ color: "var(--accent-primary)" }}
                >
                  حصري للتطبيق · أندرويد و TV
                </p>
                <h3
                  className="text-[17px] sm:text-[18px] font-extrabold"
                  style={{ color: "var(--text-main)" }}
                >
                  جميع أقسام الكرتون والأنيميشن وسبيستون
                </h3>
                <p
                  className="text-[13.5px] leading-relaxed"
                  style={{ color: "var(--text-muted)" }}
                >
                  مكتبة الكرتون المدبلج والمترجم ومسلسلات سبيستون وأفلام الأنيميشن متاحة بالكامل وحصرياً داخل التطبيق.
                </p>
              </div>
              <div
                className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent-primary)",
                }}
              >
                <Tv className="w-6 h-6" />
              </div>
            </Link>
          </div>
        </section>

        {/* ── 5. الأكثر شعبية ── */}
        {popular.length > 0 && (
          <SectionRail title="الأكثر شعبية" href="/browse">
            {popular.map((anime) => (
              <div key={anime.id} className={`shrink-0 ${cardWidthClass}`}>
                <AnimeCard anime={anime} />
              </div>
            ))}
          </SectionRail>
        )}

        {/* ── 6. أفلام الأنمي ── */}
        {movies.length > 0 && (
          <SectionRail title="أفلام الأنمي" href="/browse?format=MOVIE">
            {movies.map((anime) => (
              <div key={anime.id} className={`shrink-0 ${cardWidthClass}`}>
                <AnimeCard anime={anime} badgeText="فيلم" />
              </div>
            ))}
          </SectionRail>
        )}

        {/* ── 7. إيسيكاي ── */}
        {isekaiList.length > 0 && (
          <SectionRail title="أعمال إيسيكاي" href="/browse?genre=Isekai">
            {isekaiList.map((anime) => (
              <div key={anime.id} className={`shrink-0 ${cardWidthClass}`}>
                <AnimeCard anime={anime} />
              </div>
            ))}
          </SectionRail>
        )}
      </div>
    </main>
  );
}
