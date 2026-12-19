import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import {
  View, Text, TextInput, FlatList, Image,
  ScrollView, ActivityIndicator, StyleSheet, Platform,
  Animated, useWindowDimensions,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getBaseUrl } from "@/utils/api";
import { isTvDevice, useTvGridFocus, useTvMetrics, TvPressable as Pressable } from "@/utils/tv";
import { getPosterResizeMethod } from "@/utils/posterQualityLogic.mjs";
import { useColors } from "@/hooks/useColors";
import type { ThemePalette } from "@/constants/colors";

function useAnimationTheme() {
  const colors = useColors();
  const s = useMemo(() => createAnimationStyles(colors), [colors]);
  return { colors, s };
}

const IMG_PHONE = "https://image.tmdb.org/t/p/w342";
const IMG_TV = "https://image.tmdb.org/t/p/w342";

type MediaType = "movie" | "tv";
interface Genre { id: number; ar: string }

const MOVIE_GENRES: Genre[] = [
  { id: 0,     ar: "الكل" },
  { id: 10751, ar: "عائلي" },
  { id: 35,    ar: "كوميدي" },
  { id: 12,    ar: "مغامرة" },
  { id: 28,    ar: "أكشن" },
  { id: 14,    ar: "فانتازيا" },
  { id: 878,   ar: "خيال علمي" },
  { id: 18,    ar: "دراما" },
];
const TV_GENRES: Genre[] = [
  { id: 0,     ar: "الكل" },
  { id: 10751, ar: "عائلي" },
  { id: 35,    ar: "كوميدي" },
  { id: 10759, ar: "أكشن ومغامرة" },
  { id: 10765, ar: "خيال علمي" },
  { id: 10762, ar: "أطفال" },
  { id: 18,    ar: "دراما" },
];
const SORT_MOVIE = [
  { value: "popularity.desc",           label: "الأكثر مشاهدة" },
  { value: "vote_average.desc",         label: "الأعلى تقييماً" },
  { value: "primary_release_date.desc", label: "الأحدث" },
  { value: "primary_release_date.asc",  label: "الأقدم" },
] as const;
const SORT_TV = [
  { value: "popularity.desc",     label: "الأكثر مشاهدة" },
  { value: "vote_average.desc",   label: "الأعلى تقييماً" },
  { value: "first_air_date.desc", label: "الأحدث" },
  { value: "first_air_date.asc",  label: "الأقدم" },
] as const;
const CUR_YEAR = new Date().getFullYear();
const YEARS = ["الكل", ...Array.from({ length: 14 }, (_, i) => String(CUR_YEAR - i))];

interface TmdbItem {
  id: number; title?: string; name?: string;
  poster_path?: string; vote_average?: number;
  release_date?: string; first_air_date?: string;
  genre_ids?: number[];
}

function displayTitle(item: TmdbItem) {
  return item.title || item.name || "—";
}
function yearLabel(item: TmdbItem) {
  return (item.release_date || item.first_air_date || "").slice(0, 4);
}
function hasCjk(s: string) {
  return /[\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff]/u.test(s);
}

