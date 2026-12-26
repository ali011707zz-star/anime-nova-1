import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  I18nManager,
  Image,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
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

// Refined neutral/cinema avatar fallback palettes
const AVATAR_PALETTES: [string, string][] = [
  ["#2B303D", "#171922"],
  ["#3B3228", "#1C1814"],
  ["#263238", "#141A1F"],
  ["#2E2A38", "#181620"],
  ["#2B3530", "#161C19"],
  ["#382D2B", "#1E1716"],
];

type LeaderboardCategory = "watch" | "manga";
type LeaderboardPeriod = "all" | "weekly";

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

interface CachedBoardData {
  fetchedAt: number;
  userId: string | null;
  unitLabel: string;
  entries: LeaderboardEntry[];
  ranks: RankTier[];
  myRank: SelfRank | null;
  totalUsers: number;
}

const CLIENT_CACHE_TTL_MS = 2 * 60 * 1000;
const boardCache = new Map<string, CachedBoardData>();

function cacheKeyOf(cat: LeaderboardCategory, per: LeaderboardPeriod): string {
  return `${cat}:${per}`;
}

function formatNum(n: number): string {
  try {
    return Number(n || 0).toLocaleString("en-US");
  } catch {
    return String(n || 0);
  }
}

const AvatarCircle = React.memo(function AvatarCircle({
  uri,
  name,
  colorIdx = 0,
  size = 44,
  ringColor = "rgba(255,255,255,0.18)",
  ringWidth = 1.5,
  cardBg,
}: {
  uri?: string | null;
  name: string;
  colorIdx?: number;
  size?: number;
  ringColor?: string;
  ringWidth?: number;
  cardBg: string;
}) {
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
        backgroundColor: cardBg,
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
          colors={palette}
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
});

