import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  View,
  Text,
  FlatList,
  Image,
  StyleSheet,
  ActivityIndicator,
  Modal,
  ScrollView,
  I18nManager,
  Platform,
  RefreshControl,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TvPressable as Pressable, useTvMetrics, tvFocusStyle } from "@/utils/tv";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";
import { PublicProfileModal } from "@/components/PublicProfileModal";
import { useApp } from "@/context/AppContext";
import { useColors } from "@/hooks/useColors";
import type { ThemePalette } from "@/constants/colors";
import { getTotalMangaChaptersReadCount, syncLocalMangaReadsToLeaderboard } from "@/utils/achievements";

// Guarantees child[0] is ALWAYS on the physical RIGHT side of the screen regardless of OS RTL flag.
const ROW_RTL = (I18nManager.isRTL ? "row" : "row-reverse") as "row" | "row-reverse";

const AVATAR_PALETTES = [
  ["#334155", "#3B82F6"],
  ["#334155", "#EC4899"],
  ["#D4AF37", "#475569"],
  ["#10B981", "#334155"],
  ["#334155", "#334155"],
  ["#EC4899", "#F97316"],
];

type LeaderboardCategory = "watch" | "manga";

interface RankTier {
  id: string;
  minEpisodes: number;
  title: string;
  shortTitle?: string;
  icon: string;
  color: string;
}

interface LeaderboardEntry {
  position: number;
  userId: string;
  displayName: string;
  username?: string | null;
  avatarUrl?: string | null;
  avatarColor?: number;
  episodesCount: number;
  allTimeEpisodes: number;
  rankId: string;
  rankTitle: string;
  rankShortTitle?: string;
  rankIcon: string;
  rankColor: string;
}

interface SelfRank {
  userId: string;
  position: number | null;
  totalParticipants: number;
  episodesCount: number;
  allTimeEpisodes: number;
  displayName: string;
  avatarUrl?: string | null;
  avatarColor?: number;
  rankId: string;
  rankTitle: string;
  rankShortTitle?: string;
  rankIcon: string;
  rankColor: string;
  nextRank?: RankTier | null;
  remainingToNext: number;
  progress: number;
}

function formatNum(n: number): string {
  try {
    return Number(n || 0).toLocaleString("en-US");
  } catch {
    return String(n || 0);
  }
}

function AvatarCircle({
  uri,
  name,
  colorIdx = 0,
  size = 44,
  ringColor = "rgba(56, 189, 248, 0.45)",
  ringWidth = 1.5,
}: {
  uri?: string | null;
  name: string;
  colorIdx?: number;
  size?: number;
  ringColor?: string;
  ringWidth?: number;
}) {
  const colors = useColors();
  const [failed, setFailed] = useState(false);
  const palette = AVATAR_PALETTES[Math.abs(colorIdx || 0) % AVATAR_PALETTES.length];
  const initial = (name || "N").trim().charAt(0).toUpperCase();

  return (
    <View
      style={{
        width: size + ringWidth * 2 + 2,
        height: size + ringWidth * 2 + 2,
        borderRadius: (size + ringWidth * 2 + 2) / 2,
        borderWidth: ringWidth,
        borderColor: ringColor,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors.card,
      }}
    >
      {uri && !failed ? (
        <Image
          source={{ uri }}
          onError={() => setFailed(true)}
          style={{ width: size, height: size, borderRadius: size / 2 }}
          resizeMode="cover"
        />
      ) : (
        <LinearGradient
          colors={[palette[0], palette[1]]}
          style={{
            width: size,
            height: size,
            borderRadius: size / 2,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ fontSize: Math.round(size * 0.42), fontFamily: "Cairo_800ExtraBold", color: "#FFFFFF" }}>
            {initial}
          </Text>
        </LinearGradient>
      )}
    </View>
  );
}

