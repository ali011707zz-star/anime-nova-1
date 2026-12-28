import React from "react";
import {
  I18nManager,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useColors } from "@/hooks/useColors";
import { tvFocusStyle, TvPressable as Pressable } from "@/utils/tv";
import type { ResolvedBannerSource } from "@/utils/profileBannerPresets";
import type { WatchTimeBreakdown } from "@/utils/profileWatchStats";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

function pad2(n: number): string {
  const safe = Math.max(0, Math.floor(Number(n) || 0));
  return safe < 10 ? `0${safe}` : String(safe);
}

interface Props {
  topInset: number;
  onBack: () => void;
  backIcon?: "back" | "close";
  onEditPress?: () => void;
  bannerSource: ResolvedBannerSource;
  avatarUrl?: string | null;
  fallbackGradient?: [string, string];
  displayName: string;
  username?: string | null;
  rankTitle?: string | null;
  bio?: string;
  country?: string;
  birthDate?: string;
  joinedAt?: string | null;
  isOwnProfile?: boolean;
  showPrivateStats?: boolean;
  watchTime: WatchTimeBreakdown;
  episodesWatched: number;
  moviesWatched: number;
  worksCount?: number;
  animationCount?: number;
  tvMode?: boolean;
}

export function ProfileShowcaseHeader({
  topInset,
  onBack,
  backIcon = "back",
  onEditPress,
  bannerSource,
  avatarUrl,
  fallbackGradient = ["#E11D48", "#881337"],
  displayName,
  username,
  rankTitle,
  bio,
  country,
  birthDate,
  joinedAt,
  isOwnProfile = false,
  showPrivateStats = true,
  watchTime,
  episodesWatched,
  moviesWatched,
  worksCount = 0,
  animationCount = 0,
  tvMode = false,
}: Props) {
  const colors = useColors();
  const initialLetter = (displayName || "ن").trim().charAt(0).toUpperCase() || "ن";
  const cleanHandle = username ? `@${username.replace(/^@/, "")}` : null;
  const trimmedBio = (bio || "").trim();
  const trimmedCountry = (country || "").trim();
  const trimmedBirth = (birthDate || "").trim();
  const formattedJoined = (() => {
    const raw = (joinedAt || "").trim();
    if (!raw) return "";
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return raw.slice(0, 10).replace(/-/g, "/");
    return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
  })();

  return (
    <View>
      {/* ── Top Cover Banner ── */}
      <View style={[st.bannerWrap, { height: 186 + topInset }]}>
        <Image
          source={bannerSource.kind === "local" ? bannerSource.source : { uri: bannerSource.uri }}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
        />
        <LinearGradient
          colors={["rgba(9,10,12,0.16)", "rgba(9,10,12,0.52)", colors.background]}
          locations={[0, 0.58, 1]}
          style={StyleSheet.absoluteFill}
        />

        {/* Top Floating Controls */}
        <View style={[st.bannerTopBar, { paddingTop: topInset + 8 }]}>
          <Pressable
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel="رجوع"
            focusable={tvMode}
            hasTVPreferredFocus={tvMode}
            style={({ pressed, focused }) => [
              st.floatingCircleBtn,
              pressed && { opacity: 0.78 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons
              name={backIcon === "close" ? "close" : "arrow-forward"}
              size={20}
              color="#FFFFFF"
            />
          </Pressable>

          {isOwnProfile && onEditPress ? (
            <Pressable
              onPress={onEditPress}
              accessibilityRole="button"
              accessibilityLabel="تعديل الملف الشخصي"
              focusable={tvMode}
              style={({ pressed, focused }) => [
                st.floatingEditBtn,
                pressed && { opacity: 0.82 },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="create-outline" size={16} color="#FFFFFF" />
              <Text style={st.floatingEditText}>تعديل الملف</Text>
            </Pressable>
          ) : (
            <View style={{ width: 40 }} />
          )}
        </View>
      </View>

      {/* ── Centered Overlapping Circular Avatar + Name ── */}
      <View style={st.identityWrap}>
        <Pressable
          disabled={!isOwnProfile || !onEditPress}
          onPress={onEditPress}
          style={({ pressed }) => [
            st.avatarRing,
            { backgroundColor: colors.surface },
            pressed && isOwnProfile && { opacity: 0.9 },
          ]}
        >
          {avatarUrl ? (
            <Image source={{ uri: avatarUrl }} style={st.avatarImg} />
          ) : (
            <LinearGradient colors={fallbackGradient} style={st.avatarImg}>
              <Text style={st.avatarLetter}>{initialLetter}</Text>
            </LinearGradient>
          )}
        </Pressable>

        <Text numberOfLines={1} style={[st.displayName, { color: colors.textPrimary }]}>
          {displayName}
        </Text>

        {cleanHandle || rankTitle ? (
          <View style={st.subMetaRow}>
            {cleanHandle ? (
              <Text numberOfLines={1} style={[st.subMetaHandle, { color: colors.textMuted }]}>
                {cleanHandle}
              </Text>
            ) : null}
            {cleanHandle && rankTitle ? (
              <Text style={[st.subMetaDot, { color: colors.textMuted }]}>·</Text>
            ) : null}
            {rankTitle ? (
              <View style={st.rankInline}>
                <Ionicons name="ribbon" size={13} color={colors.accent} />
                <Text numberOfLines={1} style={[st.subMetaRank, { color: colors.accent }]}>
                  {rankTitle}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      {showPrivateStats ? (
        <>
          {/* ── Bio & Metadata Card ("نبذة تعريفية") ── */}
          <View style={st.sectionPad}>
            <Pressable
              disabled={!isOwnProfile || !onEditPress}
              onPress={onEditPress}
              style={({ pressed }) => [
                st.bioCard,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.border,
                },
                pressed && isOwnProfile && { opacity: 0.92 },
              ]}
            >
              <View style={st.bioHeaderRow}>
                <View style={st.bioTitleGroup}>
                  <Ionicons name="sparkles" size={14} color={colors.textSecondary} />
                  <Text style={[st.bioHeaderTitle, { color: colors.textPrimary }]}>
                    نبذة تعريفية
                  </Text>
                </View>
                {isOwnProfile && onEditPress ? (
                  <Ionicons name="pencil-outline" size={14} color={colors.textMuted} />
                ) : null}
              </View>

              <Text
                style={[
                  st.bioBody,
                  {
                    color: trimmedBio ? colors.textSecondary : colors.textMuted,
                  },
                ]}
              >
                {trimmedBio
                  ? trimmedBio
                  : isOwnProfile
                    ? "أضف نبذة قصيرة تعرّف بها عن ذوقك في الأفلام والدراما..."
                    : "لم يضف نبذة تعريفية بعد."}
              </Text>

              <View style={[st.bioHorizontalDivider, { backgroundColor: colors.border }]} />

              <View style={st.metaTwoColRow}>
                {/* Right Column: Country */}
                <View style={st.metaCol}>
                  <View style={st.metaColInner}>
                    <View style={[st.metaIconCircle, { backgroundColor: colors.surfaceElevated }]}>
                      <Ionicons name="earth" size={18} color="#38bdf8" />
                    </View>
                    <View style={st.metaTextCol}>
                      <Text style={[st.metaLabel, { color: colors.textMuted }]}>البلد</Text>
                      <Text
                        numberOfLines={1}
                        style={[
                          st.metaValue,
                          { color: trimmedCountry ? colors.textPrimary : colors.textMuted },
                        ]}
                      >
                        {trimmedCountry || "غير محدد"}
                      </Text>
                    </View>
                  </View>
                </View>

                <View style={[st.metaVerticalDivider, { backgroundColor: colors.border }]} />

                {/* Left Column: Birth Date */}
                <View style={st.metaCol}>
                  <View style={st.metaColInner}>
                    <View style={[st.metaIconCircle, { backgroundColor: colors.surfaceElevated }]}>
                      <Ionicons name="calendar-outline" size={17} color="#f59e0b" />
                    </View>
                    <View style={st.metaTextCol}>
                      <Text style={[st.metaLabel, { color: colors.textMuted }]}>
                        تاريخ الميلاد
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[
                          st.metaValue,
                          { color: trimmedBirth ? colors.textPrimary : colors.textMuted },
                        ]}
                      >
                        {trimmedBirth || "غير محدد"}
                      </Text>
                    </View>
                  </View>
                </View>
              </View>
            
              {formattedJoined ? (
                <View style={{ flexDirection: ROW_RTL, alignItems: "center", justifyContent: "center", gap: 6, marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
                  <Ionicons name="sparkles-outline" size={13} color="#fda4af" />
                  <Text numberOfLines={1} style={{ fontSize: 11.5, fontFamily: "Cairo_600SemiBold", color: "#fda4af" }}>
                    انضم في {formattedJoined}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          </View>

          {/* ── Horizontal Scrollable Stat Cards ── */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={st.statsScrollContent}
            style={{ marginTop: 14 }}
          >
            {/* Card 1: Watch Time (Month / Day / Hour) */}
            <View
              style={[
                st.statCard,
                st.statCardWide,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <Text style={[st.statCardTitle, { color: colors.textSecondary }]}>
                وقت المشاهدة
              </Text>
              <View style={st.watchTimeCols}>
                <View style={st.watchTimeCell}>
                  <Text style={[st.statBigNum, { color: colors.textPrimary }]}>
                    {pad2(watchTime.months)}
                  </Text>
                  <Text style={[st.watchTimeUnit, { color: colors.textMuted }]}>شهر</Text>
                </View>
                <View style={st.watchTimeCell}>
                  <Text style={[st.statBigNum, { color: colors.textPrimary }]}>
                    {pad2(watchTime.days)}
                  </Text>
                  <Text style={[st.watchTimeUnit, { color: colors.textMuted }]}>يوم</Text>
                </View>
                <View style={st.watchTimeCell}>
                  <Text style={[st.statBigNum, { color: colors.textPrimary }]}>
                    {pad2(watchTime.hours)}
                  </Text>
                  <Text style={[st.watchTimeUnit, { color: colors.textMuted }]}>ساعة</Text>
                </View>
              </View>
            </View>

            {/* Card 2: Episodes Watched */}
            <View
              style={[
                st.statCard,
                st.statCardCompact,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <Text numberOfLines={1} style={[st.statCardTitle, { color: colors.textSecondary }]}>
                حلقات تم مشاهدتها
              </Text>
              <Text style={[st.statBigNum, st.statSoloNum, { color: colors.textPrimary }]}>
                {episodesWatched}
              </Text>
            </View>

            {/* Card 3: Movies Watched */}
            <View
              style={[
                st.statCard,
                st.statCardCompact,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <Text numberOfLines={1} style={[st.statCardTitle, { color: colors.textSecondary }]}>
                أفلام تم مشاهدتها
              </Text>
              <Text style={[st.statBigNum, st.statSoloNum, { color: colors.textPrimary }]}>
                {moviesWatched}
              </Text>
            </View>

            {/* Card 4: Unique works watched */}
            <View
              style={[
                st.statCard,
                st.statCardCompact,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.15}
                style={[st.statCardTitle, { color: colors.textSecondary }]}
              >
                أعمال شاهدتها
              </Text>
              <Text
                maxFontSizeMultiplier={1.15}
                style={[st.statBigNum, st.statSoloNum, { color: colors.textPrimary }]}
              >
                {worksCount}
              </Text>
            </View>
            {/* Card 5: Animation works */}
            <View
              style={[
                st.statCard,
                st.statCardCompact,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.15}
                style={[st.statCardTitle, { color: colors.textSecondary }]}
              >
                أعمال أنيميشن
              </Text>
              <Text
                maxFontSizeMultiplier={1.15}
                style={[st.statBigNum, st.statSoloNum, { color: colors.textPrimary }]}
              >
                {animationCount}
              </Text>
            </View>
          </ScrollView>
        </>
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  bannerWrap: {
    width: "100%",
    overflow: "hidden",
    justifyContent: "flex-start",
    backgroundColor: "#090A0C",
  },
  bannerTopBar: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
  },
  floatingCircleBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(9,10,12,0.52)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.16)",
    alignItems: "center",
    justifyContent: "center",
  },
  floatingEditBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 13,
    height: 38,
    borderRadius: 19,
    backgroundColor: "rgba(9,10,12,0.56)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.18)",
  },
  floatingEditText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
  },
  identityWrap: {
    alignItems: "center",
    marginTop: -54,
    paddingHorizontal: 16,
  },
  avatarRing: {
    width: 108,
    height: 108,
    borderRadius: 54,
    borderWidth: 3.5,
    borderColor: "#F8FAFC",
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000000",
    shadowOpacity: 0.42,
    shadowRadius: 12,
    elevation: 8,
  },
  avatarImg: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  avatarLetter: {
    color: "#FFFFFF",
    fontSize: 38,
    fontFamily: "Cairo_800ExtraBold",
  },
  displayName: {
    fontSize: 22,
    fontFamily: "Cairo_800ExtraBold",
    marginTop: 10,
    textAlign: "center",
  },
  subMetaRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    marginTop: 2,
    flexWrap: "wrap",
  },
  subMetaHandle: {
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
  },
  subMetaDot: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },
  rankInline: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
  },
  subMetaRank: {
    fontSize: 12.5,
    fontFamily: "Cairo_700Bold",
  },
  sectionPad: {
    paddingHorizontal: 16,
    marginTop: 16,
  },
  bioCard: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 14,
  },
  bioHeaderRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  bioTitleGroup: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 7,
  },
  bioHeaderTitle: {
    fontSize: 15,
    fontFamily: "Cairo_800ExtraBold",
  },
  bioBody: {
    fontSize: 13.5,
    fontFamily: "Cairo_600SemiBold",
    lineHeight: 22,
    textAlign: "right",
  },
  bioHorizontalDivider: {
    height: 1,
    opacity: 0.65,
    marginVertical: 14,
  },
  metaTwoColRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
  },
  metaCol: {
    flex: 1,
    alignItems: "center",
  },
  metaColInner: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
  },
  metaTextCol: {
    alignItems: I18nManager.isRTL ? "flex-start" : "flex-end",
  },
  metaLabelRight: {},
  metaLabel: {
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
  },
  metaValue: {
    fontSize: 13.5,
    fontFamily: "Cairo_800ExtraBold",
    marginTop: 1,
    textAlign: "right",
  },
  metaIconCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  metaVerticalDivider: {
    width: 1,
    height: 36,
    opacity: 0.65,
    marginHorizontal: 8,
  },
  statsScrollContent: {
    paddingHorizontal: 16,
    gap: 12,
    flexDirection: ROW_RTL,
  },
  statCard: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 14,
    justifyContent: "space-between",
    minHeight: 104,
  },
  statCardWide: {
    minWidth: 236,
  },
  statCardCompact: {
    minWidth: 158,
    alignItems: "center",
  },
  statCardTitle: {
    fontSize: 13.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "center",
  },
  watchTimeCols: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-around",
    marginTop: 8,
    gap: 14,
  },
  watchTimeCell: {
    alignItems: "center",
  },
  statBigNum: {
    fontSize: 22,
    fontFamily: "Cairo_800ExtraBold",
    fontVariant: ["tabular-nums"],
  },
  statSoloNum: {
    marginTop: 6,
    fontSize: 24,
  },
  watchTimeUnit: {
    fontSize: 11.5,
    fontFamily: "Cairo_600SemiBold",
    marginTop: -2,
  },
});
