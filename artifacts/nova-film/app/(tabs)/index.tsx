import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  DeviceEventEmitter,
  findNodeHandle,
  FlatList,
  I18nManager,
  Image,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AnnouncementBanner } from "@/components/AnnouncementBanner";
import { DrawerMenu } from "@/components/DrawerMenu";
import { FilmHeroSection } from "@/components/FilmHeroSection";
import { FilmRandomPickerModal } from "@/components/FilmRandomPickerModal";
import { FilmPosterCard, getFilmRailCardWidth } from "@/components/FilmPosterCard";
import { TvHorizontalRail } from "@/components/TvHorizontalRail";
import { SafePosterImage } from "@/components/SafePosterImage";
import { FilmSectionHeader } from "@/components/FilmSectionHeader";
import { useColors } from "@/hooks/useColors";
import { reportChromeScroll, resetChromeVisibility } from "@/utils/chromeScrollVisibility";
import { fetchFilmBrowse, fetchFilmHome, getMemoryFilmHome, loadCachedFilmHome, type FilmHomeFeed } from "@/utils/filmApi";
import {
  getImageSource,
  resolveFilmImageUrl,
  loadAllPlaybackProgress,
  loadWatchedMap,
  makeEpisodeKey,
  type FilmPlaybackRecord,
  type FilmSummary,
} from "@/utils/filmCatalog";
import { requestTvFocusRecovery, tvFocusStyle, TvPressable as Pressable, useTvListFocusScroll, useTvMetrics } from "@/utils/tv";
import { useTvFocusMemory } from "@/utils/tvFocus";

const HEADER_ROW = I18nManager.isRTL ? "row-reverse" : "row";
const SEARCH_ROW = I18nManager.isRTL ? "row" : "row-reverse";

function formatRemaining(pos: number, dur: number): string {
  const left = Math.max(1, Math.ceil((dur - pos) / 60));
  return `متبقي ${left} د`;
}

type TabOption = {
  key: string;
  label: string;
  subtitle: string;
  color: string;
  items: FilmSummary[];
  browseType: string;
  browseSort: string;
};

type TabbedSectionSpec = {
  key: string;
  title: string;
  tabs: TabOption[];
};

