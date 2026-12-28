import { reportChromeScroll, resetChromeVisibility } from "@/utils/chromeScrollVisibility";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  I18nManager,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SafePosterImage } from "@/components/SafePosterImage";
import type { ThemePalette } from "@/constants/colors";
import { useColors } from "@/hooks/useColors";
import {
  fetchFilmBrowse,
  getHomeSeedBrowseItems,
  getMemoryBrowsePage,
  loadDiskBrowsePage,
  normalizeAnimGridSummary,
  prefetchAnimPosterBatch,
  prefetchBrowseCategoryPage,
  setMemoryBrowsePage,
  toFastGridPosterUrl,
} from "@/utils/filmApi";
import { type FilmSummary } from "@/utils/filmCatalog";
import { TvPressable as Pressable, usePhoneScale, useTvMetrics } from "@/utils/tv";
import { tvFocusStyle, useTvFocusMemory } from "@/utils/tvFocus";

const ROW_RTL = I18nManager.isRTL ? ("row" as const) : ("row-reverse" as const);

export type DramaTab =
  | "kdrama"
  | "turkish_series"
  | "arabic_series"
  | "ramadan_2026"
  | "indian_series"
  | "asian_series"
  | "dubbed_series"
  | "ramadan_archive";

const TAB_ORDER: DramaTab[] = [
  "kdrama",
  "turkish_series",
  "arabic_series",
  "ramadan_2026",
  "indian_series",
  "asian_series",
  "dubbed_series",
  "ramadan_archive",
];

const TAB_CONFIG: Record<
  DramaTab,
  { label: string; subtitle: string; placeholder: string }
> = {
  kdrama: {
    label: "K-drama",
    subtitle: "الدراما الكورية المترجمة",
    placeholder: "ابحث في الكيدراما...",
  },
  turkish_series: {
    label: "تركية",
    subtitle: "المسلسلات التركية المترجمة والمدبلجة",
    placeholder: "ابحث في المسلسلات التركية...",
  },
  arabic_series: {
    label: "عربية",
    subtitle: "المسلسلات والدراما العربية",
    placeholder: "ابحث في المسلسلات العربية...",
  },
  ramadan_2026: {
    label: "رمضان 2026",
    subtitle: "أحدث مسلسلات وبرامج رمضان 2026",
    placeholder: "ابحث في مسلسلات رمضان 2026...",
  },
  indian_series: {
    label: "هندية",
    subtitle: "المسلسلات الهندية المترجمة والمدبلجة",
    placeholder: "ابحث في المسلسلات الهندية...",
  },
  asian_series: {
    label: "آسيوية",
    subtitle: "الدراما الصينية واليابانية والآسيوية",
    placeholder: "ابحث في المسلسلات الآسيوية...",
  },
  dubbed_series: {
    label: "مدبلجة",
    subtitle: "مسلسلات أجنبية وعالمية مدبلجة",
    placeholder: "ابحث في المسلسلات المدبلجة...",
  },
  ramadan_archive: {
    label: "أرشيف رمضان",
    subtitle: "مسلسلات رمضان 2019 — 2025",
    placeholder: "ابحث في أرشيف رمضان...",
  },
};

function normalizeDramaParam(raw?: string): DramaTab {
  if (raw === "turkish" || raw === "turkish_series" || raw === "D-turkiye") return "turkish_series";
  if (raw === "arabic" || raw === "arabic_series" || raw === "D-arabic") return "arabic_series";
  if (raw === "ramadan" || raw === "ramadan_2026") return "ramadan_2026";
  if (raw === "indian" || raw === "indian_series") return "indian_series";
  if (raw === "asian" || raw === "asian_series") return "asian_series";
  if (raw === "dubbed" || raw === "dubbed_series") return "dubbed_series";
  if (raw === "ramadan_archive") return "ramadan_archive";
  return "kdrama";
}

