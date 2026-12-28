import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  View, Text, StyleSheet,
  Image, ActivityIndicator, FlatList, Linking, Modal, ScrollView,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { getKnownArabicAnimeTitle } from "@/utils/arabicAnimeTitles";
import { getBaseUrl } from "@/utils/api";
import { proxyPosterUrl } from "@/utils/media";
import { isTvDevice, useTvMetrics, tvFocusStyle, TvPressable as Pressable } from "@/utils/tv";

/* ═══════════════════════════════════════════════════════
   AniList GraphQL queries
═══════════════════════════════════════════════════════ */
const UPCOMING_Q = `query {
  Page(perPage: 10) {
    media(type: ANIME, sort: START_DATE_DESC, status: NOT_YET_RELEASED, countryOfOrigin: "JP", isAdult: false, genre_not_in: ["Hentai"]) {
      id title { romaji english } coverImage { large } startDate { year month }
      genres episodes format averageScore
    }
  }
}`;

const TRENDING_Q = `query {
  Page(perPage: 8) {
    media(type: ANIME, sort: TRENDING_DESC, countryOfOrigin: "JP", status: RELEASING, isAdult: false, genre_not_in: ["Hentai"]) {
      id title { romaji } coverImage { large } description(asHtml: false)
      averageScore popularity episodes nextAiringEpisode { episode airingAt }
      genres bannerImage
    }
  }
}`;

const RECENTLY_AIRED_Q = `query {
  Page(perPage: 15) {
    airingSchedules(notYetAired: false, sort: TIME_DESC) {
      episode airingAt
      media {
        id title { romaji } coverImage { large } averageScore format
        nextAiringEpisode { episode }
      }
    }
  }
}`;

/* ═══════════════════════════════════════════════════════
   Types
═══════════════════════════════════════════════════════ */
type Tab = "airing" | "upcoming" | "trending" | "latestnews" | "movies";
type MoviesSubFilter = "all" | "news" | "upcoming" | "recent";

interface AnimeMovieItem {
  id: number;
  title: { romaji?: string | null; english?: string | null };
  coverImage?: { extraLarge?: string | null; large?: string | null };
  bannerImage?: string | null;
  startDate?: { year?: number | null; month?: number | null; day?: number | null } | null;
  duration?: number | null;
  averageScore?: number | null;
  popularity?: number | null;
  genres?: string[];
  status?: string | null;
  description?: string | null;
}

interface MoviesFeedResponse {
  articles: NewsArticle[];
  upcomingMovies: AnimeMovieItem[];
  recentMovies: AnimeMovieItem[];
}

interface NewsArticle {
  id: string;
  title: string;
  originalTitle?: string;
  description: string;
  url: string;
  thumbnail: string | null;
  publishedAt: string;
  category: string;
}

/* ═══════════════════════════════════════════════════════
   Helpers
═══════════════════════════════════════════════════════ */
const MONTHS_AR = ["يناير","فبراير","مارس","أبريل","مايو","يونيو","يوليو","أغسطس","سبتمبر","أكتوبر","نوفمبر","ديسمبر"];

function timeAgo(ts: number | string): string {
  const ms = typeof ts === "number" ? ts * 1000 : new Date(ts).getTime();
  const diff = Date.now() - ms;
  const secs = Math.floor(diff / 1000);
  if (secs < 60) return "الآن";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `منذ ${mins} دقيقة`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `منذ ${hrs} ساعة`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `منذ ${days} يوم`;
  return `منذ ${Math.floor(days / 7)} أسبوع`;
}

async function gqlFetch(query: string, signal?: AbortSignal): Promise<any> {
  try {
    const r = await fetch(`${getBaseUrl()}/api/anilist`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query }),
      signal,
    });
    if (!r.ok) return null;
    const json = await r.json();
    return json?.data?.Page ?? null;
  } catch (e: any) {
    if (e?.name === "AbortError") throw e; // re-throw so Promise.all catches it
    return null;
  }
}

async function fetchNewsArticles(page = 1): Promise<{ articles: NewsArticle[]; total: number }> {
  try {
    const base = getBaseUrl();
    const r = await fetch(`${base}/api/news?page=${page}&limit=20`);
    if (!r.ok) return { articles: [], total: 0 };
    return await r.json();
  } catch {
    return { articles: [], total: 0 };
  }
}

async function fetchMoviesNewsFeed(): Promise<MoviesFeedResponse | null> {
  try {
    const base = getBaseUrl();
    const r = await fetch(`${base}/api/news/movies`);
    if (!r.ok) return null;
    const data = await r.json();
    return {
      articles: Array.isArray(data?.articles) ? data.articles : [],
      upcomingMovies: Array.isArray(data?.upcomingMovies) ? data.upcomingMovies : [],
      recentMovies: Array.isArray(data?.recentMovies) ? data.recentMovies : [],
    };
  } catch {
    return null;
  }
}

