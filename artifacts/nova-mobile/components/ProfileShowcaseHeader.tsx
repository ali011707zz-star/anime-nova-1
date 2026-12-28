import React from "react";
import { I18nManager, Image, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useColors } from "@/hooks/useColors";
import { tvFocusStyle, TvPressable as Pressable } from "@/utils/tv";
import type { ResolvedBannerSource } from "@/utils/profileBannerPresets";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

export interface WatchTimeBreakdown {
  months: number;
  days: number;
  hours: number;
  totalHours: number;
}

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
  mangaChaptersRead?: number;
  mangaCount?: number;
  favoritesCount?: number;
  tvMode?: boolean;
}

export function ProfileShowcaseHeader({
  topInset,
  onBack,
  backIcon = "back",
  onEditPress,
  bannerSource,
  avatarUrl,
  fallbackGradient = ["#2B2F3B", "#161820"],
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
  mangaChaptersRead = 0,
  mangaCount = 0,
  favoritesCount,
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

  const hasFriendAbout = Boolean(trimmedBio || trimmedCountry || trimmedBirth || formattedJoined);
  const showBioCard = isOwnProfile || hasFriendAbout;
  const thirdStatValue = typeof favoritesCount === "number" ? favoritesCount : mangaCount;
  const thirdStatLabel = typeof favoritesCount === "number" ? "المفضلة" : "أعمال المانجا";
  const thirdStatIcon: keyof typeof Ionicons.glyphMap =
    typeof favoritesCount === "number" ? "heart-outline" : "library-outline";

  const showWatchStrip =
    isOwnProfile ||
    watchTime.months > 0 ||
    watchTime.days > 0 ||
    watchTime.hours > 0 ||
    moviesWatched > 0;

  return (
    <View>
      {/* ── Top Cover Banner ── */}
      <View style={[st.bannerWrap, { height: 204 + topInset }]}>
        <Image
          source={bannerSource.kind === "local" ? bannerSource.source : { uri: bannerSource.uri }}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
        />
        <LinearGradient
          colors={["rgba(11,12,16,0.24)", "rgba(225,29,72,0.14)", "rgba(11,12,16,0.72)", colors.background]}
          locations={[0, 0.45, 0.78, 1]}
          style={StyleSheet.absoluteFill}
        />

        {/* Top Floating Controls */}
        <View style={[st.bannerTopBar, { paddingTop: topInset + 10 }]}>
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
                pressed && { opacity: 0.84 },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="create-outline" size={15} color="#FFFFFF" />
              <Text style={st.floatingEditText}>تعديل الملف</Text>
            </Pressable>
          ) : (
            <View style={{ width: 40 }} />
          )}
        </View>
      </View>

      {/* ── Centered Overlapping Circular Avatar + Name + Rank Pill ── */}
      <View style={st.identityWrap}>
        <Pressable
          disabled={!isOwnProfile || !onEditPress}
          onPress={onEditPress}
          accessibilityRole={isOwnProfile ? "button" : "image"}
          accessibilityLabel={isOwnProfile ? "تغيير الصورة الشخصية" : displayName}
          style={({ pressed }) => [
            st.avatarOuterHalo,
            pressed && isOwnProfile && { opacity: 0.9, transform: [{ scale: 0.98 }] },
          ]}
        >
          <View style={[st.avatarRing, { borderColor: colors.background, backgroundColor: colors.surface }]}>
            {avatarUrl ? (
              <Image source={{ uri: avatarUrl }} style={st.avatarImg} />
            ) : (
              <LinearGradient colors={fallbackGradient} style={st.avatarImg}>
                <Text style={st.avatarLetter}>{initialLetter}</Text>
              </LinearGradient>
            )}
          </View>
          {isOwnProfile && onEditPress ? (
            <View style={[st.avatarCameraBadge, { backgroundColor: colors.button, borderColor: colors.background }]}>
              <Ionicons name="camera" size={13} color={colors.buttonText} />
            </View>
          ) : null}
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
            {rankTitle ? (
              <View style={st.rankPill}>
                <Ionicons name="ribbon" size={12} color="#D4AF37" />
                <Text numberOfLines={1} style={st.rankPillText}>
                  {rankTitle}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      {showPrivateStats ? (
        <View style={st.statsAndBioWrap}>
          {/* ── Clean 3-Stat Cinema Bar (Always visible, zero horizontal scroll) ── */}
          <View style={[st.coreStatsGrid, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={st.coreStatCell}>
              <View style={st.coreStatHeader}>
                <Ionicons name="play-circle-outline" size={14} color={colors.textSecondary} />
                <Text numberOfLines={1} maxFontSizeMultiplier={1.15} style={[st.coreStatLabel, { color: colors.textSecondary }]}>
                  الحلقات
                </Text>
              </View>
              <Text maxFontSizeMultiplier={1.15} style={[st.coreStatValue, { color: colors.textPrimary }]}>
                {episodesWatched.toLocaleString("en-US")}
              </Text>
            </View>

            <View style={[st.coreStatDivider, { backgroundColor: colors.border }]} />

            <View style={st.coreStatCell}>
              <View style={st.coreStatHeader}>
                <Ionicons name="book-outline" size={14} color={colors.textSecondary} />
                <Text numberOfLines={1} maxFontSizeMultiplier={1.15} style={[st.coreStatLabel, { color: colors.textSecondary }]}>
                  فصول المانجا
                </Text>
              </View>
              <Text maxFontSizeMultiplier={1.15} style={[st.coreStatValue, { color: colors.textPrimary }]}>
                {mangaChaptersRead.toLocaleString("en-US")}
              </Text>
            </View>

            <View style={[st.coreStatDivider, { backgroundColor: colors.border }]} />

            <View style={st.coreStatCell}>
              <View style={st.coreStatHeader}>
                <Ionicons name={thirdStatIcon} size={14} color={colors.textSecondary} />
                <Text numberOfLines={1} maxFontSizeMultiplier={1.15} style={[st.coreStatLabel, { color: colors.textSecondary }]}>
                  {thirdStatLabel}
                </Text>
              </View>
              <Text maxFontSizeMultiplier={1.15} style={[st.coreStatValue, { color: colors.textPrimary }]}>
                {thirdStatValue.toLocaleString("en-US")}
              </Text>
            </View>
          </View>

          {/* ── Compact Watch Time + Movies Strip ── */}
          {showWatchStrip ? (
            <View style={[st.watchStrip, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={st.watchStripLeft}>
                <Ionicons name="time-outline" size={15} color="#D4AF37" />
                <Text style={[st.watchStripLabel, { color: colors.textSecondary }]}>وقت المشاهدة</Text>
              </View>
              <View style={st.watchStripValues}>
                {watchTime.months > 0 ? (
                  <Text style={[st.watchStripMetric, { color: colors.textPrimary }]}>
                    {pad2(watchTime.months)} <Text style={[st.watchStripUnit, { color: colors.textMuted }]}>شهر</Text>
                  </Text>
                ) : null}
                <Text style={[st.watchStripMetric, { color: colors.textPrimary }]}>
                  {pad2(watchTime.days)} <Text style={[st.watchStripUnit, { color: colors.textMuted }]}>يوم</Text>
                </Text>
                <Text style={[st.watchStripMetric, { color: colors.textPrimary }]}>
                  {pad2(watchTime.hours)} <Text style={[st.watchStripUnit, { color: colors.textMuted }]}>ساعة</Text>
                </Text>
                {moviesWatched > 0 ? (
                  <View style={st.movieChip}>
                    <Ionicons name="film-outline" size={11} color={colors.textSecondary} />
                    <Text style={[st.movieChipText, { color: colors.textPrimary }]}>{moviesWatched} فيلم</Text>
                  </View>
                ) : null}
              </View>
            </View>
          ) : null}

          {/* ── Clean Simplified Bio & Info Card (Hidden on friends if completely empty) ── */}
          {showBioCard ? (
            <Pressable
              disabled={!isOwnProfile || !onEditPress}
              onPress={onEditPress}
              style={({ pressed }) => [
                st.bioCard,
                { backgroundColor: colors.card, borderColor: colors.border },
                pressed && isOwnProfile && { opacity: 0.9 },
              ]}
            >
              <View style={st.bioHeaderRow}>
                <Text style={[st.bioHeaderTitle, { color: colors.textPrimary }]}>نبذة عني</Text>
                {isOwnProfile && onEditPress ? (
                  <View style={st.bioEditHint}>
                    <Ionicons name="pencil-outline" size={12} color={colors.textMuted} />
                    <Text style={[st.bioEditHintText, { color: colors.textMuted }]}>تعديل</Text>
                  </View>
                ) : null}
              </View>

              {trimmedBio ? (
                <Text style={[st.bioBody, { color: colors.textSecondary }]}>{trimmedBio}</Text>
              ) : isOwnProfile ? (
                <Text style={[st.bioBody, { color: colors.textMuted }]}>
                  أضف نبذة قصيرة تعرّف بها عن ذوقك في الأنمي والمانجا...
                </Text>
              ) : null}

              {(trimmedCountry || trimmedBirth || formattedJoined) ? (
                <View style={st.metaChipsRow}>
                  {trimmedCountry ? (
                    <View style={[st.metaPill, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}>
                      <Ionicons name="location-outline" size={13} color={colors.textSecondary} />
                      <Text numberOfLines={1} style={[st.metaPillText, { color: colors.textPrimary }]}>
                        {trimmedCountry}
                      </Text>
                    </View>
                  ) : null}
                  {trimmedBirth ? (
                    <View style={[st.metaPill, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}>
                      <Ionicons name="calendar-outline" size={13} color="#D4AF37" />
                      <Text numberOfLines={1} style={[st.metaPillText, { color: colors.textPrimary }]}>
                        {trimmedBirth}
                      </Text>
                    </View>
                  ) : null}
                  {formattedJoined ? (
                    <View style={[st.metaPill, { backgroundColor: "rgba(244,63,94,0.10)", borderColor: "rgba(244,63,94,0.28)" }]}>
                      <Ionicons name="sparkles-outline" size={12} color="#fda4af" />
                      <Text numberOfLines={1} style={[st.metaPillText, { color: "#fda4af" }]}>
                        انضم {formattedJoined}
                      </Text>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  bannerWrap: {
    width: "100%",
    overflow: "hidden",
    justifyContent: "flex-start",
    backgroundColor: "#0B0C10",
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
    backgroundColor: "rgba(11,12,16,0.58)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.18)",
    alignItems: "center",
    justifyContent: "center",
  },
  floatingEditBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    height: 38,
    borderRadius: 19,
    backgroundColor: "rgba(11,12,16,0.62)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.22)",
  },
  floatingEditText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
  },
  identityWrap: {
    alignItems: "center",
    marginTop: -58,
    paddingHorizontal: 16,
  },
  avatarOuterHalo: {
    width: 114,
    height: 114,
    borderRadius: 57,
    padding: 3,
    backgroundColor: "rgba(255,255,255,0.22)",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    shadowColor: "#000000",
    shadowOpacity: 0.48,
    shadowRadius: 14,
    elevation: 8,
  },
  avatarRing: {
    width: 108,
    height: 108,
    borderRadius: 54,
    borderWidth: 3.5,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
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
  avatarCameraBadge: {
    position: "absolute",
    bottom: 2,
    left: 2,
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 2.5,
    alignItems: "center",
    justifyContent: "center",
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
    gap: 8,
    marginTop: 4,
    flexWrap: "wrap",
  },
  subMetaHandle: {
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
  },
  rankPill: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 12,
    backgroundColor: "rgba(212,175,55,0.14)",
    borderWidth: 1,
    borderColor: "rgba(212,175,55,0.34)",
  },
  rankPillText: {
    color: "#E8C864",
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
  },
  statsAndBioWrap: {
    paddingHorizontal: 16,
    marginTop: 16,
    gap: 10,
  },
  coreStatsGrid: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    borderRadius: 18,
    borderWidth: 1,
    paddingVertical: 14,
    paddingHorizontal: 8,
  },
  coreStatCell: {
    flex: 1,
    alignItems: "center",
    gap: 4,
  },
  coreStatHeader: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
  },
  coreStatLabel: {
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
  },
  coreStatValue: {
    fontSize: 20,
    fontFamily: "Cairo_800ExtraBold",
    fontVariant: ["tabular-nums"],
  },
  coreStatDivider: {
    width: 1,
    height: 36,
    opacity: 0.7,
  },
  watchStrip: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
  },
  watchStripLeft: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
  },
  watchStripLabel: {
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
  },
  watchStripValues: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  watchStripMetric: {
    fontSize: 13.5,
    fontFamily: "Cairo_800ExtraBold",
    fontVariant: ["tabular-nums"],
  },
  watchStripUnit: {
    fontSize: 11,
    fontFamily: "Cairo_600SemiBold",
  },
  movieChip: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
    backgroundColor: "rgba(255,255,255,0.06)",
  },
  movieChipText: {
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
  },
  bioCard: {
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 15,
    paddingVertical: 13,
    gap: 8,
  },
  bioHeaderRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
  },
  bioHeaderTitle: {
    fontSize: 13.5,
    fontFamily: "Cairo_800ExtraBold",
  },
  bioEditHint: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
  },
  bioEditHintText: {
    fontSize: 11,
    fontFamily: "Cairo_600SemiBold",
  },
  bioBody: {
    fontSize: 13,
    fontFamily: "Cairo_600SemiBold",
    lineHeight: 21,
    textAlign: "right",
  },
  metaChipsRow: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    gap: 8,
    paddingTop: 2,
  },
  metaPill: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
    borderWidth: 1,
  },
  metaPillText: {
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
  },
});
