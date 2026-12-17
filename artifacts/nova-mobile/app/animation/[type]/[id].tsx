import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  View,
  Text,
  ActivityIndicator,
  StyleSheet,
  Platform,
  I18nManager,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getBaseUrl } from "@/utils/api";
import { fetchWithTimeout } from "@/utils/fetchTimeout";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { useColors } from "@/hooks/useColors";
import { DubbedRichDetailsView, type RichCharacter } from "@/components/DubbedRichDetailsView";

const IMG_W = "https://image.tmdb.org/t/p/w500";
const IMG_O = "https://image.tmdb.org/t/p/original";
const ROW_RTL = (I18nManager.isRTL ? "row" : "row-reverse") as "row" | "row-reverse";

const GENRE_AR: Record<number, string> = {
  16: "رسوم متحركة",
  28: "أكشن",
  12: "مغامرة",
  35: "كوميدي",
  80: "جريمة",
  99: "وثائقي",
  18: "دراما",
  10751: "عائلي",
  14: "فانتازيا",
  36: "تاريخي",
  27: "رعب",
  10402: "موسيقى",
  9648: "غموض",
  10749: "رومانسي",
  878: "خيال علمي",
  10770: "تلفزيوني",
  53: "إثارة",
  10752: "حرب",
  37: "غرب",
};

function hasArabicText(text: string | null | undefined): boolean {
  if (!text) return false;
  return (text.match(/[\u0600-\u06FF]/g) || []).length >= 8;
}