function getInitialSeed(tab: DramaTab): { items: FilmSummary[]; totalPages: number } | null {
  const mem = getMemoryBrowsePage(tab, "الكل", "popularity", "", 1);
  if (mem && mem.items.length > 0) {
    return { items: mem.items, totalPages: mem.totalPages };
  }
  const homeSeed = getHomeSeedBrowseItems(tab);
  if (homeSeed.length > 0) {
    return { items: homeSeed, totalPages: 25 };
  }
  return null;
}

const DramaCard = React.memo(function DramaCard({
  item,
  cardW,
  posterH,
  colors,
  tvMode,
  hasTVPreferredFocus = false,
  onFocus,
}: {
  item: FilmSummary;
  cardW: number;
  posterH: number;
  colors: ThemePalette;
  tvMode: boolean;
  hasTVPreferredFocus?: boolean;
  onFocus?: () => void;
}) {
  const router = useRouter();
  const primaryPoster = toFastGridPosterUrl(item.posterUrl) || item.posterUrl || item.backdropUrl;

  return (
    <Pressable
      onPress={() =>
        router.push({
          pathname: "/film/[id]" as any,
          params: { id: String(item.id), type: item.tmdbType },
        })
      }
      focusable={tvMode}
      nativeFocusOnly
      hasTVPreferredFocus={hasTVPreferredFocus}
      onFocus={onFocus}
      style={({ pressed, focused }) => [
        {
          width: cardW,
          opacity: pressed ? 0.82 : 1,
        },
        tvMode && tvFocusStyle(focused),
      ]}
    >
      <View
        style={{
          width: cardW,
          height: posterH,
          borderRadius: 12,
          overflow: "hidden",
          backgroundColor: colors.surfaceElevated,
          borderWidth: 1,
          borderColor: colors.border,
        }}
      >
        <SafePosterImage
          uri={primaryPoster}
          fallbackUris={[item.posterUrl, item.backdropUrl].filter(Boolean) as string[]}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
        />
        {item.imdbRating ? (
          <View
            style={{
              position: "absolute",
              top: 6,
              left: 6,
              flexDirection: "row",
              alignItems: "center",
              gap: 3,
              paddingHorizontal: 6,
              paddingVertical: 2.5,
              borderRadius: 7,
              backgroundColor: "rgba(0, 0, 0, 0.74)",
            }}
            pointerEvents="none"
          >
            <Ionicons name="star" size={9.5} color="#FBBF24" />
            <Text
              style={{
                color: "#FFFFFF",
                fontSize: 10,
                fontFamily: "Cairo_700Bold",
                includeFontPadding: false,
              }}
            >
              {Number(item.imdbRating).toFixed(1)}
            </Text>
          </View>
        ) : null}
      </View>

      <Text
        numberOfLines={2}
        style={{
          marginTop: 5,
          color: colors.textPrimary,
          fontSize: 11.5,
          lineHeight: 16,
          fontFamily: "Cairo_700Bold",
          textAlign: "right",
          includeFontPadding: false,
        }}
      >
        {item.titleAr || item.titleEn}
      </Text>
      {item.year ? (
        <Text
          numberOfLines={1}
          style={{
            marginTop: 1,
            color: colors.textMuted,
            fontSize: 10,
            fontFamily: "Cairo_600SemiBold",
            textAlign: "right",
            includeFontPadding: false,
          }}
        >
          {item.year}
        </Text>
      ) : null}
    </Pressable>
  );
});

