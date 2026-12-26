import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  ActivityIndicator,
  FlatList,
  I18nManager,
  Image,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { historyRoute, useApp } from "@/context/AppContext";
import { useColors } from "@/hooks/useColors";
import { getBaseUrl } from "@/utils/api";
import {
  buildDubbedHeroSlides,
  filterDubbedContinueWatching,
  type CartoonSubTab,
  type DubbedHeroSlide,
  type DubbedWorldTab,
} from "@/utils/dubbedWorldLogic.mjs";
import {
  getLatestEpisodeRoute,
  normalizeLatestEpisodeItem,
  type LatestEpisodeItem,
} from "@/utils/latestEpisodes";
import {
  getPosterResizeMethod,
  resolveTmdbPosterSize,
  upgradePosterUrl,
} from "@/utils/posterQualityLogic.mjs";
import {
  tvFocusStyle,
  TvPressable as Pressable,
  useTvMetrics,
} from "@/utils/tv";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";
const HOME_CACHE_KEY = "nova:dubbed-world-home:v1";

interface RailCardItem {
  uid: string;
  title: string;
  poster: string | null;
  badge?: string;
  badgeColor?: string;
  meta?: string;
  pathname: string;
  params: Record<string, string>;
}

interface HomeSnapshot {
  latest: LatestEpisodeItem[];
  animezid: RailCardItem[];
  spacetoon: RailCardItem[];
  cartoon2: RailCardItem[];
  animation: RailCardItem[];
  riyoAnim: RailCardItem[];
  cartoon1: RailCardItem[];
  heroSlides: DubbedHeroSlide[];
  savedAt: number;
}

const EMPTY_SNAPSHOT: HomeSnapshot = {
  latest: [],
  animezid: [],
  spacetoon: [],
  cartoon2: [],
  animation: [],
  riyoAnim: [],
  cartoon1: [],
  heroSlides: [],
  savedAt: 0,
};

let memorySnapshot: HomeSnapshot | null = null;

