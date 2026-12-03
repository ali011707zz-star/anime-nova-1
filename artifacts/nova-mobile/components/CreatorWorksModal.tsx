import React, { useEffect, useState } from "react";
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
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useColors } from "@/hooks/useColors";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";
import { getKnownArabicAnimeTitle } from "@/utils/arabicAnimeTitles";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { getPosterResizeMethod, upgradePosterUrl } from "@/utils/posterQualityLogic.mjs";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

interface CreatorWork {
  id: string;
  mediaType: "anime" | "manga";
  title: string;
  romaji?: string;
  cover: string;
  score: number | null;
  format?: string | null;
  episodes?: number | null;
  chapters?: number | null;
  year?: number | null;
}

interface Props {
  visible: boolean;
  onClose: () => void;
  mode: "studio" | "author";
  creatorName: string;
  studioId?: number | null;
}

export function CreatorWorksModal({ visible, onClose, mode, creatorName, studioId }: Props) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const colors = useColors();
  const { tv: tvMode } = useTvMetrics();
  const [loading, setLoading] = useState(false);
  const [resolvedName, setResolvedName] = useState(creatorName);
  const [creatorImage, setCreatorImage] = useState<string | null>(null);
  const [works, setWorks] = useState<CreatorWork[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible || (!creatorName && !studioId)) return;
    let active = true;
    setLoading(true);
    setError(null);
    setResolvedName(creatorName);
    setCreatorImage(null);
    setWorks([]);

    const qs = new URLSearchParams({ mode });
    if (studioId && studioId > 0) qs.set("studioId", String(studioId));
    if (creatorName) qs.set("name", creatorName);

    secureFetch(`${getBaseUrl()}/api/discover/creator-works?${qs.toString()}`)
      .then(async (r) => {
        if (!r.ok) throw new Error("fetch_failed");
        return r.json();
      })
      .then((d: any) => {
        if (!active) return;
        if (d?.creatorName) setResolvedName(d.creatorName);
        if (d?.creatorImage) setCreatorImage(d.creatorImage);
        setWorks(Array.isArray(d?.works) ? d.works : []);
      })
      .catch(() => {
        if (active) setError("تعذّر تحميل الأعمال حالياً");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [visible, mode, creatorName, studioId]);

  const handleOpenWork = (w: CreatorWork) => {
    onClose();
    if (w.mediaType === "anime") {
      router.push(`/anime/${w.id}` as any);
    } else {
      // Navigate to search pre-filled with the manga title so user opens the exact readable catalog entry
      router.push({ pathname: "/(tabs)/search", params: { q: w.title || w.romaji || "" } } as any);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View testID="nova-tv-modal-root" nativeID="nova-tv-modal-root" style={[st.container, { backgroundColor: colors.background, paddingTop: Math.max(insets.top, 12) }]}>
        {/* Header */}
        <View style={[st.header, { borderBottomColor: colors.border }]}>
          <Pressable onPress={onClose} focusable={tvMode} hasTVPreferredFocus={tvMode} style={({ focused }) => [st.backBtn, { backgroundColor: colors.surface, borderColor: colors.border }, tvMode && tvFocusStyle(focused)]}>
            <Ionicons name="close" size={20} color={colors.textPrimary} />
          </Pressable>
          <View style={{ flex: 1, alignItems: "flex-end" }}>
            <Text style={[st.badgeLabel, { color: colors.accent }]}>
              {mode === "studio" ? "أعمال الاستوديو" : "أعمال المؤلف / الرسام"}
            </Text>
            <Text style={[st.title, { color: colors.textPrimary }]} numberOfLines={1}>
              {resolvedName}
            </Text>
          </View>
          {creatorImage ? (
            <Image source={{ uri: creatorImage }} style={st.creatorAvatar} />
          ) : (
            <View style={[st.creatorAvatar, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }]}>
              <Ionicons
                name={mode === "studio" ? "film-outline" : "brush-outline"}
                size={20}
                color={colors.accent}
              />
            </View>
          )}
        </View>

        {loading ? (
          <View style={st.center}>
            <ActivityIndicator size="large" color={colors.accent} />
            <Text style={[st.centerText, { color: colors.textSecondary }]}>
              جارٍ جلب الأعمال...
            </Text>
          </View>
        ) : error ? (
          <View style={st.center}>
            <Ionicons name="alert-circle-outline" size={34} color={colors.textMuted} />
            <Text style={[st.centerText, { color: colors.textSecondary }]}>{error}</Text>
          </View>
        ) : works.length === 0 ? (
          <View style={st.center}>
            <Ionicons name="albums-outline" size={34} color={colors.textMuted} />
            <Text style={[st.centerText, { color: colors.textSecondary }]}>
              لم نعثر على أعمال أخرى مسجلة لهذا الاسم حالياً
            </Text>
          </View>
        ) : (
          <ScrollView contentContainerStyle={[st.grid, { paddingBottom: Math.max(insets.bottom + 24, 36) }]}>
            {works.map((w) => {
              const arTitle =
                w.mediaType === "anime"
                  ? getKnownArabicAnimeTitle(Number(w.id), w.title, w.romaji)
                  : "";
              return (
                <Pressable
                  key={`${w.mediaType}:${w.id}`}
                  onPress={() => handleOpenWork(w)}
                  focusable={tvMode}
                  style={({ focused }) => [st.card, tvMode && { width: "18.5%", borderRadius: 12, padding: 3 }, tvMode && tvFocusStyle(focused)]}
                >
                  <View style={st.posterWrap}>
                    {w.cover ? (
                      <Image source={{ uri: upgradePosterUrl(w.cover, { tvMode }) }} style={st.poster} resizeMethod={getPosterResizeMethod(tvMode)} />
                    ) : (
                      <View style={[st.poster, { backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" }]}>
                        <Ionicons name="image-outline" size={22} color={colors.textMuted} />
                      </View>
                    )}
                    {w.score ? (
                      <View style={st.scorePill}>
                        <Ionicons name="star" size={9} color="#fbbf24" />
                        <Text style={st.scoreText}>{(w.score / 10).toFixed(1)}</Text>
                      </View>
                    ) : null}
                    {w.year ? (
                      <View style={st.yearPill}>
                        <Text style={st.yearText}>{w.year}</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={[st.cardTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                    {arTitle || w.title || w.romaji}
                  </Text>
                  {arTitle && w.title && arTitle !== w.title ? (
                    <Text style={[st.cardSub, { color: colors.textMuted }]} numberOfLines={1}>
                      {w.title}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const st = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  creatorAvatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeLabel: {
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
  },
  title: {
    fontSize: 16.5,
    fontFamily: "Cairo_800ExtraBold",
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 28,
  },
  centerText: {
    fontSize: 13.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "center",
  },
  grid: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    paddingHorizontal: 14,
    paddingTop: 14,
    gap: 10,
  },
  card: {
    width: "31%",
    gap: 4,
    marginBottom: 8,
  },
  posterWrap: {
    width: "100%",
    aspectRatio: 0.7,
    borderRadius: 12,
    overflow: "hidden",
    backgroundColor: "#1e293b",
  },
  poster: {
    width: "100%",
    height: "100%",
  },
  scorePill: {
    position: "absolute",
    top: 5,
    left: 5,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    backgroundColor: "rgba(2,6,23,0.82)",
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 6,
  },
  scoreText: {
    color: "#ffffff",
    fontSize: 9.5,
    fontWeight: "800",
  },
  yearPill: {
    position: "absolute",
    bottom: 5,
    right: 5,
    backgroundColor: "rgba(2,6,23,0.78)",
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 5,
  },
  yearText: {
    color: "#cbd5e1",
    fontSize: 9,
    fontWeight: "700",
  },
  cardTitle: {
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
    lineHeight: 16,
  },
  cardSub: {
    fontSize: 10,
    textAlign: "right",
  },
});
