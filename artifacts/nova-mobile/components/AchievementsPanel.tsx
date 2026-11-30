import React, { useEffect, useMemo, useState } from "react";
import { I18nManager, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { TvPressable as Pressable } from "@/utils/tv";
import { useColors } from "@/hooks/useColors";
import { useApp } from "@/context/AppContext";
import {
  computeAchievements,
  getEquippedBadgeTitle,
  getMangaChaptersReadCount,
  setEquippedBadgeTitle,
  TIER_COLORS,
} from "@/utils/achievements";
import { loadSavedClips } from "@/utils/savedClipsStore";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

export function AchievementsPanel({
  onBadgeChanged,
}: {
  onBadgeChanged?: (badge: string | null) => void;
}) {
  const colors = useColors();
  const { watchHistory, favorites, customLists } = useApp();
  const [chaptersRead, setChaptersRead] = useState(0);
  const [savedClipsCount, setSavedClipsCount] = useState(0);
  const [equippedBadge, setEquippedBadge] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [ch, clips, eq] = await Promise.all([
        getMangaChaptersReadCount(),
        loadSavedClips(),
        getEquippedBadgeTitle(),
      ]);
      if (!alive) return;
      setChaptersRead(ch);
      setSavedClipsCount(clips.length);
      setEquippedBadge(eq);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const ratingsCount = useMemo(
    () => (favorites || []).filter((f: any) => typeof f?.rating === "number" && f.rating > 0).length,
    [favorites]
  );

  const summary = useMemo(
    () =>
      computeAchievements({
        episodesWatched: Array.isArray(watchHistory) ? watchHistory.length : 0,
        chaptersRead,
        favoritesCount: Array.isArray(favorites) ? favorites.length : 0,
        ratingsCount,
        customListsCount: Array.isArray(customLists) ? customLists.length : 0,
        savedClipsCount,
      }),
    [watchHistory, chaptersRead, favorites, ratingsCount, customLists, savedClipsCount]
  );

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2400);
  };

  const handleEquip = async (badgeTitle: string) => {
    const next = equippedBadge === badgeTitle ? null : badgeTitle;
    setEquippedBadge(next);
    await setEquippedBadgeTitle(next);
    onBadgeChanged?.(next);
    showToast(next ? `تم تفعيل لقب "${next}" بنجاح` : "تم إزالة اللقب النشط");
  };

  return (
    <View style={s.wrap}>
      {/* Rank Banner */}
      <View style={[s.rankCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={[s.rankTopRow, { flexDirection: ROW_RTL }]}>
          <View style={[s.levelCircle, { borderColor: summary.rankColor, backgroundColor: `${summary.rankColor}22` }]}>
            <Text style={[s.levelNum, { color: summary.rankColor }]}>{summary.level}</Text>
            <Text style={[s.levelLbl, { color: colors.textMuted }]}>مستوى</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[s.rankTitle, { color: colors.textPrimary }]}>{summary.rankTitle}</Text>
            <Text style={[s.rankSub, { color: colors.textMuted }]}>
              {summary.unlockedCount} / {summary.totalCount} وسام مكتمل · {summary.totalXp} XP
            </Text>
            {equippedBadge ? (
              <View style={[s.equippedPill, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }]}>
                <Ionicons name="ribbon" size={12} color={colors.accent} />
                <Text style={[s.equippedText, { color: colors.accent }]}>لقبك النشط: {equippedBadge}</Text>
              </View>
            ) : null}
          </View>
        </View>

        <View style={[s.xpTrack, { backgroundColor: colors.surfaceElevated }]}>
          <View style={[s.xpFill, { width: `${Math.round(summary.levelProgress * 100)}%` as any, backgroundColor: summary.rankColor }]} />
        </View>
      </View>

      {toast ? (
        <View style={[s.toastBox, { backgroundColor: "rgba(16,185,129,0.16)", borderColor: "rgba(16,185,129,0.45)" }]}>
          <Ionicons name="checkmark-circle" size={16} color="#34D399" />
          <Text style={s.toastText}>{toast}</Text>
        </View>
      ) : null}

      {/* Achievement List */}
      <View style={s.list}>
        {summary.items.map((item) => {
          const tier = TIER_COLORS[item.tier];
          const isEquipped = equippedBadge === item.badgeTitle;
          return (
            <View
              key={item.id}
              style={[
                s.itemCard,
                {
                  backgroundColor: colors.card,
                  borderColor: item.unlocked ? tier.border : colors.border,
                  opacity: item.unlocked ? 1 : 0.82,
                },
              ]}
            >
              <View style={[s.itemTop, { flexDirection: ROW_RTL }]}>
                <View style={[s.iconBox, { backgroundColor: item.unlocked ? tier.bg : colors.surfaceElevated, borderColor: item.unlocked ? tier.border : colors.border }]}>
                  <Ionicons
                    name={(item.icon as any) || "trophy"}
                    size={20}
                    color={item.unlocked ? tier.text : colors.textMuted}
                  />
                </View>

                <View style={{ flex: 1 }}>
                  <View style={[s.titleRow, { flexDirection: ROW_RTL }]}>
                    <Text style={[s.itemTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                      {item.title}
                    </Text>
                    <View style={[s.tierPill, { backgroundColor: tier.bg, borderColor: tier.border }]}>
                      <Text style={[s.tierText, { color: tier.text }]}>{tier.label}</Text>
                    </View>
                  </View>
                  <Text style={[s.itemDesc, { color: colors.textSecondary }]}>{item.description}</Text>

                  <View style={[s.progressRow, { flexDirection: ROW_RTL }]}>
                    <View style={[s.progressTrack, { backgroundColor: colors.surfaceElevated }]}>
                      <View
                        style={[
                          s.progressFill,
                          {
                            width: `${Math.round(item.progress * 100)}%` as any,
                            backgroundColor: item.unlocked ? tier.text : colors.accent,
                          },
                        ]}
                      />
                    </View>
                    <Text style={[s.progressLabel, { color: colors.textMuted }]}>
                      {Math.min(item.current, item.target)}/{item.target}
                    </Text>
                  </View>
                </View>
              </View>

              {item.unlocked ? (
                <Pressable
                  onPress={() => void handleEquip(item.badgeTitle)}
                  style={[
                    s.equipBtn,
                    {
                      backgroundColor: isEquipped ? colors.accent : colors.surfaceElevated,
                      borderColor: isEquipped ? colors.accent : colors.border,
                    },
                  ]}
                >
                  <Ionicons
                    name={isEquipped ? "checkmark-circle" : "ribbon-outline"}
                    size={14}
                    color={isEquipped ? colors.buttonText : colors.textPrimary}
                  />
                  <Text style={[s.equipBtnText, { color: isEquipped ? colors.buttonText : colors.textPrimary }]}>
                    {isEquipped ? `اللقب مفعّل: ${item.badgeTitle}` : `تفعيل لقب "${item.badgeTitle}"`}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { gap: 12 },
  rankCard: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 12 },
  rankTopRow: { alignItems: "center", gap: 12 },
  levelCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  levelNum: { fontSize: 18, fontFamily: "Cairo_800ExtraBold", lineHeight: 22 },
  levelLbl: { fontSize: 9, fontFamily: "Cairo_600SemiBold" },
  rankTitle: { fontSize: 16, fontFamily: "Cairo_800ExtraBold", textAlign: "right" },
  rankSub: { fontSize: 11.5, fontFamily: "Cairo_600SemiBold", textAlign: "right", marginTop: 2 },
  equippedPill: {
    alignSelf: "flex-end",
    marginTop: 6,
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  equippedText: { fontSize: 11, fontFamily: "Cairo_700Bold" },
  xpTrack: { height: 7, borderRadius: 999, overflow: "hidden" },
  xpFill: { height: "100%", borderRadius: 999 },
  toastBox: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
  },
  toastText: { color: "#6EE7B7", fontSize: 12, fontFamily: "Cairo_700Bold", flex: 1, textAlign: "right" },
  list: { gap: 10 },
  itemCard: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 10 },
  itemTop: { alignItems: "flex-start", gap: 10 },
  iconBox: {
    width: 42,
    height: 42,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  titleRow: { alignItems: "center", justifyContent: "space-between", gap: 6 },
  itemTitle: { fontSize: 13.5, fontFamily: "Cairo_800ExtraBold", textAlign: "right", flex: 1 },
  tierPill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: 1 },
  tierText: { fontSize: 10, fontFamily: "Cairo_700Bold" },
  itemDesc: { fontSize: 11.5, fontFamily: "Cairo_500Medium", textAlign: "right", marginTop: 2 },
  progressRow: { alignItems: "center", gap: 8, marginTop: 8 },
  progressTrack: { flex: 1, height: 6, borderRadius: 999, overflow: "hidden" },
  progressFill: { height: "100%", borderRadius: 999 },
  progressLabel: { fontSize: 10.5, fontFamily: "Cairo_700Bold", minWidth: 38, textAlign: "left" },
  equipBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  equipBtnText: { fontSize: 12, fontFamily: "Cairo_700Bold" },
});
