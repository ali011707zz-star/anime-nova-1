import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  View, Text, TextInput, FlatList, Image,
  ScrollView, ActivityIndicator, StyleSheet, Platform,
  KeyboardAvoidingView, Modal, Alert, useWindowDimensions, I18nManager,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { openRequestContentModal } from "@/components/RequestContentModal";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as ImagePicker from "expo-image-picker";
import { isTvDevice, tvFocusStyle, TvPressable as Pressable, useTvGridFocus, useTvMetrics, type TvGridFocusProps } from "@/utils/tv";
import { getPosterResizeMethod, upgradePosterUrl } from "@/utils/posterQualityLogic.mjs";
import { getGridColumnCount } from "@/components/AnimeCard";
import { AnimeFilterSheet, type AnimeFilterOption } from "@/components/AnimeFilterSheet";
import { useColors } from "@/hooks/useColors";
import { getKnownArabicAnimeTitle } from "@/utils/arabicAnimeTitles";
import { formatMediaTitleHierarchy } from "@/utils/donghuaLogic.mjs";
import { shouldCacheUnifiedSearch, isDegradedUnifiedSearch } from "@/utils/auditClientLogic.mjs";
import type { ThemePalette } from "@/constants/colors";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

function useSearchTheme() {
  const colors = useColors();
  const { deviceScale } = useTvMetrics();
  const styles = useMemo(() => ({
    s: createSearchStyles(colors, deviceScale),
    sm: createTraceStyles(colors),
  }), [colors, deviceScale]);
  return { colors, ...styles };
}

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

