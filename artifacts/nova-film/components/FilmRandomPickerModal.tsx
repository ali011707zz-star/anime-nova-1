import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  I18nManager,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafePosterImage } from "@/components/SafePosterImage";
import { useColors } from "@/hooks/useColors";
import { fetchFilmBrowse } from "@/utils/filmApi";
import type { FilmSummary } from "@/utils/filmCatalog";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

type BucketKey = "all" | "movie" | "series" | "kdrama" | "animation";

const BUCKETS: Array<{
  key: BucketKey;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  category: string;
  typeLabel: string;
}> = [
  { key: "all", label: "الكل", icon: "sparkles-outline", category: "all", typeLabel: "عمل" },
  { key: "movie", label: "أفلام", icon: "film-outline", category: "movie", typeLabel: "فيلم" },
  { key: "series", label: "مسلسلات", icon: "tv-outline", category: "series", typeLabel: "مسلسل" },
  { key: "kdrama", label: "دراما كورية", icon: "heart-outline", category: "kdrama", typeLabel: "دراما كورية" },
  { key: "animation", label: "أنميشن", icon: "color-palette-outline", category: "animation", typeLabel: "أنميشن" },
];

const GENRE_OPTIONS = [
  "الكل",
  "أكشن",
  "دراما",
  "كوميديا",
  "رومانسي",
  "إثارة",
  "غموض",
  "رعب",
  "خيال علمي",
  "فانتازيا",
  "جريمة",
  "عائلي",
];

type Props = {
  visible: boolean;
  onClose: () => void;
};

/**
 * «اقتراحات» — same idea as Anime NOVA's RandomPickerModal (bucket +
 * genre chips, one random pick, "اقتراح آخر" / "افتح العمل"), with
 * film/drama content served by the existing film catalog browse API.
 */
