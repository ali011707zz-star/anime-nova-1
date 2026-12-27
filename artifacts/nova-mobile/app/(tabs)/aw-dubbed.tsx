/**
 * (tabs)/aw-dubbed.tsx — تبويب "رسوم متحركة مدبلجة ومترجمة"
 * يجمع ثلاثة أقسام بتبويبات داخلية:
 *   • أنيميشن — أنيميشن مدبلج (aw_links / Supabase)
 *   • سبيستون — المسلسلات والحلقات من مصدر سبيستون
 *   • كرتون   — كرتون مدبلج عربي (arabic-toons)
 */
import React, { useState, useEffect, useCallback, useRef } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  View, Text, TextInput, FlatList, Image, ScrollView,
  ActivityIndicator, StyleSheet, Platform, Animated, Easing, I18nManager,
  BackHandler, useWindowDimensions,
} from "react-native";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { getBaseUrl } from "@/utils/api";
import { chromeHiddenAnim, reportChromeScroll, resetChromeVisibility } from "@/utils/chromeScrollVisibility";
import { proxyPosterUrl } from "@/utils/media";
import { getPosterResizeMethod, resolveTmdbPosterSize, upgradePosterUrl } from "@/utils/posterQualityLogic.mjs";
import { DUBBED_SORT_OPTIONS, sortDubbedRows, type DubbedSortOrder } from "@/utils/dubbedSortLogic.mjs";
import {
  fetchLarozaAnimationPage,
  fetchLarozaCartoon3Page,
  type LarozaAnimationFilter,
  type LarozaCartoon3Filter,
} from "@/utils/larozaClient";
import type { LarozaCatalogItem } from "@/utils/larozaLogic.mjs";
import {
  isNativeTvRingActive,
  tvFocusStyle,
  TvPressable as Pressable,
  useTvFullScreenOverlay,
  useTvGridFocus,
  useTvMetrics,
  type TvGridFocusProps,
} from "@/utils/tv";
import { DrawerMenu } from "@/components/DrawerMenu";
import { DubbedWorldHome } from "@/components/DubbedWorldHome";
import {
  resolveDubbedWorldBackAction,
  resolveDubbedWorldTarget,
  upgradeDubbedPosterUrl,
  type CartoonSubTab,
  type DubbedWorldTab,
} from "@/utils/dubbedWorldLogic.mjs";
import { useColors } from "@/hooks/useColors";
import {
  catalogBadge,
  isLegacyCartoonEntry,
  mergeCatalogRows,
  trustedLegacyBadge,
  useDubbedCatalogFeed,
  type DubbedCatalogTitle,
} from "@/hooks/useDubbedCatalogFeed";

// ─────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────

interface AwSeason  { label: string; animeId: string }
interface AwSeries  {
  key: string; title: string; titleAr?: string; poster?: string;
  seasons: AwSeason[]; dubbedConfirmed?: boolean;
}

interface DubbedSeason  { label: string; arabicToonsId: string }
interface DubbedSeries  {
  key: string; title: string; image?: string; poster?: string;
  seasons: DubbedSeason[]; tmdbId?: number; slug?: string;
}

interface SpacetoonSeries {
  id: number;
  provider: "sp";
  providerLabel: string;
  title: string;
  image: string;
  category: string;
  episodeCount: number;
  isMovie: boolean;
  year: string;
}

interface SpacetoonCatalogCacheEntry {
  series: SpacetoonSeries[];
  page: number;
  totalPages: number;
  savedAt: number;
}

interface Cartoon2Item {
  id: number;
  slug: string;
  provider: "sd2";
  providerLabel: string;
  title: string;
  image: string;
  mediaType: "series" | "movie";
  isMovie: boolean;
  year: string;
  languageLabel: string;
  isDubbed: boolean;
  isSubbed: boolean;
  category: string;
}

interface Cartoon2CacheEntry {
  items: Cartoon2Item[];
  page: number;
  totalPages: number;
  savedAt: number;
}

interface AnimeZidItem {
  id: string;
  slug: string;
  url: string;
  title: string;
  poster: string | null;
  badge: string;
  year: string;
  seasonsCount: number;
  episodesCount: number;
  mediaType: "series" | "movie";
}

interface AnimeZidCacheEntry {
  items: AnimeZidItem[];
  page: number;
  totalPages: number;
  savedAt: number;
}

type TabKey = "anime" | "animation" | "spacetoon" | "cartoon" | "cartoon2" | "riyo_animation" | "cartoon3";
type AnimeZidSortFilter = "newest" | "oldest" | "name";
const ANIMEZID_CATALOG_CACHE_KEY = "nova:animezid-catalog:v2";
const animeZidCatalogCache = new Map<string, AnimeZidCacheEntry>();
let animeZidStorageHydrated = false;
type Cartoon2TypeFilter = "all" | "series" | "movie";
type Cartoon2OrderFilter = "newest" | "oldest" | "title";
const CARTOON2_CATALOG_CACHE_KEY = "nova:cartoon2-catalog:v2";
const cartoon2CatalogCache = new Map<string, Cartoon2CacheEntry>();
let cartoon2StorageHydrated = false;
let cartoon2PrewarmPromise: Promise<void> | null = null;

function rememberCartoon2Catalog(key: string, entry: Cartoon2CacheEntry): void {
  cartoon2CatalogCache.delete(key);
  cartoon2CatalogCache.set(key, entry);
  while (cartoon2CatalogCache.size > 12) {
    const oldest = cartoon2CatalogCache.keys().next().value;
    if (oldest === undefined) break;
    cartoon2CatalogCache.delete(oldest);
  }
  if (key === "all|newest|" && entry.items.length > 0) {
    AsyncStorage.setItem(
      CARTOON2_CATALOG_CACHE_KEY,
      JSON.stringify({
        items: entry.items.slice(0, 72),
        page: entry.page,
        totalPages: entry.totalPages,
        savedAt: entry.savedAt,
      }),
    ).catch(() => {});
  }
}

async function hydrateAndPrewarmCartoon2Catalog(): Promise<void> {
  if (!cartoon2StorageHydrated) {
    cartoon2StorageHydrated = true;
    try {
      const raw = await AsyncStorage.getItem(CARTOON2_CATALOG_CACHE_KEY);
      if (raw && !cartoon2CatalogCache.has("all|newest|")) {
        const parsed = JSON.parse(raw) as Cartoon2CacheEntry;
        if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
          cartoon2CatalogCache.set("all|newest|", {
            items: parsed.items,
            page: Number(parsed.page) || 1,
            totalPages: Math.max(1, Number(parsed.totalPages) || 1),
            savedAt: Number(parsed.savedAt) || 0,
          });
        }
      }
    } catch {}
  }
  const existing = cartoon2CatalogCache.get("all|newest|");
  if (existing && Date.now() - existing.savedAt < 5 * 60_000) return;
  if (cartoon2PrewarmPromise) return cartoon2PrewarmPromise;
  cartoon2PrewarmPromise = (async () => {
    try {
      const BASE = getBaseUrl();
      const r = await fetch(`${BASE}/api/dubbed/sd2/catalog?page=1&limit=36&type=all&order=newest`);
      if (!r.ok) return;
      const d = await r.json();
      const results: Cartoon2Item[] = Array.isArray(d?.results) ? d.results.filter(isCartoon2Item) : [];
      if (results.length > 0) {
        rememberCartoon2Catalog("all|newest|", {
          items: results,
          page: 1,
          totalPages: Math.max(1, Number(d?.totalPages) || 1),
          savedAt: Date.now(),
        });
      }
    } catch {} finally {
      cartoon2PrewarmPromise = null;
    }
  })();
  return cartoon2PrewarmPromise;
}
const CARTOON_CATALOG_CACHE_KEY = "nova:cartoon-catalog:v3";
const CARTOON_CATALOG_CACHE_LIMIT = 60;
const SPACETOON_CATALOG_CACHE_TTL_MS = 10 * 60_000;
const SPACETOON_CATALOG_CACHE_LIMIT = 6;
const spacetoonCatalogCache = new Map<string, SpacetoonCatalogCacheEntry>();

function posterRequestUri(uri: string | null, tvMode = false): string | null {
  return upgradeDubbedPosterUrl(uri, {
    surface: "card",
    tvMode,
    baseUrl: getBaseUrl(),
  });
}
function spacetoonQueryKey(searchQ: string): string {
  const query = searchQ.trim();
  return query.length >= 2 ? query.toLocaleLowerCase("ar") : "";
}

function rememberSpacetoonCatalog(key: string, entry: SpacetoonCatalogCacheEntry): void {
  spacetoonCatalogCache.delete(key);
  spacetoonCatalogCache.set(key, entry);
  while (spacetoonCatalogCache.size > SPACETOON_CATALOG_CACHE_LIMIT) {
    const oldestKey = spacetoonCatalogCache.keys().next().value;
    if (oldestKey === undefined) break;
    spacetoonCatalogCache.delete(oldestKey);
  }
}

function normalizeAwSeries(item: any): AwSeries | null {
  if (!item || typeof item !== "object") return null;
  const key = String(item.key ?? "").trim();
  if (!key) return null;
  const seasons = Array.isArray(item.seasons)
    ? item.seasons
        .filter((s: any) => s && typeof s === "object" && String(s.animeId ?? "").trim())
        .map((s: any) => ({
          label: String(s.label ?? "الحلقات"),
          animeId: String(s.animeId),
        }))
    : [];
  return {
    key,
    title: String(item.title ?? key),
    titleAr: item.titleAr ? String(item.titleAr) : undefined,
    poster: item.poster ? String(item.poster) : undefined,
    dubbedConfirmed: item.dubbedConfirmed === true,
    seasons: seasons.length ? seasons : [{ label: "الحلقات", animeId: key }],
  };
}
function gridColumnsForWidth(width: number, tvMode = false) {
  if (tvMode) return width >= 750 ? 5 : 4;
  if (width >= 900) return 5;
  if (width >= 600) return 4;
  return 3;
}

function getGridMetrics(width: number, tvMode = false) {
  const columns = gridColumnsForWidth(width, tvMode);
  const gridWidth = tvMode
    ? Math.min(Math.max(width - 40, 320), 1380)
    : Math.min(Math.max(width - 24, 280), 900);
  const gap = tvMode ? 12 : 10;
  const cardWidth = Math.max(88, Math.floor((gridWidth - 24 - gap * (columns - 1)) / columns));
  const posterHeight = Math.round(cardWidth * 1.42);
  const titleAreaHeight = tvMode ? 52 : 48;
  const cardHeight = posterHeight + titleAreaHeight;
  return { tvMode, columns, gridWidth, gap, cardWidth, cardHeight, posterHeight, titleAreaHeight };
}

// ─────────────────────────────────────────────────────────
// Shared card helpers
// ─────────────────────────────────────────────────────────

