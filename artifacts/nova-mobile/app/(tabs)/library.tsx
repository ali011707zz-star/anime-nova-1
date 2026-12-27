import { Ionicons } from "@expo/vector-icons";
import { Image } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Alert, FlatList, Platform, ScrollView,
  StyleSheet, Text, View, TextInput, useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useColors } from "@/hooks/useColors";
import { FavoriteAnime, historyRoute, resolveFavoriteRouteTarget, useApp } from "@/context/AppContext";
import { latestHistoryByWork } from "@/utils/watchHistoryLogic.mjs";
import { tvFocusStyle, TvPressable as Pressable, useTvGridFocus, useTvMetrics } from "@/utils/tv";
import { getPosterResizeMethod, upgradePosterUrl } from "@/utils/posterQualityLogic.mjs";
import { getGridColumnCount, getRailCardWidth } from "@/components/AnimeCard";
import { getKnownArabicAnimeTitle } from "@/utils/arabicAnimeTitles";
import { WatchlistStatusModal } from "@/components/WatchlistStatusModal";
import { CustomListsTabPanel } from "@/components/CustomListsTabPanel";
import { clearMyMangaReads, deleteMyMangaRead, fetchMyMangaReads, type ServerMangaReadEntry } from "@/utils/achievements";
import { resetChromeVisibility } from "@/utils/chromeScrollVisibility";
import {
  WATCHLIST_STATUSES,
  WatchlistFilter,
  WatchlistStatus,
  countByWatchlistStatus,
  filterByWatchlistStatus,
  getWatchlistStatusMeta,
  resolveWatchlistStatus,
} from "@/utils/watchlistStatus";

interface FavChar {
  id: number;
  name: string;
  image?: string;
  animeId?: number;
  animeTitle?: string;
}

function LibraryImage({
  uri,
  fallbackId,
  style,
}: {
  uri?: string;
  fallbackId?: number;
  style: any;
}) {
  const { tv: tvMode } = useTvMetrics();
  const candidates = React.useMemo(() => {
    const upgraded = uri ? upgradePosterUrl(uri, { tvMode }) : "";
    const values = [upgraded, uri, fallbackId ? `https://img.anili.st/media/${fallbackId}` : ""];
    return [...new Set(values.filter(Boolean))] as string[];
  }, [uri, fallbackId, tvMode]);
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [candidates.join("|")]);

  return candidates.length ? (
    <Image
      key={candidates[index] || "library-placeholder"}
      source={{ uri: candidates[index] }}
      style={style}
      resizeMode="cover"
      resizeMethod={getPosterResizeMethod(tvMode)}
      onError={() => setIndex(current => Math.min(current + 1, candidates.length - 1))}
    />
  ) : (
    <View style={[style, { backgroundColor: "#1C1C22" }]} />
  );
}

const TABS = [
  { label: "متابعة",    icon: "play-circle-outline" as const, activeIcon: "play-circle" as const },
  { label: "السجل",     icon: "time-outline" as const,        activeIcon: "time" as const },
  { label: "المحفوظة",  icon: "bookmark-outline" as const,    activeIcon: "bookmark" as const },
  { label: "الشخصيات",  icon: "people-outline" as const,      activeIcon: "people" as const },
  { label: "قوائمي",    icon: "folder-outline" as const,      activeIcon: "folder" as const },
];
const LIBRARY_YEARS = ["", "2026", "2025", "2024", "2023", "2022", "2021", "2020"];

