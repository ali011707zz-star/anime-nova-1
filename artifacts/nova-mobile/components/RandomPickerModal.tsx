import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  I18nManager,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useColors } from "@/hooks/useColors";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { getBaseUrl } from "@/utils/baseUrl";
import { secureFetch } from "@/utils/secureApi";
import { getKnownArabicAnimeTitle } from "@/utils/arabicAnimeTitles";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

type MediaBucket = "all" | "anime" | "manhwa" | "manga";

type RandomPick = {
  id: string;
  mediaType: "anime" | "manhwa" | "manga";
  title: string;
  titleAr?: string;
  romaji?: string;
  cover: string;
  score: number | null;
  episodes?: number | null;
  year?: number | null;
  genres?: string[];
  synopsisAr?: string;
  route?: string;
};

const MEDIA_BUCKETS: Array<{ key: MediaBucket; label: string; icon: keyof typeof Ionicons.glyphMap }> = [
  { key: "all", label: "الكل", icon: "sparkles-outline" },
  { key: "anime", label: "أنمي", icon: "tv-outline" },
  { key: "manhwa", label: "مانهوا", icon: "book-outline" },
  { key: "manga", label: "مانجا", icon: "library-outline" },
];

const GENRE_OPTIONS: Array<{ key: string; label: string }> = [
  { key: "", label: "أي تصنيف" },
  { key: "Action", label: "أكشن" },
  { key: "Mystery", label: "غموض" },
  { key: "Fantasy", label: "فانتازيا" },
  { key: "Adventure", label: "مغامرة" },
  { key: "Psychological", label: "نفسي" },
  { key: "Drama", label: "دراما" },
  { key: "Comedy", label: "كوميديا" },
  { key: "Romance", label: "رومانسي" },
  { key: "Sci-Fi", label: "خيال علمي" },
  { key: "Supernatural", label: "خارق للطبيعة" },
  { key: "Thriller", label: "إثارة" },
  { key: "Horror", label: "رعب" },
  { key: "Sports", label: "رياضة" },
];

type Props = {
  visible: boolean;
  onClose: () => void;
};

