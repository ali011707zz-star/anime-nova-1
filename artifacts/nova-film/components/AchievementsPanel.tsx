import React, { useEffect, useState } from "react";
import { I18nManager, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { TvPressable as Pressable } from "@/utils/tv";
import { useColors } from "@/hooks/useColors";
import { useApp } from "@/context/AppContext";
import {
  loadAutoAchievementState,
  setEquippedBadgeTitle,
  TIER_COLORS,
  type AchievementSummary,
  type TrackStatus,
} from "@/utils/achievements";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

function TrackCard({ track, accentColor }: { track: TrackStatus; accentColor: string }) {
  const colors = useColors();
  const current = track.currentMilestone;
  const next = track.nextMilestone;
  const tier = current ? TIER_COLORS[current.tier] : null;
  const pct = Math.round(track.progressToNext * 100);

  return (
    <View
      style={[
        s.trackCard,
        {
          backgroundColor: colors.card,
          borderColor: tier ? tier.border : colors.border,
        },
      ]}
    >
      <View style={[s.trackHead, { flexDirection: ROW_RTL }]}>
        <View
          style={[
            s.trackIconWrap,
            {
              backgroundColor: tier ? tier.bg : colors.surfaceElevated,
              borderColor: tier ? tier.border : colors.border,
            },
          ]}
        >
          <Ionicons
            name={(current?.icon as any) || (track.track === "works" ? "film-outline" : "play-circle-outline")}
            size={20}
            color={tier ? tier.text : accentColor}
          />
        </View>

        <View style={{ flex: 1 }}>
          <View style={[s.trackTitleRow, { flexDirection: ROW_RTL }]}>
            <Text style={[s.trackTitle, { color: colors.textPrimary }]} numberOfLines={1}>
              {track.label}
            </Text>
            <View style={[s.countPill, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}>
              <Text style={[s.countPillText, { color: accentColor }]}>
                {track.count} / {track.maxTarget}
              </Text>
            </View>
          </View>

          <Text style={[s.trackCurrent, { color: tier ? tier.text : colors.textMuted }]} numberOfLines={1}>
            {current ? `اللقب الحالي: ${current.badgeTitle}` : `تحتاج ${next?.target ?? 5} ${track.unitPlural} لأول وسام`}
          </Text>
        </View>
      </View>

      <View style={[s.trackBar, { backgroundColor: colors.surfaceElevated }]}>
        <View
          style={[
            s.trackBarFill,
            {
              width: `${Math.max(4, pct)}%` as any,
              backgroundColor: tier ? tier.text : accentColor,
            },
          ]}
        />
      </View>

      <Text style={[s.trackHint, { color: colors.textMuted }]}>
        {next
          ? `الوسام القادم عند ${next.target} ${track.unitPlural} ← "${next.badgeTitle}"`
          : "بلغت أقصى رتبة في هذا المسار!"}
      </Text>
    </View>
  );
}

export function AchievementsPanel({
  onBadgeChanged,
}: {
  onBadgeChanged?: (badge: string | null) => void;
}) {
  const colors = useColors();
  const { watchHistory, favorites } = useApp();
  const [summary, setSummary] = useState<AchievementSummary | null>(null);
  const [activeBadge, setActiveBadge] = useState<string | null>(null);
  const [manualOverride, setManualOverride] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    loadAutoAchievementState(watchHistory, favorites).then((res) => {
      if (!alive) return;
      setSummary(res.summary);
      setActiveBadge(res.activeBadgeTitle);
      setManualOverride(res.manualOverride);
    });
    return () => {
      alive = false;
    };
  }, [watchHistory, favorites]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2400);
  };

  const handleSelectBadge = async (badgeTitle: string) => {
    if (!summary) return;
    const isAlreadyManual = manualOverride === badgeTitle;
    if (isAlreadyManual) {
      // Return to auto-evolve mode
      await setEquippedBadgeTitle(null);
      setManualOverride(null);
      setActiveBadge(summary.highestBadgeTitle);
      onBadgeChanged?.(summary.highestBadgeTitle);
      showToast("تم تفعيل الترقية التلقائية لأعلى لقب");
    } else {
      await setEquippedBadgeTitle(badgeTitle);
      setManualOverride(badgeTitle);
      setActiveBadge(badgeTitle);
      onBadgeChanged?.(badgeTitle);
      showToast(`تم اختيار لقب "${badgeTitle}" ليظهر في التعليقات`);
    }
  };

  if (!summary) return null;

  return (
    <View style={s.wrap}>
      {/* Active Auto-Title Header */}
      <View style={[s.heroCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={[s.heroRow, { flexDirection: ROW_RTL }]}>
          <View
            style={[
              s.heroBadgeCircle,
              {
                backgroundColor: summary.highestTier ? TIER_COLORS[summary.highestTier].bg : colors.accentSurface,
                borderColor: summary.highestTier ? TIER_COLORS[summary.highestTier].border : colors.accentBorder,
              },
            ]}
          >
            <Ionicons
              name={activeBadge ? "ribbon" : "sparkles-outline"}
              size={24}
              color={summary.highestTier ? TIER_COLORS[summary.highestTier].text : colors.accent}
            />
          </View>

          <View style={{ flex: 1 }}>
            <Text style={[s.heroCaption, { color: colors.textMuted }]}>
              {manualOverride ? "اللقب المختار حالياً" : "لقبك التلقائي الحالي"}
            </Text>
            <Text style={[s.heroTitle, { color: colors.textPrimary }]} numberOfLines={1}>
              {activeBadge || "بانتظار أول وسام"}
            </Text>
            <Text style={[s.heroSub, { color: colors.textSecondary }]}>
              الأوسمة المكتسبة: {summary.totalUnlocked} · تتجدد تلقائياً مع مشاهداتك وقراءتك
            </Text>
          </View>
        </View>

        {manualOverride && summary.highestBadgeTitle && manualOverride !== summary.highestBadgeTitle ? (
          <Pressable
            onPress={() => void handleSelectBadge(manualOverride)}
            style={[s.autoResetBtn, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}
          >
            <Ionicons name="refresh" size={13} color={colors.accent} />
            <Text style={[s.autoResetText, { color: colors.accent }]}>
              الرجوع للترقية التلقائية ({summary.highestBadgeTitle})
            </Text>
          </Pressable>
        ) : null}
      </View>

      {toast ? (
        <View style={s.toastBox}>
          <Ionicons name="checkmark-circle" size={16} color="#34D399" />
          <Text style={s.toastText}>{toast}</Text>
        </View>
      ) : null}

      {/* Two film-scope progression tracks: works + episodes/movies */}
      <TrackCard track={summary.worksTrack} accentColor="#38BDF8" />
      <TrackCard track={summary.episodesTrack} accentColor="#A78BFA" />

      {/* Unlocked Milestones ONLY — zero locked clutter */}
      <View style={s.unlockedSection}>
        <Text style={[s.sectionHeading, { color: colors.textPrimary }]}>
          الأوسمة المفتوحة ({summary.unlockedItems.length})
        </Text>

        {summary.unlockedItems.length === 0 ? (
          <View style={[s.emptyUnlocked, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Ionicons name="trophy-outline" size={28} color={colors.textMuted} />
            <Text style={[s.emptyUnlockedTitle, { color: colors.textPrimary }]}>
              لا توجد أوسمة مفتوحة بعد
            </Text>
            <Text style={[s.emptyUnlockedSub, { color: colors.textMuted }]}>
              لا نعرض الأوسمة المقفلة هنا؛ بمجرد مشاهدتك 5 أعمال أو إكمال 10 حلقات/أفلام سيظهر وسامك الأول تلقائياً!
            </Text>
          </View>
        ) : (
          <View style={s.grid}>
            {summary.unlockedItems.map((item) => {
              const tier = TIER_COLORS[item.tier];
              const isActive = activeBadge === item.badgeTitle;
              return (
                <Pressable
                  key={item.id}
                  onPress={() => void handleSelectBadge(item.badgeTitle)}
                  style={[
                    s.badgeCard,
                    {
                      backgroundColor: isActive ? tier.bg : colors.card,
                      borderColor: isActive ? tier.text : tier.border,
                    },
                  ]}
                >
                  <View style={[s.badgeCardTop, { flexDirection: ROW_RTL }]}>
                    <Ionicons name={(item.icon as any) || "ribbon"} size={17} color={tier.text} />
                    <View style={[s.tierPill, { backgroundColor: tier.bg, borderColor: tier.border }]}>
                      <Text style={[s.tierText, { color: tier.text }]}>{tier.label}</Text>
                    </View>
                  </View>

                  <Text style={[s.badgeName, { color: colors.textPrimary }]} numberOfLines={1}>
                    {item.badgeTitle}
                  </Text>
                  <Text style={[s.badgeGoal, { color: colors.textMuted }]} numberOfLines={1}>
                    {item.title}
                  </Text>

                  <View
                    style={[
                      s.activeIndicator,
                      {
                        backgroundColor: isActive ? tier.text : colors.surfaceElevated,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        s.activeIndicatorText,
                        { color: isActive ? "#09090B" : colors.textSecondary },
                      ]}
                    >
                      {isActive ? "مُفعّل في التعليقات" : "تفعيل اللقب"}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { gap: 12 },
  heroCard: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 10 },
  heroRow: { alignItems: "center", gap: 12 },
  heroBadgeCircle: {
    width: 52,
    height: 52,
    borderRadius: 16,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  heroCaption: { fontSize: 11, fontFamily: "Cairo_600SemiBold", textAlign: "right" },
  heroTitle: { fontSize: 17, fontFamily: "Cairo_800ExtraBold", textAlign: "right", marginTop: 1 },
  heroSub: { fontSize: 11, fontFamily: "Cairo_500Medium", textAlign: "right", marginTop: 2 },
  autoResetBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
  },
  autoResetText: { fontSize: 11.5, fontFamily: "Cairo_700Bold" },
  toastBox: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    backgroundColor: "rgba(16,185,129,0.16)",
    borderWidth: 1,
    borderColor: "rgba(16,185,129,0.45)",
  },
  toastText: { color: "#6EE7B7", fontSize: 12, fontFamily: "Cairo_700Bold", flex: 1, textAlign: "right" },
  trackCard: { borderRadius: 15, borderWidth: 1, padding: 13, gap: 8 },
  trackHead: { alignItems: "center", gap: 10 },
  trackIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  trackTitleRow: { alignItems: "center", justifyContent: "space-between", gap: 6 },
  trackTitle: { fontSize: 13.5, fontFamily: "Cairo_800ExtraBold", textAlign: "right" },
  countPill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: 1 },
  countPillText: { fontSize: 11, fontFamily: "Cairo_800ExtraBold" },
  trackCurrent: { fontSize: 11.5, fontFamily: "Cairo_700Bold", textAlign: "right", marginTop: 2 },
  trackBar: { height: 6, borderRadius: 999, overflow: "hidden" },
  trackBarFill: { height: "100%", borderRadius: 999 },
  trackHint: { fontSize: 11, fontFamily: "Cairo_600SemiBold", textAlign: "right" },
  unlockedSection: { gap: 10, marginTop: 2 },
  sectionHeading: { fontSize: 14, fontFamily: "Cairo_800ExtraBold", textAlign: "right" },
  emptyUnlocked: { borderRadius: 16, borderWidth: 1, padding: 20, alignItems: "center", gap: 7 },
  emptyUnlockedTitle: { fontSize: 14, fontFamily: "Cairo_800ExtraBold" },
  emptyUnlockedSub: { fontSize: 11.5, fontFamily: "Cairo_500Medium", textAlign: "center", lineHeight: 20 },
  grid: { flexDirection: ROW_RTL, flexWrap: "wrap", gap: 10 },
  badgeCard: {
    width: "48%",
    borderRadius: 14,
    borderWidth: 1,
    padding: 11,
    gap: 6,
  },
  badgeCardTop: { alignItems: "center", justifyContent: "space-between" },
  tierPill: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999, borderWidth: 1 },
  tierText: { fontSize: 9.5, fontFamily: "Cairo_700Bold" },
  badgeName: { fontSize: 13, fontFamily: "Cairo_800ExtraBold", textAlign: "right", marginTop: 2 },
  badgeGoal: { fontSize: 10.5, fontFamily: "Cairo_500Medium", textAlign: "right" },
  activeIndicator: {
    marginTop: 4,
    borderRadius: 8,
    paddingVertical: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  activeIndicatorText: { fontSize: 10.5, fontFamily: "Cairo_800ExtraBold" },
});