function resolveDubbedPoster(raw: string | null | undefined, tvMode = false): string | null {
  if (!raw) return null;
  const uri = String(raw).trim();
  if (!uri) return null;
  const base = getBaseUrl().replace(/\/+$/, "");
  if (uri.startsWith("/api/")) return upgradePosterUrl(`${base}${uri}`, { tvMode });
  const tmdbMatch = uri.match(
    /^https?:\/\/image\.tmdb\.org\/t\/p\/(w\d+|original)\/([A-Za-z0-9_-]+\.(?:jpe?g|png|webp))(?:\?[^#]*)?(?:#.*)?$/i,
  );
  if (tmdbMatch) {
    const size = resolveTmdbPosterSize(tmdbMatch[1], tvMode);
    return `${base}/api/source-catalog/tmdb-poster/${size}/${tmdbMatch[2]}?v=2`;
  }
  if (/^https?:\/\/watch-\d+\.stardima\.com\.im\/storage\//i.test(uri)) {
    return `${base}/api/dubbed/sd2/poster?url=${encodeURIComponent(uri)}&v=2`;
  }
  if (/^https?:\/\/(?:(?:www\.)?carateen\.tv|cdn\.spacetoongo\.com)\//i.test(uri)) {
    return `${base}/api/dubbed/carateen/poster?url=${encodeURIComponent(uri)}&v=2`;
  }
  if (/^https?:\/\/(?:www\.)?animezid\.org\/uploads\//i.test(uri)) {
    return `${base}/api/dubbed/animezid/poster?url=${encodeURIComponent(uri)}&v=2`;
  }
  if (/^https?:\/\/(?:[a-z0-9-]+\.)*(?:laroza(?:1|-tv)?|larooza)\.(?:cyou|now|asia|live|net|xyz)\//i.test(uri)) {
    return `${base}/api/dubbed/laroza/poster?url=${encodeURIComponent(uri)}&v=2`;
  }
  if (/^https?:\/\/(?:www\.)?arabic-toons\.com\/images\/anime\//i.test(uri)) {
    const file = uri.split(/[?#]/)[0].split("/").pop();
    if (file) return `${base}/api/dubbed/img?f=${encodeURIComponent(file)}`;
  }
  return upgradePosterUrl(uri, { tvMode });
}

function mapAnimeZidItems(raw: any[]): RailCardItem[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((x) => x && x.slug && x.title)
    .slice(0, 18)
    .map((item) => ({
      uid: `az:${item.slug}`,
      title: String(item.title),
      poster: item.poster || null,
      badge: String(item.badge || "مدبلج"),
      badgeColor: "#06B6D4",
      meta: item.episodesCount
        ? `${item.episodesCount} حلقة`
        : item.year
          ? String(item.year)
          : "أنمي مدبلج",
      pathname: "/dubbed-anime/[slug]",
      params: {
        slug: String(item.slug),
        title: String(item.title),
        poster: String(item.poster || ""),
      },
    }));
}

function mapSpacetoonItems(raw: any[]): RailCardItem[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((x) => x && x.id && x.title)
    .slice(0, 18)
    .map((item) => ({
      uid: `sp:${item.id}`,
      title: String(item.title),
      poster: item.image || null,
      badge: "سبيستون",
      badgeColor: "#0284C7",
      meta: item.isMovie
        ? "فيلم"
        : item.episodeCount
          ? `${item.episodeCount} حلقة`
          : item.year
            ? String(item.year)
            : "سبيستون",
      pathname: "/dubbed/[id]",
      params: {
        id: `sp-${item.id}`,
        provider: "sp",
        showId: String(item.id),
        isMovie: item.isMovie ? "1" : "0",
        title: String(item.title),
        img: String(item.image || ""),
      },
    }));
}

function mapCartoon2Items(raw: any[]): RailCardItem[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((x) => x && x.slug && x.title)
    .slice(0, 18)
    .map((item) => ({
      uid: `sd2:${item.slug}`,
      title: String(item.title),
      poster: item.image || null,
      badge: item.isMovie ? "فيلم" : "مدبلج",
      badgeColor: "#F59E0B",
      meta: item.year ? String(item.year) : item.languageLabel || "كرتون مدبلج",
      pathname: "/dubbed/[id]",
      params: {
        id: `sd2-${item.slug}`,
        provider: "sd2",
        showId: String(item.slug),
        slug: String(item.slug),
        isMovie: item.isMovie ? "1" : "0",
        title: String(item.title),
        img: String(item.image || ""),
        languageLabel: String(item.languageLabel || ""),
      },
    }));
}

function mapAwAnimationItems(raw: any[]): RailCardItem[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((x) => x && x.key && (x.titleAr || x.title))
    .slice(0, 18)
    .map((item) => ({
      uid: `aw:${item.key}`,
      title: String(item.titleAr || item.title),
      poster: item.poster || null,
      badge: "أنيميشن",
      badgeColor: "#10B981",
      meta: Array.isArray(item.seasons) && item.seasons.length > 1
        ? `${item.seasons.length} مواسم`
        : "أنيميشن مدبلج",
      pathname: "/aw-dubbed/[key]",
      params: {
        key: encodeURIComponent(String(item.key)),
        title: String(item.title || item.titleAr),
        titleAr: String(item.titleAr || ""),
        seasons: encodeURIComponent(JSON.stringify(Array.isArray(item.seasons) ? item.seasons : [])),
        poster: encodeURIComponent(String(item.poster || "")),
      },
    }));
}

function mapLarozaItems(raw: any[], prefix: string, badgeColor: string): RailCardItem[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((x) => x && x.vid && (x.displayTitle || x.seriesTitle || x.title))
    .slice(0, 18)
    .map((item) => ({
      uid: `${prefix}:${item.vid}`,
      title: String(item.displayTitle || item.seriesTitle || item.title),
      poster: item.poster || null,
      badge: item.isDubbed ? "مدبلج" : item.isSubbed ? "مترجم" : "أنميشن",
      badgeColor,
      meta: item.year ? String(item.year) : "أفلام أنميشن",
      pathname: "/dubbed/[id]",
      params: {
        id: String(item.vid),
        provider: "laroza",
        showId: String(item.vid),
        isMovie: item.isMovie ? "1" : "0",
        title: String(item.displayTitle || item.seriesTitle || item.title),
        img: String(item.poster || ""),
        languageLabel: item.isDubbed ? "مدبلج عربي" : item.isSubbed ? "مترجم" : "أنميشن",
      },
    }));
}

function mapCartoon1Items(raw: any[]): RailCardItem[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((x) => x && (x.key || x.title))
    .slice(0, 18)
    .map((item) => {
      const title = String(item.title || item.key);
      const poster = item.poster || item.image || null;
      return {
        uid: `at:${item.key || title}`,
        title,
        poster,
        badge: "كرتون",
        badgeColor: "#7C3AED",
        meta: Array.isArray(item.seasons) && item.seasons.length > 1
          ? `${item.seasons.length} مواسم`
          : "مدبلج عربي",
        pathname: "/dubbed/[id]",
        params: {
          id: encodeURIComponent(String(item.key || title)),
          title,
          seasons: JSON.stringify(Array.isArray(item.seasons) ? item.seasons : []),
          img: String(poster || ""),
        },
      };
    });
}

function toHeroSlide(card: RailCardItem, sectionLabel: string): DubbedHeroSlide {
  return {
    uid: card.uid,
    title: card.title,
    badge: card.badge || sectionLabel,
    badgeColor: card.badgeColor || "#06B6D4",
    meta: card.meta,
    poster: card.poster || "",
    pathname: card.pathname,
    params: card.params,
  };
}

export interface DubbedWorldHomeProps {
  topPad: number;
  bottomBarSpace: number;
  searchOpen: boolean;
  searchQ: string;
  onChangeSearchQ: (q: string) => void;
  onToggleSearch: () => void;
  onOpenDrawer: () => void;
  onExitWorld: () => void;
  onOpenSection: (tab: DubbedWorldTab, subTab?: CartoonSubTab) => void;
}

export function DubbedWorldHome({
  topPad,
  bottomBarSpace,
  searchOpen,
  searchQ,
  onChangeSearchQ,
  onToggleSearch,
  onOpenDrawer,
  onExitWorld,
  onOpenSection,
}: DubbedWorldHomeProps) {
  const colors = useColors();
  const router = useRouter();
  const { watchHistory } = useApp();
  const { width, height } = useWindowDimensions();
  const { tv: tvMode, isTablet } = useTvMetrics();

  const [snapshot, setSnapshot] = useState<HomeSnapshot>(() => memorySnapshot || EMPTY_SNAPSHOT);
  const [loading, setLoading] = useState<boolean>(() => !memorySnapshot);
  const [refreshing, setRefreshing] = useState(false);
  const [heroIndex, setHeroIndex] = useState(0);
  const [searchResults, setSearchResults] = useState<RailCardItem[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);

  const heroListRef = useRef<FlatList<DubbedHeroSlide>>(null);
  const searchInputRef = useRef<TextInput>(null);
  const userDraggingHeroRef = useRef(false);

  const heroHeight = tvMode
    ? Math.min(Math.round(height * 0.56), 440)
    : isTablet
      ? Math.min(Math.round(height * 0.52), 480)
      : Math.max(365, Math.min(Math.round(height * 0.56), 470));

  const cardWidth = tvMode ? 142 : isTablet ? 132 : 114;
  const cardHeight = Math.round(cardWidth * 1.48);
  const continueWidth = tvMode ? 215 : isTablet ? 196 : 168;
  const continueHeight = Math.round(continueWidth * 0.62);

  const dubbedContinue = useMemo(
    () => filterDubbedContinueWatching(watchHistory, 14),
    [watchHistory],
  );

  const fetchAllFeeds = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    const base = getBaseUrl().replace(/\/+$/, "");

    const getJson = async (url: string) => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
    };

    try {
      const [latestRes, azRes, spRes, sd2Res, awRes, riyoRes, c1Res] = await Promise.all([
        getJson(`${base}/api/dubbed/latest-episodes`),
        getJson(`${base}/api/dubbed/animezid/catalog?page=1&limit=18&sort=newest`),
        getJson(`${base}/api/dubbed/carateen/catalog?page=1&limit=18`),
        getJson(`${base}/api/dubbed/sd2/catalog?page=1&limit=18&type=all&order=newest`),
        getJson(`${base}/api/aw-dubbed/catalog?page=1`),
        getJson(`${base}/api/dubbed/laroza/catalog?section=animation&page=1`),
        getJson(`${base}/api/dubbed/catalog?page=1`),
      ]);

      const rawLatest = Array.isArray(latestRes?.results)
        ? latestRes.results
        : Array.isArray(latestRes?.episodes)
          ? latestRes.episodes
          : [];
      const latest: LatestEpisodeItem[] = rawLatest
        .slice(0, 20)
        .map((r: any) => normalizeLatestEpisodeItem(r, r?.dubbedKind || "dubbed"));

      const animezid = mapAnimeZidItems(azRes?.results || []);
      const spacetoon = mapSpacetoonItems(spRes?.results || []);
      const cartoon2 = mapCartoon2Items(sd2Res?.results || []);
      const animation = mapAwAnimationItems(awRes?.results || []);
      const riyoAnim = mapLarozaItems(riyoRes?.results || [], "riyo", "#10B981");
      const cartoon1 = mapCartoon1Items(c1Res?.results || []);

      const heroSlides = buildDubbedHeroSlides(
        {
          animezid: animezid.slice(0, 6).map((x) => toHeroSlide(x, "أنمي مدبلج")),
          spacetoon: spacetoon.slice(0, 6).map((x) => toHeroSlide(x, "سبيستون")),
          cartoon2: cartoon2.slice(0, 6).map((x) => toHeroSlide(x, "كرتون مدبلج")),
          animation: animation.slice(0, 6).map((x) => toHeroSlide(x, "أنيميشن مدبلج")),
        },
        7,
      );

      const next: HomeSnapshot = {
        latest: latest.length > 0 ? latest : (memorySnapshot?.latest || []),
        animezid: animezid.length > 0 ? animezid : (memorySnapshot?.animezid || []),
        spacetoon: spacetoon.length > 0 ? spacetoon : (memorySnapshot?.spacetoon || []),
        cartoon2: cartoon2.length > 0 ? cartoon2 : (memorySnapshot?.cartoon2 || []),
        animation: animation.length > 0 ? animation : (memorySnapshot?.animation || []),
        riyoAnim: riyoAnim.length > 0 ? riyoAnim : (memorySnapshot?.riyoAnim || []),
        cartoon1: cartoon1.length > 0 ? cartoon1 : (memorySnapshot?.cartoon1 || []),
        heroSlides: heroSlides.length > 0 ? heroSlides : (memorySnapshot?.heroSlides || []),
        savedAt: Date.now(),
      };

      memorySnapshot = next;
      setSnapshot(next);
      AsyncStorage.setItem(HOME_CACHE_KEY, JSON.stringify(next)).catch(() => {});
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  // Hydrate instant disk cache first, then refresh silently if stale
  useEffect(() => {
    let active = true;
    (async () => {
      if (!memorySnapshot) {
        try {
          const raw = await AsyncStorage.getItem(HOME_CACHE_KEY);
          if (raw && active) {
            const parsed = JSON.parse(raw) as HomeSnapshot;
            if (parsed && (parsed.heroSlides?.length > 0 || parsed.animezid?.length > 0)) {
              memorySnapshot = parsed;
              setSnapshot(parsed);
              setLoading(false);
            }
          }
        } catch {}
      }
      if (!active) return;
      const stale = !memorySnapshot || Date.now() - memorySnapshot.savedAt > 4 * 60_000;
      if (stale) {
        void fetchAllFeeds(false);
      } else {
        setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [fetchAllFeeds]);

  // Auto-advance Hero Carousel on touch devices
  useEffect(() => {
    const count = snapshot.heroSlides.length;
    if (tvMode || searchOpen || count <= 1) return;
    const timer = setInterval(() => {
      if (userDraggingHeroRef.current) return;
      setHeroIndex((prev) => {
        const next = (prev + 1) % count;
        try {
          heroListRef.current?.scrollToIndex({ index: next, animated: true });
        } catch {}
        return next;
      });
    }, 6000);
    return () => clearInterval(timer);
  }, [snapshot.heroSlides.length, tvMode, searchOpen]);

  // Focus search input when toggled open
  useEffect(() => {
    if (searchOpen) {
      const t = setTimeout(() => searchInputRef.current?.focus(), 100);
      return () => clearTimeout(t);
    }
  }, [searchOpen]);

  // Unified multi-source dubbed search when searching from Home
  useEffect(() => {
    const q = searchQ.trim();
    if (!searchOpen || q.length < 2) {
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setSearchLoading(true);
    const timer = setTimeout(async () => {
      const base = getBaseUrl().replace(/\/+$/, "");
      const fetchQ = async (url: string) => {
        try {
          const r = await fetch(url, { signal: ctrl.signal });
          if (!r.ok) return [];
          const d = await r.json();
          return Array.isArray(d?.results) ? d.results : [];
        } catch {
          return [];
        }
      };
      const enc = encodeURIComponent(q);
      const [az, sp, sd2, aw, c1] = await Promise.all([
        fetchQ(`${base}/api/dubbed/animezid/catalog?q=${enc}&page=1&limit=12`),
        fetchQ(`${base}/api/dubbed/carateen/catalog?q=${enc}&page=1&limit=12`),
        fetchQ(`${base}/api/dubbed/sd2/catalog?q=${enc}&page=1&limit=12`),
        fetchQ(`${base}/api/aw-dubbed/catalog?q=${enc}&page=1`),
        fetchQ(`${base}/api/dubbed/search?q=${enc}`),
      ]);
      if (ctrl.signal.aborted) return;
      const merged: RailCardItem[] = [
        ...mapAnimeZidItems(az),
        ...mapSpacetoonItems(sp),
        ...mapCartoon2Items(sd2),
        ...mapAwAnimationItems(aw),
        ...mapCartoon1Items(c1),
      ];
      setSearchResults(merged);
      setSearchLoading(false);
    }, 320);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [searchOpen, searchQ]);

  const openCard = useCallback(
    (item: Pick<RailCardItem, "pathname" | "params">) => {
      router.push({ pathname: item.pathname as any, params: item.params });
    },
    [router],
  );

  const handleHeroMomentumEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      userDraggingHeroRef.current = false;
      const offsetX = e.nativeEvent.contentOffset.x;
      if (width > 0) {
        const idx = Math.round(offsetX / width);
        if (idx >= 0 && idx < snapshot.heroSlides.length) {
          setHeroIndex(idx);
        }
      }
    },
    [width, snapshot.heroSlides.length],
  );

  const stepHero = useCallback(
    (delta: number) => {
      const count = snapshot.heroSlides.length;
      if (count <= 1) return;
      const next = (heroIndex + delta + count) % count;
      setHeroIndex(next);
      try {
        heroListRef.current?.scrollToIndex({ index: next, animated: true });
      } catch {}
    },
    [heroIndex, snapshot.heroSlides.length],
  );

  const renderPosterRail = (
    title: string,
    accentColor: string,
    items: RailCardItem[],
    onSeeAll: () => void,
  ) => {
    if (!items || items.length === 0) return null;
    return (
      <View style={styles.sectionBlock}>
        <View style={styles.sectionHeader}>
          <View style={styles.sectionTitleWrap}>
            <View style={[styles.sectionDot, { backgroundColor: accentColor }]} />
            <Text style={[styles.sectionTitle, { color: colors.textPrimary }]} numberOfLines={1}>
              {title}
            </Text>
          </View>
          <Pressable
            onPress={onSeeAll}
            focusable={tvMode}
            hitSlop={8}
            style={({ focused }) => [
              styles.seeAllBtn,
              { borderColor: `${accentColor}44`, backgroundColor: `${accentColor}14` },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Text style={[styles.seeAllText, { color: accentColor }]}>عرض الكل</Text>
            <Ionicons name="chevron-back" size={13} color={accentColor} />
          </Pressable>
        </View>

        <FlatList
          data={items}
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          keyExtractor={(it) => it.uid}
          contentContainerStyle={styles.railContent}
          initialNumToRender={6}
          maxToRenderPerBatch={8}
          windowSize={5}
          renderItem={({ item }) => {
            const uri = resolveDubbedPoster(item.poster, tvMode);
            return (
              <Pressable
                onPress={() => openCard(item)}
                focusable={tvMode}
                style={({ pressed, focused }) => [
                  { width: cardWidth, opacity: pressed ? 0.84 : 1 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <View
                  style={[
                    styles.posterBox,
                    {
                      width: cardWidth,
                      height: cardHeight,
                      backgroundColor: colors.surfaceElevated,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  {uri ? (
                    <Image
                      source={{ uri }}
                      style={StyleSheet.absoluteFill}
                      resizeMode="cover"
                      resizeMethod={getPosterResizeMethod(tvMode)}
                      fadeDuration={0}
                    />
                  ) : (
                    <View style={styles.posterPlaceholder}>
                      <Ionicons name="film-outline" size={26} color={colors.textMuted} />
                    </View>
                  )}
                  {item.badge ? (
                    <View
                      style={[
                        styles.cardBadge,
                        { backgroundColor: item.badgeColor || accentColor },
                      ]}
                    >
                      <Text style={styles.cardBadgeText} numberOfLines={1}>
                        {item.badge}
                      </Text>
                    </View>
                  ) : null}
                  <LinearGradient
                    colors={["transparent", "rgba(0,0,0,0.88)"]}
                    style={styles.cardScrim}
                  >
                    <Text style={styles.cardTitle} numberOfLines={2}>
                      {item.title}
                    </Text>
                    {item.meta ? (
                      <Text style={styles.cardMeta} numberOfLines={1}>
                        {item.meta}
                      </Text>
                    ) : null}
                  </LinearGradient>
                </View>
              </Pressable>
            );
          }}
        />
      </View>
    );
  };

  // Unified search view when search is active on Home
  if (searchOpen) {
    const numCols = tvMode && width >= 700 ? 5 : isTablet ? 4 : 3;
    const gridW = Math.max(width - 24, 280);
    const colW = Math.floor((gridW - 10 * (numCols - 1)) / numCols);
    const colH = Math.round(colW * 1.46);

    return (
      <View style={[styles.container, { backgroundColor: colors.background, paddingTop: topPad }]}>
        <View style={[styles.searchHeader, { borderBottomColor: colors.border }]}>
          <Pressable
            onPress={onToggleSearch}
            focusable={tvMode}
            hitSlop={8}
            style={({ focused }) => [
              styles.headerIconBtn,
              { backgroundColor: colors.input, borderColor: colors.border },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name="chevron-forward" size={18} color={colors.textPrimary} />
          </Pressable>
          <View
            style={[
              styles.searchInputWrap,
              { backgroundColor: colors.input, borderColor: colors.accentBorder },
            ]}
          >
            <Ionicons name="search" size={16} color={colors.accent} />
            <TextInput
              ref={searchInputRef}
              value={searchQ}
              onChangeText={onChangeSearchQ}
              placeholder="ابحث في الأنمي المدبلج، سبيستون، والكرتون..."
              placeholderTextColor={colors.textMuted}
              returnKeyType="search"
              style={[styles.searchInput, { color: colors.textPrimary }]}
            />
            {searchQ.length > 0 ? (
              <Pressable onPress={() => onChangeSearchQ("")} hitSlop={8}>
                <Ionicons name="close-circle" size={18} color={colors.textMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>

        {searchQ.trim().length < 2 ? (
          <View style={styles.searchEmpty}>
            <Ionicons name="search-outline" size={44} color={colors.textMuted} />
            <Text style={[styles.searchEmptyTitle, { color: colors.textPrimary }]}>
              بحث شامل في عالم المدبلج
            </Text>
            <Text style={[styles.searchEmptySub, { color: colors.textMuted }]}>
              اكتب حرفين على الأقل للبحث في الأنمي المدبلج، سبيستون، الكرتون، والأنميشن
            </Text>
          </View>
        ) : searchLoading ? (
          <View style={styles.searchEmpty}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        ) : searchResults.length === 0 ? (
          <View style={styles.searchEmpty}>
            <Ionicons name="film-outline" size={42} color={colors.textMuted} />
            <Text style={[styles.searchEmptyTitle, { color: colors.textPrimary }]}>
              لا توجد نتائج لـ «{searchQ.trim()}»
            </Text>
          </View>
        ) : (
          <FlatList
            data={searchResults}
            numColumns={numCols}
            key={`dubbed-home-search-${numCols}`}
            keyExtractor={(it, idx) => `${it.uid}-${idx}`}
            contentContainerStyle={{
              paddingHorizontal: 12,
              paddingTop: 12,
              paddingBottom: bottomBarSpace + 24,
            }}
            columnWrapperStyle={{ gap: 10, marginBottom: 12 }}
            renderItem={({ item }) => {
              const uri = resolveDubbedPoster(item.poster, tvMode);
              return (
                <Pressable
                  onPress={() => openCard(item)}
                  focusable={tvMode}
                  style={({ focused }) => [
                    { width: colW },
                    tvMode && tvFocusStyle(focused),
                  ]}
                >
                  <View
                    style={[
                      styles.posterBox,
                      {
                        width: colW,
                        height: colH,
                        backgroundColor: colors.surfaceElevated,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    {uri ? (
                      <Image
                        source={{ uri }}
                        style={StyleSheet.absoluteFill}
                        resizeMode="cover"
                        resizeMethod={getPosterResizeMethod(tvMode)}
                        fadeDuration={0}
                      />
                    ) : (
                      <View style={styles.posterPlaceholder}>
                        <Ionicons name="film-outline" size={24} color={colors.textMuted} />
                      </View>
                    )}
                    {item.badge ? (
                      <View
                        style={[
                          styles.cardBadge,
                          { backgroundColor: item.badgeColor || "#06B6D4" },
                        ]}
                      >
                        <Text style={styles.cardBadgeText} numberOfLines={1}>
                          {item.badge}
                        </Text>
                      </View>
                    ) : null}
                    <LinearGradient
                      colors={["transparent", "rgba(0,0,0,0.9)"]}
                      style={styles.cardScrim}
                    >
                      <Text style={styles.cardTitle} numberOfLines={2}>
                        {item.title}
                      </Text>
                    </LinearGradient>
                  </View>
                </Pressable>
              );
            }}
          />
        )}
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: bottomBarSpace + 22 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void fetchAllFeeds(true)}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
      >
        {/* ── Hero Banner Carousel ── */}
        <View style={{ width, height: heroHeight, position: "relative" }}>
          {snapshot.heroSlides.length > 0 ? (
            <FlatList
              ref={heroListRef}
              data={snapshot.heroSlides}
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              keyExtractor={(sl) => sl.uid}
              onScrollBeginDrag={() => {
                userDraggingHeroRef.current = true;
              }}
              onMomentumScrollEnd={handleHeroMomentumEnd}
              getItemLayout={(_, index) => ({
                length: width,
                offset: width * index,
                index,
              })}
              renderItem={({ item: slide }) => {
                const heroUri = resolveDubbedPoster(slide.poster, tvMode);
                return (
                  <View style={{ width, height: heroHeight, position: "relative" }}>
                    {heroUri ? (
                      <Image
                        source={{ uri: heroUri }}
                        style={StyleSheet.absoluteFill}
                        resizeMode="cover"
                        fadeDuration={0}
                      />
                    ) : (
                      <View style={[StyleSheet.absoluteFill, { backgroundColor: "#14141D" }]} />
                    )}
                    <LinearGradient
                      colors={[
                        "rgba(9,9,11,0.68)",
                        "rgba(9,9,11,0.12)",
                        "rgba(9,9,11,0.65)",
                        colors.background,
                      ]}
                      locations={[0, 0.28, 0.68, 1]}
                      style={StyleSheet.absoluteFill}
                    />
                    <View style={styles.heroOverlayContent}>
                      <View style={styles.heroMetaRow}>
                        <View
                          style={[
                            styles.heroBadge,
                            { backgroundColor: slide.badgeColor || "#06B6D4" },
                          ]}
                        >
                          <Text style={styles.heroBadgeText}>{slide.badge}</Text>
                        </View>
                        {slide.meta ? (
                          <Text style={styles.heroMetaText}>{slide.meta}</Text>
                        ) : null}
                      </View>

                      <Text style={styles.heroTitle} numberOfLines={2}>
                        {slide.title}
                      </Text>

                      <View style={styles.heroCtaRow}>
                        <Pressable
                          onPress={() => openCard(slide)}
                          focusable={tvMode}
                          style={({ pressed, focused }) => [
                            styles.heroPlayBtn,
                            { opacity: pressed ? 0.86 : 1 },
                            tvMode && tvFocusStyle(focused),
                          ]}
                        >
                          <Ionicons name="play" size={16} color="#09090B" />
                          <Text style={styles.heroPlayText}>تشغيل</Text>
                        </Pressable>

                        <Pressable
                          onPress={() => openCard(slide)}
                          focusable={tvMode}
                          style={({ pressed, focused }) => [
                            styles.heroInfoBtn,
                            { opacity: pressed ? 0.84 : 1 },
                            tvMode && tvFocusStyle(focused),
                          ]}
                        >
                          <Ionicons name="information-circle-outline" size={17} color="#FFFFFF" />
                          <Text style={styles.heroInfoText}>معلومات</Text>
                        </Pressable>
                      </View>
                    </View>
                  </View>
                );
              }}
            />
          ) : (
            <View
              style={[
                styles.heroFallback,
                { height: heroHeight, backgroundColor: colors.surface },
              ]}
            >
              {loading ? (
                <ActivityIndicator size="large" color={colors.primary} />
              ) : (
                <Ionicons name="film-outline" size={44} color={colors.textMuted} />
              )}
            </View>
          )}

          {/* ── Floating Top Overlay Header (matches reference screenshot) ── */}
          <View style={[styles.floatingHeader, { paddingTop: topPad + 8 }]}>
            <View style={styles.floatingRightGroup}>
              <Pressable
                onPress={onExitWorld}
                focusable={tvMode}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="العودة للأنمي"
                style={({ pressed, focused }) => [
                  styles.exitWorldPill,
                  { opacity: pressed ? 0.8 : 1 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons name="chevron-forward" size={16} color="#FFFFFF" />
                <Text style={styles.exitWorldText}>الأنمي</Text>
              </Pressable>
              <Text style={styles.worldBrandTitle} numberOfLines={1}>
                المدبلج
              </Text>
            </View>

            <View style={styles.floatingLeftGroup}>
              <Pressable
                onPress={onToggleSearch}
                focusable={tvMode}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="بحث في المدبلج"
                style={({ pressed, focused }) => [
                  styles.floatingIconBtn,
                  { opacity: pressed ? 0.8 : 1 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons name="search" size={19} color="#FFFFFF" />
              </Pressable>
              <Pressable
                onPress={onOpenDrawer}
                focusable={tvMode}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="القائمة الجانبية"
                style={({ pressed, focused }) => [
                  styles.floatingIconBtn,
                  { opacity: pressed ? 0.8 : 1 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons name="menu" size={21} color="#FFFFFF" />
              </Pressable>
            </View>
          </View>

          {/* ── TV Hero Prev/Next Controls ── */}
          {tvMode && snapshot.heroSlides.length > 1 ? (
            <View pointerEvents="box-none" style={styles.tvHeroArrows}>
              <Pressable
                onPress={() => stepHero(-1)}
                focusable
                style={({ focused }) => [styles.tvArrowBtn, tvFocusStyle(focused)]}
              >
                <Ionicons name="chevron-back" size={18} color="#FFFFFF" />
              </Pressable>
              <Pressable
                onPress={() => stepHero(1)}
                focusable
                style={({ focused }) => [styles.tvArrowBtn, tvFocusStyle(focused)]}
              >
                <Ionicons name="chevron-forward" size={18} color="#FFFFFF" />
              </Pressable>
            </View>
          ) : null}

          {/* ── Carousel Pagination Dots ── */}
          {snapshot.heroSlides.length > 1 ? (
            <View style={styles.dotsRow} pointerEvents="none">
              {snapshot.heroSlides.map((sl, idx) => {
                const active = idx === heroIndex;
                return (
                  <View
                    key={sl.uid}
                    style={[
                      styles.dot,
                      active && [styles.dotActive, { backgroundColor: colors.primary }],
                    ]}
                  />
                );
              })}
            </View>
          ) : null}
        </View>

        {/* ── Continue Watching (Dubbed Only — wide cards with play button & progress bar) ── */}
        {dubbedContinue.length > 0 ? (
          <View style={styles.sectionBlock}>
            <View style={styles.sectionHeader}>
              <View style={styles.sectionTitleWrap}>
                <View style={[styles.sectionDot, { backgroundColor: colors.primary }]} />
                <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>
                  أكمل المشاهدة
                </Text>
              </View>
            </View>
            <FlatList
              data={dubbedContinue}
              horizontal
              nestedScrollEnabled
              showsHorizontalScrollIndicator={false}
              keyExtractor={({ item }, idx) =>
                `${item.contentKind}-${item.contentKey || item.animeId}-${item.ep}-${idx}`
              }
              contentContainerStyle={styles.railContent}
              renderItem={({ item: entry }) => {
                const { item: h, progressPercent } = entry;
                const thumb = resolveDubbedPoster(h.thumbnail, tvMode);
                const title = h.titleAr || h.title || h.english || "عمل مدبلج";
                return (
                  <Pressable
                    onPress={() => router.push(historyRoute(h) as any)}
                    focusable={tvMode}
                    style={({ pressed, focused }) => [
                      { width: continueWidth, opacity: pressed ? 0.85 : 1 },
                      tvMode && tvFocusStyle(focused),
                    ]}
                  >
                    <View
                      style={[
                        styles.continueThumbBox,
                        {
                          width: continueWidth,
                          height: continueHeight,
                          backgroundColor: colors.surfaceElevated,
                          borderColor: colors.border,
                        },
                      ]}
                    >
                      {thumb ? (
                        <Image
                          source={{ uri: thumb }}
                          style={StyleSheet.absoluteFill}
                          resizeMode="cover"
                          fadeDuration={0}
                        />
                      ) : (
                        <View style={styles.posterPlaceholder}>
                          <Ionicons name="play-circle" size={30} color={colors.textMuted} />
                        </View>
                      )}
                      <View style={styles.continueShade} />
                      <View style={styles.continuePlayCircle}>
                        <Ionicons name="play" size={18} color="#FFFFFF" style={{ marginLeft: 2 }} />
                      </View>
                      <View style={styles.continueBarTrack}>
                        <View
                          style={[
                            styles.continueBarFill,
                            {
                              width: `${progressPercent > 0 ? progressPercent : 18}%`,
                              backgroundColor: colors.primary,
                            },
                          ]}
                        />
                      </View>
                    </View>
                    <Text
                      style={[styles.continueTitle, { color: colors.textPrimary }]}
                      numberOfLines={1}
                    >
                      {title}
                    </Text>
                    <Text
                      style={[styles.continueSub, { color: colors.textMuted }]}
                      numberOfLines={1}
                    >
                      {h.seasonLabel ? `${h.seasonLabel} · ` : ""}الحلقة {h.ep}
                    </Text>
                  </Pressable>
                );
              }}
            />
          </View>
        ) : null}

        {/* ── Latest Dubbed Episodes ── */}
        {snapshot.latest.length > 0 ? (
          <View style={styles.sectionBlock}>
            <View style={styles.sectionHeader}>
              <View style={styles.sectionTitleWrap}>
                <View style={[styles.sectionDot, { backgroundColor: "#10B981" }]} />
                <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>
                  أحدث الحلقات المدبلجة
                </Text>
              </View>
            </View>
            <FlatList
              data={snapshot.latest}
              horizontal
              nestedScrollEnabled
              showsHorizontalScrollIndicator={false}
              keyExtractor={(ep, idx) =>
                `latest-${ep.source}-${ep.dubbedSlug || ep.sd2Slug || ep.awKey || ep.name}-${ep.episode}-${idx}`
              }
              contentContainerStyle={styles.railContent}
              renderItem={({ item: ep }) => {
                const uri = resolveDubbedPoster(ep.cover, tvMode);
                const badgeColor =
                  ep.dubbedKind === "dubbed-anime"
                    ? "#06B6D4"
                    : ep.dubbedKind === "aw-dubbed"
                      ? "#10B981"
                      : "#F59E0B";
                return (
                  <Pressable
                    onPress={() => {
                      const target = getLatestEpisodeRoute(ep);
                      if (target.params) {
                        router.push({ pathname: target.pathname as any, params: target.params });
                      } else {
                        router.push(target.pathname as any);
                      }
                    }}
                    focusable={tvMode}
                    style={({ pressed, focused }) => [
                      { width: cardWidth, opacity: pressed ? 0.85 : 1 },
                      tvMode && tvFocusStyle(focused),
                    ]}
                  >
                    <View
                      style={[
                        styles.posterBox,
                        {
                          width: cardWidth,
                          height: cardHeight,
                          backgroundColor: colors.surfaceElevated,
                          borderColor: colors.border,
                        },
                      ]}
                    >
                      {uri ? (
                        <Image
                          source={{ uri }}
                          style={StyleSheet.absoluteFill}
                          resizeMode="cover"
                          resizeMethod={getPosterResizeMethod(tvMode)}
                          fadeDuration={0}
                        />
                      ) : (
                        <View style={styles.posterPlaceholder}>
                          <Ionicons name="tv-outline" size={26} color={colors.textMuted} />
                        </View>
                      )}
                      <View style={[styles.cardBadge, { backgroundColor: badgeColor }]}>
                        <Text style={styles.cardBadgeText} numberOfLines={1}>
                          {ep.isMovie ? "فيلم" : `الحلقة ${ep.episode}`}
                        </Text>
                      </View>
                      <LinearGradient
                        colors={["transparent", "rgba(0,0,0,0.9)"]}
                        style={styles.cardScrim}
                      >
                        <Text style={styles.cardTitle} numberOfLines={2}>
                          {ep.titleAr || ep.name}
                        </Text>
                        {ep.sectionLabel ? (
                          <Text style={styles.cardMeta} numberOfLines={1}>
                            {ep.sectionLabel}
                          </Text>
                        ) : null}
                      </LinearGradient>
                    </View>
                  </Pressable>
                );
              }}
            />
          </View>
        ) : null}

        {/* ── Curated Dubbed Rails ── */}
        {renderPosterRail("أنمي مدبلج رائج", "#06B6D4", snapshot.animezid, () =>
          onOpenSection("anime"),
        )}
        {renderPosterRail("كلاسيكيات سبيستون", "#0284C7", snapshot.spacetoon, () =>
          onOpenSection("spacetoon"),
        )}
        {renderPosterRail("كرتون مدبلج مميز", "#F59E0B", snapshot.cartoon2, () =>
          onOpenSection("cartoon", "cartoon2"),
        )}
        {renderPosterRail("أنيميشن مدبلج", "#10B981", snapshot.animation, () =>
          onOpenSection("cartoon", "animation"),
        )}
        {renderPosterRail("أفلام أنميشن", "#34D399", snapshot.riyoAnim, () =>
          onOpenSection("cartoon", "riyo_animation"),
        )}
        {renderPosterRail("كرتون كلاسيكي ومنوّع", "#8B5CF6", snapshot.cartoon1, () =>
          onOpenSection("cartoon", "cartoon"),
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  floatingHeader: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingBottom: 10,
    zIndex: 10,
  },
  floatingRightGroup: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
  },
  floatingLeftGroup: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
  },
  exitWorldPill: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
    backgroundColor: "rgba(9, 9, 11, 0.58)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.22)",
  },
  exitWorldText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
    includeFontPadding: false,
  },
  worldBrandTitle: {
    color: "#FFFFFF",
    fontSize: 18,
    fontFamily: "Cairo_800ExtraBold",
    textShadowColor: "rgba(0,0,0,0.65)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 6,
    includeFontPadding: false,
  },
  floatingIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "rgba(9, 9, 11, 0.54)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.2)",
    alignItems: "center",
    justifyContent: "center",
  },
  heroFallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  heroOverlayContent: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 28,
    alignItems: "center",
    gap: 8,
  },
  heroMetaRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
  },
  heroBadge: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 6,
  },
  heroBadgeText: {
    color: "#FFFFFF",
    fontSize: 10.5,
    fontFamily: "Cairo_700Bold",
    includeFontPadding: false,
  },
  heroMetaText: {
    color: "rgba(255,255,255,0.85)",
    fontSize: 12,
    fontFamily: "Cairo_600SemiBold",
    includeFontPadding: false,
  },
  heroTitle: {
    color: "#FFFFFF",
    fontSize: 22,
    lineHeight: 30,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "center",
    textShadowColor: "rgba(0,0,0,0.8)",
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 8,
  },
  heroCtaRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    marginTop: 4,
    width: "100%",
    maxWidth: 320,
  },
  heroPlayBtn: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 42,
    borderRadius: 10,
    backgroundColor: "#FFFFFF",
  },
  heroPlayText: {
    color: "#09090B",
    fontSize: 14,
    fontFamily: "Cairo_800ExtraBold",
    includeFontPadding: false,
  },
  heroInfoBtn: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 42,
    borderRadius: 10,
    backgroundColor: "rgba(38, 38, 46, 0.78)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.22)",
  },
  heroInfoText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontFamily: "Cairo_700Bold",
    includeFontPadding: false,
  },
  dotsRow: {
    position: "absolute",
    bottom: 8,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "rgba(255,255,255,0.34)",
  },
  dotActive: {
    width: 18,
    height: 6,
    borderRadius: 3,
  },
  tvHeroArrows: {
    position: "absolute",
    top: "45%",
    left: 14,
    right: 14,
    flexDirection: "row",
    justifyContent: "space-between",
  },
  tvArrowBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "rgba(0,0,0,0.55)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.25)",
    alignItems: "center",
    justifyContent: "center",
  },
  sectionBlock: {
    marginTop: 18,
  },
  sectionHeader: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    marginBottom: 10,
  },
  sectionTitleWrap: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    flex: 1,
  },
  sectionDot: {
    width: 4,
    height: 16,
    borderRadius: 2,
  },
  sectionTitle: {
    fontSize: 15.5,
    fontFamily: "Cairo_800ExtraBold",
    includeFontPadding: false,
  },
  seeAllBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
  },
  seeAllText: {
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
    includeFontPadding: false,
  },
  railContent: {
    paddingHorizontal: 14,
    gap: 10,
  },
  posterBox: {
    borderRadius: 12,
    overflow: "hidden",
    borderWidth: 1,
  },
  posterPlaceholder: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  cardBadge: {
    position: "absolute",
    top: 6,
    right: 6,
    paddingHorizontal: 6,
    paddingVertical: 2.5,
    borderRadius: 6,
    maxWidth: "85%",
  },
  cardBadgeText: {
    color: "#FFFFFF",
    fontSize: 9,
    fontFamily: "Cairo_700Bold",
    includeFontPadding: false,
  },
  cardScrim: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: 26,
    paddingHorizontal: 7,
    paddingBottom: 6,
  },
  cardTitle: {
    color: "#FFFFFF",
    fontSize: 11,
    lineHeight: 15,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
    includeFontPadding: false,
  },
  cardMeta: {
    color: "rgba(255,255,255,0.72)",
    fontSize: 9.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
    marginTop: 1,
    includeFontPadding: false,
  },
  continueThumbBox: {
    borderRadius: 11,
    overflow: "hidden",
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  continueShade: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.28)",
  },
  continuePlayCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: "rgba(0,0,0,0.62)",
    borderWidth: 1.5,
    borderColor: "rgba(255,255,255,0.85)",
    alignItems: "center",
    justifyContent: "center",
  },
  continueBarTrack: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 3.5,
    backgroundColor: "rgba(255,255,255,0.22)",
  },
  continueBarFill: {
    height: "100%",
  },
  continueTitle: {
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
    marginTop: 5,
    includeFontPadding: false,
  },
  continueSub: {
    fontSize: 10.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
    includeFontPadding: false,
  },
  searchHeader: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  headerIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  searchInputWrap: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    height: 40,
    borderRadius: 11,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 13.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
    paddingVertical: Platform.OS === "ios" ? 8 : 4,
    includeFontPadding: false,
  },
  searchEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
    gap: 8,
  },
  searchEmptyTitle: {
    fontSize: 15,
    fontFamily: "Cairo_700Bold",
    textAlign: "center",
  },
  searchEmptySub: {
    fontSize: 12.5,
    fontFamily: "Cairo_400Regular",
    textAlign: "center",
    lineHeight: 20,
  },
});
