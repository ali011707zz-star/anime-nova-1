import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, I18nManager, ScrollView, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { useApp } from "@/context/AppContext";
import { TvPressable as Pressable, useTvMetrics, tvFocusStyle } from "@/utils/tv";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";
import {
  loadFilmProfileStats,
  mergeProfileStats,
  type ProfileWatchStats,
} from "@/utils/profileWatchStats";
import { AchievementsPanel } from "@/components/AchievementsPanel";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

/**
 * NOVA FILM profile statistics (film scope only): local film/drama/animation
 * activity merged with the film account's server stats.
 */
export default function FilmProfileStatsScreen() {
  const colors = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { tv: tvMode } = useTvMetrics();
  const { watchHistory, favorites, currentUser } = useApp();
  const [stats, setStats] = useState<ProfileWatchStats | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const local = await loadFilmProfileStats({ watchHistory, favorites });
      let merged = local;
      if (currentUser) {
        try {
          const r = await secureFetch(`${getBaseUrl()}/api/user/profile-stats`);
          if (r.ok) {
            const d: any = await r.json().catch(() => null);
            if (d?.stats) merged = mergeProfileStats(local, d.stats);
          }
        } catch {}
      }
      setStats(merged);
    } finally {
      setLoading(false);
    }
  }, [watchHistory, favorites, currentUser]);

  useEffect(() => {
    void load();
  }, [load]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const cards: Array<{ icon: string; label: string; value: number; color: string }> = stats
    ? [
        { icon: "time-outline", label: "ساعات المشاهدة", value: stats.watchTime.totalHours, color: "#38BDF8" },
        { icon: "play-circle-outline", label: "حلقات وأفلام", value: stats.episodesWatched, color: "#A78BFA" },
        { icon: "film-outline", label: "أفلام شاهدتها", value: stats.moviesWatched, color: "#F59E0B" },
        { icon: "albums-outline", label: "أعمال شاهدتها", value: stats.worksCount, color: "#34D399" },
        { icon: "tv-outline", label: "مسلسلات ودراما", value: stats.seriesCount, color: "#F472B6" },
        { icon: "sparkles-outline", label: "أعمال أنيميشن", value: stats.animationCount, color: "#22D3EE" },
        { icon: "heart-outline", label: "المفضلة", value: stats.favoritesCount, color: "#EF4444" },
        { icon: "checkmark-done-outline", label: "أعمال مكتملة", value: stats.completedCount, color: "#84CC16" },
      ]
    : [];

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View
        style={{
          flexDirection: ROW_RTL,
          alignItems: "center",
          gap: 10,
          paddingTop: Math.max(insets.top, 12) + 6,
          paddingHorizontal: 16,
          paddingBottom: 10,
        }}
      >
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/profile" as any))}
          focusable={tvMode}
          accessibilityRole="button"
          accessibilityLabel="رجوع"
          style={({ focused }) => [
            {
              width: 38,
              height: 38,
              borderRadius: 19,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.surface,
              borderWidth: 1,
              borderColor: colors.border,
            },
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
        </Pressable>
        <View style={{ flex: 1, alignItems: "flex-end" }}>
          <Text style={{ fontSize: 18, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary }}>
            إحصاءات ملفي
          </Text>
          <Text style={{ fontSize: 11.5, fontFamily: "Cairo_600SemiBold", color: colors.textMuted }}>
            أفلام ودراما وأنيميشن نوفا فيلم فقط
          </Text>
        </View>
        <Pressable
          onPress={() => router.push("/leaderboard" as any)}
          focusable={tvMode}
          accessibilityRole="button"
          accessibilityLabel="لوحة الصدارة"
          style={({ focused }) => [
            {
              flexDirection: ROW_RTL,
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 12,
              height: 38,
              borderRadius: 19,
              backgroundColor: "rgba(250,204,21,0.14)",
              borderWidth: 1,
              borderColor: "rgba(250,204,21,0.4)",
            },
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Ionicons name="trophy-outline" size={16} color="#FACC15" />
          <Text style={{ fontSize: 12, fontFamily: "Cairo_800ExtraBold", color: "#FACC15" }}>
            ترتيبي
          </Text>
        </Pressable>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: Math.max(insets.bottom + 32, 48), gap: 16 }}
      >
        {loading && !stats ? (
          <ActivityIndicator color={colors.accent} style={{ marginTop: 40 }} />
        ) : (
          <>
            <View style={st.grid}>
              {cards.map((card) => (
                <View
                  key={card.label}
                  style={[st.card, { backgroundColor: colors.card, borderColor: colors.border }]}
                >
                  <View style={[st.iconWrap, { backgroundColor: `${card.color}1F`, borderColor: `${card.color}45` }]}>
                    <Ionicons name={card.icon as any} size={18} color={card.color} />
                  </View>
                  <Text style={[st.value, { color: colors.textPrimary }]}>{card.value}</Text>
                  <Text style={[st.label, { color: colors.textMuted }]} numberOfLines={1}>
                    {card.label}
                  </Text>
                </View>
              ))}
            </View>
            {stats ? (
              <Text style={{ fontSize: 12, fontFamily: "Cairo_600SemiBold", color: colors.textSecondary, textAlign: "right" }}>
                وقت المشاهدة الكلي: {stats.watchTime.months} شهر و{stats.watchTime.days} يوم و
                {stats.watchTime.hours} ساعة
              </Text>
            ) : null}
            <AchievementsPanel />
          </>
        )}
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  grid: { flexDirection: ROW_RTL, flexWrap: "wrap", gap: 10 },
  card: {
    width: "48%",
    flexGrow: 1,
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    alignItems: "flex-end",
    gap: 4,
  },
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  value: { fontSize: 24, fontFamily: "Cairo_800ExtraBold" },
  label: { fontSize: 11.5, fontFamily: "Cairo_600SemiBold" },
});