export function FilmRandomPickerModal({ visible, onClose }: Props) {
  const colors = useColors();
  const router = useRouter();
  const { tv: tvMode } = useTvMetrics();
  const [bucket, setBucket] = useState<BucketKey>("all");
  const [genre, setGenre] = useState<string>("الكل");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<FilmSummary | null>(null);
  const seenIdsRef = useRef<string[]>([]);

  const rollRandom = useCallback(
    async (overrideBucket?: BucketKey, overrideGenre?: string) => {
      const targetBucket = BUCKETS.find((b) => b.key === (overrideBucket ?? bucket)) || BUCKETS[0];
      const targetGenre = overrideGenre ?? genre;
      setLoading(true);
      setError(null);
      try {
        const seen = new Set(seenIdsRef.current);
        let pool: FilmSummary[] = [];
        // A random early page keeps picks varied without deep paging;
        // fall back to page 1 when a genre page comes back empty.
        const pages = [1 + Math.floor(Math.random() * 4), 1];
        for (const page of pages) {
          const res = await fetchFilmBrowse({
            category: targetBucket.category,
            genre: targetGenre,
            sort: Math.random() < 0.5 ? "popularity" : "rating",
            page,
          });
          pool = (res.results || []).filter((item) => item && item.id && item.posterUrl);
          if (pool.length > 0) break;
        }
        const fresh = pool.filter((item) => !seen.has(`${item.tmdbType}:${item.id}`));
        const choices = fresh.length > 0 ? fresh : pool;
        if (choices.length === 0) {
          setError("تعذّر جلب اقتراح الآن، اضغط للمحاولة مرة أخرى");
          setPick(null);
          return;
        }
        const item = choices[Math.floor(Math.random() * choices.length)];
        setPick(item);
        seenIdsRef.current = [...seenIdsRef.current.slice(-24), `${item.tmdbType}:${item.id}`];
      } catch {
        setError("تعذّر الاتصال بالخادم، حاول مرة أخرى");
      } finally {
        setLoading(false);
      }
    },
    [bucket, genre],
  );

  useEffect(() => {
    if (visible && !pick && !loading) {
      void rollRandom();
    }
  }, [visible, pick, loading, rollRandom]);

  const handleOpenPick = () => {
    if (!pick) return;
    onClose();
    router.push({
      pathname: "/film/[id]" as any,
      params: { id: String(pick.id), type: pick.tmdbType, title: pick.titleAr },
    });
  };

  const bucketLabel =
    BUCKETS.find((b) => b.key === bucket)?.typeLabel || "عمل";

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.backdrop} testID={tvMode && visible ? "nova-tv-modal-root" : undefined} nativeID={tvMode && visible ? "nova-tv-modal-root" : undefined}>
        <Pressable focusable={false} style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[s.sheet, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={s.headerRow}>
            <Pressable
              onPress={onClose}
              focusable={tvMode}
              style={({ focused }) => [
                s.closeBtn,
                { backgroundColor: colors.surfaceElevated },
                tvMode && tvFocusStyle(focused),
              ]}
              hitSlop={10}
            >
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </Pressable>
            <View style={{ flex: 1, alignItems: "flex-end" }}>
              <Text style={[s.title, { color: colors.textPrimary }]}>اقتراحات ذكية</Text>
              <Text style={[s.subtitle, { color: colors.textMuted }]}>
                اختر النوع والتصنيف ودعنا نقترح لك فيلماً أو مسلسلاً رائعاً
              </Text>
            </View>
            <View
              style={[
                s.diceBadge,
                { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
              ]}
            >
              <Ionicons name="sparkles" size={20} color={colors.accent} />
            </View>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.bucketRow}
            style={s.bucketScroll}
          >
            {BUCKETS.map((b) => {
              const active = bucket === b.key;
              return (
                <Pressable
                  key={b.key}
                  onPress={() => setBucket(b.key)}
                  focusable={tvMode}
                  style={({ focused }) => [
                    s.bucketBtn,
                    {
                      backgroundColor: active ? colors.accentSurface : colors.card,
                      borderColor: active ? colors.accent : colors.border,
                    },
                    tvMode && tvFocusStyle(focused),
                  ]}
                >
                  <Ionicons
                    name={b.icon}
                    size={15}
                    color={active ? colors.accent : colors.textSecondary}
                  />
                  <Text
                    style={[
                      s.bucketLabel,
                      { color: active ? colors.accent : colors.textSecondary },
                    ]}
                    numberOfLines={1}
                  >
                    {b.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.genreRow}
            style={s.genreScroll}
          >
            {GENRE_OPTIONS.map((g) => {
              const active = genre === g;
              return (
                <Pressable
                  key={g}
                  onPress={() => setGenre(g)}
                  focusable={tvMode}
                  style={({ focused }) => [
                    s.genreChip,
                    {
                      backgroundColor: active ? colors.accentSurface : colors.card,
                      borderColor: active ? colors.accent : colors.border,
                    },
                    tvMode && tvFocusStyle(focused),
                  ]}
                >
                  <Text
                    style={[
                      s.genreText,
                      { color: active ? colors.accent : colors.textSecondary },
                    ]}
                    numberOfLines={1}
                  >
                    {g === "الكل" ? "أي تصنيف" : g}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {loading ? (
            <View style={[s.resultBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <ActivityIndicator size="large" color={colors.accent} />
              <Text style={[s.loadingText, { color: colors.textSecondary }]}>
                جارٍ اختيار عمل مميز لك...
              </Text>
            </View>
          ) : error ? (
            <View style={[s.resultBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Ionicons name="alert-circle-outline" size={30} color="#F87171" />
              <Text style={[s.loadingText, { color: colors.textSecondary }]}>{error}</Text>
            </View>
          ) : pick ? (
            <View style={[s.pickCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={s.pickTop}>
                <View style={s.pickInfo}>
                  <View style={s.badgeRow}>
                    <View style={[s.typeTag, { backgroundColor: colors.accentSurface }]}>
                      <Text style={[s.typeTagText, { color: colors.accent }]}>
                        {pick.categoryLabel || bucketLabel}
                      </Text>
                    </View>
                    {pick.imdbRating ? (
                      <View style={s.scoreTag}>
                        <Ionicons name="star" size={12} color="#F59E0B" />
                        <Text style={[s.scoreText, { color: colors.textPrimary }]}>
                          {Number(pick.imdbRating).toFixed(1)}
                        </Text>
                      </View>
                    ) : null}
                    {pick.year ? (
                      <Text style={[s.metaSmall, { color: colors.textMuted }]}>{pick.year}</Text>
                    ) : null}
                  </View>
                  <Text style={[s.pickTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                    {pick.titleAr}
                  </Text>
                  {pick.titleEn && pick.titleEn.trim() !== pick.titleAr.trim() ? (
                    <Text style={[s.pickOrigTitle, { color: colors.textMuted }]} numberOfLines={1}>
                      {pick.titleEn}
                    </Text>
                  ) : null}
                  {pick.genres?.length ? (
                    <Text style={[s.metaSmall, { color: colors.textSecondary, marginTop: 4 }]}>
                      {pick.genres.slice(0, 3).join(" · ")}
                    </Text>
                  ) : null}
                </View>
                {pick.posterUrl ? (
                  <SafePosterImage uri={pick.posterUrl} style={s.pickCover} resizeMode="cover" />
                ) : null}
              </View>
              {pick.overviewAr ? (
                <Text style={[s.pickDesc, { color: colors.textSecondary }]} numberOfLines={4}>
                  {pick.overviewAr}
                </Text>
              ) : null}
            </View>
          ) : (
            <View style={[s.resultBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Ionicons name="sparkles" size={34} color={colors.accent} />
              <Text style={[s.loadingText, { color: colors.textSecondary }]}>
                اضغط الزر بالأسفل لنقترح لك فيلماً أو مسلسلاً مميزاً
              </Text>
            </View>
          )}

          <View style={s.actionsRow}>
            {pick && !loading ? (
              <Pressable
                onPress={handleOpenPick}
                focusable={tvMode}
                style={({ focused }) => [
                  s.openBtn,
                  { backgroundColor: colors.homeAccent },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons name="play-circle-outline" size={19} color="#FFFFFF" />
                <Text style={s.openBtnText}>افتح العمل</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => void rollRandom()}
              disabled={loading}
              focusable={tvMode}
              hasTVPreferredFocus={tvMode}
              style={({ focused }) => [
                s.rollBtn,
                { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder, opacity: loading ? 0.65 : 1 },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="shuffle" size={19} color={colors.accent} />
              <Text style={[s.rollBtnText, { color: colors.accent }]}>
                {pick ? "اقتراح آخر" : "اقترح لي عملاً"}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.68)",
    justifyContent: "flex-end",
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 28,
    maxHeight: "92%",
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 14,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  diceBadge: {
    width: 42,
    height: 42,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    fontFamily: "Cairo_700Bold",
    fontSize: 18,
    lineHeight: 26,
  },
  subtitle: {
    fontFamily: "Cairo_400Regular",
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right",
  },
  bucketScroll: { flexGrow: 0, marginBottom: 10 },
  bucketRow: {
    flexDirection: ROW_RTL,
    gap: 8,
    paddingHorizontal: 2,
  },
  bucketBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 13,
    borderWidth: 1,
  },
  bucketLabel: {
    fontFamily: "Cairo_700Bold",
    fontSize: 12.5,
    lineHeight: 19,
  },
  genreScroll: { flexGrow: 0, marginBottom: 14 },
  genreRow: {
    flexDirection: ROW_RTL,
    gap: 8,
    paddingHorizontal: 2,
  },
  genreChip: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  genreText: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 12,
    lineHeight: 18,
  },
  resultBox: {
    borderWidth: 1,
    borderRadius: 18,
    paddingVertical: 34,
    paddingHorizontal: 18,
    alignItems: "center",
    gap: 12,
    marginBottom: 14,
  },
  loadingText: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 13,
    lineHeight: 20,
    textAlign: "center",
  },
  pickCard: {
    borderWidth: 1,
    borderRadius: 18,
    padding: 14,
    marginBottom: 14,
  },
  pickTop: {
    flexDirection: ROW_RTL,
    gap: 14,
  },
  pickInfo: {
    flex: 1,
    minWidth: 0,
    alignItems: "flex-end",
  },
  badgeRow: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginBottom: 6,
  },
  typeTag: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
  },
  typeTagText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 11,
    lineHeight: 17,
  },
  scoreTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  scoreText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 12,
    lineHeight: 18,
  },
  metaSmall: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 11.5,
    lineHeight: 17,
  },
  pickTitle: {
    fontFamily: "Cairo_800ExtraBold",
    fontSize: 17,
    lineHeight: 25,
    textAlign: "right",
  },
  pickOrigTitle: {
    fontFamily: "Cairo_400Regular",
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right",
  },
  pickCover: {
    width: 92,
    height: 134,
    borderRadius: 12,
  },
  pickDesc: {
    fontFamily: "Cairo_400Regular",
    fontSize: 12.5,
    lineHeight: 20,
    textAlign: "right",
    marginTop: 10,
  },
  actionsRow: {
    flexDirection: ROW_RTL,
    gap: 10,
  },
  openBtn: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingVertical: 13,
    borderRadius: 14,
  },
  openBtnText: {
    color: "#FFFFFF",
    fontFamily: "Cairo_800ExtraBold",
    fontSize: 13.5,
    lineHeight: 20,
  },
  rollBtn: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingVertical: 13,
    borderRadius: 14,
    borderWidth: 1,
  },
  rollBtnText: {
    fontFamily: "Cairo_800ExtraBold",
    fontSize: 13.5,
    lineHeight: 20,
  },
});