const TabbedHomeSection = React.memo(function TabbedHomeSection({
  section,
  railCardWidth,
  watchedMap,
  isTv,
  onSeeAll,
  colors,
  seeAllRef,
  firstTabRef,
  nextFocusUpTag,
}: {
  section: TabbedSectionSpec;
  railCardWidth: number;
  watchedMap: Record<string, boolean>;
  isTv: boolean;
  onSeeAll: (browseType: string, browseSort: string) => void;
  colors: ReturnType<typeof useColors>;
  seeAllRef?: (node: View | null) => void;
  firstTabRef?: (node: View | null) => void;
  nextFocusUpTag?: number;
}) {
  const [activeKey, setActiveKey] = useState<string>(section.tabs[0]?.key || "");
  const listRef = useRef<FlatList<FilmSummary>>(null);
  const focusScroll = useTvListFocusScroll(listRef, 0.35);
  const activeTab = useMemo(
    () => section.tabs.find((t) => t.key === activeKey) || section.tabs[0],
    [section.tabs, activeKey],
  );
  const itemStride = railCardWidth + 11;

  if (!activeTab) return null;

  return (
    <View style={s.sectionWrap}>
      <FilmSectionHeader
        title={section.title}
        subtitle={activeTab.subtitle}
        accentColor={activeTab.color}
        onSeeAll={() => onSeeAll(activeTab.browseType, activeTab.browseSort)}
        focusable={isTv}
        seeAllRef={seeAllRef}
        nextFocusUpTag={nextFocusUpTag}
      />
      <ScrollView
        focusable={false}
        horizontal
        showsHorizontalScrollIndicator={false}
        overScrollMode="never"
        style={{ marginBottom: 12 }}
        contentContainerStyle={{
          paddingHorizontal: 14,
          gap: 8,
          flexDirection: "row",
          alignItems: "center",
        }}
      >
        {section.tabs.map((tabOpt, tabIdx) => {
          const isActive = activeTab.key === tabOpt.key;
          return (
            <Pressable
              key={tabOpt.key}
              ref={tabIdx === 0 ? firstTabRef : undefined}
              nextFocusUp={nextFocusUpTag}
              focusable={isTv}
              nativeFocusOnly
              onPress={() => {
                setActiveKey(tabOpt.key);
                listRef.current?.scrollToOffset({ offset: 0, animated: false });
              }}
              style={({ focused, pressed }) => [
                {
                  paddingHorizontal: isTv ? 20 : 16,
                  paddingVertical: isTv ? 9 : 7,
                  borderRadius: 12,
                  borderWidth: 1,
                  flexShrink: 0,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: isActive ? `${tabOpt.color}22` : colors.card,
                  borderColor: isActive ? `${tabOpt.color}88` : colors.border,
                  opacity: pressed ? 0.85 : 1,
                },
                isTv && tvFocusStyle(focused),
              ]}
            >
              <Text
                style={{
                  fontSize: isTv ? 15 : 12.5,
                  lineHeight: isTv ? 22 : 19,
                  fontFamily: "Cairo_700Bold",
                  color: isActive ? tabOpt.color : colors.textSecondary,
                  includeFontPadding: false,
                  textAlign: "center",
                  paddingHorizontal: 3,
                  flexShrink: 0,
                }}
              >
                {` ${tabOpt.label} `}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <TvHorizontalRail
        tvMode={isTv}
        maxTvItems={14}
        data={activeTab.items}
        flatListRef={listRef}
        keyExtractor={(item) => `${activeTab.key}-${item.tmdbType}-${item.id}`}
        contentContainerStyle={{ paddingHorizontal: isTv ? 24 : 14, gap: isTv ? 14 : 11 }}
        flatListProps={{
          overScrollMode: "never",
          nestedScrollEnabled: true,
          initialNumToRender: 4,
          maxToRenderPerBatch: 4,
          updateCellsBatchingPeriod: 30,
          windowSize: 3,
          getItemLayout: (_, index) => ({ length: itemStride, offset: itemStride * index, index }),
        }}
        renderItem={({ item, index, tvRailFocusProps }) => {
          const watchedKey = makeEpisodeKey(item.id, 1, 1, item.tmdbType);
          const watchedCount = watchedMap[watchedKey] ? 1 : 0;
          return (
            <FilmPosterCard
              item={item}
              cardWidth={railCardWidth}
              watchedCount={watchedCount}
              progress={0}
              tvFocusable={isTv}
              tvRailFocusProps={tvRailFocusProps}
              hasTVPreferredFocus={false}
              onFocus={isTv ? () => focusScroll.scrollToFocusedIndex(index) : undefined}
            />
          );
        }}
      />
    </View>
  );
});

export default function NovaFilmHomeScreen() {
  const colors = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { tv: isTv, size: scaleSize } = useTvMetrics();

  const { ready: homeFocusReady } = useTvFocusMemory("home");
  const [heroInitialFocusDone, setHeroInitialFocusDone] = useState(false);
  const homeListRef = useRef<FlatList<TabbedSectionSpec>>(null);
  const heroFocusedRef = useRef(false);
  const heroBlurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const continueFirstCardRef = useRef<View | null>(null);
  const firstSectionTabRef = useRef<View | null>(null);
  const firstSectionSeeAllRef = useRef<View | null>(null);
  // Explicit hero<->first-row D-pad wiring + authoritative DPAD_DOWN failsafe
  const [heroWatchTag, setHeroWatchTag] = useState<number | undefined>(undefined);
  const [continueTargetTag, setContinueTargetTag] = useState<number | undefined>(undefined);
  const [firstSectionTargetTag, setFirstSectionTargetTag] = useState<number | undefined>(undefined);
  const [firstSectionSeeAllTag, setFirstSectionSeeAllTag] = useState<number | undefined>(undefined);
  const tagOf = useCallback((node: View | null, set: (v: number | undefined) => void) => {
    const tag = node ? findNodeHandle(node) : null;
    set(typeof tag === "number" ? tag : undefined);
  }, []);
  const heroWatchNode = useCallback((n: View | null) => tagOf(n, setHeroWatchTag), [tagOf]);
  const continueFirstCardNode = useCallback((n: View | null) => {
    continueFirstCardRef.current = n;
    tagOf(n, setContinueTargetTag);
  }, [tagOf]);
  const firstSectionTabNode = useCallback((n: View | null) => {
    firstSectionTabRef.current = n;
    tagOf(n, setFirstSectionTargetTag);
  }, [tagOf]);
  const firstSectionSeeAllNode = useCallback((n: View | null) => {
    firstSectionSeeAllRef.current = n;
    tagOf(n, setFirstSectionSeeAllTag);
  }, [tagOf]);
  const handleHeroFocusChange = useCallback((focused: boolean) => {
    if (heroBlurTimerRef.current) {
      clearTimeout(heroBlurTimerRef.current);
      heroBlurTimerRef.current = null;
    }
    if (focused) {
      heroFocusedRef.current = true;
    } else {
      heroBlurTimerRef.current = setTimeout(() => {
        heroFocusedRef.current = false;
      }, 80);
    }
  }, []);
  useEffect(() => {
    if (!isTv || Platform.OS !== "android") return;
    const sub = DeviceEventEmitter.addListener("novaTvKeyEvent", (evt: any) => {
      const rawAction = evt?.action ?? evt?.eventKeyAction;
      const actionNum = rawAction !== undefined && rawAction !== null ? Number(rawAction) : 0;
      const keyCode = Number(evt?.keyCode ?? evt?.keycode ?? 0);
      const eventType = String(evt?.eventType ?? evt?.key ?? "").toLowerCase();
      if (actionNum !== 0) return;
      if (keyCode !== 20 && eventType !== "down") return;
      if (!heroFocusedRef.current) return;
      const target = continueFirstCardRef.current || firstSectionTabRef.current || firstSectionSeeAllRef.current;
      if (!target) return;
      try { homeListRef.current?.scrollToOffset({ offset: 150, animated: true }); } catch {}
      const tryMove = () => {
        try { (target as any)?.focus?.(); } catch {}
      };
      setTimeout(tryMove, 16);
      setTimeout(() => {
        if (heroFocusedRef.current) tryMove();
      }, 95);
    });
    return () => {
      sub.remove();
      if (heroBlurTimerRef.current) clearTimeout(heroBlurTimerRef.current);
    };
  }, [isTv]);
  const continueListRef = useRef<FlatList<{ rec: FilmPlaybackRecord; title: FilmSummary }>>(null);
  const {
    onViewableItemsChanged: onContinueViewable,
    viewabilityConfig: continueViewability,
    scrollToFocusedIndex: scrollContinueToFocus,
  } = useTvListFocusScroll(continueListRef, 0.35);
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [showRandomPicker, setShowRandomPicker] = useState(false);
  const isNarrowPhone = !isTv && width < 430;
  const [watchedMap, setWatchedMap] = useState<Record<string, boolean>>({});
  const [playbackHistory, setPlaybackHistory] = useState<FilmPlaybackRecord[]>([]);
  const [diskCachedHome, setDiskCachedHome] = useState<FilmHomeFeed | undefined>(() => getMemoryFilmHome());

  useEffect(() => {
    if (!diskCachedHome) {
      loadCachedFilmHome().then((cached) => {
        if (cached) setDiskCachedHome(cached);
      }).catch(() => {});
    }
  }, [diskCachedHome]);

  const {
    data: homeData,
    isLoading,
    isRefetching,
    error,
    refetch,
  } = useQuery({
    queryKey: ["nova-film-home"],
    queryFn: fetchFilmHome,
    initialData: () => getMemoryFilmHome(),
    staleTime: 5 * 60_000,
    retry: 2,
  });

  const effectiveHome = homeData ?? diskCachedHome;
  const [larozaExtras, setLarozaExtras] = useState<{
    ramadan2026: FilmSummary[];
    dubbedMovies: FilmSummary[];
    turkishMovies: FilmSummary[];
    indianSeries: FilmSummary[];
    plays: FilmSummary[];
    tvPrograms: FilmSummary[];
    ramadanArchive: FilmSummary[];
  }>({
    ramadan2026: [],
    dubbedMovies: [],
    turkishMovies: [],
    indianSeries: [],
    plays: [],
    tvPrograms: [],
    ramadanArchive: [],
  });

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const [r26, dubM, trM, indS, pl, tvP, rArch] = await Promise.all([
          fetchFilmBrowse({ category: "ramadan_2026", page: 1 }).catch(() => null),
          fetchFilmBrowse({ category: "dubbed_movies", page: 1 }).catch(() => null),
          fetchFilmBrowse({ category: "turkish_movies", page: 1 }).catch(() => null),
          fetchFilmBrowse({ category: "indian_series", page: 1 }).catch(() => null),
          fetchFilmBrowse({ category: "plays", page: 1 }).catch(() => null),
          fetchFilmBrowse({ category: "tv_programs", page: 1 }).catch(() => null),
          fetchFilmBrowse({ category: "ramadan_archive", page: 1 }).catch(() => null),
        ]);
        if (cancelled) return;
        setLarozaExtras({
          ramadan2026: r26?.results?.slice(0, 18) || [],
          dubbedMovies: dubM?.results?.slice(0, 18) || [],
          turkishMovies: trM?.results?.slice(0, 18) || [],
          indianSeries: indS?.results?.slice(0, 18) || [],
          plays: pl?.results?.slice(0, 18) || [],
          tvPrograms: tvP?.results?.slice(0, 18) || [],
          ramadanArchive: rArch?.results?.slice(0, 18) || [],
        });
      } catch {}
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, []);

  const reloadProgress = useCallback(async () => {
    try {
      const [w, hist] = await Promise.all([loadWatchedMap(), loadAllPlaybackProgress()]);
      setWatchedMap(w);
      setPlaybackHistory(hist);
    } catch {}
  }, []);

  useFocusEffect(
    useCallback(() => {
      resetChromeVisibility();
      void reloadProgress();
    }, [reloadProgress]),
  );

  const handleRefresh = useCallback(async () => {
    await Promise.all([reloadProgress(), refetch()]);
  }, [reloadProgress, refetch]);

  const topPad = Platform.OS === "web" ? 12 : Math.max(insets.top, Platform.OS === "android" ? 28 : 44);
  const railCardWidth = getFilmRailCardWidth(width, 3, 10);
  const historyCardWidth = Math.max(152, Math.min(205, Math.floor((width - 40) / 2.15)));
  const historyStride = historyCardWidth + 11;

  const heroItems = effectiveHome?.hero || [];
  const trendingMovies = effectiveHome?.trendingMovies || [];
  const latestMovies = effectiveHome?.latestMovies || [];
  const arabicMovies = effectiveHome?.arabicMovies || [];
  const indianMovies = effectiveHome?.indianMovies || [];
  const asianMovies = effectiveHome?.asianMovies || [];
  const topRatedItems = effectiveHome?.topRated || [];
  const popularSeries = effectiveHome?.popularSeries || [];
  const arabicSeries = effectiveHome?.arabicSeries || [];
  const turkishSeries = effectiveHome?.turkishSeries || [];
  const dubbedSeries = effectiveHome?.dubbedSeries || [];
  const asianSeries = effectiveHome?.asianSeries || [];
  const animationList = effectiveHome?.animations || [];
  const animationMovies = effectiveHome?.animationMovies || [];
  const animationSeries = effectiveHome?.animationSeries || [];

  const allPool = useMemo(() => {
    const map = new Map<string, FilmSummary>();
    for (const arr of [
      heroItems,
      trendingMovies,
      latestMovies,
      arabicMovies,
      indianMovies,
      asianMovies,
      topRatedItems,
      popularSeries,
      arabicSeries,
      turkishSeries,
      dubbedSeries,
      asianSeries,
      animationList,
      animationMovies,
      animationSeries,
      larozaExtras.ramadan2026,
      larozaExtras.dubbedMovies,
      larozaExtras.turkishMovies,
      larozaExtras.indianSeries,
      larozaExtras.plays,
      larozaExtras.tvPrograms,
      larozaExtras.ramadanArchive,
    ]) {
      for (const item of arr) {
        map.set(`${item.tmdbType}:${item.id}`, item);
      }
    }
    return map;
  }, [
    heroItems,
    trendingMovies,
    latestMovies,
    arabicMovies,
    indianMovies,
    asianMovies,
    topRatedItems,
    popularSeries,
    arabicSeries,
    turkishSeries,
    dubbedSeries,
    asianSeries,
    animationList,
    animationMovies,
    animationSeries,
    larozaExtras,
  ]);

  const continueItems = useMemo(() => {
    return playbackHistory
      .map((rec) => {
        const poolItem = allPool.get(`${rec.tmdbType}:${rec.titleId}`);
        const snap = rec.titleSnapshot;
        if (!snap && !poolItem) return null;
        const bestPoster =
          resolveFilmImageUrl(poolItem?.posterUrl || snap?.posterUrl || poolItem?.backdropUrl || snap?.backdropUrl) || null;
        const bestBackdrop =
          resolveFilmImageUrl(poolItem?.backdropUrl || snap?.backdropUrl || bestPoster) || bestPoster;
        const title: FilmSummary = {
          ...(poolItem || snap!),
          posterUrl: bestPoster,
          backdropUrl: bestBackdrop,
          poster: bestPoster || "",
          backdrop: bestBackdrop || "",
        };
        return { rec, title };
      })
      .filter(Boolean) as { rec: FilmPlaybackRecord; title: FilmSummary }[];
  }, [playbackHistory, allPool]);

  const sections = useMemo<TabbedSectionSpec[]>(() => {
    if (!effectiveHome) return [];
    const movieTabs: TabOption[] = [
      { key: "trending", label: "الرائجة", subtitle: "الأكثر مشاهدة وتداولاً هذا الأسبوع", color: "#06b6d4", items: trendingMovies, browseType: "movie", browseSort: "popularity" },
      { key: "foreign", label: "أفلام أجنبية", subtitle: "أحدث الإصدارات السينمائية المترجمة", color: "#F59E0B", items: latestMovies, browseType: "movie", browseSort: "year" },
      { key: "arabic-m", label: "أفلام عربية", subtitle: "أحدث الأفلام العربية بجودة عالية", color: "#EF4444", items: arabicMovies, browseType: "arabic_movies", browseSort: "year" },
      { key: "indian-m", label: "أفلام هندية", subtitle: "أحدث إنتاجات بوليوود والسينما الهندية", color: "#D97706", items: indianMovies, browseType: "indian_movies", browseSort: "year" },
      { key: "dubbed-m", label: "أفلام مدبلجة", subtitle: "أفلام عائلية وعالمية مدبلجة بالعربية", color: "#14B8A6", items: larozaExtras.dubbedMovies, browseType: "dubbed_movies", browseSort: "year" },
      { key: "turkish-m", label: "أفلام تركية", subtitle: "أحدث الأفلام التركية المترجمة والمدبلجة", color: "#F43F5E", items: larozaExtras.turkishMovies, browseType: "turkish_movies", browseSort: "year" },
      { key: "asian-m", label: "أفلام آسيوية", subtitle: "أبرز الأعمال الكورية والصينية واليابانية", color: "#EC4899", items: asianMovies, browseType: "asian", browseSort: "year" },
      { key: "top-rated", label: "الأعلى تقييماً", subtitle: "روائع خالدة بأعلى تقييمات المشاهدين", color: "#38BDF8", items: topRatedItems, browseType: "movie", browseSort: "rating" },
    ].filter((t) => t.items.length > 0);

    const seriesTabs: TabOption[] = [
      { key: "global-s", label: "مسلسلات عالمية", subtitle: "مواسم كاملة وحلقات متجددة", color: "#10B981", items: popularSeries, browseType: "series", browseSort: "popularity" },
      { key: "arabic-s", label: "مسلسلات عربية", subtitle: "أحدث المسلسلات والدراما العربية", color: "#F97316", items: arabicSeries, browseType: "arabic_series", browseSort: "year" },
      { key: "turkish-s", label: "مسلسلات تركية", subtitle: "أبرز المسلسلات التركية المترجمة", color: "#E11D48", items: turkishSeries, browseType: "turkish_series", browseSort: "year" },
      { key: "dubbed-s", label: "مسلسلات مدبلجة", subtitle: "أعمال مدبلجة بالعربية جاهزة للمشاهدة", color: "#14B8A6", items: dubbedSeries, browseType: "dubbed_series", browseSort: "year" },
      { key: "ramadan-2026", label: "رمضان 2026", subtitle: "أحدث مسلسلات وبرامج رمضان 2026", color: "#F59E0B", items: larozaExtras.ramadan2026, browseType: "ramadan_2026", browseSort: "year" },
      { key: "indian-s", label: "مسلسلات هندية", subtitle: "أحدث المسلسلات الهندية المترجمة والمدبلجة", color: "#D97706", items: larozaExtras.indianSeries, browseType: "indian_series", browseSort: "year" },
      { key: "asian-s", label: "مسلسلات آسيوية", subtitle: "أبرز الدراما الكورية والآسيوية", color: "#8B5CF6", items: asianSeries, browseType: "asian", browseSort: "year" },
    ].filter((t) => t.items.length > 0);

    const animationTabs: TabOption[] = [
      { key: "anim-movies", label: "أفلام أنميشن", subtitle: "أفلام الرسوم المتحركة العالمية بأعلى جودة", color: "#8B5CF6", items: animationMovies.length > 0 ? animationMovies : animationList, browseType: "animation_movies", browseSort: "popularity" },
      { key: "anim-series", label: "مسلسلات أنميشن", subtitle: "مسلسلات الكرتون والأنميشن العالمية الكاملة", color: "#06b6d4", items: animationSeries, browseType: "animation_series", browseSort: "popularity" },
    ].filter((t) => t.items.length > 0);

    const out: TabbedSectionSpec[] = [];
    if (movieTabs.length > 0) out.push({ key: "movies-tabbed", title: "🎬 الأفلام", tabs: movieTabs });
    if (seriesTabs.length > 0) out.push({ key: "series-tabbed", title: "📺 المسلسلات", tabs: seriesTabs });
    if (animationTabs.length > 0) out.push({ key: "animation-tabbed", title: "✨ الأنميشن", tabs: animationTabs });
    const entertainmentTabs: TabOption[] = [
      { key: "plays", label: "مسرحيات", subtitle: "مسرحيات عربية وخليجية ومصرية كاملة", color: "#EC4899", items: larozaExtras.plays, browseType: "plays", browseSort: "year" },
      { key: "tv-programs", label: "برامج تلفزيونية", subtitle: "أشهر البرامج الحوارية والترفيهية", color: "#0EA5E9", items: larozaExtras.tvPrograms, browseType: "tv_programs", browseSort: "year" },
      { key: "ramadan-arch", label: "أرشيف رمضان", subtitle: "مسلسلات رمضان 2019 — 2025", color: "#EAB308", items: larozaExtras.ramadanArchive, browseType: "ramadan_archive", browseSort: "year" },
    ].filter((t) => t.items.length > 0);
    if (entertainmentTabs.length > 0) out.push({ key: "ent-tabbed", title: "🎭 مسرحيات وبرامج", tabs: entertainmentTabs });
    return out;
  }, [
    effectiveHome,
    trendingMovies,
    latestMovies,
    arabicMovies,
    indianMovies,
    asianMovies,
    topRatedItems,
    popularSeries,
    arabicSeries,
    turkishSeries,
    dubbedSeries,
    asianSeries,
    animationList,
    animationMovies,
    animationSeries,
  ]);

  const handleSeeAll = useCallback(
    (browseType: string, browseSort: string) => {
      router.push({
        pathname: "/(tabs)/browse" as any,
        params: { category: browseType, sort: browseSort, genre: "", year: "" },
      });
    },
    [router],
  );

  const topAppBar = (
        <View style={[s.header, { paddingTop: topPad + 4 }]}>
          <Pressable
            accessibilityLabel="فتح القائمة"
            onPress={() => setDrawerVisible(true)}
            focusable={isTv}
            nativeFocusOnly
            hitSlop={10}
            style={({ focused, pressed }) => [
              s.menuBtn,
              {
                width: scaleSize(42, 52),
                height: scaleSize(42, 52),
                borderRadius: scaleSize(13, 16),
                backgroundColor: colors.surface,
                borderColor: colors.border,
                opacity: pressed ? 0.8 : 1,
              },
              isTv && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name="menu" size={scaleSize(22, 28)} color={colors.textPrimary} />
          </Pressable>

          <View style={s.headerSpacer} />

          <View style={s.headerBrandGroup}>
            <Pressable
              accessibilityLabel="بحث"
              onPress={() => router.push("/(tabs)/browse" as any)}
              focusable={isTv}
              nativeFocusOnly
              style={({ focused, pressed }) => [
                s.searchPill,
                {
                  height: scaleSize(40, 48),
                  width: isNarrowPhone
                    ? 40
                    : Math.min(156, Math.max(118, Math.round(width * 0.34))),
                  justifyContent: isNarrowPhone ? "center" : undefined,
                  paddingHorizontal: isNarrowPhone ? 0 : 12,
                  borderRadius: scaleSize(13, 16),
                  backgroundColor: colors.input,
                  borderColor: colors.border,
                  opacity: pressed ? 0.85 : 1,
                },
                isTv && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="search" size={scaleSize(15, 18)} color={colors.textMuted} />
              {!isNarrowPhone ? (
                <Text style={[s.searchPillText, { color: colors.textMuted }]} numberOfLines={1}>
                  ابحث عن فيلم أو مسلسل...
                </Text>
              ) : null}
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="اقتراحات عشوائية"
              onPress={() => setShowRandomPicker(true)}
              focusable={isTv}
              nativeFocusOnly
              style={({ focused, pressed }) => [
                {
                  height: scaleSize(40, 48),
                  paddingHorizontal: isNarrowPhone ? 9 : 11,
                  borderRadius: scaleSize(13, 16),
                  backgroundColor: colors.accentSurface,
                  borderWidth: 1,
                  borderColor: colors.accentBorder,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  flexShrink: 0,
                  opacity: pressed ? 0.85 : 1,
                },
                isTv && tvFocusStyle(focused),
              ]}
            >
              <Ionicons
                name="sparkles-outline"
                size={isNarrowPhone ? 14 : 15}
                color={colors.accent}
              />
              <Text
                style={{
                  fontFamily: "Cairo_700Bold",
                  fontSize: isNarrowPhone ? 11 : 11.5,
                  lineHeight: 17,
                  color: colors.accent,
                }}
                numberOfLines={1}
              >
                اقتراحات
              </Text>
            </Pressable>

            <View style={s.logoRow}>
              <View style={[s.logoAccent, { height: scaleSize(22, 28), backgroundColor: "#E11D48" }]} />
              <Text
                style={[
                  s.logoText,
                  { fontSize: isNarrowPhone ? 13.5 : scaleSize(16, 22), color: colors.textPrimary },
                ]}
                numberOfLines={1}
              >
                NOVA <Text style={{ color: "#F43F5E" }}>FILM</Text>
              </Text>
            </View>
          </View>
        </View>
  );

  const listHeaderElement = useMemo(
    () => (
      <>
        {isLoading && !effectiveHome ? (
          <View style={s.skeletonWrap}>
            <View style={[s.skeletonHero, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <ActivityIndicator size="small" color="#E11D48" />
              <Text style={[s.loadingText, { color: colors.textSecondary, fontSize: 12.5 }]}>
                جارٍ تجهيز مكتبة الأفلام والمسلسلات...
              </Text>
            </View>
            <View style={s.skeletonPillsRow}>
              {[0, 1, 2, 3].map((k) => (
                <View key={k} style={[s.skeletonPill, { backgroundColor: colors.card, borderColor: colors.border }]} />
              ))}
            </View>
            {[0, 1].map((row) => (
              <View key={row} style={{ marginTop: 18 }}>
                <View style={[s.skeletonTitle, { backgroundColor: colors.card }]} />
                <View style={s.skeletonCardsRow}>
                  {[0, 1, 2].map((c) => (
                    <View
                      key={c}
                      style={[
                        s.skeletonCard,
                        {
                          width: railCardWidth,
                          height: Math.round(railCardWidth * 1.46),
                          backgroundColor: colors.card,
                          borderColor: colors.border,
                        },
                      ]}
                    />
                  ))}
                </View>
              </View>
            ))}
          </View>
        ) : error && !effectiveHome ? (
          <View style={s.loadingWrap}>
            <Ionicons name="cloud-offline-outline" size={44} color="#F87171" />
            <Text style={[s.loadingText, { color: colors.textPrimary }]}>
              تعذّر الاتصال بالخادم، تحقق من الإنترنت وأعد المحاولة
            </Text>
            <Pressable onPress={() => void refetch()} style={[s.retryBtn, { backgroundColor: colors.button }]}>
              <Ionicons name="refresh" size={16} color="#FFFFFF" />
              <Text style={s.retryBtnText}>إعادة المحاولة</Text>
            </Pressable>
            <Pressable
              onPress={() => router.push("/(tabs)/downloads" as any)}
              style={[s.retryBtn, { backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder, marginTop: 8 }]}
            >
              <Ionicons name="download-outline" size={16} color={colors.accent} />
              <Text style={[s.retryBtnText, { color: colors.accent }]}>مشاهدة تنزيلاتي بدون إنترنت</Text>
            </Pressable>
          </View>
        ) : (
          <>
            {/* Anime Nova order: announcement above the hero, so the first
                D-pad Down from the hero reaches content, not a small
                announcement close button hidden under the tab bar. */}
            <AnnouncementBanner />
            <FilmHeroSection
              items={heroItems}
              initialTVFocus={isTv && homeFocusReady && !heroInitialFocusDone}
              tvFocusable={isTv}
              nextFocusDownTag={isTv ? (continueItems.length > 0 ? continueTargetTag : (firstSectionTargetTag ?? firstSectionSeeAllTag)) : undefined}
              onWatchNode={heroWatchNode}
              onHeroFocusChange={handleHeroFocusChange}
              onInitialFocus={() => {
                setHeroInitialFocusDone(true);
              }}
            />
            <View style={{ height: 10 }} />

            {/* Continue Watching */}
            {continueItems.length > 0 ? (
              <View style={s.sectionWrap}>
                <FilmSectionHeader
                  title="متابعة المشاهدة"
                  subtitle="استأنف من حيث توقفت تلقائياً"
                  accentColor="#F43F5E"
                  seeAllLabel="السجل الكامل"
                  onSeeAll={() => router.push("/(tabs)/library" as any)}
                  focusable={isTv}
                  seeAllRef={undefined}
                  nextFocusUpTag={isTv ? heroWatchTag : undefined}
                />
                <TvHorizontalRail
                  tvMode={isTv}
                  maxTvItems={12}
                  data={continueItems}
                  flatListRef={continueListRef}
                  keyExtractor={(item) => item.rec.key}
                  contentContainerStyle={{ paddingHorizontal: isTv ? 24 : 14, gap: isTv ? 14 : 11 }}
                  flatListProps={{
                    overScrollMode: "never",
                    nestedScrollEnabled: true,
                    initialNumToRender: 3,
                    maxToRenderPerBatch: 3,
                    updateCellsBatchingPeriod: 30,
                    windowSize: 3,
                    getItemLayout: (_, index) => ({ length: historyStride, offset: historyStride * index, index }),
                  }}
                  renderItem={({ item: { rec, title }, index, tvRailFocusProps }) => {
                    const pct = Math.min(
                      99,
                      Math.max(4, Math.round((rec.positionSec / Math.max(1, rec.durationSec)) * 100)),
                    );
                    const imgSrc = getImageSource(title.backdropUrl || title.posterUrl);
                    return (
                      <Pressable
                        ref={(node) => {
                          if (index === 0) continueFirstCardNode(node as any);
                          tvRailFocusProps?.ref?.(node as any);
                        }}
                        onLayout={tvRailFocusProps?.onLayout}
                        nextFocusRight={tvRailFocusProps?.nextFocusRight}
                        nextFocusLeft={tvRailFocusProps?.nextFocusLeft}
                        nextFocusUp={isTv ? heroWatchTag : undefined}
                        focusable={isTv}
                        nativeFocusOnly
                        hasTVPreferredFocus={false}
                        onFocus={isTv ? () => scrollContinueToFocus(index) : undefined}
                        onPress={() =>
                          router.push({
                            pathname: "/film/watch" as any,
                            params: {
                              id: String(title.id),
                              type: title.tmdbType,
                              season: String(rec.seasonNumber),
                              episode: String(rec.episodeNumber),
                              title: title.titleAr,
                              poster: title.posterUrl || title.backdropUrl || "",
                            },
                          })
                        }
                        style={({ focused, pressed }) => [
                          s.historyCard,
                          {
                            width: historyCardWidth,
                            height: Math.round(historyCardWidth * 0.62),
                            borderWidth: isTv ? 2.5 : 1,
                            borderColor: isTv ? "transparent" : colors.border,
                            backgroundColor: colors.card,
                            opacity: pressed ? 0.88 : 1,
                          },
                          isTv && tvFocusStyle(focused),
                        ]}
                      >
                        <SafePosterImage
                          uri={title.backdropUrl || title.posterUrl}
                          fallbackUris={[title.posterUrl, title.backdropUrl]}
                          style={StyleSheet.absoluteFill}
                          resizeMode="cover"
                          iconSize={26}
                        />
                        <LinearGradient
                          colors={["rgba(9,10,12,0.15)", "rgba(9,10,12,0.92)"]}
                          locations={[0.25, 1]}
                          style={StyleSheet.absoluteFill}
                        />
                        <View style={s.histEpBadge}>
                          <Text style={s.histEpBadgeText}>
                            {title.tmdbType === "tv"
                              ? `م${rec.seasonNumber} · ح${rec.episodeNumber}`
                              : "فيلم"}
                          </Text>
                        </View>
                        {rec.durationSec > rec.positionSec ? (
                          <View style={s.histRemBadge}>
                            <Text style={s.histEpBadgeText}>
                              {formatRemaining(rec.positionSec, rec.durationSec)}
                            </Text>
                          </View>
                        ) : null}
                        <View style={s.histBottom}>
                          <Text style={s.histTitle} numberOfLines={1}>
                            {title.titleAr}
                          </Text>
                          <View style={s.histResumeRow}>
                            <Text style={s.histPctText}>{pct}%</Text>
                            <Text style={s.histResumeLabel}>استئناف المشاهدة الآن</Text>
                          </View>
                          <View style={s.histTrack}>
                            <View style={[s.histFill, { width: `${pct}%` }]} />
                          </View>
                        </View>
                      </Pressable>
                    );
                  }}
                />
              </View>
            ) : null}
          </>
        )}
      </>
    ),
    [
      topPad,
      isTv,
      scaleSize,
      colors,
      router,
      width,
      isLoading,
      effectiveHome,
      railCardWidth,
      error,
      refetch,
      heroItems,
      isNarrowPhone,
      continueItems,
      historyCardWidth,
      historyStride,
      onContinueViewable,
      continueViewability,
      scrollContinueToFocus,
      homeFocusReady,
      heroInitialFocusDone,
      continueTargetTag,
      firstSectionTargetTag,
      firstSectionSeeAllTag,
      heroWatchTag,
      heroWatchNode,
      continueFirstCardNode,
      handleHeroFocusChange,
    ],
  );

  const closeDrawer = useCallback(() => {
    setDrawerVisible(false);
    // Anime Nova behaviour: closing the drawer hands focus back to the
    // screen's preferred target (hero) instead of leaving it nowhere.
    if (isTv) requestTvFocusRecovery(160);
  }, [isTv]);

  return (
    <View style={[s.container, { backgroundColor: colors.background }]}>
      {/* Anime Nova home container exactly: one vertical FlatList, hero in
          the list header, sections as items. On TV initialNumToRender=3
          mounts all three film sections at once, so D-pad Down from the
          hero always has a real laid-out target below it. */}
      {topAppBar}
      <FlatList
        ref={homeListRef}
        data={sections}
        keyExtractor={(item) => item.key}
        renderItem={({ item, index }) => (
          <TabbedHomeSection
            section={item}
            railCardWidth={railCardWidth}
            watchedMap={watchedMap}
            isTv={isTv}
            onSeeAll={handleSeeAll}
            colors={colors}
            seeAllRef={index === 0 ? firstSectionSeeAllNode : undefined}
            firstTabRef={index === 0 ? firstSectionTabNode : undefined}
            nextFocusUpTag={isTv && index === 0 && continueItems.length === 0 ? heroWatchTag : undefined}
          />
        )}
        ListHeaderComponent={listHeaderElement}
        ListFooterComponent={<View style={{ height: 24 }} />}
        onScroll={(e) => reportChromeScroll(e.nativeEvent.contentOffset.y, isTv)}
        scrollEventThrottle={32}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={
          isTv ? undefined : (
            <RefreshControl refreshing={isRefetching} onRefresh={handleRefresh} tintColor={colors.homeAccent} />
          )
        }
        removeClippedSubviews={false}
        initialNumToRender={isTv ? 6 : 2}
        maxToRenderPerBatch={isTv ? 4 : 2}
        updateCellsBatchingPeriod={30}
        windowSize={isTv ? 11 : 5}
      />

      <DrawerMenu visible={drawerVisible} onClose={closeDrawer} />
      <FilmRandomPickerModal
        visible={showRandomPicker}
        onClose={() => {
          setShowRandomPicker(false);
          if (isTv) requestTvFocusRecovery(160);
        }}
      />
    </View>
  );
}


const s = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: HEADER_ROW,
    alignItems: "center",
    paddingHorizontal: 14,
    paddingBottom: 10,
    gap: 10,
  },
  menuBtn: {
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  headerSpacer: { flex: 1 },
  headerBrandGroup: {
    flexDirection: HEADER_ROW,
    alignItems: "center",
    gap: 10,
  },
  searchPill: {
    flexDirection: SEARCH_ROW,
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 12,
    borderWidth: 1,
  },
  searchPillText: {
    flex: 1,
    textAlign: "right",
    fontSize: 11.5,
    lineHeight: 17,
    fontFamily: "Cairo_600SemiBold",
    includeFontPadding: true,
  },
  logoRow: {
    flexDirection: SEARCH_ROW,
    alignItems: "center",
    gap: 7,
  },
  logoAccent: {
    width: 3.5,
    borderRadius: 2,
  },
  logoText: {
    fontFamily: "Cairo_800ExtraBold",
    letterSpacing: 0.4,
    includeFontPadding: true,
  },
  skeletonWrap: {
    paddingHorizontal: 14,
    paddingTop: 6,
  },
  skeletonHero: {
    height: 256,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  skeletonPillsRow: {
    flexDirection: "row",
    gap: 9,
    marginTop: 14,
  },
  skeletonPill: {
    width: 82,
    height: 36,
    borderRadius: 13,
    borderWidth: 1,
  },
  skeletonTitle: {
    width: 150,
    height: 18,
    borderRadius: 6,
    alignSelf: "flex-end",
    marginBottom: 10,
  },
  skeletonCardsRow: {
    flexDirection: "row",
    gap: 11,
  },
  skeletonCard: {
    borderRadius: 14,
    borderWidth: 1,
  },
  loadingWrap: {
    paddingVertical: 110,
    paddingHorizontal: 28,
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
  },
  loadingText: {
    fontSize: 13.5,
    lineHeight: 21,
    fontFamily: "Cairo_700Bold",
    textAlign: "center",
    includeFontPadding: true,
  },
  retryBtn: {
    flexDirection: SEARCH_ROW,
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 12,
  },
  retryBtnText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },
  quickPillsRow: {
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 14,
    gap: 9,
  },
  quickPill: {
    flexDirection: SEARCH_ROW,
    alignItems: "center",
    gap: 7,
    borderWidth: 1,
    borderRadius: 13,
    paddingHorizontal: 16,
    paddingVertical: 9,
    flexShrink: 0,
  },
  quickPillText: {
    fontSize: 12.5,
    lineHeight: 19,
    fontFamily: "Cairo_700Bold",
    includeFontPadding: true,
  },
  sectionWrap: { marginBottom: 22 },
  historyCard: {
    borderRadius: 15,
    overflow: "hidden",
    borderWidth: 1,
    position: "relative",
  },
  histEpBadge: {
    position: "absolute",
    top: 7,
    right: 7,
    backgroundColor: "rgba(14,165,233,0.90)",
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 8,
  },
  histRemBadge: {
    position: "absolute",
    top: 7,
    left: 7,
    backgroundColor: "rgba(9,10,12,0.80)",
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 8,
  },
  histEpBadgeText: {
    color: "#FFFFFF",
    fontSize: 9.5,
    lineHeight: 14,
    fontFamily: "Cairo_700Bold",
    includeFontPadding: true,
  },
  histBottom: {
    position: "absolute",
    left: 10,
    right: 10,
    bottom: 9,
    gap: 3,
  },
  histTitle: {
    color: "#FFFFFF",
    fontSize: 12.5,
    lineHeight: 19,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
  },
  histResumeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  histPctText: {
    color: "#FB7185",
    fontSize: 10.5,
    fontFamily: "Cairo_800ExtraBold",
  },
  histResumeLabel: {
    color: "#CBD5E1",
    fontSize: 10,
    fontFamily: "Cairo_600SemiBold",
  },
  histTrack: {
    height: 3.5,
    borderRadius: 2,
    backgroundColor: "rgba(255,255,255,0.22)",
    overflow: "hidden",
    marginTop: 2,
  },
  histFill: {
    height: "100%",
    backgroundColor: "#F43F5E",
    borderRadius: 2,
  },
});