export default function LeaderboardScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { tv: tvMode } = useTvMetrics();
  const { currentUser, theme } = useApp();
  const colors = useColors();
  const isWhite = theme === "white";
  const styles = useMemo(() => createStyles(colors, isWhite), [colors, isWhite]);

  const [category, setCategory] = useState<LeaderboardCategory>("watch");
  const [period, setPeriod] = useState<"all" | "weekly">("all");
  const [unitLabel, setUnitLabel] = useState<string>("حلقة");
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [ranks, setRanks] = useState<RankTier[]>([]);
  const [myRank, setMyRank] = useState<SelfRank | null>(null);
  const [totalUsers, setTotalUsers] = useState(0);
  const [localMangaChapters, setLocalMangaChapters] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [helpVisible, setHelpVisible] = useState(false);
  const [selectedUser, setSelectedUser] = useState<LeaderboardEntry | null>(null);

  const topPad = Platform.OS === "web" ? 10 : Math.max(insets.top, 12);
  const bottomPad = Platform.OS === "web" ? 12 : Math.max(insets.bottom, 10);

  const loadLeaderboard = useCallback(
    async (targetCategory: LeaderboardCategory, targetPeriod: "all" | "weekly", isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        if (targetCategory === "manga") {
          void getTotalMangaChaptersReadCount().then(setLocalMangaChapters).catch(() => {});
          if (currentUser) {
            await syncLocalMangaReadsToLeaderboard(true).catch(() => {});
          }
        }
        const res = await secureFetch(
          `${getBaseUrl()}/api/leaderboard?category=${targetCategory}&period=${targetPeriod}&limit=50`,
        );
        const data = await res.json();
        if (!res.ok || !data?.ok) {
          throw new Error(data?.error || "تعذر تحميل القائمة");
        }
        setUnitLabel(data.unitLabel || (targetCategory === "manga" ? "فصل" : "حلقة"));
        setEntries(Array.isArray(data.entries) ? data.entries : []);
        setRanks(Array.isArray(data.ranks) ? data.ranks : []);
        setMyRank(data.myRank || null);
        setTotalUsers(Number(data.totalRankedUsers || 0));
      } catch (e: any) {
        setError(e?.message || "تعذر تحميل أبرز المستخدمين حالياً");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [currentUser],
  );

  useEffect(() => {
    void loadLeaderboard(category, period);
  }, [category, period, loadLeaderboard]);

  const isManga = category === "manga";
  const topThree = entries.slice(0, 3);
  const restEntries = entries.length >= 3 ? entries.slice(3) : entries;
  const showPodium = entries.length >= 3;
  const activeAccent = isManga ? colors.accent : colors.homeAccent;

  const renderPodiumCard = (item: LeaderboardEntry, place: 1 | 2 | 3) => {
    const isFirst = place === 1;
    const accent = place === 1 ? (isWhite ? "#B45309" : "#FACC15") : place === 2 ? (isWhite ? "#64748B" : "#E2E8F0") : (isWhite ? "#C2410C" : "#FB923C");
    const gradColors: [string, string] =
      place === 1
        ? ["rgba(250, 204, 21, 0.22)", colors.card]
        : place === 2
          ? ["rgba(148, 163, 184, 0.16)", colors.card]
          : ["rgba(251, 146, 60, 0.16)", colors.card];

    const podiumRankLabel = item.rankShortTitle || item.rankTitle;

    return (
      <Pressable
        key={item.userId}
        onPress={() => setSelectedUser(item)}
        focusable={tvMode}
        style={({ pressed, focused }) => [
          styles.podiumSlot,
          isFirst ? styles.podiumFirst : styles.podiumSide,
          pressed && { opacity: 0.85, transform: [{ scale: 0.98 }] },
          tvMode && tvFocusStyle(focused),
        ]}
      >
        <LinearGradient
          colors={gradColors}
          style={[
            styles.podiumCard,
            {
              borderColor: isFirst ? "rgba(217, 164, 32, 0.65)" : colors.border,
              paddingTop: isFirst ? 14 : 11,
            },
          ]}
        >
          <View style={[styles.placeBadge, { backgroundColor: `${accent}24`, borderColor: `${accent}66` }]}>
            <Text style={[styles.placeBadgeText, { color: accent }]}>
              {place === 1 ? "👑 #1" : place === 2 ? "🥈 #2" : "🥉 #3"}
            </Text>
          </View>

          <AvatarCircle
            uri={item.avatarUrl}
            name={item.displayName}
            colorIdx={item.avatarColor}
            size={isFirst ? 60 : 48}
            ringColor={accent}
            ringWidth={isFirst ? 2.5 : 1.8}
          />

          <Text style={[styles.podiumName, isFirst && { fontSize: 13.5 }]} numberOfLines={1}>
            {item.displayName}
          </Text>

          <View style={[styles.podiumRankPill, { backgroundColor: `${item.rankColor}22`, borderColor: `${item.rankColor}44` }]}>
            <Text style={[styles.podiumRankText, { color: item.rankColor }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
              {item.rankIcon} {podiumRankLabel}
            </Text>
          </View>

          <Text style={[styles.podiumScore, { color: accent }]}>{formatNum(item.episodesCount)}</Text>
          <Text style={styles.podiumUnit}>{unitLabel}</Text>
        </LinearGradient>
      </Pressable>
    );
  };

  const renderRow = ({ item }: { item: LeaderboardEntry }) => {
    const isMe = currentUser?.id && String(currentUser.id) === String(item.userId);
    const medalColor =
      item.position === 1 ? (isWhite ? "#B45309" : "#FACC15") : item.position === 2 ? (isWhite ? "#64748B" : "#E2E8F0") : item.position === 3 ? (isWhite ? "#C2410C" : "#FB923C") : colors.textMuted;

    return (
      <Pressable
        onPress={() => setSelectedUser(item)}
        focusable={tvMode}
        style={({ pressed, focused }) => [
          styles.rowCard,
          isMe && (isManga ? styles.rowCardMeManga : styles.rowCardMe),
          pressed && { opacity: 0.85 },
          tvMode && tvFocusStyle(focused),
        ]}
      >
        {/* Physical RIGHT: Rank number + Avatar */}
        <View style={styles.rowRightCluster}>
          <View
            style={[
              styles.rankNumBox,
              item.position <= 3 && { borderColor: `${medalColor}66`, backgroundColor: `${medalColor}1A` },
            ]}
          >
            <Text style={[styles.rankNumText, item.position <= 3 && { color: medalColor }]}>{item.position}</Text>
          </View>
          <AvatarCircle
            uri={item.avatarUrl}
            name={item.displayName}
            colorIdx={item.avatarColor}
            size={42}
            ringColor={isMe ? activeAccent : colors.border}
          />
        </View>

        {/* Center: Name + Rank badge */}
        <View style={styles.rowCenter}>
          <View style={styles.rowNameLine}>
            <Text style={styles.rowName} numberOfLines={1}>
              {item.displayName}
            </Text>
            {isMe ? (
              <View style={[styles.meTag, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }]}>
                <Text style={[styles.meTagText, { color: activeAccent }]}>أنت</Text>
              </View>
            ) : null}
          </View>
          <View style={[styles.rowRankPill, { backgroundColor: `${item.rankColor}1C`, borderColor: `${item.rankColor}40` }]}>
            <Text style={[styles.rowRankText, { color: item.rankColor }]} numberOfLines={1}>
              {item.rankIcon} {item.rankTitle}
            </Text>
          </View>
        </View>

        {/* Physical LEFT: Episode / Chapter count */}
        <View style={styles.rowScoreBox}>
          <Text style={[styles.rowScoreVal, { color: activeAccent }]}>
            {formatNum(item.episodesCount)}
          </Text>
          <Text style={styles.rowScoreUnit}>{unitLabel}</Text>
        </View>
      </Pressable>
    );
  };

  return (
    <View style={styles.root}>
      <LinearGradient
        colors={isWhite ? [colors.background, colors.surface, colors.background] : isManga ? ["#110B22", "#130D24", "#080B14"] : ["#090D1A", "#0C1224", "#070912"]}
        style={StyleSheet.absoluteFill}
      />

      {/* Ambient top glow */}
      <View
        pointerEvents="none"
        style={[
          styles.ambientGlow,
          { backgroundColor: isManga ? "rgba(168, 85, 247, 0.14)" : "rgba(56, 189, 248, 0.12)" },
        ]}
      />

      {/* Header: Physical TOP-RIGHT back arrow (ROW_RTL child[0]), Title center, Help (?) physical LEFT */}
      <View style={[styles.header, { paddingTop: topPad }]}>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)" as any))}
          focusable={tvMode}
          accessibilityRole="button"
          accessibilityLabel="رجوع"
          style={({ pressed, focused }) => [
            styles.iconBtn,
            pressed && { opacity: 0.75 },
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Ionicons name="chevron-forward" size={22} color={colors.textPrimary} />
        </Pressable>

        <View style={styles.headerTitleWrap}>
          <Text style={styles.headerTitle}>أبرز المستخدمين 🏆</Text>
          <Text style={styles.headerSub} numberOfLines={1}>
            {isManga
              ? totalUsers > 0
                ? `${formatNum(totalUsers)} قارئ · فصول المانجا والمانهوا`
                : "لوحة شرف قراء المانجا والمانهوا"
              : totalUsers > 0
                ? `${formatNum(totalUsers)} متابع · كل أقسام الأنمي والكرتون والمدبلج`
                : "تشمل كل أقسام الأنمي والكرتون والأنيميشن"}
          </Text>
        </View>

        <Pressable
          onPress={() => setHelpVisible(true)}
          focusable={tvMode}
          accessibilityRole="button"
          accessibilityLabel="دليل الرتب"
          style={({ pressed, focused }) => [
            styles.iconBtn,
            pressed && { opacity: 0.75 },
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Ionicons name="help-circle-outline" size={22} color={activeAccent} />
        </Pressable>
      </View>

      {/* Category Switcher: Watch (All Video Sections) vs Manga & Manhwa */}
      <View style={styles.categoryWrap}>
        <Pressable
          onPress={() => setCategory("watch")}
          focusable={tvMode}
          style={({ focused }) => [
            styles.catBtn,
            category === "watch" && styles.catBtnWatchActive,
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Ionicons name="tv-outline" size={16} color={category === "watch" ? colors.homeAccent : colors.textMuted} />
          <Text style={[styles.catBtnText, category === "watch" && { color: colors.homeAccent }]}>
            المشاهدة (كل الأقسام)
          </Text>
        </Pressable>

        <Pressable
          onPress={() => setCategory("manga")}
          focusable={tvMode}
          style={({ focused }) => [
            styles.catBtn,
            category === "manga" && styles.catBtnMangaActive,
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Ionicons name="book-outline" size={16} color={category === "manga" ? colors.accent : colors.textMuted} />
          <Text style={[styles.catBtnText, category === "manga" && { color: colors.accent }]}>
            المانجا والمانهوا
          </Text>
        </Pressable>
      </View>

      {/* Period Switcher */}
      <View style={styles.segmentWrap}>
        <Pressable
          onPress={() => setPeriod("all")}
          focusable={tvMode}
          style={({ focused }) => [
            styles.segmentBtn,
            period === "all" && styles.segmentBtnActive,
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Text style={[styles.segmentText, period === "all" && styles.segmentTextActive]}>🏆 الإجمالي</Text>
        </Pressable>
        <Pressable
          onPress={() => setPeriod("weekly")}
          focusable={tvMode}
          style={({ focused }) => [
            styles.segmentBtn,
            period === "weekly" && styles.segmentBtnActive,
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Text style={[styles.segmentText, period === "weekly" && styles.segmentTextActive]}>🔥 نجوم الأسبوع</Text>
        </Pressable>
      </View>

      {/* Main Content */}
      {loading && entries.length === 0 ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={activeAccent} />
          <Text style={styles.stateText}>جاري تجهيز لوحة الشرف...</Text>
        </View>
      ) : error && entries.length === 0 ? (
        <View style={styles.centerState}>
          <Ionicons name="cloud-offline-outline" size={44} color={colors.textMuted} />
          <Text style={styles.stateText}>{error}</Text>
          <Pressable
            onPress={() => void loadLeaderboard(category, period)}
            focusable={tvMode}
            style={({ focused }) => [styles.retryBtn, tvMode && tvFocusStyle(focused)]}
          >
            <Text style={styles.retryBtnText}>إعادة المحاولة</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={restEntries}
          keyExtractor={(item) => `${category}-${period}-${item.userId}`}
          renderItem={renderRow}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: tvMode ? 36 : 16,
            paddingBottom: myRank ? bottomPad + 140 : bottomPad + 30,
          }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadLeaderboard(category, period, true)}
              tintColor={activeAccent}
              colors={[activeAccent]}
            />
          }
          ListHeaderComponent={
            showPodium ? (
              <View style={styles.podiumSection}>
                {/* Visual layout: #2 on right, #1 elevated in center, #3 on left */}
                <View style={styles.podiumRow}>
                  {renderPodiumCard(topThree[1], 2)}
                  {renderPodiumCard(topThree[0], 1)}
                  {renderPodiumCard(topThree[2], 3)}
                </View>
                <View style={styles.dividerRow}>
                  <View style={styles.dividerLine} />
                  <Text style={styles.dividerLabel}>المراكز المتقدمة</Text>
                  <View style={styles.dividerLine} />
                </View>
              </View>
            ) : null
          }
          ListEmptyComponent={
            <View style={styles.centerState}>
              <Text style={{ fontSize: 38 }}>{isManga ? "📚" : "🌟"}</Text>
              <Text style={styles.stateText}>
                {isManga
                  ? period === "weekly"
                    ? "لا توجد فصول مانجا أو مانهوا مقروءة هذا الأسبوع بعد — ابدأ القراءة الآن وتصدّر!"
                    : "كن أول من يتصدّر لوحة شرف المانجا والمانهوا! افتح أي فصل ليُحسب تلقائياً في رصيدك."
                  : period === "weekly"
                    ? "لا توجد مشاهدات مسجلة هذا الأسبوع بعد — كن أول المتصدرين!"
                    : "لا يوجد متنافسون بعد، ابدأ المشاهدة الآن!"}
              </Text>
            </View>
          }
        />
      )}

      {/* Sticky Bottom Self-Rank Card — Solid Opaque Surface so rows never bleed through */}
      {myRank ? (
        <View style={[styles.selfBarWrap, { paddingBottom: bottomPad }]}>
          <View
            style={[
              styles.selfBar,
              {
                borderColor: activeAccent,
              },
            ]}
          >
            <View style={styles.selfBarTop}>
              <View style={styles.rowRightCluster}>
                <View
                  style={[
                    styles.selfRankPos,
                    { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
                  ]}
                >
                  <Text style={[styles.selfRankPosText, { color: activeAccent }]}>
                    {myRank.position ? `#${myRank.position}` : "—"}
                  </Text>
                </View>
                <AvatarCircle
                  uri={myRank.avatarUrl}
                  name={myRank.displayName}
                  colorIdx={myRank.avatarColor}
                  size={38}
                  ringColor={myRank.rankColor}
                />
              </View>

              <View style={styles.rowCenter}>
                <Text style={styles.rowName} numberOfLines={1}>
                  {myRank.displayName}
                </Text>
                <Text style={[styles.selfRankSub, { color: myRank.rankColor }]} numberOfLines={1}>
                  {myRank.rankIcon} {myRank.rankTitle}
                </Text>
              </View>

              <View style={styles.rowScoreBox}>
                <Text style={[styles.rowScoreVal, { color: isWhite ? "#B45309" : "#FACC15" }]}>{formatNum(myRank.episodesCount)}</Text>
                <Text style={styles.rowScoreUnit}>{unitLabel}</Text>
              </View>
            </View>

            {myRank.nextRank ? (
              <View style={styles.progressSection}>
                <Text style={styles.progressHint} numberOfLines={1}>
                  متبقي {formatNum(myRank.remainingToNext)} {unitLabel} لرتبة {myRank.nextRank.icon}{" "}
                  {myRank.nextRank.title}
                </Text>
                <View style={styles.progressTrack}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        width: `${Math.max(4, Math.round((myRank.progress || 0) * 100))}%`,
                        backgroundColor: myRank.nextRank.color || activeAccent,
                      },
                    ]}
                  />
                </View>
              </View>
            ) : (
              <Text style={[styles.progressHint, { color: colors.homeAccent, marginTop: 6 }]}>
                💎 وصلت لأعلى رتبة في Anime NOVA!
              </Text>
            )}
          </View>
        </View>
      ) : isManga && localMangaChapters > 0 ? (
        <View style={[styles.selfBarWrap, { paddingBottom: bottomPad }]}>
          <View style={[styles.selfBar, { borderColor: colors.accent }]}>
            <View style={styles.selfBarTop}>
              <View style={styles.rowCenter}>
                <Text style={styles.rowName} numberOfLines={1}>
                  تقدمك المحفوظ على الجهاز
                </Text>
                <Text style={[styles.selfRankSub, { color: colors.accent }]} numberOfLines={1}>
                  {currentUser ? "جارٍ مزامنة فصولك مع القائمة" : "سجّل دخولك لربط فصولك وترتيبك"}
                </Text>
              </View>
              <View style={styles.rowScoreBox}>
                <Text style={[styles.rowScoreVal, { color: isWhite ? "#B45309" : "#FACC15" }]}>{formatNum(localMangaChapters)}</Text>
                <Text style={styles.rowScoreUnit}>{unitLabel}</Text>
              </View>
            </View>
          </View>
        </View>
      ) : null}

      {/* Ranks Guide Modal (?) */}
      <Modal visible={helpVisible} transparent animationType="fade" onRequestClose={() => setHelpVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Pressable
                onPress={() => setHelpVisible(false)}
                focusable={tvMode}
                style={({ focused }) => [styles.modalCloseBtn, tvMode && tvFocusStyle(focused)]}
              >
                <Ionicons name="close" size={20} color={colors.textPrimary} />
              </Pressable>
              <Text style={styles.modalTitle}>
                {isManga ? "دليل رتب المانجا والمانهوا 📚" : "دليل رتب المشاهدة 🏅"}
              </Text>
              <View style={{ width: 36 }} />
            </View>

            <Text style={styles.modalDesc}>
              {isManga
                ? "كل فصل فريد تقرؤه من المانجا أو المانهوا يُحسب تلقائياً في لوحة الشرف ويُرقّي رتبتك في قراءة المانجا!"
                : "كل حلقة حقيقية تشاهدها من أي قسم في التطبيق (الأنمي، الأنمي المدبلج، الكرتون، الأنيميشن، سبيستون) تُحسب معاً في رصيدك وتُرقّي رتبتك!"}
            </Text>

            <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 360 }}>
              {ranks.map((r) => (
                <View key={r.id} style={styles.rankGuideRow}>
                  <View style={[styles.rankGuideIconBox, { backgroundColor: `${r.color}20`, borderColor: `${r.color}55` }]}>
                    <Text style={{ fontSize: 18 }}>{r.icon}</Text>
                  </View>
                  <View style={{ flex: 1, alignItems: "flex-end" }}>
                    <Text style={[styles.rankGuideTitle, { color: r.color }]}>{r.title}</Text>
                    <Text style={styles.rankGuideReq}>
                      {r.minEpisodes === 0
                        ? "عند بداية رحلتك"
                        : `ابتداءً من ${formatNum(r.minEpisodes)} ${unitLabel}`}
                    </Text>
                  </View>
                </View>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Public Profile Modal on User Row Tap */}
      <PublicProfileModal
        visible={Boolean(selectedUser)}
        userId={selectedUser?.userId || null}
        fallbackName={selectedUser?.displayName}
        fallbackAvatar={selectedUser?.avatarUrl || null}
        onClose={() => setSelectedUser(null)}
      />
    </View>
  );
}

function createStyles(colors: ThemePalette, isWhite: boolean) {
  return StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  ambientGlow: {
    position: "absolute",
    top: -80,
    alignSelf: "center",
    width: 340,
    height: 220,
    borderRadius: 170,
  },
  header: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 10,
    gap: 10,
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitleWrap: { flex: 1, alignItems: "center" },
  headerTitle: {
    fontSize: 19,
    fontFamily: "Cairo_800ExtraBold",
    color: colors.textPrimary,
    textAlign: "center",
  },
  headerSub: {
    fontSize: 11,
    fontFamily: "Cairo_600SemiBold",
    color: colors.textSecondary,
    marginTop: -2,
    textAlign: "center",
  },
  categoryWrap: {
    flexDirection: ROW_RTL,
    marginHorizontal: 16,
    marginBottom: 8,
    gap: 8,
  },
  catBtn: {
    flex: 1,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 13,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  catBtnWatchActive: {
    backgroundColor: colors.accentSurface,
    borderColor: colors.homeAccent,
  },
  catBtnMangaActive: {
    backgroundColor: colors.accentSurface,
    borderColor: colors.accent,
  },
  catBtnText: {
    fontSize: 12.5,
    fontFamily: "Cairo_800ExtraBold",
    color: colors.textSecondary,
  },
  segmentWrap: {
    flexDirection: ROW_RTL,
    marginHorizontal: 16,
    marginBottom: 12,
    backgroundColor: colors.card,
    borderRadius: 14,
    padding: 4,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 6,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  segmentBtnActive: {
    backgroundColor: "rgba(250, 204, 21, 0.18)",
    borderWidth: 1,
    borderColor: "rgba(217, 164, 32, 0.55)",
  },
  segmentText: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
    color: colors.textSecondary,
  },
  segmentTextActive: {
    color: isWhite ? "#92400E" : "#FACC15",
  },
  podiumSection: { marginTop: 4, marginBottom: 10 },
  podiumRow: {
    flexDirection: ROW_RTL,
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 8,
    paddingTop: 8,
  },
  podiumSlot: { flex: 1 },
  podiumFirst: { marginBottom: 12 },
  podiumSide: { marginBottom: 0 },
  podiumCard: {
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingBottom: 12,
    alignItems: "center",
    gap: 5,
  },
  placeBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 2,
  },
  placeBadgeText: { fontSize: 11, fontFamily: "Cairo_800ExtraBold" },
  podiumName: {
    fontSize: 12,
    fontFamily: "Cairo_800ExtraBold",
    color: colors.textPrimary,
    textAlign: "center",
    marginTop: 2,
  },
  podiumRankPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 7,
    borderWidth: 1,
    maxWidth: "100%",
  },
  podiumRankText: { fontSize: 10, fontFamily: "Cairo_700Bold", textAlign: "center" },
  podiumScore: { fontSize: 16, fontFamily: "Cairo_800ExtraBold", marginTop: 2 },
  podiumUnit: { fontSize: 10, fontFamily: "Cairo_600SemiBold", color: colors.textSecondary, marginTop: -5 },
  dividerRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
    marginTop: 14,
    marginBottom: 4,
  },
  dividerLine: { flex: 1, height: 1, backgroundColor: colors.border },
  dividerLabel: { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
  rowCard: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 15,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 8,
    gap: 10,
  },
  rowCardMe: {
    borderColor: colors.homeAccent,
    backgroundColor: colors.accentSurface,
  },
  rowCardMeManga: {
    borderColor: colors.accent,
    backgroundColor: colors.accentSurface,
  },
  rowRightCluster: { flexDirection: ROW_RTL, alignItems: "center", gap: 10 },
  rankNumBox: {
    minWidth: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 5,
  },
  rankNumText: { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary },
  rowCenter: { flex: 1, alignItems: "flex-end", gap: 3 },
  rowNameLine: { flexDirection: ROW_RTL, alignItems: "center", gap: 6 },
  rowName: { fontSize: 14, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "right" },
  meTag: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    backgroundColor: colors.accentSurface,
    borderWidth: 1,
    borderColor: colors.accentBorder,
  },
  meTagText: { fontSize: 10, fontFamily: "Cairo_800ExtraBold", color: colors.homeAccent },
  rowRankPill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 7,
    borderWidth: 1,
  },
  rowRankText: { fontSize: 11, fontFamily: "Cairo_700Bold" },
  rowScoreBox: { alignItems: "center", minWidth: 52 },
  rowScoreVal: { fontSize: 16, fontFamily: "Cairo_800ExtraBold" },
  rowScoreUnit: { fontSize: 10, fontFamily: "Cairo_600SemiBold", color: colors.textSecondary, marginTop: -3 },
  selfBarWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 14,
    paddingTop: 10,
    backgroundColor: colors.background,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  selfBar: {
    borderRadius: 16,
    borderWidth: 1,
    backgroundColor: colors.card,
    paddingHorizontal: 14,
    paddingVertical: 11,
    shadowColor: "#000",
    shadowOpacity: 0.45,
    shadowRadius: 12,
    elevation: 10,
  },
  selfBarTop: { flexDirection: ROW_RTL, alignItems: "center", gap: 10 },
  selfRankPos: {
    minWidth: 36,
    height: 32,
    borderRadius: 9,
    backgroundColor: colors.accentSurface,
    borderWidth: 1,
    borderColor: colors.accentBorder,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  selfRankPosText: { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.homeAccent },
  selfRankSub: { fontSize: 11.5, fontFamily: "Cairo_700Bold" },
  progressSection: { marginTop: 8, gap: 4 },
  progressHint: { fontSize: 11, fontFamily: "Cairo_600SemiBold", color: colors.textSecondary, textAlign: "right" },
  progressTrack: {
    height: 5,
    borderRadius: 4,
    backgroundColor: colors.surfaceElevated,
    overflow: "hidden",
    flexDirection: ROW_RTL,
  },
  progressFill: { height: "100%", borderRadius: 4 },
  centerState: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 12 },
  stateText: { fontSize: 14, fontFamily: "Cairo_600SemiBold", color: colors.textSecondary, textAlign: "center", lineHeight: 22 },
  retryBtn: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: colors.accentSurface,
    borderWidth: 1,
    borderColor: colors.accentBorder,
  },
  retryBtnText: { fontSize: 13, fontFamily: "Cairo_700Bold", color: colors.homeAccent },
  modalBackdrop: {
    flex: 1,
    backgroundColor: colors.overlay,
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  modalCard: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: colors.card,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 18,
  },
  modalHeader: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  modalCloseBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: colors.surfaceElevated,
    alignItems: "center",
    justifyContent: "center",
  },
  modalTitle: { fontSize: 17, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary },
  modalDesc: {
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
    color: colors.textSecondary,
    textAlign: "right",
    lineHeight: 20,
    marginBottom: 14,
  },
  rankGuideRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 12,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  rankGuideIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  rankGuideTitle: { fontSize: 14, fontFamily: "Cairo_800ExtraBold" },
  rankGuideReq: { fontSize: 11.5, fontFamily: "Cairo_600SemiBold", color: colors.textSecondary },
  });
}