export function RandomPickerModal({ visible, onClose }: Props) {
  const colors = useColors();
  const router = useRouter();
  const { tv: tvMode } = useTvMetrics();
  const [bucket, setBucket] = useState<MediaBucket>(tvMode ? "anime" : "all");
  const [genre, setGenre] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<RandomPick | null>(null);
  const seenIdsRef = useRef<string[]>([]);

  const rollRandom = useCallback(
    async (overrideBucket?: MediaBucket, overrideGenre?: string) => {
      const targetBucket = overrideBucket ?? bucket;
      const targetGenre = overrideGenre ?? genre;
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams();
        qs.set("mediaType", targetBucket);
        if (targetGenre) qs.set("genre", targetGenre);
        if (seenIdsRef.current.length > 0) {
          qs.set("exclude", seenIdsRef.current.slice(-25).join(","));
        }
        const res = await secureFetch(`${getBaseUrl()}/api/discover/random?${qs.toString()}`);
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.item) {
          setError(data?.error || "تعذّر جلب اقتراح الآن، اضغط للمحاولة مرة أخرى");
          setPick(null);
          return;
        }
        const item = data.item as RandomPick;
        setPick(item);
        seenIdsRef.current = [...seenIdsRef.current.slice(-24), String(item.id)];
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
    if (pick.mediaType === "anime") {
      router.push({
        pathname: "/anime/[id]" as any,
        params: {
          id: pick.id,
          title: pick.romaji || pick.title,
          english: pick.title,
          ...(pick.cover ? { cover: pick.cover } : {}),
          ...(pick.episodes ? { episodes: String(pick.episodes) } : {}),
        },
      });
    } else {
      router.push({
        pathname: "/manga/[id]" as any,
        params: {
          id: pick.id,
          title: pick.titleAr || pick.title,
          cover: pick.cover,
          source: pick.mediaType === "manhwa" ? "manhwa" : "manga",
        },
      });
    }
  };

  const displayTitle = pick
    ? pick.titleAr ||
      (pick.mediaType === "anime"
        ? getKnownArabicAnimeTitle(Number(pick.id) || undefined, pick.title, pick.romaji) || pick.title
        : pick.title)
    : "";

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View testID="nova-tv-modal-root" nativeID="nova-tv-modal-root" style={s.backdrop}>
        <Pressable focusable={false} style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[s.sheet, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          {/* Header */}
          <View style={s.headerRow}>
            <Pressable
              onPress={onClose}
              focusable={tvMode}
              style={({ focused }) => [s.closeBtn, { backgroundColor: colors.surfaceElevated }, tvMode && tvFocusStyle(focused)]}
              hitSlop={10}
            >
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </Pressable>
            <View style={{ flex: 1, alignItems: "flex-end" }}>
              <Text style={[s.title, { color: colors.textPrimary }]}>اقتراحات ذكية</Text>
              <Text style={[s.subtitle, { color: colors.textMuted }]}>
                اختر النوع والتصنيف ودعنا نقترح لك عملاً رائعاً
              </Text>
            </View>
            <View style={[s.diceBadge, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }]}>
              <Ionicons name="sparkles" size={20} color={colors.accent} />
            </View>
          </View>

          {/* Media Type Selector */}
          {!tvMode && (
          <View style={s.bucketRow}>
            {MEDIA_BUCKETS.map((b) => {
              const active = bucket === b.key;
              return (
                <Pressable
                  key={b.key}
                  onPress={() => setBucket(b.key)}
                  focusable={tvMode}
                  style={({ focused }) => [
                    s.bucketBtn,
                    {
                      backgroundColor: active ? colors.button : colors.card,
                      borderColor: active ? colors.button : colors.border,
                    },
                    tvMode && tvFocusStyle(focused),
                  ]}
                >
                  <Ionicons name={b.icon} size={15} color={active ? colors.buttonText : colors.textSecondary} />
                  <Text style={[s.bucketLabel, { color: active ? colors.buttonText : colors.textSecondary }]}>
                    {b.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          )}

          {/* Genre Chips — ample height so Arabic letters never clip */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.genreRow}
            style={s.genreScroll}
          >
            {GENRE_OPTIONS.map((g) => {
              const active = genre === g.key;
              return (
                <Pressable
                  key={g.key || "all"}
                  onPress={() => setGenre(g.key)}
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
                    style={[s.genreText, { color: active ? colors.accent : colors.textSecondary }]}
                    numberOfLines={1}
                  >
                    {g.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {/* Result Area */}
          {loading ? (
            <View style={[s.resultBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <ActivityIndicator size="large" color={colors.accent} />
              <Text style={[s.loadingText, { color: colors.textSecondary }]}>جارٍ اختيار عمل مميز لك...</Text>
            </View>
          ) : error ? (
            <View style={[s.resultBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Ionicons name="alert-circle-outline" size={30} color={colors.destructive} />
              <Text style={[s.loadingText, { color: colors.textSecondary }]}>{error}</Text>
            </View>
          ) : pick ? (
            <View style={[s.pickCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={s.pickTop}>
                <View style={s.pickInfo}>
                  <View style={s.badgeRow}>
                    <View style={[s.typeTag, { backgroundColor: colors.accentSurface }]}>
                      <Text style={[s.typeTagText, { color: colors.accent }]}>
                        {pick.mediaType === "anime" ? "أنمي" : pick.mediaType === "manhwa" ? "مانهوا" : "مانجا"}
                      </Text>
                    </View>
                    {pick.score != null && (
                      <View style={s.scoreTag}>
                        <Ionicons name="star" size={12} color="#F59E0B" />
                        <Text style={[s.scoreText, { color: colors.textPrimary }]}>{pick.score}</Text>
                      </View>
                    )}
                    {pick.year != null && (
                      <Text style={[s.metaSmall, { color: colors.textMuted }]}>{pick.year}</Text>
                    )}
                  </View>
                  <Text style={[s.pickTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                    {displayTitle}
                  </Text>
                  {displayTitle !== pick.title && !!pick.title && (
                    <Text style={[s.pickOrigTitle, { color: colors.textMuted }]} numberOfLines={1}>
                      {pick.title}
                    </Text>
                  )}
                  {!!pick.episodes && (
                    <Text style={[s.metaSmall, { color: colors.textSecondary, marginTop: 4 }]}>
                      {pick.mediaType === "anime" ? `${pick.episodes} حلقة` : `${pick.episodes} فصل`}
                    </Text>
                  )}
                </View>
                {!!pick.cover && (
                  <Image source={{ uri: pick.cover }} style={s.pickCover} resizeMode="cover" />
                )}
              </View>
              {!!pick.synopsisAr && (
                <Text style={[s.pickDesc, { color: colors.textSecondary }]} numberOfLines={4}>
                  {pick.synopsisAr}
                </Text>
              )}
            </View>
          ) : (
            <View style={[s.resultBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Ionicons name="sparkles" size={34} color={colors.accent} />
              <Text style={[s.loadingText, { color: colors.textSecondary }]}>
                اضغط الزر بالأسفل لنقترح لك أنمي أو مانهوا مميزاً
              </Text>
            </View>
          )}

          {/* Action Buttons */}
          <View style={s.actionsRow}>
            {pick && !loading && (
              <Pressable
                onPress={handleOpenPick}
                focusable={tvMode}
                style={({ focused }) => [s.openBtn, { backgroundColor: colors.homeAccent }, tvMode && tvFocusStyle(focused)]}
              >
                <Ionicons name="play-circle-outline" size={19} color="#000" />
                <Text style={s.openBtnText}>افتح العمل</Text>
              </Pressable>
            )}
            <Pressable
              onPress={() => void rollRandom()}
              disabled={loading}
              focusable={tvMode}
              hasTVPreferredFocus={tvMode}
              style={({ focused }) => [s.rollBtn, { backgroundColor: colors.button, opacity: loading ? 0.65 : 1 }, tvMode && tvFocusStyle(focused)]}
            >
              <Ionicons name="shuffle" size={19} color={colors.buttonText} />
              <Text style={[s.rollBtnText, { color: colors.buttonText }]}>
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
  },
  subtitle: {
    fontFamily: "Cairo_400Regular",
    fontSize: 12,
  },
  bucketRow: {
    flexDirection: ROW_RTL,
    gap: 8,
    marginBottom: 10,
  },
  bucketBtn: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
  },
  bucketLabel: {
    fontFamily: "Cairo_700Bold",
    fontSize: 12,
  },
  genreScroll: {
    flexGrow: 0,
    marginBottom: 12,
  },
  genreRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    paddingVertical: 4,
  },
  genreChip: {
    minHeight: 38,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 11,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  genreText: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 12.5,
    lineHeight: 22,
  },
  resultBox: {
    minHeight: 150,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
    gap: 10,
    marginBottom: 14,
  },
  loadingText: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 13,
    textAlign: "center",
  },
  pickCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    marginBottom: 14,
  },
  pickTop: {
    flexDirection: "row",
    gap: 12,
    alignItems: "flex-start",
  },
  pickInfo: {
    flex: 1,
    alignItems: "flex-end",
  },
  pickCover: {
    width: 82,
    height: 116,
    borderRadius: 10,
    backgroundColor: "#18181B",
  },
  badgeRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    marginBottom: 6,
  },
  typeTag: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  typeTagText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 11,
  },
  scoreTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  scoreText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 12,
  },
  metaSmall: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 11,
  },
  pickTitle: {
    fontFamily: "Cairo_700Bold",
    fontSize: 16,
    textAlign: "right",
  },
  pickOrigTitle: {
    fontFamily: "Cairo_400Regular",
    fontSize: 11,
    textAlign: "right",
    marginTop: 1,
  },
  pickDesc: {
    fontFamily: "Cairo_400Regular",
    fontSize: 12.5,
    lineHeight: 21,
    textAlign: "right",
    marginTop: 10,
  },
  actionsRow: {
    flexDirection: ROW_RTL,
    gap: 10,
  },
  rollBtn: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingVertical: 13,
    borderRadius: 14,
  },
  rollBtnText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 14,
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
    fontFamily: "Cairo_700Bold",
    fontSize: 14,
    color: "#000000",
  },
});