/* ═══════════════════════════════════════════════════════
   Main Screen
═══════════════════════════════════════════════════════ */
export default function NewsScreen() {
  const colors  = useColors();
  const insets  = useSafeAreaInsets();
  const router  = useRouter();
  const { tv: tvMode } = useTvMetrics();

  /* AniList state */
  const [tab, setTab]         = useState<Tab>("latestnews");
  const [airing, setAiring]   = useState<any[]>([]);
  const [upcoming, setUpcoming] = useState<any[]>([]);
  const [trending, setTrending] = useState<any[]>([]);
  const [aniLoading, setAniLoading] = useState(false);
  const [aniError, setAniError]     = useState(false);
  const [aniLoaded, setAniLoaded]   = useState(false);

  /* News state */
  const [news, setNews]           = useState<NewsArticle[]>([]);
  const [newsLoading, setNewsLoading] = useState(true);
  const [newsError, setNewsError]     = useState(false);
  const [newsPage, setNewsPage]       = useState(1);
  const [newsTotal, setNewsTotal]     = useState(0);
  const [newsLoadingMore, setNewsLoadingMore] = useState(false);

  /* Anime Movies News & Releases state */
  const [movieArticles, setMovieArticles]   = useState<NewsArticle[]>([]);
  const [upcomingMovies, setUpcomingMovies] = useState<AnimeMovieItem[]>([]);
  const [recentMovies, setRecentMovies]     = useState<AnimeMovieItem[]>([]);
  const [moviesLoading, setMoviesLoading]   = useState(false);
  const [moviesError, setMoviesError]       = useState(false);
  const [moviesLoaded, setMoviesLoaded]     = useState(false);
  const [moviesFilter, setMoviesFilter]     = useState<MoviesSubFilter>("all");

  /* Comments sheet */
  const [commentsVisible, setCommentsVisible] = useState(false);
  const [activeArticle, setActiveArticle]     = useState<NewsArticle | null>(null);
  const [detailArticle, setDetailArticle]     = useState<NewsArticle | null>(null);
  /* comment counts cache: newsId → count */
  const [commentCounts, setCommentCounts] = useState<Record<string, number>>({});

  const aniAbortRef = useRef<AbortController | null>(null);
  const newsAbortRef = useRef<AbortController | null>(null);

  /* ── load AniList data only when switching to those tabs ── */
  useEffect(() => {
    if (tab === "latestnews") return;
    if (tab === "movies") {
      if (!moviesLoaded && !moviesLoading) void loadMoviesFeed();
      return;
    }
    if (aniLoaded || aniLoading) return;
    loadAniList();
  }, [tab]);

  async function loadMoviesFeed() {
    setMoviesLoading(true);
    setMoviesError(false);
    const data = await fetchMoviesNewsFeed();
    if (!data || (data.articles.length === 0 && data.upcomingMovies.length === 0 && data.recentMovies.length === 0)) {
      setMoviesError(true);
      setMoviesLoading(false);
      return;
    }
    setMovieArticles(data.articles);
    setUpcomingMovies(data.upcomingMovies);
    setRecentMovies(data.recentMovies);
    setMoviesLoaded(true);
    setMoviesLoading(false);
    if (data.articles.length > 0) {
      void fetchCommentCountsBatch(data.articles);
    }
  }

  function loadAniList() {
    aniAbortRef.current?.abort();
    const ctrl = new AbortController();
    aniAbortRef.current = ctrl;
    setAniLoading(true);
    setAniError(false);
    Promise.all([
      gqlFetch(RECENTLY_AIRED_Q, ctrl.signal),
      gqlFetch(UPCOMING_Q, ctrl.signal),
      gqlFetch(TRENDING_Q, ctrl.signal),
    ]).then(([a, u, t]) => {
      if (ctrl.signal.aborted) return;
      if (!a && !u && !t) { setAniError(true); return; }
      const schedules = ((a?.airingSchedules) || []).filter((s: any) => s?.media);
      const seen = new Set<number>();
      const unique = schedules.filter((s: any) => {
        if (seen.has(s.media.id)) return false;
        seen.add(s.media.id); return true;
      });
      setAiring(unique);
      setUpcoming(u?.media || []);
      setTrending(t?.media || []);
      setAniLoaded(true);
    }).catch((e) => { if (e?.name !== "AbortError" && !ctrl.signal.aborted) setAniError(true); })
      .finally(() => { if (!ctrl.signal.aborted) setAniLoading(false); });
  }

  /* ── load news on mount ── */
  useEffect(() => {
    loadNews(1);
    return () => { newsAbortRef.current?.abort(); aniAbortRef.current?.abort(); };
  }, []);

  async function loadNews(page: number) {
    if (page === 1) { setNewsLoading(true); setNewsError(false); }
    else setNewsLoadingMore(true);

    const { articles, total } = await fetchNewsArticles(page);

    if (page === 1 && articles.length === 0) setNewsError(true);

    setNews(prev => page === 1 ? articles : [...prev, ...articles]);
    setNewsTotal(total);
    setNewsPage(page);
    setNewsLoading(false);
    setNewsLoadingMore(false);

    // جلب عدد التعليقات لكل مقال
    if (articles.length > 0) {
      fetchCommentCountsBatch(articles);
    }
  }

  async function fetchCommentCountsBatch(articles: NewsArticle[]) {
    const base = getBaseUrl();
    await Promise.allSettled(
      articles.map(async (article) => {
        const newsId = `news-${article.id}`;
        try {
          const r = await fetch(`${base}/api/comments/count?tmdbId=${encodeURIComponent(newsId)}`);
          if (!r.ok) return;
          const d = await r.json();
          // d.counts: { anime: N, "1": N, ... } — we want all combined
          const total = Object.values(d.counts as Record<string, number>).reduce((a, b) => a + b, 0);
          setCommentCounts(prev => ({ ...prev, [newsId]: total }));
        } catch {}
      })
    );
  }

  function openComments(article: NewsArticle) {
    router.push({
      pathname: "/comments" as any,
      params: {
        tmdbId: `news-${article.id}`,
        title: article.title,
        type: "news",
      },
    });
  }

  function goAnime(id: number) {
    router.push(`/anime/${id}` as any);
  }

  /* ═══════════════════════════════════════
     Tab config
  ═══════════════════════════════════════ */
  const TABS: { id: Tab; label: string; icon: keyof typeof Ionicons.glyphMap; color: string }[] = [
    { id: "latestnews", label: "آخر الأخبار",      icon: "newspaper",    color: "#F4F5F8" },
    { id: "movies",     label: "أفلام الأنمي",      icon: "film",         color: "#F4F5F8" },
    { id: "airing",     label: "يُبث الآن",        icon: "radio",        color: "#22c55e" },
    { id: "upcoming",   label: "قريباً",            icon: "time",         color: "#F4F5F8" },
    { id: "trending",   label: "تريندنج",           icon: "trending-up",  color: "#ef4444" },
  ];

  /* ═══════════════════════════════════════
     Render helpers
  ═══════════════════════════════════════ */

  /* ─── News card ─── */
  const renderNewsItem = useCallback(({ item }: { item: NewsArticle }) => {
    const newsId = `news-${item.id}`;
    const commentCount = commentCounts[newsId] ?? 0;
    return (
      <Pressable
        onPress={() => setDetailArticle(item)}
        focusable={tvMode}
        style={({ pressed, focused }) => [s.newsCard, { backgroundColor: colors.card, borderColor: colors.border }, pressed && { opacity: 0.78 }, tvMode && tvFocusStyle(focused)]}
      >
        {/* صورة مصغّرة */}
        {item.thumbnail ? (
          <Image
            source={{ uri: item.thumbnail }}
            style={s.newsThumb}
            resizeMode="cover"
          />
        ) : (
          <View style={[s.newsThumb, s.newsThumbPlaceholder]}>
            <Ionicons name="newspaper" size={24} color="rgba(6,182,212,0.35)" />
          </View>
        )}

        <View style={s.newsBody}>
          {/* تصنيف + وقت */}
          <View style={s.newsMetaRow}>
            <View style={s.newsCategoryBadge}>
              <Text style={s.newsCategoryText}>{item.category}</Text>
            </View>
            <Text style={[s.newsTime, { color: colors.textMuted }]}>{timeAgo(item.publishedAt)}</Text>
          </View>

          {/* العنوان */}
          <Text style={[s.newsTitle, { color: colors.textPrimary }]} numberOfLines={2}>{item.title}</Text>

          {/* الوصف */}
          {!!item.description && (
            <Text style={[s.newsDesc, { color: colors.textSecondary }]} numberOfLines={2}>{item.description}</Text>
          )}

          {/* أزرار */}
          <View style={s.newsActions}>
            <Pressable
              onPress={(e) => { e.stopPropagation(); openComments(item); }}
              style={s.newsActionBtn}
              hitSlop={8}
            >
              <Ionicons name="chatbubble-outline" size={14} color="rgba(139,92,246,0.75)" />
              <Text style={[s.newsActionText, { color: colors.accent }]}>
                {commentCount > 0 ? commentCount : "تعليق"}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => Linking.openURL(item.url).catch(() => {})}
              style={s.newsActionBtn}
              hitSlop={8}
            >
              <Ionicons name="open-outline" size={14} color={colors.textMuted} />
              <Text style={[s.newsActionText, { color: colors.textMuted }]}>فتح</Text>
            </Pressable>
          </View>
        </View>
      </Pressable>
    );
  }, [commentCounts, colors]);

  /* ─── Airing card ─── */
  const renderAiring = ({ item, index }: { item: any; index: number }) => (
    <Pressable
      onPress={() => goAnime(item.media.id)}
      style={({ pressed }) => [s.card, { backgroundColor: colors.card, borderColor: colors.border }, pressed && { opacity: 0.75 }]}
    >
      <Image source={{ uri: item.media.coverImage?.large }} style={s.cover} />
      <View style={s.cardInfo}>
        <View style={s.tagRow}>
          <View style={[s.tag, { backgroundColor: "rgba(34,197,94,0.15)", borderColor: "rgba(34,197,94,0.25)" }]}>
            <Text style={[s.tagText, { color: "#22c55e" }]}>يُبث الآن</Text>
          </View>
          {item.media.format && (
            <View style={[s.tag, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }]}>
              <Text style={[s.tagText, { color: colors.accent }]}>
                {item.media.format === "TV" ? "مسلسل" : item.media.format}
              </Text>
            </View>
          )}
        </View>
        {(() => {
          const enTitle = item.media.title.english || item.media.title.romaji || "";
          const arTitle = item.media.title_ar || getKnownArabicAnimeTitle(item.media.id, item.media.title.english, item.media.title.romaji);
          return (
            <>
              <Text style={[s.cardTitle, { color: colors.textPrimary, textAlign: arTitle ? "right" : "left", writingDirection: arTitle ? "rtl" : "ltr" }]} numberOfLines={2}>
                {arTitle || enTitle}
              </Text>
              {arTitle && enTitle && arTitle.trim() !== enTitle.trim() ? (
                <Text style={[s.cardSubtitle, { color: colors.textSecondary, textAlign: "right", writingDirection: "ltr" }]} numberOfLines={1}>
                  {enTitle}
                </Text>
              ) : null}
            </>
          );
        })()}
        <View style={s.metaRow}>
          <Ionicons name="time-outline" size={11} color={colors.textSecondary} />
          <Text style={[s.metaText, { color: colors.textSecondary }]}>{timeAgo(item.airingAt)}</Text>
          <Text style={[s.metaSep, { color: colors.textMuted }]}>·</Text>
          <Text style={[s.metaText, { color: colors.textSecondary }]}>الحلقة {item.episode}</Text>
          {item.media.averageScore ? (
            <>
              <Text style={[s.metaSep, { color: colors.textMuted }]}>·</Text>
              <Text style={[s.metaText, { color: "#facc15" }]}>⭐ {(item.media.averageScore / 10).toFixed(1)}</Text>
            </>
          ) : null}
        </View>
      </View>
      <Ionicons name="chevron-back" size={16} color="rgba(255,255,255,0.2)" />
    </Pressable>
  );

  /* ─── Upcoming card ─── */
  const renderUpcoming = ({ item }: { item: any }) => (
    <Pressable
      onPress={() => goAnime(item.id)}
      style={({ pressed }) => [s.card, { backgroundColor: colors.card, borderColor: colors.border }, pressed && { opacity: 0.75 }]}
    >
      <Image source={{ uri: item.coverImage?.large }} style={s.cover} />
      <View style={s.cardInfo}>
        <View style={s.tagRow}>
          <View style={[s.tag, { backgroundColor: "rgba(245,158,11,0.15)", borderColor: "rgba(245,158,11,0.25)" }]}>
            <Text style={[s.tagText, { color: "#F4F5F8" }]}>قريباً</Text>
          </View>
        </View>
        {(() => {
          const enTitle = item.title.english || item.title.romaji || "";
          const arTitle = item.title_ar || getKnownArabicAnimeTitle(item.id, item.title.english, item.title.romaji);
          return (
            <>
              <Text style={[s.cardTitle, { color: colors.textPrimary, textAlign: arTitle ? "right" : "left", writingDirection: arTitle ? "rtl" : "ltr" }]} numberOfLines={2}>
                {arTitle || enTitle}
              </Text>
              {arTitle && enTitle && arTitle.trim() !== enTitle.trim() ? (
                <Text style={[s.cardSubtitle, { color: colors.textSecondary, textAlign: "right", writingDirection: "ltr" }]} numberOfLines={1}>
                  {enTitle}
                </Text>
              ) : null}
            </>
          );
        })()}
        <View style={s.metaRow}>
          {item.startDate?.year && (
            <>
              <Ionicons name="calendar-outline" size={11} color={colors.textSecondary} />
              <Text style={[s.metaText, { color: "#F4F5F8" }]}>
                {item.startDate.month ? `${MONTHS_AR[item.startDate.month - 1]} ` : ""}{item.startDate.year}
              </Text>
            </>
          )}
          {item.genres?.[0] && (
            <>
              <Text style={[s.metaSep, { color: colors.textMuted }]}>·</Text>
              <Text style={[s.metaText, { color: colors.textSecondary }]}>{item.genres[0]}</Text>
            </>
          )}
        </View>
      </View>
      <Ionicons name="chevron-back" size={16} color="rgba(255,255,255,0.2)" />
    </Pressable>
  );

  /* ─── Trending card ─── */
  const renderTrending = ({ item, index }: { item: any; index: number }) => (
    <Pressable
      onPress={() => goAnime(item.id)}
      style={({ pressed }) => [s.trendCard, { backgroundColor: colors.card, borderColor: colors.border }, pressed && { opacity: 0.75 }]}
    >
      {item.bannerImage ? (
        <View style={s.bannerWrap}>
          <Image source={{ uri: item.bannerImage }} style={s.banner} />
          <View style={s.bannerGrad} />
          <View style={[s.tag, s.trendBadge, { backgroundColor: "rgba(239,68,68,0.8)" }]}>
            <Ionicons name="trending-up" size={9} color="#fff" />
            <Text style={[s.tagText, { color: "#fff" }]}>#{index + 1} تريندنج</Text>
          </View>
        </View>
      ) : null}
      <View style={[s.trendBody, item.bannerImage ? { paddingTop: 8 } : {}]}>
        {!item.bannerImage && (
          <Image source={{ uri: item.coverImage?.large }} style={[s.cover, { marginLeft: 0, marginRight: 12 }]} />
        )}
        <View style={{ flex: 1 }}>
          {!item.bannerImage && (
            <View style={[s.tag, { alignSelf: "flex-start", marginBottom: 4, backgroundColor: "rgba(239,68,68,0.15)", borderColor: "rgba(239,68,68,0.25)" }]}>
              <Text style={[s.tagText, { color: "#f87171" }]}>#{index + 1} تريندنج</Text>
            </View>
          )}
          {(() => {
            const enTitle = item.title.english || item.title.romaji || "";
            const arTitle = item.title_ar || getKnownArabicAnimeTitle(item.id, item.title.english, item.title.romaji);
            return (
              <>
                <Text style={[s.cardTitle, { color: colors.textPrimary, textAlign: arTitle ? "right" : "left", writingDirection: arTitle ? "rtl" : "ltr" }]} numberOfLines={1}>
                  {arTitle || enTitle}
                </Text>
                {arTitle && enTitle && arTitle.trim() !== enTitle.trim() ? (
                  <Text style={[s.cardSubtitle, { color: colors.textSecondary, textAlign: "right", writingDirection: "ltr" }]} numberOfLines={1}>
                    {enTitle}
                  </Text>
                ) : null}
              </>
            );
          })()}
          {item.description && (
            <Text style={[s.trendDesc, { color: colors.textSecondary }]} numberOfLines={2}>
              {item.description.replace(/<[^>]*>/g, "").slice(0, 110)}...
            </Text>
          )}
          <View style={[s.metaRow, { marginTop: 6 }]}>
            {item.averageScore ? (
              <Text style={[s.metaText, { color: "#facc15" }]}>⭐ {(item.averageScore / 10).toFixed(1)}</Text>
            ) : null}
            {item.nextAiringEpisode && (
              <>
                <Text style={[s.metaSep, { color: colors.textMuted }]}>·</Text>
                <Text style={[s.metaText, { color: colors.textSecondary }]}>ح{item.nextAiringEpisode.episode} قريباً</Text>
              </>
            )}
            {item.popularity ? (
              <>
                <Text style={[s.metaSep, { color: colors.textMuted }]}>·</Text>
                <Ionicons name="eye-outline" size={10} color={colors.textMuted} />
                <Text style={[s.metaText, { color: colors.textSecondary }]}>{(item.popularity / 1000).toFixed(0)}K</Text>
              </>
            ) : null}
          </View>
        </View>
      </View>
    </Pressable>
  );

  /* ─── Anime Movie card ─── */
  const renderMovieCard = (item: AnimeMovieItem, kind: "upcoming" | "recent") => {
    const enTitle = item.title?.english || item.title?.romaji || "";
    const arTitle = getKnownArabicAnimeTitle(item.id, item.title?.english || undefined, item.title?.romaji || undefined);
    const poster = proxyPosterUrl(item.coverImage?.extraLarge || item.coverImage?.large || "");
    const isUpcoming = kind === "upcoming" || item.status === "NOT_YET_RELEASED";
    const badgeBg = isUpcoming ? "rgba(245,158,11,0.15)" : "rgba(168,85,247,0.16)";
    const badgeBorder = isUpcoming ? "rgba(245,158,11,0.3)" : "rgba(168,85,247,0.32)";
    const badgeColor = "rgba(10, 11, 15, 0.84)";
    return (
      <Pressable
        key={`movie-${kind}-${item.id}`}
        onPress={() => goAnime(item.id)}
        focusable={tvMode}
        style={({ pressed, focused }) => [
          s.card,
          { backgroundColor: colors.card, borderColor: colors.border },
          pressed && { opacity: 0.78 },
          tvMode && tvFocusStyle(focused),
        ]}
      >
        {poster ? (
          <Image source={{ uri: poster }} style={s.movieCover} resizeMode="cover" />
        ) : (
          <View style={[s.movieCover, s.newsThumbPlaceholder]}>
            <Ionicons name="film-outline" size={22} color={colors.accent} />
          </View>
        )}
        <View style={s.cardInfo}>
          <View style={s.tagRow}>
            <View style={[s.tag, { backgroundColor: badgeBg, borderColor: badgeBorder }]}>
              <Ionicons name={isUpcoming ? "time-outline" : "film-outline"} size={9} color={badgeColor} />
              <Text style={[s.tagText, { color: badgeColor }]}>
                {isUpcoming ? "فيلم قادم" : "فيلم أنمي"}
              </Text>
            </View>
            {item.averageScore ? (
              <View style={[s.tag, { backgroundColor: "rgba(250,204,21,0.12)", borderColor: "rgba(250,204,21,0.28)" }]}>
                <Text style={[s.tagText, { color: "#facc15" }]}>⭐ {(item.averageScore / 10).toFixed(1)}</Text>
              </View>
            ) : null}
          </View>
          <Text
            style={[
              s.cardTitle,
              {
                color: colors.textPrimary,
                textAlign: arTitle ? "right" : "left",
                writingDirection: arTitle ? "rtl" : "ltr",
              },
            ]}
            numberOfLines={2}
          >
            {arTitle || enTitle}
          </Text>
          {arTitle && enTitle && arTitle.trim() !== enTitle.trim() ? (
            <Text style={[s.cardSubtitle, { color: colors.textSecondary, textAlign: "right", writingDirection: "ltr" }]} numberOfLines={1}>
              {enTitle}
            </Text>
          ) : null}
          <View style={s.metaRow}>
            {item.startDate?.year ? (
              <>
                <Ionicons name="calendar-outline" size={11} color={badgeColor} />
                <Text style={[s.metaText, { color: badgeColor }]}>
                  {item.startDate.month ? `${MONTHS_AR[item.startDate.month - 1]} ` : ""}{item.startDate.year}
                </Text>
              </>
            ) : null}
            {item.duration ? (
              <>
                {item.startDate?.year ? <Text style={[s.metaSep, { color: colors.textMuted }]}>·</Text> : null}
                <Text style={[s.metaText, { color: colors.textSecondary }]}>{item.duration} دقيقة</Text>
              </>
            ) : null}
            {item.genres?.[0] ? (
              <>
                <Text style={[s.metaSep, { color: colors.textMuted }]}>·</Text>
                <Text style={[s.metaText, { color: colors.textSecondary }]}>{item.genres[0]}</Text>
              </>
            ) : null}
          </View>
        </View>
        <Ionicons name="chevron-back" size={16} color="rgba(255,255,255,0.2)" />
      </Pressable>
    );
  };

  type MoviesListRow =
    | { kind: "section"; id: string; title: string; icon: keyof typeof Ionicons.glyphMap; color: string; count: number }
    | { kind: "article"; id: string; article: NewsArticle }
    | { kind: "movie"; id: string; movie: AnimeMovieItem; movieKind: "upcoming" | "recent" };

  const moviesFeedRows: MoviesListRow[] = [];
  if (moviesFilter === "all" || moviesFilter === "news") {
    if (movieArticles.length > 0) {
      moviesFeedRows.push({
        kind: "section",
        id: "sec-movie-news",
        title: "آخر أخبار أفلام الأنمي",
        icon: "newspaper-outline",
        color: "#F4F5F8",
        count: movieArticles.length,
      });
      for (const art of movieArticles) {
        moviesFeedRows.push({ kind: "article", id: `art-${art.id}`, article: art });
      }
    }
  }
  if (moviesFilter === "all" || moviesFilter === "upcoming") {
    if (upcomingMovies.length > 0) {
      moviesFeedRows.push({
        kind: "section",
        id: "sec-upcoming-movies",
        title: "أفلام أنمي قادمة قريباً",
        icon: "time-outline",
        color: "#F4F5F8",
        count: upcomingMovies.length,
      });
      for (const m of upcomingMovies) {
        moviesFeedRows.push({ kind: "movie", id: `up-${m.id}`, movie: m, movieKind: "upcoming" });
      }
    }
  }
  if (moviesFilter === "all" || moviesFilter === "recent") {
    if (recentMovies.length > 0) {
      moviesFeedRows.push({
        kind: "section",
        id: "sec-recent-movies",
        title: "أحدث وأبرز أفلام الأنمي",
        icon: "film-outline",
        color: "#c084fc",
        count: recentMovies.length,
      });
      for (const m of recentMovies) {
        moviesFeedRows.push({ kind: "movie", id: `rec-${m.id}`, movie: m, movieKind: "recent" });
      }
    }
  }

    /* ─── News footer (تحميل المزيد) ─── */
  const NewsFooter = () => {
    if (!newsLoadingMore) return null;
    return (
      <View style={{ paddingVertical: 16, alignItems: "center" }}>
        <ActivityIndicator size="small" color={colors.accent} />
      </View>
    );
  };

  /* ─── AniList error view ─── */
  function AniListError() {
    return (
      <View style={s.loading}>
        <Ionicons name="cloud-offline-outline" size={48} color={colors.textMuted} />
        <Text style={[s.errorTitle, { color: colors.textSecondary }]}>تعذّر الاتصال بـ AniList</Text>
        <Text style={[s.loadingText, { color: colors.textSecondary }]}>تحقق من اتصالك بالإنترنت</Text>
        <Pressable onPress={loadAniList} style={s.retryBtn}>
          <Ionicons name="refresh" size={14} color={colors.buttonText} />
          <Text style={[s.retryText, { color: colors.buttonText }]}>إعادة المحاولة</Text>
        </Pressable>
      </View>
    );
  }

  /* ═══════════════════════════════════════
     Render
  ═══════════════════════════════════════ */
  return (
    <View style={[s.root, { backgroundColor: colors.background, paddingTop: insets.top }]}>

      {/* ── Header ── */}
      <View style={[s.header, { borderBottomColor: colors.border }]}>
        <Pressable
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace("/(tabs)" as any);
          }}
          focusable={tvMode}
          hitSlop={8}
          accessibilityLabel="رجوع"
          style={({ pressed, focused }) => [
            s.backBtn,
            { backgroundColor: colors.surface, borderColor: colors.border },
            pressed && { opacity: 0.72 },
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
        </Pressable>
        <View style={s.headerIcon}>
          <Ionicons name="newspaper" size={20} color={colors.textSecondary} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[s.headerTitle, { color: colors.textPrimary }]}>أخبار الأنمي</Text>
          <Text style={[s.headerSub, { color: colors.textSecondary }]}>آخر الأخبار والإضافات والإصدارات</Text>
        </View>
        <Pressable
          onPress={() => router.push("/comments?mode=community" as any)}
          accessibilityRole="button"
          accessibilityLabel="تعليقات المجتمع"
          style={({ pressed }) => [
            {
              width: 38,
              height: 38,
              borderRadius: 12,
              backgroundColor: "rgba(244,63,94,0.14)",
              borderWidth: 1,
              borderColor: "rgba(244,63,94,0.34)",
              alignItems: "center",
              justifyContent: "center",
            },
            pressed && { opacity: 0.78 },
          ]}
        >
          <Ionicons name="chatbubbles" size={18} color="#f43f5e" />
        </Pressable>
      </View>

      {/* ── Tab selector ── */}
      <View style={s.tabScrollWrap}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.tabRow}
        >
          {TABS.map(t => {
            const active = tab === t.id;
            return (
              <Pressable
                key={t.id}
                onPress={() => setTab(t.id)}
                focusable={tvMode}
                style={({ focused }) => [
                  s.tabBtn,
                  { backgroundColor: colors.surface, borderColor: colors.border },
                  active && { backgroundColor: colors.button, borderColor: colors.accent },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons
                  name={t.icon}
                  size={12}
                  color={active ? "#fff" : t.color}
                />
                <Text style={[s.tabText, { color: active ? "#fff" : colors.textSecondary }]}>
                  {t.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {/* ══ Content ══ */}

      {/* ── Latest News tab ── */}
      {tab === "latestnews" && (
        newsLoading ? (
          <View style={s.loading}>
            <ActivityIndicator size="large" color={colors.accent} />
            <Text style={[s.loadingText, { color: colors.textSecondary }]}>جاري تحميل آخر الأخبار...</Text>
          </View>
        ) : newsError ? (
          <View style={s.loading}>
            <Ionicons name="cloud-offline-outline" size={48} color="rgba(6,182,212,0.3)" />
            <Text style={[s.errorTitle, { color: colors.textSecondary }]}>تعذّر جلب الأخبار</Text>
            <Text style={[s.loadingText, { color: colors.textSecondary }]}>تحقق من اتصالك بالإنترنت ثم أعد المحاولة</Text>
            <Pressable onPress={() => loadNews(1)} style={[s.retryBtn, { borderColor: "rgba(6,182,212,0.3)" }]}>
              <Ionicons name="refresh" size={14} color="#67e8f9" />
              <Text style={[s.retryText, { color: colors.buttonText }]}>إعادة المحاولة</Text>
            </Pressable>
          </View>
        ) : (
          <FlatList
            data={news}
            removeClippedSubviews={false}
            keyExtractor={item => item.id}
            renderItem={renderNewsItem}
            contentContainerStyle={s.list}
            showsVerticalScrollIndicator={false}
            ListFooterComponent={<NewsFooter />}
            onEndReachedThreshold={0.3}
            onEndReached={() => {
              if (!newsLoadingMore && news.length < newsTotal) {
                loadNews(newsPage + 1);
              }
            }}
          />
        )
      )}

      {/* ── Anime Movies News & Releases tab ── */}
      {tab === "movies" && (
        moviesLoading ? (
          <View style={s.loading}>
            <ActivityIndicator size="large" color={colors.accent} />
            <Text style={[s.loadingText, { color: colors.textSecondary }]}>جاري تحميل أخبار وإصدارات أفلام الأنمي...</Text>
          </View>
        ) : moviesError ? (
          <View style={s.loading}>
            <Ionicons name="film-outline" size={48} color="rgba(168,85,247,0.35)" />
            <Text style={[s.errorTitle, { color: colors.textSecondary }]}>تعذّر تحميل قسم أفلام الأنمي</Text>
            <Text style={[s.loadingText, { color: colors.textSecondary }]}>تحقق من اتصالك بالإنترنت ثم أعد المحاولة</Text>
            <Pressable onPress={() => void loadMoviesFeed()} style={[s.retryBtn, { borderColor: "rgba(168,85,247,0.35)" }]}>
              <Ionicons name="refresh" size={14} color="#c084fc" />
              <Text style={[s.retryText, { color: colors.buttonText }]}>إعادة المحاولة</Text>
            </Pressable>
          </View>
        ) : (
          <View style={{ flex: 1 }}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ flexGrow: 0 }}
              contentContainerStyle={s.subFilterRow}
            >
              {([
                { id: "all",      label: "الكل" },
                { id: "news",     label: `أخبار الأفلام (${movieArticles.length})` },
                { id: "upcoming", label: `قادمة (${upcomingMovies.length})` },
                { id: "recent",   label: `حديثة (${recentMovies.length})` },
              ] as { id: MoviesSubFilter; label: string }[]).map((chip) => {
                const selected = moviesFilter === chip.id;
                return (
                  <Pressable
                    key={chip.id}
                    onPress={() => setMoviesFilter(chip.id)}
                    style={[
                      s.subFilterChip,
                      { backgroundColor: colors.surface, borderColor: colors.border },
                      selected && { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
                    ]}
                  >
                    <Text style={[s.subFilterText, { color: selected ? "#c084fc" : colors.textSecondary }]}>
                      {chip.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            <FlatList
              key={`movies-${moviesFilter}`}
              data={moviesFeedRows}
              keyExtractor={(row) => row.id}
              removeClippedSubviews={false}
              contentContainerStyle={s.list}
              showsVerticalScrollIndicator={false}
              ListEmptyComponent={
                <View style={[s.loading, { paddingTop: 60 }]}>
                  <Ionicons name="film-outline" size={40} color={colors.textMuted} />
                  <Text style={[s.loadingText, { color: colors.textSecondary }]}>لا توجد عناصر في هذا التصنيف حالياً</Text>
                </View>
              }
              renderItem={({ item: row }) => {
                if (row.kind === "section") {
                  return (
                    <View style={s.sectionHeader}>
                      <View style={[s.sectionIconBox, { backgroundColor: `${row.color}22`, borderColor: `${row.color}44` }]}>
                        <Ionicons name={row.icon} size={14} color={row.color} />
                      </View>
                      <Text style={[s.sectionTitle, { color: colors.textPrimary }]}>{row.title}</Text>
                      <View style={[s.sectionCount, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                        <Text style={[s.sectionCountText, { color: colors.textSecondary }]}>{row.count}</Text>
                      </View>
                    </View>
                  );
                }
                if (row.kind === "article") {
                  return renderNewsItem({ item: row.article });
                }
                return renderMovieCard(row.movie, row.movieKind);
              }}
            />
          </View>
        )
      )}

      {/* ── AniList tabs ── */}
      {tab !== "latestnews" && tab !== "movies" && (
        aniLoading ? (
          <View style={s.loading}>
            <ActivityIndicator size="large" color={colors.accent} />
            <Text style={[s.loadingText, { color: colors.textSecondary }]}>جاري التحميل...</Text>
          </View>
        ) : aniError ? (
          <AniListError />
        ) : (
          <FlatList
            key={`ani-${tab}`}
            data={tab === "airing" ? airing : tab === "upcoming" ? upcoming : trending}
            keyExtractor={(item, i) => `${tab}-${item?.media?.id || item?.id || i}-${i}`}
            removeClippedSubviews={false}
            renderItem={
              tab === "airing" ? renderAiring :
              tab === "upcoming" ? renderUpcoming :
              renderTrending
            }
            contentContainerStyle={s.list}
            showsVerticalScrollIndicator={false}
          />
        )
      )}

      {/* ── News Detail Modal ── */}
      <Modal
        visible={Boolean(detailArticle)}
        transparent
        animationType="slide"
        onRequestClose={() => setDetailArticle(null)}
      >
        <View style={s.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setDetailArticle(null)} />
          {detailArticle && (
            <View style={[s.modalCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <ScrollView showsVerticalScrollIndicator={false}>
                <View style={s.modalImgWrap}>
                  {detailArticle.thumbnail ? (
                    <Image source={{ uri: detailArticle.thumbnail }} style={s.modalImg} resizeMode="cover" />
                  ) : (
                    <View style={[s.modalImg, { backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" }]}>
                      <Ionicons name="newspaper-outline" size={40} color={colors.textSecondary} />
                    </View>
                  )}
                  <Pressable onPress={() => setDetailArticle(null)} style={s.modalCloseBtn}>
                    <Ionicons name="close" size={20} color="#fff" />
                  </Pressable>
                </View>
                <View style={s.modalBody}>
                  <View style={s.modalMetaRow}>
                    <Text style={[s.newsTime, { color: colors.textMuted }]}>{timeAgo(detailArticle.publishedAt)}</Text>
                    <View style={s.newsCategoryBadge}>
                      <Text style={s.newsCategoryText}>{detailArticle.category || "أخبار الأنمي"}</Text>
                    </View>
                  </View>
                  <Text style={[s.modalTitle, { color: colors.textPrimary }]}>{detailArticle.title}</Text>
                  {detailArticle.originalTitle && detailArticle.originalTitle !== detailArticle.title ? (
                    <Text style={[s.modalOrigTitle, { color: colors.textMuted }]}>{detailArticle.originalTitle}</Text>
                  ) : null}
                  {!!detailArticle.description && (
                    <Text style={[s.modalDesc, { color: colors.textSecondary }]}>{detailArticle.description}</Text>
                  )}
                  <View style={s.modalActions}>
                    <Pressable
                      onPress={() => {
                        const target = detailArticle;
                        setDetailArticle(null);
                        openComments(target);
                      }}
                      style={[s.modalPrimaryBtn, { backgroundColor: colors.button }]}
                    >
                      <Ionicons name="chatbubble-outline" size={15} color="#fff" />
                      <Text style={s.modalPrimaryText}>التعليقات</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => Linking.openURL(detailArticle.url).catch(() => {})}
                      style={[s.modalSecondaryBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
                    >
                      <Ionicons name="open-outline" size={15} color={colors.textPrimary} />
                      <Text style={[s.modalSecondaryText, { color: colors.textPrimary }]}>المصدر الأصلي</Text>
                    </Pressable>
                  </View>
                </View>
              </ScrollView>
            </View>
          )}
        </View>
      </Modal>

      
    </View>
  );
}

/* ═══════════════════════════════════════════════════════
   Styles
═══════════════════════════════════════════════════════ */
const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#09090B" },

  header: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 16, paddingVertical: 14,
    borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.05)",
  },
  backBtn: {
    width: 38, height: 38, borderRadius: 12,
    borderWidth: 1, alignItems: "center", justifyContent: "center",
  },
  headerIcon: {
    width: 40, height: 40, borderRadius: 12,
    backgroundColor: "rgba(139,92,246,0.1)",
    borderWidth: 1, borderColor: "rgba(139,92,246,0.15)",
    alignItems: "center", justifyContent: "center",
  },
  headerTitle: { fontSize: 18, fontFamily: "Cairo_800ExtraBold", color: "#fff" },
  headerSub:   { fontSize: 10, fontFamily: "Cairo_400Regular", color: "rgba(255,255,255,0.35)", marginTop: 1 },

  tabScrollWrap: { paddingVertical: 10 },
  tabRow:  { flexDirection: "row", gap: 8, paddingHorizontal: 12, alignItems: "center" },
  tabBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 5, paddingHorizontal: 13, paddingVertical: 8, borderRadius: 12,
    backgroundColor: "#18181B",
    borderWidth: 1, borderColor: "rgba(255,255,255,0.06)",
  },
  tabText: { fontSize: 11, fontFamily: "Cairo_700Bold" },
  subFilterRow: { flexDirection: "row", gap: 7, paddingHorizontal: 14, paddingBottom: 10 },
  subFilterChip: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20,
    borderWidth: 1,
  },
  subFilterText: { fontSize: 10, fontFamily: "Cairo_700Bold" },
  sectionHeader: {
    flexDirection: "row", alignItems: "center", gap: 8,
    marginTop: 6, marginBottom: 2,
  },
  sectionIconBox: {
    width: 26, height: 26, borderRadius: 8, borderWidth: 1,
    alignItems: "center", justifyContent: "center",
  },
  sectionTitle: { flex: 1, fontSize: 13, fontFamily: "Cairo_800ExtraBold" },
  sectionCount: {
    paddingHorizontal: 8, paddingVertical: 2, borderRadius: 12, borderWidth: 1,
  },
  sectionCountText: { fontSize: 10, fontFamily: "Cairo_700Bold" },
  movieCover: {
    width: 60, height: 86, borderRadius: 10,
    borderWidth: 1, borderColor: "rgba(168,85,247,0.22)",
  },

  loading:     { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
  loadingText: { fontSize: 12, fontFamily: "Cairo_400Regular", color: "rgba(255,255,255,0.35)", textAlign: "center", paddingHorizontal: 24 },
  errorTitle:  { fontSize: 15, fontFamily: "Cairo_700Bold", color: "rgba(255,255,255,0.55)", textAlign: "center" },
  retryBtn:    { flexDirection: "row", alignItems: "center", gap: 7, backgroundColor: "rgba(139,92,246,0.15)", borderRadius: 12, borderWidth: 1, borderColor: "rgba(139,92,246,0.28)", paddingHorizontal: 18, paddingVertical: 10, marginTop: 4 },
  retryText:   { fontSize: 13, fontFamily: "Cairo_700Bold", color: "#F4F4F6" },
  list:        { paddingHorizontal: 14, paddingBottom: 20, gap: 10 },

  /* ── News card ── */
  newsCard: {
    flexDirection: "row", gap: 12,
    padding: 12, borderRadius: 16,
    backgroundColor: "#111116",
    borderWidth: 1, borderColor: "rgba(255,255,255,0.06)",
  },
  newsThumb: {
    width: 90, height: 68, borderRadius: 10,
    borderWidth: 1, borderColor: "rgba(255,255,255,0.08)",
    flexShrink: 0,
  },
  newsThumbPlaceholder: {
    backgroundColor: "rgba(6,182,212,0.06)",
    alignItems: "center", justifyContent: "center",
  },
  newsBody: { flex: 1, justifyContent: "space-between" },
  newsMetaRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 4 },
  newsCategoryBadge: {
    backgroundColor: "rgba(6,182,212,0.12)",
    borderRadius: 20, borderWidth: 1, borderColor: "rgba(6,182,212,0.22)",
    paddingHorizontal: 7, paddingVertical: 2,
  },
  newsCategoryText: { fontSize: 8, fontFamily: "Cairo_700Bold", color: "#67e8f9" },
  newsTime: { fontSize: 9, fontFamily: "Cairo_400Regular", color: "rgba(255,255,255,0.25)" },
  newsTitle: { fontSize: 12, fontFamily: "Cairo_700Bold", color: "rgba(255,255,255,0.9)", lineHeight: 18 },
  newsDesc:  { fontSize: 10, fontFamily: "Cairo_400Regular", color: "rgba(255,255,255,0.35)", lineHeight: 15, marginTop: 3 },
  newsActions: { flexDirection: "row", alignItems: "center", gap: 14, marginTop: 6 },
  newsActionBtn: { flexDirection: "row", alignItems: "center", gap: 4 },
  newsActionText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: "rgba(139,92,246,0.75)" },

  /* ── Anime cards (shared) ── */
  card: {
    flexDirection: "row", alignItems: "center", gap: 12,
    padding: 12, borderRadius: 16,
    backgroundColor: "#111116",
    borderWidth: 1, borderColor: "rgba(255,255,255,0.06)",
  },
  cover:       { width: 52, height: 74, borderRadius: 10, borderWidth: 1, borderColor: "rgba(255,255,255,0.1)" },
  cardInfo:    { flex: 1 },
  tagRow:      { flexDirection: "row", gap: 5, marginBottom: 5 },
  tag: {
    flexDirection: "row", alignItems: "center", gap: 3,
    paddingHorizontal: 7, paddingVertical: 2.5,
    borderRadius: 20, borderWidth: 1,
  },
  tagText:     { fontSize: 8, fontFamily: "Cairo_700Bold" },
  cardTitle:   { fontSize: 13, fontFamily: "Cairo_700Bold", color: "rgba(255,255,255,0.9)", lineHeight: 20 },
  cardSubtitle:{ fontSize: 9, fontFamily: "Cairo_400Regular", color: "rgba(255,255,255,0.3)", marginTop: 2 },
  metaRow:     { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 6, flexWrap: "wrap" },
  metaText:    { fontSize: 9, fontFamily: "Cairo_700Bold", color: "rgba(255,255,255,0.35)" },
  metaSep:     { fontSize: 9, color: "rgba(255,255,255,0.15)" },

  /* ── Trending card ── */
  trendCard:   { borderRadius: 16, backgroundColor: "#111116", borderWidth: 1, borderColor: "rgba(255,255,255,0.06)", overflow: "hidden" },
  bannerWrap:  { position: "relative", height: 90 },
  banner:      { width: "100%", height: "100%" },
  bannerGrad:  { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(17,17,22,0.55)" },
  trendBadge:  { position: "absolute", top: 8, right: 10, borderWidth: 0, borderRadius: 20 },
  trendBody:   { flexDirection: "row", padding: 12, gap: 10 },
  trendDesc:   { fontSize: 10, fontFamily: "Cairo_400Regular", color: "rgba(255,255,255,0.35)", marginTop: 4, lineHeight: 15 },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.72)", justifyContent: "flex-end" },
  modalCard: { maxHeight: "82%", borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: 1, overflow: "hidden" },
  modalImgWrap: { width: "100%", height: 210, position: "relative" },
  modalImg: { width: "100%", height: "100%" },
  modalCloseBtn: { position: "absolute", top: 12, left: 12, width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center" },
  modalBody: { padding: 16, paddingBottom: 28, gap: 10 },
  modalMetaRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  modalTitle: { fontSize: 16, fontFamily: "Cairo_800ExtraBold", lineHeight: 24, textAlign: "right", writingDirection: "rtl" },
  modalOrigTitle: { fontSize: 11, fontFamily: "Cairo_400Regular", textAlign: "right", writingDirection: "ltr" },
  modalDesc: { fontSize: 13.5, fontFamily: "Cairo_400Regular", lineHeight: 22, textAlign: "right", writingDirection: "rtl" },
  modalActions: { flexDirection: "row", gap: 10, marginTop: 8 },
  modalPrimaryBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 12, borderRadius: 14 },
  modalPrimaryText: { color: "#fff", fontSize: 13, fontFamily: "Cairo_700Bold" },
  modalSecondaryBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 12, borderRadius: 14, borderWidth: 1 },
  modalSecondaryText: { fontSize: 13, fontFamily: "Cairo_700Bold" },
});