const PosterCard = React.memo(function PosterCard({ uri, title, seasons, tint, badge, badgeTint, sourceBadge, meta, testID, onPress, onSelectItem, itemPayload, retryToken, retryDelayMs, cardWidth, cardHeight, tvMode: tvModeProp, onFocus, tvGridFocusProps }: {
  uri: string | null; title: string; seasons: number;
  tint: string; badge?: string; badgeTint?: string; sourceBadge?: string;
  meta?: string; testID?: string; onPress?: () => void;
  onSelectItem?: (item: any) => void; itemPayload?: any;
  retryToken?: number; retryDelayMs?: number;
  cardWidth?: number; cardHeight?: number;
  tvMode?: boolean;
  onFocus?: () => void;
  tvGridFocusProps?: TvGridFocusProps;
}) {
  const colors = useColors();
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const [imageRetry, setImageRetry] = useState(0);
  const imageRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastRetryTokenRef = useRef(retryToken ?? 0);
  const { tv: reactiveTv } = useTvMetrics();
  const tvMode = tvModeProp ?? reactiveTv;
  const imageUri = posterRequestUri(uri, tvMode);
  const show = !!imageUri && failedUri !== uri;

  useEffect(() => {
    setFailedUri(null);
    setImageRetry(0);
    if (imageRetryTimerRef.current) clearTimeout(imageRetryTimerRef.current);
    imageRetryTimerRef.current = null;
    return () => {
      if (imageRetryTimerRef.current) clearTimeout(imageRetryTimerRef.current);
    };
  }, [uri]);

  useEffect(() => {
    if (retryToken === undefined || retryToken === lastRetryTokenRef.current) return;
    lastRetryTokenRef.current = retryToken;
    if (!uri || failedUri !== uri) return;

    if (imageRetryTimerRef.current) clearTimeout(imageRetryTimerRef.current);
    imageRetryTimerRef.current = setTimeout(() => {
      imageRetryTimerRef.current = null;
      setFailedUri(null);
      // Bypass a potentially stale native image-cache entry on recovery.
      setImageRetry(1);
    }, Math.max(0, retryDelayMs ?? 0));
    return () => {
      if (imageRetryTimerRef.current) {
        clearTimeout(imageRetryTimerRef.current);
        imageRetryTimerRef.current = null;
      }
    };
  }, [failedUri, retryDelayMs, retryToken, uri]);

  const handleCardPress = useCallback(() => {
    if (onSelectItem && itemPayload !== undefined) {
      onSelectItem(itemPayload);
    } else {
      onPress?.();
    }
  }, [onSelectItem, itemPayload, onPress]);

  return (
    <Pressable
      ref={tvGridFocusProps?.ref}
      onLayout={tvGridFocusProps?.onLayout}
      nextFocusRight={tvGridFocusProps?.nextFocusRight}
      nextFocusLeft={tvGridFocusProps?.nextFocusLeft}
      nextFocusUp={tvGridFocusProps?.nextFocusUp}
      nextFocusDown={tvGridFocusProps?.nextFocusDown}
      onPress={handleCardPress}
      onFocus={onFocus}
      testID={testID}
      focusable={tvMode}
      style={({ pressed, focused }) => [
        card.wrap,
        cardWidth && cardHeight ? { width: cardWidth, height: cardHeight } : undefined,
        { opacity: pressed ? 0.78 : 1 },
        tvMode && tvFocusStyle(focused),
      ]}
    >
      <View
        style={[
          card.poster,
          cardWidth && cardHeight
            ? { width: "100%", height: Math.max(96, cardHeight - (tvMode ? 52 : 48)) }
            : { aspectRatio: 2 / 3 },
          { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
        ]}
      >
        {show ? (
          <Image
            key={imageRetry > 0 ? `${imageUri}:${imageRetry}` : imageUri!}
            source={{ uri: imageUri! }}
            style={{ width: "100%", height: "100%" }}
            resizeMode="cover"
            resizeMethod={tvMode ? "resize" : "auto"}
            fadeDuration={0}
            onError={() => {
              if (imageRetry < 2) {
                if (imageRetryTimerRef.current) clearTimeout(imageRetryTimerRef.current);
                imageRetryTimerRef.current = setTimeout(() => {
                  imageRetryTimerRef.current = null;
                  setImageRetry(current => current + 1);
                }, 500 * (imageRetry + 1));
              } else {
                setFailedUri(uri);
              }
            }}
          />
        ) : (
          <View style={[card.placeholder, { backgroundColor: `${tint}2E`, paddingHorizontal: 8 }]}>
            <Text style={{ fontSize: 34 }}>🎬</Text>
            <Text numberOfLines={3} style={{ color: "#E5E7EB", fontSize: 12, fontWeight: "700", textAlign: "center", marginTop: 6 }}>{title}</Text>
          </View>
        )}
        {badge ? (
          <View style={[card.badge, { backgroundColor: "rgba(10, 11, 15, 0.84)", borderWidth: 1, borderColor: "rgba(255, 255, 255, 0.16)" }]}>
            <Text style={card.badgeText} numberOfLines={1}>{badge}</Text>
          </View>
        ) : null}
        {sourceBadge ? (
          <View style={card.sourceBadge}>
            <Text style={card.sourceBadgeText} numberOfLines={1}>{sourceBadge}</Text>
          </View>
        ) : null}
      </View>
      <View style={[card.info, { height: tvMode ? 52 : 48 }]}>
        <Text style={[card.title, tvMode && { fontSize: 12, lineHeight: 16.5 }, { color: colors.textPrimary }]} numberOfLines={2}>{title}</Text>
        <Text style={[card.seasons, tvMode && { fontSize: 10 }, { color: colors.textMuted }]} numberOfLines={1}>
          {meta ? meta : seasons > 1 ? `${seasons} مواسم` : "مدبلج عربي"}
        </Text>
      </View>
    </Pressable>
  );
});

function DubbedSortBar({
  value,
  onChange,
  countText,
  accentColor,
  tvMode,
}: {
  value: DubbedSortOrder;
  onChange: (next: DubbedSortOrder) => void;
  countText: string;
  accentColor: string;
  tvMode: boolean;
}) {
  const colors = useColors();
  return (
    <View style={[s.filterBar, { borderBottomColor: colors.border }]}>
      <View style={s.filterGroup}>
        {DUBBED_SORT_OPTIONS.map(opt => {
          const active = value === opt.key;
          return (
            <Pressable
              key={opt.key}
              onPress={() => onChange(opt.key)}
              focusable={tvMode}
              style={({ focused }) => [
                s.filterChip,
                { backgroundColor: colors.surface, borderColor: colors.border },
                active && { backgroundColor: `${accentColor}26`, borderColor: `${accentColor}8C` },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Text style={[s.filterChipText, { color: active ? colors.textPrimary : colors.textSecondary }]}>
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={[s.filterChipText, { color: colors.textMuted }]}>
        {countText}
      </Text>
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// أنيميشن مدبلج list
// ─────────────────────────────────────────────────────────

function AnimationList({ searchQ }: { searchQ: string }) {
  const colors = useColors();
  const { width } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const { gridWidth, columns, gap, cardWidth, cardHeight } = getGridMetrics(width, tvMode);
  const posterGridFocus = useTvGridFocus(tvMode);
  const listRef = useRef<FlatList<any>>(null);
  const scrollRow = useCallback((idx: number) => {
    if (!tvMode) return;
    const row = Math.floor(idx / columns);
    try { listRef.current?.scrollToIndex({ index: row, animated: true, viewPosition: 0.35 }); }
    catch { listRef.current?.scrollToOffset({ offset: Math.max(0, row * (cardHeight + gap)), animated: true }); }
  }, [tvMode, columns, cardHeight, gap]);
  const router = useRouter();
  const BASE = getBaseUrl();
  const catalog = useDubbedCatalogFeed("animation", searchQ);
  const [sortFilter,  setSortFilter]  = useState<DubbedSortOrder>("newest");
  const [series,      setSeries]      = useState<AwSeries[]>([]);
  const [page,        setPage]        = useState(1);
  const [totalPages,  setTotalPages]  = useState(1);
  const [loading,     setLoading]     = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchRes,   setSearchRes]   = useState<AwSeries[]>([]);
  const [searchLoad,  setSearchLoad]  = useState(false);
  const ctrlRef = useRef<AbortController | null>(null);
  const timer   = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadPage = useCallback(async (p: number, reset = false) => {
    if (reset) {
      ctrlRef.current?.abort();
      ctrlRef.current = new AbortController();
    }
    const ctrl = reset ? ctrlRef.current! : new AbortController();
    reset ? setLoading(true) : setLoadingMore(true);
    try {
      const orderParam = sortFilter === "name" ? "alpha" : sortFilter;
      const r = await fetch(`${BASE}/api/aw-dubbed/catalog?page=${p}&order=${orderParam}`, { signal: ctrl.signal });
      const d = await r.json();
      if (ctrl.signal.aborted) return;
       const next = Array.isArray(d.results)
         ? d.results.map(normalizeAwSeries).filter(Boolean) as AwSeries[]
         : [];
       setSeries(prev => reset ? next : [...prev, ...next]);
      setTotalPages(d.totalPages || 1);
      setPage(p);
    } catch (e: any) { if (e?.name === "AbortError") return; }
    if (!ctrlRef.current?.signal.aborted) { setLoading(false); setLoadingMore(false); }
  }, [BASE, sortFilter]);

  useEffect(() => { loadPage(1, true); }, [loadPage]);

  useEffect(() => {
    const q = searchQ.trim();
    if (q.length < 2) { setSearchRes([]); return; }
    setSearchLoad(true);
    if (timer.current) clearTimeout(timer.current);
    const ctrl = new AbortController();
    timer.current = setTimeout(async () => {
      try {
        const r = await fetch(`${BASE}/api/aw-dubbed/catalog?q=${encodeURIComponent(q)}&page=1`, { signal: ctrl.signal });
         const d = await r.json();
         setSearchRes(Array.isArray(d.results)
           ? d.results.map(normalizeAwSeries).filter(Boolean) as AwSeries[]
           : []);
      } catch (e: any) {
        if (e?.name !== "AbortError") setSearchRes([]);
      }
      if (!ctrl.signal.aborted) setSearchLoad(false);
    }, 400);
    return () => { if (timer.current) clearTimeout(timer.current); ctrl.abort(); };
  }, [searchQ, BASE]);

  const openDetail = (s: AwSeries) => {
    router.push({
      pathname: "/aw-dubbed/[key]",
      params: {
        key:     encodeURIComponent(s.key),
        title:   s.title,
        titleAr: s.titleAr || "",
        seasons: encodeURIComponent(JSON.stringify(s.seasons)),
        poster:  encodeURIComponent(s.poster || ""),
      },
    });
  };

  const openCatalogDetail = (item: DubbedCatalogTitle) => {
    router.push({
      pathname: "/stardima-title" as any,
      params: { providerTitleId: item.provider_title_id },
    });
  };

  const displayList = searchQ.trim().length >= 2 ? searchRes : series;
  const mergedRows = mergeCatalogRows(
    displayList.map((item) => ({ kind: "aw" as const, item })),
    catalog.items.map((item) => ({ kind: "catalog" as const, item })),
  );
  const rows = sortDubbedRows(mergedRows, sortFilter, (row) =>
    row.kind === "aw"
      ? { title: row.item.titleAr || row.item.title, year: (row.item as any).year }
      : { title: row.item.title_ar || row.item.title_en, year: row.item.release_year },
  );
  const displayedStarDima = rows.filter((row) => row.kind === "catalog").length;

  useEffect(() => {
    if (catalog.loading) return;
    console.info("[dubbed-catalog-feed]", JSON.stringify({
      section: "animation",
      retrievedFromApi: catalog.stats.retrievedFromApi,
      acceptedByBelongsInSection: catalog.stats.acceptedBySection,
      eligibleTotal: catalog.stats.eligibleTotal,
      providerTotal: catalog.stats.providerTotal,
      legacyDisplayed: displayList.length,
      totalDisplayed: rows.length,
      starDimaDisplayed: displayedStarDima,
      duplicatesSuppressed: Math.max(0, catalog.items.length - displayedStarDima),
    }));
  }, [
    catalog.loading,
    catalog.stats.retrievedFromApi,
    catalog.stats.acceptedBySection,
    catalog.stats.eligibleTotal,
    catalog.stats.providerTotal,
    catalog.items.length,
    displayList.length,
    rows.length,
    displayedStarDima,
  ]);

  if (loading && series.length === 0 && catalog.items.length === 0) return (
    <View style={shared.center}>
      <ActivityIndicator color={colors.accent} size="large" />
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <DubbedSortBar
        value={sortFilter}
        onChange={setSortFilter}
        countText={rows.length > 0 ? `${rows.length} أنيميشن مدبلج` : "أنيميشن مدبلج"}
        accentColor="#F4F5F8"
        tvMode={tvMode}
      />
      <FlatList
      ref={listRef}
      data={rows}
      style={{ width: gridWidth, alignSelf: "center" }}
      key={`aw-animation-grid-${columns}`}
      onScrollToIndexFailed={({ index: r }) => listRef.current?.scrollToOffset({ offset: Math.max(0, r * (cardHeight + gap)), animated: true })}
      keyExtractor={row => row.kind === "aw" ? `aw:${row.item.key}` : `catalog:${row.item.provider_title_id}`}
      numColumns={columns}
      contentContainerStyle={[shared.grid, !tvMode && Platform.OS !== "web" && { paddingTop: 112 }]}
      scrollEventThrottle={32}
      onScroll={tvMode || Platform.OS === "web" ? undefined : (e) => reportChromeScroll(e.nativeEvent.contentOffset.y, tvMode)}
      columnWrapperStyle={{ gap }}
      getItemLayout={(_data, rowIndex) => ({
        length: cardHeight + gap,
        offset: (cardHeight + gap) * rowIndex,
        index: rowIndex,
      })}
      initialNumToRender={9}
      maxToRenderPerBatch={6}
      updateCellsBatchingPeriod={40}
      windowSize={tvMode ? 7 : 5}
      removeClippedSubviews={false}
      renderItem={({ item: row, index: rowIdx }) => (
        <View style={{ width: cardWidth }}>
          {row.kind === "aw" ? (
            <PosterCard
              tvGridFocusProps={posterGridFocus.getProps(rowIdx, rows.length, columns)}
              onFocus={() => scrollRow(rowIdx)}
              uri={row.item.poster || null}
              title={row.item.titleAr || row.item.title}
              seasons={row.item.seasons.length}
              tint="rgba(255,255,255,0.72)"
              badge={trustedLegacyBadge(row.item, "animewitcher")}
              badgeTint="rgba(10, 11, 15, 0.84)"
              cardWidth={cardWidth}
              cardHeight={cardHeight}
            tvMode={tvMode}
              onPress={() => openDetail(row.item)}
            />
          ) : (
            <PosterCard
              tvGridFocusProps={posterGridFocus.getProps(rowIdx, rows.length, columns)}
              onFocus={() => scrollRow(rowIdx)}
              uri={row.item.poster_url || row.item.backdrop_url || null}
              title={row.item.title_ar || row.item.title || row.item.title_en || "عنوان"}
              seasons={0}
              tint="rgba(255,255,255,0.72)"
              badge={catalogBadge(row.item, "animation")}
              badgeTint="rgba(10, 11, 15, 0.84)"
              sourceBadge="StarDima"
              meta={`${row.item.media_type === "movie" ? "فيلم" : "مسلسل"}${row.item.episode_count ? ` · ${row.item.episode_count} حلقة` : ""}${row.item.release_year ? ` · ${row.item.release_year}` : ""}`}
              cardWidth={cardWidth}
              cardHeight={cardHeight}
            tvMode={tvMode}
              onPress={() => openCatalogDetail(row.item)}
            />
          )}
        </View>
      )}
      onEndReached={() => {
         if (searchQ.trim().length < 2 && !loadingMore && page < totalPages) loadPage(page + 1);
         void catalog.loadMore();
      }}
      onEndReachedThreshold={0.3}
       ListFooterComponent={loadingMore || catalog.loadingMore ? (
         <ActivityIndicator color={colors.accent} style={{ marginVertical: 16 }} />
       ) : catalog.error ? (
         <Pressable onPress={catalog.retry} focusable={tvMode}
            style={({ focused }) => [shared.retryBtn, tvMode && tvFocusStyle(focused)]}>
           <Ionicons name="refresh" size={15} color={colors.accent} />
           <Text style={[shared.retryText, { color: colors.buttonText }]}>إعادة تحميل القائمة</Text>
         </Pressable>
       ) : null}
      ListEmptyComponent={
        <View style={shared.center}>
           {catalog.loading ? <ActivityIndicator color={colors.accent} /> : null}
           <Text style={[shared.emptyText, { color: colors.textMuted }]}>
             {searchQ.length >= 2
               ? (searchLoad || catalog.loading ? "جاري البحث..." : "لا توجد نتائج")
               : catalog.loading ? "جارٍ تحميل القائمة..." : "لا يوجد محتوى"}
           </Text>
        </View>
      }
    />
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// كرتون مدبلج list
// ─────────────────────────────────────────────────────────

function dubbedImgUri(s: DubbedSeries, base: string): string | null {
  const img = s.poster || s.image;
  if (!img) return null;
  if (img.startsWith("http")) return img;
  if (img.startsWith("/api/dubbed/img")) return `${base}${img}`;
  const f = img.split("?f=")[1] || img.split("/").pop();
  return f ? `${base}/api/dubbed/img?f=${f}` : null;
}

function CartoonList({ searchQ }: { searchQ: string }) {
  const colors = useColors();
  const { width } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const { gridWidth, columns, gap, cardWidth, cardHeight } = getGridMetrics(width, tvMode);
  const posterGridFocus = useTvGridFocus(tvMode);
  const listRef = useRef<FlatList<any>>(null);
  const scrollRow = useCallback((idx: number) => {
    if (!tvMode) return;
    const row = Math.floor(idx / columns);
    try { listRef.current?.scrollToIndex({ index: row, animated: true, viewPosition: 0.35 }); }
    catch { listRef.current?.scrollToOffset({ offset: Math.max(0, row * (cardHeight + gap)), animated: true }); }
  }, [tvMode, columns, cardHeight, gap]);
  const router = useRouter();
  const BASE = getBaseUrl();
  const catalog = useDubbedCatalogFeed("cartoon", searchQ);
  const [sortFilter,  setSortFilter]  = useState<DubbedSortOrder>("newest");
  const [series,      setSeries]      = useState<DubbedSeries[]>([]);
  const [page,        setPage]        = useState(1);
  const [totalPages,  setTotalPages]  = useState(1);
  const [loading,     setLoading]     = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError,   setLoadError]   = useState(false);
  const [searchRes,   setSearchRes]   = useState<DubbedSeries[]>([]);
  const [searchLoad,  setSearchLoad]  = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seriesRef = useRef<DubbedSeries[]>([]);
  const catalogCtrlRef = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef(false);
  const [cacheReady, setCacheReady] = useState(false);

  const loadPage = useCallback(async (p: number, reset = false) => {
    if (!reset && loadingMoreRef.current) return;
    if (reset) {
      catalogCtrlRef.current?.abort();
      loadingMoreRef.current = false;
      setLoadingMore(false);
      setLoadError(false);
      if (!seriesRef.current.length) setLoading(true);
    } else {
      loadingMoreRef.current = true;
      setLoadingMore(true);
    }
    const ctrl = new AbortController();
    catalogCtrlRef.current = ctrl;
    try {
      const r = await fetch(`${BASE}/api/dubbed/catalog?page=${p}`, { signal: ctrl.signal });
      if (!r.ok) throw new Error(`catalog ${r.status}`);
      const d = await r.json();
      if (!Array.isArray(d.results)) throw new Error("invalid catalog response");
      if (ctrl.signal.aborted) return;
      const filteredResults = d.results.filter(isLegacyCartoonEntry) as DubbedSeries[];
      const next = reset
        ? filteredResults
        : [...seriesRef.current, ...filteredResults];
      seriesRef.current = next;
      setSeries(next);
      setTotalPages(d.totalPages || 1);
      setPage(p);
      if (reset) {
        void AsyncStorage.setItem(
          CARTOON_CATALOG_CACHE_KEY,
          JSON.stringify(next.slice(0, CARTOON_CATALOG_CACHE_LIMIT)),
        ).catch(() => {});
      }
    } catch (error: any) {
      if (error?.name !== "AbortError" && reset && !seriesRef.current.length) setLoadError(true);
    } finally {
      if (catalogCtrlRef.current === ctrl) {
        catalogCtrlRef.current = null;
        if (reset) setLoading(false);
        else {
          loadingMoreRef.current = false;
          setLoadingMore(false);
        }
      }
    }
  }, [BASE]);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(CARTOON_CATALOG_CACHE_KEY)
      .then(raw => {
        if (!active || !raw) return;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return;
        const cached = parsed.filter((item: any) =>
          item && typeof item === "object" &&
          typeof item.title === "string" &&
          Array.isArray(item.seasons) &&
          isLegacyCartoonEntry(item),
        ) as DubbedSeries[];
        if (cached.length) {
          seriesRef.current = cached;
          setSeries(cached);
          setLoadError(false);
          setLoading(false);
        }
      })
      .catch(() => {})
      .finally(() => { if (active) setCacheReady(true); });
    return () => {
      active = false;
      catalogCtrlRef.current?.abort();
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    if (cacheReady) void loadPage(1, true);
  }, [cacheReady, loadPage]);

  useEffect(() => {
    const q = searchQ.trim();
    if (q.length < 2) { setSearchRes([]); return; }
    setSearchLoad(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      try {
        const r = await fetch(`${BASE}/api/dubbed/search?q=${encodeURIComponent(q)}`);
        const d = await r.json();
        setSearchRes(
          (Array.isArray(d.results) ? d.results : [])
            .filter(isLegacyCartoonEntry),
        );
      } catch { setSearchRes([]); }
      setSearchLoad(false);
    }, 400);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [searchQ, BASE]);

  const openDetail = (s: DubbedSeries) => {
    router.push({
      pathname: "/dubbed/[id]",
      params: {
        id:      encodeURIComponent(s.key || s.title),
        title:   s.title,
        seasons: JSON.stringify(s.seasons),
        img:     s.poster || s.image || "",
      },
    });
  };

  const openCatalogDetail = (item: DubbedCatalogTitle) => {
    router.push({
      pathname: "/stardima-title" as any,
      params: { providerTitleId: item.provider_title_id },
    });
  };

  const displayList = searchQ.trim().length >= 2 ? searchRes : series;
  const mergedRows = mergeCatalogRows(
    displayList.map((item) => ({ kind: "dubbed" as const, item })),
    catalog.items.map((item) => ({ kind: "catalog" as const, item })),
  );
  const rows = sortDubbedRows(mergedRows, sortFilter, (row) =>
    row.kind === "dubbed"
      ? { title: row.item.title, year: (row.item as any).year }
      : { title: row.item.title_ar || row.item.title_en, year: row.item.release_year },
  );
  const displayedStarDima = rows.filter((row) => row.kind === "catalog").length;

  useEffect(() => {
    if (catalog.loading) return;
    console.info("[dubbed-catalog-feed]", JSON.stringify({
      section: "cartoon",
      retrievedFromApi: catalog.stats.retrievedFromApi,
      acceptedByBelongsInSection: catalog.stats.acceptedBySection,
      eligibleTotal: catalog.stats.eligibleTotal,
      providerTotal: catalog.stats.providerTotal,
      legacyDisplayed: displayList.length,
      totalDisplayed: rows.length,
      starDimaDisplayed: displayedStarDima,
      duplicatesSuppressed: Math.max(0, catalog.items.length - displayedStarDima),
    }));
  }, [
    catalog.loading,
    catalog.stats.retrievedFromApi,
    catalog.stats.acceptedBySection,
    catalog.stats.eligibleTotal,
    catalog.stats.providerTotal,
    catalog.items.length,
    displayList.length,
    rows.length,
    displayedStarDima,
  ]);

  if (loading && series.length === 0 && catalog.items.length === 0) return (
    <View style={shared.center}>
      <ActivityIndicator color={colors.accent} size="large" />
    </View>
  );

  if (loadError && series.length === 0 && catalog.items.length === 0 && !catalog.loading) return (
    <View style={shared.center}>
      <Ionicons name="cloud-offline-outline" size={42} color="rgba(167,139,250,0.55)" />
      <Text style={[shared.emptyText, { color: colors.textMuted }]}>تعذّر تحميل الكرتون المدبلج</Text>
      <Pressable onPress={() => {
        void loadPage(1, true);
        catalog.retry();
      }} focusable={tvMode}
            style={({ focused }) => [shared.retryBtn, tvMode && tvFocusStyle(focused)]}>
        <Ionicons name="refresh" size={15} color={colors.accent} />
        <Text style={[shared.retryText, { color: colors.buttonText }]}>إعادة المحاولة</Text>
      </Pressable>
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <DubbedSortBar
        value={sortFilter}
        onChange={setSortFilter}
        countText={rows.length > 0 ? `${rows.length} كرتون مدبلج` : "كرتون مدبلج"}
        accentColor="#F4F5F8"
        tvMode={tvMode}
      />
      <FlatList
      ref={listRef}
      data={rows}
      style={{ width: gridWidth, alignSelf: "center" }}
      key={`aw-cartoon-grid-${columns}`}
      keyExtractor={row => row.kind === "dubbed" ? `dubbed:${row.item.key || row.item.title}` : `catalog:${row.item.provider_title_id}`}
      numColumns={columns}
      contentContainerStyle={[shared.grid, !tvMode && Platform.OS !== "web" && { paddingTop: 112 }]}
      scrollEventThrottle={32}
      onScroll={tvMode || Platform.OS === "web" ? undefined : (e) => reportChromeScroll(e.nativeEvent.contentOffset.y, tvMode)}
      columnWrapperStyle={{ gap }}
      getItemLayout={(_data, rowIndex) => ({
        length: cardHeight + gap,
        offset: (cardHeight + gap) * rowIndex,
        index: rowIndex,
      })}
      initialNumToRender={9}
      maxToRenderPerBatch={6}
      updateCellsBatchingPeriod={40}
      windowSize={tvMode ? 7 : 5}
      removeClippedSubviews={false}
      renderItem={({ item: row, index: rowIdx }) => (
        <View style={{ width: cardWidth }}>
          {row.kind === "dubbed" ? (
            <PosterCard
              tvGridFocusProps={posterGridFocus.getProps(rowIdx, rows.length, columns)}
              onFocus={() => scrollRow(rowIdx)}
              uri={dubbedImgUri(row.item, BASE)}
              title={row.item.title}
              seasons={row.item.seasons.length}
              tint="rgba(255,255,255,0.72)"
              badge={trustedLegacyBadge(row.item, "arabic-toons")}
              badgeTint="rgba(10, 11, 15, 0.84)"
              cardWidth={cardWidth}
              cardHeight={cardHeight}
            tvMode={tvMode}
              onPress={() => openDetail(row.item)}
            />
          ) : (
            <PosterCard
              tvGridFocusProps={posterGridFocus.getProps(rowIdx, rows.length, columns)}
              onFocus={() => scrollRow(rowIdx)}
              uri={row.item.poster_url || row.item.backdrop_url || null}
              title={row.item.title_ar || row.item.title || row.item.title_en || "عنوان"}
              seasons={0}
              tint="rgba(255,255,255,0.72)"
              badge={catalogBadge(row.item, "cartoon")}
              badgeTint="rgba(10, 11, 15, 0.84)"
              sourceBadge="StarDima"
              meta={`${row.item.media_type === "movie" ? "فيلم" : "مسلسل"}${row.item.episode_count ? ` · ${row.item.episode_count} حلقة` : ""}${row.item.release_year ? ` · ${row.item.release_year}` : ""}`}
              cardWidth={cardWidth}
              cardHeight={cardHeight}
            tvMode={tvMode}
              onPress={() => openCatalogDetail(row.item)}
            />
          )}
        </View>
      )}
      onEndReached={() => {
        if (searchQ.trim().length < 2 && !loadingMore && page < totalPages) loadPage(page + 1);
        void catalog.loadMore();
      }}
      onEndReachedThreshold={0.3}
      ListFooterComponent={loadingMore || catalog.loadingMore ? (
        <ActivityIndicator color={colors.accent} style={{ marginVertical: 16 }} />
      ) : catalog.error ? (
        <Pressable onPress={catalog.retry} focusable={tvMode}
            style={({ focused }) => [shared.retryBtn, tvMode && tvFocusStyle(focused)]}>
          <Ionicons name="refresh" size={15} color={colors.accent} />
          <Text style={[shared.retryText, { color: colors.buttonText }]}>إعادة تحميل القائمة</Text>
        </Pressable>
      ) : null}
      ListEmptyComponent={
        <View style={shared.center}>
          {catalog.loading ? <ActivityIndicator color={colors.accent} /> : null}
          <Text style={[shared.emptyText, { color: colors.textMuted }]}>
            {searchQ.length >= 2
              ? (searchLoad || catalog.loading ? "جاري البحث..." : "لا توجد نتائج")
              : catalog.loading ? "جارٍ تحميل القائمة..." : "لا توجد أعمال كرتونية"}
          </Text>
        </View>
      }
    />
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// مسلسلات سبيستون list
// ─────────────────────────────────────────────────────────

function isSpacetoonSeries(item: unknown): item is SpacetoonSeries {
  if (!item || typeof item !== "object") return false;
  const row = item as Partial<SpacetoonSeries>;
  return row.provider === "sp" && Number.isSafeInteger(row.id) && typeof row.title === "string";
}

function SpacetoonList({ searchQ }: { searchQ: string }) {
  const colors = useColors();
  const { width } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const { gridWidth, columns, gap, cardWidth, cardHeight } = getGridMetrics(width, tvMode);
  const posterGridFocus = useTvGridFocus(tvMode);
  const listRef = useRef<FlatList<any>>(null);
  const scrollRow = useCallback((idx: number) => {
    if (!tvMode) return;
    const row = Math.floor(idx / columns);
    try { listRef.current?.scrollToIndex({ index: row, animated: true, viewPosition: 0.35 }); }
    catch { listRef.current?.scrollToOffset({ offset: Math.max(0, row * (cardHeight + gap)), animated: true }); }
  }, [tvMode, columns, cardHeight, gap]);
  const router = useRouter();
  const [posterRetryToken, setPosterRetryToken] = useState(0);
  useFocusEffect(useCallback(() => {
    setPosterRetryToken(token => token + 1);
  }, []));
  const BASE = getBaseUrl();
  const [sortFilter, setSortFilter] = useState<DubbedSortOrder>("newest");
  const queryPart = spacetoonQueryKey(searchQ);
  const queryKey = `${sortFilter}|${queryPart}`;
  const initialCache = spacetoonCatalogCache.get(queryKey);
  const [series, setSeries] = useState<SpacetoonSeries[]>(() => initialCache?.series ?? []);
  const [page, setPage] = useState(() => initialCache?.page ?? 1);
  const [totalPages, setTotalPages] = useState(() => initialCache?.totalPages ?? 1);
  const [loading, setLoading] = useState(() => !initialCache?.series.length);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [failedPage, setFailedPage] = useState<number | null>(null);
  const loadingMoreRef = useRef(false);
  const requestIdRef = useRef(0);

  const loadPage = useCallback(async (nextPage: number, reset = false) => {
    if (!reset && loadingMoreRef.current) return;
    const requestId = ++requestIdRef.current;
    if (reset) {
      const cached = spacetoonCatalogCache.get(queryKey);
      loadingMoreRef.current = false;
      setLoading(!cached?.series.length);
      setLoadingMore(false);
      setLoadError(false);
      setFailedPage(null);
      setSeries(cached?.series ?? []);
      setPage(cached?.page ?? 1);
      setTotalPages(cached?.totalPages ?? 1);
    } else {
      loadingMoreRef.current = true;
      setLoadingMore(true);
    }

    try {
      const query = searchQ.trim().length >= 2 ? searchQ.trim() : "";
      const params = new URLSearchParams({
        page: String(nextPage),
        limit: "36",
        provider: "sp",
        order: sortFilter,
      });
      if (query) params.set("q", query);
      const response = await fetch(`${BASE}/api/dubbed/carateen/catalog?${params}`);
      if (!response.ok) throw new Error(`catalog_${response.status}`);
      const data = await response.json();
      if (requestId !== requestIdRef.current) return;

      const results = Array.isArray(data.results)
        ? data.results.filter(isSpacetoonSeries)
        : [];
      const responsePage = Number(data.page) || nextPage;
      const responseTotalPages = Math.max(1, Number(data.totalPages) || 1);
      const cached = spacetoonCatalogCache.get(queryKey);
      const merged = new Map<number, SpacetoonSeries>();
      if (reset) {
        for (const item of results) merged.set(item.id, item);
        for (const item of cached?.series ?? []) {
          if (!merged.has(item.id)) merged.set(item.id, item);
        }
      } else {
        for (const item of cached?.series ?? []) merged.set(item.id, item);
        for (const item of results) merged.set(item.id, item);
      }
      const nextSeries = [...merged.values()];
      const nextCachedPage = reset && cached?.series.length
        ? Math.max(responsePage, cached.page)
        : responsePage;
      rememberSpacetoonCatalog(queryKey, {
        series: nextSeries,
        page: nextCachedPage,
        totalPages: responseTotalPages,
        savedAt: Date.now(),
      });
      setSeries(nextSeries);
      setPage(nextCachedPage);
      setTotalPages(responseTotalPages);
      setLoadError(false);
      setFailedPage(null);
    } catch {
      if (requestId === requestIdRef.current) {
        setLoadError(true);
        setFailedPage(nextPage);
      }
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
        setLoadingMore(false);
        loadingMoreRef.current = false;
      }
    }
  }, [BASE, queryKey, searchQ, sortFilter]);

  useEffect(() => {
    requestIdRef.current += 1;
    loadingMoreRef.current = false;
    const cached = spacetoonCatalogCache.get(queryKey);
    if (cached) {
      setSeries(cached.series);
      setPage(cached.page);
      setTotalPages(cached.totalPages);
      setLoading(false);
      setLoadingMore(false);
      loadingMoreRef.current = false;
      setLoadError(false);
      setFailedPage(null);
    } else {
      setSeries([]);
      setPage(1);
      setTotalPages(1);
      setLoading(true);
      setLoadError(false);
      setFailedPage(null);
    }

    if (cached && Date.now() - cached.savedAt < SPACETOON_CATALOG_CACHE_TTL_MS) {
      return;
    }

    const timer = setTimeout(() => { void loadPage(1, true); }, queryPart ? 300 : 0);
    return () => clearTimeout(timer);
  }, [loadPage, queryKey]);

  useEffect(() => () => {
    requestIdRef.current += 1;
    loadingMoreRef.current = false;
  }, []);

  const openDetail = (item: SpacetoonSeries) => {
    router.push({
      pathname: "/dubbed/[id]",
      params: {
        id: `sp-${item.id}`,
        provider: "sp",
        showId: String(item.id),
        isMovie: item.isMovie ? "1" : "0",
        title: item.title,
        img: item.image,
      },
    });
  };

  return (
    <View style={{ flex: 1 }}>
      <DubbedSortBar
        value={sortFilter}
        onChange={setSortFilter}
        countText={series.length > 0 ? `${series.length} عمل سبيستون` : "سبيستون"}
        accentColor="#F4F5F8"
        tvMode={tvMode}
      />
      <FlatList
      ref={listRef}
      data={series}
      style={{ width: gridWidth, alignSelf: "center" }}
      key={`spacetoon-grid-${columns}`}
      onScrollToIndexFailed={({ index: r }) => listRef.current?.scrollToOffset({ offset: Math.max(0, r * (cardHeight + gap)), animated: true })}
      keyExtractor={item => `sp:${item.id}`}
      numColumns={columns}
      contentContainerStyle={[shared.grid, !tvMode && Platform.OS !== "web" && { paddingTop: 112 }]}
      scrollEventThrottle={32}
      onScroll={tvMode || Platform.OS === "web" ? undefined : (e) => reportChromeScroll(e.nativeEvent.contentOffset.y, tvMode)}
      columnWrapperStyle={{ gap }}
      getItemLayout={(_data, rowIndex) => ({
        length: cardHeight + gap,
        offset: (cardHeight + gap) * rowIndex,
        index: rowIndex,
      })}
      initialNumToRender={9}
      maxToRenderPerBatch={6}
      updateCellsBatchingPeriod={40}
      windowSize={tvMode ? 7 : 5}
      removeClippedSubviews={false}
      renderItem={({ item, index: rowIdx }) => (
        <View style={{ width: cardWidth }}>
          <PosterCard
            tvGridFocusProps={posterGridFocus.getProps(rowIdx, series.length, columns)}
            onFocus={() => scrollRow(rowIdx)}
            uri={item.image || null}
            title={item.title}
            seasons={0}
            tint="rgba(255,255,255,0.72)"
            retryToken={posterRetryToken}
            retryDelayMs={(item.id % 5) * 90}
            meta={`${item.isMovie ? "فيلم" : "مسلسل"}${item.episodeCount ? ` · ${item.episodeCount} حلقة` : ""}${item.year ? ` · ${item.year}` : ""}`}
            testID={`spacetoon-title-${item.id}`}
            cardWidth={cardWidth}
            cardHeight={cardHeight}
            tvMode={tvMode}
            itemPayload={item}
            onSelectItem={openDetail}
          />
        </View>
      )}
      onEndReached={() => {
        if (!loading && !loadingMore && page < totalPages) void loadPage(page + 1);
      }}
      onEndReachedThreshold={0.35}
      ListFooterComponent={loadingMore ? (
        <ActivityIndicator color={colors.accent} style={{ marginVertical: 16 }} />
      ) : loadError && series.length > 0 ? (
        <Pressable
          onPress={() => {
            const retryPage = failedPage ?? page + 1;
            void loadPage(retryPage, retryPage === 1);
          }}
          focusable={tvMode}
            style={({ focused }) => [shared.retryBtn, tvMode && tvFocusStyle(focused)]}
        >
          <Ionicons name="refresh" size={15} color={colors.accent} />
          <Text style={[shared.retryText, { color: colors.buttonText }]}>تعذّر تحميل المزيد — أعد المحاولة</Text>
        </Pressable>
      ) : null}
      ListEmptyComponent={
        <View style={shared.center}>
          {loading ? <ActivityIndicator color={colors.accent} /> : null}
          {loadError && !loading ? (
            <>
              <Text style={[shared.emptyText, { color: colors.textMuted }]}>تعذّر تحميل مسلسلات سبيستون</Text>
              <Pressable onPress={() => { void loadPage(1, true); }} focusable={tvMode}
            style={({ focused }) => [shared.retryBtn, tvMode && tvFocusStyle(focused)]}>
                <Ionicons name="refresh" size={15} color={colors.accent} />
                <Text style={[shared.retryText, { color: colors.buttonText }]}>إعادة المحاولة</Text>
              </Pressable>
            </>
          ) : !loading ? (
            <Text style={[shared.emptyText, { color: colors.textMuted }]}>
              {searchQ.trim().length >= 2 ? "لا توجد نتائج مطابقة" : "لا توجد مسلسلات سبيستون"}
            </Text>
          ) : null}
        </View>
      }
    />
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// كرتون مدبلج 2 list (StarDima V2)
// ─────────────────────────────────────────────────────────

function isCartoon2Item(item: unknown): item is Cartoon2Item {
  if (!item || typeof item !== "object") return false;
  const row = item as Partial<Cartoon2Item>;
  return row.provider === "sd2" && typeof row.slug === "string" && typeof row.title === "string";
}

function Cartoon2List({ searchQ }: { searchQ: string }) {
  const colors = useColors();
  const { width } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const { gridWidth, columns, gap, cardWidth, cardHeight } = getGridMetrics(width, tvMode);
  const posterGridFocus = useTvGridFocus(tvMode);
  const listRef = useRef<FlatList<any>>(null);
  const scrollRow = useCallback((idx: number) => {
    if (!tvMode) return;
    const row = Math.floor(idx / columns);
    try { listRef.current?.scrollToIndex({ index: row, animated: true, viewPosition: 0.35 }); }
    catch { listRef.current?.scrollToOffset({ offset: Math.max(0, row * (cardHeight + gap)), animated: true }); }
  }, [tvMode, columns, cardHeight, gap]);
  const router = useRouter();
  const [posterRetryToken, setPosterRetryToken] = useState(0);
  useFocusEffect(useCallback(() => {
    setPosterRetryToken(token => token + 1);
  }, []));
  const BASE = getBaseUrl();
  const [typeFilter, setTypeFilter] = useState<Cartoon2TypeFilter>("all");
  const [orderFilter, setOrderFilter] = useState<Cartoon2OrderFilter>("newest");
  const queryPart = spacetoonQueryKey(searchQ);
  const cacheKey = `${typeFilter}|${orderFilter}|${queryPart}`;
  const initialCache = cartoon2CatalogCache.get(cacheKey);
  const [items, setItems] = useState<Cartoon2Item[]>(() => initialCache?.items ?? []);
  const [page, setPage] = useState(() => initialCache?.page ?? 1);
  const [totalPages, setTotalPages] = useState(() => initialCache?.totalPages ?? 1);
  const [loading, setLoading] = useState(() => !initialCache?.items.length);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [failedPage, setFailedPage] = useState<number | null>(null);
  const loadingMoreRef = useRef(false);
  const requestIdRef = useRef(0);

  const loadPage = useCallback(async (nextPage: number, reset = false) => {
    if (!reset && loadingMoreRef.current) return;
    const requestId = ++requestIdRef.current;
    if (reset) {
      const cached = cartoon2CatalogCache.get(cacheKey);
      loadingMoreRef.current = false;
      setLoading(!cached?.items.length);
      setLoadingMore(false);
      setLoadError(false);
      setFailedPage(null);
      setItems(cached?.items ?? []);
      setPage(cached?.page ?? 1);
      setTotalPages(cached?.totalPages ?? 1);
    } else {
      loadingMoreRef.current = true;
      setLoadingMore(true);
    }
    try {
      const query = searchQ.trim().length >= 2 ? searchQ.trim() : "";
      const params = new URLSearchParams({
        page: String(nextPage),
        limit: "36",
        type: typeFilter,
        order: orderFilter,
      });
      if (query) params.set("q", query);
      const response = await fetch(`${BASE}/api/dubbed/sd2/catalog?${params}`);
      if (!response.ok) throw new Error(`sd2_catalog_${response.status}`);
      const data = await response.json();
      if (requestId !== requestIdRef.current) return;
      const results = Array.isArray(data.results) ? data.results.filter(isCartoon2Item) : [];
      const responsePage = Number(data.page) || nextPage;
      const responseTotalPages = Math.max(1, Number(data.totalPages) || 1);
      const cached = cartoon2CatalogCache.get(cacheKey);
      const merged = new Map<string, Cartoon2Item>();
      if (reset) {
        for (const item of results) merged.set(`${item.mediaType}:${item.slug}`, item);
        for (const item of cached?.items ?? []) {
          const k = `${item.mediaType}:${item.slug}`;
          if (!merged.has(k)) merged.set(k, item);
        }
      } else {
        for (const item of cached?.items ?? []) merged.set(`${item.mediaType}:${item.slug}`, item);
        for (const item of results) merged.set(`${item.mediaType}:${item.slug}`, item);
      }
      const nextItems = [...merged.values()];
      const nextCachedPage = reset && cached?.items.length ? Math.max(responsePage, cached.page) : responsePage;
      rememberCartoon2Catalog(cacheKey, {
        items: nextItems,
        page: nextCachedPage,
        totalPages: responseTotalPages,
        savedAt: Date.now(),
      });
      setItems(nextItems);
      setPage(nextCachedPage);
      setTotalPages(responseTotalPages);
      if (nextPage === 1) {
        for (const it of results.slice(0, 12)) {
          const pUri = posterRequestUri(it.image || null, tvMode);
          if (pUri) Image.prefetch(pUri).catch(() => {});
        }
      }
      setLoadError(false);
      setFailedPage(null);
    } catch {
      if (requestId === requestIdRef.current) {
        setLoadError(true);
        setFailedPage(nextPage);
      }
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
        setLoadingMore(false);
        loadingMoreRef.current = false;
      }
    }
  }, [BASE, cacheKey, orderFilter, searchQ, typeFilter]);

  useEffect(() => {
    requestIdRef.current += 1;
    loadingMoreRef.current = false;
    const cached = cartoon2CatalogCache.get(cacheKey);
    if (cached) {
      setItems(cached.items);
      setPage(cached.page);
      setTotalPages(cached.totalPages);
      setLoading(false);
      setLoadingMore(false);
      setLoadError(false);
      setFailedPage(null);
    } else {
      setItems([]);
      setPage(1);
      setTotalPages(1);
      setLoading(true);
      setLoadError(false);
      setFailedPage(null);
    }
    if (cached && Date.now() - cached.savedAt < SPACETOON_CATALOG_CACHE_TTL_MS) return;
    if (!cached && cacheKey === "all|newest|") {
      void hydrateAndPrewarmCartoon2Catalog().then(() => {
        const hydrated = cartoon2CatalogCache.get("all|newest|");
        if (hydrated && hydrated.items.length > 0) {
          setItems(hydrated.items);
          setPage(hydrated.page);
          setTotalPages(hydrated.totalPages);
          setLoading(false);
        }
      });
    }
    const timer = setTimeout(() => { void loadPage(1, true); }, queryPart ? 300 : 0);
    return () => clearTimeout(timer);
  }, [cacheKey, loadPage, queryPart]);

  useEffect(() => () => {
    requestIdRef.current += 1;
    loadingMoreRef.current = false;
  }, []);

  const openDetail = (item: Cartoon2Item) => {
    router.push({
      pathname: "/dubbed/[id]",
      params: {
        id: `sd2-${item.slug}`,
        provider: "sd2",
        showId: item.slug,
        slug: item.slug,
        isMovie: item.isMovie ? "1" : "0",
        title: item.title,
        img: item.image || "",
        languageLabel: item.languageLabel || "",
      },
    });
  };

  const cycleOrder = () => {
    setOrderFilter(prev => prev === "newest" ? "oldest" : prev === "oldest" ? "title" : "newest");
  };
  const orderLabel = orderFilter === "newest" ? "الأحدث" : orderFilter === "oldest" ? "الأقدم" : "بالاسم";

  return (
    <View style={{ flex: 1 }}>
      <View style={[s.filterBar, { borderBottomColor: colors.border }]}>
        <View style={s.filterGroup}>
          {([
            { key: "all" as const, label: "الكل" },
            { key: "series" as const, label: "مسلسلات" },
            { key: "movie" as const, label: "أفلام" },
          ]).map(opt => {
            const active = typeFilter === opt.key;
            return (
              <Pressable
                key={opt.key}
                onPress={() => setTypeFilter(opt.key)}
                focusable={tvMode}
                style={({ focused }) => [
                  s.filterChip,
                  { backgroundColor: colors.surface, borderColor: colors.border },
                  active && { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Text style={[s.filterChipText, { color: active ? colors.textPrimary : colors.textSecondary }]}>{opt.label}</Text>
              </Pressable>
            );
          })}
        </View>
        <Pressable
          onPress={cycleOrder}
          focusable={tvMode}
          style={({ focused }) => [
            s.sortChip,
            { backgroundColor: colors.surface, borderColor: colors.border },
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Ionicons name="swap-vertical" size={13} color={colors.accent} />
          <Text style={[s.filterChipText, { color: colors.textPrimary }]}>{orderLabel}</Text>
        </Pressable>
      </View>

      <FlatList
        ref={listRef}
        data={items}
        style={{ width: gridWidth, alignSelf: "center" }}
        key={`cartoon2-grid-${columns}`}
        onScrollToIndexFailed={({ index: r }) => listRef.current?.scrollToOffset({ offset: Math.max(0, r * (cardHeight + gap)), animated: true })}
        keyExtractor={item => `sd2:${item.mediaType}:${item.slug}`}
        numColumns={columns}
        contentContainerStyle={[shared.grid, !tvMode && Platform.OS !== "web" && { paddingTop: 112 }]}
      scrollEventThrottle={32}
      onScroll={tvMode || Platform.OS === "web" ? undefined : (e) => reportChromeScroll(e.nativeEvent.contentOffset.y, tvMode)}
        columnWrapperStyle={{ gap }}
        initialNumToRender={10}
        maxToRenderPerBatch={6}
        updateCellsBatchingPeriod={50}
        windowSize={tvMode ? 9 : 7}
        removeClippedSubviews={false}
        renderItem={({ item, index: rowIdx }) => (
          <View style={{ width: cardWidth }}>
            <PosterCard
              tvGridFocusProps={posterGridFocus.getProps(rowIdx, items.length, columns)}
              onFocus={() => scrollRow(rowIdx)}
              uri={item.image || null}
              title={item.title}
              seasons={0}
              tint="rgba(255,255,255,0.72)"
              badge={item.languageLabel}
              badgeTint="rgba(10, 11, 15, 0.84)"
              retryToken={posterRetryToken}
              retryDelayMs={(item.id % 5) * 90}
              meta={`${item.isMovie ? "فيلم" : "مسلسل"}${item.year ? ` · ${item.year}` : ""}`}
              testID={`cartoon2-title-${item.slug}`}
              cardWidth={cardWidth}
              cardHeight={cardHeight}
            tvMode={tvMode}
              itemPayload={item}
              onSelectItem={openDetail}
            />
          </View>
        )}
        onEndReached={() => {
          if (!loading && !loadingMore && page < totalPages) void loadPage(page + 1);
        }}
        onEndReachedThreshold={0.35}
        ListFooterComponent={loadingMore ? (
          <ActivityIndicator color={colors.accent} style={{ marginVertical: 16 }} />
        ) : loadError && items.length > 0 ? (
          <Pressable
            onPress={() => {
              const retryPage = failedPage ?? page + 1;
              void loadPage(retryPage, retryPage === 1);
            }}
            focusable={tvMode}
            style={({ focused }) => [shared.retryBtn, tvMode && tvFocusStyle(focused)]}
          >
            <Ionicons name="refresh" size={15} color={colors.accent} />
            <Text style={[shared.retryText, { color: colors.buttonText }]}>تعذّر تحميل المزيد — أعد المحاولة</Text>
          </Pressable>
        ) : null}
        ListEmptyComponent={
          <View style={shared.center}>
            {loading ? <ActivityIndicator color={colors.accent} /> : null}
            {loadError && !loading ? (
              <>
                <Text style={[shared.emptyText, { color: colors.textMuted }]}>تعذّر تحميل كرتون مدبلج 2</Text>
                <Pressable onPress={() => { void loadPage(1, true); }} focusable={tvMode}
            style={({ focused }) => [shared.retryBtn, tvMode && tvFocusStyle(focused)]}>
                  <Ionicons name="refresh" size={15} color={colors.accent} />
                  <Text style={[shared.retryText, { color: colors.buttonText }]}>إعادة المحاولة</Text>
                </Pressable>
              </>
            ) : !loading ? (
              <Text style={[shared.emptyText, { color: colors.textMuted }]}>
                {searchQ.trim().length >= 2 ? "لا توجد نتائج مطابقة" : "لا توجد أعمال متاحة"}
              </Text>
            ) : null}
          </View>
        }
      />
    </View>
  );
}


// ─────────────────────────────────────────────────────────
// أنمي مدبلج list (AnimeZid)
// ─────────────────────────────────────────────────────────

function isAnimeZidItem(item: unknown): item is AnimeZidItem {
  if (!item || typeof item !== "object") return false;
  const row = item as Partial<AnimeZidItem>;
  return typeof row.slug === "string" && row.slug.length > 0 && typeof row.title === "string";
}

function rememberAnimeZidCatalog(key: string, entry: AnimeZidCacheEntry): void {
  animeZidCatalogCache.delete(key);
  animeZidCatalogCache.set(key, entry);
  while (animeZidCatalogCache.size > 10) {
    const oldest = animeZidCatalogCache.keys().next().value;
    if (oldest === undefined) break;
    animeZidCatalogCache.delete(oldest);
  }
  if (key === "newest|" && entry.items.length > 0) {
    AsyncStorage.setItem(
      ANIMEZID_CATALOG_CACHE_KEY,
      JSON.stringify({
        items: entry.items.slice(0, 220),
        page: entry.page,
        totalPages: entry.totalPages,
        savedAt: entry.savedAt,
      }),
    ).catch(() => {});
  }
}

async function hydrateAnimeZidCatalog(): Promise<void> {
  if (animeZidStorageHydrated) return;
  animeZidStorageHydrated = true;
  try {
    const raw = await AsyncStorage.getItem(ANIMEZID_CATALOG_CACHE_KEY);
    if (raw && !animeZidCatalogCache.has("newest|")) {
      const parsed = JSON.parse(raw) as AnimeZidCacheEntry;
      if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
        animeZidCatalogCache.set("newest|", {
          items: parsed.items,
          page: Number(parsed.page) || 1,
          totalPages: Math.max(1, Number(parsed.totalPages) || 1),
          savedAt: Number(parsed.savedAt) || 0,
        });
      }
    }
  } catch {}
}

function DubbedAnimeList({ searchQ }: { searchQ: string }) {
  const colors = useColors();
  const { width } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const { gridWidth, columns, gap, cardWidth, cardHeight } = getGridMetrics(width, tvMode);
  const posterGridFocus = useTvGridFocus(tvMode);
  const listRef = useRef<FlatList<any>>(null);
  const scrollRow = useCallback((idx: number) => {
    if (!tvMode) return;
    const row = Math.floor(idx / columns);
    try { listRef.current?.scrollToIndex({ index: row, animated: true, viewPosition: 0.35 }); }
    catch { listRef.current?.scrollToOffset({ offset: Math.max(0, row * (cardHeight + gap)), animated: true }); }
  }, [tvMode, columns, cardHeight, gap]);
  const router = useRouter();
  const [posterRetryToken, setPosterRetryToken] = useState(0);
  useFocusEffect(useCallback(() => {
    setPosterRetryToken(token => token + 1);
  }, []));
  const BASE = getBaseUrl();
  const [sortFilter, setSortFilter] = useState<AnimeZidSortFilter>("newest");
  const queryPart = spacetoonQueryKey(searchQ);
  const cacheKey = `${sortFilter}|${queryPart}`;
  const initialCache = animeZidCatalogCache.get(cacheKey);
  const [items, setItems] = useState<AnimeZidItem[]>(() => initialCache?.items ?? []);
  const [page, setPage] = useState(() => initialCache?.page ?? 1);
  const [totalPages, setTotalPages] = useState(() => initialCache?.totalPages ?? 1);
  const [loading, setLoading] = useState(() => !initialCache?.items.length);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [failedPage, setFailedPage] = useState<number | null>(null);
  const loadingMoreRef = useRef(false);
  const requestIdRef = useRef(0);

  const loadPage = useCallback(async (nextPage: number, reset = false) => {
    if (!reset && loadingMoreRef.current) return;
    const requestId = ++requestIdRef.current;
    if (reset) {
      const cached = animeZidCatalogCache.get(cacheKey);
      loadingMoreRef.current = false;
      setLoading(!cached?.items.length);
      setLoadingMore(false);
      setLoadError(false);
      setFailedPage(null);
      setItems(cached?.items ?? []);
      setPage(cached?.page ?? 1);
      setTotalPages(cached?.totalPages ?? 1);
    } else {
      loadingMoreRef.current = true;
      setLoadingMore(true);
    }
    try {
      const query = searchQ.trim().length >= 2 ? searchQ.trim() : "";
      const params = new URLSearchParams({
        page: String(nextPage),
        sort: sortFilter,
      });
      if (query) params.set("q", query);
      const response = await fetch(`${BASE}/api/dubbed/animezid/catalog?${params}`);
      if (!response.ok) throw new Error(`animezid_catalog_${response.status}`);
      const data = await response.json();
      if (requestId !== requestIdRef.current) return;
      const results = Array.isArray(data.results) ? data.results.filter(isAnimeZidItem) : [];
      const responsePage = Number(data.page) || nextPage;
      const responseTotalPages = Math.max(1, Number(data.totalPages) || 1);
      const cached = animeZidCatalogCache.get(cacheKey);
      const merged = new Map<string, AnimeZidItem>();
      if (reset) {
        for (const item of results) merged.set(item.slug, item);
        if (!query) {
          for (const item of cached?.items ?? []) {
            if (!merged.has(item.slug)) merged.set(item.slug, item);
          }
        }
      } else {
        for (const item of cached?.items ?? []) merged.set(item.slug, item);
        for (const item of results) merged.set(item.slug, item);
      }
      const nextItems = [...merged.values()];
      const nextCachedPage = reset && !query && cached?.items.length ? Math.max(responsePage, cached.page) : responsePage;
      rememberAnimeZidCatalog(cacheKey, {
        items: nextItems,
        page: nextCachedPage,
        totalPages: responseTotalPages,
        savedAt: Date.now(),
      });
      setItems(nextItems);
      setPage(nextCachedPage);
      setTotalPages(responseTotalPages);
      if (nextPage === 1) {
        for (const it of results.slice(0, 12)) {
          const pUri = posterRequestUri(it.poster || null, tvMode);
          if (pUri) Image.prefetch(pUri).catch(() => {});
        }
      }
      setLoadError(false);
      setFailedPage(null);
    } catch {
      if (requestId === requestIdRef.current) {
        setLoadError(true);
        setFailedPage(nextPage);
      }
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
        setLoadingMore(false);
        loadingMoreRef.current = false;
      }
    }
  }, [BASE, cacheKey, searchQ, sortFilter]);

  useEffect(() => {
    requestIdRef.current += 1;
    loadingMoreRef.current = false;
    const cached = animeZidCatalogCache.get(cacheKey);
    if (cached) {
      setItems(cached.items);
      setPage(cached.page);
      setTotalPages(cached.totalPages);
      setLoading(false);
      setLoadingMore(false);
      setLoadError(false);
      setFailedPage(null);
    } else {
      setItems([]);
      setPage(1);
      setTotalPages(1);
      setLoading(true);
      setLoadError(false);
      setFailedPage(null);
    }
    if (cached && Date.now() - cached.savedAt < SPACETOON_CATALOG_CACHE_TTL_MS) return;
    if (!cached && cacheKey === "newest|") {
      void hydrateAnimeZidCatalog().then(() => {
        const hydrated = animeZidCatalogCache.get("newest|");
        if (hydrated && hydrated.items.length > 0) {
          setItems(hydrated.items);
          setPage(hydrated.page);
          setTotalPages(hydrated.totalPages);
          setLoading(false);
        }
      });
    }
    const timer = setTimeout(() => { void loadPage(1, true); }, queryPart ? 300 : 0);
    return () => clearTimeout(timer);
  }, [cacheKey, loadPage, queryPart]);

  useEffect(() => () => {
    requestIdRef.current += 1;
    loadingMoreRef.current = false;
  }, []);

  const openDetail = useCallback((item: AnimeZidItem) => {
    router.push({
      pathname: "/dubbed-anime/[slug]" as any,
      params: {
        slug: item.slug,
        title: item.title,
        poster: item.poster || "",
      },
    });
  }, [router]);

  const sortOptions: { key: AnimeZidSortFilter; label: string }[] = [
    { key: "newest", label: "الأحدث" },
    { key: "oldest", label: "الأقدم" },
    { key: "name", label: "بالاسم" },
  ];

  return (
    <View style={{ flex: 1 }}>
      <View style={[s.filterBar, { borderBottomColor: colors.border }]}>
        <View style={s.filterGroup}>
          {sortOptions.map(opt => {
            const active = sortFilter === opt.key;
            return (
              <Pressable
                key={opt.key}
                onPress={() => setSortFilter(opt.key)}
                focusable={tvMode}
                style={({ focused }) => [
                  s.filterChip,
                  { backgroundColor: colors.surface, borderColor: colors.border },
                  active && { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Text style={[s.filterChipText, { color: active ? colors.textPrimary : colors.textSecondary }]}>{opt.label}</Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={[s.filterChipText, { color: colors.textMuted }]}>
          {items.length > 0 ? `${items.length} أنمي مدبلج` : "أنمي مدبلج"}
        </Text>
      </View>

      <FlatList
        ref={listRef}
        data={items}
        style={{ width: gridWidth, alignSelf: "center" }}
        key={`animezid-grid-${columns}`}
        onScrollToIndexFailed={({ index: r }) => listRef.current?.scrollToOffset({ offset: Math.max(0, r * (cardHeight + gap)), animated: true })}
        keyExtractor={item => `az:${item.slug}`}
        numColumns={columns}
        contentContainerStyle={[shared.grid, !tvMode && Platform.OS !== "web" && { paddingTop: 112 }]}
      scrollEventThrottle={32}
      onScroll={tvMode || Platform.OS === "web" ? undefined : (e) => reportChromeScroll(e.nativeEvent.contentOffset.y, tvMode)}
        columnWrapperStyle={{ gap }}
        initialNumToRender={10}
        maxToRenderPerBatch={6}
        updateCellsBatchingPeriod={50}
        windowSize={tvMode ? 9 : 7}
        removeClippedSubviews={false}
        renderItem={({ item, index }) => {
          const metaParts: string[] = [];
          if (item.seasonsCount > 1) metaParts.push(`${item.seasonsCount} مواسم`);
          if (item.episodesCount > 0) metaParts.push(`${item.episodesCount} ح`);
          if (item.year) metaParts.push(item.year);
          return (
            <View style={{ width: cardWidth }}>
              <PosterCard
                tvGridFocusProps={posterGridFocus.getProps(index, items.length, columns)}
                onFocus={() => scrollRow(index)}
                uri={proxyPosterUrl(item.poster) || item.poster || null}
                title={item.title}
                seasons={item.seasonsCount}
                tint="rgba(255,255,255,0.72)"
                badge={item.badge || "مدبلج"}
                badgeTint="rgba(10, 11, 15, 0.84)"
                retryToken={posterRetryToken}
                retryDelayMs={(index % 5) * 90}
                meta={metaParts.join(" · ") || "أنمي مدبلج"}
                testID={`animezid-title-${item.slug}`}
                cardWidth={cardWidth}
                cardHeight={cardHeight}
                tvMode={tvMode}
                itemPayload={item}
                onSelectItem={openDetail}
              />
            </View>
          );
        }}
        onEndReached={() => {
          if (!loading && !loadingMore && page < totalPages) void loadPage(page + 1);
        }}
        onEndReachedThreshold={0.35}
        ListFooterComponent={loadingMore ? (
          <ActivityIndicator color={colors.accent} style={{ marginVertical: 16 }} />
        ) : loadError && items.length > 0 ? (
          <Pressable
            onPress={() => {
              const retryPage = failedPage ?? page + 1;
              void loadPage(retryPage, retryPage === 1);
            }}
            focusable={tvMode}
            style={({ focused }) => [shared.retryBtn, tvMode && tvFocusStyle(focused)]}
          >
            <Ionicons name="refresh" size={15} color={colors.accent} />
            <Text style={[shared.retryText, { color: colors.buttonText }]}>تعذّر تحميل المزيد — أعد المحاولة</Text>
          </Pressable>
        ) : null}
        ListEmptyComponent={
          <View style={shared.center}>
            {loading ? <ActivityIndicator color={colors.accent} /> : null}
            {loadError && !loading ? (
              <>
                <Text style={[shared.emptyText, { color: colors.textMuted }]}>تعذّر تحميل الأنمي المدبلج</Text>
                <Pressable onPress={() => { void loadPage(1, true); }} focusable={tvMode}
            style={({ focused }) => [shared.retryBtn, tvMode && tvFocusStyle(focused)]}>
                  <Ionicons name="refresh" size={15} color={colors.accent} />
                  <Text style={[shared.retryText, { color: colors.buttonText }]}>إعادة المحاولة</Text>
                </Pressable>
              </>
            ) : !loading ? (
              <Text style={[shared.emptyText, { color: colors.textMuted }]}>
                {searchQ.trim().length >= 2 ? "لا توجد نتائج مطابقة" : "لا توجد أعمال متاحة"}
              </Text>
            ) : null}
          </View>
        }
      />
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// أنميشن (مكتبة أفلام الأنميشن المدبلجة والمترجمة)
// ─────────────────────────────────────────────────────────
const LAROZA_ANIM_CACHE_KEY = "nova:laroza-anim:v1";
const LAROZA_CARTOON3_CACHE_KEY = "nova:laroza-cartoon3:v1";

function RiyoAnimationList({ searchQ }: { searchQ: string }) {
  const colors = useColors();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const { columns, gridWidth, gap, cardWidth, cardHeight } = getGridMetrics(width, tvMode);
  const posterGridFocus = useTvGridFocus(tvMode);
  const listRef = useRef<FlatList<LarozaCatalogItem>>(null);
  const scrollRow = useCallback((idx: number) => {
    if (!tvMode) return;
    const row = Math.floor(idx / columns);
    try { listRef.current?.scrollToIndex({ index: row, animated: true, viewPosition: 0.35 }); }
    catch { listRef.current?.scrollToOffset({ offset: Math.max(0, row * (cardHeight + gap)), animated: true }); }
  }, [tvMode, columns, cardHeight, gap]);

  const [audioFilter, setAudioFilter] = useState<LarozaAnimationFilter>("all");
  const [items, setItems] = useState<LarozaCatalogItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const reqIdRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const itemsCountRef = useRef(0);
  itemsCountRef.current = items.length;

  const loadPage = useCallback(async (nextPage: number, reset = false) => {
    if (!reset && loadingMoreRef.current) return;
    const myId = ++reqIdRef.current;
    if (reset) {
      loadingMoreRef.current = false;
      setLoadingMore(false);
      setLoadError(false);
      if (nextPage === 1) setLoading((prev) => itemsCountRef.current === 0 || prev);
    } else {
      loadingMoreRef.current = true;
      setLoadingMore(true);
    }
    try {
      const res = await fetchLarozaAnimationPage(nextPage, audioFilter, searchQ);
      if (myId !== reqIdRef.current) return;
      if (reset) {
        setItems(res.items);
        if (nextPage === 1 && audioFilter === "all" && !searchQ.trim() && res.items.length > 0) {
          void AsyncStorage.setItem(LAROZA_ANIM_CACHE_KEY, JSON.stringify(res.items.slice(0, 48))).catch(() => {});
        }
      } else {
        setItems((prev) => {
          const seen = new Set(prev.map((x) => x.vid));
          return [...prev, ...res.items.filter((x) => !seen.has(x.vid))];
        });
      }
      setPage(nextPage);
      setHasNextPage(res.hasNextPage);
      setLoadError(false);
    } catch {
      if (myId === reqIdRef.current && reset && itemsCountRef.current === 0) setLoadError(true);
    } finally {
      if (myId === reqIdRef.current) {
        setLoading(false);
        setLoadingMore(false);
        loadingMoreRef.current = false;
      }
    }
  }, [audioFilter, searchQ]);

  useEffect(() => {
    let active = true;
    if (audioFilter === "all" && !searchQ.trim()) {
      AsyncStorage.getItem(LAROZA_ANIM_CACHE_KEY)
        .then((raw) => {
          if (!active || !raw) return;
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setItems(parsed);
            setLoading(false);
          }
        })
        .catch(() => {});
    } else {
      setItems([]);
      setLoading(true);
    }
    const timer = setTimeout(() => { void loadPage(1, true); }, searchQ.trim() ? 320 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [audioFilter, searchQ]); // eslint-disable-line react-hooks/exhaustive-deps

  const openDetail = useCallback((item: LarozaCatalogItem) => {
    router.push({
      pathname: "/dubbed/[id]",
      params: {
        id: item.vid,
        provider: "laroza",
        showId: item.vid,
        isMovie: item.isMovie ? "1" : "0",
        title: item.displayTitle || item.seriesTitle || item.title,
        img: item.poster || "",
        languageLabel: item.isDubbed ? "مدبلج عربي" : item.isSubbed ? "مترجم" : "أنميشن",
      },
    });
  }, [router]);

  const filters: { key: LarozaAnimationFilter; label: string }[] = [
    { key: "all", label: "الكل" },
    { key: "dubbed", label: "مدبلج عربي" },
    { key: "subbed", label: "مترجم" },
  ];

  return (
    <View style={{ flex: 1 }}>
      <View style={[s.filterBar, { borderBottomColor: colors.border }]}>
        <View style={s.filterGroup}>
          {filters.map((f) => {
            const active = audioFilter === f.key;
            return (
              <Pressable
                key={f.key}
                onPress={() => setAudioFilter(f.key)}
                focusable={tvMode}
                style={({ focused }) => [
                  s.filterChip,
                  { backgroundColor: colors.surface, borderColor: colors.border },
                  active && { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Text style={[s.filterChipText, { color: active ? colors.textPrimary : colors.textSecondary }]}>{f.label}</Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={[s.filterChipText, { color: colors.textMuted }]}>
          {items.length > 0 ? `${items.length}${hasNextPage ? "+" : ""} عمل` : "أنميشن"}
        </Text>
      </View>
      <FlatList
        ref={listRef}
        data={items}
        style={{ width: gridWidth, alignSelf: "center" }}
        key={`riyo-anim-grid-${columns}`}
        onScrollToIndexFailed={({ index: r }) => listRef.current?.scrollToOffset({ offset: Math.max(0, r * (cardHeight + gap)), animated: true })}
        keyExtractor={(item) => `ra:${item.vid}`}
        numColumns={columns}
        contentContainerStyle={[shared.grid, !tvMode && Platform.OS !== "web" && { paddingTop: 112 }]}
      scrollEventThrottle={32}
      onScroll={tvMode || Platform.OS === "web" ? undefined : (e) => reportChromeScroll(e.nativeEvent.contentOffset.y, tvMode)}
        columnWrapperStyle={{ gap }}
        initialNumToRender={12}
        maxToRenderPerBatch={8}
        windowSize={tvMode ? 9 : 7}
        removeClippedSubviews={false}
        renderItem={({ item, index }) => (
          <View style={{ width: cardWidth }}>
            <PosterCard
              tvGridFocusProps={posterGridFocus.getProps(index, items.length, columns)}
              onFocus={() => scrollRow(index)}
              uri={item.poster || null}
              title={item.displayTitle || item.seriesTitle || item.title}
              seasons={item.episodeCount && item.episodeCount > 1 ? item.episodeCount : 0}
              tint="rgba(255,255,255,0.72)"
              badge={item.isDubbed ? "مدبلج" : item.isSubbed ? "مترجم" : "أنميشن"}
              badgeTint="rgba(10, 11, 15, 0.84)"
              meta={item.year ? String(item.year) : "أنميشن"}
              cardWidth={cardWidth}
              cardHeight={cardHeight}
              tvMode={tvMode}
              itemPayload={item}
              onSelectItem={openDetail}
            />
          </View>
        )}
        onEndReached={() => {
          if (!loading && !loadingMore && hasNextPage) void loadPage(page + 1);
        }}
        onEndReachedThreshold={0.35}
        ListFooterComponent={loadingMore ? <ActivityIndicator color={colors.accent} style={{ marginVertical: 16 }} /> : null}
        ListEmptyComponent={
          <View style={shared.center}>
            {loading ? <ActivityIndicator color={colors.accent} /> : loadError ? (
              <Pressable onPress={() => void loadPage(1, true)} focusable={tvMode} style={({ focused }) => [shared.retryBtn, tvMode && tvFocusStyle(focused)]}>
                <Ionicons name="refresh" size={15} color={colors.accent} />
                <Text style={[shared.retryText, { color: colors.buttonText }]}>إعادة المحاولة</Text>
              </Pressable>
            ) : (
              <Text style={[shared.emptyText, { color: colors.textMuted }]}>لا توجد نتائج</Text>
            )}
          </View>
        }
      />
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// كرتون 3 (مسلسلات وأفلام الكرتون المجمّعة)
// ─────────────────────────────────────────────────────────
function Cartoon3List({ searchQ }: { searchQ: string }) {
  const colors = useColors();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const { columns, gridWidth, gap, cardWidth, cardHeight } = getGridMetrics(width, tvMode);
  const posterGridFocus = useTvGridFocus(tvMode);
  const listRef = useRef<FlatList<LarozaCatalogItem>>(null);
  const scrollRow = useCallback((idx: number) => {
    if (!tvMode) return;
    const row = Math.floor(idx / columns);
    try { listRef.current?.scrollToIndex({ index: row, animated: true, viewPosition: 0.35 }); }
    catch { listRef.current?.scrollToOffset({ offset: Math.max(0, row * (cardHeight + gap)), animated: true }); }
  }, [tvMode, columns, cardHeight, gap]);

  const [typeFilter, setTypeFilter] = useState<LarozaCartoon3Filter>("all");
  const [items, setItems] = useState<LarozaCatalogItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const reqIdRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const itemsCountRef = useRef(0);
  itemsCountRef.current = items.length;

  const loadPage = useCallback(async (nextPage: number, reset = false) => {
    if (!reset && loadingMoreRef.current) return;
    const myId = ++reqIdRef.current;
    if (reset) {
      loadingMoreRef.current = false;
      setLoadingMore(false);
      setLoadError(false);
      if (nextPage === 1) setLoading((prev) => itemsCountRef.current === 0 || prev);
    } else {
      loadingMoreRef.current = true;
      setLoadingMore(true);
    }
    try {
      const res = await fetchLarozaCartoon3Page(nextPage, typeFilter, searchQ);
      if (myId !== reqIdRef.current) return;
      if (reset) {
        setItems(res.items);
        if (nextPage === 1 && typeFilter === "all" && !searchQ.trim() && res.items.length > 0) {
          void AsyncStorage.setItem(LAROZA_CARTOON3_CACHE_KEY, JSON.stringify(res.items.slice(0, 48))).catch(() => {});
        }
      } else {
        setItems((prev) => {
          const seen = new Set(prev.map((x) => x.seriesKey || x.vid));
          return [...prev, ...res.items.filter((x) => !seen.has(x.seriesKey || x.vid))];
        });
      }
      setPage(nextPage);
      setHasNextPage(res.hasNextPage);
      setLoadError(false);
    } catch {
      if (myId === reqIdRef.current && reset && itemsCountRef.current === 0) setLoadError(true);
    } finally {
      if (myId === reqIdRef.current) {
        setLoading(false);
        setLoadingMore(false);
        loadingMoreRef.current = false;
      }
    }
  }, [typeFilter, searchQ]);

  useEffect(() => {
    let active = true;
    if (typeFilter === "all" && !searchQ.trim()) {
      AsyncStorage.getItem(LAROZA_CARTOON3_CACHE_KEY)
        .then((raw) => {
          if (!active || !raw) return;
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setItems(parsed);
            setLoading(false);
          }
        })
        .catch(() => {});
    } else {
      setItems([]);
      setLoading(true);
    }
    const timer = setTimeout(() => { void loadPage(1, true); }, searchQ.trim() ? 320 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [typeFilter, searchQ]); // eslint-disable-line react-hooks/exhaustive-deps

  const openDetail = useCallback((item: LarozaCatalogItem) => {
    router.push({
      pathname: "/dubbed/[id]",
      params: {
        id: item.vid,
        provider: "laroza",
        showId: item.vid,
        isMovie: item.isMovie && (item.episodeCount || 1) <= 1 ? "1" : "0",
        title: item.seriesTitle || item.displayTitle || item.title,
        img: item.poster || "",
        languageLabel: item.isDubbed ? "مدبلج عربي" : "كرتون",
      },
    });
  }, [router]);

  const filters: { key: LarozaCartoon3Filter; label: string }[] = [
    { key: "all", label: "الكل" },
    { key: "series", label: "مسلسلات كرتون" },
    { key: "movie", label: "أفلام كرتون" },
  ];

  return (
    <View style={{ flex: 1 }}>
      <View style={[s.filterBar, { borderBottomColor: colors.border }]}>
        <View style={s.filterGroup}>
          {filters.map((f) => {
            const active = typeFilter === f.key;
            return (
              <Pressable
                key={f.key}
                onPress={() => setTypeFilter(f.key)}
                focusable={tvMode}
                style={({ focused }) => [
                  s.filterChip,
                  { backgroundColor: colors.surface, borderColor: colors.border },
                  active && { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Text style={[s.filterChipText, { color: active ? colors.textPrimary : colors.textSecondary }]}>{f.label}</Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={[s.filterChipText, { color: colors.textMuted }]}>
          {items.length > 0 ? `${items.length}${hasNextPage ? "+" : ""} عمل كرتون` : "كرتون 3"}
        </Text>
      </View>
      <FlatList
        ref={listRef}
        data={items}
        style={{ width: gridWidth, alignSelf: "center" }}
        key={`cartoon3-grid-${columns}`}
        onScrollToIndexFailed={({ index: r }) => listRef.current?.scrollToOffset({ offset: Math.max(0, r * (cardHeight + gap)), animated: true })}
        keyExtractor={(item) => `c3:${item.vid}`}
        numColumns={columns}
        contentContainerStyle={[shared.grid, !tvMode && Platform.OS !== "web" && { paddingTop: 112 }]}
      scrollEventThrottle={32}
      onScroll={tvMode || Platform.OS === "web" ? undefined : (e) => reportChromeScroll(e.nativeEvent.contentOffset.y, tvMode)}
        columnWrapperStyle={{ gap }}
        initialNumToRender={12}
        maxToRenderPerBatch={8}
        windowSize={tvMode ? 9 : 7}
        removeClippedSubviews={false}
        renderItem={({ item, index }) => (
          <View style={{ width: cardWidth }}>
            <PosterCard
              tvGridFocusProps={posterGridFocus.getProps(index, items.length, columns)}
              onFocus={() => scrollRow(index)}
              uri={item.poster || null}
              title={item.seriesTitle || item.displayTitle || item.title}
              seasons={item.episodeCount && item.episodeCount > 1 ? item.episodeCount : 0}
              tint="rgba(255,255,255,0.72)"
              badge={item.episodeCount && item.episodeCount > 1 ? `${item.episodeCount} ح` : item.isDubbed ? "مدبلج" : "كرتون 3"}
              badgeTint="rgba(10, 11, 15, 0.84)"
              meta={item.isMovie && (item.episodeCount || 1) <= 1 ? "فيلم كرتون" : "مسلسل كرتون"}
              cardWidth={cardWidth}
              cardHeight={cardHeight}
              tvMode={tvMode}
              itemPayload={item}
              onSelectItem={openDetail}
            />
          </View>
        )}
        onEndReached={() => {
          if (!loading && !loadingMore && hasNextPage) void loadPage(page + 1);
        }}
        onEndReachedThreshold={0.35}
        ListFooterComponent={loadingMore ? <ActivityIndicator color={colors.accent} style={{ marginVertical: 16 }} /> : null}
        ListEmptyComponent={
          <View style={shared.center}>
            {loading ? <ActivityIndicator color={colors.accent} /> : loadError ? (
              <Pressable onPress={() => void loadPage(1, true)} focusable={tvMode} style={({ focused }) => [shared.retryBtn, tvMode && tvFocusStyle(focused)]}>
                <Ionicons name="refresh" size={15} color={colors.accent} />
                <Text style={[shared.retryText, { color: colors.buttonText }]}>إعادة المحاولة</Text>
              </Pressable>
            ) : (
              <Text style={[shared.emptyText, { color: colors.textMuted }]}>لا توجد نتائج</Text>
            )}
          </View>
        }
      />
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// Main Screen — عالم المدبلج (Dubbed World Workspace Mode)
// ─────────────────────────────────────────────────────────

const CARTOON_SUB_SOURCES: Array<{
  key: CartoonSubTab;
  label: string;
  color: string;
  placeholder: string;
}> = [
  { key: "cartoon2", label: "كرتون مدبلج 2", color: "#F4F5F8", placeholder: "ابحث في كرتون مدبلج 2..." },
  { key: "animation", label: "أنيميشن مدبلج", color: "#F4F5F8", placeholder: "ابحث في الأنيميشن المدبلج..." },
  { key: "riyo_animation", label: "أنميشن", color: "#F4F5F8", placeholder: "ابحث في قسم الأنميشن..." },
  { key: "cartoon", label: "كرتون مدبلج", color: "#F4F5F8", placeholder: "ابحث في الكرتون المدبلج..." },
  { key: "cartoon3", label: "كرتون 3", color: "#F4F5F8", placeholder: "ابحث في كرتون 3..." },
];

const WORLD_BOTTOM_TABS: Array<{
  key: DubbedWorldTab;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  iconOutline: keyof typeof Ionicons.glyphMap;
}> = [
  { key: "home", label: "الرئيسية", icon: "home", iconOutline: "home-outline" },
  { key: "anime", label: "أنمي مدبلج", icon: "play-circle", iconOutline: "play-circle-outline" },
  { key: "cartoon", label: "كرتون وأنميشن", icon: "film", iconOutline: "film-outline" },
  { key: "spacetoon", label: "سبيستون", icon: "planet", iconOutline: "planet-outline" },
];

export default function DubbedTabScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { tv: tvMode, isTablet, size: scaleSize } = useTvMetrics();
  const overlayActive = useTvFullScreenOverlay();
  const topPad = Platform.OS === "web" ? 0 : insets.top;
  const bottomInset = Platform.OS === "web" ? 0 : insets.bottom;
  const bottomBarBaseHeight = tvMode ? 64 : Platform.OS === "web" ? 72 : isTablet ? 64 : 62;
  const bottomBarHeight = bottomBarBaseHeight + bottomInset;
  const useAutoHideChrome = !tvMode && Platform.OS !== "web";
  useFocusEffect(useCallback(() => {
    resetChromeVisibility();
  }, []));
  const [sectionHeaderH, setSectionHeaderH] = useState(112);
  const headerTranslateY = React.useMemo(
    () => chromeHiddenAnim.interpolate({ inputRange: [0, 1], outputRange: [0, -(sectionHeaderH + topPad + 12)], extrapolate: "clamp" }),
    [sectionHeaderH, topPad],
  );
  const headerOpacity = React.useMemo(
    () => chromeHiddenAnim.interpolate({ inputRange: [0, 0.7, 1], outputRange: [1, 0.55, 0], extrapolate: "clamp" }),
    [],
  );
  const bottomTranslateY = React.useMemo(
    () => chromeHiddenAnim.interpolate({ inputRange: [0, 1], outputRange: [0, bottomBarHeight + 10], extrapolate: "clamp" }),
    [bottomBarHeight],
  );
  const bottomOpacity = React.useMemo(
    () => chromeHiddenAnim.interpolate({ inputRange: [0, 0.7, 1], outputRange: [1, 0.65, 0], extrapolate: "clamp" }),
    [],
  );
  const tabIconSize = tvMode ? 22 : scaleSize(21, 22);
  const tabLabelSize = tvMode ? 11.5 : isTablet ? 11 : 10.5;

  const routeParams = useLocalSearchParams<{ tab?: string | string[] }>();
  const routeTab = Array.isArray(routeParams.tab) ? routeParams.tab[0] : routeParams.tab;
  const resolvedRoute = resolveDubbedWorldTarget(routeTab);

  const [worldTab, setWorldTab] = useState<DubbedWorldTab>(resolvedRoute.worldTab);
  const [cartoonSubTab, setCartoonSubTab] = useState<CartoonSubTab>(resolvedRoute.cartoonSubTab);
  useEffect(() => {
    resetChromeVisibility();
  }, [worldTab, cartoonSubTab]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const searchInput = useRef<TextInput>(null);
  const tabsScrollRef = useRef<ScrollView>(null);

  useEffect(() => {
    void hydrateAndPrewarmCartoon2Catalog();
  }, []);

  useEffect(() => {
    setWorldTab(resolvedRoute.worldTab);
    setCartoonSubTab(resolvedRoute.cartoonSubTab);
    setSearchOpen(false);
    setSearchQ("");
  }, [resolvedRoute.worldTab, resolvedRoute.cartoonSubTab]);

  const exitToMainAnime = useCallback(() => {
    setDrawerOpen(false);
    setSearchOpen(false);
    setSearchQ("");
    router.replace("/(tabs)" as any);
  }, [router]);

  const selectWorldTab = useCallback((tab: DubbedWorldTab, subTab?: CartoonSubTab) => {
    setWorldTab(tab);
    if (subTab) setCartoonSubTab(subTab);
    setSearchOpen(false);
    setSearchQ("");
  }, []);

  const selectCartoonSubTab = useCallback((subTab: CartoonSubTab) => {
    if (subTab === cartoonSubTab) return;
    setCartoonSubTab(subTab);
    setSearchQ("");
  }, [cartoonSubTab]);

  const toggleSearch = useCallback(() => {
    setSearchOpen((prev) => {
      const next = !prev;
      if (next) setTimeout(() => searchInput.current?.focus(), 120);
      else setSearchQ("");
      return next;
    });
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android") return undefined;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        const action = resolveDubbedWorldBackAction({ drawerOpen, searchOpen, worldTab });
        if (action === "close-drawer") {
          setDrawerOpen(false);
          return true;
        }
        if (action === "close-search") {
          setSearchOpen(false);
          setSearchQ("");
          return true;
        }
        if (action === "go-dubbed-home") {
          setWorldTab("home");
          return true;
        }
        router.replace("/(tabs)" as any);
        return true;
      });
      return () => sub.remove();
    }, [drawerOpen, searchOpen, worldTab, router]),
  );

  const activeCartoonMeta =
    CARTOON_SUB_SOURCES.find((c) => c.key === cartoonSubTab) || CARTOON_SUB_SOURCES[0];

  const sectionTitle =
    worldTab === "anime"
      ? "أنمي مدبلج"
      : worldTab === "spacetoon"
        ? "سبيستون"
        : activeCartoonMeta.label;

  const sectionSearchPlaceholder =
    worldTab === "anime"
      ? "ابحث في الأنمي المدبلج..."
      : worldTab === "spacetoon"
        ? "ابحث في مسلسلات سبيستون..."
        : activeCartoonMeta.placeholder;

  return (
    <View style={[s.screen, { backgroundColor: colors.background }]}>
      {worldTab === "home" ? (
        <DubbedWorldHome
          topPad={topPad}
          bottomBarSpace={bottomBarHeight + 18}
          searchOpen={searchOpen}
          searchQ={searchQ}
          onChangeSearchQ={setSearchQ}
          onToggleSearch={toggleSearch}
          onOpenDrawer={() => setDrawerOpen(true)}
          onExitWorld={exitToMainAnime}
          onOpenSection={selectWorldTab}
        />
      ) : (
        <View style={[s.sectionShell, { paddingTop: useAutoHideChrome ? 0 : topPad }]}>
          {/* ── Compact Section Header (auto-hides on phone scroll) ── */}
          <Animated.View
            onLayout={useAutoHideChrome ? (e) => {
              const h = Math.round(e.nativeEvent.layout.height);
              if (h > 40 && Math.abs(h - sectionHeaderH) > 2) setSectionHeaderH(h);
            } : undefined}
            style={useAutoHideChrome ? {
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              zIndex: 20,
              paddingTop: topPad,
              backgroundColor: colors.background,
              opacity: headerOpacity,
              transform: [{ translateY: headerTranslateY }],
            } : undefined}
          >
          <View style={[s.header, { borderBottomColor: colors.border }]}>
            <Pressable
              onPress={() => selectWorldTab("home")}
              focusable={tvMode}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="العودة لرئيسية المدبلج"
              style={({ focused }) => [
                s.iconBtn,
                { backgroundColor: colors.input, borderColor: colors.border },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="chevron-forward" size={18} color={colors.textPrimary} />
            </Pressable>

            <View style={{ flex: 1, alignItems: I18nManager.isRTL ? "flex-start" : "flex-end" }}>
              <Text style={[s.headerTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                {sectionTitle}
              </Text>
              <Text style={[s.headerSub, { color: colors.textMuted }]} numberOfLines={1}>
                عالم المدبلج
              </Text>
            </View>

            <View style={s.headerActions}>
              <Pressable
                onPress={exitToMainAnime}
                focusable={tvMode}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="العودة لقسم الأنمي"
                style={({ focused }) => [
                  s.exitPill,
                  { backgroundColor: colors.surface, borderColor: colors.border },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons name="film-outline" size={13} color={colors.textPrimary} />
                <Text style={[s.exitPillText, { color: colors.textPrimary }]} numberOfLines={1}>
                  الأنمي
                </Text>
              </Pressable>

              <Pressable
                onPress={toggleSearch}
                focusable={tvMode}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="بحث"
                style={({ focused }) => [
                  s.iconBtn,
                  { backgroundColor: colors.input, borderColor: colors.border },
                  searchOpen && { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons name={searchOpen ? "close" : "search"} size={16} color={colors.textSecondary} />
              </Pressable>

              <Pressable
                onPress={() => setDrawerOpen(true)}
                focusable={tvMode}
                unstable_pressDelay={0}
                hitSlop={12}
                accessibilityRole="button"
                accessibilityLabel="القائمة"
                style={({ pressed, focused }) => [
                  s.iconBtn,
                  { backgroundColor: colors.input, borderColor: colors.border, opacity: pressed ? 0.78 : 1 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons name="menu" size={23} color={colors.textPrimary} />
              </Pressable>
            </View>
          </View>

          {/* ── Cartoon & Animation Sub-Source Switcher (all 5 sources preserved) ── */}
          {worldTab === "cartoon" && (
            <View style={[s.tabsWrap, { borderBottomColor: colors.border }]}>
              <ScrollView
                focusable={false}
                ref={tabsScrollRef}
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={s.tabsRowContent}
              >
                {CARTOON_SUB_SOURCES.map((sub) => {
                  const active = cartoonSubTab === sub.key;
                  return (
                    <Pressable
                      key={sub.key}
                      testID={`dubbed-tab-${sub.key}`}
                      onPress={() => selectCartoonSubTab(sub.key)}
                      focusable={tvMode}
                      style={({ focused }) => [
                        s.tabBtn,
                        { backgroundColor: colors.surface, borderColor: colors.border },
                        active && { borderColor: colors.accentBorder, backgroundColor: colors.accentSurface },
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Text style={[s.tabText, { color: active ? colors.textPrimary : colors.textSecondary }]}>
                        {` ${sub.label} `}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          )}

          {/* ── Section Search ── */}
          {searchOpen && (
            <View style={[s.searchBox, { backgroundColor: colors.input, borderColor: colors.border }]}>
              <Ionicons name="search" size={16} color={colors.textMuted} style={{ marginLeft: 8 }} />
              <TextInput
                ref={searchInput}
                value={searchQ}
                onChangeText={setSearchQ}
                placeholder={sectionSearchPlaceholder}
                placeholderTextColor={colors.textMuted}
                style={[s.searchInput, { color: colors.textPrimary }]}
                autoFocus
              />
              {searchQ ? (
                <Pressable
                  onPress={() => setSearchQ("")}
                  focusable={tvMode}
                  style={({ focused }) => [{ marginRight: 8 }, tvMode && tvFocusStyle(focused)]}
                >
                  <Ionicons name="close-circle" size={18} color={colors.textSecondary} />
                </Pressable>
              ) : null}
            </View>
          )}

          </Animated.View>
          {/* ── Active Section Content ── */}
          <View style={s.sectionBody}>
            {worldTab === "anime" ? (
              <DubbedAnimeList key="anime" searchQ={searchQ} />
            ) : worldTab === "spacetoon" ? (
              <SpacetoonList key="spacetoon" searchQ={searchQ} />
            ) : cartoonSubTab === "animation" ? (
              <AnimationList key="animation" searchQ={searchQ} />
            ) : cartoonSubTab === "cartoon2" ? (
              <Cartoon2List key="cartoon2" searchQ={searchQ} />
            ) : cartoonSubTab === "riyo_animation" ? (
              <RiyoAnimationList key="riyo_animation" searchQ={searchQ} />
            ) : cartoonSubTab === "cartoon3" ? (
              <Cartoon3List key="cartoon3" searchQ={searchQ} />
            ) : (
              <CartoonList key="cartoon" searchQ={searchQ} />
            )}
          </View>
        </View>
      )}

      {/* ── Dedicated 4-Tab Contextual Dubbed World Bottom Bar ── */}
      {!overlayActive && (
        <Animated.View
          style={[
            s.worldBottomBar,
            {
              backgroundColor: colors.background,
              borderTopColor: colors.border,
              height: bottomBarHeight,
              paddingBottom: Math.max(bottomInset, tvMode ? 6 : 5),
              paddingTop: tvMode ? 5 : 4,
            },
            useAutoHideChrome && {
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 25,
              opacity: bottomOpacity,
              transform: [{ translateY: bottomTranslateY }],
            },
          ]}
        >
          {WORLD_BOTTOM_TABS.map((tab) => {
            const active = worldTab === tab.key;
            const tint = active ? colors.accent : colors.textSecondary;
            return (
              <Pressable
                key={tab.key}
                testID={`dubbed-world-tab-${tab.key}`}
                onPress={() => selectWorldTab(tab.key)}
                focusable={tvMode}
                unstable_pressDelay={0}
                hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                android_ripple={{ color: "rgba(255,255,255,0.10)", borderless: true }}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={({ pressed, focused }) => [
                  s.worldTabBtn,
                  pressed && !tvMode && { opacity: 0.74 },
                  tvMode && s.tvTabButton,
                  tvMode && focused && (isNativeTvRingActive() ? s.tvTabDpadFocusedTintOnly : s.tvTabDpadFocused),
                ]}
              >
                <Ionicons name={active ? tab.icon : tab.iconOutline} size={tabIconSize} color={tint} />
                <Text
                  style={[
                    s.worldTabLabel,
                    {
                      color: tint,
                      fontSize: tabLabelSize,
                      lineHeight: Math.round(tabLabelSize * 1.28),
                      fontFamily: active ? "Cairo_700Bold" : "Cairo_600SemiBold",
                    },
                  ]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.72}
                >
                  {tab.label}
                </Text>
                {active && <View style={[s.worldTabIndicator, { backgroundColor: colors.primary }]} />}
              </Pressable>
            );
          })}
        </Animated.View>
      )}

      <DrawerMenu visible={drawerOpen} onClose={() => setDrawerOpen(false)} />
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// Styles
// ─────────────────────────────────────────────────────────

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#09090B" },
  sectionShell: { flex: 1 },
  sectionBody: { flex: 1 },
  header: {
    flexDirection: ROW_RTL, alignItems: "center", justifyContent: "space-between", gap: 10,
    paddingHorizontal: 14, paddingTop: 6, paddingBottom: 6,
    borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.05)",
  },
  headerActions: {
    flexDirection: ROW_RTL, alignItems: "center", gap: 7,
  },
  headerTitle: { color: "#fff", fontSize: 15, fontFamily: "Cairo_800ExtraBold" },
  headerSub: { color: "rgba(255,255,255,0.42)", fontSize: 10, fontFamily: "Cairo_600SemiBold", marginTop: -2 },
  exitPill: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    height: 32,
    borderRadius: 10,
    borderWidth: 1,
  },
  exitPillText: {
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
    includeFontPadding: false,
  },
  iconBtn: {
    width: 42, height: 42, borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.05)",
    borderWidth: 1, borderColor: "rgba(255,255,255,0.08)",
    alignItems: "center", justifyContent: "center",
  },
  tabsWrap: {
    borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.05)",
  },
  tabsRowContent: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  filterBar: {
    flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: 12, paddingVertical: 5, gap: 6,
    borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.05)",
  },
  filterGroup: { flexDirection: "row-reverse", alignItems: "center", gap: 5 },
  filterChip: {
    paddingHorizontal: 9, paddingVertical: 3.5, borderRadius: 8, borderWidth: 1,
  },
  sortChip: {
    flexDirection: "row", alignItems: "center", gap: 4,
    paddingHorizontal: 9, paddingVertical: 3.5, borderRadius: 8, borderWidth: 1,
  },
  filterChipText: { fontSize: 10.5, fontFamily: "Cairo_700Bold" },
  tabBtn: {
    paddingVertical: 7, paddingHorizontal: 14, borderRadius: 11, alignItems: "center", justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.04)",
    borderWidth: 1, borderColor: "rgba(255,255,255,0.07)",
    flexShrink: 0,
  },
  tabText: {
    fontSize: 12.5, lineHeight: 19, textAlign: "center",
    fontFamily: "Cairo_700Bold",
    color: "rgba(255,255,255,0.45)",
    includeFontPadding: false,
    paddingHorizontal: 3,
    flexShrink: 0,
  },
  searchBox: {
    flexDirection: "row", alignItems: "center",
    marginHorizontal: 16, marginBottom: 8, marginTop: 6,
    backgroundColor: "rgba(255,255,255,0.05)",
    borderRadius: 12, borderWidth: 1, borderColor: "rgba(255,255,255,0.10)",
    minHeight: 44, paddingVertical: 0,
  },
  searchInput: {
    flex: 1, height: 40, color: "#fff", fontSize: 14,
    fontFamily: "Cairo_400Regular", textAlign: "right", paddingRight: 8,
    paddingVertical: 0, includeFontPadding: false, textAlignVertical: "center",
  },
  worldBottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-around",
    borderTopWidth: 1,
    paddingHorizontal: 6,
    zIndex: 40,
    elevation: 16,
  },
  worldTabBtn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    height: "100%",
    minHeight: 54,
    paddingHorizontal: 4,
    borderRadius: 10,
    position: "relative",
  },
  worldTabLabel: {
    includeFontPadding: false,
    textAlign: "center",
    width: "100%",
  },
  worldTabIndicator: {
    position: "absolute",
    top: 0,
    width: 24,
    height: 2.5,
    borderRadius: 2,
  },
  tvTabButton: {
    borderRadius: 11,
    marginHorizontal: 3,
    borderWidth: 1.5,
    borderColor: "transparent",
    backgroundColor: "transparent",
  },
  tvTabDpadFocused: {
    borderColor: "#FACC15",
    backgroundColor: "rgba(250, 204, 21, 0.16)",
  },
  tvTabDpadFocusedTintOnly: {
    backgroundColor: "rgba(250, 204, 21, 0.14)",
  },
});

const shared = StyleSheet.create({
  grid:       { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 110, gap: 10 },
  center:     { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 60 },
  emptyText:  { color: "rgba(255,255,255,0.3)", fontFamily: "Cairo_400Regular" },
  retryBtn:   { flexDirection: "row", alignItems: "center", gap: 7, marginTop: 10, paddingHorizontal: 16, paddingVertical: 9, borderRadius: 12, backgroundColor: "rgba(255,255,255,0.10)", borderWidth: 1, borderColor: "rgba(255,255,255,0.24)" },
  retryText:  { color: "#F4F4F6", fontFamily: "Cairo_700Bold", fontSize: 12 },
});

const card = StyleSheet.create({
  wrap:        { borderRadius: 12, overflow: "hidden" },
  poster:      { backgroundColor: "rgba(255,255,255,0.05)", borderRadius: 12, overflow: "hidden" },
  placeholder: { flex: 1, alignItems: "center", justifyContent: "center" },
  badge:       { position: "absolute", top: 6, right: 6, maxWidth: "93%", paddingHorizontal: 5.5, paddingVertical: 2.5, borderRadius: 6 },
  badgeText:   { color: "#FFFFFF", fontSize: 8.5, fontFamily: "Cairo_700Bold" },
  sourceBadge: {
    position: "absolute", top: 7, left: 7, maxWidth: "45%",
    paddingHorizontal: 6, paddingVertical: 3, borderRadius: 6,
    backgroundColor: "rgba(18, 18, 24, 0.86)",
    borderWidth: 1, borderColor: "rgba(167,139,250,0.58)",
  },
  sourceBadgeText: { color: "#E4E6EB", fontSize: 8, fontFamily: "Cairo_700Bold" },
  info:        { paddingHorizontal: 3, paddingTop: 5, gap: 1, overflow: "hidden" },
  title:       { color: "#fff", fontSize: 10.5, fontFamily: "Cairo_700Bold", lineHeight: 14.5, textAlign: "right", writingDirection: "rtl", includeFontPadding: false },
  seasons:     { fontSize: 9.5, fontFamily: "Cairo_600SemiBold", textAlign: "right", writingDirection: "rtl", includeFontPadding: false },
});