export default function LibraryScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width, height, tv: tvMode } = useTvMetrics();
  const topPad = Platform.OS === "web" ? 0 : Math.max(insets.top, 0);
  const visibleTabs = TABS;
  const router = useRouter();
  const { watchHistory, favorites, customLists, posterSize, removeFromHistory, setFavoriteStatus, removeFavorite, updateFavorite, syncAccountNow } = useApp();
  const gridColumns = getGridColumnCount(width, height, tvMode ? "normal" : posterSize);
  const favoritesGridFocus = useTvGridFocus(tvMode);
  const charactersGridFocus = useTvGridFocus(tvMode);
  const tvPosterWidth = getRailCardWidth(width, gridColumns, 8);
  const gridWidth = tvMode && width >= 700
    ? tvPosterWidth * gridColumns + 8 * (gridColumns - 1) + 32
    : Math.min(Math.max(width - 24, 0), 900);
  const tvSearchWidth = Math.min(Math.max(Math.round(width * 0.22), 175), 250);
  const [mangaReads, setMangaReads] = useState<ServerMangaReadEntry[]>([]);
  const [mangaReadsExpanded, setMangaReadsExpanded] = useState(false);
  const [mangaReadsBusy, setMangaReadsBusy] = useState(false);

  const loadMangaReads = useCallback(async () => {
    if (tvMode) return;
    const res = await fetchMyMangaReads();
    if (res.ok) setMangaReads(res.chapters);
    else if (!res.loggedIn) setMangaReads([]);
  }, [tvMode]);

  useFocusEffect(useCallback(() => {
    resetChromeVisibility();
    void syncAccountNow(true);
    void loadMangaReads();
  }, [syncAccountNow, loadMangaReads]));
  const openingFavRef = React.useRef(false);
  const openFavoriteItem = useCallback(async (item: FavoriteAnime) => {
    if (openingFavRef.current) return;
    openingFavRef.current = true;
    try {
      const target = await resolveFavoriteRouteTarget(item, watchHistory);
      if (target.upgraded) {
        void updateFavorite(target.upgraded);
      }
      router.push({ pathname: target.pathname as any, params: target.params });
    } finally {
      setTimeout(() => { openingFavRef.current = false; }, 250);
    }
  }, [router, updateFavorite, watchHistory]);

  const [activeTab, setActiveTab] = useState(0);
  const [search, setSearch] = useState("");
  const [year, setYear] = useState("");
  const [genre, setGenre] = useState("");
  const [statusFilter, setStatusFilter] = useState<WatchlistFilter>("all");
  const [editingFav, setEditingFav] = useState<FavoriteAnime | null>(null);
  const [favChars, setFavChars] = useState<FavChar[]>([]);
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem("fav-characters").then(raw => {
      if (cancelled || !raw) return;
      try { setFavChars(JSON.parse(raw)); } catch {}
    });
    return () => { cancelled = true; };
  }, []);

  const refreshChars = useCallback(() => {
    AsyncStorage.getItem("fav-characters").then(raw => {
      if (!raw) { setFavChars([]); return; }
      try { setFavChars(JSON.parse(raw)); } catch {}
    });
  }, []);

  /* ── History items with progress (متابعة) ── */
  const continueItems = useMemo(() => {
    const sq = search.toLowerCase();
    const animeItems = latestHistoryByWork(watchHistory, 100)
      .filter(h => (h.position ?? 0) > 0)
      .map(h => {
        const isAnimeKind = h.contentKind === "anime" || !h.contentKind;
        const en = h.english || h.title;
        const ar = h.titleAr || (isAnimeKind ? getKnownArabicAnimeTitle(h.animeId, h.english, h.title) : null);
        return {
        key: `${h.contentKind || "anime"}-${h.contentKey || h.animeId}-${h.season || 1}-${h.ep}`,
        kind: isAnimeKind ? "anime" : "dubbed",
        title: ar || en,
        englishTitle: ar && en && ar !== en ? en : "",
        subtitle: `حلقة ${h.ep}`,
        thumbnail: h.thumbnail,
        date: h.updatedAt,
        position: h.position,
        duration: h.duration,
        onPress: () => router.push(historyRoute(h) as any),
        onDelete: () => removeFromHistory(h.animeId),
      };
      });
    const all = animeItems.sort((a, b) => (b.date as number) - (a.date as number));
    return sq ? all.filter(i => (i.title + " " + (i.englishTitle || "")).toLowerCase().includes(sq)) : all;
  }, [watchHistory, search, router, removeFromHistory]);

  /* ── All history (السجل) ── */
  const historyItems = useMemo(() => {
    const sq = search.toLowerCase();
    const animeItems = watchHistory.map(h => {
      const isAnimeKind = h.contentKind === "anime" || !h.contentKind;
      const en = h.english || h.title;
      const ar = h.titleAr || (isAnimeKind ? getKnownArabicAnimeTitle(h.animeId, h.english, h.title) : null);
      return {
        key: `${h.contentKind || "anime"}-${h.contentKey || h.animeId}-${h.season || 1}-${h.ep}`,
        kind: isAnimeKind ? "anime" : "dubbed",
        title: ar || en,
        englishTitle: ar && en && ar !== en ? en : "",
        subtitle: `حلقة ${h.ep}`,
        thumbnail: h.thumbnail,
        date: h.updatedAt,
        position: h.position,
        duration: h.duration,
        onPress: () => router.push(historyRoute(h) as any),
        onDelete: () => removeFromHistory(h.animeId),
      };
    });
    const all = animeItems.sort((a, b) => (b.date as number) - (a.date as number));
    return sq ? all.filter(i => (i.title + " " + (i.englishTitle || "")).toLowerCase().includes(sq)) : all;
  }, [watchHistory, search, router, removeFromHistory]);

  /* ── Filtered favorites (المحفوظة — بدون المانجا في وضع التلفاز) ── */
  const baseFavs = useMemo(() => {
    const sq = search.toLowerCase();
    return favorites.filter(f => {
      if (tvMode && f.mangaId) return false;
      const ar = f.titleAr || (!f.mangaId ? getKnownArabicAnimeTitle(f.id, f.english, f.title) : null);
      const matchesSearch = !sq || [ar, f.english, f.title].some(v => (v || "").toLowerCase().includes(sq));
      const matchesYear = tvMode || !year || String(f.startYear || new Date(f.addedAt).getFullYear()) === year;
      const matchesGenre = tvMode || !genre || (f.genres || []).includes(genre);
      return matchesSearch && matchesYear && matchesGenre;
    });
  }, [favorites, search, year, genre, tvMode]);

  const statusCounts = useMemo(() => countByWatchlistStatus(baseFavs), [baseFavs]);
  const filteredFavs = useMemo(
    () => filterByWatchlistStatus(baseFavs, statusFilter),
    [baseFavs, statusFilter],
  );

  /* ── Filtered characters (الشخصيات) ── */
  const filteredChars = useMemo(() => {
    const sq = search.toLowerCase();
    return sq ? favChars.filter(c => c.name.toLowerCase().includes(sq)) : favChars;
  }, [favChars, search]);

  const counts = [continueItems.length, historyItems.length, filteredFavs.length, filteredChars.length, customLists.length];

  /* ── Remove character ── */
  const removeChar = useCallback(async (id: number) => {
    const raw = await AsyncStorage.getItem("fav-characters");
    let arr: FavChar[] = [];
    if (raw) {
      try { arr = JSON.parse(raw) as FavChar[]; } catch { arr = []; }
    }
    const updated = arr.filter(c => c.id !== id);
    await AsyncStorage.setItem("fav-characters", JSON.stringify(updated));
    setFavChars(updated);
  }, []);

  /* ── Refresh chars when tab activated ── */
  const handleTabPress = useCallback((i: number) => {
    setActiveTab(i);
    if (i === 3) refreshChars();
  }, [refreshChars]);

  /* ── Common history row renderer ── */
  const renderHistoryItem = useCallback(({ item }: { item: typeof historyItems[0] }) => (
    <Pressable
      onPress={item.onPress}
      focusable={tvMode}
      style={({ focused }) => [
        s.historyItem,
        { backgroundColor: colors.card, borderColor: colors.border },
        tvMode && tvFocusStyle(focused),
      ]}
    >
      <View style={[
        s.kindBadge,
        { backgroundColor: item.kind === "anime" ? "rgba(139,92,246,0.18)" : "rgba(59,130,246,0.18)" }
      ]}>
        <Ionicons
          name={item.kind === "anime" ? "tv" : "film"}
          size={9}
          color={colors.textSecondary}
        />
      </View>
      <View style={s.historyImgWrap}>
        <LibraryImage uri={item.thumbnail} fallbackId={item.kind === "anime" ? Number(item.key.split("-")[1]) : undefined} style={[s.historyImg, { backgroundColor: "#1C1C22" }]} />
        <LinearGradient colors={["transparent", "rgba(0,0,0,0.55)"]} style={StyleSheet.absoluteFill} />
        <View style={s.playOverlay}>
          <Ionicons name="play" size={17} color="#fff" />
        </View>
        {item.position != null && item.duration != null && item.duration > 0 && (
          <View style={s.progressBar}>
            <View style={[s.progressFill, {
              width: `${Math.min((item.position! / item.duration!) * 100, 100)}%`,
              backgroundColor: colors.primary,
            }]} />
          </View>
        )}
      </View>
      <View style={s.historyInfo}>
        <Text style={[s.historyTitle, { color: colors.text }]} numberOfLines={2}>{item.title}</Text>
        {item.englishTitle ? (
          <Text style={{ fontSize: 10, fontFamily: "Cairo_400Regular", color: colors.mutedForeground, textAlign: "right", writingDirection: "ltr" }} numberOfLines={1}>
            {item.englishTitle}
          </Text>
        ) : null}
        <Text style={[s.historyEp, { color: colors.primary }]}>{item.subtitle}</Text>
        <Text style={[s.historyDate, { color: colors.mutedForeground }]}>
          {new Date(item.date).toLocaleDateString("ar-SA")}
        </Text>
      </View>
      {item.onDelete && (
        <Pressable onPress={item.onDelete} hitSlop={8} focusable={tvMode}
          style={({ focused }) => [s.deleteBtn, tvMode && tvFocusStyle(focused)]}>
          <Ionicons name="trash-outline" size={17} color={colors.mutedForeground} />
        </Pressable>
      )}
    </Pressable>
  ), [colors, tvMode]);

  const emptyIcon = ["play-circle-outline", "time-outline", "bookmark-outline", "people-outline"] as const;
  const emptyTitle = ["لا توجد مشاهدات قيد المتابعة", "السجل فارغ", "لا توجد مفضلات", "لا توجد شخصيات محفوظة"];
  const emptyDesc = [
    "شاهد أنمي وسيظهر هنا عند التقدم في المشاهدة",
    "ابدأ المشاهدة وسيُسجَّل هنا تاريخك",
    "اضغط على ❤️ في صفحة أي أنمي لحفظه",
    "اضغط لفترة على أي شخصية في صفحة الأنمي لحفظها",
  ];

  return (
    <View style={[s.container, { backgroundColor: colors.background }]}>

      {tvMode ? (
        /* ── TV Compact Merged Top Bar (Title + Tabs + Compact Search in 1 row) ── */
        <View style={[s.tvTopBar, { paddingTop: topPad + 6, borderBottomColor: colors.border }]}>
          <View style={s.tvTitleGroup}>
            <Text style={[s.tvTitle, { color: colors.text }]} numberOfLines={1}>قائمتي</Text>
            {counts[activeTab] > 0 && (
              <View style={[s.countBadge, { backgroundColor: colors.primary + "22" }]}>
                <Text style={[s.countText, { color: colors.primary }]}>{counts[activeTab]}</Text>
              </View>
            )}
          </View>

          <ScrollView
            horizontal
            focusable={false}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.tvTabsRow}
            style={s.tvTabsScroll}
          >
            {visibleTabs.map((tab, i) => {
              const active = activeTab === i;
              return (
                <Pressable
                  key={tab.label}
                  onPress={() => handleTabPress(i)}
                  focusable={tvMode}
                  hasTVPreferredFocus={tvMode && i === activeTab}
                  style={({ focused }) => [
                    s.tabBtn,
                    s.tvTabBtn,
                    { backgroundColor: active ? colors.button : colors.card, borderColor: active ? colors.button : colors.border },
                    tvFocusStyle(focused),
                  ]}
                >
                  <Ionicons
                    name={active ? tab.activeIcon : tab.icon}
                    size={14}
                    color={active ? colors.buttonText : colors.textSecondary}
                  />
                  <Text style={[s.tabText, s.tvTabText, { color: active ? colors.buttonText : colors.textSecondary }]}>
                    {tab.label}
                  </Text>
                  {counts[i] > 0 && (
                    <View style={[s.tabBadge, { backgroundColor: active ? "rgba(11,12,16,0.16)" : "rgba(255,255,255,0.10)" }]}>
                      <Text style={[s.tabBadgeText, s.tvBadgeText, { color: active ? colors.buttonText : colors.textPrimary }]}>{counts[i]}</Text>
                    </View>
                  )}
                </Pressable>
              );
            })}
          </ScrollView>

          <View style={[s.tvCompactSearchWrap, { width: tvSearchWidth, backgroundColor: colors.card, borderColor: colors.border }]}>
            <Ionicons name="search-outline" size={14} color={colors.mutedForeground} />
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="ابحث في قائمتك..."
              placeholderTextColor={colors.mutedForeground}
              style={[s.searchInput, s.tvSearchInput, { color: colors.text }]}
            />
            {search.length > 0 && (
              <Pressable onPress={() => setSearch("")} hitSlop={8} focusable={tvMode}
                style={({ focused }) => [tvFocusStyle(focused)]}>
                <Ionicons name="close-circle" size={15} color={colors.mutedForeground} />
              </Pressable>
            )}
          </View>
        </View>
      ) : (
        <>
          {/* ── Header ── */}
          <View style={[s.header, { paddingTop: topPad + 14 }]}>
            <Text style={[s.title, { color: colors.text }]}>قائمتي</Text>
            {counts[activeTab] > 0 && (
              <View style={[s.countBadge, { backgroundColor: colors.primary + "20" }]}>
                <Text style={[s.countText, { color: colors.primary }]}>{counts[activeTab]}</Text>
              </View>
            )}
          </View>

          {/* ── Tabs ── */}
          <ScrollView
            horizontal
            focusable={false}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.tabsRow}
            style={s.tabsScroll}
          >
            {visibleTabs.map((tab, i) => {
              const active = activeTab === i;
              return (
                <Pressable
                  key={tab.label}
                  onPress={() => handleTabPress(i)}
                  focusable={false}
                  style={() => [
                    s.tabBtn,
                    { backgroundColor: active ? colors.button : colors.card, borderColor: active ? colors.button : colors.border },
                  ]}
                >
                  <Ionicons
                    name={active ? tab.activeIcon : tab.icon}
                    size={14}
                    color={active ? colors.buttonText : colors.textSecondary}
                  />
                  <Text style={[s.tabText, { color: active ? colors.buttonText : colors.textSecondary }]}>
                    {tab.label}
                  </Text>
                  {counts[i] > 0 && (
                    <View style={[s.tabBadge, { backgroundColor: active ? "rgba(11,12,16,0.16)" : "rgba(255,255,255,0.10)" }]}>
                      <Text style={[s.tabBadgeText, { color: active ? colors.buttonText : colors.textPrimary }]}>{counts[i]}</Text>
                    </View>
                  )}
                </Pressable>
              );
            })}
          </ScrollView>

          {/* ── Search ── */}
          <View style={[s.searchWrap, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Ionicons name="search-outline" size={16} color={colors.mutedForeground} />
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="ابحث في قائمتك..."
              placeholderTextColor={colors.mutedForeground}
              style={[s.searchInput, { color: colors.text }]}
            />
            {search.length > 0 && (
              <Pressable onPress={() => setSearch("")} hitSlop={8} focusable={false}>
                <Ionicons name="close-circle" size={16} color={colors.mutedForeground} />
              </Pressable>
            )}
          </View>
        </>
      )}

      {activeTab === 2 && (
        <View style={[s.libraryFilters, tvMode && s.tvLibraryFilters]}>
          <ScrollView horizontal focusable={false} showsHorizontalScrollIndicator={false} contentContainerStyle={[s.filterChips, tvMode && s.tvFilterChips]}>
            <Pressable
              onPress={() => setStatusFilter("all")}
              focusable={tvMode}
              style={({ focused }) => [
                s.filterChip,
                s.statusChip,
                tvMode && s.tvFilterChip,
                statusFilter === "all" && { backgroundColor: colors.primary + "28", borderColor: colors.primary },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Text style={[
                s.filterChipText,
                tvMode && s.tvFilterChipText,
                { color: statusFilter === "all" ? colors.primary : colors.textSecondary },
              ]}>
                الكل ({statusCounts.all})
              </Text>
            </Pressable>
            {WATCHLIST_STATUSES.map(st => {
              const active = statusFilter === st.id;
              return (
                <Pressable
                  key={st.id}
                  onPress={() => setStatusFilter(st.id)}
                  focusable={tvMode}
                  style={({ focused }) => [
                    s.filterChip,
                    s.statusChip,
                    tvMode && s.tvFilterChip,
                    active && { backgroundColor: st.bg, borderColor: st.border },
                    tvMode && tvFocusStyle(focused),
                  ]}
                >
                  <Ionicons name={active ? st.activeIcon : st.icon} size={tvMode ? 13 : 12} color={active ? st.color : colors.textSecondary} />
                  <Text style={[
                    s.filterChipText,
                    tvMode && s.tvFilterChipText,
                    { color: active ? st.color : colors.textSecondary },
                  ]}>
                    {st.label} ({statusCounts[st.id]})
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
          {!tvMode && (
            <View style={{ gap: 6 }}>
              <View style={s.advancedFilterToggleRow}>
                <Pressable
                  onPress={() => setShowAdvancedFilters(v => !v)}
                  style={[
                    s.advancedFilterBtn,
                    {
                      backgroundColor: (showAdvancedFilters || Boolean(year) || Boolean(genre)) ? "rgba(255,255,255,0.12)" : colors.card,
                      borderColor: (showAdvancedFilters || Boolean(year) || Boolean(genre)) ? "rgba(255,255,255,0.28)" : colors.border,
                    },
                  ]}
                >
                  <Ionicons name="options-outline" size={14} color={colors.textPrimary} />
                  <Text style={[s.advancedFilterBtnText, { color: colors.textPrimary }]}>
                    تصفية بالسنة والتصنيف{year || genre ? ` (${[year, genre].filter(Boolean).join(" · ")})` : ""}
                  </Text>
                  <Ionicons name={showAdvancedFilters ? "chevron-up" : "chevron-down"} size={13} color={colors.textSecondary} />
                </Pressable>
                {(year || genre) ? (
                  <Pressable onPress={() => { setYear(""); setGenre(""); }} style={[s.clearFilterBtn, { borderColor: colors.border, backgroundColor: colors.card }]}>
                    <Text style={[s.clearFilterBtnText, { color: colors.textSecondary }]}>مسح</Text>
                  </Pressable>
                ) : null}
              </View>
              {showAdvancedFilters ? (
                <>
                  <ScrollView horizontal focusable={false} showsHorizontalScrollIndicator={false} contentContainerStyle={s.filterChips}>
                    {LIBRARY_YEARS.map(y => (
                      <Pressable key={y || "all-years"} onPress={() => setYear(y)} focusable={false}
                        style={() => [
                          s.filterChip,
                          {
                            backgroundColor: year === y ? colors.button : colors.card,
                            borderColor: year === y ? colors.button : colors.border,
                          },
                        ]}>
                        <Text style={[
                          s.filterChipText,
                          { color: year === y ? colors.buttonText : colors.textSecondary },
                        ]}>{y || "كل الأعوام"}</Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                  <ScrollView horizontal focusable={false} showsHorizontalScrollIndicator={false} contentContainerStyle={s.filterChips}>
                    {["", "Action", "Adventure", "Comedy", "Drama", "Fantasy", "Romance", "Mystery", "Sports"].map(g => (
                      <Pressable key={g || "all-genres"} onPress={() => setGenre(g)} focusable={false}
                        style={() => [
                          s.filterChip,
                          {
                            backgroundColor: genre === g ? colors.button : colors.card,
                            borderColor: genre === g ? colors.button : colors.border,
                          },
                        ]}>
                        <Text style={[
                          s.filterChipText,
                          { color: genre === g ? colors.buttonText : colors.textSecondary },
                        ]}>{g || "كل التصنيفات"}</Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                </>
              ) : null}
            </View>
          )}
        </View>
      )}

      {/* ── Tab 0: متابعة ── */}
      {activeTab === 0 && (
        continueItems.length === 0 ? (
          <EmptyState icon={emptyIcon[0]} title={emptyTitle[0]} desc={emptyDesc[0]} onBrowse={() => router.push("/")} colors={colors} />
        ) : (
          <FlatList
            data={continueItems}
            removeClippedSubviews={false}
            keyExtractor={i => i.key}
            renderItem={renderHistoryItem}
            contentContainerStyle={[s.list, { paddingBottom: insets.bottom + 100 }]}
            showsVerticalScrollIndicator={false}
          />
        )
      )}

      {/* ── Tab 1: السجل ── */}
      {activeTab === 1 && (() => {
        const handleDeleteOneMangaRead = (entryKey: string) => {
          if (mangaReadsBusy) return;
          setMangaReadsBusy(true);
          void deleteMyMangaRead(entryKey).then((r) => {
            if (r.ok) {
              setMangaReads((prev) => prev.filter((item) => item.key !== entryKey));
            } else {
              Alert.alert("تعذر الحذف", "حاول مرة أخرى بعد قليل.");
            }
          }).finally(() => setMangaReadsBusy(false));
        };
        const handleClearAllMangaReads = () => {
          if (mangaReadsBusy || mangaReads.length === 0) return;
          Alert.alert(
            "مسح سجل المانجا",
            `سيتم حذف ${mangaReads.length} فصل مانجا من حسابك وهذا الجهاز. هل تريد المتابعة؟`,
            [
              { text: "إلغاء", style: "cancel" },
              {
                text: "مسح الكل",
                style: "destructive",
                onPress: () => {
                  setMangaReadsBusy(true);
                  void clearMyMangaReads().then((ok) => {
                    if (ok) {
                      setMangaReads([]);
                      setMangaReadsExpanded(false);
                    } else {
                      Alert.alert("تعذر المسح", "تأكد من اتصالك بالإنترنت وحاول مجدداً.");
                    }
                  }).finally(() => setMangaReadsBusy(false));
                },
              },
            ],
          );
        };
        const formatMangaLabel = (entry: ServerMangaReadEntry) => {
          const work = (entry.mangaId || "").replace(/^[^:]+:/, "").replace(/[-_]+/g, " ").trim();
          const ch = (entry.chapterKey || "").replace(/^[^:]+:/, "").trim();
          return { work: work || "مانجا", ch: ch || "فصل" };
        };
        const mangaHeaderCard = !tvMode && mangaReads.length > 0 ? (
          <View style={[s.mangaHistCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={s.mangaHistTop}>
              <Pressable
                onPress={() => setMangaReadsExpanded((v) => !v)}
                style={s.mangaHistTitleBtn}
              >
                <Ionicons name="book-outline" size={16} color={colors.primary} />
                <Text style={[s.mangaHistTitle, { color: colors.text }]} numberOfLines={1}>
                  سجل المانجا ({mangaReads.length} فصل)
                </Text>
                <Ionicons name={mangaReadsExpanded ? "chevron-up" : "chevron-down"} size={16} color={colors.mutedForeground} />
              </Pressable>
              <Pressable
                disabled={mangaReadsBusy}
                onPress={handleClearAllMangaReads}
                style={[s.mangaHistClearBtn, mangaReadsBusy && { opacity: 0.5 }]}
              >
                <Ionicons name="trash-outline" size={13} color="#f87171" />
                <Text style={s.mangaHistClearText}>مسح سجل المانجا</Text>
              </Pressable>
            </View>
            {mangaReadsExpanded && (
              <View style={[s.mangaHistList, { borderTopColor: colors.border }]}>
                {mangaReads.slice(0, 60).map((entry) => {
                  const info = formatMangaLabel(entry);
                  const dt = entry.readAt > 0
                    ? new Date(entry.readAt).toLocaleDateString("ar", { month: "short", day: "numeric" })
                    : "";
                  return (
                    <View key={entry.key} style={[s.mangaHistRow, { borderBottomColor: colors.border }]}>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={[s.mangaHistWork, { color: colors.text }]} numberOfLines={1}>{info.work}</Text>
                        <Text style={[s.mangaHistMeta, { color: colors.mutedForeground }]} numberOfLines={1}>
                          فصل: {info.ch}{dt ? ` · ${dt}` : ""}
                        </Text>
                      </View>
                      <Pressable
                        disabled={mangaReadsBusy}
                        onPress={() => handleDeleteOneMangaRead(entry.key)}
                        hitSlop={8}
                        style={s.mangaHistDelBtn}
                      >
                        <Ionicons name="trash-outline" size={15} color="#f87171" />
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        ) : null;

        if (historyItems.length === 0) {
          return mangaHeaderCard ? (
            <ScrollView contentContainerStyle={[s.list, { paddingBottom: insets.bottom + 100 }]} showsVerticalScrollIndicator={false}>
              {mangaHeaderCard}
              <EmptyState icon={emptyIcon[1]} title={emptyTitle[1]} desc={emptyDesc[1]} onBrowse={() => router.push("/")} colors={colors} />
            </ScrollView>
          ) : (
            <EmptyState icon={emptyIcon[1]} title={emptyTitle[1]} desc={emptyDesc[1]} onBrowse={() => router.push("/")} colors={colors} />
          );
        }
        return (
          <FlatList
            data={historyItems}
            removeClippedSubviews={false}
            keyExtractor={i => i.key}
            renderItem={renderHistoryItem}
            ListHeaderComponent={mangaHeaderCard}
            contentContainerStyle={[s.list, { paddingBottom: insets.bottom + 100 }]}
            showsVerticalScrollIndicator={false}
          />
        );
      })()}

      {/* ── Tab 2: المحفوظة ── */}
      {activeTab === 2 && (
        filteredFavs.length === 0 ? (
          <EmptyState icon={emptyIcon[2]} title={emptyTitle[2]} desc={emptyDesc[2]} onBrowse={() => router.push("/")} colors={colors} />
        ) : (
          <FlatList
            data={filteredFavs}
            removeClippedSubviews={false}
            style={{ width: gridWidth, alignSelf: "center" }}
            keyExtractor={f => f.id.toString()}
            key={`favorites-grid-${gridColumns}`}
            numColumns={gridColumns}
            columnWrapperStyle={{ gap: 8 }}
            contentContainerStyle={[s.favGrid, { paddingBottom: insets.bottom + 100 }]}
            showsVerticalScrollIndicator={false}
            renderItem={({ item, index }) => (
              <Pressable
                {...favoritesGridFocus.getProps(index, filteredFavs.length, gridColumns)}
                onPress={() => void openFavoriteItem(item)}
                focusable={tvMode}
                style={({ focused }) => [s.favCard, tvMode && s.tvFavCard, tvMode && width >= 700 && { flex: 0, width: tvPosterWidth }, tvMode && tvFocusStyle(focused)]}
              >
                <LibraryImage
                  uri={item.thumbnail}
                  fallbackId={(!item.mangaId && (!item.contentKind || item.contentKind === "anime") && item.id < 100_000_000) ? item.id : undefined}
                  style={[s.favImg, tvMode && s.tvFavImg, { backgroundColor: "#1C1C22" }]}
                />
                {(() => {
                  const stMeta = getWatchlistStatusMeta(item.watchStatus);
                  return (
                    <Pressable
                      onPress={(e: any) => {
                        e?.stopPropagation?.();
                        setEditingFav(item);
                      }}
                      focusable={tvMode}
                      style={({ focused }) => [
                        s.favStatusBadge,
                        tvMode && s.tvFavStatusBadge,
                        { backgroundColor: "rgba(9,9,11,0.82)", borderColor: stMeta.border },
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Ionicons name={stMeta.activeIcon} size={tvMode ? 13 : 11} color={stMeta.color} />
                      <Text style={[s.favStatusText, tvMode && s.tvFavStatusText, { color: stMeta.color }]} numberOfLines={1}>
                        {stMeta.shortLabel}
                      </Text>
                    </Pressable>
                  );
                })()}
                <View style={[s.favInfo, tvMode && s.tvFavInfo]}>
                  {(() => {
                    const favEn = item.english || item.title;
                    const isRegularAnime = !item.mangaId && (!item.contentKind || item.contentKind === "anime") && item.id < 100_000_000;
                    const favAr = item.titleAr || (isRegularAnime ? getKnownArabicAnimeTitle(item.id, item.english, item.title) : null);
                    return (
                      <>
                        <Text style={[s.favTitle, tvMode && s.tvFavTitle, { color: colors.text }]} numberOfLines={2}>
                          {favAr || favEn}
                        </Text>
                        {favAr && favEn && favAr.trim() !== favEn.trim() ? (
                          <Text
                            style={{ fontSize: tvMode ? 10.5 : 8.5, fontFamily: "Cairo_400Regular", color: colors.mutedForeground, textAlign: "right", writingDirection: "ltr" }}
                            numberOfLines={1}
                          >
                            {favEn}
                          </Text>
                        ) : null}
                      </>
                    );
                  })()}
                  {item.score ? (
                    <View style={[s.favScore, tvMode && s.tvFavScore]}>
                      <Ionicons name="star" size={tvMode ? 11 : 9} color="#D4AF37" />
                      <Text style={[s.favScoreText, tvMode && s.tvFavScoreText, { color: colors.mutedForeground }]}>
                        {(item.score > 10 ? item.score / 10 : item.score).toFixed(1)}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </Pressable>
            )}
          />
        )
      )}

      <WatchlistStatusModal
        visible={Boolean(editingFav)}
        title={editingFav ? (editingFav.titleAr || editingFav.english || editingFav.title) : ""}
        thumbnail={editingFav?.thumbnail}
        currentStatus={editingFav ? resolveWatchlistStatus(editingFav.watchStatus) : undefined}
        isSaved={Boolean(editingFav)}
        onSelect={(status: WatchlistStatus) => {
          if (editingFav) void setFavoriteStatus(editingFav, status);
        }}
        onRemove={editingFav ? () => void removeFavorite(editingFav.id) : undefined}
        onClose={() => setEditingFav(null)}
      />

      {/* ── Tab 3: الشخصيات ── */}
      {activeTab === 3 && (
        filteredChars.length === 0 ? (
          <EmptyState icon={emptyIcon[3]} title={emptyTitle[3]} desc={emptyDesc[3]} onBrowse={() => router.push("/")} colors={colors} />
        ) : (
          <FlatList
            data={filteredChars}
            removeClippedSubviews={false}
            style={{ width: gridWidth, alignSelf: "center" }}
            keyExtractor={c => c.id.toString()}
            key={`characters-grid-${gridColumns}`}
            numColumns={gridColumns}
            columnWrapperStyle={{ gap: 10 }}
            contentContainerStyle={[s.charGrid, { paddingBottom: insets.bottom + 100 }]}
            showsVerticalScrollIndicator={false}
            renderItem={({ item, index }) => (
              <View style={[s.charCard, tvMode && width >= 700 && { flex: 0, width: tvPosterWidth }]}>
                <LibraryImage uri={item.image} style={[s.charImg, { backgroundColor: "#1C1C22" }]} />
                <Pressable
                  {...charactersGridFocus.getProps(index, filteredChars.length, gridColumns)}
                  onPress={() => removeChar(item.id)}
                  focusable={tvMode}
                  style={({ focused }) => [s.charHeart, tvMode && tvFocusStyle(focused)]}
                >
                  <Ionicons name="heart" size={11} color="#f43f5e" />
                </Pressable>
                <Text style={[s.charName, { color: colors.text }]} numberOfLines={2}>{item.name}</Text>
                {item.animeTitle && (
                  <Text style={[s.charAnime, { color: colors.mutedForeground }]} numberOfLines={1}>
                    {item.animeTitle}
                  </Text>
                )}
              </View>
            )}
          />
        )
      )}

      {/* ── Tab 4: قوائمي المخصصة ── */}
      {activeTab === 4 && <CustomListsTabPanel />}
    </View>
  );
}

function EmptyState({ icon, title, desc, onBrowse, colors }: {
  icon: string; title: string; desc: string; onBrowse: () => void; colors: any;
}) {
  return (
    <View style={s.empty}>
      <View style={[s.emptyIconWrap, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Ionicons name={icon as any} size={38} color={colors.mutedForeground} />
      </View>
      <Text style={[s.emptyTitle, { color: colors.text }]}>{title}</Text>
      <Text style={[s.emptyDesc, { color: colors.mutedForeground }]}>{desc}</Text>
      <Pressable onPress={onBrowse} style={[s.browseBtn, { backgroundColor: colors.button }]}>
        <Ionicons name="compass-outline" size={16} color={colors.buttonText} />
        <Text style={[s.browseBtnText, { color: colors.buttonText }]}>استعرض الأنمي</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  container: { flex: 1 },
  header: { paddingHorizontal: 16, paddingBottom: 0, flexDirection: "row", alignItems: "center", gap: 8 },
  title: { fontSize: 24, fontFamily: "Cairo_800ExtraBold" },
  countBadge: { borderRadius: 12, paddingHorizontal: 8, paddingVertical: 2 },
  countText: { fontSize: 11, fontFamily: "Cairo_700Bold" },

  tabsScroll: { flexGrow: 0, flexShrink: 0 },
  tabsRow: { paddingHorizontal: 16, gap: 8, paddingTop: 8, paddingBottom: 8, alignItems: "center" },
  tabBtn: {
    flexDirection: "row", alignItems: "center", gap: 5,
    paddingHorizontal: 13, paddingVertical: 8,
    borderRadius: 20, borderWidth: 1,
  },
  tvTopBar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 18,
    paddingBottom: 6,
    gap: 10,
  },
  tvTitleGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  tvTitle: { fontSize: 20, fontFamily: "Cairo_800ExtraBold" },
  tvTabsScroll: { flex: 1, flexGrow: 1, flexShrink: 1 },
  tvTabsRow: { gap: 6, paddingVertical: 2, alignItems: "center" },
  tvTabBtn: { paddingHorizontal: 11, paddingVertical: 5, borderRadius: 10 },
  tabText: { fontSize: 12, fontFamily: "Cairo_600SemiBold" },
  tvTabText: { fontSize: 12 },
  tabBadge: { paddingHorizontal: 5, paddingVertical: 1, borderRadius: 8 },
  tabBadgeText: { fontSize: 9, fontFamily: "Cairo_700Bold" },
  tvBadgeText: { fontSize: 11 },

  searchWrap: {
    flexDirection: "row", alignItems: "center", gap: 8,
    marginHorizontal: 16, marginBottom: 8,
    paddingHorizontal: 12, minHeight: 42, paddingVertical: 0,
    borderRadius: 12, borderWidth: 1,
  },
  searchInput: { flex: 1, height: 38, paddingVertical: 0, includeFontPadding: false, textAlignVertical: "center", fontSize: 13, fontFamily: "Cairo_400Regular", textAlign: "right" },

  list: { paddingHorizontal: 16, gap: 10 },
  historyItem: { flexDirection: "row", borderRadius: 12, overflow: "hidden", borderWidth: 1, position: "relative" },
  kindBadge: {
    position: "absolute", top: 6, right: 6, zIndex: 2,
    width: 20, height: 20, borderRadius: 6,
    alignItems: "center", justifyContent: "center",
  },
  historyImgWrap: { width: 100, height: 78, position: "relative" },
  historyImg: { width: "100%", height: "100%" },
  playOverlay: {
    position: "absolute", top: "50%", left: "50%",
    transform: [{ translateX: -9 }, { translateY: -9 }],
  },
  progressBar: { position: "absolute", bottom: 0, left: 0, right: 0, height: 3, backgroundColor: "rgba(255,255,255,0.18)" },
  progressFill: { height: 3 },
  historyInfo: { flex: 1, padding: 10, gap: 3 },
  historyTitle: { fontSize: 13, fontFamily: "Cairo_600SemiBold", lineHeight: 18 },
  historyEp: { fontSize: 12, fontFamily: "Cairo_700Bold" },
  historyDate: { fontSize: 10, fontFamily: "Cairo_400Regular" },
  deleteBtn: { padding: 14 },

  favGrid: { paddingHorizontal: 16, paddingTop: 4, gap: 12 },
  favCard: { flex: 1, gap: 6, position: "relative" },
  favImg: { width: "100%", aspectRatio: 0.68, borderRadius: 10 },
  tvFavCard: { gap: 6 },
  tvFavImg: { aspectRatio: 0.72, borderRadius: 11, borderWidth: 1.5, borderColor: "rgba(255,255,255,0.08)" },
  favHeart: { position: "absolute", top: 6, right: 6, backgroundColor: "rgba(0,0,0,0.6)", borderRadius: 10, padding: 4 },
  tvFavHeart: { top: 7, right: 7, borderRadius: 11, padding: 5 },
  statusChip: { flexDirection: "row", alignItems: "center", gap: 5 },
  favStatusBadge: { position: "absolute", top: 6, right: 6, flexDirection: "row", alignItems: "center", gap: 3, borderRadius: 9, borderWidth: 1, paddingHorizontal: 6, paddingVertical: 3, maxWidth: "88%" },
  tvFavStatusBadge: { top: 7, right: 7, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 4, gap: 4 },
  favStatusText: { fontSize: 9, fontFamily: "Cairo_700Bold" },
  tvFavStatusText: { fontSize: 11 },
  favInfo: { gap: 2 },
  favTitle: { fontSize: 10, fontFamily: "Cairo_600SemiBold", lineHeight: 14 },
  tvFavInfo: { gap: 2 },
  tvFavTitle: { fontSize: 12.5, lineHeight: 18 },
  favScore: { flexDirection: "row", alignItems: "center", gap: 2 },
  favScoreText: { fontSize: 9, fontFamily: "Cairo_400Regular" },
  tvFavScore: { gap: 3 },
  tvFavScoreText: { fontSize: 11 },

  charGrid: { paddingHorizontal: 16, paddingTop: 4, gap: 14 },
  charCard: { flex: 1, alignItems: "center", gap: 4, position: "relative" },
  charImg: { width: "100%", aspectRatio: 0.75, borderRadius: 10 },
  charHeart: { position: "absolute", top: 5, right: 5, backgroundColor: "rgba(0,0,0,0.65)", borderRadius: 9, padding: 3 },
  charName: { fontSize: 10, fontFamily: "Cairo_600SemiBold", textAlign: "center", lineHeight: 13 },
  charAnime: { fontSize: 8, fontFamily: "Cairo_400Regular", textAlign: "center" },

  empty: { alignItems: "center", gap: 14, paddingHorizontal: 32, paddingTop: 16 },
  emptyIconWrap: { width: 80, height: 80, borderRadius: 40, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  emptyTitle: { fontSize: 17, fontFamily: "Cairo_700Bold", textAlign: "center" },
  emptyDesc: { fontSize: 12, fontFamily: "Cairo_400Regular", textAlign: "center", lineHeight: 20 },
  browseBtn: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 22, paddingVertical: 11, borderRadius: 12, marginTop: 4 },
  tvCompactSearchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    flexShrink: 0,
  },
  tvSearchWrap: { minHeight: 36, paddingHorizontal: 12, paddingVertical: 4, borderRadius: 10, marginBottom: 4 },
  tvSearchInput: { fontSize: 12, lineHeight: 18, paddingVertical: 0 },
  browseBtnText: { color: "#fff", fontFamily: "Cairo_700Bold", fontSize: 13 },
  libraryFilters: { gap: 5, marginBottom: 6 },
  filterChips: { paddingHorizontal: 16, gap: 7 },
  advancedFilterToggleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, gap: 8 },
  advancedFilterBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6, paddingHorizontal: 12, height: 36, borderRadius: 11, borderWidth: 1 },
  advancedFilterBtnText: { flex: 1, fontSize: 11.5, fontFamily: "Cairo_700Bold", textAlign: "right" },
  clearFilterBtn: { height: 36, paddingHorizontal: 12, borderRadius: 11, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  clearFilterBtnText: { fontSize: 11, fontFamily: "Cairo_700Bold" },
  filterChip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 12, backgroundColor: "#14161D", borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" },
  filterChipActive: { backgroundColor: "rgba(255,255,255,0.14)", borderColor: "rgba(255,255,255,0.34)" },
  filterChipText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: "rgba(255,255,255,0.68)" },
  filterChipTextActive: { color: "#F4F5F8" },
  tvLibraryFilters: { gap: 0, marginBottom: 5 },
  tvFilterChips: { paddingHorizontal: 18, gap: 6 },
  tvFilterChip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 9 },
  tvFilterChipText: { fontSize: 11.5 },
  mangaHistCard: { borderRadius: 14, borderWidth: 1, marginBottom: 12, overflow: "hidden" },
  mangaHistTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
  mangaHistTitleBtn: { flex: 1, flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 },
  mangaHistTitle: { fontSize: 12.5, fontFamily: "Cairo_700Bold", flexShrink: 1 },
  mangaHistClearBtn: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 9, backgroundColor: "rgba(248,113,113,0.12)", borderWidth: 1, borderColor: "rgba(248,113,113,0.28)" },
  mangaHistClearText: { color: "#f87171", fontSize: 10.5, fontFamily: "Cairo_700Bold" },
  mangaHistList: { borderTopWidth: 1, paddingHorizontal: 12 },
  mangaHistRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth },
  mangaHistWork: { fontSize: 12, fontFamily: "Cairo_600SemiBold", textAlign: "right" },
  mangaHistMeta: { fontSize: 10.5, fontFamily: "Cairo_400Regular", textAlign: "right", marginTop: 1 },
  mangaHistDelBtn: { padding: 6, borderRadius: 8, backgroundColor: "rgba(248,113,113,0.10)" },
});
