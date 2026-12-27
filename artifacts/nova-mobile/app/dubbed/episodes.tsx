import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  I18nManager,
  Image,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { SafePosterImage } from "@/components/SafePosterImage";
import { useColors } from "@/hooks/useColors";
import type { ThemePalette } from "@/constants/colors";
import {
  tvFocusStyle,
  TvFocusGuideView,
  TvPressable as Pressable,
  useTvListFocusScroll,
  useTvMetrics,
} from "@/utils/tv";
import {
  getDubbedEpisodesSession,
  type UnifiedDubbedEpisode,
} from "@/utils/dubbedEpisodesStore";
import { sortDubbedEpisodesAscending } from "@/utils/nextEpisodeLogic.mjs";

const ROW_RTL = (I18nManager.isRTL ? "row" : "row-reverse") as "row" | "row-reverse";

function buildEpisodeRanges(count: number, chunkSize = 12): Array<[number, number]> {
  if (count <= chunkSize) return [];
  const out: Array<[number, number]> = [];
  for (let start = 1; start <= count; start += chunkSize) {
    out.push([start, Math.min(count, start + chunkSize - 1)]);
  }
  return out;
}

export default function DubbedEpisodesScreen() {
  const { sid } = useLocalSearchParams<{ sid?: string }>();
  const router = useRouter();
  const colors = useColors();
  const ep_s = useMemo(() => createEpisodesStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const topPad = Platform.OS === "web" ? 0 : insets.top;

  const session = useMemo(() => getDubbedEpisodesSession(sid), [sid]);
  const [selectedSeason, setSelectedSeason] = useState<number>(session?.initialSeasonIndex ?? 0);
  const [episodes, setEpisodes] = useState<UnifiedDubbedEpisode[]>(() => sortDubbedEpisodesAscending(session?.initialEpisodes ?? []));
  const [seasonLoading, setSeasonLoading] = useState(false);
  const [watchedSet, setWatchedSet] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");
  const [activeRange, setActiveRange] = useState<[number, number] | null>(null);

  const episodeListRef = useRef<FlatList<UnifiedDubbedEpisode>>(null);
  const { scrollToFocusedIndex } = useTvListFocusScroll(episodeListRef, 0.35);

  useFocusEffect(useCallback(() => {
    if (!session) return;
    let active = true;
    const key = session.getWatchedStorageKey(selectedSeason);
    AsyncStorage.getItem(key)
      .then((raw) => {
        if (!active) return;
        if (!raw) {
          setWatchedSet(new Set());
          return;
        }
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          setWatchedSet(new Set(arr.map((x: any) => String(x))));
        }
      })
      .catch(() => { if (active) setWatchedSet(new Set()); });
    return () => { active = false; };
  }, [session, selectedSeason]));

  const handleSelectSeason = useCallback(
    async (idx: number) => {
      if (!session || idx === selectedSeason) return;
      setSelectedSeason(idx);
      setSearch("");
      setActiveRange(null);
      if (session.loadSeasonEpisodes) {
        setSeasonLoading(true);
        try {
          const nextEps = await session.loadSeasonEpisodes(idx);
          setEpisodes(Array.isArray(nextEps) ? sortDubbedEpisodesAscending(nextEps) : []);
        } catch {
          setEpisodes([]);
        } finally {
          setSeasonLoading(false);
        }
      }
    },
    [session, selectedSeason],
  );

  const persistWatched = useCallback(
    (nextSet: Set<string>) => {
      if (!session) return;
      const key = session.getWatchedStorageKey(selectedSeason);
      AsyncStorage.setItem(key, JSON.stringify([...nextSet])).catch(() => {});
    },
    [session, selectedSeason],
  );

  const toggleWatchedEp = useCallback(
    (ep: UnifiedDubbedEpisode) => {
      const k = String(ep.number);
      setWatchedSet((prev) => {
        const next = new Set(prev);
        if (next.has(k)) next.delete(k);
        else next.add(k);
        persistWatched(next);
        return next;
      });
    },
    [persistWatched],
  );

  const handleOpenEpisode = useCallback(
    (ep: UnifiedDubbedEpisode) => {
      if (!session) return;
      const k = String(ep.number);
      setWatchedSet((prev) => {
        if (prev.has(k)) return prev;
        const next = new Set(prev);
        next.add(k);
        persistWatched(next);
        return next;
      });
      session.onOpenEpisode(ep, selectedSeason);
    },
    [session, selectedSeason, episodes, persistWatched],
  );

  const total = episodes.length;
  const watchedCount = useMemo(
    () => episodes.filter((e) => watchedSet.has(String(e.number))).length,
    [episodes, watchedSet],
  );
  const pct = total > 0 ? Math.round((watchedCount / total) * 100) : 0;

  const nextEpisodeToWatch = useMemo(() => {
    if (episodes.length === 0) return null;
    const firstUnwatched = episodes.find((e) => !watchedSet.has(String(e.number)));
    return firstUnwatched || episodes[0];
  }, [episodes, watchedSet]);

  const ranges = useMemo(() => buildEpisodeRanges(total, 12), [total]);

  const filteredEpisodes = useMemo(() => {
    let list = [...episodes];
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (ep) =>
          String(ep.number).includes(q) ||
          (ep.title || "").toLowerCase().includes(q) ||
          false,
      );
    } else if (activeRange) {
      const [start, end] = activeRange;
      list = list.slice(start - 1, end);
    }
    if (sortOrder === "desc") {
      list.reverse();
    }
    return list;
  }, [episodes, search, activeRange, sortOrder]);

  const scrollToTop = useCallback(() => {
    episodeListRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, []);

  const scrollToBottom = useCallback(() => {
    episodeListRef.current?.scrollToEnd({ animated: true });
  }, []);

  if (!session) {
    return (
      <View style={[ep_s.container, { paddingTop: topPad }]}>
        <View style={[ep_s.topBar, tvMode && ep_s.tvTopBar]}>
          <Pressable
            onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)" as any))}
            focusable={tvMode}
            style={({ focused }) => [ep_s.topBarBack, tvMode && ep_s.tvTopBarBack, tvMode && tvFocusStyle(focused)]}
          >
            <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
          </Pressable>
          <View style={ep_s.topBarHeading}>
            <Text style={ep_s.topBarTitle}>الحلقات</Text>
          </View>
        </View>
        <View style={ep_s.center}>
          <Ionicons name="film-outline" size={44} color={colors.textMuted} />
          <Text style={{ color: colors.textSecondary, fontFamily: "Cairo_700Bold", marginTop: 10 }}>
            انتهت جلسة الحلقات، يرجى العودة لصفحة التفاصيل
          </Text>
        </View>
      </View>
    );
  }

  const posterUri = session.poster || null;
  const sectionBadge = session.sectionBadge || "مدبلج عربي";

  return (
    <View style={[ep_s.container, { paddingTop: topPad }]}>
      {/* ── Top Bar: Exact match of app/dubbed-anime/episodes/[slug].tsx & app/episodes/[id].tsx ── */}
      <View style={[ep_s.topBar, tvMode && ep_s.tvTopBar]}>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)" as any))}
          focusable={tvMode}
          testID="nova-tv-header-action"
          accessibilityRole="button"
          accessibilityLabel="رجوع"
          style={({ focused }) => [ep_s.topBarBack, tvMode && ep_s.tvTopBarBack, tvMode && tvFocusStyle(focused)]}
        >
          <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
        </Pressable>

        <View style={ep_s.topBarHeading}>
          <Text style={[ep_s.topBarTitle, tvMode && ep_s.tvTopBarTitle]} numberOfLines={1}>
            {session.title}
          </Text>
          <View style={ep_s.topBarSubRow}>
            <Text style={ep_s.topBarSubtitle}>{total} حلقة</Text>
            {watchedCount > 0 ? <Text style={ep_s.topBarPctText}>· {pct}%</Text> : null}
          </View>
        </View>

        <View style={ep_s.topBarLeftTools}>
          <Pressable
            onPress={scrollToTop}
            focusable={tvMode}
            style={({ focused, pressed }) => [
              ep_s.topBarJumpBtn,
              tvMode && tvFocusStyle(focused),
              pressed && { opacity: 0.8 },
            ]}
            accessibilityRole="button"
            accessibilityLabel="التمرير للأعلى"
          >
            <Ionicons name="chevron-up" size={15} color={colors.textPrimary} />
          </Pressable>
          <Pressable
            onPress={scrollToBottom}
            focusable={tvMode}
            style={({ focused, pressed }) => [
              ep_s.topBarJumpBtn,
              tvMode && tvFocusStyle(focused),
              pressed && { opacity: 0.8 },
            ]}
            accessibilityRole="button"
            accessibilityLabel="التمرير للأسفل"
          >
            <Ionicons name="chevron-down" size={15} color={colors.textPrimary} />
          </Pressable>
          <Pressable
            onPress={() => {
              setSortOrder((cur) => (cur === "asc" ? "desc" : "asc"));
              episodeListRef.current?.scrollToOffset({ offset: 0, animated: false });
            }}
            focusable={tvMode}
            accessibilityRole="button"
            style={({ focused, pressed }) => [
              ep_s.topBarSort,
              tvMode && ep_s.tvTopBarSort,
              tvMode && tvFocusStyle(focused),
              pressed && { opacity: 0.84 },
            ]}
          >
            <Text style={[ep_s.topBarSortText, { color: colors.textPrimary }]}>
              {sortOrder === "asc" ? "الأقدم" : "الأحدث"}
            </Text>
            <Ionicons name="swap-vertical" size={tvMode ? 18 : 13} color={colors.textPrimary} />
          </Pressable>
        </View>
      </View>

      <TvFocusGuideView autoFocus={tvMode} style={ep_s.tvFocusGuide}>
        <FlatList
          ref={episodeListRef}
          data={filteredEpisodes}
          keyExtractor={(ep, i) => `${ep.id}-${ep.number}-${i}`}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[{ paddingBottom: Math.max(insets.bottom, 20) + 70 }, tvMode && ep_s.tvContainer]}
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={9}
          removeClippedSubviews={false}
          ListHeaderComponent={
            <View>
              {/* ── Hero Banner (Exact match of app/dubbed-anime/episodes/[slug].tsx) ── */}
              <View style={[ep_s.hero, tvMode && width >= 700 && ep_s.tvHero]}>
                {posterUri ? (
                  <Image source={{ uri: posterUri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
                ) : null}
                <LinearGradient
                  colors={["rgba(9,9,11,0.18)", "rgba(9,9,11,0.68)", colors.background]}
                  style={StyleSheet.absoluteFill}
                />

                <View style={ep_s.heroBottom}>
                  <View style={ep_s.heroContent}>
                    <SafePosterImage uri={posterUri} style={ep_s.heroCover} resizeMode="cover" />
                    <View style={ep_s.heroInfo}>
                      <Text style={ep_s.heroTitle} numberOfLines={1}>
                        {session.title}
                      </Text>
                      <View style={ep_s.heroBadgesRow}>
                        <View
                          style={[
                            ep_s.heroPill,
                            { backgroundColor: "rgba(255,255,255,0.18)", borderColor: "rgba(255,255,255,0.45)" },
                          ]}
                        >
                          <Ionicons name="volume-high" size={11} color="#E4E6EB" />
                          <Text style={[ep_s.heroPillText, { color: "#E4E6EB" }]}>{sectionBadge}</Text>
                        </View>
                        <View style={ep_s.heroPill}>
                          <Text style={ep_s.heroPillText}>{total} حلقة</Text>
                        </View>
                        {watchedCount > 0 ? (
                          <View style={[ep_s.heroPill, ep_s.heroPillWatched]}>
                            <Text style={[ep_s.heroPillText, { color: "#2E9E6B" }]}>
                              تمت مشاهدة {watchedCount}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <View style={ep_s.heroProgress}>
                        <View style={ep_s.heroProgressLabels}>
                          <Text style={ep_s.heroProgressCount}>تقدم المشاهدة</Text>
                          <Text style={ep_s.heroProgressPercent}>
                            {watchedCount} / {total} ({pct}%)
                          </Text>
                        </View>
                        <View style={[ep_s.progressTrack, ep_s.heroProgressTrack]}>
                          <View style={[ep_s.progressFill, { width: `${pct}%` as any }]} />
                        </View>
                      </View>
                    </View>
                  </View>
                </View>
              </View>

              {/* ── Controls (Seasons + Quick Watch + Search + Range Chips) ── */}
              <View
                style={[
                  ep_s.controls,
                  tvMode && width >= 700 && ep_s.tvControls,
                  { backgroundColor: colors.background, borderBottomColor: colors.border },
                ]}
              >
                {/* Season Tabs */}
                {session.seasons.length > 1 ? (
                  <View style={ep_s.seasonSection}>
                    <ScrollView
                      horizontal
                      focusable={false}
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={ep_s.seasonTabs}
                    >
                      {session.seasons.map((s) => {
                        const active = s.index === selectedSeason;
                        return (
                          <Pressable
                            key={s.index}
                            onPress={() => void handleSelectSeason(s.index)}
                            focusable={tvMode}
                            style={({ focused }) => [
                              ep_s.seasonTab,
                              tvMode && ep_s.tvSeasonTab,
                              active && ep_s.seasonTabActive,
                              tvMode && tvFocusStyle(focused),
                            ]}
                          >
                            <Text style={[ep_s.seasonTabTitle, active && ep_s.seasonTabTitleActive]}>
                              {s.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  </View>
                ) : null}

                {/* Quick Watch CTA + Search Bar */}
                <View style={[ep_s.episodeQuickRow, tvMode && ep_s.tvEpisodeQuickRow]}>
                  {nextEpisodeToWatch ? (
                    <Pressable
                      onPress={() => handleOpenEpisode(nextEpisodeToWatch)}
                      focusable={tvMode}
                      hasTVPreferredFocus={tvMode}
                      testID={tvMode ? "nova-tv-preferred-focus" : "dubbed-quick-watch"}
                      style={({ focused }) => [
                        ep_s.quickWatchBtn,
                        tvMode && ep_s.tvQuickWatchBtn,
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Ionicons name="play" size={14} color="#fff" />
                      <Text style={[ep_s.quickWatchBtnText, tvMode && ep_s.tvQuickWatchBtnText]} numberOfLines={1}>
                        {watchedCount > 0 ? `متابعة ح ${nextEpisodeToWatch.number}` : `ابدأ ح ${nextEpisodeToWatch.number}`}
                      </Text>
                    </Pressable>
                  ) : null}

                  <View style={[ep_s.searchBar, ep_s.quickSearchBar]}>
                    <Ionicons name="search" size={15} color={colors.textMuted} />
                    <TextInput
                      value={search}
                      onChangeText={setSearch}
                      placeholder="ابحث عن رقم أو عنوان الحلقة..."
                      placeholderTextColor={colors.textMuted}
                      style={ep_s.searchInput}
                    />
                    {search.length > 0 ? (
                      <Pressable onPress={() => setSearch("")} focusable={tvMode}>
                        <Ionicons name="close-circle" size={16} color={colors.textMuted} />
                      </Pressable>
                    ) : null}
                  </View>
                </View>

                {/* Range Chips */}
                {ranges.length > 1 && !search.trim() ? (
                  <ScrollView
                    horizontal
                    focusable={false}
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={ep_s.rangeChips}
                  >
                    <Pressable
                      onPress={() => setActiveRange(null)}
                      focusable={tvMode}
                      style={({ focused }) => [
                        ep_s.rangeChip,
                        tvMode && ep_s.tvRangeChip,
                        activeRange === null && ep_s.rangeChipActive,
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Text style={[ep_s.rangeChipText, activeRange === null && ep_s.rangeChipTextActive]}>
                        الكل ({total})
                      </Text>
                    </Pressable>
                    {ranges.map(([start, end]) => {
                      const isActive = activeRange?.[0] === start && activeRange?.[1] === end;
                      return (
                        <Pressable
                          key={`${start}-${end}`}
                          onPress={() => setActiveRange([start, end])}
                          focusable={tvMode}
                          style={({ focused }) => [
                            ep_s.rangeChip,
                            tvMode && ep_s.tvRangeChip,
                            isActive && ep_s.rangeChipActive,
                            tvMode && tvFocusStyle(focused),
                          ]}
                        >
                          <Text style={[ep_s.rangeChipText, isActive && ep_s.rangeChipTextActive]}>
                            {start} - {end}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                ) : null}
              </View>

              {seasonLoading ? (
                <View style={{ paddingVertical: 20, alignItems: "center" }}>
                  <ActivityIndicator size="small" color={colors.textPrimary} />
                </View>
              ) : null}
            </View>
          }
          renderItem={({ item: ep, index }) => {
            const isWatched = watchedSet.has(String(ep.number));
            const thumbUri = ep.thumbnail || posterUri;
            return (
              <View
                style={[
                  ep_s.row,
                  {
                    backgroundColor: isWatched ? "rgba(255,255,255,0.04)" : colors.card,
                    borderColor: isWatched ? "rgba(56,189,248,0.28)" : colors.border,
                  },
                ]}
              >
                <Pressable
                  onPress={() => handleOpenEpisode(ep)}
                  focusable={tvMode}
                  onFocus={() => {
                    if (tvMode) scrollToFocusedIndex(index);
                  }}
                  style={({ focused, pressed }) => [
                    ep_s.episodeMain,
                    pressed && { opacity: 0.82 },
                    tvMode && { borderRadius: 12, padding: 4 },
                    tvMode && tvFocusStyle(focused),
                  ]}
                >
                  <View style={ep_s.thumbWrap}>
                    {thumbUri ? (
                      <Image source={{ uri: thumbUri }} style={ep_s.thumb} resizeMode="cover" />
                    ) : (
                      <View style={[ep_s.thumb, ep_s.thumbFallback]} />
                    )}
                    <View style={ep_s.thumbOverlay}>
                      <View
                        style={[
                          ep_s.thumbPlayCircle,
                          isWatched ? ep_s.thumbPlayCircleWatched : ep_s.thumbPlayCircleDefault,
                        ]}
                      >
                        <Ionicons
                          name={isWatched ? "checkmark" : "play"}
                          size={14}
                          color="#fff"
                          style={!isWatched ? { marginLeft: 1 } : undefined}
                        />
                      </View>
                    </View>
                    <View style={ep_s.epNumBadgeOverlay}>
                      <Text style={ep_s.epNumBadgeText}>{ep.number}</Text>
                    </View>
                  </View>

                  <View style={ep_s.info}>
                    <View style={ep_s.epNumRow}>
                      <Text style={ep_s.epNum}>
                        {session.isMovie && total <= 1 ? "الفيلم كامل" : `الحلقة ${ep.number}`}
                      </Text>
                      {isWatched ? (
                        <View style={ep_s.watchedBadge}>
                          <Text style={ep_s.watchedBadgeText}>تمت المشاهدة</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={ep_s.epTitleAr} numberOfLines={1}>
                      {ep.title || `الحلقة ${ep.number}`}
                    </Text>
                    <Text style={ep_s.epTitleOriginal} numberOfLines={1}>
                      {session.subtitle || sectionBadge}
                    </Text>
                  </View>
                </Pressable>

                <View style={ep_s.episodeActions}>
                  <Pressable
                    onPress={() => toggleWatchedEp(ep)}
                    focusable={tvMode}
                    accessibilityRole="button"
                    accessibilityLabel={isWatched ? "إلغاء علامة المشاهدة" : "تحديد كمشاهد"}
                    style={({ focused }) => [
                      ep_s.eyeBtn,
                      isWatched && ep_s.eyeBtnWatched,
                      tvMode && tvFocusStyle(focused),
                    ]}
                  >
                    <Ionicons
                      name={isWatched ? "eye" : "eye-outline"}
                      size={16}
                      color={isWatched ? "#2E9E6B" : colors.textSecondary}
                    />
                  </Pressable>
                </View>
              </View>
            );
          }}
          ListEmptyComponent={
            seasonLoading ? null : (
              <View style={{ paddingVertical: 48, alignItems: "center", gap: 8 }}>
                <Ionicons name="film-outline" size={32} color={colors.textMuted} />
                <Text style={{ color: colors.textMuted, fontFamily: "Cairo_600SemiBold", fontSize: 13 }}>
                  {search.trim() ? "لا توجد حلقات مطابقة للبحث" : "لا توجد حلقات متاحة حالياً"}
                </Text>
              </View>
            )
          }
        />
      </TvFocusGuideView>
    </View>
  );
}

function createEpisodesStyles(colors: ThemePalette) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    center: { flex: 1, alignItems: "center", justifyContent: "center" },
    topBar: {
      minHeight: 56,
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "space-between",
      gap: 10,
      paddingHorizontal: 14,
      paddingVertical: 6,
      backgroundColor: colors.surface,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    tvTopBar: { minHeight: 56, paddingHorizontal: 22 },
    topBarBack: {
      width: 38,
      height: 38,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
    },
    tvTopBarBack: { width: 42, height: 42, borderRadius: 12 },
    topBarHeading: { flex: 1, alignItems: "flex-end", justifyContent: "center" },
    topBarTitle: {
      fontSize: 14,
      lineHeight: 20,
      fontFamily: "Cairo_800ExtraBold",
      color: colors.textPrimary,
      textAlign: "right",
    },
    tvTopBarTitle: { fontSize: 16, lineHeight: 23 },
    topBarSubRow: { flexDirection: ROW_RTL, alignItems: "center", gap: 6 },
    topBarSubtitle: { fontSize: 11, fontFamily: "Cairo_600SemiBold", color: colors.textSecondary },
    topBarPctText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: "#E4E6EB" },
    topBarLeftTools: { flexDirection: ROW_RTL, alignItems: "center", gap: 6 },
    topBarJumpBtn: {
      width: 32,
      height: 32,
      borderRadius: 10,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
    },
    topBarSort: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 4,
      height: 32,
      paddingHorizontal: 10,
      borderRadius: 10,
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
    },
    tvTopBarSort: { height: 38, paddingHorizontal: 14, borderRadius: 11 },
    topBarSortText: { fontSize: 11, fontFamily: "Cairo_700Bold" },
    hero: { height: 196, justifyContent: "flex-end", overflow: "hidden" },
    tvHero: { height: 220 },
    heroBottom: { paddingHorizontal: 16, paddingBottom: 14 },
    heroContent: { flexDirection: ROW_RTL, alignItems: "flex-end", gap: 14 },
    heroCover: {
      width: 86,
      height: 124,
      borderRadius: 14,
      borderWidth: 1.5,
      borderColor: "rgba(255,255,255,0.16)",
    },
    heroInfo: { flex: 1, alignItems: "flex-end", gap: 7 },
    heroTitle: { fontSize: 18, fontFamily: "Cairo_800ExtraBold", color: "#fff", textAlign: "right" },
    heroBadgesRow: { flexDirection: ROW_RTL, alignItems: "center", gap: 7, flexWrap: "wrap" },
    heroPill: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 10,
      backgroundColor: "rgba(24,24,27,0.78)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.14)",
    },
    heroPillWatched: { backgroundColor: "rgba(255,255,255,0.16)", borderColor: "rgba(255,255,255,0.4)" },
    heroPillText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: "#fff" },
    heroProgress: { width: "100%", gap: 5, marginTop: 2 },
    heroProgressLabels: { flexDirection: ROW_RTL, alignItems: "center", justifyContent: "space-between" },
    heroProgressPercent: { fontSize: 11, fontFamily: "Cairo_800ExtraBold", color: "#fff" },
    heroProgressCount: { fontSize: 11, fontFamily: "Cairo_600SemiBold", color: "rgba(255,255,255,0.78)" },
    heroProgressTrack: {
      flex: 0,
      width: "100%",
      height: 6,
      marginBottom: 0,
      backgroundColor: "rgba(255,255,255,0.18)",
      flexDirection: ROW_RTL,
    },
    progressTrack: {
      flex: 1,
      height: 6,
      backgroundColor: colors.surfaceElevated,
      borderRadius: 4,
      overflow: "hidden",
    },
    progressFill: { height: "100%", backgroundColor: colors.textPrimary, borderRadius: 3 },
    controls: {
      backgroundColor: colors.background,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      paddingHorizontal: 16,
      paddingTop: 12,
      paddingBottom: 10,
      gap: 10,
    },
    seasonSection: {},
    seasonTabs: { flexDirection: ROW_RTL, gap: 8, paddingHorizontal: 1 },
    seasonTab: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 16,
      paddingVertical: 8,
      borderRadius: 22,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    seasonTabActive: { backgroundColor: colors.button, borderColor: colors.button },
    seasonTabTitle: { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary },
    seasonTabTitleActive: { color: colors.buttonText },
    episodeQuickRow: { flexDirection: ROW_RTL, alignItems: "center", gap: 10 },
    quickWatchBtn: {
      minHeight: 44,
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "center",
      gap: 7,
      paddingHorizontal: 16,
      borderRadius: 14,
      backgroundColor: colors.button,
      borderWidth: 1,
      borderColor: colors.button,
    },
    quickWatchBtnText: { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.buttonText },
    searchBar: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 8,
      backgroundColor: colors.card,
      borderRadius: 14,
      paddingHorizontal: 14,
      minHeight: 44,
      borderWidth: 1,
      borderColor: colors.border,
    },
    quickSearchBar: { flex: 1, minWidth: 0 },
    searchInput: {
      flex: 1,
      color: colors.textPrimary,
      fontSize: 12,
      fontFamily: "Cairo_600SemiBold",
      textAlign: "right",
      paddingVertical: 0,
    },
    rangeChips: { flexDirection: ROW_RTL, gap: 8, paddingHorizontal: 1 },
    rangeChip: {
      minHeight: 36,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 16,
      borderRadius: 20,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },
    rangeChipActive: { backgroundColor: colors.button, borderColor: colors.button },
    rangeChipText: { fontSize: 12, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary },
    rangeChipTextActive: { color: colors.buttonText },
    row: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
      minHeight: 82,
      marginHorizontal: 16,
      marginVertical: 5,
      paddingHorizontal: 12,
      paddingVertical: 11,
      borderRadius: 16,
      borderWidth: 1,
    },
    episodeMain: { flex: 1, flexDirection: ROW_RTL, alignItems: "center", gap: 12 },
    thumbWrap: {
      width: 96,
      height: 58,
      borderRadius: 11,
      overflow: "hidden",
      backgroundColor: colors.surfaceElevated,
      position: "relative",
    },
    thumb: { width: "100%", height: "100%" },
    thumbFallback: { backgroundColor: colors.surfaceElevated },
    thumbOverlay: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: "rgba(0,0,0,0.22)",
      alignItems: "center",
      justifyContent: "center",
    },
    thumbPlayCircle: {
      width: 28,
      height: 28,
      borderRadius: 14,
      alignItems: "center",
      justifyContent: "center",
      borderWidth: 1.5,
      borderColor: "rgba(255,255,255,0.65)",
    },
    thumbPlayCircleDefault: { backgroundColor: "rgba(9,10,13,0.74)", borderColor: "rgba(255,255,255,0.42)" },
    thumbPlayCircleWatched: { backgroundColor: "rgba(255,255,255,0.9)" },
    epNumBadgeOverlay: {
      position: "absolute",
      bottom: 4,
      right: 5,
      backgroundColor: "rgba(0,0,0,0.72)",
      borderRadius: 5,
      paddingHorizontal: 5,
      paddingVertical: 1,
    },
    epNumBadgeText: { fontSize: 10, fontFamily: "Cairo_800ExtraBold", color: "#fff" },
    info: { flex: 1, alignItems: "flex-end", gap: 2 },
    episodeActions: { flexDirection: "row", alignItems: "center", gap: 8 },
    epNumRow: { flexDirection: ROW_RTL, alignItems: "center", gap: 8 },
    epNum: { fontSize: 14, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary },
    watchedBadge: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 6,
      backgroundColor: "rgba(255,255,255,0.16)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.35)",
    },
    watchedBadgeText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: "#E4E6EB" },
    epTitleAr: { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.textPrimary, textAlign: "right" },
    epTitleOriginal: {
      fontSize: 11,
      fontFamily: "Cairo_400Regular",
      color: colors.textSecondary,
      textAlign: "right",
    },
    eyeBtn: {
      width: 36,
      height: 36,
      borderRadius: 11,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
    },
    eyeBtnWatched: { backgroundColor: "rgba(255,255,255,0.16)", borderColor: "rgba(255,255,255,0.45)" },
    tvContainer: { paddingHorizontal: 28 },
    tvFocusGuide: { flex: 1 },
    tvControls: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 8, gap: 7 },
    tvEpisodeQuickRow: { gap: 10, marginBottom: 4 },
    tvQuickWatchBtn: { minHeight: 40, maxWidth: 200, paddingHorizontal: 14, borderRadius: 12 },
    tvQuickWatchBtnText: { maxWidth: 170, fontSize: 12, lineHeight: 18 },
    tvRangeChip: { minHeight: 34, paddingHorizontal: 12, borderRadius: 16 },
    tvSeasonTab: { minWidth: 118, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 12 },
  });
}