function fmtTime(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

import { getBaseUrl } from "@/utils/baseUrl";
const rawApiBase = getBaseUrl().replace(/\/$/, "");
const SEARCH_API_BASE = /a\.duckdns\.org/i.test(rawApiBase)
  ? "https://anime-nova.top"
  : rawApiBase;
const API_BASE = `${SEARCH_API_BASE}/api`;

/* ── Types ── */
interface AnimeResult {
  id: number;
  idSource?: "mal" | "kitsu" | string;
  title: { romaji?: string; english?: string; native?: string };
  title_ar?: string;
  coverImage: { large?: string; extraLarge?: string };
  averageScore?: number;
  episodes?: number;
  format?: string;
  status?: string;
  startDate?: { year?: number };
  genres?: string[];
}


/* ── Unified search ── */
type UnifiedTab = "all" | "anime" | "dubbed" | "donghua" | "manga";
type UnifiedSection = "anime" | "dubbed" | "donghua" | "manga";
interface UnifiedItem {
  key: string;
  section: UnifiedSection;
  badge: string;
  title: string;
  titleAr?: string;
  year?: string;
  poster?: string;
  score?: number;
  route: { pathname: string; params: Record<string, string> };
}
/* Each tab carries a small representative poster inside its capsule,
   like the browse genre chips (مغامرة/أكشن/كوميديا). Poster URLs are
   stable and loaded with force-cache, so the device caches them once
   and never re-requests them from the server. */
const UNIFIED_TABS: { key: UnifiedTab; label: string; poster: string; color: string; fg: string }[] = [
  { key: "all", label: "الكل", color: "#F4F5F8", fg: "#0B0C10",
    poster: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx21-ELSYx3yMPcKM.jpg" },
  { key: "anime", label: "الأنمي", color: "#0284c7", fg: "#ffffff",
    poster: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx16498-buvcRTBx4NSm.jpg" },
  { key: "dubbed", label: "المدبلج", color: "#16a34a", fg: "#ffffff",
    poster: "https://anime-nova.top/api/dubbed/animezid/poster?url=https%3A%2F%2Fanimezid.org%2Fuploads%2Fthumbs%2Fseries-fe11028882d84e39.jpg%3Fv%3D1796656611" },
  { key: "donghua", label: "الدونغهوا", color: "#dc2626", fg: "#ffffff",
    poster: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx126403-BfVSRzWUtVFW.png" },
  { key: "manga", label: "المانجا والمانهوا", color: "#e5e7eb", fg: "#1a1a1a",
    poster: "https://cdn.myanimelist.net/images/manga/2/253146l.jpg" },
];
const SECTION_LABELS: Record<UnifiedSection, string> = {
  anime: "الأنمي المترجم",
  dubbed: "المدبلج",
  donghua: "الدونغهوا",
  manga: "المانجا والمانهوا",
};
/* Capsule badge per section: agreed colors, no purple. Dark text only on
   light capsules (yellow/white/light gray) where white is unreadable. */
const BADGE_STYLES: Record<string, { label: string; bg: string; fg: string }> = {
  subbed:    { label: "مترجم",    bg: "rgba(14,165,233,0.92)",  fg: "#ffffff" },
  donghua:   { label: "دونغهوا",  bg: "rgba(220,38,38,0.92)",   fg: "#ffffff" },
  dubbed:    { label: "مدبلج",    bg: "rgba(22,163,74,0.92)",   fg: "#ffffff" },
  cartoon:   { label: "كرتون",    bg: "rgba(249,115,22,0.92)",  fg: "#ffffff" },
  spacetoon: { label: "سبيستون",  bg: "rgba(250,204,21,0.95)",  fg: "#1a1a1a" },
  animation: { label: "أنيميشن",  bg: "rgba(236,72,153,0.92)",  fg: "#ffffff" },
  manga:     { label: "مانجا",    bg: "rgba(255,255,255,0.95)", fg: "#1a1a1a" },
  manhwa:    { label: "مانهوا",   bg: "rgba(209,213,219,0.95)", fg: "#1a1a1a" },
};
const EMPTY_GROUPS: Record<UnifiedSection, UnifiedItem[]> = {
  anime: [], dubbed: [], donghua: [], manga: [],
};
/* Short client cache for repeated identical queries. */
const unifiedResultCache = new Map<string, { ts: number; items: UnifiedItem[] }>();
const UNIFIED_CACHE_TTL = 5 * 60 * 1000;

/* ── Filter options ── */
const FORMAT_OPTIONS = [
  { label: "الكل", value: "" }, { label: "مسلسل", value: "TV" },
  { label: "فيلم", value: "MOVIE" }, { label: "OVA", value: "OVA" },
  { label: "ONA", value: "ONA" }, { label: "خاص", value: "SPECIAL" },
];
const STATUS_OPTIONS = [
  { label: "الكل", value: "" }, { label: "يُبث حالياً", value: "RELEASING" },
  { label: "مكتملة", value: "FINISHED" }, { label: "قريباً", value: "NOT_YET_RELEASED" },
];
const SEASON_OPTIONS = [
  { label: "الكل", value: "", emoji: "🌟" }, { label: "شتاء", value: "WINTER", emoji: "❄️" },
  { label: "ربيع", value: "SPRING", emoji: "🌸" }, { label: "صيف", value: "SUMMER", emoji: "☀️" },
  { label: "خريف", value: "FALL", emoji: "🍂" },
];
const SORT_OPTIONS = [
  { label: "الأكثر شعبية", value: "POPULARITY_DESC" },
  { label: "الأعلى تقييماً", value: "SCORE_DESC" },
  { label: "بواسطة الاسم", value: "TITLE_ROMAJI" },
  { label: "الأحدث", value: "START_DATE_DESC" },
];
const YEAR_OPTIONS = ["الكل", ...Array.from(
  { length: new Date().getFullYear() - 1990 + 1 },
  (_, index) => String(new Date().getFullYear() - index),
)];
const GENRES = [
  "Action","Adventure","Comedy","Drama","Fantasy","Horror","Mystery","Romance",
  "Sci-Fi","Slice of Life","Sports","Supernatural","Thriller","Mecha","Music",
  "Psychological","School","Isekai",
];
const GENRES_AR: Record<string,string> = {
  "Action":"أكشن","Adventure":"مغامرة","Comedy":"كوميدي","Drama":"دراما",
  "Fantasy":"خيال","Horror":"رعب","Mystery":"غموض","Romance":"رومانسي",
  "Sci-Fi":"خيال علمي","Slice of Life":"حياة يومية","Sports":"رياضة",
  "Supernatural":"خوارق","Thriller":"إثارة","Mecha":"ميكا","Music":"موسيقى",
  "Psychological":"نفسي","School":"مدرسي","Isekai":"إيسيكاي",
};
const GENRE_FILTER_OPTIONS: AnimeFilterOption[] = [
  { label: "الكل", value: "" },
  ...GENRES.map((value) => ({ label: GENRES_AR[value] || value, value })),
];
const FORMAT_AR: Record<string,string> = {
  TV:"مسلسل",MOVIE:"فيلم",OVA:"OVA",ONA:"ONA",SPECIAL:"خاص",MUSIC:"موسيقى",
};
const BLOCKED_GENRES = new Set<string>(["Hentai"]);

/* ── Arabic transliteration ── */
const AR_TO_EN: Record<string,string> = {
  "ناروتو":"Naruto","هانتر":"Hunter x Hunter","هنتر":"Hunter x Hunter",
  "ون بيس":"One Piece","ون بيسي":"One Piece",
  "دراغون بول":"Dragon Ball","دراجون بول":"Dragon Ball",
  "ديمون سلاير":"Demon Slayer","كيميتسو":"Kimetsu",
  "هجوم العمالقة":"Shingeki no Kyojin","بوكو نو هيرو":"Boku no Hero",
  "بلاتش":"Bleach","بليتش":"Bleach","هانتر إكس هانتر":"Hunter x Hunter",
  "فيري تيل":"Fairy Tail","الكيميائي":"Fullmetal Alchemist",
  "سوورد ارت":"Sword Art Online","توكيو غول":"Tokyo Ghoul",
  "ريزيرو":"Re:Zero","تيتان":"Titan","ابطال":"Hero Academia",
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
  if (!/[\u0600-\u06FF]/.test(trimmed)) return trimmed;

  const normalized = normalizeArabicSearch(trimmed);
  const exact = Object.entries(AR_TO_EN)
    .find(([ar]) => normalizeArabicSearch(ar) === normalized);
  if (exact) return exact[1];

  const phrase = Object.entries(AR_TO_EN)
    .filter(([ar]) => normalized.includes(normalizeArabicSearch(ar)))
    .sort((a, b) => b[0].length - a[0].length)[0];
  if (phrase) return trimmed.replace(phrase[0], phrase[1]);

  try {
    const response = await fetch(
      `${SEARCH_API_BASE}/api/anime/translate?text=${encodeURIComponent(trimmed)}&from=ar&to=en&kind=search`,
    );
    if (response.ok) {
      const data = await response.json();
      const translated = String(data?.translated || "").trim();
      if (translated && translated !== trimmed && !/[\u0600-\u06FF]/.test(translated)) {
        return translated;
      }
    }
  } catch {
    // AniList still receives the original Arabic query as the final fallback.
  }
  return trimmed;
}

function buildSearchQuery(sort: string, format: string, status: string, genre: string, season: string, year: string) {
  const sortArr = sort ? `[SEARCH_MATCH, ${sort}]` : "[SEARCH_MATCH, POPULARITY_DESC]";
  return `query ($search: String, $page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    media(search: $search, type: ANIME, isAdult: false, genre_not_in: ["Hentai"], sort: ${sortArr}${format ? `, format: ${format}` : ""}${status ? `, status: ${status}` : ""}${genre ? `, genre: "${genre}"` : ""}${season ? `, season: ${season}` : ""}${year ? `, startDate_greater: "${Number(year) - 1}-12-31", startDate_lesser: "${Number(year) + 1}-01-01"` : ""}) {
      id title { romaji english native } coverImage { large extraLarge } averageScore episodes format status startDate { year } genres
    }
  }
}`;
}

function buildArabicIdQuery(ids: number[], sort: string, format: string, status: string, genre: string, season: string, year: string) {
  return buildSearchQuery(sort, format, status, genre, season, year)
    .replace("query ($search: String, $page: Int, $perPage: Int) {", "query ($page: Int, $perPage: Int) {")
    .replace(
      "media(search: $search, type: ANIME,",
      `media(id_in: [${ids.join(",")}], type: ANIME,`,
    );
}

async function findArabicTitleIds(query: string, signal: AbortSignal): Promise<number[]> {
  if (!/[\u0600-\u06FF]/.test(query)) return [];
  try {
    const response = await fetch(
      `${API_BASE}/anime/title-ar/search?q=${encodeURIComponent(query)}`,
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

function buildBrowseQuery(sort: string, format: string, status: string, genre: string, season: string, year: string) {
  return `query ($page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    media(type: ANIME, isAdult: false, genre_not_in: ["Hentai"], sort: [${sort || "POPULARITY_DESC"}]${format ? `, format: ${format}` : ""}${status ? `, status: ${status}` : ""}${genre ? `, genre: "${genre}"` : ""}${season ? `, season: ${season}` : ""}${year ? `, startDate_greater: "${Number(year) - 1}-12-31", startDate_lesser: "${Number(year) + 1}-01-01"` : ""}) {
      id title { romaji english native } coverImage { large extraLarge } averageScore episodes format status startDate { year } genres
    }
  }
}`;
}

function filterSafe(list: AnimeResult[]): AnimeResult[] {
  const seen = new Set<number>();
  return list.filter((anime) => {
    if (!anime?.id || seen.has(anime.id)) return false;
    seen.add(anime.id);
    if ((anime.genres || []).some(g => BLOCKED_GENRES.has(g))) return false;

    /* Web search accepts AniList fallback records that have only an
       English/native title or extraLarge artwork. Normalize those records
       before rendering instead of dropping them on mobile. */
    const title = anime.title?.romaji || anime.title?.english || anime.title?.native;
    const cover = anime.coverImage?.large || anime.coverImage?.extraLarge;
    if (!title || !cover) return false;
    if (!anime.title?.romaji) anime.title = { ...anime.title, romaji: title };
    if (!anime.coverImage?.large) anime.coverImage = { ...anime.coverImage, large: cover };
    return true;
  });
}

/* ── Anime Card ── */
const AnimeCard = React.memo(function AnimeCard({
  anime,
  onPressAnime,
  columns,
  s,
  tvMode,
  tvGridFocusProps,
}: {
  anime: AnimeResult;
  onPressAnime: (anime: AnimeResult) => void;
  columns: number;
  s: ReturnType<typeof createSearchStyles>;
  tvMode: boolean;
  tvGridFocusProps?: TvGridFocusProps;
}) {
  const coverUri = upgradePosterUrl(anime.coverImage?.large || anime.coverImage?.extraLarge || "", { tvMode });
  return (
    <Pressable
      ref={tvGridFocusProps?.ref}
      onLayout={tvGridFocusProps?.onLayout}
      nextFocusRight={tvGridFocusProps?.nextFocusRight}
      nextFocusLeft={tvGridFocusProps?.nextFocusLeft}
      nextFocusUp={tvGridFocusProps?.nextFocusUp}
      nextFocusDown={tvGridFocusProps?.nextFocusDown}
      onPress={() => onPressAnime(anime)}
      focusable={tvMode}
      nativeFocusOnly
      style={({ focused }) => [s.card, { flex: 1 / columns }, tvMode && tvFocusStyle(focused)]}
    >
      <View style={s.cardImgWrap}>
        {coverUri ? (
          <Image
            source={{ uri: coverUri, cache: "force-cache" } as any}
            style={s.cardImg}
            resizeMethod={getPosterResizeMethod(tvMode)}
            fadeDuration={tvMode ? 0 : 100}
          />
        ) : (
          <View style={[s.cardImg, s.noImg]} />
        )}
        {anime.averageScore ? (
          <View style={s.scoreBadge}>
            <Ionicons name="star" size={8} color="#D4AF37" />
            <Text style={s.scoreText}>{(anime.averageScore / 10).toFixed(1)}</Text>
          </View>
        ) : null}
        <View style={[s.sectionBadge, { backgroundColor: BADGE_STYLES.subbed.bg }]}>
          <Text style={[s.sectionBadgeText, { color: BADGE_STYLES.subbed.fg }]}>مترجم</Text>
        </View>
        {(() => {
          const arTitle = anime.title_ar || getKnownArabicAnimeTitle(anime.id, anime.title?.english, anime.title?.romaji);
          const h = formatMediaTitleHierarchy({
            english: anime.title?.english,
            romaji: anime.title?.romaji,
            native: anime.title?.native,
            arabic: arTitle,
          });
          return (
            <View style={s.cardBottom}>
              <Text
                style={[s.cardTitle, { writingDirection: "ltr", textAlign: "left", color: "#fff" }]}
                numberOfLines={2}
              >
                {h.primary}
              </Text>
              {h.arabic ? (
                <Text
                  numberOfLines={1}
                  style={[s.cardTitleAr, { color: "rgba(255,255,255,0.88)", fontSize: tvMode ? 11.5 : 9.5, lineHeight: tvMode ? 16 : 13 }]}
                >
                  {h.arabic}
                </Text>
              ) : null}
              {h.original ? (
                <Text
                  numberOfLines={1}
                  style={[s.cardTitle, { writingDirection: "ltr", textAlign: "left", color: "rgba(255,255,255,0.65)", fontSize: tvMode ? 10 : 8, lineHeight: tvMode ? 14 : 11 }]}
                >
                  {h.original}
                </Text>
              ) : null}
            </View>
          );
        })()}
      </View>
    </Pressable>
  );
});


const UnifiedCard = React.memo(function UnifiedCard({
  item, onPressItem, s, tvMode, railWidth, tvGridFocusProps,
}: {
  item: UnifiedItem;
  onPressItem: (item: UnifiedItem) => void;
  s: ReturnType<typeof createSearchStyles>;
  tvMode: boolean;
  railWidth?: number;
  tvGridFocusProps?: TvGridFocusProps;
}) {
  const badge = BADGE_STYLES[item.badge] || BADGE_STYLES.subbed;
  const coverUri = item.poster
    ? upgradePosterUrl(item.poster, { tvMode })
    : "";
  const showAr = item.titleAr && item.titleAr !== item.title;
  return (
    <Pressable
      ref={tvGridFocusProps?.ref}
      onLayout={tvGridFocusProps?.onLayout}
      nextFocusRight={tvGridFocusProps?.nextFocusRight}
      nextFocusLeft={tvGridFocusProps?.nextFocusLeft}
      nextFocusUp={tvGridFocusProps?.nextFocusUp}
      nextFocusDown={tvGridFocusProps?.nextFocusDown}
      onPress={() => onPressItem(item)}
      focusable={tvMode}
      nativeFocusOnly
      style={({ focused }) => [
        s.card,
        railWidth ? { width: railWidth, flex: undefined } : null,
        tvMode && tvFocusStyle(focused),
      ]}
    >
      <View style={s.cardImgWrap}>
        {coverUri ? (
          <Image
            source={{ uri: coverUri, cache: "force-cache" } as any}
            style={s.cardImg}
            resizeMethod={getPosterResizeMethod(tvMode)}
            fadeDuration={tvMode ? 0 : 100}
          />
        ) : (
          <View style={[s.cardImg, s.noImg]} />
        )}
        <View style={[s.sectionBadge, tvMode && s.sectionBadgeTv, { backgroundColor: badge.bg }]}>
          <Text style={[s.sectionBadgeText, tvMode && s.sectionBadgeTextTv, { color: badge.fg }]}>
            {badge.label}
          </Text>
        </View>
        {item.score ? (
          <View style={s.scoreBadge}>
            <Ionicons name="star" size={8} color="#D4AF37" />
            <Text style={s.scoreText}>{item.score.toFixed(1)}</Text>
          </View>
        ) : null}
        <View style={s.cardBottom}>
          <Text style={[s.cardTitle, { color: "#fff" }]} numberOfLines={2}>
            {item.title}
          </Text>
          {showAr ? (
            <Text numberOfLines={1} style={[s.cardTitleAr, { color: "rgba(255,255,255,0.88)" }]}>
              {item.titleAr}
            </Text>
          ) : null}
          {item.year ? (
            <Text numberOfLines={1} style={[s.cardTitle, { color: "rgba(255,255,255,0.65)", fontSize: tvMode ? 10 : 8 }]}>
              {item.year}
            </Text>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
});

export default function SearchScreen() {
  const { colors, s, sm } = useSearchTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const router = useRouter();
  const handlePressSearchAnime = useCallback((item: AnimeResult) => {
    router.push(
      `/anime/${item.id}?title=${encodeURIComponent(item.title?.romaji || "")}&english=${encodeURIComponent(item.title?.english || "")}${item.idSource ? `&src=${encodeURIComponent(item.idSource)}` : ""}`
    );
  }, [router]);
  const { q: routeQuery } = useLocalSearchParams<{ q?: string | string[] }>();
  const initialQuery = typeof routeQuery === "string" ? routeQuery : "";
  const topPad = Platform.OS === "web" ? 0 : insets.top;
  // Four TV columns remain readable while avoiding an oversized decode batch
  // on lower-powered Android TV hardware.
  const { tv: tvMode } = useTvMetrics();
  const gridColumns = getGridColumnCount(width, height);
  const unifiedGridFocus = useTvGridFocus(tvMode);
  const resultsGridFocus = useTvGridFocus(tvMode);
  const gridWidth = Math.min(Math.max(width - 24, 0), tvMode ? 1100 : 900);
  // Fixed card width for the unified-search horizontal shelves; also feeds
  // their getItemLayout (ListMetricsAggregator FATAL guard, see index.tsx).
  const unifiedShelfCardWidth = tvMode ? 150 : 108;

  const [query, setQuery]         = useState(initialQuery);
  const [results, setResults]     = useState<AnimeResult[]>([]);
  const [loading, setLoading]     = useState(false);
  const [sort, setSort]           = useState("POPULARITY_DESC");
  const [format, setFormat]       = useState("");
  const [status, setStatus]       = useState("");
  const [genre, setGenre]         = useState("");
  const [season, setSeason]       = useState("");
  const [year, setYear]           = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [showGenres, setShowGenres]   = useState(false);
  const [history, setHistory]     = useState<string[]>([]);
  const [tab, setTab]             = useState<UnifiedTab>("all");
  const [groups, setGroups]       = useState<Record<UnifiedSection, UnifiedItem[]>>(EMPTY_GROUPS);
  const [groupsLoading, setGroupsLoading] = useState(false);
  const [groupsSearched, setGroupsSearched] = useState(false);
  const [groupsDegraded, setGroupsDegraded] = useState(false);
  const [searchRetryTick, setSearchRetryTick] = useState(0);

  /* ── trace.moe state ── */
  const [showTrace,    setShowTrace]    = useState(false);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceResults, setTraceResults] = useState<TraceResult[]>([]);
  const [traceError,   setTraceError]   = useState("");
  const [traceUrl,     setTraceUrl]     = useState("");

  const inputRef = useRef<TextInput>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeFilterCount = [format, status, genre, season, year].filter(Boolean).length;

  useEffect(() => {
    AsyncStorage.getItem("searchHistory")
      .then(v => { if (v) setHistory(JSON.parse(v)); });
  }, []);

  const prevInitialQueryRef = useRef(initialQuery);
  useEffect(() => {
    if (prevInitialQueryRef.current !== initialQuery) {
      prevInitialQueryRef.current = initialQuery;
      setQuery(initialQuery);
    }
  }, [initialQuery]);

  const searchAbortRef = useRef<AbortController | null>(null);

  const doSearch = useCallback(async (
    q: string, so: string, fo: string, st: string, ge: string, se: string, ye: string,
    signal: AbortSignal
  ) => {
    setLoading(true);
    try {
      let body: object;
      if (q.trim()) {
        const arabicIds = await findArabicTitleIds(q, signal);
        if (arabicIds.length) {
          body = { query: buildArabicIdQuery(arabicIds, so, fo, st, ge, se, ye), variables: { page: 1, perPage: 30 } };
        } else {
          const term = await translateQuery(q);
          body = { query: buildSearchQuery(so, fo, st, ge, se, ye), variables: { search: term, page: 1, perPage: 30 } };
        }
      } else {
        body = { query: buildBrowseQuery(so, fo, st, ge, se, ye), variables: { page: 1, perPage: 30 } };
      }
      const res = await fetch(`${SEARCH_API_BASE}/api/anilist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
      if (signal.aborted) return;
      const json = await res.json();
      if (!res.ok || (Array.isArray(json?.errors) && json.errors.length > 0)) {
        throw new Error(json?.error || json?.errors?.[0]?.message || `Search failed (${res.status})`);
      }
      const found = filterSafe(json.data?.Page?.media || []);
      if (!signal.aborted) {
        setResults(found);
        if (q.trim() && found.length > 0) {
          setHistory(prev => {
            const updated = [q.trim(), ...prev.filter(h => h !== q.trim())].slice(0, 8);
            AsyncStorage.setItem("searchHistory", JSON.stringify(updated));
            return updated;
          });
        }
      }
    } catch (e: any) {
      if (e?.name === "AbortError") return;
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    searchAbortRef.current?.abort();
    const hasFilters = format || status || genre || season || year;
    /* Unified mode owns text search; the legacy AniList path only serves
       anime-tab filtering/browsing. */
    if (query.trim().length >= 2 && !(tab === "anime" && hasFilters)) {
      setResults([]);
      setLoading(false);
      return;
    }
    if (tab !== "anime" && tab !== "all") {
      setResults([]);
      setLoading(false);
      return;
    }
    if (!query.trim() && !hasFilters) { setResults([]); setLoading(false); return; }
    const ctrl = new AbortController();
    searchAbortRef.current = ctrl;
    timer.current = setTimeout(() => {
      doSearch(query, sort, format, status, genre, season, year, ctrl.signal);
    }, query.trim() ? 400 : 100);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      ctrl.abort();
    };
  }, [query, sort, format, status, genre, season, year, tab]);

  function clearFilters() {
    setSort("POPULARITY_DESC");
    setFormat("");
    setStatus("");
    setGenre("");
    setSeason("");
    setYear("");
  }
  const activeSeason = SEASON_OPTIONS.find(opt => opt.value === season);
  const showEmpty = !query && !format && !status && !genre && !season && !year;


  const handlePressUnified = useCallback((item: UnifiedItem) => {
    router.push({ pathname: item.route.pathname as any, params: item.route.params });
  }, [router]);

  const visibleTabs = tvMode
    ? UNIFIED_TABS.filter((t) => t.key !== "manga")
    : UNIFIED_TABS;
  const activeFilterCountForUnified = [format, status, genre, season, year].filter(Boolean).length;
  const unifiedMode =
    query.trim().length >= 2 && !(tab === "anime" && activeFilterCountForUnified > 0);
  const unifiedTotal =
    groups.anime.length + groups.dubbed.length + groups.donghua.length + groups.manga.length;

  /* Unified search: in "all" each section is fetched in parallel and
     rendered as soon as it arrives, so slow manga never blocks dubbed. */
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2 || (tab === "anime" && activeFilterCountForUnified > 0)) {
      setGroups(EMPTY_GROUPS);
      setGroupsLoading(false);
      setGroupsSearched(false);
      setGroupsDegraded(false);
      return;
    }
    const ctrl = new AbortController();
    const sections: UnifiedSection[] =
      tab === "all"
        ? (tvMode ? ["anime", "dubbed", "donghua"] : ["anime", "dubbed", "donghua", "manga"])
        : [tab as UnifiedSection];
    const timerId = setTimeout(() => {
      setGroupsLoading(true);
      setGroupsSearched(true);
      setGroupsDegraded(false);
      let pending = sections.length;
      let foundAny = false;
      const finishSection = () => {
        pending -= 1;
        if (pending === 0 && !ctrl.signal.aborted) {
          setGroupsLoading(false);
          if (foundAny) {
            setHistory(prev => {
              const updated = [q, ...prev.filter(h => h !== q)].slice(0, 8);
              AsyncStorage.setItem("searchHistory", JSON.stringify(updated));
              return updated;
            });
          }
        }
      };
      sections.forEach(async (section) => {
        const cacheKey = `${section}:${q.toLowerCase()}`;
        const hit = unifiedResultCache.get(cacheKey);
        if (hit && hit.items.length > 0 && Date.now() - hit.ts < UNIFIED_CACHE_TTL) {
          foundAny = true;
          if (!ctrl.signal.aborted) {
            setGroups(prev => ({ ...prev, [section]: hit.items }));
          }
          finishSection();
          return;
        }
        if (hit) unifiedResultCache.delete(cacheKey);
        try {
          const res = await fetch(
            `${API_BASE}/search/unified?tab=${section}&q=${encodeURIComponent(q)}`,
            { signal: ctrl.signal },
          );
          const data = res.ok ? await res.json().catch(() => null) : null;
          const degraded = isDegradedUnifiedSearch({ ok: res.ok && Boolean(data), degraded: data?.degraded });
          const items: UnifiedItem[] = Array.isArray(data?.groups?.[section])
            ? data.groups[section]
            : [];
          if (degraded && !ctrl.signal.aborted) setGroupsDegraded(true);
          if (items.length > 0 && !degraded) foundAny = true;
          if (shouldCacheUnifiedSearch({ ok: res.ok, degraded, items })) {
            unifiedResultCache.set(cacheKey, { ts: Date.now(), items });
            if (unifiedResultCache.size > 60) {
              const oldest = unifiedResultCache.keys().next().value;
              if (oldest) unifiedResultCache.delete(oldest);
            }
          } else {
            unifiedResultCache.delete(cacheKey);
          }
          /* Prefetch visible posters into the on-device image cache. */
          items.slice(0, 12).forEach((item) => {
            if (item.poster) Image.prefetch(item.poster).catch(() => {});
          });
          if (!ctrl.signal.aborted) {
            setGroups(prev => ({ ...prev, [section]: items }));
          }
        } catch {
          /* Offline/degraded: keep arrived sections, offer retry, cache nothing. */
          if (!ctrl.signal.aborted) setGroupsDegraded(true);
        } finally {
          finishSection();
        }
      });
    }, 400);
    return () => {
      clearTimeout(timerId);
      ctrl.abort();
    };
  }, [query, tab, tvMode, activeFilterCountForUnified, searchRetryTick]);


  /* ── trace.moe handlers ── */
  async function runTraceSearch(imageUri: string, mimeType?: string, base64Data?: string | null) {
    setTraceLoading(true);
    setTraceResults([]);
    setTraceError("");
    try {
      const isUrl = imageUri.startsWith("http");
      let resp: Response;
      if (isUrl) {
        resp = await fetch(`${API_BASE}/anime/trace-search?url=${encodeURIComponent(imageUri)}`);
      } else if (base64Data) {
        // Send as JSON with base64 — avoids multipart issues on mobile
        resp = await fetch(`${API_BASE}/anime/trace-search`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ image: base64Data, mimeType: mimeType || "image/jpeg" }),
        });
      } else {
        const fd = new FormData();
        fd.append("image", { uri: imageUri, name: "image.jpg", type: mimeType || "image/jpeg" } as any);
        resp = await fetch(`${API_BASE}/anime/trace-search`, { method: "POST", body: fd });
      }
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({})) as { error?: string };
        setTraceError(err.error || `خطأ ${resp.status}`);
        return;
      }
      const data = await resp.json() as { results: TraceResult[] };
      if (!data.results?.length) {
        setTraceError("لم يُعثر على نتائج. جرّب صورة أوضح من مشهد الأنمي.");
      } else {
        setTraceResults(data.results);
      }
    } catch (e: any) {
      setTraceError("تعذّر الاتصال. تحقق من اتصالك بالإنترنت.");
    } finally {
      setTraceLoading(false);
    }
  }

  async function pickImageForTrace() {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert("إذن مطلوب", "يرجى السماح بالوصول إلى الصور.");
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"] as any,
      quality: 0.7,
      base64: true,
    });
    if (!result.canceled && result.assets[0]) {
      const asset = result.assets[0];
      setShowTrace(true);
      setTraceResults([]);
      setTraceError("");
      setTraceUrl("");
      runTraceSearch(asset.uri, asset.mimeType || "image/jpeg", asset.base64);
    }
  }

  function openTrace() {
    setShowTrace(true);
    setTraceResults([]);
    setTraceError("");
    setTraceUrl("");
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <View style={[s.container, { paddingTop: topPad }]}>

        {/* ── Sticky header (Unified across Phone, iPad & TV) ── */}
        <View style={[s.header, tvMode && width >= 700 && s.tvHeader]}>
          <View style={s.mobileHeaderTop}>
            <View style={s.mobileTitleGroup}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="رجوع"
                focusable={tvMode}
                onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)/browse" as any)}
                style={s.mobileBackButton}
              >
                <Ionicons name="chevron-forward" size={21} color={colors.textPrimary} />
              </Pressable>
              <Text style={s.mobileTitle}>البحث</Text>
            </View>
            <View style={s.mobileModeSwitch}>
              <Pressable
                focusable={tvMode}
                onPress={() => router.push("/(tabs)/browse" as any)}
                style={s.mobileModeButton}
              >
                <Ionicons name="compass-outline" size={14} color={colors.textMuted} />
                <Text style={s.mobileModeText}>تصفح</Text>
              </Pressable>
              <Pressable focusable={tvMode} style={[s.mobileModeButton, s.mobileModeButtonActive]}>
                <Ionicons name="search" size={14} color="#ffffff" />
                <Text style={[s.mobileModeText, s.mobileModeTextActive]}>بحث</Text>
              </Pressable>
            </View>
          </View>

          <View style={s.mobileSearchBar}>
            {(tab === "all" || tab === "anime") && (
            <Pressable
              accessibilityLabel="فتح فلاتر البحث"
              focusable={tvMode}
              onPress={() => setShowFilters(true)}
              style={[s.mobileFilterButton, activeFilterCount > 0 && s.mobileFilterButtonActive]}
            >
              <Ionicons
                name="options-outline"
                size={17}
                color={activeFilterCount > 0 ? colors.buttonText : colors.textSecondary}
              />
              {activeFilterCount > 0 && (
                <View style={s.mobileFilterCount}>
                  <Text style={s.mobileFilterCountText}>{activeFilterCount}</Text>
                </View>
              )}
            </Pressable>
            )}
            <TextInput
              ref={inputRef}
              value={query}
              onChangeText={setQuery}
              placeholder="ابحث عن أي عمل بالعربية أو الإنجليزية"
              placeholderTextColor={colors.textMuted}
              selectionColor={colors.accent}
              underlineColorAndroid="transparent"
              multiline={false}
              numberOfLines={1}
              returnKeyType="search"
              style={s.mobileSearchInput}
              focusable
            />
            <View
              style={{ width: 22, alignItems: "center", justifyContent: "center", opacity: query ? 1 : 0 }}
              pointerEvents={query ? "auto" : "none"}
            >
              <Pressable
                focusable={tvMode && Boolean(query)}
                onPress={() => { setQuery(""); inputRef.current?.focus(); }}
              >
                <Ionicons name="close-circle" size={17} color={colors.textMuted} />
              </Pressable>
            </View>
            <Ionicons name="search" size={19} color={colors.accent} />
          </View>
        </View>

        {/* ── Unified section tabs (above recent searches) ── */}
        <View style={s.unifiedTabsRow}>
          {visibleTabs.map((t) => {
            const active = tab === t.key;
            return (
              <Pressable
                key={t.key}
                focusable={tvMode}
                nativeFocusOnly
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => setTab(t.key)}
                style={({ focused }) => [
                  s.unifiedTab,
                  tvMode && s.unifiedTabTv,
                  { backgroundColor: t.color, borderColor: active ? "#ffffff" : "transparent", opacity: active ? 1 : 0.55 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Text style={[s.unifiedTabText, tvMode && s.unifiedTabTextTv, { color: t.fg }]}>
                  {t.label}
                </Text>
                <View style={[s.unifiedTabPosterWrap, tvMode && s.unifiedTabPosterWrapTv]}>
                  <Image
                    source={{ uri: t.poster, cache: "force-cache" } as any}
                    style={s.unifiedTabPoster}
                    resizeMode="cover"
                    resizeMethod={getPosterResizeMethod(tvMode)}
                    fadeDuration={0}
                  />
                </View>
              </Pressable>
            );
          })}
          <Pressable
            focusable={tvMode}
            nativeFocusOnly
            accessibilityRole="button"
            accessibilityLabel="البحث في الشخصيات"
            onPress={() =>
              router.push({
                pathname: "/characters" as any,
                params: query.trim() ? { q: query.trim() } : {},
              })
            }
            style={({ focused }) => [
              s.unifiedTab,
              tvMode && s.unifiedTabTv,
              { backgroundColor: "#e11d48", borderColor: "rgba(253,164,175,0.45)", opacity: 0.96 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Text style={[s.unifiedTabText, tvMode && s.unifiedTabTextTv, { color: "#ffffff" }]}>
              الشخصيات
            </Text>
            <View
              style={[
                s.unifiedTabPosterWrap,
                tvMode && s.unifiedTabPosterWrapTv,
                { backgroundColor: "rgba(255,255,255,0.18)", alignItems: "center", justifyContent: "center" },
              ]}
            >
              <Ionicons name="people" size={tvMode ? 15 : 13} color="#ffffff" />
            </View>
          </Pressable>
        </View>


        {/* ── Loading ── */}
        {(loading || (unifiedMode && groupsLoading && unifiedTotal === 0)) && (
          <View style={s.loadingWrap}>
            <ActivityIndicator color={colors.accent} size="large" />
          </View>
        )}

        {/* ── Search history (idle state) ── */}
        {!loading && !unifiedMode && showEmpty && (
          <ScrollView focusable={false} contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 40 }}>
            {history.length > 0 && (
              <View style={{ marginBottom: 20 }}>
                <View style={s.historyHeader}>
                  <Text style={s.historyTitle}>البحث الأخير</Text>
                  <Pressable onPress={() => { setHistory([]); AsyncStorage.removeItem("searchHistory"); }}>
                    <Text style={s.historyClear}>مسح الكل</Text>
                  </Pressable>
                </View>
                <View style={s.historyChips}>
                  {history.map((h, i) => (
                    <Pressable key={i} onPress={() => setQuery(h)} focusable={tvMode} nativeFocusOnly
                      style={({ focused }) => [s.historyChip, tvMode && tvFocusStyle(focused)]}>
                      <Ionicons name="time" size={12} color={colors.textMuted} />
                      <Text style={s.historyChipText}>{h}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            )}
            <View style={s.idleWrap}>
              <View style={s.idleIcon}>
                <Ionicons name="search" size={28} color={colors.accent} />
              </View>
              <Text style={s.idleText}>ابحث عن عملك المفضل</Text>
              <Text style={s.idleSub}>أنمي ومدبلج ودونغهوا ومانجا في مكان واحد</Text>
            </View>
          </ScrollView>
        )}

        {unifiedMode && groupsDegraded && !groupsLoading && unifiedTotal > 0 && (
          <View style={{ flexDirection: ROW_RTL, alignItems: "center", justifyContent: "center", gap: 10, paddingHorizontal: 16, paddingTop: 10 }}>
            <Text style={{ color: colors.textMuted, fontSize: 12, fontFamily: "Cairo_600SemiBold" }}>
              بعض الأقسام لم ترد، النتائج قد تكون ناقصة
            </Text>
            <Pressable
              onPress={() => setSearchRetryTick((tick) => tick + 1)}
              focusable={tvMode}
              nativeFocusOnly
              accessibilityLabel="إعادة البحث"
              style={({ focused }) => [s.emptyBtn, tvMode && tvFocusStyle(focused)]}
            >
              <Text style={s.emptyBtnText}>إعادة المحاولة</Text>
            </Pressable>
          </View>
        )}

        {/* ── Unified results ── */}
        {unifiedMode && unifiedTotal > 0 && tab === "all" && (
          <ScrollView
            focusable={false}
            contentContainerStyle={{ paddingTop: 12, paddingBottom: 100 }}
            showsVerticalScrollIndicator={false}
          >
            {(["anime", "dubbed", "donghua", "manga"] as UnifiedSection[])
              .filter((section) => groups[section].length > 0)
              .map((section) => (
                <View key={section} style={{ marginBottom: 18 }}>
                  <View style={s.unifiedGroupHeader}>
                    <Text style={s.unifiedGroupTitle}>{SECTION_LABELS[section]}</Text>
                    <Pressable
                      focusable={tvMode}
                      nativeFocusOnly
                      onPress={() => setTab(section)}
                      style={({ focused }) => [s.unifiedViewAll, tvMode && tvFocusStyle(focused)]}
                    >
                      <Text style={s.unifiedViewAllText}>عرض الكل</Text>
                    </Pressable>
                  </View>
                  <FlatList
                    horizontal
                    data={groups[section].slice(0, 12)}
                    keyExtractor={(item) => item.key}
                    showsHorizontalScrollIndicator={false}
                    getItemLayout={(_, index) => ({
                      length: unifiedShelfCardWidth + 10,
                      offset: 14 + (unifiedShelfCardWidth + 10) * index,
                      index,
                    })}
                    contentContainerStyle={{ paddingHorizontal: 14, gap: 10 }}
                    initialNumToRender={6}
                    maxToRenderPerBatch={4}
                    windowSize={5}
                    renderItem={({ item }) => (
                      <UnifiedCard
                        item={item}
                        s={s}
                        tvMode={tvMode}
                        railWidth={unifiedShelfCardWidth}
                        onPressItem={handlePressUnified}
                      />
                    )}
                  />
                </View>
              ))}
            {groupsLoading ? (
              <ActivityIndicator color={colors.accent} style={{ marginVertical: 12 }} />
            ) : null}
          </ScrollView>
        )}
        {unifiedMode && tab !== "all" && groups[tab as UnifiedSection].length > 0 && (
          <FlatList
            data={groups[tab as UnifiedSection]}
            style={{ width: gridWidth, alignSelf: "center" }}
            key={`unified-grid-${tab}-${gridColumns}`}
            keyExtractor={(item) => item.key}
            numColumns={gridColumns}
            columnWrapperStyle={{ gap: 10, marginBottom: 10 }}
            contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 100 }}
            showsVerticalScrollIndicator={false}
            initialNumToRender={9}
            maxToRenderPerBatch={6}
            updateCellsBatchingPeriod={50}
            windowSize={5}
            removeClippedSubviews={false}
            ListHeaderComponent={
              <View style={s.resultsHeader}>
                <Text style={s.resultsCount}>
                  {SECTION_LABELS[tab as UnifiedSection]} ({groups[tab as UnifiedSection].length})
                </Text>
              </View>
            }
            renderItem={({ item, index }) => (
              <View style={{ flex: 1 / gridColumns }}>
                <UnifiedCard item={item} s={s} tvMode={tvMode} onPressItem={handlePressUnified} tvGridFocusProps={unifiedGridFocus.getProps(index, groups[tab as UnifiedSection].length, gridColumns)} />
              </View>
            )}
          />
        )}

        {/* ── Results grid ── */}
        {!unifiedMode && !loading && results.length > 0 && (
          <FlatList
            data={results}
            style={{ width: gridWidth, alignSelf: "center" }}
            key={`search-grid-${gridColumns}`}
            keyExtractor={item => item.id.toString()}
            numColumns={gridColumns}
            columnWrapperStyle={{ gap: 10, marginBottom: 10 }}
            contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 100 }}
            showsVerticalScrollIndicator={false}
            initialNumToRender={6}
            maxToRenderPerBatch={3}
            updateCellsBatchingPeriod={50}
            windowSize={5}
             removeClippedSubviews={false}
            ListHeaderComponent={
              <View style={s.resultsHeader}>
                <Text style={s.resultsCount}>
                  {query.trim() ? "نتائج البحث" : "قائمة الأنمي"} ({results.length} أنمي)
                </Text>
                {activeSeason?.value ? (
                  <View style={s.activeSeasonRow}>
                    <Text style={s.activeSeasonLabel}>موسم:</Text>
                    <Text style={s.activeSeasonValue}>{activeSeason.emoji} {activeSeason.label}</Text>
                  </View>
                ) : null}
              </View>
            }
            renderItem={({ item, index }) => (
              <AnimeCard
                anime={item}
                columns={gridColumns}
                s={s}
                tvMode={tvMode}
                tvGridFocusProps={resultsGridFocus.getProps(index, results.length, gridColumns)}
                onPressAnime={handlePressSearchAnime}
              />
            )}
          />
        )}

        {/* ── Empty results ── */}
        {((unifiedMode && groupsSearched && !groupsLoading && unifiedTotal === 0) ||
          (!unifiedMode && !loading && results.length === 0 && !showEmpty)) && (
          <View style={s.emptyWrap}>
            <View style={s.emptyIcon}>
            <Ionicons name="search" size={28} color={colors.textMuted} />
            </View>
            <Text style={s.emptyText}>
              {unifiedMode && groupsDegraded
                ? "تعذر إكمال البحث الآن، قد تكون النتائج ناقصة"
                : query ? `لا توجد نتائج لـ "${query}"` : "لا توجد نتائج بهذه الفلاتر"}
            </Text>
            {unifiedMode && (
              <Pressable
                onPress={() => setSearchRetryTick((tick) => tick + 1)}
                focusable={tvMode}
                nativeFocusOnly
                accessibilityLabel="إعادة البحث"
                style={({ focused }) => [s.emptyBtn, tvMode && tvFocusStyle(focused)]}
              >
                <Text style={s.emptyBtnText}>إعادة المحاولة</Text>
              </Pressable>
            )}
            {activeFilterCount > 0 && (tab === "all" || tab === "anime") && (
              <Pressable onPress={clearFilters} style={s.emptyBtn}>
                <Text style={s.emptyBtnText}>إزالة الفلاتر</Text>
              </Pressable>
            )}
            {!tvMode && (
              <Pressable
                onPress={() => openRequestContentModal(query || "")}
                style={[
                  s.emptyBtn,
                  {
                    marginTop: 10,
                    backgroundColor: "rgba(6, 182, 212, 0.16)",
                    borderWidth: 1,
                    borderColor: "rgba(56, 189, 248, 0.45)",
                  },
                ]}
              >
                <Text style={[s.emptyBtnText, { color: colors.textPrimary }]}>
                  لم تجد ما تبحث عنه؟ اطلبه الآن 🎬
                </Text>
              </Pressable>
            )}
          </View>
        )}
      </View>

      <AnimeFilterSheet
        visible={showFilters}
        resultCount={results.length}
        sortOptions={SORT_OPTIONS}
        formatOptions={FORMAT_OPTIONS}
        statusOptions={STATUS_OPTIONS}
        seasonOptions={SEASON_OPTIONS}
        genreOptions={GENRE_FILTER_OPTIONS}
        years={YEAR_OPTIONS}
        sort={sort}
        format={format}
        status={status}
        season={season}
        genre={genre}
        year={year}
        onSortChange={setSort}
        onFormatChange={setFormat}
        onStatusChange={setStatus}
        onSeasonChange={setSeason}
        onGenreChange={setGenre}
        onYearChange={setYear}
        onReset={clearFilters}
        onClose={() => setShowFilters(false)}
      />

      {/* ══ trace.moe modal ══ */}
      {showTrace && (
        <View style={[sm.overlay, StyleSheet.absoluteFillObject, { zIndex: 9999, elevation: 9999 }]} testID="nova-tv-modal-root">
          <Pressable style={StyleSheet.absoluteFill} focusable={false} accessible={false} onPress={() => setShowTrace(false)} />
          <View style={sm.sheet}>

            {/* header */}
            <View style={sm.header}>
              <View style={sm.iconBox}>
                <Ionicons name="camera-outline" size={18} color={colors.accent} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={sm.title}>البحث بالصورة</Text>
                <Text style={sm.sub}>اعثر على الأنمي من لقطة شاشة</Text>
              </View>
              <Pressable onPress={() => setShowTrace(false)} hitSlop={10}>
                <Ionicons name="close" size={20} color={colors.textMuted} />
              </Pressable>
            </View>

            {/* Pick image — primary action */}
            <Pressable onPress={pickImageForTrace} disabled={traceLoading}
              hasTVPreferredFocus={tvMode}
              testID={tvMode ? "nova-tv-preferred-focus" : undefined}
              style={[sm.uploadBtn, traceLoading && { opacity: 0.4 }]}>
              <Ionicons name="image-outline" size={20} color={colors.accent} />
              <Text style={sm.uploadBtnText}>اختر صورة من الجهاز</Text>
            </Pressable>
            <Text style={{ textAlign: "center", fontSize: 10, color: colors.textMuted, fontFamily: "Cairo_400Regular" }}>
              التقط لقطة شاشة من مشهد الأنمي وارفعها للبحث
            </Text>

            {/* Loading */}
            {traceLoading && (
              <View style={{ alignItems: "center", paddingVertical: 20 }}>
                <ActivityIndicator color={colors.accent} size="large" />
                <Text style={{ fontSize: 11, color: colors.textSecondary, fontFamily: "Cairo_400Regular", marginTop: 8 }}>
                  جارٍ البحث...
                </Text>
              </View>
            )}

            {/* Error */}
            {!!traceError && !traceLoading && (
              <View style={sm.errorBox}>
                <Text style={sm.errorText}>{traceError}</Text>
              </View>
            )}

            {/* Results */}
            {traceResults.length > 0 && !traceLoading && (
              <ScrollView focusable={false} style={{ maxHeight: 340 }} showsVerticalScrollIndicator={false}>
                <Text style={sm.resTitle}>{traceResults.length} نتيجة — انقر للمشاهدة</Text>
                {traceResults.map((r, i) => (
                  <Pressable key={i} style={sm.resCard}
                    onPress={() => {
                      setShowTrace(false);
                      router.push(`/anime/${r.anilistId}?title=${encodeURIComponent(r.title)}&english=${encodeURIComponent(r.titleEn)}`);
                    }}>
                    <View style={sm.resThumb}>
                      {r.previewImage || r.coverImage ? (
                        <Image source={{ uri: (r.previewImage || r.coverImage)! }} style={sm.resImg} />
                      ) : (
                          <Ionicons name="film-outline" size={20} color={colors.textMuted} />
                      )}
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={sm.resName} numberOfLines={2}>{r.title}</Text>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
                        {r.episode != null && (
                          <View style={sm.badge}><Text style={sm.badgeText}>حلقة {r.episode}</Text></View>
                        )}
                        <Text style={sm.timeTxt}>{fmtTime(r.from)} – {fmtTime(r.to)}</Text>
                        <View style={[sm.badge, { backgroundColor: colors.success + "20" }]}>
                          <Text style={[sm.badgeText, { color: colors.success }]}>{r.similarity}%</Text>
                        </View>
                      </View>
                    </View>
                    <Ionicons name="chevron-back" size={14} color={colors.textMuted} />
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      )}

    </KeyboardAvoidingView>
  );
}

const createTraceStyles = (colors: ThemePalette) => StyleSheet.create({
  overlay: { flex: 1, backgroundColor: colors.overlay, justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: 40, borderTopWidth: 1, borderColor: colors.border },
  header: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 16 },
  iconBox: { width: 34, height: 34, borderRadius: 10, backgroundColor: colors.accentSurface, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 14, fontFamily: "Cairo_700Bold", color: colors.textPrimary },
  sub: { fontSize: 10, fontFamily: "Cairo_400Regular", color: colors.textSecondary },
  urlRow: { flexDirection: "row", gap: 8, marginBottom: 12 },
  urlInput: { flex: 1, backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 12, color: colors.textPrimary, fontFamily: "Cairo_400Regular", textAlign: "left" },
  searchBtn: { backgroundColor: colors.button, borderRadius: 12, paddingHorizontal: 14, justifyContent: "center" },
  searchBtnText: { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.buttonText },
  divider: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 },
  divLine: { flex: 1, height: 1, backgroundColor: colors.border },
  divText: { fontSize: 10, color: colors.textMuted, fontFamily: "Cairo_400Regular" },
  uploadBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: colors.input, borderRadius: 12, paddingVertical: 14, borderWidth: 1, borderStyle: "dashed", borderColor: colors.accentBorder, marginBottom: 12 },
  uploadBtnText: { fontSize: 13, fontFamily: "Cairo_700Bold", color: colors.accent },
  errorBox: { backgroundColor: colors.destructiveSurface, borderRadius: 12, padding: 12, marginBottom: 8 },
  errorText: { fontSize: 12, fontFamily: "Cairo_400Regular", color: colors.destructive, textAlign: "center" },
  resTitle: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.textMuted, marginBottom: 8 },
  resCard: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: colors.card, borderRadius: 12, padding: 10, marginBottom: 8, borderWidth: 1, borderColor: colors.border },
  resThumb: { width: 48, height: 68, borderRadius: 8, overflow: "hidden", backgroundColor: colors.surfaceElevated, alignItems: "center", justifyContent: "center" },
  resImg: { width: "100%", height: "100%" },
  resName: { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.textPrimary, lineHeight: 16 },
  badge: { backgroundColor: colors.accentSurface, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2 },
  badgeText: { fontSize: 9, fontFamily: "Cairo_700Bold", color: colors.accent },
  timeTxt: { fontSize: 9, fontFamily: "Cairo_400Regular", color: colors.textSecondary, alignSelf: "center" },
});

const createSearchStyles = (colors: ThemePalette, s = 1) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: { backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border, paddingHorizontal: Math.round(12 * s), paddingTop: 10, paddingBottom: 6 },
  tvHeader: { paddingHorizontal: 32, paddingTop: 16, paddingBottom: 14 },
  mobileHeaderTop: { minHeight: Math.round(40 * s), flexDirection: ROW_RTL, alignItems: "center", justifyContent: "space-between", gap: 6, marginBottom: 8 },
  mobileModeSwitch: { flexDirection: ROW_RTL, alignItems: "center", padding: 2.5, borderRadius: Math.round(12 * s), backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border, flexShrink: 0 },
  mobileModeButton: { minHeight: Math.round(30 * s), flexDirection: ROW_RTL, alignItems: "center", justifyContent: "center", gap: 4, paddingHorizontal: Math.round(8 * s), borderRadius: Math.round(9 * s) },
  mobileModeButtonActive: { backgroundColor: colors.button },
  mobileModeText: { color: colors.textSecondary, fontSize: Math.round(9.8 * s), fontFamily: "Cairo_700Bold" },
  mobileModeTextActive: { color: "#ffffff" },
  mobileTitleGroup: { flex: 1, flexDirection: ROW_RTL, alignItems: "center", gap: 7, minWidth: 0 },
  mobileTitle: { flexShrink: 1, color: colors.textPrimary, fontSize: Math.round(15.5 * s), fontFamily: "Cairo_800ExtraBold" },
  mobileBackButton: { width: Math.round(36 * s), height: Math.round(36 * s), alignItems: "center", justifyContent: "center", borderRadius: Math.round(11 * s), backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border, flexShrink: 0 },
  mobileSearchBar: { height: Math.round(46 * s), minHeight: Math.round(46 * s), flexDirection: ROW_RTL, alignItems: "center", gap: 7, paddingHorizontal: 9, borderRadius: Math.round(13 * s), backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border },
  mobileFilterButton: { width: Math.round(32 * s), height: Math.round(32 * s), alignItems: "center", justifyContent: "center", borderRadius: 10, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, position: "relative" },
  mobileFilterButtonActive: { backgroundColor: colors.destructive, borderColor: colors.destructive },
  mobileFilterCount: { position: "absolute", top: -5, right: -5, minWidth: 15, height: 15, alignItems: "center", justifyContent: "center", borderRadius: 8, backgroundColor: colors.destructive, borderWidth: 1, borderColor: colors.surface },
  mobileFilterCountText: { color: colors.destructiveForeground, fontSize: 8, fontFamily: "Cairo_700Bold" },
  mobileSearchInput: { flex: 1, height: Math.round(40 * s), paddingVertical: 0, paddingHorizontal: 4, includeFontPadding: false, textAlignVertical: "center", color: colors.textPrimary, fontSize: Math.round(13 * s), fontFamily: "Cairo_400Regular", textAlign: "right" },
  searchBar: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.input, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 4, minHeight: 44, borderWidth: 1, borderColor: colors.border, marginBottom: 6 },
  searchInput: { flex: 1, height: 38, paddingVertical: 0, includeFontPadding: false, textAlignVertical: "center", color: colors.textPrimary, fontSize: 13, fontFamily: "Cairo_700Bold", textAlign: "right" },
  tvSearchBar: { minHeight: 72, paddingHorizontal: 22, paddingVertical: 14, borderRadius: 18, gap: 14 },
  tvSearchInput: { fontSize: 23, lineHeight: 34 },
  filterRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 6 },
  filterToggle: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 10, backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border },
  filterToggleActive: { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
  filterToggleText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
  filterToggleTextActive: { color: colors.accent },
  filterCount: { width: 14, height: 14, borderRadius: 7, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
  filterCountText: { fontSize: 8, color: colors.buttonText, fontFamily: "Cairo_700Bold" },
  sortPill: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 10, backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border },
  tvPill: { paddingHorizontal: 24, paddingVertical: 14, minHeight: 64, borderRadius: 16, justifyContent: "center" },
  sortPillActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  sortPillText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
  sortPillTextActive: { color: colors.buttonText },
  seasonRow: { marginBottom: 5 },
  seasonChip: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 10, backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border },
  tvSeasonChip: { paddingHorizontal: 22, paddingVertical: 14, minHeight: 64, borderRadius: 16, gap: 8 },
  seasonChipActive: { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
  seasonChipText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
  seasonChipTextActive: { color: colors.accent },
  filterPanel: { backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10, paddingBottom: 6 },
  filterLabel: { fontSize: 9, color: colors.textMuted, fontFamily: "Cairo_700Bold", marginBottom: 6 },
  filterChip: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 10, backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border },
  filterChipActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  filterChipText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
  filterChipTextActive: { color: colors.buttonText },
  historyHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 10 },
  historyTitle: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.textMuted },
  historyClear: { fontSize: 10, color: colors.accent, fontFamily: "Cairo_700Bold" },
  historyChips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  historyChip: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 12, backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border },
  historyChipText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
  activeSeasonRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 },
  activeSeasonLabel: { fontSize: 10, color: colors.textMuted, fontFamily: "Cairo_400Regular" },
  activeSeasonValue: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.accent },
  resultsHeader: { alignItems: "flex-end", paddingBottom: 10 },
  resultsCount: { color: colors.textSecondary, fontSize: 11, fontFamily: "Cairo_700Bold", textAlign: "right", writingDirection: "rtl" },
  loadingWrap: { flex: 1, alignItems: "center", justifyContent: "center" },
  card: { flex: 1 },
  cardImgWrap: { borderRadius: 14, overflow: "hidden", aspectRatio: 2 / 3, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border, position: "relative" },
  cardImg: { width: "100%", height: "100%" },
  noImg: { backgroundColor: colors.accentSurface, alignItems: "center", justifyContent: "center" },
  scoreBadge: { position: "absolute", top: 6, left: 6, flexDirection: "row", alignItems: "center", gap: 2, backgroundColor: "rgba(0,0,0,0.7)", borderRadius: 8, paddingHorizontal: 5, paddingVertical: 2, borderWidth: 1, borderColor: "rgba(251,191,36,0.2)" },
  scoreText: { fontSize: 7, fontFamily: "Cairo_700Bold", color: "#fff" },
  fmtBadge: { position: "absolute", top: 6, left: 6, paddingHorizontal: 5, paddingVertical: 2, borderRadius: 6 },
  fmtText: { fontSize: 7, fontFamily: "Cairo_700Bold", color: "#fff" },
  cardBottom: { position: "absolute", bottom: 0, left: 0, right: 0, paddingHorizontal: 7, paddingVertical: 6, backgroundColor: "rgba(0,0,0,0.72)", gap: 2 },
  cardTitle: { fontSize: Math.max(9.5, Math.round(10.5 * s)), color: "#fff", fontFamily: "Cairo_600SemiBold", lineHeight: Math.round(14 * s), textAlign: "left" },
  cardTitleAr: { fontSize: Math.max(10, Math.round(11 * s)), color: "#fff", fontFamily: "Cairo_700Bold", lineHeight: Math.round(14.5 * s), textAlign: "right", writingDirection: "rtl" },
  idleWrap: { alignItems: "center", paddingTop: 20 },
  idleIcon: { width: 72, height: 72, borderRadius: 24, backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder, alignItems: "center", justifyContent: "center", marginBottom: 16 },
  idleText: { fontSize: 16, fontFamily: "Cairo_700Bold", color: colors.textSecondary, marginBottom: 6 },
  idleSub: { fontSize: 12, fontFamily: "Cairo_400Regular", color: colors.textMuted, textAlign: "center" },
  emptyWrap: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 24 },
  emptyIcon: { width: 64, height: 64, borderRadius: 24, backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center", marginBottom: 16 },
  emptyText: { fontSize: 14, fontFamily: "Cairo_700Bold", color: colors.textSecondary, textAlign: "center", marginBottom: 16 },
  emptyBtn: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 14, backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder },
  emptyBtnText: { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.accent },
  unifiedTabsRow: { flexDirection: ROW_RTL, gap: 6, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 2, flexWrap: "wrap" },
  unifiedTab: { flexDirection: ROW_RTL, alignItems: "center", gap: 6, height: 38, paddingHorizontal: 6, borderRadius: 11, borderWidth: 2, overflow: "hidden" },
  unifiedTabTv: { height: 52, paddingHorizontal: 8, gap: 8, borderRadius: 13 },
  unifiedTabText: { fontSize: 11.5, fontFamily: "Cairo_800ExtraBold", paddingHorizontal: 4, textShadowColor: "rgba(0,0,0,0.35)", textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 },
  unifiedTabTextTv: { fontSize: 15 },
  unifiedTabPosterWrap: { width: 30, height: 30, borderRadius: 8, overflow: "hidden", borderWidth: 1, borderColor: "rgba(255,255,255,0.45)", backgroundColor: "rgba(0,0,0,0.25)" },
  unifiedTabPosterWrapTv: { width: 40, height: 40, borderRadius: 10 },
  unifiedTabPoster: { width: "100%", height: "100%" },
  unifiedGroupHeader: { flexDirection: ROW_RTL, alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14, marginBottom: 10 },
  unifiedGroupTitle: { fontSize: 14, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary },
  unifiedViewAll: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border },
  unifiedViewAllText: { fontSize: 10.5, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
  sectionBadge: { position: "absolute", top: 6, right: 6, minWidth: 64, height: 22, paddingHorizontal: 8, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  sectionBadgeTv: { minWidth: 84, height: 28, top: 8, right: 8 },
  sectionBadgeText: { fontSize: 10, fontFamily: "Cairo_800ExtraBold" },
  sectionBadgeTextTv: { fontSize: 13 },

});