export default function AnimationDetailScreen() {
  const colors = useColors();
  const { type, id, autoPlay } = useLocalSearchParams<{ type: string; id: string; autoPlay?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { tv: tvMode } = useTvMetrics();

  const [detail, setDetail] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [descAr, setDescAr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const saveKey = `anim-saved-${type}-${id}`;

  useEffect(() => {
    if (!id || !type) return;
    setLoading(true);
    setDescAr(null);

    let cancelled = false;
    const ctrl = new AbortController();

    AsyncStorage.getItem(saveKey)
      .then((v) => {
        if (!cancelled) setSaved(v === "1");
      })
      .catch(() => {});

    const base = getBaseUrl();
    const detailCacheKey = `anim-detail-${type}-${id}`;
    const DETAIL_TTL = 2 * 60 * 60 * 1000;

    const processDetail = async (d: any) => {
      if (cancelled) return;
      setDetail(d);
      setLoading(false);
      const overview = (d.overview || "").trim();
      if (!overview) return;
      if (hasArabicText(overview)) {
        setDescAr(overview);
        return;
      }
      const descCacheKey = `anim-desc-ar-${type}-${id}`;
      try {
        const cachedDesc = await AsyncStorage.getItem(descCacheKey);
        if (cancelled) return;
        if (cachedDesc && hasArabicText(cachedDesc)) {
          setDescAr(cachedDesc);
          return;
        }
      } catch {}
      try {
        const r2 = await fetch(
          `${base}/api/anime/translate?text=${encodeURIComponent(overview.slice(0, 650))}`,
          { signal: ctrl.signal },
        );
        const d2 = await r2.json();
        if (cancelled) return;
        if (d2?.translated && hasArabicText(d2.translated)) {
          setDescAr(d2.translated);
          AsyncStorage.setItem(descCacheKey, d2.translated).catch(() => {});
        }
      } catch {}
    };

    (async () => {
      try {
        const raw = await AsyncStorage.getItem(detailCacheKey);
        if (raw && !cancelled) {
          const { data, ts } = JSON.parse(raw);
          if (Date.now() - ts < DETAIL_TTL && data?.id) {
            await processDetail(data);
          }
        }
      } catch {}

      if (cancelled) return;
      try {
        const r = await fetchWithTimeout(`${base}/api/animation/detail?type=${type}&id=${id}`, { signal: ctrl.signal }, 10000);
        const d = await r.json();
        if (d?.id && !cancelled) {
          await processDetail(d);
          AsyncStorage.setItem(detailCacheKey, JSON.stringify({ data: d, ts: Date.now() })).catch(() => {});
        } else if (!cancelled) {
          setLoading(false);
        }
      } catch (e: any) {
        if (!cancelled && e?.name !== "AbortError") setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [type, id, saveKey]);

  const toggleSave = useCallback(async () => {
    const next = !saved;
    setSaved(next);
    try {
      if (next) await AsyncStorage.setItem(saveKey, "1");
      else await AsyncStorage.removeItem(saveKey);
    } catch {}
  }, [saved, saveKey]);

  const getWatchUrl = useCallback(() => {
    const title = encodeURIComponent(
      detail?.original_title || detail?.original_name || detail?.title || detail?.name || "",
    );
    const poster = encodeURIComponent(detail?.poster_path ? `${IMG_W}${detail.poster_path}` : "");
    return `/animation/watch?id=${id}&type=${type}&ep=1&season=1&title=${title}&poster=${poster}`;
  }, [detail, id, type]);

  const autoPlayAnimRef = React.useRef<string | null>(null);
  useEffect(() => {
    if (autoPlay !== "1" || !detail) return;
    const key = `${type}:${id}`;
    if (autoPlayAnimRef.current === key) return;
    autoPlayAnimRef.current = key;
    router.replace(getWatchUrl() as any);
  }, [autoPlay, detail, type, id, router, getWatchUrl]);

  const getEpisodesUrl = useCallback(
    () => `/animation/episodes?id=${id}&type=${type}&season=1`,
    [id, type],
  );

  const handleBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)/animations" as any);
  }, [router]);

  const characters = useMemo<RichCharacter[]>(() => {
    const cast = (detail?.credits?.cast || detail?.aggregate_credits?.cast || []).slice(0, 14);
    return cast.map((c: any, idx: number) => ({
      id: String(c.id || idx),
      name: c.name || "",
      characterName: c.character || c.roles?.[0]?.character || "",
      role: idx < 6 ? "MAIN" : "SUPPORTING",
      image: c.profile_path ? `https://image.tmdb.org/t/p/w185${c.profile_path}` : null,
    }));
  }, [detail]);

  if (loading && !detail) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background, paddingTop: Platform.OS === "web" ? 0 : insets.top }]}>
        <View style={[styles.topBar, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
          <Pressable
            onPress={handleBack}
            focusable={tvMode}
            style={({ focused }) => [
              styles.topBarBack,
              { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.topBarTitle, { color: colors.textPrimary }]}>التفاصيل</Text>
          <View style={{ width: 38 }} />
        </View>
        <View style={styles.center}>
          <ActivityIndicator color="#0EA5E9" size="large" />
          <Text style={[styles.loadingText, { color: colors.textSecondary }]}>جاري تحميل التفاصيل…</Text>
        </View>
      </View>
    );
  }

  if (!detail) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background, paddingTop: Platform.OS === "web" ? 0 : insets.top }]}>
        <View style={[styles.topBar, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
          <Pressable
            onPress={handleBack}
            focusable={tvMode}
            style={({ focused }) => [
              styles.topBarBack,
              { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.topBarTitle, { color: colors.textPrimary }]}>التفاصيل</Text>
          <View style={{ width: 38 }} />
        </View>
        <View style={styles.center}>
          <Ionicons name="film-outline" size={48} color={colors.textMuted} />
          <Text style={[styles.loadingText, { color: colors.textSecondary }]}>لم يتم العثور على البيانات</Text>
        </View>
      </View>
    );
  }

  const isTV = type === "tv";
  const displayTitle = detail.title || detail.name || detail.original_title || detail.original_name || "—";
  const englishTitle = detail.original_title || detail.original_name || null;
  const year = (detail.release_date || detail.first_air_date || "").slice(0, 4) || null;
  const runtime = detail.runtime || detail.episode_run_time?.[0] || null;
  const score = typeof detail.vote_average === "number" && detail.vote_average > 0 ? detail.vote_average : null;
  const voteCount = typeof detail.vote_count === "number" && detail.vote_count > 0 ? detail.vote_count : null;
  const genresAr = (detail.genres || []).map((g: any) => GENRE_AR[g.id] || g.name).filter(Boolean);
  const studio = (detail.production_companies || [])
    .slice(0, 2)
    .map((c: any) => c.name)
    .filter(Boolean)
    .join(" · ") || null;
  const trailerKey =
    (detail.videos?.results || []).find(
      (v: any) => v.site === "YouTube" && (v.type === "Trailer" || v.type === "Teaser"),
    )?.key || null;

  return (
    <DubbedRichDetailsView
      alertBellProps={id ? {
        contentKind: "animation",
        contentKey: `${isTV ? "tv" : "movie"}:${id}`,
        title: englishTitle || displayTitle,
        titleAr: displayTitle,
        posterUrl: detail.poster_path ? `${IMG_W}${detail.poster_path}` : null,
      } : null}
      title={displayTitle}
      titleEn={englishTitle}
      poster={detail.poster_path ? `${IMG_W}${detail.poster_path}` : null}
      backdrop={detail.backdrop_path ? `${IMG_O}${detail.backdrop_path}` : detail.poster_path ? `${IMG_W}${detail.poster_path}` : null}
      sectionLabel="أنيميشن"
      mediaType={isTV ? "tv" : "movie"}
      localOverviewAr={descAr && hasArabicText(descAr) ? descAr : null}
      localYear={year}
      localGenresAr={genresAr}
      localScore={score}
      localVoteCount={voteCount}
      localRuntimeMin={runtime}
      localStudio={studio}
      localTrailerYoutubeId={trailerKey}
      localCharacters={characters}
      skipRemoteMeta={Boolean(descAr && hasArabicText(descAr) && trailerKey && characters.length > 0)}
      seasonsCount={isTV ? Math.max(1, Number(detail.number_of_seasons || 1)) : 1}
      episodesCount={isTV ? Number(detail.number_of_episodes || 0) : 1}
      isFavorite={saved}
      favoriteLabel={saved ? "محفوظ" : "قائمتي"}
      ratingStorageKey={`anim:${type}:${id}`}
      onToggleFavorite={() => void toggleSave()}
      onWatchNow={() => router.push(getWatchUrl() as any)}
      onOpenEpisodes={() => router.push((isTV ? getEpisodesUrl() : getWatchUrl()) as any)}
      onBack={handleBack}
    />
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: {
    height: 54,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
  },
  topBarBack: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  topBarTitle: {
    flex: 1,
    textAlign: "right",
    fontSize: 15,
    fontFamily: "Cairo_800ExtraBold",
  },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
  loadingText: { fontSize: 13, fontFamily: "Cairo_600SemiBold" },
});