export default function AnimationsScreen() {
  const { colors, s } = useAnimationTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const router = useRouter();
  const topPad = Platform.OS === "web" ? 0 : insets.top;
  // Keep TV cards readable without decoding a large poster batch at once.
  const { tv: tvMode } = useTvMetrics();
  const gridColumns = tvMode ? 4 : 3;
  const posterGridFocus = useTvGridFocus(tvMode);
  const gridWidth = Math.min(Math.max(width - 24, 0), tvMode ? 1100 : 900);

  const [type, setType] = useState<MediaType>("movie");
  const [genre, setGenre] = useState<number>(0);
  const [sort, setSort] = useState("popularity.desc");
  const [year, setYear] = useState("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<TmdbItem[]>([]);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchResults, setSearchResults] = useState<TmdbItem[]>([]);
  const [showFilters, setShowFilters] = useState(false);
  const [noticeDismissed, setNoticeDismissed] = useState(false);

  const genRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchInput = useRef<TextInput>(null);

  const genres = type === "movie" ? MOVIE_GENRES : TV_GENRES;
  const sortOptions = (type === "movie" ? SORT_MOVIE : SORT_TV) as readonly { value: string; label: string }[];

  useEffect(() => {
    AsyncStorage.getItem("animation-notice-dismissed")
      .then(v => { if (v === "1") setNoticeDismissed(true); });
  }, []);

  const load = useCallback(async (
    t: MediaType, g: number, s: string, y: string, p: number, gen: number
  ) => {
    setLoading(true);
    try {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const gParam = g === 0 ? "16" : `${g}`;
      const base = getBaseUrl();
      const url = `${base}/api/animation/browse?type=${t}&genre=${gParam}&sort=${encodeURIComponent(s)}&year=${y}&page=${p}`;
      const r = await fetch(url, { signal: ctrl.signal });
      if (genRef.current !== gen) return;
      const data = await r.json();
      const results: TmdbItem[] = (data.results || []).filter((item: TmdbItem) => {
        const orig = item.title || "";
        const name = item.name || "";
        return !hasCjk(orig) || !hasCjk(name);
      });
      if (p === 1) setItems(results);
      else setItems(prev => {
        const ids = new Set(prev.map(i => i.id));
        return [...prev, ...results.filter(i => !ids.has(i.id))];
      });
      setHasMore(p < (data.total_pages || 1));
      setPage(p);
    } catch {}
    if (genRef.current === gen) setLoading(false);
  }, []);

  useEffect(() => {
    const gen = ++genRef.current;
    setItems([]); setPage(1); setHasMore(true);
    load(type, genre, sort, year, 1, gen);
  }, [type, genre, sort, year]);

  const searchAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!searchQ.trim()) { setSearchResults([]); return; }
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchAbortRef.current?.abort();
    const ctrl = new AbortController();
    searchAbortRef.current = ctrl;
    searchTimer.current = setTimeout(async () => {
      try {
        const base = getBaseUrl();
        const r = await fetch(
          `${base}/api/animation/search?q=${encodeURIComponent(searchQ)}&type=${type}`,
          { signal: ctrl.signal },
        );
        if (ctrl.signal.aborted) return;
        const d = await r.json();
        if (!ctrl.signal.aborted) {
          const filtered = (d.results || []).filter((item: TmdbItem) => {
            const orig = item.title || ""; const name = item.name || "";
            return !hasCjk(orig) || !hasCjk(name);
          });
          setSearchResults(filtered.slice(0, 10));
        }
      } catch (e: any) { if (e?.name !== "AbortError") setSearchResults([]); }
    }, 350);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
      ctrl.abort();
    };
  }, [searchQ, type]);

  const handleTypeChange = (t: MediaType) => {
    if (t === type) return;
    setType(t); setGenre(0); setSort("popularity.desc"); setYear(""); setPage(1);
    setSearchQ(""); setSearchResults([]);
  };

  const activeFilterCount = (genre !== 0 ? 1 : 0) + (sort !== "popularity.desc" ? 1 : 0) + (year ? 1 : 0);

  const renderItem = ({ item, index }: { item: TmdbItem; index: number }) => (
    <Pressable
      {...posterGridFocus.getProps(index, items.length, gridColumns)}
      focusable={tvMode}
      style={[s.card, tvMode && s.tvCard, { flex: 1 / gridColumns }]}
      onPress={() => router.push(`/animation/${type}/${item.id}`)}
    >
      <View style={[s.cardImgWrap, tvMode && s.tvCardImgWrap]}>
        {item.poster_path ? (
          <Image source={{ uri: `${tvMode ? IMG_TV : IMG_PHONE}${item.poster_path}` }} style={s.cardImg} resizeMethod={getPosterResizeMethod(tvMode)} />
        ) : (
          <View style={[s.cardImg, s.noImg]}>
            <Ionicons name="film" size={28} color={colors.textMuted} />
          </View>
        )}
        <View style={s.cardGrad} />
        {(item.vote_average || 0) > 0 && (
          <View style={[s.scoreBadge, tvMode && s.tvScoreBadge]}>
            <Ionicons name="star" size={8} color="#FBBF24" />
            <Text style={[s.scoreText, tvMode && s.tvScoreText]}>{item.vote_average!.toFixed(1)}</Text>
          </View>
        )}
        {yearLabel(item) ? (
          <Text style={[s.yearText, tvMode && s.tvYearText]}>{yearLabel(item)}</Text>
        ) : null}
      </View>
      <Text style={[s.cardTitle, tvMode && s.tvCardTitle]} numberOfLines={2}>{displayTitle(item)}</Text>
    </Pressable>
  );

  return (
    <View style={[s.container, { paddingTop: topPad }]}>
      {/* ── Header ── */}
      <View style={[s.header, tvMode && s.tvHeader]}>
        <View style={[s.headerRow, tvMode && s.tvHeaderRow]}>
          <View style={{ flex: 1 }}>
            <View>
              <Text style={[s.headerTitle, tvMode && s.tvHeaderTitle]}>رسوم متحركة</Text>
              <Text style={[s.headerSub, tvMode && s.tvHeaderSub]}>
                {type === "movie" ? "أفلام أنيميشن عالمية" : "مسلسلات كرتون عالمية"}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Pressable
              onPress={() => setShowFilters(o => !o)}
              style={[s.iconBtn, tvMode && s.tvIconBtn, showFilters && s.iconBtnActive]}
            >
              <Ionicons name="options" size={tvMode ? 20 : 18} color={showFilters ? colors.accent : colors.textSecondary} />
              {activeFilterCount > 0 && (
                <View style={s.filterBadge}><Text style={s.filterBadgeText}>{activeFilterCount}</Text></View>
              )}
            </Pressable>
            <Pressable
              onPress={() => { setSearchOpen(o => !o); setTimeout(() => searchInput.current?.focus(), 100); }}
              style={[s.iconBtn, tvMode && s.tvIconBtn, searchOpen && s.iconBtnActive]}
            >
              <Ionicons name="search" size={tvMode ? 20 : 18} color={searchOpen ? colors.accent : colors.textSecondary} />
            </Pressable>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="رجوع"
            onPress={() => (router.canGoBack() ? router.back() : router.push("/"))}
            style={[s.iconBtn, tvMode && s.tvIconBtn]}
          >
            <Ionicons name="arrow-back" size={20} color={colors.textSecondary} style={{ transform: [{ scaleX: -1 }] }} />
          </Pressable>
        </View>

        {/* Movie / TV tabs */}
        <View style={[s.typeTabs, tvMode && s.tvTypeTabs]}>
          {(["movie", "tv"] as MediaType[]).map((t) => (
            <Pressable key={t} onPress={() => handleTypeChange(t)}
               style={[s.typeTab, tvMode && s.tvTypeTab, type === t && s.typeTabActive]}>
              <Text style={[s.typeTabText, tvMode && s.tvTypeTabText, type === t && s.typeTabTextActive]}>
                {t === "movie" ? "أفلام" : "مسلسلات"}
              </Text>
            </Pressable>
          ))}
        </View>

        {/* Search */}
        {searchOpen && (
          <View style={[s.searchWrap, tvMode && s.tvSearchWrap]}>
            <View style={[s.searchBar, tvMode && s.tvSearchBar]}>
              <Ionicons name="search" size={tvMode ? 18 : 16} color={colors.textMuted} />
              <TextInput
                ref={searchInput}
                value={searchQ}
                onChangeText={setSearchQ}
                placeholder={type === "movie" ? "ابحث عن فيلم أنيميشن…" : "ابحث عن مسلسل أنيميشن…"}
                placeholderTextColor={colors.textMuted}
                selectionColor={colors.accent}
                underlineColorAndroid="transparent"
                multiline={false}
                numberOfLines={1}
                style={[s.searchInput, tvMode && s.tvSearchInput]}
              />
              {searchQ ? (
                <Pressable onPress={() => { setSearchQ(""); setSearchResults([]); }}>
                  <Ionicons name="close-circle" size={18} color={colors.textMuted} />
                </Pressable>
              ) : null}
            </View>
            {searchResults.length > 0 && (
              <View style={s.searchDropdown}>
                {searchResults.map(item => (
                  <Pressable key={item.id}
                    style={s.searchItem}
                    onPress={() => {
                      router.push(`/animation/${type}/${item.id}`);
                      setSearchOpen(false); setSearchQ("");
                    }}>
                    {item.poster_path ? (
                      <Image source={{ uri: `${tvMode ? IMG_TV : IMG_PHONE}${item.poster_path}` }} style={s.searchItemImg} resizeMethod={getPosterResizeMethod(tvMode)} />
                    ) : (
                      <View style={[s.searchItemImg, s.noImg]}>
                        <Ionicons name="film" size={14} color={colors.textMuted} />
                      </View>
                    )}
                    <View style={{ flex: 1 }}>
                      <Text style={s.searchItemTitle} numberOfLines={1}>{displayTitle(item)}</Text>
                      <Text style={s.searchItemYear}>{yearLabel(item)}</Text>
                    </View>
                  </Pressable>
                ))}
              </View>
            )}
          </View>
        )}

        {/* Filter panel */}
        {showFilters && (
          <View style={[s.filterPanel, tvMode && s.tvFilterPanel]}>
            <Text style={[s.filterLabel, tvMode && s.tvFilterLabel]}>ترتيب حسب</Text>
            <ScrollView focusable={false} horizontal showsHorizontalScrollIndicator={false}>
              <View style={{ flexDirection: "row", gap: 8 }}>
                {sortOptions.map(opt => (
                  <Pressable key={opt.value} onPress={() => setSort(opt.value)}
                     style={[s.filterChip, tvMode && s.tvFilterChip, sort === opt.value && s.filterChipActive]}>
                     <Text style={[s.filterChipText, tvMode && s.tvFilterChipText, sort === opt.value && s.filterChipTextActive]}>{opt.label}</Text>
                  </Pressable>
                ))}
              </View>
            </ScrollView>

             <Text style={[s.filterLabel, tvMode && s.tvFilterLabel, { marginTop: 10 }]}>السنة</Text>
            <ScrollView focusable={false} horizontal showsHorizontalScrollIndicator={false}>
              <View style={{ flexDirection: "row", gap: 8 }}>
                {YEARS.map(y => {
                  const val = y === "الكل" ? "" : y;
                  return (
                    <Pressable key={y} onPress={() => setYear(val)}
                       style={[s.filterChip, tvMode && s.tvFilterChip, year === val && s.filterChipActive]}>
                       <Text style={[s.filterChipText, tvMode && s.tvFilterChipText, year === val && s.filterChipTextActive]}>{y}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </ScrollView>

             <Text style={[s.filterLabel, tvMode && s.tvFilterLabel, { marginTop: 10 }]}>النوع</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {genres.map(g => (
                <Pressable key={g.id} onPress={() => setGenre(g.id)}
                   style={[s.filterChip, tvMode && s.tvFilterChip, genre === g.id && s.filterChipActive]}>
                   <Text style={[s.filterChipText, tvMode && s.tvFilterChipText, genre === g.id && s.filterChipTextActive]}>{g.ar}</Text>
                </Pressable>
              ))}
            </View>

            {activeFilterCount > 0 && (
              <Pressable onPress={() => { setGenre(0); setSort("popularity.desc"); setYear(""); }}
                 style={[s.clearFiltersBtn, tvMode && s.tvClearFiltersBtn]}>
                <Ionicons name="close" size={14} color={colors.destructive} />
                 <Text style={[s.clearFiltersText, tvMode && s.tvClearFiltersText]}>مسح الفلاتر ({activeFilterCount})</Text>
              </Pressable>
            )}
          </View>
        )}
      </View>

      {/* ── Notice banner ── */}
      {!noticeDismissed && (
        <View style={[s.notice, tvMode && s.tvNotice]}>
          <Text style={{ fontSize: 16 }}>🙏🏽</Text>
          <View style={{ flex: 1 }}>
            <Text style={[s.noticeTitle, tvMode && s.tvNoticeTitle]}>تنبيه للمستخدمين</Text>
            <Text style={[s.noticeSub, tvMode && s.tvNoticeSub]}>
              قد لا تتوفر بعض أعمال الأنيميشن القديمة أو النادرة حالياً بسبب محدودية المصادر 🥺
            </Text>
          </View>
          <Pressable onPress={() => { setNoticeDismissed(true); AsyncStorage.setItem("animation-notice-dismissed", "1"); }}>
            <Ionicons name="close" size={18} color={colors.textMuted} />
          </Pressable>
        </View>
      )}


      {/* ── Grid ── */}
      {items.length === 0 && loading ? (
        <View style={s.center}>
                <ActivityIndicator color={colors.accent} size="large" />
          <Text style={s.emptyText}>جارٍ تحميل المحتوى…</Text>
        </View>
      ) : items.length === 0 && !loading ? (
        <View style={s.center}>
          <Ionicons name="film" size={56} color={colors.accent} />
          <Text style={s.emptyTitle}>لا توجد نتائج</Text>
          <Pressable onPress={() => { setGenre(0); setSort("popularity.desc"); setYear(""); }}
            style={s.emptyBtn}>
            <Text style={s.emptyBtnText}>مسح الفلاتر</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={items}
          style={{ width: gridWidth, alignSelf: "center" }}
          key={`animation-grid-${gridColumns}`}
          keyExtractor={(item, i) => `${item.id}-${i}`}
          numColumns={gridColumns}
           contentContainerStyle={[s.grid, tvMode && s.tvGrid]}
           columnWrapperStyle={[s.gridRow, tvMode && s.tvGridRow]}
          showsVerticalScrollIndicator={false}
          initialNumToRender={6}
          maxToRenderPerBatch={3}
          updateCellsBatchingPeriod={50}
          windowSize={5}
          removeClippedSubviews={false}
          renderItem={renderItem}
          onEndReached={() => {
            if (hasMore && !loading) {
              const gen = genRef.current;
              load(type, genre, sort, year, page + 1, gen);
            }
          }}
          onEndReachedThreshold={0.4}
          ListFooterComponent={loading && items.length > 0 ? (
            <View style={{ padding: 20, alignItems: "center" }}>
              <ActivityIndicator color={colors.accent} />
            </View>
          ) : null}
        />
      )}
    </View>
  );
}

const createAnimationStyles = (colors: ThemePalette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: { backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10 },
  headerRow: { flexDirection: "row", direction: "ltr", alignItems: "center", justifyContent: "space-between", marginBottom: 12 },
  headerTitle: { fontSize: 22, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary },
  tvHeader: { paddingHorizontal: 32, paddingTop: 16, paddingBottom: 12 },
  tvHeaderRow: { marginBottom: 8 },
  tvHeaderTitle: { fontSize: 25, lineHeight: 34 },
  tvHeaderSub: { fontSize: 14, lineHeight: 21 },
  headerSub: { fontSize: 11, color: colors.textMuted, fontFamily: "Cairo_400Regular" },
  iconBtn: { width: 36, height: 36, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border },
  tvIconBtn: { width: 44, height: 44, borderRadius: 13 },
  iconBtnActive: { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
  filterBadge: { position: "absolute", top: -4, left: -4, width: 16, height: 16, borderRadius: 8, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
  filterBadgeText: { fontSize: 8, color: "#fff", fontWeight: "800" },
  typeTabs: { flexDirection: "row", gap: 8, marginBottom: 10 },
  typeTab: { flex: 1, paddingVertical: 7, borderRadius: 16, alignItems: "center", backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border },
  tvTypeTabs: { gap: 6, marginBottom: 8 },
  tvTypeTab: { paddingVertical: 8, borderRadius: 13 },
  typeTabActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  typeTabText: { fontSize: 13, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
  tvTypeTabText: { fontSize: 16, lineHeight: 23 },
  typeTabTextActive: { color: colors.buttonText },
  searchWrap: { marginBottom: 8 },
  tvSearchWrap: { marginBottom: 8 },
  searchBar: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.input, borderRadius: 14, borderWidth: 1, borderColor: colors.accentBorder, paddingHorizontal: 12, minHeight: 44, paddingVertical: 0, marginBottom: 8 },
  tvSearchBar: { borderRadius: 11, paddingHorizontal: 12, minHeight: 42, paddingVertical: 0, marginBottom: 5 },
  searchInput: { flex: 1, height: 40, paddingVertical: 0, includeFontPadding: false, textAlignVertical: "center", color: colors.textPrimary, fontSize: 14, fontFamily: "Cairo_400Regular", textAlign: "right" },
  tvSearchInput: { fontSize: 14, lineHeight: 21 },
  searchDropdown: { backgroundColor: colors.surfaceElevated, borderRadius: 16, borderWidth: 1, borderColor: colors.border },
  searchItem: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border },
  searchItemImg: { width: 32, height: 44, borderRadius: 8, backgroundColor: colors.input },
  searchItemTitle: { fontSize: 13, fontFamily: "Cairo_700Bold", color: colors.textPrimary },
  searchItemYear: { fontSize: 10, color: colors.textMuted, fontFamily: "Cairo_400Regular" },
  filterPanel: { backgroundColor: colors.accentSurface, borderRadius: 16, borderWidth: 1, borderColor: colors.accentBorder, padding: 12, marginBottom: 8 },
  tvFilterPanel: { borderRadius: 14, padding: 10 },
  filterLabel: { fontSize: 9, fontFamily: "Cairo_700Bold", color: colors.textMuted, marginBottom: 8, textTransform: "uppercase" },
  tvFilterLabel: { fontSize: 12, marginBottom: 6 },
  filterChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10, backgroundColor: colors.input, borderWidth: 1, borderColor: colors.border },
  tvFilterChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 9 },
  filterChipActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  filterChipText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
  tvFilterChipText: { fontSize: 11, lineHeight: 17 },
  filterChipTextActive: { color: colors.buttonText },
  clearFiltersBtn: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 12, backgroundColor: colors.destructiveSurface, borderWidth: 1, borderColor: colors.destructiveBorder, alignSelf: "flex-start" },
  clearFiltersText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.destructive },
  tvClearFiltersBtn: { marginTop: 8, paddingHorizontal: 12, paddingVertical: 7 },
  tvClearFiltersText: { fontSize: 13 },
  notice: { flexDirection: "row", alignItems: "flex-start", gap: 10, margin: 12, padding: 12, borderRadius: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  noticeTitle: { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.textPrimary, marginBottom: 3 },
  noticeSub: { fontSize: 11, color: colors.textSecondary, fontFamily: "Cairo_400Regular", lineHeight: 17 },
  tvNotice: { margin: 10, padding: 10, borderRadius: 13 },
  tvNoticeTitle: { fontSize: 13 },
  tvNoticeSub: { fontSize: 12, lineHeight: 18 },
  grid: { paddingHorizontal: 12, paddingTop: 12, paddingBottom: 100 },
  gridRow: { gap: 10 },
  card: { flex: 1, marginBottom: 14 },
  tvGrid: { paddingHorizontal: 12, paddingTop: 10 },
  tvGridRow: { gap: 10, marginBottom: 10 },
  tvCard: { marginBottom: 10 },
  cardImgWrap: { borderRadius: 14, overflow: "hidden", aspectRatio: 2 / 3, backgroundColor: colors.surfaceElevated },
  tvCardImgWrap: { borderRadius: 15 },
  cardImg: { width: "100%", height: "100%" },
  noImg: { alignItems: "center", justifyContent: "center", backgroundColor: colors.accentSurface },
  cardGrad: { ...StyleSheet.absoluteFillObject, backgroundColor: "transparent",
    // gradient not easily possible, use overlay
  },
  scoreBadge: { position: "absolute", top: 6, left: 6, flexDirection: "row", alignItems: "center", gap: 2, backgroundColor: "rgba(0,0,0,0.72)", borderRadius: 8, paddingHorizontal: 5, paddingVertical: 3, borderWidth: 1, borderColor: "rgba(251,191,36,0.18)" },
  scoreText: { fontSize: 9, fontFamily: "Cairo_700Bold", color: "#fff" },
  tvScoreBadge: { top: 7, left: 7, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 3 },
  tvScoreText: { fontSize: 11 },
  yearText: { position: "absolute", bottom: 6, left: 6, fontSize: 8, color: "rgba(255,255,255,0.8)", fontFamily: "Cairo_400Regular" },
  tvYearText: { bottom: 7, left: 7, fontSize: 10 },
  cardTitle: { marginTop: 6, fontSize: 10.5, fontFamily: "Cairo_700Bold", color: colors.textPrimary, lineHeight: 15, textAlign: "right" },
  tvCardTitle: { marginTop: 5, fontSize: 15, lineHeight: 22 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
  emptyText: { fontSize: 13, color: colors.textMuted, fontFamily: "Cairo_400Regular" },
  emptyTitle: { fontSize: 15, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
  emptyBtn: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 14, backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder },
  emptyBtnText: { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.accent },
  dubbedHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, marginBottom: 10 },
  dubbedLeft: { flexDirection: "row", alignItems: "center", gap: 7 },
  sectionDot: { width: 6, height: 6, borderRadius: 3 },
  dubbedTitle: { fontSize: 14, fontFamily: "Cairo_700Bold", color: colors.textPrimary },
  seeAllBtn: { flexDirection: "row", alignItems: "center", gap: 2 },
  seeAllText: { fontSize: 12, fontFamily: "Cairo_600SemiBold", color: colors.accent },
  dubbedCard: { width: 110, borderRadius: 14, overflow: "hidden", backgroundColor: colors.surfaceElevated },
  dubbedImg: { width: 110, height: 155 },
  dubbedGrad: { ...StyleSheet.absoluteFillObject, justifyContent: "flex-end", padding: 8 },
  dubbedItemTitle: { fontSize: 10, fontFamily: "Cairo_700Bold", color: "#fff", lineHeight: 14 },
});
