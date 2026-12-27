import { AnilistMedia } from "@/utils/anilist";
import { Ionicons } from "@expo/vector-icons";
import { Image } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import {
  AppState, ScrollView, StyleSheet, Text, View, useWindowDimensions,
} from "react-native";
import { useColors } from "@/hooks/useColors";
import { isNativeTvRingActive, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { getKnownArabicAnimeTitle } from "@/utils/arabicAnimeTitles";
import { formatMediaTitleHierarchy } from "@/utils/donghuaLogic.mjs";
import { buildAnimeDetailRoute } from "@/utils/animeDetailFetchLogic.mjs";
import { getPosterResizeMethod, upgradePosterUrl } from "@/utils/posterQualityLogic.mjs";

type Props = {
  items: AnilistMedia[];
  initialTVFocus?: boolean;
  tvFocusable?: boolean;
  onSectionFocus?: () => void;
};

export const HeroSection = React.memo(function HeroSection({
  items,
  initialTVFocus = false,
  tvFocusable = true,
  onSectionFocus,
}: Props) {
  const colors = useColors();
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const isTablet = !tvMode && Math.min(width, height) >= 600;
  const heroWidth = tvMode ? Math.min(width - 64, 1400) : width - (isTablet ? 36 : 28);
  const heroHeight = tvMode
    ? Math.max(250, Math.min(316, Math.round(heroWidth * 0.34)))
    : isTablet
      ? Math.max(268, Math.min(350, Math.round(heroWidth * 0.52)))
      : Math.max(216, Math.min(258, Math.round(heroWidth * 0.64)));
  const s = tvMode ? 1.12 : Math.max(0.82, Math.min(1.12, heroWidth / 430));
  const scrollRef = useRef<ScrollView>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const initialFocusDoneRef = useRef(false);
  const isTouchingRef = useRef(false);
  const pauseAutoUntilRef = useRef(0);
  const navLockUntilRef = useRef<number>(0);

  const pauseAutoScroll = (ms = 6500) => {
    pauseAutoUntilRef.current = Math.max(pauseAutoUntilRef.current, Date.now() + ms);
  };

  useEffect(() => {
    // TV: never auto-advance the hero; a timer re-render steals frames from D-pad presses.
    if (tvMode || items.length <= 1) return;
    const timer = setInterval(() => {
      if (AppState.currentState && AppState.currentState !== "active") return;
      if (isTouchingRef.current || Date.now() < pauseAutoUntilRef.current) return;
      setActiveIdx((i) => {
        const next = (i + 1) % items.length;
        if (!tvMode) {
          scrollRef.current?.scrollTo({ x: next * heroWidth, animated: true });
        }
        return next;
      });
    }, tvMode ? 6500 : 5500);
    return () => clearInterval(timer);
  }, [heroWidth, items.length, tvMode]);

  if (!items.length) return null;

  const pad = tvMode ? 22 : Math.round(13 * s);
  const radius = tvMode ? 20 : Math.round(20 * s);
  const safeIndex = activeIdx % items.length;


  const openDetails = (anime: AnilistMedia) => {
    const now = Date.now();
    if (now < navLockUntilRef.current) return;
    const route = buildAnimeDetailRoute(anime);
    if (!route) return;
    navLockUntilRef.current = now + 600;
    pauseAutoScroll(5000);
    router.push(route as any);
  };

  const openWatch = (anime: AnilistMedia) => {
    const now = Date.now();
    if (now < navLockUntilRef.current) return;
    if (!anime?.id) return;
    navLockUntilRef.current = now + 600;
    pauseAutoScroll(5000);
    router.push({ pathname: "/episodes/[id]", params: { id: anime.id } } as any);
  };

  const renderSlideContent = (anime: AnilistMedia, index: number) => {
    const heroArabic = anime.title_ar || (anime as any).synonyms?.find((v: string) => /[\u0600-\u06FF]/.test(v)) || getKnownArabicAnimeTitle(anime.id, anime.title.english, anime.title.romaji);
    const heroTitles = formatMediaTitleHierarchy({
      english: anime.title.english,
      romaji: anime.title.romaji,
      native: anime.title.native,
      arabic: heroArabic,
    });
    const title = heroTitles.primary || anime.title.english || anime.title.romaji;
    return (
      <>
        <Image
          source={{
            uri: tvMode
              ? (anime.bannerImage || anime.coverImage.large || anime.coverImage.extraLarge)
              : upgradePosterUrl(anime.bannerImage || anime.coverImage.extraLarge || anime.coverImage.large, { tvMode: false, surface: "hero" }),
          }}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
          resizeMethod={getPosterResizeMethod(tvMode, "hero")}
          fadeDuration={tvMode ? 0 : 250}
        />
        {/* Backdrop tap area sits BEHIND the CTA buttons (no nested Pressable conflict on Android) */}
        {!tvMode && (
          <Pressable
            focusable={false}
            hitSlop={0}
            pressRetentionOffset={16}
            onPressIn={() => pauseAutoScroll(6500)}
            onPress={() => openDetails(anime)}
            style={StyleSheet.absoluteFill}
            accessibilityRole="button"
            accessibilityLabel={heroArabic || title}
          />
        )}
        <LinearGradient
          pointerEvents="box-none"
          colors={["rgba(9,9,11,0.12)", "rgba(9,9,11,0.52)", "rgba(9,9,11,0.94)"]}
          locations={[0, 0.42, 1]}
          style={[StyleSheet.absoluteFill, { justifyContent: "space-between", padding: pad }]}
        >
          {/* Top Badges Row */}
          <View pointerEvents="none" style={styles.topBadgesRow}>
            {anime.averageScore ? (
              <View
                style={[
                  styles.ratingBadge,
                  {
                    paddingHorizontal: Math.round(8 * s),
                    paddingVertical: Math.round(3 * s),
                    borderRadius: Math.round(10 * s),
                  },
                ]}
              >
                <Text style={[styles.ratingText, { fontSize: Math.round(10.5 * s) }]}>
                  {(anime.averageScore / 10).toFixed(1)}
                </Text>
                <Ionicons name="star" size={Math.round(10.5 * s)} color="#D4AF37" />
              </View>
            ) : <View />}
            <View
              style={[
                styles.featuredBadge,
                {
                  paddingHorizontal: Math.round(9 * s),
                  paddingVertical: Math.round(3 * s),
                  borderRadius: Math.round(10 * s),
                },
              ]}
            >
              <View style={[styles.featuredDot, { width: Math.round(5.5 * s), height: Math.round(5.5 * s) }]} />
              <Text style={[styles.featuredText, { fontSize: Math.round(9.5 * s) }]}>
                مختارات الموسم #{index + 1}
              </Text>
            </View>
          </View>

          {/* Bottom Details Section */}
          <View pointerEvents="box-none" style={{ gap: Math.round(2 * s) }}>
            {/* Genre Tags */}
            <View pointerEvents="none" style={[styles.genreRow, { gap: Math.round(5 * s), marginBottom: Math.round(3 * s) }]}>
              {anime.genres?.slice(0, 3).map((g) => (
                <View
                  key={g}
                  style={[
                    styles.genreBadge,
                    {
                      paddingHorizontal: Math.round(8 * s),
                      paddingVertical: Math.max(2, Math.round(2.5 * s)),
                      borderRadius: Math.round(7 * s),
                    },
                  ]}
                >
                  <Text style={[styles.genreText, { fontSize: Math.round(9.5 * s) }]}>{g}</Text>
                </View>
              ))}
            </View>

            {/* Title Hierarchy: English -> Arabic -> Original */}
            <Text
              pointerEvents="none"
              style={[
                styles.heroTitleArabic,
                {
                  fontSize: Math.round(16.5 * s),
                  lineHeight: Math.round(22 * s),
                  writingDirection: "ltr",
                  textAlign: "left",
                },
              ]}
              numberOfLines={1}
            >
              {heroTitles.primary}
            </Text>
            {heroTitles.arabic ? (
              <Text
                pointerEvents="none"
                style={[
                  styles.heroTitleEnglish,
                  {
                    fontSize: Math.round(12 * s),
                    lineHeight: Math.round(17 * s),
                    fontFamily: "Cairo_700Bold",
                    color: "rgba(255,255,255,0.88)",
                    writingDirection: "rtl",
                    textAlign: "right",
                  },
                ]}
                numberOfLines={1}
              >
                {heroTitles.arabic}
              </Text>
            ) : null}
            {!heroTitles.arabic && heroTitles.original ? (
              <Text
                pointerEvents="none"
                style={[
                  styles.heroTitleEnglish,
                  {
                    fontSize: Math.round(10 * s),
                    lineHeight: Math.round(13 * s),
                    marginBottom: Math.round(2 * s),
                    color: "rgba(255,255,255,0.62)",
                    writingDirection: "ltr",
                    textAlign: "left",
                  },
                ]}
                numberOfLines={1}
              >
                {heroTitles.original}
              </Text>
            ) : null}

            {/* Metadata Row */}
            <View pointerEvents="none" style={[styles.infoRow, { marginBottom: Math.round(6 * s) }]}>
              <Text style={[styles.infoText, { fontSize: Math.round(10 * s) }]} numberOfLines={1}>
                {anime.episodes ? `${anime.episodes} حلقة` : "مستمر"} • {(anime as any).seasonYear || "2024"} • {anime.format || "TV"}
              </Text>
            </View>

            {/* CTAs — independent non-nested Pressables with generous touch area */}
            <View pointerEvents="box-none" style={[styles.btnRow, { gap: Math.round(8 * s), alignItems: "center", zIndex: 10, elevation: 6 }]}>
              <Pressable
                unstable_pressDelay={0}
                onPressIn={() => pauseAutoScroll(6500)}
                onPress={() => openWatch(anime)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                pressRetentionOffset={{ top: 24, bottom: 24, left: 24, right: 24 }}
                focusable={tvMode && tvFocusable}
                hasTVPreferredFocus={tvMode && initialTVFocus && !initialFocusDoneRef.current}
                onFocus={() => {
                  initialFocusDoneRef.current = true;
                  onSectionFocus?.();
                }}
                style={({ focused, pressed }) => [
                  styles.watchBtn,
                  {
                    paddingHorizontal: Math.round((tvMode ? 26 : 22) * s),
                    paddingVertical: Math.round((tvMode ? 11 : 10) * s),
                    minHeight: Math.round((tvMode ? 48 : 42) * s),
                    borderRadius: Math.round(12 * s),
                    gap: Math.round(7 * s),
                    borderWidth: 2,
                    backgroundColor: colors.button,
                    borderColor: focused && !isNativeTvRingActive() ? "#FACC15" : "transparent",
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                <Ionicons name="play" size={Math.round((tvMode ? 17 : 16) * s)} color={colors.buttonText} />
                <Text style={[styles.watchBtnText, { color: colors.buttonText, fontSize: Math.round((tvMode ? 15 : 13.5) * s) }]}>مشاهدة الآن</Text>
              </Pressable>
              <Pressable
                unstable_pressDelay={0}
                onPressIn={() => pauseAutoScroll(6500)}
                onPress={() => openDetails(anime)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                pressRetentionOffset={{ top: 24, bottom: 24, left: 24, right: 24 }}
                focusable={tvMode && tvFocusable}
                onFocus={() => {
                  initialFocusDoneRef.current = true;
                  onSectionFocus?.();
                }}
                style={({ focused, pressed }) => [
                  styles.detailBtn,
                  {
                    paddingHorizontal: Math.round((tvMode ? 20 : 17) * s),
                    paddingVertical: Math.round((tvMode ? 11 : 10) * s),
                    minHeight: Math.round((tvMode ? 48 : 42) * s),
                    borderRadius: Math.round(12 * s),
                    gap: Math.round(6 * s),
                    borderWidth: 2,
                    borderColor: focused && !isNativeTvRingActive() ? "#FACC15" : "rgba(255, 255, 255, 0.22)",
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                <Ionicons name="information-circle-outline" size={Math.round((tvMode ? 18 : 16.5) * s)} color="#fff" />
                <Text style={[styles.detailBtnText, { fontSize: Math.round((tvMode ? 14.5 : 13) * s) }]}>تفاصيل</Text>
              </Pressable>
              {tvMode && items.length > 1 && (
                <View style={styles.tvSlideNavRow}>
                  <Pressable
                    onPress={() => setActiveIdx((i) => (i - 1 + items.length) % items.length)}
                    focusable={tvFocusable}
                    accessibilityLabel="الأنمي السابق"
                    style={({ focused }) => [
                      styles.tvSlideBtn,
                      focused && !isNativeTvRingActive() && { borderColor: "#FACC15", backgroundColor: "rgba(250,204,21,0.22)" },
                    ]}
                  >
                    <Ionicons name="chevron-forward" size={18} color="#fff" />
                  </Pressable>
                  <Pressable
                    onPress={() => setActiveIdx((i) => (i + 1) % items.length)}
                    focusable={tvFocusable}
                    accessibilityLabel="الأنمي التالي"
                    style={({ focused }) => [
                      styles.tvSlideBtn,
                      focused && !isNativeTvRingActive() && { borderColor: "#FACC15", backgroundColor: "rgba(250,204,21,0.22)" },
                    ]}
                  >
                    <Ionicons name="chevron-back" size={18} color="#fff" />
                  </Pressable>
                </View>
              )}
            </View>
          </View>
        </LinearGradient>
      </>
    );
  };

  return (
    <View style={[styles.carousel, { height: heroHeight + Math.round(22 * s), width }]}>
      {tvMode ? (
        <View
          style={[
            styles.heroViewport,
            styles.heroSlide,
            {
              width: heroWidth,
              height: heroHeight,
              borderRadius: radius,
              borderColor: colors.border,
              borderWidth: 1,
            },
          ]}
        >
          {renderSlideContent(items[safeIndex], safeIndex)}
        </View>
      ) : (
        <ScrollView
          ref={scrollRef}
          horizontal
          pagingEnabled
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          focusable={false}
          style={[styles.heroViewport, { width: heroWidth, height: heroHeight, borderRadius: radius }]}
          contentContainerStyle={styles.heroTrack}
          showsHorizontalScrollIndicator={false}
          scrollEventThrottle={16}
          onTouchStart={() => {
            isTouchingRef.current = true;
            pauseAutoScroll(7000);
          }}
          onTouchEnd={() => {
            isTouchingRef.current = false;
            pauseAutoScroll(6500);
          }}
          onTouchCancel={() => {
            isTouchingRef.current = false;
            pauseAutoScroll(6500);
          }}
          onScrollBeginDrag={() => {
            isTouchingRef.current = true;
            pauseAutoScroll(7000);
          }}
          onScrollEndDrag={() => {
            isTouchingRef.current = false;
            pauseAutoScroll(6500);
          }}
          onMomentumScrollEnd={(e) => {
            isTouchingRef.current = false;
            pauseAutoScroll(6500);
            const idx = Math.round(e.nativeEvent.contentOffset.x / heroWidth);
            if (Number.isFinite(idx) && idx >= 0 && idx < items.length) {
              setActiveIdx(idx);
            }
          }}
        >
          {items.map((anime, index) => (
            <View
              key={anime.id}
              style={[
                styles.heroSlide,
                {
                  width: heroWidth,
                  height: heroHeight,
                  borderRadius: radius,
                  borderColor: colors.border,
                  borderWidth: 1,
                },
              ]}
            >
              {renderSlideContent(anime, index)}
            </View>
          ))}
        </ScrollView>
      )}
      {items.length > 1 && (
        <View style={[styles.dots, { marginTop: Math.round(8 * s) }]}>
          {items.slice(0, 5).map((_, i) => (
            <View
              key={i}
              style={[
                styles.dot,
                {
                  backgroundColor: i === (safeIndex % 5) ? colors.accent : "rgba(255,255,255,0.24)",
                  width: i === (safeIndex % 5) ? Math.round(20 * s) : Math.round(10 * s),
                },
              ]}
            />
          ))}
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  carousel: { alignSelf: "center", alignItems: "center", overflow: "visible" },
  heroViewport: { alignSelf: "center", borderRadius: 20 },
  heroTrack: { alignItems: "flex-start" },
  heroSlide: { overflow: "hidden", position: "relative" },
  topBadgesRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  ratingBadge: { flexDirection: "row", alignItems: "center", gap: 3, backgroundColor: "rgba(10, 11, 15, 0.82)", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, borderWidth: 1, borderColor: "rgba(255, 255, 255, 0.14)" },
  ratingText: { color: "#fff", fontSize: 10.5, fontFamily: "Cairo_700Bold" },
  featuredBadge: { flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: "rgba(10, 11, 15, 0.82)", paddingHorizontal: 9, paddingVertical: 3, borderRadius: 10, borderWidth: 1, borderColor: "rgba(255, 255, 255, 0.16)" },
  featuredDot: { width: 5.5, height: 5.5, borderRadius: 3, backgroundColor: "#FFFFFF" },
  featuredText: { color: "#F4F4F6", fontSize: 9.5, fontFamily: "Cairo_700Bold" },
  genreRow: { flexDirection: "row", gap: 5, marginBottom: 4, flexWrap: "wrap", justifyContent: "flex-end" },
  genreBadge: { backgroundColor: "rgba(10, 11, 15, 0.72)", paddingHorizontal: 8, paddingVertical: 2.5, borderRadius: 7, borderWidth: 1, borderColor: "rgba(255, 255, 255, 0.14)" },
  genreText: { fontSize: 9.5, color: "rgba(255, 255, 255, 0.88)", fontFamily: "Cairo_600SemiBold" },
  heroTitleArabic: { color: "#fff", fontSize: 17, fontFamily: "Cairo_800ExtraBold", textAlign: "right", writingDirection: "rtl" },
  heroTitleEnglish: { color: "rgba(255, 255, 255, 0.75)", fontSize: 11, fontFamily: "Cairo_600SemiBold", textAlign: "right" },
  infoRow: { flexDirection: "row", justifyContent: "flex-end" },
  infoText: { color: "rgba(255, 255, 255, 0.72)", fontSize: 10, fontFamily: "Cairo_600SemiBold" },
  btnRow: { flexDirection: "row-reverse", gap: 8 },
  watchBtn: { flexDirection: "row-reverse", alignItems: "center", gap: 5, backgroundColor: "#FFFFFF", paddingHorizontal: 16, paddingVertical: 7, borderRadius: 10 },
  detailBtn: { flexDirection: "row-reverse", alignItems: "center", gap: 5, backgroundColor: "rgba(20, 21, 26, 0.78)", paddingHorizontal: 14, paddingVertical: 7, borderRadius: 10, borderWidth: 1, borderColor: "rgba(255, 255, 255, 0.18)" },
  watchBtnText: { color: "#090A0D", fontSize: 11.5, fontFamily: "Cairo_800ExtraBold" },
  detailBtnText: { color: "#fff", fontSize: 11.5, fontFamily: "Cairo_600SemiBold" },
  tvSlideNavRow: { flexDirection: "row-reverse", gap: 6, marginRight: 6 },
  tvSlideBtn: { width: 36, height: 36, borderRadius: 11, backgroundColor: "rgba(15, 23, 42, 0.82)", borderWidth: 1.5, borderColor: "rgba(255,255,255,0.22)", alignItems: "center", justifyContent: "center" },
  dots: { marginTop: 8, flexDirection: "row", justifyContent: "center", gap: 5 },
  dot: { height: 4, borderRadius: 2 },
});
