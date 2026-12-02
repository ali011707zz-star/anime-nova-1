import React, { useCallback, useEffect, useState } from "react";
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

// Guarantees child[0] is ALWAYS on the physical RIGHT side of the screen regardless of OS RTL flag.
const ROW_RTL = (I18nManager.isRTL ? "row" : "row-reverse") as "row" | "row-reverse";

const AVATAR_PALETTES = [
  ["#06B6D4", "#3B82F6"],
  ["#8B5CF6", "#EC4899"],
  ["#F59E0B", "#EF4444"],
  ["#10B981", "#06B6D4"],
  ["#6366F1", "#A855F7"],
  ["#EC4899", "#F97316"],
];

interface RankTier {
  id: string;
  minEpisodes: number;
  title: string;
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
        backgroundColor: "rgba(15, 23, 42, 0.9)",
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
  const { currentUser } = useApp();

  const [period, setPeriod] = useState<"all" | "weekly">("all");
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [ranks, setRanks] = useState<RankTier[]>([]);
  const [myRank, setMyRank] = useState<SelfRank | null>(null);
  const [totalUsers, setTotalUsers] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [helpVisible, setHelpVisible] = useState(false);
  const [selectedUser, setSelectedUser] = useState<LeaderboardEntry | null>(null);

  const topPad = Platform.OS === "web" ? 10 : Math.max(insets.top, 12);
  const bottomPad = Platform.OS === "web" ? 12 : Math.max(insets.bottom, 10);

