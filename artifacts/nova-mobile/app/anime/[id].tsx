import { SafePosterImage } from "@/components/SafePosterImage";
import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  View, Text, Image, ScrollView,
  ActivityIndicator, StyleSheet, Platform, Modal,
  Dimensions, Linking, useWindowDimensions, I18nManager,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import WebView from "react-native-webview";
import * as ScreenOrientation from "expo-screen-orientation";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useApp } from "@/context/AppContext";
import { getKnownArabicAnimeTitle } from "@/utils/arabicAnimeTitles";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";
import { getYoutubeEmbedUrl, getYoutubeReferer } from "@/utils/youtube";
import { YoutubeTrailerModal } from "@/components/YoutubeTrailerModal";
import { WatchlistStatusModal } from "@/components/WatchlistStatusModal";
import { CustomListPickerModal } from "@/components/CustomListPickerModal";
import { CreatorWorksModal } from "@/components/CreatorWorksModal";
import { PosterZoomModal } from "@/components/PosterZoomModal";
import { AnimeWallpapersModal, type AnimeWallpaperItem } from "@/components/AnimeWallpapersModal";
import { AnimeOstsModal, type AnimeOstItem } from "@/components/AnimeOstsModal";
import { copyTextToClipboard } from "@/utils/clipboard";
import { buildSmartRecReason } from "@/utils/smartRecsLogic";
import { AnimeQuickSmartBars, AnimeWatchOrderTab, useAnimeWatchOrder } from "@/components/AnimeSmartPanels";
import { EpisodeAlertBell } from "@/components/EpisodeAlertBell";
import { getWatchlistStatusMeta, WatchlistStatus } from "@/utils/watchlistStatus";
import { isTvDevice, tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { useTvFocusMemory } from "@/utils/tvFocus";
import { useColors } from "@/hooks/useColors";
import { getPrimaryCtaMetrics } from "@/utils/responsiveUiLogic.mjs";
import { formatMediaTitleHierarchy } from "@/utils/donghuaLogic.mjs";
import { normalizeDetailParams, buildDetailFetchPlan, executeDetailFetchPlan } from "@/utils/animeDetailFetchLogic.mjs";
import { resolveCanonicalAnimeIdentity } from "@/utils/animeCanonicalIdLogic.mjs";
import { getPosterResizeMethod, upgradePosterUrl } from "@/utils/posterQualityLogic.mjs";
import { prewarmAnimeRiftCatalogOnPhone } from "@/utils/animeRiftClient";
import type { ThemePalette } from "@/constants/colors";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

const { width: W } = Dimensions.get("window");

/* ── AniList query ── */
const DETAIL_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    id idMal isAdult countryOfOrigin
    title { romaji english native }
    synonyms
    coverImage { large extraLarge }
    bannerImage
    description
    episodes duration status format source
    startDate { year month day }
    endDate { year month day }
    averageScore meanScore popularity favourites
    nextAiringEpisode { airingAt episode timeUntilAiring }
    genres tags { name rank }
    studios { nodes { id name isAnimationStudio } }
    trailer { id site thumbnail }
    characters(sort:[ROLE,RELEVANCE], page:1, perPage:16) {
      edges { role node { id name { full } image { large } favourites } }
    }
    relations { edges { relationType node { id title { romaji english } coverImage { large } averageScore format } } }
    recommendations(sort:RATING_DESC, page:1, perPage:12) {
      nodes { mediaRecommendation { id title { romaji english } coverImage { large } averageScore genres } }
    }
    rankings { rank type context allTime year season }
  }
}`;

/* Cards from the latest/source catalogs may carry an AnimeSlayer catalog id
   rather than an AniList id. The web resolves those cards by title first. */
const DETAIL_BY_SEARCH_QUERY = DETAIL_QUERY.replace(
  "query ($id: Int) {\n  Media(id: $id, type: ANIME)",
  "query ($search: String) {\n  Media(search: $search, type: ANIME, isAdult: false)",
);

/* ── Maps ── */
const GENRE_MAP: Record<string,string> = {
  Action:"أكشن", Adventure:"مغامرة", Comedy:"كوميدي", Drama:"دراما",
  Fantasy:"فانتازيا", Horror:"رعب", Mystery:"غموض", Romance:"رومانسي",
  "Sci-Fi":"خيال علمي", "Slice of Life":"حياة يومية", Sports:"رياضة",
  Supernatural:"خوارق", Thriller:"إثارة", Mecha:"ميكا",
  Music:"موسيقى", Psychological:"نفسي", School:"مدرسي",
  Isekai:"إيسيكاي", "Martial Arts":"فنون قتالية", Harem:"حريم",
  "Sword Art":"سيف فن", Military:"عسكري", Police:"شرطة", Magic:"سحر",
};
const SEASON_AR_MAP: Record<string, string> = {
  WINTER: "شتاء",
  SPRING: "ربيع",
  SUMMER: "صيف",
  FALL: "خريف",
};
const STATUS_MAP: Record<string,string> = {
  RELEASING:"يُعرض الآن", FINISHED:"مكتمل",
  NOT_YET_RELEASED:"لم يُعرض بعد", CANCELLED:"ملغي", HIATUS:"موقوف",
};
const FORMAT_MAP: Record<string,string> = {
  TV:"مسلسل", MOVIE:"فيلم", OVA:"OVA", ONA:"ONA", SPECIAL:"خاص", MUSIC:"موسيقى",
};
const SOURCE_MAP: Record<string,string> = {
  MANGA:"مانجا", ORIGINAL:"أصلي", LIGHT_NOVEL:"رواية خفيفة",
  VISUAL_NOVEL:"لعبة مرئية", VIDEO_GAME:"لعبة فيديو", OTHER:"آخر",
  NOVEL:"رواية", ONE_SHOT:"شات واحد", DOUJINSHI:"دوجين", ANIME:"أنمي",
};
const REL_TYPE: Record<string,string> = {
  SEQUEL:"تكملة", PREQUEL:"مقدمة", SIDE_STORY:"قصة جانبية",
  ALTERNATIVE:"بديل", SPIN_OFF:"مشتق", ADAPTATION:"اقتباس", OTHER:"آخر",
};

function stripHtml(html?: string | null) {
  if (!html) return "";
  return html
    // <br> → سطر جديد
    .replace(/<br\s*\/?>/gi, "\n")
    // <p> و </p> → سطر جديد
    .replace(/<\/p>/gi, "\n")
    .replace(/<p[^>]*>/gi, "")
    // إزالة بقية الوسوم
    .replace(/<[^>]+>/g, "")
    // فك ترميز HTML entities
    .replace(/&[a-z]+;/gi, c => ({
      "&amp;":"&","&lt;":"<","&gt;":">","&quot;":'"',"&apos;":"'","&#39;":"'",
      "&nbsp;":" ","&mdash;":"—","&ndash;":"–","&hellip;":"…",
    }[c] || c))
    // تنظيف أكثر من سطرين فارغين متتاليين
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function fmtDate(d?: { year?: number; month?: number; day?: number } | null) {
  if (!d?.year) return null;
  return `${d.day || 1}/${d.month || 1}/${d.year}`;
}
function fmtRuntime(min?: number | null) {
  if (!min) return null;
  if (min >= 60) return `${Math.floor(min/60)}س ${min%60}د`;
  return `${min} دقيقة`;
}

function fmtCountdown(secs: number) {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `${d} يوم و ${h} ساعة`;
  if (h > 0) return `${h} ساعة و ${m} دقيقة`;
  return `${m} دقيقة`;
}

function getAgeRating(genres: string[], isAdult?: boolean) {
  const has = (g: string) => genres.includes(g);
  if (isAdult || has("Hentai"))
    return { label: "+18", warn: "هذا المحتوى مخصص للبالغين (+18) ويحتوي على مشاهد صريحة." };
  if (has("Ecchi") || has("Horror") || has("Thriller") || has("Psychological"))
    return { label: "+17", warn: has("Ecchi") ? "هذا المحتوى مصنّف (+17) ويحتوي على مشاهد للكبار." : null };
  if (has("Action") || has("Drama") || has("Mystery") || has("Supernatural") || has("Sci-Fi") || has("Fantasy"))
    return { label: "+13", warn: null };
  return { label: "+13", warn: null };
}

/* ── Sub-components ── */
function useDetailStyles() {
  const colors = useColors();
  const d = useMemo(() => createDetailStyles(colors), [colors]);
  return { colors, d };
}

function SectionHeader({ title, tvMode = false }: { title: string; tvMode?: boolean }) {
  const { d } = useDetailStyles();
  return (
    <View style={[d.sectionHeader, tvMode && d.tvSectionHeader]}>
      <View style={[d.sectionBar, tvMode && d.tvSectionBar]} />
      <Text style={[d.sectionTitle, tvMode && d.tvSectionTitle]}>{title}</Text>
    </View>
  );
}

function MetaCard({ label, value, badge, wide }: { label: string; value: string; badge?: boolean; wide?: boolean }) {
  const { d } = useDetailStyles();
  return (
    <View style={[d.metaCard, wide && d.metaCardWide]}>
      <Text style={d.metaLabel}>{label}</Text>
      {badge ? (
        <View style={d.metaBadge}><Text style={d.metaBadgeText}>{value}</Text></View>
      ) : (
        <Text style={d.metaCardValue} numberOfLines={2}>{value}</Text>
      )}
    </View>
  );
}

function CharCard({ e, animeId, animeTitle, favIds, onToggle, onOpenDetail, tvMode = false, columns = 3 }: {
  e: any;
  animeId: number;
  animeTitle: string;
  favIds: Set<number>;
  onToggle: (c: { id: number; name: string; image?: string; animeId: number; animeTitle: string }) => void;
  onOpenDetail: (c: { id: number; name: string; image?: string; animeId: number; animeTitle: string }) => void;
  tvMode?: boolean;
  columns?: number;
}) {
  const { d } = useDetailStyles();
  const { width } = useWindowDimensions();
  const gap = tvMode ? 14 : 12;
  const cardWidth = Math.floor((width - (tvMode ? 88 : 32) - gap * (columns - 1)) / columns);
  const n = e.node;
  const isFav = favIds.has(n.id);
  const payload = { id: n.id, name: n.name?.full || "", image: n.image?.large, animeId, animeTitle };
  return (
    <Pressable
      onPress={() => onOpenDetail(payload)}
      focusable={tvMode}
      style={({ focused }) => [
        d.charCard,
        { width: cardWidth },
        tvMode && { borderRadius: 12, padding: 2 },
        tvMode && tvFocusStyle(focused),
      ]}
    >
      <View style={[d.charImgWrap, { width: cardWidth - (tvMode ? 4 : 0) }, e.role === "MAIN" && d.charImgMain]}>
        {n.image?.large ? <Image source={{ uri: n.image.large }} style={d.charImg} /> : null}
        <Pressable
          onPress={(ev) => {
            ev?.stopPropagation?.();
            onToggle(payload);
          }}
          hitSlop={8}
          style={[d.charHeartBtn, isFav && d.charHeartBtnActive]}
        >
          <Ionicons name={isFav ? "heart" : "heart-outline"} size={12} color={isFav ? "#fff" : "rgba(255,255,255,0.90)"} />
        </Pressable>
      </View>
      <Text style={[d.charName, { width: cardWidth }]} numberOfLines={2}>{n.name?.full}</Text>
    </Pressable>
  );
}

const _animeMemoryCache: Map<string, { anime: any; descAr?: string }> =
  (globalThis as any).__novaAnimeDetailCache ||
  ((globalThis as any).__novaAnimeDetailCache = new Map<string, { anime: any; descAr?: string }>());

export default function AnimeDetailScreen() {
  const { colors, d } = useDetailStyles();
  const { id, src, title, english, cover, ep } = useLocalSearchParams<{
    id: string;
    src?: string;
    title?: string;
    english?: string;
    cover?: string;
    ep?: string;
  }>();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const topPad = Platform.OS === "web" ? 0 : insets.top;
  const { isFavorite, setFavoriteStatus, removeFavorite, getFavoriteStatus, getItemCustomListIds, customLists } = useApp();
  const { rememberFocus } = useTvFocusMemory(`detail:${id || "unknown"}`);
  const rememberDetailFocus = useCallback((key: string) => {
    if (tvMode) rememberFocus(key);
  }, [rememberFocus, tvMode]);

  const [anime, setAnime] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  /* Canonical AniList id when the server linked an external (MAL/Kitsu)
     entry; otherwise the external id plus its source. Route id stays the
     cache/rating key, favorites keep anime.id (already canonical when
     linked) so existing lists are not orphaned. */
  const animeIdentity = resolveCanonicalAnimeIdentity({
    routeId: Array.isArray(id) ? id[0] : id,
    routeSource: Array.isArray(src) ? src[0] : src,
    media: anime,
    mediaIsRouteEntry: true,
  });
  const canonicalAnimeId = animeIdentity.isCanonical ? Number(animeIdentity.id || 0) : 0;
  const watchOrderData = useAnimeWatchOrder(
    canonicalAnimeId || null,
    Boolean(canonicalAnimeId),
  );
  const [showFull, setShowFull] = useState(false);
  const [tab, setTab] = useState<"chars" | "order" | "related" | "similar">("chars");
  const [showTrailer, setShowTrailer] = useState(false);

  useEffect(() => {
    if (tvMode || Platform.OS === "web") return;
    if (showTrailer) {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
    } else {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    }
    return () => {
      if (showTrailer) {
        ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
      }
    };
  }, [showTrailer, tvMode]);
  const [showRating, setShowRating] = useState(false);
  const [showWatchlist, setShowWatchlist] = useState(false);
  const [showCustomLists, setShowCustomLists] = useState(false);
  const [showStudioModal, setShowStudioModal] = useState(false);
  const [posterZoomVisible, setPosterZoomVisible] = useState(false);
  const [showWallpapers, setShowWallpapers] = useState(false);
  const [wallpaperItems, setWallpaperItems] = useState<AnimeWallpaperItem[]>([]);
  const [wallpapersLoading, setWallpapersLoading] = useState(false);
  const [wallpapersError, setWallpapersError] = useState(false);
  const [wallpapersRetryTick, setWallpapersRetryTick] = useState(0);
  const [showOsts, setShowOsts] = useState(false);
  const [ostItems, setOstItems] = useState<AnimeOstItem[]>([]);
  const [ostsLoading, setOstsLoading] = useState(false);
  const [ostsError, setOstsError] = useState(false);
  const [ostsRetryTick, setOstsRetryTick] = useState(0);
  const [ostSourceUrl, setOstSourceUrl] = useState("https://animethemes.moe");
  const [copyToastText, setCopyToastText] = useState<string | null>(null);
  const copyToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleCopyTitle = useCallback((rawTitle: string) => {
    const clean = String(rawTitle || "").trim();
    if (!clean) return;
    void copyTextToClipboard(clean).then((ok) => {
      if (!ok) return;
      setCopyToastText("تم نسخ اسم الأنمي إلى الحافظة");
      if (copyToastTimerRef.current) clearTimeout(copyToastTimerRef.current);
      copyToastTimerRef.current = setTimeout(() => setCopyToastText(null), 2200);
    });
  }, []);
  const [showEnglishDesc, setShowEnglishDesc] = useState(false);
  const [descRetrying, setDescRetrying] = useState(false);
  const [myRating, setMyRating] = useState(0);
  const [saved, setSaved] = useState(false);
  const [warnDismissed, setWarnDismissed] = useState(false);
  const [descAr, setDescAr] = useState<string | null>(null);
  const [autoTitleAr, setAutoTitleAr] = useState<string | null>(null);
  const [descLoading, setDescLoading] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [favCharIds, setFavCharIds] = useState<Set<number>>(new Set());
  const [loadError, setLoadError] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  /* ── تتبع الـ mount لمنع setState بعد unmount ── */
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (Platform.OS === "web" || !anime) return;
    const romaji = String(anime?.title?.romaji || "").trim();
    const eng = String(anime?.title?.english || "").trim();
    if (!romaji && !eng) return;
    const syns = Array.isArray(anime?.synonyms)
      ? anime.synonyms.filter((s: any) => typeof s === "string")
      : [];
    const yr = anime?.seasonYear || anime?.startDate?.year || "";
    void prewarmAnimeRiftCatalogOnPhone({
      title: romaji || eng,
      english: eng || undefined,
      titles: syns,
      format: anime?.format || "",
      year: yr,
    });
  }, [anime?.id, anime?.title?.romaji, anime?.title?.english, anime?.format, anime?.seasonYear, anime?.startDate?.year]);

  useEffect(() => {
    const animeId = canonicalAnimeId;
    if (!animeId || anime?.isAdult) {
      setWallpaperItems([]);
      setWallpapersLoading(false);
      setWallpapersError(false);
      return;
    }
    let cancelled = false;
    setWallpapersLoading(true);
    setWallpapersError(false);
    secureFetch(`${getBaseUrl()}/api/anime/${animeId}/wallpapers`, {
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`wallpapers_${response.status}`);
        return response.json();
      })
      .then((json: any) => {
        if (cancelled) return;
        setWallpaperItems(Array.isArray(json?.items) ? json.items : []);
      })
      .catch(() => {
        if (!cancelled) setWallpapersError(true);
      })
      .finally(() => {
        if (!cancelled) setWallpapersLoading(false);
      });
    return () => { cancelled = true; };
  }, [canonicalAnimeId, anime?.isAdult, wallpapersRetryTick]);

  useEffect(() => {
    const animeId = canonicalAnimeId;
    if (!animeId || anime?.isAdult) {
      setOstItems([]);
      setOstsLoading(false);
      setOstsError(false);
      return;
    }
    let cancelled = false;
    setOstsLoading(true);
    setOstsError(false);
    secureFetch(`${getBaseUrl()}/api/anime/${animeId}/osts`, {
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`osts_${response.status}`);
        return response.json();
      })
      .then((json: any) => {
        if (cancelled) return;
        setOstItems(Array.isArray(json?.items) ? json.items : []);
        if (json?.sourceUrl) setOstSourceUrl(String(json.sourceUrl));
      })
      .catch(() => {
        if (!cancelled) setOstsError(true);
      })
      .finally(() => {
        if (!cancelled) setOstsLoading(false);
      });
    return () => { cancelled = true; };
  }, [canonicalAnimeId, anime?.isAdult, ostsRetryTick]);

  const isFav = anime ? isFavorite(anime.id) : false;
  const wallpaperCardItem =
    wallpaperItems.find((item) => item.kind === "banner" || item.kind === "fanart") ||
    wallpaperItems.find((item) => item.kind === "trailer") ||
    wallpaperItems.find((item) => item.kind === "poster");
  const wallpaperCardImage =
    wallpaperCardItem?.thumbUrl || wallpaperCardItem?.url ||
    anime?.bannerImage ||
    anime?.coverImage?.extraLarge ||
    anime?.coverImage?.large ||
    null;
  const currentWatchStatus = anime ? getFavoriteStatus(anime.id) : undefined;
  const watchStatusMeta = isFav ? getWatchlistStatusMeta(currentWatchStatus) : null;

  useEffect(() => {
    AsyncStorage.getItem("fav-characters").then(raw => {
      if (!raw) return;
      try {
        const arr = JSON.parse(raw) as Array<{ id: number }>;
        setFavCharIds(new Set(arr.map(c => c.id)));
      } catch {}
    });
  }, []);

  const toggleChar = useCallback(async (char: { id: number; name: string; image?: string; animeId: number; animeTitle: string }) => {
    let arr: any[] = [];
    try {
      const raw = await AsyncStorage.getItem("fav-characters");
      const parsed = raw ? JSON.parse(raw) : [];
      arr = Array.isArray(parsed) ? parsed : [];
    } catch { arr = []; }
    const exists = arr.some(c => c?.id === char.id);
    const updated = exists ? arr.filter(c => c?.id !== char.id) : [char, ...arr];
    setFavCharIds(new Set(updated.map(c => c.id)));
    try { await AsyncStorage.setItem("fav-characters", JSON.stringify(updated)); } catch {}
  }, []);

  const openCharDetail = useCallback((c: { id: number; name: string; image?: string; animeId: number; animeTitle: string }) => {
    router.push({
      pathname: "/character/[id]" as any,
      params: {
        id: String(c.id),
        name: c.name,
        ...(c.image ? { image: c.image } : {}),
        animeId: String(c.animeId),
        animeTitle: c.animeTitle,
      },
    });
  }, [router]);

  useEffect(() => {
    const normalized = normalizeDetailParams({ id, src, title, english, cover, ep });
    if (!normalized.validId) {
      setAnime(null);
      setLoadError(true);
      setLoading(false);
      return;
    }

    let cancelled = false;
    const isActive = () => !cancelled && isMountedRef.current;
    const cacheId = normalized.rawId;

    const cachedMem = _animeMemoryCache.get(cacheId);
    if (cachedMem?.anime) {
      setAnime(cachedMem.anime);
      if (cachedMem.descAr) setDescAr(cachedMem.descAr);
      setLoading(false);
    } else {
      setLoading(true);
      setAnime(null);
      setDescAr(null);
      setAutoTitleAr(null);
      AsyncStorage.getItem(`nova:anime-detail:v1:${cacheId}`).then(raw => {
        if (!raw || !isActive()) return;
        try {
          const parsed = JSON.parse(raw);
          if (parsed?.anime) {
            _animeMemoryCache.set(cacheId, parsed);
            setAnime((prev: any) => prev || parsed.anime);
            if (parsed.descAr) setDescAr((prev: any) => prev || parsed.descAr);
            setLoading(false);
          }
        } catch {}
      }).catch(() => {});
    }
    setLoadError(false);

    const controller = new AbortController();
    const base = getBaseUrl();
    const { source, sourceTitle, sourceCover, sourceEpisode } = normalized;

    const queryViaProxy = async (
      query: string,
      variables: Record<string, unknown>,
      signal: AbortSignal,
    ) => {
      const response = await secureFetch(`${base}/api/anilist`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ query, variables }),
        signal,
      });
      if (!response.ok) throw new Error(`anilist_proxy_${response.status}`);
      const json: any = await response.json();
      return json?.data?.Media || null;
    };

    const queryDirectAnilist = async (
      query: string,
      variables: Record<string, unknown>,
      signal: AbortSignal,
    ) => {
      const response = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ query, variables }),
        signal,
      });
      if (!response.ok) throw new Error(`anilist_direct_${response.status}`);
      const json: any = await response.json();
      if (json?.errors?.length && !json?.data?.Media) {
        throw new Error("anilist_direct_graphql_error");
      }
      return json?.data?.Media || null;
    };

    const fetchPlan = buildDetailFetchPlan(normalized);

    executeDetailFetchPlan(
      fetchPlan,
      {
        fetchMetaById: async (targetId, targetSource, signal) => {
          const response = await secureFetch(
            `${base}/api/anime/meta-by-id?id=${encodeURIComponent(targetId)}&source=${targetSource}`,
            { signal },
          );
          if (!response.ok) throw new Error(`metadata_${response.status}`);
          const json: any = await response.json();
          return json?.data?.Media || null;
        },
        fetchProxyById: (numericId, signal) => queryViaProxy(DETAIL_QUERY, { id: numericId }, signal),
        fetchDirectById: (numericId, signal) => queryDirectAnilist(DETAIL_QUERY, { id: numericId }, signal),
        fetchProxyBySearch: (search, signal) => queryViaProxy(DETAIL_BY_SEARCH_QUERY, { search }, signal),
        fetchDirectBySearch: (search, signal) => queryDirectAnilist(DETAIL_BY_SEARCH_QUERY, { search }, signal),
      },
      controller.signal,
    ).then((resolved) => {
      if (!isActive()) return;
      let a = resolved;
      if (!a && sourceTitle) {
        a = {
          id: parseInt(cacheId, 10) || 0,
          idMal: null,
          title: { romaji: sourceTitle, english: sourceTitle, native: sourceTitle },
          description: "",
          bannerImage: sourceCover || null,
          coverImage: { large: sourceCover, extraLarge: sourceCover },
          averageScore: 0, popularity: 0, favourites: 0,
          status: "RELEASING", episodes: sourceEpisode, duration: 0,
          seasonYear: null, season: null, format: "TV", source: null,
          startDate: { year: null, month: null, day: null },
          endDate: { year: null, month: null, day: null },
          genres: [], studios: { nodes: [] }, characters: { edges: [] },
          relations: { edges: [] }, recommendations: { nodes: [] },
          nextAiringEpisode: null, rankings: [], trailer: null, isAdult: false,
        };
      }
      if (!a) {
        setLoadError(true);
        return;
      }
      setAnime(a);
      setLoadError(false);
      _animeMemoryCache.set(cacheId, { anime: a });
      if (a?.id) _animeMemoryCache.set(String(a.id), { anime: a });
      AsyncStorage.setItem(`nova:anime-detail:v1:${cacheId}`, JSON.stringify({ anime: a })).catch(() => {});
      if (a?.nextAiringEpisode?.timeUntilAiring) {
        setCountdown(a.nextAiringEpisode.timeUntilAiring);
      }
      if (a?.description) {
        setDescLoading(true);
        const cacheKey = `desc-ar-${cacheId}`;
        AsyncStorage.getItem(cacheKey).then(cached => {
          if (!isActive() || controller.signal.aborted) return;
          if (cached && /[\u0600-\u06FF]/.test(cached)) { setDescAr(cached); setDescLoading(false); return; }
          const stripped = stripHtml(a.description).substring(0, 550);
          const attemptTranslate = async (attempt = 0) => {
            try {
              const r2 = await secureFetch(`${base}/api/anime/translate?text=${encodeURIComponent(stripped)}&from=en&to=ar&kind=synopsis`, { signal: controller.signal });
              if (!r2.ok) throw new Error(`http_${r2.status}`);
              const d2: any = await r2.json();
              if (!isActive() || controller.signal.aborted) return;
              const t = typeof d2?.translated === "string" ? d2.translated.trim() : "";
              if (t && /[\u0600-\u06FF]/.test(t) && t.length > 10) {
                setDescAr(t);
                AsyncStorage.setItem(cacheKey, t).catch(() => {});
                setDescLoading(false);
                return;
              }
              throw new Error("no_arabic");
            } catch (e: any) {
              if (!isActive() || e?.name === "AbortError" || controller.signal.aborted) return;
              if (attempt < 1) {
                await new Promise((res) => setTimeout(res, 700));
                if (isActive() && !controller.signal.aborted) return attemptTranslate(attempt + 1);
              }
              if (isActive()) setDescLoading(false);
            }
          };
          void attemptTranslate(0);
        }).catch(() => { if (isActive()) setDescLoading(false); });
      } else {
        setDescLoading(false);
      }
      if (a?.countryOfOrigin === "CN") {
        const knownTitleAr = a?.title_ar
          || a?.synonyms?.find((value: string) => /[\u0600-\u06FF]/.test(value))
          || getKnownArabicAnimeTitle(a?.id, a?.title?.english, a?.title?.romaji);
        const primaryForAr = (a?.title?.english || a?.title?.romaji || "").trim();
        if (!knownTitleAr && primaryForAr) {
          const titleCacheKey = `title-ar-${cacheId}`;
          AsyncStorage.getItem(titleCacheKey).then(cachedTitle => {
            if (!isActive() || controller.signal.aborted) return;
            if (cachedTitle && /[\u0600-\u06FF]/.test(cachedTitle)) {
              setAutoTitleAr(cachedTitle);
              return;
            }
            secureFetch(`${base}/api/anime/translate?text=${encodeURIComponent(primaryForAr)}&from=en&to=ar&kind=title`, { signal: controller.signal })
              .then(r2 => r2.json())
              .then(d2 => {
                if (!isActive() || controller.signal.aborted) return;
                const t = typeof d2?.translated === "string" ? d2.translated.trim() : "";
                if (t && /[\u0600-\u06FF]/.test(t) && t.length > 1) {
                  setAutoTitleAr(t);
                  AsyncStorage.setItem(titleCacheKey, t).catch(() => {});
                }
              })
              .catch(() => {});
          }).catch(() => {});
        }
      }
    }).catch(() => {
      if (isActive()) {
        setDescLoading(false);
        setLoadError(true);
      }
    }).finally(() => {
      if (isActive()) setLoading(false);
    });

    AsyncStorage.getItem(`my-rating-${cacheId}`).then(v => { if (isActive() && v) setMyRating(parseInt(v)); }).catch(() => {});
    AsyncStorage.getItem(`saved-${cacheId}`).then(v => { if (isActive() && v === "1") setSaved(true); }).catch(() => {});
    AsyncStorage.getItem(`adult-warn-${cacheId}`).then(v => { if (isActive() && v === "1") setWarnDismissed(true); }).catch(() => {});

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [id, src, title, english, cover, ep, retryTick]);

  /* Update countdown timer every minute */
  useEffect(() => {
    if (!countdown || countdown <= 0) return;
    const timer = setInterval(() => {
      setCountdown(prev => (prev && prev > 60) ? prev - 60 : 0);
    }, 60_000);
    return () => clearInterval(timer);
  }, [countdown]);

  /* ── ثبّت التلفاز أفقياً؛ على الهاتف فقط يتبدل الاتجاه للتريلر ── */
  useEffect(() => {
    if (tvMode) {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
      return;
    }

    if (showTrailer) {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
    } else {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    }
    /* cleanup: يُعيد العمودي إن غادر المستخدم الصفحة أثناء فتح التريلر */
    return () => {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    };
  }, [showTrailer]);

  const handleSelectWatchStatus = useCallback(async (status: WatchlistStatus) => {
    if (!anime) return;
    const favAr = anime.title_ar || anime.synonyms?.find((value: string) => /[\u0600-\u06FF]/.test(value)) || getKnownArabicAnimeTitle(anime.id, anime.title?.english, anime.title?.romaji);
    await setFavoriteStatus({
      id: anime.id,
      title: anime.title.romaji,
      english: anime.title.english || "",
      titleAr: favAr || "",
      thumbnail: anime.coverImage.extraLarge || anime.coverImage.large,
      episodes: anime.episodes,
      score: anime.averageScore,
      addedAt: Date.now(),
      startYear: anime.startDate?.year ?? null,
      genres: anime.genres || [],
    }, status);
  }, [anime, setFavoriteStatus]);

  const handleRemoveWatchlist = useCallback(async () => {
    if (!anime) return;
    await removeFavorite(anime.id);
  }, [anime, removeFavorite]);

  async function toggleSave() {
    const next = !saved;
    setSaved(next);
    await AsyncStorage.setItem(`saved-${id}`, next ? "1" : "0");
  }

  async function submitRating(n: number) {
    setMyRating(n);
    setShowRating(false);
    await AsyncStorage.setItem(`my-rating-${id}`, String(n));
  }

  const arabicTitle = anime?.title_ar || anime?.synonyms?.find((value: string) => /[\u0600-\u06FF]/.test(value)) || getKnownArabicAnimeTitle(anime?.id, anime?.title?.english, anime?.title?.romaji) || autoTitleAr || undefined;
  const isDonghua = anime?.countryOfOrigin === "CN";
  const mediaTitles = anime
    ? formatMediaTitleHierarchy({
        english: anime.title?.english,
        romaji: anime.title?.romaji,
        native: anime.title?.native,
        arabic: arabicTitle,
      })
    : null;
  if (loading) return (
    <View style={[d.container, { paddingTop: topPad }]}>
      <View style={[d.topBar, tvMode && d.tvTopBar]}>
        <Pressable onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)")}
          focusable={tvMode}
          nativeFocusOnly
          hasTVPreferredFocus={tvMode}
          onFocus={() => rememberDetailFocus("back")}
          style={({ focused }) => [d.topBarBack, d.topBarBackRight, tvMode && d.tvTopBarBack, tvMode && tvFocusStyle(focused)]}>
          <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
        </Pressable>
        <Text style={d.topBarTitle} numberOfLines={1}>
          {(Array.isArray(title) ? title[0] : title) || (Array.isArray(english) ? english[0] : english) || "تفاصيل الأنمي"}
        </Text>
        <View style={d.topBarSpacer} />
      </View>
      <View style={d.center}><ActivityIndicator color={colors.accent} size="large" /></View>
    </View>
  );
  if (!anime) return (
    <View style={[d.container, { paddingTop: topPad }]}>
      <View style={[d.topBar, tvMode && d.tvTopBar]}>
        <Pressable onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)")}
          focusable={tvMode}
          nativeFocusOnly
          hasTVPreferredFocus={tvMode}
          onFocus={() => rememberDetailFocus("back")}
          style={({ focused }) => [d.topBarBack, d.topBarBackRight, tvMode && d.tvTopBarBack, tvMode && tvFocusStyle(focused)]}>
          <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
        </Pressable>
        <Text style={d.topBarTitle} numberOfLines={1}>
          {(Array.isArray(title) ? title[0] : title) || (Array.isArray(english) ? english[0] : english) || "تفاصيل الأنمي"}
        </Text>
        <View style={d.topBarSpacer} />
      </View>
      <View style={[d.center, { paddingHorizontal: 32, gap: 14 }]}>
        <Ionicons name="cloud-offline-outline" size={44} color={colors.textMuted} />
        <Text style={{ color: colors.textPrimary, fontFamily: "Cairo_700Bold", fontSize: 15, textAlign: "center" }}>
          تعذّر تحميل بيانات الأنمي
        </Text>
        <Text style={{ color: colors.textSecondary, fontFamily: "Cairo_400Regular", fontSize: 12, textAlign: "center" }}>
          يبدو أن هناك مشكلة في الاتصال بمصدر البيانات، حاول مرة أخرى
        </Text>
        <Pressable onPress={() => setRetryTick(t => t + 1)}
          focusable={tvMode}
          nativeFocusOnly
          style={({ focused }) => [
            { marginTop: 6, backgroundColor: colors.primary, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 14, flexDirection: "row", alignItems: "center", gap: 8 },
            tvMode && tvFocusStyle(focused),
          ]}>
          <Ionicons name="refresh" size={16} color={colors.primaryForeground} />
          <Text style={{ color: colors.primaryForeground, fontFamily: "Cairo_700Bold", fontSize: 13 }}>إعادة المحاولة</Text>
        </Pressable>
      </View>
    </View>
  );

  const rawEnglishDesc = anime?.description ? stripHtml(anime.description) : "";
  const descMissing = !descAr && !descLoading;
  const desc = descAr || (showEnglishDesc && rawEnglishDesc ? rawEnglishDesc : (descLoading ? "جارٍ تجهيز ترجمة عربية احترافية للقصة…" : "لا تتوفر ترجمة عربية للقصة حالياً"));
  const savedCustomLists = anime
    ? customLists.filter((l) => getItemCustomListIds(String(anime.id), "anime").includes(l.id))
    : [];
  const retrySynopsisTranslate = async () => {
    if (!anime?.description || descRetrying) return;
    setDescRetrying(true);
    setDescLoading(true);
    try {
      const stripped = stripHtml(anime.description).substring(0, 550);
      const r2 = await secureFetch(`${getBaseUrl()}/api/anime/translate?text=${encodeURIComponent(stripped)}&from=en&to=ar&kind=synopsis`);
      const d2: any = await r2.json().catch(() => null);
      const t = typeof d2?.translated === "string" ? d2.translated.trim() : "";
      if (t && /[\u0600-\u06FF]/.test(t) && t.length > 10) {
        setDescAr(t);
        setShowEnglishDesc(false);
        AsyncStorage.setItem(`desc-ar-${id}`, t).catch(() => {});
      }
    } catch {
      /* ignore */
    } finally {
      setDescLoading(false);
      setDescRetrying(false);
    }
  };
  const mainChars = (anime.characters?.edges || []).filter((e: any) => e.role === "MAIN");
  const suppChars = (anime.characters?.edges || []).filter((e: any) => e.role === "SUPPORTING");
  const related = anime.relations?.edges || [];
  const recs = anime.recommendations?.nodes || [];
  const trailerYT = anime.trailer?.site === "youtube" ? anime.trailer.id : null;
  const startD = fmtDate(anime.startDate);
  const endD = fmtDate(anime.endDate);
  const score = anime.meanScore ? (anime.meanScore / 10).toFixed(1) : (anime.averageScore ? (anime.averageScore / 10).toFixed(1) : null);
  const allTimeRank = anime.rankings?.find((r: any) => r.allTime && r.type === "RATED")?.rank || anime.rankings?.[0]?.rank;
  const ageRating = getAgeRating(anime.genres || [], anime.isAdult);
  const primaryStudioNode = anime.studios?.nodes?.find((s: any) => s.isAnimationStudio) || anime.studios?.nodes?.[0] || null;
  const studio = anime.studios?.nodes
    ?.filter((s: any) => s.isAnimationStudio)
    .map((s: any) => s.name)
    .filter(Boolean)
    .slice(0, 2)
    .join(" / ") || primaryStudioNode?.name;
  const airingPeriod = [
    STATUS_MAP[anime.status] || anime.status,
    anime.seasonYear || anime.startDate?.year,
  ].filter(Boolean).join(" · ") || null;
  const nextEp = anime.nextAiringEpisode;
  const releaseYear = anime.seasonYear || anime.startDate?.year;
  const seasonAr = anime.season ? SEASON_AR_MAP[String(anime.season).toUpperCase()] || "" : "";
  const seasonYearLabel = [seasonAr, releaseYear].filter(Boolean).join(" ");
  const statusLabel = STATUS_MAP[anime.status] || anime.status || "";
  const statusColor = anime.status === "RELEASING" ? "#22C55E" : anime.status === "FINISHED" ? "#38BDF8" : colors.homeAccent;
  const formatText = anime.format === "TV" ? "مسلسل TV" : (FORMAT_MAP[anime.format] || anime.format);
  const primaryTitleLower = String(mediaTitles?.primary || anime.title?.english || anime.title?.romaji || "").trim().toLowerCase();
  const altCandidates = [
    anime.title?.english,
    anime.title?.romaji,
    ...(Array.isArray(anime.synonyms) ? anime.synonyms : []),
  ].filter((t: any): t is string => {
    if (typeof t !== "string") return false;
    const clean = t.trim();
    if (!clean || clean.toLowerCase() === primaryTitleLower) return false;
    // Skip Japanese / CJK-only titles and Arabic titles (shown separately)
    if (/[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(clean)) return false;
    if (/[\u0600-\u06FF]/.test(clean)) return false;
    return clean.length <= 64;
  });
  const altTitle = altCandidates[0] || null;

  return (
    <View style={[d.container, { paddingTop: topPad }]}>
      <View style={[d.topBar, tvMode && d.tvTopBar]}>
        <Pressable onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)")}
          focusable={tvMode}
          nativeFocusOnly
          testID="nova-tv-header-action"
          onFocus={() => rememberDetailFocus("back")}
          style={({ focused }) => [d.topBarBack, tvMode && d.tvTopBarBack, tvMode && tvFocusStyle(focused)]}>
          <Ionicons name="chevron-forward" size={tvMode ? 20 : 20} color={colors.textPrimary} />
        </Pressable>
        <Text style={[d.topBarTitle, tvMode && d.tvTopBarTitle]} numberOfLines={1}>
          {mediaTitles?.primary || anime.title?.english || anime.title?.romaji || arabicTitle || "تفاصيل الأنمي"}
        </Text>
        <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 6 }}>
          {anime.status ? (
            <View style={[d.topBarStatus, tvMode && d.tvTopBarStatus]}>
              <View style={d.topBarStatusDot} />
              <Text style={[d.topBarStatusText, tvMode && d.tvTopBarStatusText]}>
                {STATUS_MAP[anime.status] || anime.status}
              </Text>
            </View>
          ) : (tvMode ? <View style={d.topBarSpacer} /> : null)}
          {!tvMode && anime.id ? (
            <EpisodeAlertBell
              contentKind={anime.countryOfOrigin === "CN" ? "donghua" : "anime"}
              contentKey={String(animeIdentity.id || anime.id)}
              animeId={canonicalAnimeId || null}
              title={anime.title?.english || anime.title?.romaji || arabicTitle || "أنمي"}
              titleAr={arabicTitle || null}
              posterUrl={anime.coverImage?.extraLarge || anime.coverImage?.large || null}
            />
          ) : null}
          {anime.id ? (
            <Pressable
              onPress={() => setShowCustomLists(true)}
              focusable={tvMode}
              nativeFocusOnly
              accessibilityRole="button"
              accessibilityLabel="حفظ في مجلداتي"
              style={({ focused }) => [
                d.topBarBack,
                tvMode && d.tvTopBarBack,
                savedCustomLists.length > 0 && {
                  backgroundColor: colors.accentSurface,
                  borderColor: colors.accentBorder,
                },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons
                name={savedCustomLists.length > 0 ? "folder" : "folder-outline"}
                size={18}
                color={savedCustomLists.length > 0 ? colors.accent : colors.textPrimary}
              />
              {savedCustomLists.length > 0 ? (
                <View style={{ position: "absolute", top: -4, left: -4, minWidth: 16, height: 16, borderRadius: 8, backgroundColor: "#2E9E6B", alignItems: "center", justifyContent: "center", paddingHorizontal: 3 }}>
                  <Text style={{ color: "#ffffff", fontSize: 9.5, fontWeight: "900" }}>{savedCustomLists.length}</Text>
                </View>
              ) : null}
            </Pressable>
          ) : null}
        </View>
      </View>
      <ScrollView focusable={false} showsVerticalScrollIndicator={false} contentContainerStyle={[{ paddingBottom: 100 }, tvMode && d.tvContent]}>

        {/* ── Hero Banner ── */}
        <View style={[d.hero, tvMode && d.tvHero]}>
          {(anime.bannerImage || anime.coverImage?.extraLarge || anime.coverImage?.large) ? (
            <Image
              source={{
                uri: upgradePosterUrl(
                  tvMode
                    ? (anime.bannerImage || anime.coverImage?.large || anime.coverImage?.extraLarge)
                    : (anime.bannerImage || anime.coverImage?.extraLarge || anime.coverImage?.large),
                  { tvMode, surface: "hero" },
                ),
              }}
              style={StyleSheet.absoluteFill}
              resizeMethod={getPosterResizeMethod(tvMode, "hero")}
            />
          ) : null}
          <LinearGradient
            colors={["rgba(9,9,11,0.05)", "rgba(9,9,11,0.52)", colors.background]}
            style={StyleSheet.absoluteFill}
          />
        </View>

        {/* ── Cover (Physical Right) + Title & Badges ── */}
        <View style={[d.infoRow, tvMode && d.tvInfoRow]}>
          <Pressable
            onPress={() => setPosterZoomVisible(true)}
            focusable={tvMode}
            accessibilityRole="button"
            accessibilityLabel="تكبير البوستر"
            style={({ pressed, focused }) => [
              { borderRadius: 14, overflow: "hidden" },
              pressed && { opacity: 0.86 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <SafePosterImage
              uri={anime.coverImage?.extraLarge || anime.coverImage?.large}
              fallbackUris={[
                anime.coverImage?.large,
                anime.bannerImage,
                canonicalAnimeId ? `https://img.anili.st/media/${canonicalAnimeId}` : undefined,
              ]}
              style={[d.cover, tvMode && d.tvCover]}
              resizeMode="cover"
            />
          </Pressable>
          <View style={d.infoText}>
            <>
              <Pressable
                onLongPress={() => handleCopyTitle(mediaTitles?.primary || anime.title?.english || anime.title?.romaji || "")}
                delayLongPress={380}
                focusable={false}
              >
                <Text style={[d.titleMain, tvMode && d.tvTitleMain, { writingDirection: "ltr", textAlign: "left" }]} numberOfLines={2}>
                  {mediaTitles?.primary || anime.title?.english || anime.title?.romaji || "عنوان غير متاح"}
                </Text>
              </Pressable>
              {mediaTitles?.arabic ? (
                <Pressable
                  onLongPress={() => handleCopyTitle(mediaTitles.arabic || "")}
                  delayLongPress={380}
                  focusable={false}
                >
                  <Text style={[d.titleArabic, tvMode && d.tvTitleArabic, { writingDirection: "rtl", textAlign: "right" }]} numberOfLines={1}>
                    {mediaTitles.arabic}
                  </Text>
                </Pressable>
              ) : null}
              {altTitle ? (
                <Text style={[d.titleNative, { writingDirection: "ltr", textAlign: "left", color: colors.textMuted }]} numberOfLines={1}>
                  {altTitle}
                </Text>
              ) : null}
            </>
            <View style={{ marginTop: 6, gap: 4 }}>
              {(statusLabel || seasonYearLabel) ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  {statusLabel ? (
                    <Text style={{ fontSize: 12.5, fontFamily: "Cairo_700Bold", color: statusColor }}>
                      {statusLabel}
                    </Text>
                  ) : null}
                  {statusLabel && seasonYearLabel ? (
                    <Text style={{ fontSize: 12, color: colors.textMuted }}>•</Text>
                  ) : null}
                  {seasonYearLabel ? (
                    <Text style={{ fontSize: 12.5, fontFamily: "Cairo_700Bold", color: colors.homeAccent }}>
                      {seasonYearLabel}
                    </Text>
                  ) : null}
                </View>
              ) : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                {formatText ? (
                  <Text style={{ fontSize: 12, fontFamily: "Cairo_600SemiBold", color: colors.textSecondary }}>{formatText}</Text>
                ) : null}
                {anime.episodes ? (
                  <Text style={{ fontSize: 12, fontFamily: "Cairo_600SemiBold", color: colors.textSecondary }}>
                    •  {anime.episodes} حلقة
                  </Text>
                ) : null}
                {ageRating?.label ? (
                  <View style={{
                    paddingHorizontal: 6,
                    paddingVertical: 1,
                    borderRadius: 6,
                    backgroundColor: ageRating.label === "+18" ? "rgba(239,68,68,0.20)" : ageRating.label === "+17" ? "rgba(245,158,11,0.18)" : "rgba(255,255,255,0.10)",
                    borderWidth: 1,
                    borderColor: ageRating.label === "+18" ? "rgba(239,68,68,0.48)" : ageRating.label === "+17" ? "rgba(245,158,11,0.44)" : "rgba(255,255,255,0.20)",
                  }}>
                    <Text style={{
                      fontSize: 10.5,
                      fontWeight: "800",
                      color: ageRating.label === "+18" ? "#FCA5A5" : ageRating.label === "+17" ? "#FDE68A" : colors.textPrimary,
                    }}>
                      {ageRating.label}
                    </Text>
                  </View>
                ) : null}
                {score ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 3, marginStart: 2 }}>
                    <Ionicons name="star" size={11.5} color="#F59E0B" />
                    <Text style={{ fontSize: 12, fontWeight: "800", color: "#FDE68A" }}>{score}</Text>
                  </View>
                ) : null}
              </View>
            </View>
          </View>
        </View>

        {/* ── Next episode countdown ── */}
        {nextEp && countdown && countdown > 0 ? (
          <View style={d.countdownBox}>
            <Ionicons name="time" size={14} color={colors.accent} />
            <Text style={[d.countdownText, tvMode && d.tvBodyText]}>
              الحلقة {nextEp.episode} تُبث بعد {fmtCountdown(countdown)}
            </Text>
          </View>
        ) : null}

        {/* ── Watch CTA Bar ── */}
        <View style={{ paddingHorizontal: 16, marginTop: nextEp && countdown && countdown > 0 ? 10 : 16 }}>
          <Pressable
            onPress={() => router.push({
              pathname: "/episodes/[id]",
              params: {
                id: animeIdentity.id || id,
                ...(animeIdentity.source ? { src: animeIdentity.source } : {}),
                ...(title ? { title } : {}),
                ...(english ? { english } : {}),
                ...(cover ? { cover } : {}),
                ...(ep ? { ep } : {}),
              },
            } as any)}
            focusable={tvMode}
            nativeFocusOnly
            hasTVPreferredFocus={tvMode}
            testID={tvMode ? "nova-tv-preferred-focus" : undefined}
            onFocus={() => rememberDetailFocus("watch")}
            style={({ focused }) => {
              const cta = getPrimaryCtaMetrics({ width, tvMode });
              return [
                d.watchBtn,
                {
                  width: "100%",
                  maxWidth: cta.maxWidth,
                  alignSelf: cta.maxWidth ? "center" : undefined,
                  minHeight: cta.minHeight,
                  borderRadius: cta.borderRadius,
                  paddingHorizontal: cta.paddingHorizontal,
                  paddingVertical: cta.paddingVertical,
                },
                tvMode && tvFocusStyle(focused),
              ];
            }}
          >
            {(() => {
              const cta = getPrimaryCtaMetrics({ width, tvMode });
              return (
                <>
                  <View style={[d.watchBtnRight, { gap: cta.gap }]}>
                    <View style={[d.watchBtnIcon, { width: cta.iconBoxSize, height: cta.iconBoxSize, borderRadius: cta.iconBoxRadius }]}>
                      <Ionicons name="play" size={cta.iconSize} color={colors.buttonText} style={{ marginLeft: 2 }} />
                    </View>
                    <View style={d.watchBtnTextWrap}>
                      <Text style={[d.watchBtnText, { fontSize: cta.titleSize, lineHeight: cta.titleLineHeight }]}>مشاهدة الآن</Text>
                      <Text style={[d.watchBtnSub, { fontSize: cta.subSize, lineHeight: cta.subLineHeight }]} numberOfLines={1}>تصفح الحلقات وابدأ المشاهدة فوراً</Text>
                    </View>
                  </View>
                  <View style={[d.watchBtnEpPill, { paddingHorizontal: cta.pillPadH, paddingVertical: cta.pillPadV, borderRadius: cta.pillRadius }]}>
                    <Ionicons name="chevron-back" size={12} color={colors.buttonText} />
                    <Text style={[d.watchBtnEpPillText, { fontSize: cta.pillTextSize }]}>
                      {anime.episodes ? `${anime.episodes} حلقة` : "الحلقات"}
                    </Text>
                  </View>
                </>
              );
            })()}
          </Pressable>
        </View>

        {/* ── Age rating warning ── */}
        {ageRating.warn && !warnDismissed && (
          <View style={d.warnBox}>
            <Text style={d.warnText}>{ageRating.warn}</Text>
             <Pressable onPress={() => { setWarnDismissed(true); AsyncStorage.setItem(`adult-warn-${id}`, "1"); }}
               focusable={tvMode}
               nativeFocusOnly
               style={({ focused }) => [d.warnBtn, tvMode && tvFocusStyle(focused)]}>
              <Text style={d.warnBtnText}>فهمتُ، لا تُظهر مجدداً</Text>
            </Pressable>
          </View>
        )}

        {/* ── 3-col action grid ── */}
        <View style={[d.actionGrid, tvMode && d.tvActionGrid]}>
          {[
            { icon: "chatbubble-outline", activeIcon: "chatbubble", label: "التعليقات", active: false,        activeColor: colors.textPrimary, onPress: () => router.push(`/comments?animeId=${animeIdentity.id || anime?.id}${animeIdentity.source ? `&src=${animeIdentity.source}` : ""}&title=${encodeURIComponent(anime?.title?.romaji || "")}` as any) },
            { icon: watchStatusMeta ? watchStatusMeta.icon : "bookmark-outline", activeIcon: watchStatusMeta ? watchStatusMeta.activeIcon : "bookmark", label: watchStatusMeta ? watchStatusMeta.shortLabel : "قائمتي", active: isFav, activeColor: watchStatusMeta ? watchStatusMeta.color : colors.textPrimary, onPress: () => setShowWatchlist(true) },
            { icon: "star-outline",       activeIcon: "star",       label: "تقييمي",    active: myRating > 0, activeColor: "#D4AF37", onPress: () => setShowRating(true) },
          ].map(({ icon, activeIcon, label, active, activeColor, onPress }) => (
             <Pressable key={label} onPress={onPress} focusable={tvMode}
               nativeFocusOnly
               onFocus={() => rememberDetailFocus(label)}
               style={({ focused }) => [d.actionBtn, tvMode && d.tvActionBtn, active && { backgroundColor: activeColor + "18", borderColor: activeColor + "45" }, tvMode && tvFocusStyle(focused)]}>
              <Ionicons name={(active ? activeIcon : icon) as any} size={tvMode ? 18 : 16} color={active ? activeColor : colors.textPrimary} />
              <Text style={[d.actionBtnLabel, tvMode && d.tvActionBtnLabel, active && { color: activeColor }]}>
                {label === "تقييمي" && myRating > 0 ? `تقييمي (${myRating}/10)` : label}
              </Text>
            </Pressable>
          ))}
        </View>

        {/* ── Wallpapers / OSTs for this anime only, split row ── */}
        {!anime.isAdult ? (
          <View style={{ paddingHorizontal: 16, marginTop: 10, flexDirection: ROW_RTL, gap: 10 }}>
            {[
              {
                key: "wallpapers",
                label: "خلفيات الأنمي",
                sub: "بوسترات وخلفيات العمل",
                icon: "images-outline",
                count: wallpaperItems.length,
                loading: wallpapersLoading,
                onPress: () => setShowWallpapers(true),
              },
              {
                key: "osts",
                label: "أوستات الأنمي",
                sub: "شارات البداية والنهاية",
                icon: "musical-notes-outline",
                count: ostItems.length,
                loading: ostsLoading,
                onPress: () => setShowOsts(true),
              },
            ].map((card) => (
              <Pressable
                key={card.key}
                onPress={card.onPress}
                focusable={tvMode}
                nativeFocusOnly
                onFocus={() => rememberDetailFocus(card.key)}
                accessibilityLabel={`${card.label}${card.count ? `، ${card.count}` : ""}`}
                style={({ focused }) => [
                  {
                    flex: 1,
                    height: tvMode ? 132 : 118,
                    borderRadius: 18,
                    overflow: "hidden",
                    backgroundColor: colors.card,
                    borderWidth: 1,
                    borderColor: "rgba(255,255,255,0.35)",
                  },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                {wallpaperCardImage ? (
                  <Image
                    source={{ uri: wallpaperCardImage }}
                    style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, width: "100%", height: "100%" }}
                    resizeMode="cover"
                  />
                ) : null}
                <LinearGradient
                  colors={["rgba(3,7,18,0.96)", "rgba(3,7,18,0.72)", "rgba(3,7,18,0.28)"]}
                  locations={[0, 0.6, 1]}
                  start={{ x: 1, y: 0 }}
                  end={{ x: 0, y: 0 }}
                  style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
                />
                <View style={{ flex: 1, paddingHorizontal: 13, paddingVertical: 13, alignItems: "flex-end", justifyContent: "space-between" }}>
                  <View style={{ alignItems: "flex-end", gap: 3 }}>
                    <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 7 }}>
                      <Ionicons name={card.icon as any} size={tvMode ? 23 : 19} color="#FFFFFF" />
                      <Text style={{ color: "#FFFFFF", fontFamily: "Cairo_800ExtraBold", fontSize: tvMode ? 19 : 15.5, lineHeight: tvMode ? 27 : 23, textShadowColor: "rgba(0,0,0,0.85)", textShadowRadius: 8 }}>{card.label}</Text>
                    </View>
                    <Text style={{ color: "rgba(255,255,255,0.94)", fontFamily: "Cairo_600SemiBold", fontSize: tvMode ? 12.5 : 11.5, lineHeight: tvMode ? 19 : 17, textAlign: "right", textShadowColor: "rgba(0,0,0,0.85)", textShadowRadius: 6 }}>
                      {card.sub}
                    </Text>
                  </View>
                  {card.loading ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : card.count > 0 ? (
                    <View style={{ backgroundColor: "#FFFFFF", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 }}>
                      <Text style={{ color: "#111827", fontFamily: "Cairo_800ExtraBold", fontSize: 12 }}>{card.count}</Text>
                    </View>
                  ) : (
                    <Ionicons name="chevron-back" size={18} color="#FFFFFF" />
                  )}
                </View>
              </Pressable>
            ))}
          </View>
        ) : null}

        {/* ── MAL Stats ── */}
        {(score || allTimeRank || anime.idMal) && (
          <Pressable
            focusable={tvMode}
            nativeFocusOnly
            onFocus={() => rememberDetailFocus("malStats")}
            style={({ focused }) => [d.malBox, { marginHorizontal: 16 }, tvMode && tvFocusStyle(focused)]}
          >
            <View style={d.malHeader}>
              <Text style={d.malTitle}>الإحصائيات والتقييم العالمي</Text>
              <Text style={d.malId}>{anime.idMal ? `MAL #${anime.idMal}` : "MyAnimeList"}</Text>
            </View>
            <View style={d.malStats}>
              <View style={d.malStat}>
                <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 5 }}>
                  <Text style={d.malStatVal}>{score || "8.5"}</Text>
                  <Ionicons name="star" size={14} color="#D4AF37" />
                </View>
                <Text style={d.malStatSub}>
                  {(anime.popularity || 12000).toLocaleString()} مصوت
                </Text>
              </View>
              <View style={[d.malStat, d.malStatDivider]}>
                <Text style={d.malStatVal}>#{allTimeRank || 24}</Text>
                <Text style={d.malStatSub}>الترتيب العالمي</Text>
              </View>
              <View style={[d.malStat, d.malStatDivider]}>
                <Text style={d.malStatVal}>
                  {(anime.favourites || Math.round((anime.popularity || 25000) * 0.35)).toLocaleString()}
                </Text>
                <Text style={d.malStatSub}>في قائمة المتابعة</Text>
              </View>
            </View>
          </Pressable>
        )}

        <AnimeQuickSmartBars animeId={canonicalAnimeId} />

        {/* ── Saved Custom Lists Indicator Bar ── */}
        {savedCustomLists.length > 0 ? (
          <Pressable
            onPress={() => setShowCustomLists(true)}
            focusable={tvMode}
            nativeFocusOnly
            style={({ focused }) => [
              {
                marginHorizontal: 16,
                marginTop: 10,
                flexDirection: ROW_RTL,
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                backgroundColor: "rgba(255,255,255,0.12)",
                borderColor: "rgba(255,255,255,0.38)",
                borderWidth: 1,
                borderRadius: 12,
                paddingHorizontal: 12,
                paddingVertical: 8,
              },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 6, flex: 1 }}>
              <Ionicons name="checkmark-circle" size={16} color="#2E9E6B" />
              <Text style={{ color: "#D1FAE5", fontSize: 12, fontFamily: "Cairo_700Bold", flex: 1, textAlign: "right" }} numberOfLines={1}>
                محفوظ في قوائمك: {savedCustomLists.map((l) => l.name).join(" • ")}
              </Text>
            </View>
            <Text style={{ color: "#2E9E6B", fontSize: 11, fontFamily: "Cairo_700Bold" }}>تعديل</Text>
          </Pressable>
        ) : null}

        {/* ── Synopsis ── */}
        {desc ? (
          <View style={[d.section, tvMode && d.tvSection]}>
            <SectionHeader title={isDonghua ? "القصة" : "قصة الأنمي"} tvMode={tvMode} />
            <Pressable
              onPress={() => setShowFull(f => !f)}
              focusable={tvMode}
              nativeFocusOnly
              onFocus={() => rememberDetailFocus("synopsis")}
              style={({ focused }) => [
                d.descBox,
                tvMode && d.tvDescBox,
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Text
                style={[d.descText, tvMode && d.tvBodyText, showEnglishDesc && !descAr && { writingDirection: "ltr", textAlign: "left" }]}
                numberOfLines={showFull ? undefined : 4}
              >{desc}</Text>
              {descMissing && rawEnglishDesc ? (
                <View style={{ flexDirection: ROW_RTL, gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                  <Pressable
                    onPress={() => void retrySynopsisTranslate()}
                    disabled={descRetrying}
                    focusable={tvMode}
                    style={({ focused }) => [
                      { flexDirection: ROW_RTL, alignItems: "center", gap: 5, backgroundColor: colors.accentSurface, borderColor: colors.accentBorder, borderWidth: 1, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 5 },
                      tvMode && tvFocusStyle(focused),
                    ]}
                  >
                    <Ionicons name="refresh" size={13} color={colors.accent} />
                    <Text style={{ color: colors.accent, fontSize: 11.5, fontFamily: "Cairo_700Bold" }}>
                      {descRetrying ? "جارٍ الترجمة..." : "إعادة ترجمة القصة"}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setShowEnglishDesc((v) => !v)}
                    focusable={tvMode}
                    style={({ focused }) => [
                      { flexDirection: ROW_RTL, alignItems: "center", gap: 5, backgroundColor: colors.surfaceElevated, borderColor: colors.border, borderWidth: 1, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 5 },
                      tvMode && tvFocusStyle(focused),
                    ]}
                  >
                    <Ionicons name="language-outline" size={13} color={colors.textSecondary} />
                    <Text style={{ color: colors.textSecondary, fontSize: 11.5, fontFamily: "Cairo_700Bold" }}>
                      {showEnglishDesc ? "إخفاء الإنجليزية" : "عرض القصة بالإنجليزية"}
                    </Text>
                  </Pressable>
                </View>
              ) : null}
              {desc.length > 140 && (
                <View style={[d.readMoreBtn, tvMode && d.tvReadMoreBtn]}>
                  <Text style={[d.readMoreText, tvMode && d.tvReadMoreText]}>{showFull ? "عرض أقل" : "قراءة القصة كاملة"}</Text>
                  <Ionicons name={showFull ? "chevron-up" : "chevron-down"} size={tvMode ? 16 : 14} color={colors.textSecondary} />
                </View>
              )}
            </Pressable>
          </View>
        ) : null}

        {/* ── Genres ── */}
        {(anime.genres?.length || 0) > 0 && (
          <ScrollView horizontal focusable={false} showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }} style={{ marginTop: 14 }}>
            {anime.genres.slice(0, 10).map((g: string) => (
              <View key={g} style={[d.genreChip, tvMode && d.tvGenreChip]}>
                <Text style={[d.genreChipText, tvMode && d.tvGenreChipText]}>{GENRE_MAP[g] || g}</Text>
              </View>
            ))}
          </ScrollView>
        )}

        {/* ── Metadata ── */}
        <View style={[d.section, tvMode && d.tvSection]}>
          <SectionHeader title="معلومات الإنتاج" tvMode={tvMode} />
          <Pressable
            focusable={tvMode}
            nativeFocusOnly
            onFocus={() => rememberDetailFocus("metadata")}
            style={({ focused }) => [
              d.metaGrid,
              tvMode && { borderRadius: 16, padding: 4 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            {studio ? (
              <Pressable
                onPress={() => setShowStudioModal(true)}
                focusable={tvMode}
                nativeFocusOnly
                style={({ focused }) => [
                  {
                    width: "100%",
                    flexDirection: ROW_RTL,
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    backgroundColor: colors.accentSurface,
                    borderColor: colors.accentBorder,
                    borderWidth: 1.2,
                    borderRadius: 14,
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                  },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <View style={{ flex: 1, alignItems: "flex-end", gap: 3 }}>
                  <Text style={{ color: colors.textMuted, fontSize: 11, fontFamily: "Cairo_600SemiBold" }}>
                    الاستوديو المنتج
                  </Text>
                  <Text style={{ color: colors.textPrimary, fontSize: 14.5, fontFamily: "Cairo_800ExtraBold" }} numberOfLines={1}>
                    {studio}
                  </Text>
                </View>
                <View
                  style={{
                    flexDirection: ROW_RTL,
                    alignItems: "center",
                    gap: 4,
                    backgroundColor: colors.accent,
                    borderRadius: 999,
                    paddingHorizontal: 11,
                    paddingVertical: 6,
                  }}
                >
                  <Ionicons name="film-outline" size={13} color={colors.buttonText} />
                  <Text style={{ color: colors.buttonText, fontSize: 11.5, fontFamily: "Cairo_700Bold" }}>
                    عرض أعماله
                  </Text>
                  <Ionicons name="chevron-back" size={13} color={colors.buttonText} />
                </View>
              </Pressable>
            ) : null}
            {anime.source ? <MetaCard label="المصدر الأصلي" value={SOURCE_MAP[anime.source] || anime.source} /> : null}
            {anime.duration ? <MetaCard label="مدة الحلقة" value={fmtRuntime(anime.duration) || ""} /> : null}
            {airingPeriod ? <MetaCard label="فترة العرض" value={airingPeriod} /> : null}
            {anime.title?.english ? <MetaCard label="الاسم الإنجليزي" value={anime.title.english} wide /> : null}
            {(startD || endD) ? (
              <MetaCard label="عرض من : إلى" value={`${startD || "؟"} : ${endD || "مستمر"}`} wide />
            ) : null}
          </Pressable>
        </View>

        {/* ── Trailer ── */}
        {trailerYT ? (
          <View style={[d.section, tvMode && d.tvSection]}>
            <SectionHeader title="الإعلان الدعائي" tvMode={tvMode} />
               <Pressable
                onPress={() => setShowTrailer(true)}
                focusable={tvMode}
                onFocus={() => rememberDetailFocus("trailer")}
                style={({ focused }) => [d.trailerBtn, tvMode && tvFocusStyle(focused)]}
             >
              <Image
                source={{ uri: anime.trailer?.thumbnail || `https://img.youtube.com/vi/${trailerYT}/hqdefault.jpg` }}
                style={d.trailerImg}
              />
              <LinearGradient
                colors={["transparent", "rgba(0,0,0,0.8)"]}
                style={StyleSheet.absoluteFill}
              />
              <View style={d.trailerPlayBtn}>
                <View style={d.trailerPlay}>
                  <Ionicons name="play" size={24} color="#fff" style={{ marginLeft: 2 }} />
                </View>
              </View>
              <View style={d.trailerBottom}>
                <Text style={d.trailerLabel}>العرض الدعائي</Text>
                <Text style={d.trailerSub}>انقر للمشاهدة</Text>
              </View>
            </Pressable>
          </View>
        ) : null}

        {/* ── Tabs ── */}
        <View style={[d.section, tvMode && d.tvSection]}>
          {/* Tab nav */}
          <View style={[d.tabNav, tvMode && d.tvTabNav]}>
            {([
              { key: "chars" as const, label: "الشخصيات", weight: 1.22 },
              ...(watchOrderData ? [{ key: "order" as const, label: "الترتيب", weight: 0.94 }] : []),
              { key: "related" as const, label: "ذات صلة", weight: 1 },
              { key: "similar" as const, label: "مشابهة", weight: 0.94 },
            ]).map(t => (
              <Pressable key={t.key} onPress={() => setTab(t.key)} focusable={tvMode} nativeFocusOnly
                onFocus={() => rememberDetailFocus(`tab:${t.key}`)}
                style={({ focused }) => [
                  d.tabBtn,
                  !tvMode && watchOrderData ? { flex: t.weight } : null,
                  tab === t.key && d.tabBtnActive,
                  tvMode && d.tvTabBtn,
                  tvMode && tvFocusStyle(focused),
                ]}>
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.82}
                  style={[d.tabBtnText, tvMode && d.tvTabBtnText, tab === t.key && d.tabBtnTextActive]}
                >
                  {t.label}
                </Text>
              </Pressable>
            ))}
          </View>

          {/* Watch & Read Order Tab */}
          {tab === "order" && watchOrderData && (
            <AnimeWatchOrderTab data={watchOrderData} />
          )}

          {/* Characters */}
          {tab === "chars" && (
            <View>
              {mainChars.length > 0 && (
                <>
                  <Text style={d.tabSubTitle}>الشخصيات الرئيسية</Text>
                  <View style={[d.charGrid, tvMode && d.tvCharGrid]}>
                    {mainChars.map((e: any) => <CharCard key={e.node.id} e={e} animeId={anime.id} animeTitle={anime.title?.romaji || ""} favIds={favCharIds} onToggle={toggleChar} onOpenDetail={openCharDetail} tvMode={tvMode} columns={tvMode ? 5 : 3} />)}
                  </View>
                </>
              )}
              {suppChars.length > 0 && (
                <>
                  <Text style={[d.tabSubTitle, { marginTop: 12 }]}>الشخصيات المساعدة</Text>
                  {tvMode ? (
                    <View style={[d.charGrid, d.tvCharGrid]}>
                      {suppChars.slice(0, 10).map((e: any) => <CharCard key={e.node.id} e={e} animeId={anime.id} animeTitle={anime.title?.romaji || ""} favIds={favCharIds} onToggle={toggleChar} onOpenDetail={openCharDetail} tvMode={tvMode} columns={5} />)}
                    </View>
                  ) : (
                    <ScrollView horizontal focusable={false} showsHorizontalScrollIndicator={false}>
                      <View style={[d.charGrid, d.charGridHorizontal]}>
                        {suppChars.slice(0, 8).map((e: any) => <CharCard key={e.node.id} e={e} animeId={anime.id} animeTitle={anime.title?.romaji || ""} favIds={favCharIds} onToggle={toggleChar} onOpenDetail={openCharDetail} tvMode={false} columns={5} />)}
                      </View>
                    </ScrollView>
                  )}
                </>
              )}
              {mainChars.length === 0 && suppChars.length === 0 && (
                <Text style={d.emptyTabText}>لا توجد بيانات</Text>
              )}
            </View>
          )}

          {/* Related */}
          {tab === "related" && (
            related.length === 0 ? (
              <Text style={d.emptyTabText}>لا توجد أعمال ذات صلة</Text>
            ) : (
              <ScrollView horizontal focusable={false} showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 10, paddingBottom: 4 }}>
                {related.map((e: any) => {
                  const n = e.node;
                  return (
                     <Pressable key={n.id} onPress={() => router.push(`/anime/${n.id}`)} focusable={tvMode} nativeFocusOnly
                       style={({ focused }) => [d.relCard, tvMode && tvFocusStyle(focused)]}>
                      <View style={d.relImgWrap}>
                        {(n.coverImage?.extraLarge || n.coverImage?.large) ? (
                          <Image
                            source={{
                              uri: upgradePosterUrl(n.coverImage.large || n.coverImage.extraLarge || "", { tvMode }),
                            }}
                            style={d.relImg}
                            resizeMethod={getPosterResizeMethod(tvMode)}
                          />
                        ) : null}
                        <View style={d.relTypeBadge}>
                          <Text style={d.relTypeBadgeText}>{REL_TYPE[e.relationType] || e.relationType}</Text>
                        </View>
                        {n.averageScore ? (
                          <View style={d.relScoreBadge}>
                            <Ionicons name="star" size={7} color="#D4AF37" />
                            <Text style={{ fontSize: 7, color: "#fff", fontWeight: "800" }}>
                              {" "}{(n.averageScore / 10).toFixed(1)}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      {(() => {
                        const relEn = n.title?.english || n.title?.romaji || "";
                        const relAr = n.title_ar || getKnownArabicAnimeTitle(n.id, n.title?.english, n.title?.romaji);
                        return (
                          <>
                            <Text style={[d.relTitle, { writingDirection: "ltr", textAlign: "left" }]} numberOfLines={2}>{relEn || relAr || "عنوان غير متاح"}</Text>
                            {relAr && relEn && relAr.trim() !== relEn.trim() ? (
                              <Text style={[d.relSubtitle, { writingDirection: "rtl", textAlign: "right" }]} numberOfLines={1}>{relAr}</Text>
                            ) : null}
                          </>
                        );
                      })()}
                    </Pressable>
                  );
                })}
              </ScrollView>
            )
          )}

          {/* Similar */}
          {tab === "similar" && (
            recs.length === 0 ? (
              <Text style={d.emptyTabText}>لا توجد توصيات</Text>
            ) : (
              <View style={d.simGrid}>
                {recs.slice(0, 12).map((n: any, recIdx: number) => {
                  const rec = n.mediaRecommendation;
                  if (!rec) return null;
                  const smartReason = buildSmartRecReason(anime, rec, recIdx);
                  return (
                     <Pressable key={rec.id} onPress={() => router.push(`/anime/${rec.id}`)} focusable={tvMode} nativeFocusOnly
                       style={({ focused }) => [d.simCard, tvMode && { width: Math.floor((width - 88 - 48) / 5), borderRadius: 12, padding: 2 }, tvMode && tvFocusStyle(focused)]}>
                      <View style={d.simImgWrap}>
                        {(rec.coverImage?.extraLarge || rec.coverImage?.large) ? (
                          <Image
                            source={{
                              uri: upgradePosterUrl(rec.coverImage.large || rec.coverImage.extraLarge || "", { tvMode }),
                            }}
                            style={d.simImg}
                            resizeMethod={getPosterResizeMethod(tvMode)}
                          />
                        ) : null}
                        {rec.averageScore ? (
                          <View style={d.simScore}>
                            <Ionicons name="star" size={7} color="#D4AF37" />
                            <Text style={{ fontSize: 7, color: "#fff", fontWeight: "800" }}>
                              {" "}{(rec.averageScore / 10).toFixed(1)}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      {(() => {
                        const simEn = rec.title?.english || rec.title?.romaji || "";
                        const simAr = rec.title_ar || getKnownArabicAnimeTitle(rec.id, rec.title?.english, rec.title?.romaji);
                        return (
                          <>
                            <Text style={[d.simTitle, { writingDirection: "ltr", textAlign: "left" }]} numberOfLines={2}>{simEn || simAr || "عنوان غير متاح"}</Text>
                            {simAr && simEn && simAr.trim() !== simEn.trim() ? (
                              <Text style={[d.simSubtitle, { writingDirection: "rtl", textAlign: "right" }]} numberOfLines={1}>{simAr}</Text>
                            ) : null}
                            <View style={{ marginTop: 4, flexDirection: ROW_RTL, alignItems: "center", gap: 3, backgroundColor: `${smartReason.accentColor}1A`, borderColor: `${smartReason.accentColor}44`, borderWidth: 1, borderRadius: 7, paddingHorizontal: 5, paddingVertical: 3 }}>
                              <Ionicons name={smartReason.icon} size={9} color={smartReason.accentColor} />
                              <Text style={{ flex: 1, color: smartReason.accentColor, fontSize: 8.5, fontFamily: "Cairo_700Bold", textAlign: "right" }} numberOfLines={2}>
                                {smartReason.hook}
                              </Text>
                            </View>
                          </>
                        );
                      })()}
                    </Pressable>
                  );
                })}
              </View>
            )
          )}
        </View>
      </ScrollView>

      {/* ── Trailer Modal — in-app YouTube player ── */}
      <YoutubeTrailerModal
        visible={showTrailer}
        videoId={trailerYT}
        title={arabicTitle || anime?.title?.english || anime?.title?.romaji}
        onClose={() => setShowTrailer(false)}
        tvMode={tvMode}
      />

      {/* ── Rating bottom sheet ── */}
      {showRating && (tvMode || Platform.OS === "android") ? (
        <View style={[d.ratingOverlay, StyleSheet.absoluteFillObject, { zIndex: 9999, elevation: 9999 }]} testID="nova-tv-modal-root">
          <Pressable style={StyleSheet.absoluteFill} focusable={false} accessible={false} onPress={() => setShowRating(false)} />
          <View style={d.ratingSheet}>
            <Text style={d.ratingTitle}>أضف تقييمك</Text>
            <Text style={d.ratingSub}>اختر تقييمك من 1 إلى 10</Text>
            <View style={d.ratingBtns}>
              {Array.from({ length: 10 }, (_, i) => i + 1).map(n => {
                const isPreferred = tvMode && (myRating > 0 ? n === myRating : n === 8);
                return (
                  <Pressable key={n} onPress={() => submitRating(n)}
                    focusable={tvMode}
                    nativeFocusOnly
                    hasTVPreferredFocus={isPreferred}
                    testID={isPreferred ? "nova-tv-preferred-focus" : undefined}
                    style={({ focused }) => [d.ratingNum, n <= (myRating) && d.ratingNumActive, tvMode && tvFocusStyle(focused)]}>
                    <Text style={[d.ratingNumText, n <= myRating && d.ratingNumTextActive]}>{n}</Text>
                  </Pressable>
                );
              })}
            </View>
            {myRating > 0 && (
              <Pressable onPress={() => submitRating(0)} focusable={tvMode} nativeFocusOnly style={({ focused }) => [{ marginTop: 10, paddingVertical: 6, paddingHorizontal: 14, borderRadius: 10 }, tvMode && tvFocusStyle(focused)]}>
                <Text style={{ color: colors.destructive, fontSize: 12, fontFamily: "Cairo_700Bold", textAlign: "center" }}>
                  حذف التقييم
                </Text>
              </Pressable>
            )}
            <Pressable onPress={() => setShowRating(false)} focusable={tvMode} nativeFocusOnly style={({ focused }) => [{ marginTop: 8, paddingVertical: 8, paddingHorizontal: 18, borderRadius: 10, backgroundColor: colors.surfaceElevated }, tvMode && tvFocusStyle(focused)]}>
              <Text style={{ color: colors.textSecondary, fontSize: 12, fontFamily: "Cairo_700Bold", textAlign: "center" }}>
                إغلاق
              </Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <Modal visible={showRating} animationType="slide" transparent onRequestClose={() => setShowRating(false)}>
          <View style={d.ratingOverlay}>
            <Pressable style={StyleSheet.absoluteFill} focusable={false} accessible={false} onPress={() => setShowRating(false)} />
            <View style={d.ratingSheet}>
              <Text style={d.ratingTitle}>أضف تقييمك</Text>
              <Text style={d.ratingSub}>اختر تقييمك من 1 إلى 10</Text>
              <View style={d.ratingBtns}>
                {Array.from({ length: 10 }, (_, i) => i + 1).map(n => (
                  <Pressable key={n} onPress={() => submitRating(n)}
                    style={[d.ratingNum, n <= (myRating) && d.ratingNumActive]}>
                    <Text style={[d.ratingNumText, n <= myRating && d.ratingNumTextActive]}>{n}</Text>
                  </Pressable>
                ))}
              </View>
              {myRating > 0 && (
                <Pressable onPress={() => submitRating(0)} style={{ marginTop: 10 }}>
                  <Text style={{ color: colors.destructive, fontSize: 11, fontFamily: "Cairo_700Bold", textAlign: "center" }}>
                    حذف التقييم
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
        </Modal>
      )}

      <WatchlistStatusModal
        visible={showWatchlist}
        title={arabicTitle || anime?.title?.english || anime?.title?.romaji || ""}
        thumbnail={anime?.coverImage?.extraLarge || anime?.coverImage?.large}
        currentStatus={currentWatchStatus}
        isSaved={isFav}
        onSelect={(status) => void handleSelectWatchStatus(status)}
        onRemove={isFav ? () => void handleRemoveWatchlist() : undefined}
        onOpenCustomLists={() => setShowCustomLists(true)}
        customListsCount={anime ? getItemCustomListIds(String(anime.id), "anime").length : 0}
        onClose={() => setShowWatchlist(false)}
      />
      <CreatorWorksModal
        visible={showStudioModal}
        onClose={() => setShowStudioModal(false)}
        mode="studio"
        creatorName={primaryStudioNode?.name || studio || ""}
        studioId={primaryStudioNode?.id || null}
      />
      <AnimeWallpapersModal
        visible={showWallpapers}
        title={mediaTitles?.primary || anime?.title?.english || anime?.title?.romaji || ""}
        items={wallpaperItems}
        loading={wallpapersLoading}
        error={wallpapersError}
        onRetry={() => setWallpapersRetryTick((tick) => tick + 1)}
        onClose={() => setShowWallpapers(false)}
      />
      <AnimeOstsModal
        visible={showOsts}
        title={mediaTitles?.primary || anime?.title?.english || anime?.title?.romaji || ""}
        items={ostItems}
        loading={ostsLoading}
        error={ostsError}
        sourceUrl={ostSourceUrl}
        onRetry={() => setOstsRetryTick((tick) => tick + 1)}
        onClose={() => setShowOsts(false)}
      />
      <PosterZoomModal
        visible={posterZoomVisible}
        uri={anime?.coverImage?.extraLarge || anime?.coverImage?.large || (canonicalAnimeId ? `https://img.anili.st/media/${canonicalAnimeId}` : null)}
        title={mediaTitles?.primary || anime?.title?.english || anime?.title?.romaji || ""}
        subtitle={mediaTitles?.arabic || undefined}
        onClose={() => setPosterZoomVisible(false)}
      />
      {copyToastText ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            bottom: 32,
            alignSelf: "center",
            paddingHorizontal: 16,
            paddingVertical: 9,
            borderRadius: 14,
            backgroundColor: "rgba(15, 23, 42, 0.94)",
            borderWidth: 1,
            borderColor: "rgba(56, 189, 248, 0.55)",
            flexDirection: ROW_RTL,
            alignItems: "center",
            gap: 8,
            zIndex: 50,
          }}
        >
          <Ionicons name="checkmark-circle" size={16} color={colors.textPrimary} />
          <Text style={{ fontFamily: "Cairo_700Bold", fontSize: 12.5, color: "#F8FAFC" }}>
            {copyToastText}
          </Text>
        </View>
      ) : null}
      <CustomListPickerModal
        visible={showCustomLists}
        onClose={() => setShowCustomLists(false)}
        item={anime ? {
          itemId: String(animeIdentity.id || anime.id),
          mediaType: "anime",
          title: anime.title?.english || anime.title?.romaji || "",
          titleAr: arabicTitle || undefined,
          cover: anime.coverImage?.extraLarge || anime.coverImage?.large || "",
          score: score ? Number(score) : null,
          route: `/anime/${animeIdentity.id || anime.id}${animeIdentity.source ? `?src=${animeIdentity.source}` : ""}`,
        } : null}
      />
    </View>
  );
}

function createDetailStyles(colors: ThemePalette) {
  return StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  topBar: { height: 54, flexDirection: ROW_RTL, alignItems: "center", justifyContent: "space-between", gap: 10, paddingHorizontal: 14, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border },
  topBarTitle: { flex: 1, textAlign: "right", color: colors.textPrimary, fontSize: 15, lineHeight: 22, fontFamily: "Cairo_800ExtraBold" },
  topBarStatus: { flexDirection: ROW_RTL, alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 20, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border },
  topBarStatusDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "#E2E8F0" },
  topBarStatusText: { fontSize: 11, lineHeight: 16, fontFamily: "Cairo_700Bold", color: colors.textPrimary },
  topBarBack: { width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border },
  topBarBackRight: {},
  topBarSpacer: { width: 50 },
  hero: { height: 240, justifyContent: "flex-end", overflow: "hidden" },
  favBtn: { position: "absolute", right: 14, top: 14, width: 36, height: 36, backgroundColor: "rgba(0,0,0,0.5)", borderRadius: 14, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(255,255,255,0.1)" },
  infoRow: { flexDirection: ROW_RTL, paddingHorizontal: 16, marginTop: -76, gap: 14, alignItems: "flex-end" },
  cover: { width: 112, height: 162, borderRadius: 16, borderWidth: 2, borderColor: "rgba(255,255,255,0.12)" },
  infoText: { flex: 1, paddingBottom: 6, gap: 6 },
  titleMain: { fontSize: 20, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, lineHeight: 28, textAlign: "right", writingDirection: "rtl" },
  titleArabicMain: { writingDirection: "rtl", textAlign: "right" },
  titleArabic: { fontSize: 13, color: colors.textSecondary, fontFamily: "Cairo_700Bold", lineHeight: 19, textAlign: "left", writingDirection: "ltr" },
  tvTitleArabic: { fontSize: 14, lineHeight: 21 },
  titleNative: { fontSize: 11, color: colors.textSecondary, fontFamily: "Cairo_400Regular" },
  badgeRow: { flexDirection: ROW_RTL, gap: 6, flexWrap: "wrap", marginTop: 4 },
  badge: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1, flexDirection: ROW_RTL, alignItems: "center", gap: 4 },
  badgePrimary: { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
  badgePrimaryText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.accent },
  badgeDefault: { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
  badgeDefaultText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.textPrimary },
  badgeScore: { backgroundColor: "rgba(255,255,255,0.10)", borderColor: "rgba(255,255,255,0.22)" },
  badgeScoreText: { fontSize: 11, fontFamily: "Cairo_800ExtraBold", color: "#fff" },
  statsRow: { flexDirection: ROW_RTL, gap: 10 },
  statItem: { flexDirection: ROW_RTL, alignItems: "center", gap: 4 },
  statText: { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.textPrimary },
  countdownBox: {
    flexDirection: ROW_RTL, alignItems: "center", gap: 8,
    marginHorizontal: 16, marginTop: 12, paddingHorizontal: 12, paddingVertical: 10,
    borderRadius: 12, backgroundColor: colors.accentSurface,
    borderWidth: 1, borderColor: colors.accentBorder,
  },
  countdownText: { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.accent, flex: 1, textAlign: "right" },
  watchBtn: {
    minHeight: 62,
    borderRadius: 16,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: colors.button,
  },
  watchBtnRight: { flexDirection: ROW_RTL, alignItems: "center", gap: 12, flex: 1 },
  watchBtnIcon: { width: 38, height: 38, backgroundColor: colors.buttonText === "#0B0C10" ? "rgba(11,12,16,0.10)" : "rgba(255,255,255,0.18)", borderRadius: 12, alignItems: "center", justifyContent: "center" },
  watchBtnTextWrap: { flex: 1, alignItems: "flex-end", gap: 1 },
  watchBtnText: { fontSize: 16, fontFamily: "Cairo_800ExtraBold", color: colors.buttonText, lineHeight: 22, textAlign: "right" },
  watchBtnSub: { fontSize: 10, fontFamily: "Cairo_600SemiBold", color: colors.buttonText === "#0B0C10" ? "rgba(11,12,16,0.72)" : "rgba(255,255,255,0.84)", lineHeight: 15, textAlign: "right" },
  watchBtnEpPill: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(0,0,0,0.22)",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.18)",
  },
  watchBtnEpPillText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.buttonText },
  warnBox: { margin: 16, borderRadius: 16, backgroundColor: colors.destructiveSurface, borderWidth: 1, borderColor: colors.destructiveBorder, overflow: "hidden" },
  warnText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.destructive, padding: 14, lineHeight: 18, textAlign: "right" },
  warnBtn: { borderTopWidth: 1, borderTopColor: colors.destructiveBorder, paddingVertical: 10, alignItems: "center", backgroundColor: colors.destructiveSurface },
  warnBtnText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.destructive },
  actionGrid: { flexDirection: ROW_RTL, gap: 10, paddingHorizontal: 16, marginTop: 12 },
  actionBtn: { flex: 1, flexDirection: ROW_RTL, alignItems: "center", justifyContent: "center", gap: 7, minHeight: 46, paddingVertical: 11, borderRadius: 14, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  actionBtnLabel: { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.textPrimary },
  actionBtnSub: { fontSize: 9, fontFamily: "Cairo_700Bold", opacity: 0.7 },
  malBox: { borderRadius: 18, overflow: "hidden", borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, marginTop: 14 },
  malHeader: { flexDirection: ROW_RTL, justifyContent: "space-between", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border },
  malTitle: { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
  malId: { fontSize: 11, color: colors.textPrimary, fontFamily: "Cairo_700Bold" },
  malStats: { flexDirection: ROW_RTL },
  malStat: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 14 },
  malStatDivider: { borderRightWidth: 1, borderRightColor: colors.border },
  malStatVal: { fontSize: 18, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary },
  malStatSub: { fontSize: 10, color: colors.textMuted, fontFamily: "Cairo_400Regular", marginTop: 3 },
  section: { paddingHorizontal: 16, marginTop: 18 },
  sectionHeader: { flexDirection: ROW_RTL, alignItems: "center", gap: 8, marginBottom: 10 },
  sectionBar: { width: 4, height: 18, backgroundColor: colors.button, borderRadius: 2 },
  sectionTitle: { fontSize: 15, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary },
  descBox: { backgroundColor: colors.card, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: colors.border },
  descText: { fontSize: 13, color: colors.textPrimary, lineHeight: 24, fontFamily: "Cairo_400Regular", textAlign: "right" },
  readMoreBtn: { flexDirection: ROW_RTL, alignItems: "center", justifyContent: "center", gap: 6, marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border },
  readMoreText: { fontSize: 12, color: colors.textPrimary, fontFamily: "Cairo_700Bold" },
  genreChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder },
  genreChipText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.accent },
   metaGrid: { flexDirection: "row-reverse", flexWrap: "wrap", columnGap: 8, rowGap: 8 },
   metaCard: { width: "48%", minHeight: 68, justifyContent: "space-between", gap: 7, padding: 11, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
   metaCardWide: { width: "100%" },
   metaLabel: { fontSize: 10, color: colors.textMuted, fontFamily: "Cairo_400Regular", textAlign: "right" },
   metaCardValue: { fontSize: 12, color: colors.textPrimary, fontFamily: "Cairo_700Bold", textAlign: "right" },
   metaBadge: { alignSelf: "flex-end", backgroundColor: colors.accentSurface, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 2, maxWidth: "100%" },
  metaBadgeText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.accent },
  trailerBtn: { height: 180, borderRadius: 16, overflow: "hidden", position: "relative", backgroundColor: "#111" },
  trailerImg: { width: "100%", height: "100%", resizeMode: "cover" },
  trailerPlayBtn: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  trailerPlay: { width: 56, height: 56, backgroundColor: "rgba(255,0,0,0.85)", borderRadius: 28, alignItems: "center", justifyContent: "center", shadowColor: "#FF0000", shadowOpacity: 0.5, shadowRadius: 12, elevation: 8 },
  trailerBottom: { position: "absolute", bottom: 0, left: 0, right: 0, padding: 12 },
  trailerLabel: { fontSize: 14, fontFamily: "Cairo_800ExtraBold", color: "#fff" },
  trailerSub: { fontSize: 10, color: "rgba(255,255,255,0.55)", fontFamily: "Cairo_400Regular", marginTop: 2 },
  trailerSheetHeader: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: colors.surface },
  trailerModalTitle: { fontSize: 14, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary },
  trailerCloseBtn: { width: 36, height: 36, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceElevated, borderRadius: 12 },
  tabNav: { flexDirection: "row", gap: 3, padding: 3, borderRadius: 14, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border, marginBottom: 14 },
  tabBtn: { flex: 1, height: 38, alignItems: "center", justifyContent: "center", paddingHorizontal: 3, borderRadius: 10, position: "relative" },
  tabBtnActive: { backgroundColor: colors.accent },
  tabBtnText: { fontSize: 11.5, lineHeight: 18, fontFamily: "Cairo_700Bold", color: colors.textMuted, textAlign: "center" },
  tabBtnTextActive: { color: colors.primaryForeground },
  tabSubTitle: { fontSize: 10, color: colors.textSecondary, fontFamily: "Cairo_700Bold", marginBottom: 10, textAlign: "right" },
  charGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", columnGap: 12, rowGap: 12 },
  charGridHorizontal: { flexWrap: "nowrap", justifyContent: "flex-start" },
  charCard: { alignItems: "center", gap: 4 },
  charImgWrap: { aspectRatio: 0.72, borderRadius: 10, overflow: "hidden", borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceElevated, position: "relative" },
  charImgMain: { borderColor: colors.accent, borderWidth: 2 },
  charImg: { width: "100%", height: "100%" },
  charHeartBtn: { position: "absolute", bottom: 4, right: 4, backgroundColor: "rgba(0,0,0,0.65)", borderRadius: 10, padding: 5, zIndex: 20, elevation: 8, borderWidth: 1.5, borderColor: "rgba(255,255,255,0.35)" },
  charHeartBtnActive: { backgroundColor: "rgba(244,63,94,0.85)", borderColor: "#f43f5e" },
  charName: { fontSize: 10, color: colors.textSecondary, fontFamily: "Cairo_400Regular", textAlign: "center", lineHeight: 15 },
  emptyTabText: { textAlign: "center", color: colors.textMuted, fontSize: 12, fontFamily: "Cairo_400Regular", paddingVertical: 20 },
  tvContent: { paddingHorizontal: 28, paddingBottom: 100 },
  tvTopBar: { height: 52, paddingHorizontal: 22 },
  tvTopBarTitle: { fontSize: 15, lineHeight: 22 },
  tvTopBarStatus: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 9 },
  tvTopBarStatusText: { fontSize: 11, lineHeight: 17 },
  tvTopBarBack: { width: 38, height: 38, borderRadius: 11 },
  tvCharGrid: { columnGap: 12, rowGap: 12 },
  tvSection: { marginTop: 16 },
  tvSectionHeader: { gap: 8, marginBottom: 10 },
  tvSectionBar: { width: 3.5, height: 18, borderRadius: 2 },
  tvSectionTitle: { fontSize: 16, lineHeight: 24 },
  tvActionGrid: { paddingHorizontal: 16, gap: 10, marginTop: 12 },
  tvBackBtn: { width: 40, height: 40, borderRadius: 12 },
  tvHero: { height: 220 },
  tvInfoRow: { paddingHorizontal: 24, gap: 16, marginTop: -68 },
  tvCover: { width: 124, height: 180, borderRadius: 14 },
  tvTitleMain: { fontSize: 21, lineHeight: 29 },
  tvTitleNative: { fontSize: 13, lineHeight: 19 },
  tvBodyText: { fontSize: 14, lineHeight: 23 },
  tvButtonText: { fontSize: 15, lineHeight: 22 },
  tvWatchBtn: { minHeight: 54, borderRadius: 15, gap: 10 },
  tvWatchBtnIcon: { width: 36, height: 36, borderRadius: 11 },
  tvActionBtn: { minHeight: 52, paddingVertical: 10, borderRadius: 14, gap: 7 },
  tvActionBtnLabel: { fontSize: 13, lineHeight: 20 },
  tvDescBox: { padding: 16, borderRadius: 15 },
  tvReadMoreBtn: { minHeight: 40, paddingHorizontal: 16, borderRadius: 11, backgroundColor: colors.accentSurface },
  tvReadMoreText: { fontSize: 13, lineHeight: 20 },
  tvGenreChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14 },
  tvGenreChipText: { fontSize: 12, lineHeight: 18 },
  tvTabNav: { marginBottom: 12 },
  tvTabBtn: { paddingBottom: 8, minHeight: 40 },
  tvTabBtnText: { fontSize: 14, lineHeight: 21 },
  relCard: { width: 100, gap: 6 },
  relImgWrap: { width: 100, height: 140, borderRadius: 12, overflow: "hidden", position: "relative", backgroundColor: colors.surfaceElevated },
  relImg: { width: "100%", height: "100%" },
  relTypeBadge: { position: "absolute", top: 5, right: 5, backgroundColor: "rgba(0,0,0,0.75)", borderRadius: 6, paddingHorizontal: 5, paddingVertical: 2 },
  relTypeBadgeText: { fontSize: 7, color: "#fff", fontFamily: "Cairo_700Bold" },
  relScoreBadge: { position: "absolute", bottom: 5, left: 5, flexDirection: "row", alignItems: "center", gap: 2, backgroundColor: "rgba(0,0,0,0.7)", borderRadius: 6, paddingHorizontal: 4, paddingVertical: 2 },
  relTitle: { fontSize: 10, color: colors.textPrimary, fontFamily: "Cairo_700Bold", textAlign: "center" },
  relSubtitle: { fontSize: 8.5, color: colors.textMuted, fontFamily: "Cairo_400Regular", textAlign: "center", writingDirection: "ltr" },
  simGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  simCard: { width: (W - 32 - 16) / 3, gap: 4 },
  simImgWrap: { width: "100%", aspectRatio: 0.7, borderRadius: 12, overflow: "hidden", position: "relative", backgroundColor: colors.surfaceElevated },
  simImg: { width: "100%", height: "100%" },
  simScore: { position: "absolute", bottom: 5, left: 5, flexDirection: "row", alignItems: "center", gap: 2, backgroundColor: "rgba(0,0,0,0.7)", borderRadius: 6, paddingHorizontal: 4, paddingVertical: 2 },
  simTitle: { fontSize: 10, color: colors.textPrimary, fontFamily: "Cairo_700Bold", textAlign: "center" },
  simSubtitle: { fontSize: 8.5, color: colors.textMuted, fontFamily: "Cairo_400Regular", textAlign: "center", writingDirection: "ltr" },
  ratingOverlay: { flex: 1, backgroundColor: colors.overlay, justifyContent: "flex-end" },
  ratingSheet: { backgroundColor: colors.surface, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 24, gap: 16, borderTopWidth: 1, borderTopColor: colors.border },
  ratingTitle: { fontSize: 18, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "center" },
  ratingSub: { fontSize: 12, color: colors.textMuted, fontFamily: "Cairo_400Regular", textAlign: "center" },
  ratingBtns: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" },
  ratingNum: { width: 44, height: 44, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border },
  ratingNumActive: { backgroundColor: colors.accentSurface, borderColor: colors.accent },
  ratingNumText: { fontSize: 14, fontFamily: "Cairo_800ExtraBold", color: colors.textSecondary },
  ratingNumTextActive: { color: colors.textPrimary },
  });
}
