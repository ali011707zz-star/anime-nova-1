import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  ActivityIndicator,
  FlatList,
  I18nManager,
  Image,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TvFocusGuideView, TvPressable, tvFocusStyle, useTvMetrics } from "@/utils/tv";
import { getBaseUrl } from "@/utils/api";
import { useColors } from "@/hooks/useColors";
import { RewardedAdPrompt } from "@/components/RewardedAdPrompt";
import { catalogBadge } from "@/hooks/useDubbedCatalogFeed";
import { getStardimaProgressKey } from "@/utils/stardimaProgress";
import { CustomListPickerModal } from "@/components/CustomListPickerModal";
import {
  CustomListsFolderButton,
  DetailActionRow,
  SavedCustomListsBar,
} from "@/components/DetailActionRow";
import { UserRatingSheet } from "@/components/UserRatingSheet";
import { useApp } from "@/context/AppContext";

const Pressable = TvPressable;
const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";
const ROW_LTR = I18nManager.isRTL ? "row-reverse" : "row";
const ALIGN_RIGHT = I18nManager.isRTL ? "flex-start" : "flex-end";

type CatalogTitle = {
  id: string | number;
  provider_title_id: string;
  title: string;
  title_ar?: string | null;
  title_en?: string | null;
  media_type?: string;
  release_year?: number | null;
  episode_count?: number | null;
  poster_url?: string | null;
  genres?: string[];
  catalog_status?: string;
  classification?: {
    status?: string;
    localizationLabels?: string[];
    sourceTags?: string[];
    sourceCategories?: string[];
    contentFamilies?: string[];
    detailCheckedAt?: string | null;
  } | null;
};

type CatalogEpisode = {
  id: string | number;
  provider_episode_id: string;
  season_number: number;
  episode_number: number;
  episode_label?: string | null;
  title?: string | null;
  episode_status?: string | null;
};

type EpisodeProgress = { position: number; duration?: number };

function readParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] || "" : value || "";
}

function titleText(title?: CatalogTitle | null) {
  return title?.title_ar || title?.title || title?.title_en || "عنوان";
}

function classificationText(status?: string) {
  if (status === "classified") return "تصنيف مكتمل";
  if (status === "manually_reviewed") return "تمت مراجعته";
  if (status === "needs_review") return "بحاجة لمراجعة";
  if (status === "source_labeled") return "وسوم من المصدر";
  return "التصنيف غير مؤكد";
}