  const loadLeaderboard = useCallback(async (targetPeriod: "all" | "weekly", isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await secureFetch(`${getBaseUrl()}/api/leaderboard?period=${targetPeriod}&limit=50`);
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || "تعذر تحميل القائمة");
      }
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
  }, []);

  useEffect(() => {
    void loadLeaderboard(period);
  }, [period, loadLeaderboard]);

  const topThree = entries.slice(0, 3);
  const restEntries = entries.length >= 3 ? entries.slice(3) : entries;
  const showPodium = entries.length >= 3;

  const renderPodiumCard = (item: LeaderboardEntry, place: 1 | 2 | 3) => {
    const isFirst = place === 1;
    const accent = place === 1 ? "#FACC15" : place === 2 ? "#E2E8F0" : "#FB923C";
    const gradColors: [string, string] =
      place === 1
        ? ["rgba(250, 204, 21, 0.22)", "rgba(15, 23, 42, 0.92)"]
        : place === 2
          ? ["rgba(226, 232, 240, 0.14)", "rgba(15, 23, 42, 0.90)"]
          : ["rgba(251, 146, 60, 0.16)", "rgba(15, 23, 42, 0.90)"];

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
            isFirst && styles.podiumCardFirst,
            { borderColor: `${accent}66` },
          ]}
        >
          <View style={[styles.placeBadge, { backgroundColor: `${accent}25`, borderColor: `${accent}88` }]}>
            <Text style={[styles.placeBadgeText, { color: accent }]}>
              {place === 1 ? "👑 #1" : place === 2 ? "🥈 #2" : "🥉 #3"}
            </Text>
          </View>

          <AvatarCircle
            uri={item.avatarUrl}
            name={item.displayName}
            colorIdx={item.avatarColor}
            size={isFirst ? (tvMode ? 76 : 62) : (tvMode ? 60 : 48)}
            ringColor={accent}
            ringWidth={isFirst ? 2.5 : 2}
          />

          <Text style={[styles.podiumName, isFirst && styles.podiumNameFirst]} numberOfLines={1}>
            {item.displayName}
          </Text>

          <View style={[styles.podiumRankPill, { backgroundColor: `${item.rankColor}20` }]}>
            <Text style={[styles.podiumRankText, { color: item.rankColor }]} numberOfLines={1}>
              {item.rankIcon} {item.rankTitle}
            </Text>
          </View>

          <View style={styles.podiumCountBox}>
            <Text style={[styles.podiumCountNum, { color: accent }]}>
              {formatNum(item.episodesCount)}
            </Text>
            <Text style={styles.podiumCountLabel}>حلقة</Text>
          </View>
        </LinearGradient>
      </Pressable>
    );
  };

  const renderRow = ({ item }: { item: LeaderboardEntry }) => {
    const isMe = Boolean(currentUser?.id && String(currentUser.id) === String(item.userId));
    return (
      <Pressable
        onPress={() => setSelectedUser(item)}
        focusable={tvMode}
        style={({ pressed, focused }) => [
          styles.rowCard,
          isMe && styles.rowCardMe,
          pressed && { opacity: 0.85 },
          tvMode && tvFocusStyle(focused),
        ]}
      >
        {/* Physical RIGHT: Rank number + Avatar + Name/Rank */}
        <View style={styles.rowRightGroup}>
          <View style={[styles.rankNumBox, isMe && styles.rankNumBoxMe]}>
            <Text style={[styles.rankNumText, isMe && { color: "#38BDF8" }]}>
              {item.position}
            </Text>
          </View>

          <AvatarCircle
            uri={item.avatarUrl}
            name={item.displayName}
            colorIdx={item.avatarColor}
            size={tvMode ? 52 : 42}
            ringColor={`${item.rankColor}99`}
            ringWidth={1.6}
          />

          <View style={styles.rowUserMeta}>
            <View style={styles.rowNameLine}>
              <Text style={[styles.rowName, tvMode && styles.tvRowName]} numberOfLines={1}>
                {item.displayName}
              </Text>
              {isMe ? (
                <View style={styles.meBadge}>
                  <Text style={styles.meBadgeText}>أنت</Text>
                </View>
              ) : null}
            </View>
            <View style={[styles.rowTierPill, { backgroundColor: `${item.rankColor}18`, borderColor: `${item.rankColor}44` }]}>
              <Text style={[styles.rowTierText, { color: item.rankColor }]} numberOfLines={1}>
                {item.rankIcon} {item.rankTitle}
              </Text>
            </View>
          </View>
        </View>

        {/* Physical LEFT: Episode counter */}
        <View style={styles.rowCountWrap}>
          <Text style={[styles.rowCountNum, tvMode && styles.tvRowCountNum]}>
            {formatNum(item.episodesCount)}
          </Text>
          <Text style={styles.rowCountLabel}>حلقة</Text>
        </View>
      </Pressable>
    );
  };

  return (
    <View style={styles.container}>
      <LinearGradient
        colors={["#091428", "#070D1B", "#050811"]}
        style={StyleSheet.absoluteFill}
      />

      {/* ── Top Header: Physical Top-Right Back Arrow + Center Title + Physical Top-Left Help ── */}
      <View style={[styles.headerWrap, { paddingTop: topPad + 6 }]}>
        <View style={styles.headerRow}>
          <Pressable
            onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)" as any))}
            focusable={tvMode}
            hasTVPreferredFocus={tvMode}
            accessibilityRole="button"
            accessibilityLabel="رجوع"
            style={({ pressed, focused }) => [
              styles.headerIconBtn,
              pressed && { opacity: 0.78 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name="chevron-forward" size={tvMode ? 26 : 22} color="#F8FAFC" />
          </Pressable>

          <View style={styles.headerCenter}>
            <View style={styles.headerTitleRow}>
              <Text style={[styles.headerTitle, tvMode && styles.tvHeaderTitle]}>أبرز المستخدمين</Text>
              <Ionicons name="trophy" size={tvMode ? 22 : 17} color="#FACC15" />
            </View>
            <Text style={styles.headerSub}>
              {totalUsers > 0
                ? `${formatNum(totalUsers)} متابع يتنافسون ${period === "weekly" ? "هذا الأسبوع" : "في لوحة الشرف"}`
                : "لوحة شرف متابعي Anime NOVA"}
            </Text>
          </View>

          <Pressable
            onPress={() => setHelpVisible(true)}
            focusable={tvMode}
            accessibilityRole="button"
            accessibilityLabel="شرح الرتب والألقاب"
            style={({ pressed, focused }) => [
              styles.headerIconBtn,
              pressed && { opacity: 0.78 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name="help-circle-outline" size={tvMode ? 26 : 22} color="#38BDF8" />
          </Pressable>
        </View>

        {/* ── Period Switcher: نجوم الأسبوع | الإجمالي ── */}
        <View style={styles.periodSwitcher}>
          <Pressable
            onPress={() => setPeriod("all")}
            focusable={tvMode}
            style={({ focused }) => [
              styles.periodTab,
              period === "all" && styles.periodTabActiveAll,
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Text style={[styles.periodTabText, period === "all" && styles.periodTabTextActiveAll]}>
              🏆 الإجمالي
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setPeriod("weekly")}
            focusable={tvMode}
            style={({ focused }) => [
              styles.periodTab,
              period === "weekly" && styles.periodTabActiveWeekly,
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Text style={[styles.periodTabText, period === "weekly" && styles.periodTabTextActiveWeekly]}>
              🔥 نجوم الأسبوع
            </Text>
          </Pressable>
        </View>
      </View>

      {/* ── Main Content ── */}
      {loading && entries.length === 0 ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color="#38BDF8" />
          <Text style={styles.stateText}>جارٍ تجهيز لوحة الشرف...</Text>
        </View>
      ) : error && entries.length === 0 ? (
        <View style={styles.centerState}>
          <Ionicons name="cloud-offline-outline" size={44} color="#64748B" />
          <Text style={styles.stateText}>{error}</Text>
          <Pressable
            onPress={() => void loadLeaderboard(period)}
            focusable={tvMode}
            style={({ focused }) => [styles.retryBtn, tvMode && tvFocusStyle(focused)]}
          >
            <Text style={styles.retryBtnText}>إعادة المحاولة</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={restEntries}
          keyExtractor={(item) => `${period}-${item.userId}`}
          renderItem={renderRow}
          contentContainerStyle={[
            styles.listContent,
            { paddingBottom: 120 + bottomPad },
          ]}
          showsVerticalScrollIndicator={false}
          refreshControl={
            !tvMode ? (
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => void loadLeaderboard(period, true)}
                tintColor="#38BDF8"
              />
            ) : undefined
          }
          ListHeaderComponent={
            showPodium ? (
              <View style={styles.podiumWrap}>
                {/* Visual arrangement: Left (#2), Center elevated (#1), Right (#3) */}
                <View style={styles.podiumStage}>
                  {topThree[1] ? renderPodiumCard(topThree[1], 2) : null}
                  {topThree[0] ? renderPodiumCard(topThree[0], 1) : null}
                  {topThree[2] ? renderPodiumCard(topThree[2], 3) : null}
                </View>
                {restEntries.length > 0 ? (
                  <View style={styles.dividerRow}>
                    <View style={styles.dividerLine} />
                    <Text style={styles.dividerText}>المراكز المتقدمة</Text>
                    <View style={styles.dividerLine} />
                  </View>
                ) : null}
              </View>
            ) : null
          }
          ListEmptyComponent={
            <View style={styles.centerState}>
              <Ionicons name="trophy-outline" size={44} color="#475569" />
              <Text style={styles.stateText}>
                {period === "weekly"
                  ? "لا توجد مشاهدات مسجّلة هذا الأسبوع بعد — كن أول المتصدرين!"
                  : "ابدأ مشاهدة الحلقات لتظهر في لوحة الشرف"}
              </Text>
            </View>
          }
        />
      )}

      {/* ── Sticky Bottom Bar: Your Rank & Progress to Next Tier ── */}
      <View style={[styles.stickyBarWrap, { paddingBottom: bottomPad + 6 }]}>
        <LinearGradient
          colors={["rgba(15, 23, 42, 0.96)", "rgba(8, 13, 25, 0.98)"]}
          style={styles.stickyCard}
        >
          {myRank ? (
            <View>
              <View style={styles.stickyTopRow}>
                <View style={styles.stickyRight}>
                  <View style={styles.stickyPosPill}>
                    <Text style={styles.stickyPosText}>
                      {myRank.position ? `#${myRank.position}` : "—"}
                    </Text>
                  </View>
                  <AvatarCircle
                    uri={myRank.avatarUrl}
                    name={myRank.displayName}
                    colorIdx={myRank.avatarColor}
                    size={38}
                    ringColor={myRank.rankColor}
                    ringWidth={1.6}
                  />
                  <View style={{ flex: 1, alignItems: "flex-end" }}>
                    <Text style={styles.stickyName} numberOfLines={1}>
                      {myRank.displayName}
                    </Text>
                    <Text style={[styles.stickyRank, { color: myRank.rankColor }]} numberOfLines={1}>
                      {myRank.rankIcon} {myRank.rankTitle}
                    </Text>
                  </View>
                </View>
                <View style={styles.stickyEpsWrap}>
                  <Text style={styles.stickyEpsNum}>{formatNum(myRank.episodesCount)}</Text>
                  <Text style={styles.stickyEpsLabel}>حلقة</Text>
                </View>
              </View>

              {myRank.nextRank ? (
                <View style={styles.progressWrap}>
                  <View style={styles.progressLabelRow}>
                    <Text style={styles.progressText}>
                      متبقي {formatNum(myRank.remainingToNext)} حلقة لرتبة {myRank.nextRank.icon} {myRank.nextRank.title}
                    </Text>
                  </View>
                  <View style={styles.progressTrack}>
                    <LinearGradient
                      colors={["#06B6D4", "#A855F7"]}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 0 }}
                      style={[
                        styles.progressFill,
                        { width: `${Math.max(4, Math.round((myRank.progress || 0) * 100))}%` },
                      ]}
                    />
                  </View>
                </View>
              ) : (
                <Text style={styles.maxTierNote}>💎 وصلت إلى أعلى رتبة في Anime NOVA!</Text>
              )}
            </View>
          ) : (
            <View style={styles.guestRow}>
              <View style={{ flex: 1, alignItems: "flex-end" }}>
                <Text style={styles.guestTitle}>انضم للمنافسة في لوحة الشرف</Text>
                <Text style={styles.guestSub}>سجّل دخولك لحفظ حلقاتك وجمع ألقاب NOVA</Text>
              </View>
              <Pressable
                onPress={() => router.push("/profile" as any)}
                focusable={tvMode}
                style={({ focused }) => [styles.guestBtn, tvMode && tvFocusStyle(focused)]}
              >
                <Text style={styles.guestBtnText}>تسجيل الدخول</Text>
              </Pressable>
            </View>
          )}
        </LinearGradient>
      </View>

      {/* ── Ranks Guide Modal (?) ── */}
      <Modal
        visible={helpVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setHelpVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setHelpVisible(false)} focusable={false} />
          <View style={styles.helpSheet}>
            <LinearGradient colors={["#0F172A", "#070C18"]} style={styles.helpCard}>
              {/* Physical top-right close button */}
              <View style={styles.helpHeaderRow}>
                <Pressable
                  onPress={() => setHelpVisible(false)}
                  focusable={tvMode}
                  hasTVPreferredFocus={tvMode}
                  style={({ focused }) => [styles.helpCloseBtn, tvMode && tvFocusStyle(focused)]}
                >
                  <Ionicons name="close" size={20} color="#F8FAFC" />
                </Pressable>
                <View style={{ flex: 1, alignItems: "flex-end" }}>
                  <Text style={styles.helpTitle}>نظام الرتب والألقاب</Text>
                  <Text style={styles.helpSub}>تُحتسب الحلقات المُشاهدة فعلياً فقط لحماية نزاهة الترتيب</Text>
                </View>
              </View>

              <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 370 }}>
                {(ranks.length > 0 ? ranks : []).map((tier) => (
                  <View key={tier.id} style={styles.tierRow}>
                    <View style={styles.tierRight}>
                      <View style={[styles.tierIconCircle, { backgroundColor: `${tier.color}20`, borderColor: `${tier.color}55` }]}>
                        <Text style={{ fontSize: 18 }}>{tier.icon}</Text>
                      </View>
                      <Text style={[styles.tierName, { color: tier.color }]}>{tier.title}</Text>
                    </View>
                    <View style={styles.tierThreshold}>
                      <Text style={styles.tierThresholdText}>
                        {tier.minEpisodes === 0 ? "البداية" : `+${formatNum(tier.minEpisodes)} حلقة`}
                      </Text>
                    </View>
                  </View>
                ))}
              </ScrollView>

              <View style={styles.fairNoteBox}>
                <Ionicons name="shield-checkmark-outline" size={16} color="#38BDF8" />
                <Text style={styles.fairNoteText}>
                  تتحدّث اللوحة تلقائياً كل 15 دقيقة، ويمكنك إخفاء ظهورك في أي وقت من إعدادات الملف العام.
                </Text>
              </View>
            </LinearGradient>
          </View>
        </View>
      </Modal>

      {/* ── Public Profile Modal when tapping any ranked user ── */}
      <PublicProfileModal
        visible={Boolean(selectedUser)}
        userId={selectedUser?.userId || null}
        fallbackName={selectedUser?.displayName}
        fallbackAvatar={selectedUser?.avatarUrl}
        onClose={() => setSelectedUser(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#050811",
  },
  headerWrap: {
    paddingHorizontal: 14,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.12)",
  },
  headerRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  headerIconBtn: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: "rgba(15, 23, 42, 0.85)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.22)",
    alignItems: "center",
    justifyContent: "center",
  },
  headerCenter: {
    flex: 1,
    alignItems: "center",
  },
  headerTitleRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
  },
  headerTitle: {
    fontSize: 18,
    fontFamily: "Cairo_800ExtraBold",
    color: "#F8FAFC",
  },
  tvHeaderTitle: {
    fontSize: 23,
  },
  headerSub: {
    fontSize: 11,
    fontFamily: "Cairo_600SemiBold",
    color: "#94A3B8",
    marginTop: 1,
  },
  periodSwitcher: {
    marginTop: 12,
    flexDirection: ROW_RTL,
    backgroundColor: "rgba(15, 23, 42, 0.88)",
    borderRadius: 14,
    padding: 4,
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.16)",
    gap: 6,
  },
  periodTab: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "transparent",
  },
  periodTabActiveAll: {
    backgroundColor: "rgba(250, 204, 21, 0.16)",
    borderColor: "rgba(250, 204, 21, 0.45)",
  },
  periodTabActiveWeekly: {
    backgroundColor: "rgba(6, 182, 212, 0.18)",
    borderColor: "rgba(6, 182, 212, 0.5)",
  },
  periodTabText: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
    color: "#94A3B8",
  },
  periodTabTextActiveAll: {
    color: "#FACC15",
  },
  periodTabTextActiveWeekly: {
    color: "#38BDF8",
  },
  listContent: {
    paddingHorizontal: 14,
    paddingTop: 14,
  },
  podiumWrap: {
    marginBottom: 10,
  },
  podiumStage: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "center",
    gap: 8,
    paddingTop: 6,
  },
  podiumSlot: {
    flex: 1,
    borderRadius: 18,
  },
  podiumFirst: {
    flex: 1.18,
    marginBottom: 8,
  },
  podiumSide: {
    flex: 0.94,
  },
  podiumCard: {
    borderRadius: 18,
    borderWidth: 1,
    paddingVertical: 12,
    paddingHorizontal: 8,
    alignItems: "center",
  },
  podiumCardFirst: {
    paddingVertical: 16,
  },
  placeBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 8,
  },
  placeBadgeText: {
    fontSize: 11,
    fontFamily: "Cairo_800ExtraBold",
  },
  podiumName: {
    marginTop: 7,
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
    color: "#F8FAFC",
    textAlign: "center",
  },
  podiumNameFirst: {
    fontSize: 13.5,
  },
  podiumRankPill: {
    marginTop: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 8,
    maxWidth: "100%",
  },
  podiumRankText: {
    fontSize: 9.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "center",
  },
  podiumCountBox: {
    marginTop: 8,
    alignItems: "center",
  },
  podiumCountNum: {
    fontSize: 16,
    fontFamily: "Cairo_800ExtraBold",
    lineHeight: 20,
  },
  podiumCountLabel: {
    fontSize: 10,
    fontFamily: "Cairo_600SemiBold",
    color: "#94A3B8",
  },
  dividerRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
    marginTop: 14,
    marginBottom: 6,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: "rgba(148, 163, 184, 0.14)",
  },
  dividerText: {
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
    color: "#64748B",
  },
  rowCard: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 16,
    marginBottom: 8,
    backgroundColor: "rgba(15, 23, 42, 0.72)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.14)",
  },
  rowCardMe: {
    backgroundColor: "rgba(6, 182, 212, 0.12)",
    borderColor: "rgba(56, 189, 248, 0.45)",
  },
  rowRightGroup: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
    flex: 1,
    marginLeft: 8,
  },
  rankNumBox: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: "rgba(30, 41, 59, 0.9)",
    alignItems: "center",
    justifyContent: "center",
  },
  rankNumBoxMe: {
    backgroundColor: "rgba(56, 189, 248, 0.2)",
  },
  rankNumText: {
    fontSize: 13,
    fontFamily: "Cairo_800ExtraBold",
    color: "#CBD5E1",
  },
  rowUserMeta: {
    flex: 1,
    alignItems: "flex-end",
  },
  rowNameLine: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
  },
  rowName: {
    fontSize: 14,
    fontFamily: "Cairo_700Bold",
    color: "#F8FAFC",
    textAlign: "right",
    flexShrink: 1,
  },
  tvRowName: {
    fontSize: 17,
  },
  meBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    backgroundColor: "rgba(56, 189, 248, 0.22)",
  },
  meBadgeText: {
    fontSize: 10,
    fontFamily: "Cairo_700Bold",
    color: "#38BDF8",
  },
  rowTierPill: {
    marginTop: 3,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
    borderWidth: 1,
  },
  rowTierText: {
    fontSize: 10.5,
    fontFamily: "Cairo_700Bold",
  },
  rowCountWrap: {
    alignItems: "center",
    minWidth: 58,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 11,
    backgroundColor: "rgba(2, 6, 23, 0.55)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.14)",
  },
  rowCountNum: {
    fontSize: 15,
    fontFamily: "Cairo_800ExtraBold",
    color: "#38BDF8",
    lineHeight: 19,
  },
  tvRowCountNum: {
    fontSize: 18,
  },
  rowCountLabel: {
    fontSize: 10,
    fontFamily: "Cairo_600SemiBold",
    color: "#94A3B8",
  },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
    paddingVertical: 54,
    gap: 12,
  },
  stateText: {
    fontSize: 13.5,
    fontFamily: "Cairo_600SemiBold",
    color: "#94A3B8",
    textAlign: "center",
  },
  retryBtn: {
    paddingHorizontal: 20,
    paddingVertical: 9,
    borderRadius: 12,
    backgroundColor: "rgba(56, 189, 248, 0.18)",
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.45)",
  },
  retryBtnText: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
    color: "#38BDF8",
  },
  stickyBarWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 12,
    paddingTop: 6,
  },
  stickyCard: {
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.35)",
    shadowColor: "#000",
    shadowOpacity: 0.45,
    shadowRadius: 16,
    elevation: 12,
  },
  stickyTopRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  stickyRight: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 9,
    flex: 1,
  },
  stickyPosPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 10,
    backgroundColor: "rgba(56, 189, 248, 0.16)",
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.35)",
  },
  stickyPosText: {
    fontSize: 13,
    fontFamily: "Cairo_800ExtraBold",
    color: "#38BDF8",
  },
  stickyName: {
    fontSize: 13.5,
    fontFamily: "Cairo_700Bold",
    color: "#F8FAFC",
    textAlign: "right",
  },
  stickyRank: {
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
  },
  stickyEpsWrap: {
    alignItems: "center",
  },
  stickyEpsNum: {
    fontSize: 16,
    fontFamily: "Cairo_800ExtraBold",
    color: "#FACC15",
    lineHeight: 20,
  },
  stickyEpsLabel: {
    fontSize: 10,
    fontFamily: "Cairo_600SemiBold",
    color: "#94A3B8",
  },
  progressWrap: {
    marginTop: 8,
  },
  progressLabelRow: {
    flexDirection: ROW_RTL,
    justifyContent: "flex-start",
    marginBottom: 4,
  },
  progressText: {
    fontSize: 10.5,
    fontFamily: "Cairo_600SemiBold",
    color: "#94A3B8",
    textAlign: "right",
  },
  progressTrack: {
    height: 5,
    borderRadius: 4,
    backgroundColor: "rgba(148, 163, 184, 0.18)",
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 4,
  },
  maxTierNote: {
    marginTop: 6,
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
    color: "#22D3EE",
    textAlign: "center",
  },
  guestRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  guestTitle: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
    color: "#F8FAFC",
    textAlign: "right",
  },
  guestSub: {
    fontSize: 11,
    fontFamily: "Cairo_400Regular",
    color: "#94A3B8",
    textAlign: "right",
  },
  guestBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 11,
    backgroundColor: "#06B6D4",
  },
  guestBtnText: {
    fontSize: 12,
    fontFamily: "Cairo_800ExtraBold",
    color: "#020617",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(2, 6, 16, 0.84)",
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 18,
  },
  helpSheet: {
    width: "100%",
    maxWidth: 420,
  },
  helpCard: {
    borderRadius: 22,
    padding: 18,
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.28)",
  },
  helpHeaderRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 12,
    marginBottom: 14,
  },
  helpCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: "rgba(30, 41, 59, 0.9)",
    alignItems: "center",
    justifyContent: "center",
  },
  helpTitle: {
    fontSize: 16.5,
    fontFamily: "Cairo_800ExtraBold",
    color: "#F8FAFC",
    textAlign: "right",
  },
  helpSub: {
    fontSize: 11.5,
    fontFamily: "Cairo_400Regular",
    color: "#94A3B8",
    textAlign: "right",
    marginTop: 2,
  },
  tierRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.1)",
  },
  tierRight: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
  },
  tierIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  tierName: {
    fontSize: 13.5,
    fontFamily: "Cairo_700Bold",
  },
  tierThreshold: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 9,
    backgroundColor: "rgba(30, 41, 59, 0.85)",
  },
  tierThresholdText: {
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
    color: "#CBD5E1",
  },
  fairNoteBox: {
    marginTop: 12,
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    padding: 10,
    borderRadius: 12,
    backgroundColor: "rgba(56, 189, 248, 0.1)",
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.25)",
  },
  fairNoteText: {
    flex: 1,
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
    color: "#CBD5E1",
    textAlign: "right",
    lineHeight: 18,
  },
});
