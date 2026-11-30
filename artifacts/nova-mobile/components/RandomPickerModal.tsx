import React, { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useColors } from "@/hooks/useColors";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";

type MediaBucket = "all" | "anime" | "manhwa" | "manga";

interface RandomPickItem {
  id: string;
  mediaType: "anime" | "manhwa" | "manga";
  title: string;
  romaji?: string;
  cover: string;
  score: number | null;
  episodes: number | null;
  year: number | null;
  format: string;
  genres: string[];
  synopsisAr: string;
  route: string;
}

const MEDIA_BUCKETS: { key: MediaBucket; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: "all", label: "الكل", icon: "sparkles-outline" },
  { key: "anime", label: "أنمي", icon: "tv-outline" },
  { key: "manhwa", label: "مانهوا", icon: "book-outline" },
  { key: "manga", label: "مانجا", icon: "library-outline" },
];

const GENRE_OPTIONS: { key: string; label: string }[] = [
  { key: "", label: "أي تصنيف" },
  { key: "Action", label: "أكشن" },
  { key: "Mystery", label: "غموض" },
  { key: "Fantasy", label: "فانتازيا" },
  { key: "Adventure", label: "مغامرات" },
  { key: "Romance", label: "رومانسي" },
  { key: "Comedy", label: "كوميديا" },
  { key: "Drama", label: "دراما" },
  { key: "Psychological", label: "نفسي" },
  { key: "Sci-Fi", label: "خيال علمي" },
  { key: "Supernatural", label: "خارق للطبيعة" },
  { key: "Thriller", label: "إثارة" },
  { key: "Horror", label: "رعب" },
  { key: "Sports", label: "رياضة" },
];

export function RandomPickerModal({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const colors = useColors();
  const router = useRouter();
  const [mediaType, setMediaType] = useState<MediaBucket>("all");
  const [genre, setGenre] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<RandomPickItem | null>(null);
  const seenIdsRef = useRef<string[]>([]);

  const rollRandom = useCallback(async (overrideType?: MediaBucket, overrideGenre?: string) => {
    const t = overrideType ?? mediaType;
    const g = overrideGenre !== undefined ? overrideGenre : genre;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      qs.set("mediaType", t);
      if (g) qs.set("genre", g);
      if (seenIdsRef.current.length > 0) {
        qs.set("exclude", seenIdsRef.current.slice(-25).join(","));
      }
      const resp = await secureFetch(`${getBaseUrl()}/api/discover/random?${qs.toString()}`);
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.item) {
        setError(data?.error || "تعذر جلب اقتراح عشوائي، حاول مجدداً");
      } else {
        const item = data.item as RandomPickItem;
        seenIdsRef.current = [...seenIdsRef.current.slice(-24), item.id];
        setPick(item);
      }
    } catch {
      setError("تحقق من اتصالك بالإنترنت وحاول مرة أخرى");
    } finally {
      setLoading(false);
    }
  }, [mediaType, genre]);

  const handleOpenPick = () => {
    if (!pick) return;
    onClose();
    if (pick.mediaType === "anime") {
      router.push(`/anime/${pick.id}` as any);
    } else {
      router.push({
        pathname: "/manga/[id]" as any,
        params: {
          id: pick.id,
          title: pick.title,
          cover: pick.cover,
          source: pick.mediaType,
        },
      });
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[s.sheet, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={s.headerRow}>
            <Pressable onPress={onClose} style={[s.closeBtn, { backgroundColor: colors.surfaceElevated }]}>
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </Pressable>
            <View style={{ flex: 1, alignItems: "flex-end" }}>
              <Text style={[s.title, { color: colors.textPrimary }]}>فاجئني بعمل</Text>
              <Text style={[s.subtitle, { color: colors.textMuted }]}>
                اختر النوع والتصنيف ودعنا نقترح لك عملاً رائعاً
              </Text>
            </View>
            <View style={[s.diceBadge, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }]}>
              <Ionicons name="dice-outline" size={22} color={colors.accent} />
            </View>
          </View>

          {/* Media Type Pills */}
          <View style={s.bucketRow}>
            {MEDIA_BUCKETS.map((b) => {
              const active = mediaType === b.key;
              return (
                <Pressable
                  key={b.key}
                  onPress={() => setMediaType(b.key)}
                  style={[
                    s.bucketBtn,
                    {
                      backgroundColor: active ? colors.button : colors.surfaceElevated,
                      borderColor: active ? colors.button : colors.border,
                    },
                  ]}
                >
                  <Ionicons name={b.icon} size={15} color={active ? colors.buttonText : colors.textSecondary} />
                  <Text style={[s.bucketLabel, { color: active ? colors.buttonText : colors.textPrimary }]}>
                    {b.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Genre Horizontal Chips */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.genreRow}
            style={{ maxHeight: 42, marginBottom: 12 }}
          >
            {GENRE_OPTIONS.map((g) => {
              const active = genre === g.key;
              return (
                <Pressable
                  key={g.key || "all"}
                  onPress={() => setGenre(g.key)}
                  style={[
                    s.genreChip,
                    {
                      backgroundColor: active ? colors.accentSurface : colors.card,
                      borderColor: active ? colors.accent : colors.border,
                    },
                  ]}
                >
                  <Text style={[s.genreText, { color: active ? colors.accent : colors.textSecondary }]}>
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
              <Text style={[s.loadingText, { color: colors.textSecondary }]}>جارٍ البحث عن عمل مميز لك...</Text>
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
                    {pick.title}
                  </Text>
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
                اضغط الزر بالأسفل لنختار لك أنمي أو مانهوا عشوائياً
              </Text>
            </View>
          )}

          {/* Action Buttons */}
          <View style={s.actionsRow}>
            {pick && !loading && (
              <Pressable onPress={handleOpenPick} style={[s.openBtn, { backgroundColor: colors.homeAccent }]}>
                <Ionicons name="play-circle-outline" size={19} color="#000" />
                <Text style={s.openBtnText}>افتح العمل</Text>
              </Pressable>
            )}
            <Pressable
              onPress={() => rollRandom()}
              disabled={loading}
              style={[s.rollBtn, { backgroundColor: colors.button, opacity: loading ? 0.65 : 1 }]}
            >
              <Ionicons name="shuffle" size={19} color={colors.buttonText} />
              <Text style={[s.rollBtnText, { color: colors.buttonText }]}>
                {pick ? "جرّب غيره" : "فاجئني الآن"}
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
    flexDirection: "row-reverse",
    gap: 8,
    marginBottom: 10,
  },
  bucketBtn: {
    flex: 1,
    flexDirection: "row-reverse",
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
  genreRow: {
    flexDirection: "row-reverse",
    gap: 7,
    paddingVertical: 2,
  },
  genreChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
    justifyContent: "center",
  },
  genreText: {
    fontFamily: "Cairo_600SemiBold",
    fontSize: 12,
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
    flexDirection: "row-reverse",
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
  pickDesc: {
    fontFamily: "Cairo_400Regular",
    fontSize: 12.5,
    lineHeight: 20,
    textAlign: "right",
    marginTop: 10,
  },
  actionsRow: {
    flexDirection: "row-reverse",
    gap: 10,
  },
  rollBtn: {
    flex: 1,
    flexDirection: "row-reverse",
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
    flexDirection: "row-reverse",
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