export default function StardimaTitleScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { tv: tvMode } = useTvMetrics();
  const topPad = Platform.OS === "web" ? 0 : insets.top;
  const params = useLocalSearchParams<{ providerTitleId?: string }>();
  const providerTitleId = readParam(params.providerTitleId);
  const styles = useMemo(() => StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.background },
    header: {
      minHeight: 54,
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 10,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    back: {
      width: 38,
      height: 38,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 11,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    heading: {
      flex: 1,
      color: colors.textPrimary,
      fontFamily: "Cairo_700Bold",
      fontSize: 15,
      textAlign: "right",
    },
    list: { flex: 1 },
    listContent: { paddingBottom: Math.max(insets.bottom, 20) + 30 },
    hero: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 14,
      padding: 16,
    },
    poster: {
      width: 100,
      aspectRatio: 2 / 3,
      borderRadius: 14,
      backgroundColor: colors.surfaceElevated,
    },
    heroInfo: { flex: 1, gap: 7, alignItems: ALIGN_RIGHT },
    title: {
      color: colors.textPrimary,
      fontFamily: "Cairo_800ExtraBold",
      fontSize: 17,
      lineHeight: 25,
      textAlign: "right",
    },
    meta: {
      color: colors.textSecondary,
      fontFamily: "Cairo_400Regular",
      fontSize: 11,
      lineHeight: 17,
      textAlign: "right",
    },
    badgeRail: { flexDirection: ROW_RTL, flexWrap: "wrap", gap: 6 },
    badge: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 12,
      backgroundColor: "rgba(16,185,129,0.16)",
      borderWidth: 1,
      borderColor: "rgba(16,185,129,0.35)",
    },
    badgeText: {
      color: "#10B981",
      fontFamily: "Cairo_700Bold",
      fontSize: 10,
    },
    sectionTitle: {
      color: colors.textPrimary,
      fontFamily: "Cairo_700Bold",
      fontSize: 14,
      textAlign: "right",
      paddingHorizontal: 16,
      paddingTop: 8,
      paddingBottom: 6,
    },
    seasonRail: { gap: 8, paddingHorizontal: 14, paddingBottom: 10, flexDirection: ROW_RTL },
    seasonButton: {
      minHeight: 36,
      justifyContent: "center",
      paddingHorizontal: 18,
      borderRadius: 22,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    seasonActive: { borderColor: "#10B981", backgroundColor: "#10B981" },
    seasonText: { color: colors.textSecondary, fontFamily: "Cairo_700Bold", fontSize: 12 },
    seasonTextActive: { color: "#fff", fontFamily: "Cairo_700Bold" },
    episodeRow: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 12,
      marginHorizontal: 14,
      marginVertical: 5,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },
    episodeThumb: {
      width: 96,
      height: 58,
      borderRadius: 10,
      overflow: "hidden",
      backgroundColor: colors.surfaceElevated,
      position: "relative",
    },
    episodePlayOverlay: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: "rgba(0,0,0,0.25)",
      alignItems: "center",
      justifyContent: "center",
    },
    episodePlayCircle: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: "rgba(16,185,129,0.92)",
      alignItems: "center",
      justifyContent: "center",
    },
    episodeNumBadge: {
      position: "absolute",
      bottom: 4,
      right: 5,
      backgroundColor: "rgba(0,0,0,0.75)",
      borderRadius: 6,
      paddingHorizontal: 5,
      paddingVertical: 1,
    },
    episodeNumText: {
      color: "#fff",
      fontSize: 9,
      fontFamily: "Cairo_700Bold",
    },
    episodeMain: { flex: 1, flexDirection: ROW_RTL, alignItems: "center", gap: 12 },
    episodeInfo: { flex: 1, alignItems: ALIGN_RIGHT, gap: 2 },
    episodeTitleRow: { flexDirection: ROW_RTL, alignItems: "center", gap: 8 },
    episodeTitle: {
      color: colors.textPrimary,
      fontFamily: "Cairo_700Bold",
      fontSize: 14,
      textAlign: "right",
    },
    watchedBadge: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 6,
      backgroundColor: "rgba(16,185,129,0.16)",
      borderWidth: 1,
      borderColor: "rgba(16,185,129,0.35)",
    },
    watchedBadgeText: {
      fontSize: 10,
      fontFamily: "Cairo_700Bold",
      color: "#10B981",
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
    eyeBtnWatched: {
      backgroundColor: "rgba(16,185,129,0.16)",
      borderColor: "rgba(16,185,129,0.45)",
    },
    episodeMeta: {
      color: colors.textSecondary,
      fontFamily: "Cairo_400Regular",
      fontSize: 11,
      textAlign: "right",
      marginTop: 2,
    },
    progressTrack: {
      height: 3,
      width: "100%",
      marginTop: 6,
      overflow: "hidden",
      borderRadius: 3,
      backgroundColor: colors.border,
    },
    progressFill: {
      height: "100%",
      borderRadius: 3,
      backgroundColor: "#10B981",
    },
    center: { alignItems: "center", justifyContent: "center", padding: 26, gap: 10 },
    stateText: {
      color: colors.textMuted,
      fontFamily: "Cairo_400Regular",
      fontSize: 12,
      textAlign: "center",
      lineHeight: 19,
    },
    retry: { color: colors.accent, fontFamily: "Cairo_700Bold", padding: 8 },
  }), [colors, insets.bottom]);

  const [title, setTitle] = useState<CatalogTitle | null>(null);
  const [episodes, setEpisodes] = useState<CatalogEpisode[]>([]);
  const [selectedSeason, setSelectedSeason] = useState<number | null>(null);
  const [episodeProgress, setEpisodeProgress] = useState<Record<string, EpisodeProgress>>({});
  const [watchedSet, setWatchedSet] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(true);
  const [showCustomLists, setShowCustomLists] = useState(false);
  const [showRating, setShowRating] = useState(false);
  const [myRating, setMyRating] = useState(0);
  const [savedToList, setSavedToList] = useState(false);
  const { customLists, getItemCustomListIds } = useApp();
  const savedCustomLists = customLists.filter((l) =>
    getItemCustomListIds(providerTitleId, "drama").includes(l.id),
  );
  const watchedStorageKey = `watched-stardima-${providerTitleId}-s${selectedSeason || 1}`;

  const toggleWatched = useCallback((epNum: number) => {
    if (!providerTitleId) return;
    setWatchedSet((prev) => {
      const next = new Set(prev);
      if (next.has(epNum)) next.delete(epNum);
      else next.add(epNum);
      void AsyncStorage.setItem(watchedStorageKey, JSON.stringify([...next])).catch(() => {});
      return next;
    });
  }, [providerTitleId, watchedStorageKey]);
  const [error, setError] = useState("");
  const requestRef = useRef<AbortController | null>(null);

  const loadTitle = useCallback(async () => {
    if (!providerTitleId) {
      setError("معرّف العنوان غير موجود.");
      setLoading(false);
      return;
    }
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setError("");
    try {
      const response = await fetch(
        `${getBaseUrl()}/api/source-catalog/titles/stardima_catalog/${encodeURIComponent(providerTitleId)}`,
        { signal: controller.signal },
      );
      if (!response.ok) throw new Error(response.status === 404 ? "العنوان غير موجود في الكتالوج." : "تعذر تحميل تفاصيل العنوان.");
      const data = await response.json() as { title?: CatalogTitle; episodes?: CatalogEpisode[] };
      if (controller.signal.aborted) return;
      const rows = Array.isArray(data.episodes) ? data.episodes : [];
      setTitle(data.title || null);
      setEpisodes(rows);
      const firstSeason = rows.length ? Math.min(...rows.map((episode) => Number(episode.season_number) || 1)) : 1;
      setSelectedSeason(firstSeason);
    } catch (loadError: any) {
      if (loadError?.name !== "AbortError" && !controller.signal.aborted) {
        setError(loadError?.message || "تعذر تحميل العنوان.");
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [providerTitleId]);

  useEffect(() => {
    if (!providerTitleId) return;
    AsyncStorage.getItem(`stardima-saved-${providerTitleId}`)
      .then((v) => setSavedToList(v === "1"))
      .catch(() => {});
    AsyncStorage.getItem(`stardima-rating-${providerTitleId}`)
      .then((v) => setMyRating(Number(v) || 0))
      .catch(() => {});
  }, [providerTitleId]);

  const toggleSavedToList = useCallback(async () => {
    const next = !savedToList;
    setSavedToList(next);
    try {
      if (next) await AsyncStorage.setItem(`stardima-saved-${providerTitleId}`, "1");
      else await AsyncStorage.removeItem(`stardima-saved-${providerTitleId}`);
    } catch {}
  }, [savedToList, providerTitleId]);

  const submitRating = useCallback(async (n: number) => {
    setMyRating(n);
    setShowRating(false);
    try {
      if (n > 0) await AsyncStorage.setItem(`stardima-rating-${providerTitleId}`, String(n));
      else await AsyncStorage.removeItem(`stardima-rating-${providerTitleId}`);
    } catch {}
  }, [providerTitleId]);

  useEffect(() => {
    void loadTitle();
    return () => {
      requestRef.current?.abort();
    };
  }, [loadTitle]);

  const orderedEpisodes = useMemo(
    () => [...episodes].sort((a, b) =>
      (Number(a.season_number) || 1) - (Number(b.season_number) || 1) ||
      (Number(a.episode_number) || 1) - (Number(b.episode_number) || 1),
    ),
    [episodes],
  );
  const seasons = useMemo(
    () => [...new Set(orderedEpisodes.map((episode) => Number(episode.season_number) || 1))]
      .sort((a, b) => a - b),
    [orderedEpisodes],
  );
  const visibleEpisodes = useMemo(
    () => orderedEpisodes.filter(
      (episode) => (Number(episode.season_number) || 1) === (selectedSeason || 1),
    ),
    [orderedEpisodes, selectedSeason],
  );

  useFocusEffect(useCallback(() => {
    let active = true;
    if (providerTitleId) {
      void AsyncStorage.getItem(watchedStorageKey).then((raw) => {
        if (!active) return;
        try {
          setWatchedSet(new Set(raw ? JSON.parse(raw) : []));
        } catch {
          setWatchedSet(new Set());
        }
      }).catch(() => {});
    }
    if (!providerTitleId || visibleEpisodes.length === 0) {
      setEpisodeProgress({});
      return () => { active = false; };
    }
    const keys = visibleEpisodes.map((episode) => getStardimaProgressKey(providerTitleId, episode.id));
    void AsyncStorage.multiGet(keys).then((entries) => {
      if (!active) return;
      const next: Record<string, EpisodeProgress> = {};
      entries.forEach(([key, value], index) => {
        if (!value) return;
        try {
          const parsed = JSON.parse(value) as EpisodeProgress;
          if (Number(parsed.position) > 0) {
            next[String(visibleEpisodes[index]?.id)] = {
              position: Number(parsed.position),
              duration: Number(parsed.duration) > 0 ? Number(parsed.duration) : undefined,
            };
            return;
          }
        } catch {
          const position = Number(value);
          if (position > 0) next[String(visibleEpisodes[index]?.id)] = { position };
        }
      });
      setEpisodeProgress(next);
    }).catch(() => {
      if (active) setEpisodeProgress({});
    });
    return () => { active = false; };
  }, [providerTitleId, visibleEpisodes]));

  const renderEpisode = ({ item, index }: { item: CatalogEpisode; index: number }) => {
    const episodeNumber = Number(item.episode_number) || index + 1;
    const isMovie = title?.media_type === "movie";
    const globalIndex = orderedEpisodes.findIndex((episode) => String(episode.id) === String(item.id));
    const previous = globalIndex > 0 ? orderedEpisodes[globalIndex - 1] : undefined;
    const next = globalIndex >= 0 ? orderedEpisodes[globalIndex + 1] : undefined;
    const progress = episodeProgress[String(item.id)];
    const progressPercent = progress?.duration
      ? Math.min(100, Math.max(0, (progress.position / progress.duration) * 100))
      : 0;
    const isEpWatched = watchedSet.has(episodeNumber) || progressPercent >= 90;

    return (
      <View
        style={[
          styles.episodeRow,
          { borderColor: isEpWatched ? "rgba(16,185,129,0.28)" : colors.border },
        ]}
      >
        <Pressable
          onPress={() => {
            if (providerTitleId) {
              setWatchedSet((prev) => {
                const nextSet = new Set(prev);
                nextSet.add(episodeNumber);
                void AsyncStorage.setItem(watchedStorageKey, JSON.stringify([...nextSet])).catch(() => {});
                return nextSet;
              });
            }
            router.push({
              pathname: "/stardima-servers" as any,
              params: {
                providerTitleId,
                episodeId: String(item.id || ""),
                episodeNumber: String(episodeNumber),
                seasonNumber: String(Number(item.season_number) || 1),
                episodeTitle: isMovie ? "الفيلم" : item.title || "",
                title: titleText(title),
                mediaType: isMovie ? "movie" : "series",
                poster: title?.poster_url || "",
                episodeIndex: String(Math.max(0, globalIndex)),
                totalEpisodes: String(orderedEpisodes.length),
                ...(previous ? {
                  prevEpisodeId: String(previous.id),
                  prevEpisodeNumber: String(Number(previous.episode_number) || 1),
                  prevSeasonNumber: String(Number(previous.season_number) || 1),
                  prevEpisodeTitle: previous.title || `الحلقة ${previous.episode_number}`,
                  prevEpisodeIndex: String(globalIndex - 1),
                } : {}),
                ...(next ? {
                  nextEpisodeId: String(next.id),
                  nextEpisodeNumber: String(Number(next.episode_number) || 1),
                  nextSeasonNumber: String(Number(next.season_number) || 1),
                  nextEpisodeTitle: next.title || `الحلقة ${next.episode_number}`,
                  nextEpisodeIndex: String(globalIndex + 1),
                } : {}),
              },
            });
          }}
          focusable={tvMode}
          accessibilityRole="button"
          accessibilityLabel={isMovie ? "عرض روابط مشاهدة الفيلم" : `عرض روابط الحلقة ${episodeNumber}`}
          style={({ pressed, focused }) => [
            styles.episodeMain,
            { opacity: pressed ? 0.78 : 1 },
            tvMode && focused && tvFocusStyle(true),
          ]}
        >
          <View style={styles.episodeThumb}>
            {title?.poster_url ? (
              <Image source={{ uri: title.poster_url }} style={StyleSheet.absoluteFill} resizeMode="cover" />
            ) : null}
            <View style={styles.episodePlayOverlay}>
              <View style={styles.episodePlayCircle}>
                <Ionicons
                  name={isEpWatched ? "checkmark" : "play"}
                  size={isEpWatched ? 15 : 12}
                  color="#fff"
                  style={isEpWatched ? undefined : { marginLeft: 1 }}
                />
              </View>
            </View>
            <View style={styles.episodeNumBadge}>
              <Text style={styles.episodeNumText}>{episodeNumber}</Text>
            </View>
          </View>
          <View style={styles.episodeInfo}>
            <View style={styles.episodeTitleRow}>
              <Text style={[styles.episodeTitle, tvMode && { fontSize: 16 }]}>
                {isMovie ? "تشغيل الفيلم" : item.title || `الحلقة ${episodeNumber}`}
              </Text>
              {isEpWatched ? (
                <View style={styles.watchedBadge}>
                  <Text style={styles.watchedBadgeText}>تمت المشاهدة</Text>
                </View>
              ) : null}
            </View>
            <Text style={[styles.episodeMeta, tvMode && { fontSize: 12 }]}>
              {isMovie
                ? "فيلم كامل"
                : `الموسم ${Number(item.season_number) || 1}`}
              {progress?.position ? ` · متابعة من ${Math.floor(progress.position / 60)} دقيقة` : ""}
            </Text>
            {progressPercent > 0 && progressPercent < 90 && !isEpWatched ? (
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${progressPercent}%` }]} />
              </View>
            ) : null}
          </View>
        </Pressable>
        <Pressable
          onPress={() => toggleWatched(episodeNumber)}
          focusable={tvMode}
          style={({ focused }) => [
            styles.eyeBtn,
            isEpWatched && styles.eyeBtnWatched,
            tvMode && focused && tvFocusStyle(true),
          ]}
          accessibilityRole="button"
          accessibilityLabel={isEpWatched ? `إلغاء مشاهدة الحلقة ${episodeNumber}` : `تحديد الحلقة ${episodeNumber} كمشاهدة`}
        >
          <Ionicons
            name={isEpWatched ? "eye-outline" : "eye-off-outline"}
            size={tvMode ? 17 : 16}
            color={isEpWatched ? "#10B981" : colors.textMuted}
          />
        </Pressable>
      </View>
    );
  };

  return (
    <View style={[styles.screen, { paddingTop: topPad }]}>
      <RewardedAdPrompt />
      <View style={[styles.header, { minHeight: tvMode ? 68 : 54 }]}>
        <Pressable
          onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)/browse" as any)}
          focusable={tvMode}
          nativeFocusOnly
          accessibilityRole="button"
          accessibilityLabel="رجوع"
          style={({ focused }) => [styles.back, tvMode && focused && tvFocusStyle(true)]}
        >
          <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
        </Pressable>
        <Text numberOfLines={1} style={[styles.heading, tvMode && { fontSize: 22 }]}>
          {titleText(title)}
        </Text>
        <CustomListsFolderButton
          tvMode={tvMode}
          savedCount={savedCustomLists.length}
          onPress={() => setShowCustomLists(true)}
        />
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#10B981" />
          <Text style={styles.stateText}>جارٍ تحميل العنوان والحلقات...</Text>
        </View>
      ) : error ? (
        <View style={styles.center}>
          <Ionicons name="cloud-offline-outline" size={32} color={colors.textMuted} />
          <Text style={styles.stateText}>{error}</Text>
          <Pressable onPress={() => void loadTitle()} accessibilityRole="button">
            <Text style={styles.retry}>إعادة المحاولة</Text>
          </Pressable>
        </View>
      ) : (
        <TvFocusGuideView autoFocus={tvMode} style={{ flex: 1 }}>
          <FlatList
            style={styles.list}
            data={visibleEpisodes}
            keyExtractor={(episode) => String(episode.id || episode.provider_episode_id)}
            renderItem={renderEpisode}
            contentContainerStyle={styles.listContent}
            initialNumToRender={8}
            maxToRenderPerBatch={6}
            updateCellsBatchingPeriod={40}
            windowSize={5}
            removeClippedSubviews={false}
            ListHeaderComponent={(
              <View>
                <View style={styles.hero}>
                  {title?.poster_url ? (
                    <Image source={{ uri: title.poster_url }} style={styles.poster} resizeMode="cover" />
                  ) : (
                    <View style={[styles.poster, { alignItems: "center", justifyContent: "center" }]}>
                      <Ionicons name={title?.media_type === "movie" ? "film-outline" : "tv-outline"} size={34} color={colors.textMuted} />
                    </View>
                  )}
                  <View style={styles.heroInfo}>
                    <Text style={[styles.title, tvMode && { fontSize: 24, lineHeight: 34 }]}>
                      {titleText(title)}
                    </Text>
                    <Text style={[styles.meta, tvMode && { fontSize: 15 }]}>
                      {title?.media_type === "movie" ? "فيلم" : "مسلسل"}
                      {title?.release_year ? ` · ${title.release_year}` : ""}
                      {episodes.length ? ` · ${episodes.length} ${title?.media_type === "movie" ? "رابط محتوى" : "حلقة"}` : ""}
                    </Text>
                    <View style={styles.badgeRail}>
                      {title && catalogBadge(title, "cartoon") ? (
                        <View style={styles.badge}>
                          <Text style={[styles.badgeText, tvMode && { fontSize: 13 }]}>
                            {catalogBadge(title, "cartoon")}
                          </Text>
                        </View>
                      ) : null}
                      <View style={styles.badge}>
                        <Text style={[styles.badgeText, tvMode && { fontSize: 13 }]}>
                          {classificationText(title?.classification?.status)}
                        </Text>
                      </View>
                    </View>
                  </View>
                </View>
                {/* ── Action row unified with Anime NOVA: التعليقات /
                    قائمتي / تقييمي. «قوائمي» is the folder in the header. ── */}
                <DetailActionRow
                  tvMode={tvMode}
                  onComments={() =>
                    router.push(
                      `/comments?tmdbId=${encodeURIComponent(`sd:${providerTitleId}`)}&type=drama&title=${encodeURIComponent(titleText(title))}` as any,
                    )
                  }
                  watchlist={{
                    icon: "bookmark-outline",
                    activeIcon: "bookmark",
                    label: "قائمتي",
                    active: savedToList,
                    activeColor: "#8B5CF6",
                    onPress: () => { void toggleSavedToList(); },
                  }}
                  myRating={myRating}
                  onRating={() => setShowRating(true)}
                />
                <SavedCustomListsBar
                  tvMode={tvMode}
                  listNames={savedCustomLists.map((l) => l.name)}
                  onPress={() => setShowCustomLists(true)}
                />
                {seasons.length > 1 ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.seasonRail}>
                    {seasons.map((season) => {
                      const selected = season === selectedSeason;
                      return (
                        <Pressable
                          key={season}
                          onPress={() => setSelectedSeason(season)}
                          focusable={tvMode}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          style={({ focused }) => [
                            styles.seasonButton,
                            selected && styles.seasonActive,
                            tvMode && focused && tvFocusStyle(true),
                          ]}
                        >
                          <Text style={[
                            styles.seasonText,
                            selected && styles.seasonTextActive,
                            tvMode && { fontSize: 14 },
                          ]}>
                            الموسم {season}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                ) : null}
                <Text style={[styles.sectionTitle, tvMode && { fontSize: 16 }]}>
                  {title?.media_type === "movie" ? "الفيلم" : `الحلقات (${visibleEpisodes.length})`}
                </Text>
              </View>
            )}
            ListEmptyComponent={(
              <View style={styles.center}>
                <Ionicons name="videocam-off-outline" size={28} color={colors.textMuted} />
                <Text style={styles.stateText}>لا توجد حلقات أو روابط مفهرسة لهذا العنوان حاليًا.</Text>
              </View>
            )}
          />
        </TvFocusGuideView>
      )}
      <UserRatingSheet
        visible={showRating}
        tvMode={tvMode}
        myRating={myRating}
        onSelect={(n) => { void submitRating(n); }}
        onClose={() => setShowRating(false)}
      />
      <CustomListPickerModal
        visible={showCustomLists}
        onClose={() => setShowCustomLists(false)}
        item={providerTitleId ? {
          itemId: providerTitleId,
          mediaType: "drama",
          title: title?.title_en || titleText(title),
          titleAr: titleText(title),
          cover: title?.poster_url || "",
          score: null,
          route: `/stardima-title?providerTitleId=${encodeURIComponent(providerTitleId)}`,
        } : null}
      />
    </View>
  );
}