export default function DramaTabScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const phoneScale = usePhoneScale();
  const { width, height } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();

  const initialTab = useMemo(() => normalizeDramaParam(params.tab), [params.tab]);
  const initialSeed = useMemo(() => getInitialSeed(initialTab), [initialTab]);

  const [activeTab, setActiveTab] = useState<DramaTab>(initialTab);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [queries, setQueries] = useState<Record<DramaTab, string>>({
    kdrama: "",
    turkish_series: "",
    arabic_series: "",
    ramadan_2026: "",
    indian_series: "",
    asian_series: "",
    dubbed_series: "",
    ramadan_archive: "",
  });
  const [debouncedQ, setDebouncedQ] = useState<string>("");

  const [items, setItems] = useState<FilmSummary[]>(() => initialSeed?.items || []);
  const [page, setPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(() => initialSeed?.totalPages || 25);
  const [loading, setLoading] = useState<boolean>(() => !initialSeed);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);

  const listRef = useRef<FlatList<FilmSummary>>(null);
  const { preferredKey, ready: focusMemoryReady, rememberFocus } = useTvFocusMemory(`browse:drama:${activeTab}`);
  const userInteractedHeaderRef = useRef(false);
  const inputRef = useRef<TextInput>(null);
  const reqIdRef = useRef(0);

  useEffect(() => {
    if (params.tab) {
      setActiveTab(normalizeDramaParam(params.tab));
    }
  }, [params.tab]);

  const currentQuery = queries[activeTab] || "";
  const setCurrentQuery = useCallback(
    (val: string) => {
      setQueries((prev) => ({ ...prev, [activeTab]: val }));
    },
    [activeTab],
  );

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(currentQuery.trim());
    }, currentQuery.trim() ? 280 : 0);
    return () => clearTimeout(t);
  }, [currentQuery, activeTab]);

  const gridColumns = tvMode && width >= 700 ? 6 : 3;
  const gridWidth = Math.min(Math.max(width - 24, 280), tvMode ? 1100 : 900);
  const cardW = useMemo(
    () => Math.max(88, Math.floor((gridWidth - 10 * (gridColumns - 1)) / gridColumns)),
    [gridWidth, gridColumns],
  );
  const posterH = Math.round(cardW * 1.46);
  const rowStride = posterH + 56;

  // Hydrate cached pages for all 3 drama tabs on mount
  useEffect(() => {
    void Promise.all([
      loadDiskBrowsePage("kdrama"),
      loadDiskBrowsePage("turkish_series"),
      loadDiskBrowsePage("arabic_series"),
      loadDiskBrowsePage("ramadan_2026"),
    ]).then(([kDisk, tDisk, aDisk]) => {
      if (kDisk?.items?.length) prefetchAnimPosterBatch(kDisk.items, 12);
      if (tDisk?.items?.length) prefetchAnimPosterBatch(tDisk.items, 12);
      if (aDisk?.items?.length) prefetchAnimPosterBatch(aDisk.items, 12);
    });
  }, []);

  const loadPage = useCallback(
    async (
      targetPage: number,
      opts?: { replace?: boolean; isRefresh?: boolean; forceNetwork?: boolean },
    ) => {
      const myReqId = ++reqIdRef.current;
      const otherTabs = (["kdrama", "turkish_series", "arabic_series", "ramadan_2026"] as DramaTab[]).filter((t) => t !== activeTab);

      if (targetPage === 1 && !debouncedQ && !opts?.forceNetwork) {
        const memHit = getMemoryBrowsePage(activeTab, "الكل", "popularity", "", 1);
        if (memHit && memHit.items.length > 0) {
          setItems(memHit.items);
          setPage(memHit.page);
          setTotalPages(memHit.totalPages);
          setLoading(false);
          setRefreshing(false);
          prefetchAnimPosterBatch(memHit.items, 24);
          for (const ot of otherTabs) void prefetchBrowseCategoryPage(ot, "الكل", "popularity", "", 1);
          return;
        }
      }

      let hasVisibleData = false;
      if (targetPage === 1 && !debouncedQ && !opts?.forceNetwork) {
        const diskHit = await loadDiskBrowsePage(activeTab);
        if (myReqId !== reqIdRef.current) return;
        if (diskHit && diskHit.items.length > 0) {
          hasVisibleData = true;
          setItems(diskHit.items);
          setPage(1);
          setTotalPages(diskHit.totalPages);
          setLoading(false);
          prefetchAnimPosterBatch(diskHit.items, 24);
        } else {
          const homeSeed = getHomeSeedBrowseItems(activeTab);
          if (homeSeed.length > 0) {
            hasVisibleData = true;
            setItems(homeSeed);
            setPage(1);
            setTotalPages(25);
            setLoading(false);
            prefetchAnimPosterBatch(homeSeed, 16);
          }
        }
      }

      if (targetPage === 1) {
        if (opts?.isRefresh) setRefreshing(true);
        else if (!hasVisibleData) setLoading(true);
      } else {
        setLoadingMore(true);
      }

      try {
        const res = await fetchFilmBrowse({
          category: activeTab,
          sort: "popularity",
          q: debouncedQ || undefined,
          page: targetPage,
        });
        if (myReqId !== reqIdRef.current) return;

        const incoming = (res.results || []).map(normalizeAnimGridSummary);
        const nextTotalPages = res.totalPages || 1;
        setPage(res.page || targetPage);
        setTotalPages(nextTotalPages);

        if (targetPage === 1 || opts?.replace) {
          if (incoming.length > 0 || !hasVisibleData) {
            setItems(incoming);
          }
          if (incoming.length > 0 && !debouncedQ) {
            setMemoryBrowsePage(
              activeTab,
              "الكل",
              "popularity",
              "",
              1,
              incoming,
              nextTotalPages,
              res.totalResults || incoming.length,
            );
            prefetchAnimPosterBatch(incoming, 24);
          }
        } else {
          setItems((prev) => {
            const seen = new Set(prev.map((x) => `${x.tmdbType}:${x.id}`));
            const merged = [...prev];
            for (const it of incoming) {
              const k = `${it.tmdbType}:${it.id}`;
              if (!seen.has(k)) {
                seen.add(k);
                merged.push(it);
              }
            }
            return merged;
          });
          prefetchAnimPosterBatch(incoming, 18);
        }

        if (targetPage === 1 && !debouncedQ) {
          for (const ot of otherTabs) {
            void prefetchBrowseCategoryPage(ot, "الكل", "popularity", "", 1);
          }
        }
      } catch {
        if (myReqId === reqIdRef.current && targetPage === 1 && !hasVisibleData) {
          setItems([]);
        }
      } finally {
        if (myReqId === reqIdRef.current) {
          setLoading(false);
          setRefreshing(false);
          setLoadingMore(false);
        }
      }
    },
    [activeTab, debouncedQ],
  );

  useEffect(() => {
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
    void loadPage(1, { replace: true });
  }, [loadPage]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)" as any);
    }
  }, [router]);

  const handleToggleSearch = useCallback(() => {
    setSearchOpen((prev) => {
      const next = !prev;
      if (next) {
        setTimeout(() => inputRef.current?.focus(), 80);
      } else {
        setCurrentQuery("");
      }
      return next;
    });
  }, [setCurrentQuery]);

  const handleSwitchTab = useCallback(
    (nextTab: DramaTab) => {
      if (nextTab === activeTab) return;
      const seed = getInitialSeed(nextTab);
      if (seed && seed.items.length > 0) {
        setItems(seed.items);
        setPage(1);
        setTotalPages(seed.totalPages);
        setLoading(false);
        prefetchAnimPosterBatch(seed.items, 20);
      } else {
        setItems([]);
        setLoading(true);
      }
      setActiveTab(nextTab);
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
    },
    [activeTab],
  );

  const topPad = Platform.OS === "web" ? 16 : Math.max(insets.top, Platform.OS === "android" ? 28 : 44);
  const tabMeta = TAB_CONFIG[activeTab];
  const focusKeyOf = useCallback((item: FilmSummary) => `${item.tmdbType}-${item.id}`, []);
  const hasPreferredGridCard = Boolean(
    tvMode && !userInteractedHeaderRef.current && focusMemoryReady && preferredKey &&
    items.some((it) => focusKeyOf(it) === preferredKey),
  );
  const preferActiveSegment = Boolean(tvMode && !userInteractedHeaderRef.current && !hasPreferredGridCard);

  return (
    <View style={[styles.container, { backgroundColor: colors.background, paddingTop: topPad }]}>
      <View
        style={[
          styles.headerSurface,
          {
            backgroundColor: colors.surface,
            borderBottomColor: colors.border,
          },
        ]}
      >
        <View style={styles.headerRow}>
          <View style={styles.headerTitleGroup}>
            <Pressable
              onPress={handleBack}
              focusable={tvMode}
              nativeFocusOnly
              onFocus={() => { userInteractedHeaderRef.current = true; }}
              accessibilityRole="button"
              accessibilityLabel="رجوع"
              style={({ pressed, focused }) => [
                styles.iconBtn,
                {
                  backgroundColor: colors.input,
                  borderColor: colors.border,
                  opacity: pressed ? 0.78 : 1,
                },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons
                name="chevron-forward"
                size={Math.round(20 * phoneScale)}
                color={colors.textPrimary}
              />
            </Pressable>

            <View style={{ flex: 1, alignItems: "stretch", minWidth: 0 }}>
              <Text
                numberOfLines={1}
                style={{
                  color: colors.textPrimary,
                  fontSize: Math.round(17 * phoneScale),
                  fontFamily: "Cairo_800ExtraBold",
                  includeFontPadding: false,
                  textAlign: "right",
                }}
              >
                الدراما
              </Text>
              <Text
                numberOfLines={1}
                style={{
                  color: colors.textMuted,
                  fontSize: Math.round(11 * phoneScale),
                  fontFamily: "Cairo_600SemiBold",
                  includeFontPadding: false,
                  textAlign: "right",
                }}
              >
                {tabMeta.subtitle}
              </Text>
            </View>
          </View>

          <Pressable
            onPress={handleToggleSearch}
            focusable={tvMode}
            nativeFocusOnly
            onFocus={() => { userInteractedHeaderRef.current = true; }}
            accessibilityRole="button"
            accessibilityLabel={`بحث في ${tabMeta.label}`}
            style={({ pressed, focused }) => [
              styles.iconBtn,
              {
                backgroundColor: searchOpen ? colors.accentSurface : colors.input,
                borderColor: searchOpen ? colors.accentBorder : colors.border,
                opacity: pressed ? 0.78 : 1,
              },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons
              name={searchOpen ? "close" : "search"}
              size={Math.round(18 * phoneScale)}
              color={searchOpen ? colors.accent : colors.textPrimary}
            />
          </Pressable>
        </View>

        {/* ── 3-Way Segmented Switcher: K-drama | تركية | عربية ── */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[
            styles.segmentedBar,
            {
              backgroundColor: colors.input,
              borderColor: colors.border,
            },
          ]}
        >
          {TAB_ORDER.map((tabKey) => {
            const cfg = TAB_CONFIG[tabKey];
            const isActive = activeTab === tabKey;
            return (
              <Pressable
                key={tabKey}
                onPress={() => handleSwitchTab(tabKey)}
                focusable={tvMode}
                nativeFocusOnly
                hasTVPreferredFocus={preferActiveSegment && isActive}
                onFocus={() => { userInteractedHeaderRef.current = true; }}
                style={({ pressed, focused }) => [
                  styles.segmentBtn,
                  isActive && { backgroundColor: colors.primary },
                  { opacity: pressed ? 0.85 : 1 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    color: isActive ? "#FFFFFF" : colors.textSecondary,
                    fontSize: Math.round(12 * phoneScale),
                    fontFamily: "Cairo_700Bold",
                    includeFontPadding: false,
                    textAlign: "center",
                  }}
                >
                  {cfg.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
        {searchOpen && (
          <View
            style={[
              styles.searchBox,
              {
                backgroundColor: colors.input,
                borderColor: colors.accentBorder,
              },
            ]}
          >
            <Ionicons name="search" size={16} color={colors.accent} />
            <TextInput
              ref={inputRef}
              value={currentQuery}
              onChangeText={setCurrentQuery}
              placeholder={tabMeta.placeholder}
              placeholderTextColor={colors.textMuted}
              returnKeyType="search"
              style={{
                flex: 1,
                color: colors.textPrimary,
                fontSize: 13.5,
                fontFamily: "Cairo_600SemiBold",
                textAlign: "right",
                paddingVertical: Platform.OS === "ios" ? 8 : 6,
                includeFontPadding: false,
              }}
            />
            {currentQuery.length > 0 ? (
              <Pressable onPress={() => setCurrentQuery("")} hitSlop={8}>
                <Ionicons name="close-circle" size={18} color={colors.textMuted} />
              </Pressable>
            ) : null}
          </View>
        )}
      </View>

      {loading && items.length === 0 ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={colors.accent} />
          <Text
            style={{
              color: colors.textMuted,
              fontFamily: "Cairo_600SemiBold",
              fontSize: 13,
              marginTop: 10,
            }}
          >
            جاري تحميل {tabMeta.label}...
          </Text>
        </View>
      ) : items.length === 0 ? (
        <View style={styles.centerBox}>
          <Ionicons name="film-outline" size={42} color={colors.textMuted} />
          <Text
            style={{
              color: colors.textPrimary,
              fontFamily: "Cairo_700Bold",
              fontSize: 15,
              marginTop: 10,
            }}
          >
            {debouncedQ ? `لا توجد نتائج لـ "${debouncedQ}"` : "لا توجد أعمال متاحة حالياً"}
          </Text>
        </View>
      ) : (
        <FlatList
          ref={listRef}
          key={`drama-grid-${gridColumns}-${activeTab}`}
          data={items}
          numColumns={gridColumns}
          keyExtractor={(item, idx) => `${activeTab}-${item.tmdbType}-${item.id}-${idx}`}
          removeClippedSubviews={false}
          onScroll={(e) => reportChromeScroll(e.nativeEvent.contentOffset.y, tvMode)}
          scrollEventThrottle={32}
          initialNumToRender={tvMode ? 12 : 15}
          maxToRenderPerBatch={tvMode ? 6 : 15}
          updateCellsBatchingPeriod={40}
          windowSize={tvMode ? 5 : 9}
          getItemLayout={(_, index) => ({
            length: rowStride,
            offset: rowStride * index,
            index,
          })}
          contentContainerStyle={{
            paddingHorizontal: 12,
            paddingTop: 12,
            paddingBottom: Math.max(insets.bottom + 84, 100),
          }}
          columnWrapperStyle={{
            flexDirection: ROW_RTL,
            gap: 10,
            marginBottom: 14,
            justifyContent: "flex-start",
          }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadPage(1, { replace: true, isRefresh: true, forceNetwork: true })}
              tintColor={colors.accent}
              colors={[colors.accent]}
            />
          }
          onEndReachedThreshold={0.6}
          onEndReached={() => {
            if (!loadingMore && !loading && !debouncedQ && page < totalPages) {
              void loadPage(page + 1);
            }
          }}
          ListFooterComponent={
            loadingMore ? (
              <View style={{ paddingVertical: 18, alignItems: "center" }}>
                <ActivityIndicator size="small" color={colors.accent} />
              </View>
            ) : null
          }
          renderItem={({ item }) => (
            <DramaCard
              item={item}
              cardW={cardW}
              posterH={posterH}
              colors={colors}
              tvMode={tvMode}
              hasTVPreferredFocus={hasPreferredGridCard && preferredKey === focusKeyOf(item)}
              onFocus={tvMode ? () => { userInteractedHeaderRef.current = false; rememberFocus(focusKeyOf(item)); } : undefined}
            />
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerSurface: {
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 10,
    borderBottomWidth: 1,
    gap: 10,
  },
  headerRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  headerTitleGroup: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
    minWidth: 0,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  segmentedBar: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    padding: 3,
    borderRadius: 12,
    borderWidth: 1,
    gap: 4,
  },
  segmentBtn: {
    paddingVertical: 8,
    paddingHorizontal: 13,
    minWidth: 74,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  searchBox: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  centerBox: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
  },
});