const LeaderboardRow = React.memo(function LeaderboardRow({
  item,
  isMe,
  isWhite,
  unitLabel,
  tvMode,
  colors,
  styles,
  onSelect,
}: {
  item: LeaderboardEntry;
  isMe: boolean;
  isWhite: boolean;
  unitLabel: string;
  tvMode: boolean;
  colors: ThemePalette;
  styles: ReturnType<typeof createStyles>;
  onSelect: (entry: LeaderboardEntry) => void;
}) {
  const medalColor =
    item.position === 1
      ? isWhite
        ? "#B45309"
        : "#D4AF37"
      : item.position === 2
        ? isWhite
          ? "#64748B"
          : "#CBD5E1"
        : item.position === 3
          ? isWhite
            ? "#B45309"
            : "#D97706"
          : colors.textMuted;

  return (
    <Pressable
      onPress={() => onSelect(item)}
      focusable={tvMode}
      style={({ pressed, focused }) => [
        styles.rowCard,
        isMe && styles.rowCardMe,
        pressed && { opacity: 0.86 },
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
          ringColor={isMe ? colors.textPrimary : colors.border}
          cardBg={colors.card}
        />
      </View>

      {/* Center: Name + Rank badge */}
      <View style={styles.rowCenter}>
        <View style={styles.rowNameLine}>
          <Text style={styles.rowName} numberOfLines={1}>
            {item.displayName}
          </Text>
          {isMe ? (
            <View style={styles.meTag}>
              <Text style={styles.meTagText}>أنت</Text>
            </View>
          ) : null}
        </View>
        <View style={[styles.rowRankPill, { backgroundColor: `${item.rankColor}18`, borderColor: `${item.rankColor}3A` }]}>
          <Text style={[styles.rowRankText, { color: item.rankColor }]} numberOfLines={1}>
            {item.rankIcon} {item.rankTitle}
          </Text>
        </View>
      </View>

      {/* Physical LEFT: Episode / Chapter count */}
      <View style={styles.rowScoreBox}>
        <Text style={styles.rowScoreVal}>{formatNum(item.episodesCount)}</Text>
        <Text style={styles.rowScoreUnit}>{unitLabel}</Text>
      </View>
    </Pressable>
  );
});

export default function LeaderboardScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { tv: tvMode } = useTvMetrics();
  const { currentUser, theme } = useApp();
  const colors = useColors();
  const isWhite = theme === "white";
  const styles = useMemo(() => createStyles(colors, isWhite), [colors, isWhite]);

  const [category, setCategory] = useState<LeaderboardCategory>("watch");
  const [period, setPeriod] = useState<LeaderboardPeriod>("all");

  const initialCached = boardCache.get(cacheKeyOf("watch", "all"));
  const [unitLabel, setUnitLabel] = useState<string>(initialCached?.unitLabel || "حلقة");
  const [entries, setEntries] = useState<LeaderboardEntry[]>(initialCached?.entries || []);
  const [ranks, setRanks] = useState<RankTier[]>(initialCached?.ranks || []);
  const [myRank, setMyRank] = useState<SelfRank | null>(initialCached?.myRank || null);
  const [totalUsers, setTotalUsers] = useState<number>(initialCached?.totalUsers || 0);
  const [localMangaChapters, setLocalMangaChapters] = useState(0);
  const [loading, setLoading] = useState(!initialCached);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [helpVisible, setHelpVisible] = useState(false);
  const [selectedUser, setSelectedUser] = useState<LeaderboardEntry | null>(null);

  const reqSeqRef = useRef(0);
  const syncedMangaSessionRef = useRef(false);
  const currentUserId = currentUser?.id ? String(currentUser.id) : null;

  const topPad = Platform.OS === "web" ? 10 : Math.max(insets.top, 12);
  const bottomPad = Platform.OS === "web" ? 12 : Math.max(insets.bottom, 10);

  const fetchBoardFromApi = useCallback(
    async (cat: LeaderboardCategory, per: LeaderboardPeriod, forceRefresh = false): Promise<CachedBoardData> => {
      const url = `${getBaseUrl()}/api/leaderboard?category=${cat}&period=${per}&limit=50${forceRefresh ? "&refresh=1" : ""}`;
      const res = await secureFetch(url);
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || "تعذر تحميل القائمة");
      }
      const next: CachedBoardData = {
        fetchedAt: Date.now(),
        userId: currentUserId,
        unitLabel: data.unitLabel || (cat === "manga" ? "فصل" : "حلقة"),
        entries: Array.isArray(data.entries) ? data.entries : [],
        ranks: Array.isArray(data.ranks) ? data.ranks : [],
        myRank: data.myRank || null,
        totalUsers: Number(data.totalRankedUsers || 0),
      };
      boardCache.set(cacheKeyOf(cat, per), next);
      return next;
    },
    [currentUserId],
  );

  const applyBoardData = useCallback((d: CachedBoardData) => {
    setUnitLabel(d.unitLabel);
    setEntries(d.entries);
    setRanks(d.ranks);
    setMyRank(d.myRank);
    setTotalUsers(d.totalUsers);
  }, []);

  const loadLeaderboard = useCallback(
    async (targetCategory: LeaderboardCategory, targetPeriod: LeaderboardPeriod, isRefresh = false) => {
      const seq = ++reqSeqRef.current;
      const key = cacheKeyOf(targetCategory, targetPeriod);
      const cached = boardCache.get(key);
      const cacheFresh =
        !isRefresh &&
        Boolean(cached) &&
        cached!.userId === currentUserId &&
        Date.now() - cached!.fetchedAt < CLIENT_CACHE_TTL_MS;

      setError(null);

      // Instant 0ms render from cache when switching tabs
      if (cached && cached.userId === currentUserId) {
        applyBoardData(cached);
        setLoading(false);
        if (isRefresh) setRefreshing(true);
      } else if (isRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }

      if (targetCategory === "manga") {
        void getTotalMangaChaptersReadCount().then(setLocalMangaChapters).catch(() => {});
      }

      try {
        // Only refetch if cache is stale/missing or explicit pull-to-refresh
        if (!cacheFresh) {
          const fresh = await fetchBoardFromApi(targetCategory, targetPeriod, isRefresh);
          if (reqSeqRef.current !== seq) return;
          applyBoardData(fresh);
        }

        // Background non-blocking manga chapter sync -> silently refreshes manga board only if new chapters were added
        if (currentUserId && (targetCategory === "manga" || !syncedMangaSessionRef.current)) {
          syncedMangaSessionRef.current = true;
          void syncLocalMangaReadsToLeaderboard(isRefresh)
            .then(async (added) => {
              if (added > 0) {
                boardCache.delete(cacheKeyOf("manga", "all"));
                boardCache.delete(cacheKeyOf("manga", "weekly"));
                const updated = await fetchBoardFromApi("manga", targetPeriod, true).catch(() => null);
                if (updated && targetCategory === "manga" && reqSeqRef.current === seq) {
                  applyBoardData(updated);
                }
              }
            })
            .catch(() => {});
        }

        // Silent sibling prefetch so switching between Watch/Manga and All/Weekly is instant
        const siblingCat: LeaderboardCategory = targetCategory === "watch" ? "manga" : "watch";
        const siblingPer: LeaderboardPeriod = targetPeriod === "all" ? "weekly" : "all";
        const prefetchTargets: Array<[LeaderboardCategory, LeaderboardPeriod]> = [
          [targetCategory, siblingPer],
          [siblingCat, targetPeriod],
        ];
        for (const [pCat, pPer] of prefetchTargets) {
          const pCached = boardCache.get(cacheKeyOf(pCat, pPer));
          if (!pCached || pCached.userId !== currentUserId || Date.now() - pCached.fetchedAt >= CLIENT_CACHE_TTL_MS) {
            void fetchBoardFromApi(pCat, pPer, false).catch(() => {});
          }
        }
      } catch (e: any) {
        if (reqSeqRef.current !== seq) return;
        if (!cached) {
          setError(e?.message || "تعذر تحميل أبرز المستخدمين حالياً");
        }
      } finally {
        if (reqSeqRef.current === seq) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [applyBoardData, currentUserId, fetchBoardFromApi],
  );

  useEffect(() => {
    void loadLeaderboard(category, period, false);
  }, [category, period, loadLeaderboard]);

  const handleSelectUser = useCallback((entry: LeaderboardEntry) => {
    setSelectedUser(entry);
  }, []);

  const isManga = category === "manga";
  const topThree = useMemo(() => entries.slice(0, 3), [entries]);
  const restEntries = useMemo(() => (entries.length >= 3 ? entries.slice(3) : entries), [entries]);
  const showPodium = entries.length >= 3;
  const goldAccent = isWhite ? "#B45309" : "#D4AF37";

  const renderPodiumCard = useCallback(
    (item: LeaderboardEntry, place: 1 | 2 | 3) => {
      const isFirst = place === 1;
      const accent =
        place === 1
          ? isWhite
            ? "#B45309"
            : "#D4AF37"
          : place === 2
            ? isWhite
              ? "#64748B"
              : "#CBD5E1"
            : isWhite
              ? "#B45309"
              : "#D97706";
      const gradColors: [string, string] =
        place === 1
          ? ["rgba(212, 175, 55, 0.20)", colors.card]
          : place === 2
            ? ["rgba(203, 213, 225, 0.14)", colors.card]
            : ["rgba(217, 119, 6, 0.14)", colors.card];

      const podiumRankLabel = item.rankShortTitle || item.rankTitle;

      return (
        <Pressable
          key={item.userId}
          onPress={() => handleSelectUser(item)}
          focusable={tvMode}
          style={({ pressed, focused }) => [
            styles.podiumSlot,
            isFirst ? styles.podiumFirst : styles.podiumSide,
            pressed && { opacity: 0.86, transform: [{ scale: 0.98 }] },
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <LinearGradient
            colors={gradColors}
            style={[
              styles.podiumCard,
              {
                borderColor: isFirst ? "rgba(212, 175, 55, 0.58)" : colors.border,
                paddingTop: isFirst ? 14 : 11,
              },
            ]}
          >
            <View style={[styles.placeBadge, { backgroundColor: `${accent}20`, borderColor: `${accent}55` }]}>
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
              cardBg={colors.card}
            />

            <Text style={[styles.podiumName, isFirst && { fontSize: 13.5 }]} numberOfLines={1}>
              {item.displayName}
            </Text>

            <View style={[styles.podiumRankPill, { backgroundColor: `${item.rankColor}1C`, borderColor: `${item.rankColor}40` }]}>
              <Text style={[styles.podiumRankText, { color: item.rankColor }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
                {item.rankIcon} {podiumRankLabel}
              </Text>
            </View>

            <Text style={[styles.podiumScore, { color: accent }]}>{formatNum(item.episodesCount)}</Text>
            <Text style={styles.podiumUnit}>{unitLabel}</Text>
          </LinearGradient>
        </Pressable>
      );
    },
    [colors.border, colors.card, handleSelectUser, isWhite, styles, tvMode, unitLabel],
  );

  const renderRow = useCallback(
    ({ item }: { item: LeaderboardEntry }) => (
      <LeaderboardRow
        item={item}
        isMe={Boolean(currentUserId && String(item.userId) === currentUserId)}
        isWhite={isWhite}
        unitLabel={unitLabel}
        tvMode={tvMode}
        colors={colors}
        styles={styles}
        onSelect={handleSelectUser}
      />
    ),
    [colors, currentUserId, handleSelectUser, isWhite, styles, tvMode, unitLabel],
  );

  const keyExtractor = useCallback(
    (item: LeaderboardEntry) => `${category}-${period}-${item.userId}`,
    [category, period],
  );

  return (
    <View style={styles.root}>
      {/* Subtle monochrome top sheen */}
      <View
        pointerEvents="none"
        style={[
          styles.ambientGlow,
          { backgroundColor: isWhite ? "rgba(180, 83, 9, 0.06)" : "rgba(212, 175, 55, 0.08)" },
        ]}
      />

      {/* Header */}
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
          <Text style={styles.headerTitle}>لوحة الشرف</Text>
          <Text style={styles.headerSub} numberOfLines={1}>
            {isManga
              ? totalUsers > 0
                ? `${formatNum(totalUsers)} قارئ · فصول المانجا والمانهوا`
                : "قراء المانجا والمانهوا"
              : totalUsers > 0
                ? `${formatNum(totalUsers)} متابع · كل أقسام الأنمي والكرتون`
                : "جميع أقسام الأنمي والكرتون والمدبلج"}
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
          <Ionicons name="ribbon-outline" size={20} color={goldAccent} />
        </Pressable>
      </View>

      {/* Category Switcher: Watch vs Manga */}
      <View style={styles.categoryWrap}>
        <Pressable
          onPress={() => setCategory("watch")}
          focusable={tvMode}
          style={({ focused }) => [
            styles.catBtn,
            category === "watch" && styles.catBtnActive,
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Ionicons
            name={category === "watch" ? "tv" : "tv-outline"}
            size={16}
            color={category === "watch" ? colors.buttonText : colors.textSecondary}
          />
          <Text style={[styles.catBtnText, category === "watch" && styles.catBtnTextActive]}>
            الأنمي والمشاهدة
          </Text>
        </Pressable>

        <Pressable
          onPress={() => setCategory("manga")}
          focusable={tvMode}
          style={({ focused }) => [
            styles.catBtn,
            category === "manga" && styles.catBtnActive,
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Ionicons
            name={category === "manga" ? "book" : "book-outline"}
            size={16}
            color={category === "manga" ? colors.buttonText : colors.textSecondary}
          />
          <Text style={[styles.catBtnText, category === "manga" && styles.catBtnTextActive]}>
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
          <Text style={[styles.segmentText, period === "all" && styles.segmentTextActive]}>الإجمالي</Text>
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
          <Text style={[styles.segmentText, period === "weekly" && styles.segmentTextActive]}>نجوم الأسبوع</Text>
        </Pressable>
      </View>

      {/* Main Content */}
      {loading && entries.length === 0 ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={colors.textPrimary} />
          <Text style={styles.stateText}>جاري تجهيز لوحة الشرف...</Text>
        </View>
      ) : error && entries.length === 0 ? (
        <View style={styles.centerState}>
          <Ionicons name="cloud-offline-outline" size={44} color={colors.textMuted} />
          <Text style={styles.stateText}>{error}</Text>
          <Pressable
            onPress={() => void loadLeaderboard(category, period, true)}
            focusable={tvMode}
            style={({ focused }) => [styles.retryBtn, tvMode && tvFocusStyle(focused)]}
          >
            <Text style={styles.retryBtnText}>إعادة المحاولة</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={restEntries}
          keyExtractor={keyExtractor}
          renderItem={renderRow}
          showsVerticalScrollIndicator={false}
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews={Platform.OS === "android"}
          contentContainerStyle={{
            paddingHorizontal: tvMode ? 36 : 16,
            paddingBottom: myRank ? bottomPad + 144 : bottomPad + 30,
          }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadLeaderboard(category, period, true)}
              tintColor={colors.textPrimary}
              colors={[colors.textPrimary]}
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
                  <Text style={styles.dividerLabel}>بقية المتصدرين</Text>
                  <View style={styles.dividerLine} />
                </View>
              </View>
            ) : null
          }
          ListEmptyComponent={
            <View style={styles.centerState}>
              <Ionicons name={isManga ? "book-outline" : "trophy-outline"} size={44} color={colors.textMuted} />
              <Text style={styles.stateText}>
                {isManga
                  ? period === "weekly"
                    ? "لا توجد فصول مانجا مقروءة هذا الأسبوع بعد — ابدأ القراءة الآن وتصدّر!"
                    : "كن أول من يتصدّر لوحة شرف المانجا والمانهوا! افتح أي فصل ليُحسب تلقائياً في رصيدك."
                  : period === "weekly"
                    ? "لا توجد مشاهدات مسجلة هذا الأسبوع بعد — كن أول المتصدرين!"
                    : "لا يوجد متنافسون بعد، ابدأ المشاهدة الآن!"}
              </Text>
            </View>
          }
        />
      )}

      {/* Sticky Bottom Self-Rank Card */}
      {myRank ? (
        <View style={[styles.selfBarWrap, { paddingBottom: bottomPad }]}>
          <View style={styles.selfBar}>
            <View style={styles.selfBarTop}>
              <View style={styles.rowRightCluster}>
                <View style={styles.selfRankPos}>
                  <Text style={styles.selfRankPosText}>
                    {myRank.position ? `#${myRank.position}` : "—"}
                  </Text>
                </View>
                <AvatarCircle
                  uri={myRank.avatarUrl}
                  name={myRank.displayName}
                  colorIdx={myRank.avatarColor}
                  size={38}
                  ringColor={myRank.rankColor}
                  cardBg={colors.card}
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
                <Text style={[styles.rowScoreVal, { color: goldAccent }]}>{formatNum(myRank.episodesCount)}</Text>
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
                        backgroundColor: myRank.nextRank.color || goldAccent,
                      },
                    ]}
                  />
                </View>
              </View>
            ) : (
              <Text style={[styles.progressHint, { color: goldAccent, marginTop: 6 }]}>
                💎 وصلت لأعلى رتبة في Anime NOVA!
              </Text>
            )}
          </View>
        </View>
      ) : isManga && localMangaChapters > 0 ? (
        <View style={[styles.selfBarWrap, { paddingBottom: bottomPad }]}>
          <View style={styles.selfBar}>
            <View style={styles.selfBarTop}>
              <View style={styles.rowCenter}>
                <Text style={styles.rowName} numberOfLines={1}>
                  تقدمك المحفوظ على الجهاز
                </Text>
                <Text style={[styles.selfRankSub, { color: colors.textSecondary }]} numberOfLines={1}>
                  {currentUser ? "جارٍ مزامنة فصولك مع القائمة..." : "سجّل دخولك لربط فصولك وترتيبك"}
                </Text>
              </View>
              <View style={styles.rowScoreBox}>
                <Text style={[styles.rowScoreVal, { color: goldAccent }]}>{formatNum(localMangaChapters)}</Text>
                <Text style={styles.rowScoreUnit}>{unitLabel}</Text>
              </View>
            </View>
          </View>
        </View>
      ) : null}

      {/* Ranks Guide Modal */}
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
                {isManga ? "دليل رتب المانجا والمانهوا" : "دليل رتب المشاهدة"}
              </Text>
              <View style={{ width: 34 }} />
            </View>

            <Text style={styles.modalDesc}>
              {isManga
                ? "كل فصل فريد تقرؤه من المانجا أو المانهوا يُحسب تلقائياً في لوحة الشرف ويُرقّي رتبتك."
                : "كل حلقة حقيقية تشاهدها من أي قسم في التطبيق (الأنمي، المدبلج، الكرتون، الأنيميشن) تُحسب معاً في رصيدك."}
            </Text>

            <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 360 }}>
              {ranks.map((r) => (
                <View key={r.id} style={styles.rankGuideRow}>
                  <View style={[styles.rankGuideIconBox, { backgroundColor: `${r.color}1C`, borderColor: `${r.color}4A` }]}>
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
      top: -90,
      alignSelf: "center",
      width: 340,
      height: 210,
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
      height: 42,
      paddingHorizontal: 10,
      borderRadius: 13,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    catBtnActive: {
      backgroundColor: colors.button,
      borderColor: colors.button,
    },
    catBtnText: {
      fontSize: 12.5,
      fontFamily: "Cairo_800ExtraBold",
      color: colors.textSecondary,
    },
    catBtnTextActive: {
      color: colors.buttonText,
    },
    segmentWrap: {
      flexDirection: ROW_RTL,
      marginHorizontal: 16,
      marginBottom: 12,
      backgroundColor: colors.card,
      borderRadius: 13,
      padding: 4,
      borderWidth: 1,
      borderColor: colors.border,
      gap: 6,
    },
    segmentBtn: {
      flex: 1,
      height: 36,
      borderRadius: 10,
      alignItems: "center",
      justifyContent: "center",
    },
    segmentBtnActive: {
      backgroundColor: isWhite ? "rgba(180,83,9,0.12)" : "rgba(212,175,55,0.16)",
      borderWidth: 1,
      borderColor: isWhite ? "rgba(180,83,9,0.35)" : "rgba(212,175,55,0.42)",
    },
    segmentText: {
      fontSize: 12.5,
      fontFamily: "Cairo_700Bold",
      color: colors.textSecondary,
    },
    segmentTextActive: {
      color: isWhite ? "#92400E" : "#E8C864",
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
    podiumScore: { fontSize: 16, fontFamily: "Cairo_800ExtraBold", marginTop: 2, fontVariant: ["tabular-nums"] },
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
      borderColor: "rgba(255,255,255,0.34)",
      backgroundColor: colors.surfaceElevated,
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
    rankNumText: { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, fontVariant: ["tabular-nums"] },
    rowCenter: { flex: 1, alignItems: "flex-end", gap: 3 },
    rowNameLine: { flexDirection: ROW_RTL, alignItems: "center", gap: 6 },
    rowName: { fontSize: 14, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "right" },
    meTag: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: 6,
      backgroundColor: colors.button,
    },
    meTagText: { fontSize: 10, fontFamily: "Cairo_800ExtraBold", color: colors.buttonText },
    rowRankPill: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 7,
      borderWidth: 1,
    },
    rowRankText: { fontSize: 11, fontFamily: "Cairo_700Bold" },
    rowScoreBox: { alignItems: "center", minWidth: 52 },
    rowScoreVal: { fontSize: 16, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, fontVariant: ["tabular-nums"] },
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
      borderColor: "rgba(255,255,255,0.22)",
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
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 6,
    },
    selfRankPosText: { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, fontVariant: ["tabular-nums"] },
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
      backgroundColor: colors.button,
    },
    retryBtnText: { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.buttonText },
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
