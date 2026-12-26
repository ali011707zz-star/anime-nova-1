import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  I18nManager,
  Platform,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { getImageSource, type FilmSummary } from "@/utils/filmCatalog";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";

type Props = {
  items: FilmSummary[];
  initialTVFocus?: boolean;
  tvFocusable?: boolean;
  onInitialFocus?: () => void;
  // Explicit D-pad Down target below the hero (first section header), wired
  // by the home screen exactly so Down can never be trapped on the hero.
  nextFocusDownTag?: number;
  onWatchNode?: (node: View | null) => void;
  onHeroFocusChange?: (focused: boolean) => void;
};

export function FilmHeroSection({ items, initialTVFocus = false, tvFocusable = true, onInitialFocus, nextFocusDownTag, onWatchNode, onHeroFocusChange }: Props) {
  const router = useRouter();
  const [isFocused, setIsFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setIsFocused(true);
      return () => setIsFocused(false);
    }, []),
  );
  const { width: screenWidth } = useWindowDimensions();
  const { tv: tvMode, size: scaleSize } = useTvMetrics();

  // Anime Nova hero geometry on TV: width-64 capped at 1400, centred, so
  // the row below peeks into the viewport and Down has a visible target.
  const slideWidth = tvMode
    ? Math.min(screenWidth - 64, 1400)
    : Math.max(240, screenWidth - 24);
  const isNarrowPhone = !tvMode && slideWidth < 380;
  const heroHeight = tvMode
    ? // Same TV hero height as Anime Nova (250-316) so the first row below
      // peeks into the viewport and D-pad Down has a visible target.
      Math.max(218, Math.min(262, Math.round(slideWidth * 0.27)))
    : Math.min(315, Math.max(isNarrowPhone ? 278 : 262, Math.round(slideWidth * 0.72)));

  const [idx, setIdx] = useState(0);
  const scrollRef = useRef<ScrollView>(null);
  const idxRef = useRef(0);

  useEffect(() => {
    if (items.length <= 1 || tvMode || !isFocused) return;
    const t = setInterval(() => {
      if (AppState.currentState !== "active") return;
      const next = (idxRef.current + 1) % items.length;
      idxRef.current = next;
      setIdx(next);
      scrollRef.current?.scrollTo({ x: next * slideWidth, animated: true });
    }, 6000);
    return () => clearInterval(t);
  }, [items.length, slideWidth, tvMode, isFocused]);

  if (!items.length) return null;

  const safeIdx = ((idx % items.length) + items.length) % items.length;
  // TV: mount only the current slide. The hero never auto-advances or
  // scrolls on TV, so keeping every slide (full-screen image + gradient +
  // badges) mounted only costs memory and focus-search time on weak boxes.
  const visibleSlides = tvMode
    ? [{ item: items[safeIdx], slideIdx: safeIdx }]
    : items.map((item, slideIdx) => ({ item, slideIdx }));

  const lastHeroNavAtRef = useRef(0);
  const [initialFocusDone, setInitialFocusDone] = useState(false);
  const handleBtnFocus = useCallback(() => {
    setInitialFocusDone((prev) => (prev ? prev : true));
    onInitialFocus?.();
    onHeroFocusChange?.(true);
  }, [onInitialFocus, onHeroFocusChange]);
  const handleBtnBlur = useCallback(() => {
    onHeroFocusChange?.(false);
  }, [onHeroFocusChange]);
  const openDetails = (item: FilmSummary) => {
    const now = Date.now();
    if (now - lastHeroNavAtRef.current < 750) return;
    lastHeroNavAtRef.current = now;
    router.push({ pathname: "/film/[id]" as any, params: { id: String(item.id), type: item.tmdbType, title: item.titleAr } });
  };

  const quickWatch = (item: FilmSummary) => {
    const now = Date.now();
    if (now - lastHeroNavAtRef.current < 750) return;
    lastHeroNavAtRef.current = now;
    router.push({
      pathname: "/film/watch" as any,
      params: {
        id: String(item.id),
        type: item.tmdbType,
        season: "1",
        episode: "1",
        title: item.titleAr,
        poster: item.posterUrl || item.backdropUrl || "",
      },
    });
  };

  return (
    <View style={[styles.outerWrap, tvMode && { height: heroHeight + 22, width: screenWidth, alignSelf: "center" }]}>
      <View style={[styles.frame, { width: slideWidth, height: heroHeight }]}>
        {tvMode ? (
          // Anime Nova behaviour: on TV the hero is a plain View, not a
          // horizontal ScrollView, so D-pad Down leaves the hero cleanly
          // instead of being handled as horizontal-scroll content.
          <View>{visibleSlides.map(({ item, slideIdx }) => (
            <View key={item.id} style={{ width: slideWidth, height: heroHeight, position: "relative" }}>
              <Image
                source={getImageSource(item.backdropUrl || item.posterUrl)}
                style={StyleSheet.absoluteFill}
                resizeMode="cover"
                fadeDuration={0}
                resizeMethod={Platform.OS === "android" ? "resize" : undefined}
              />
              <LinearGradient
                colors={[
                  "rgba(9,10,12,0.18)",
                  "rgba(9,10,12,0.22)",
                  "rgba(9,10,12,0.78)",
                  "rgba(9,10,12,0.97)",
                ]}
                locations={[0, 0.32, 0.7, 1]}
                style={StyleSheet.absoluteFill}
              />

              <View
                style={[
                  styles.overlay,
                  { left: isNarrowPhone ? 12 : 16, right: isNarrowPhone ? 12 : 16 },
                ]}
              >
                {/* Top badges row — generous padding so NO Arabic text ever clips */}
                <View style={styles.badgeRow}>
                  <View style={styles.featuredBadge}>
                    <Ionicons name="sparkles" size={11} color="#FFFFFF" />
                    <Text style={styles.featuredBadgeText}>
                      مختارات NOVA #{slideIdx + 1}
                    </Text>
                  </View>

                  <View style={styles.scoreBadge}>
                    <Ionicons name="star" size={11} color="#FBBF24" />
                    <Text style={styles.scoreBadgeText}>{item.imdbRating.toFixed(1)}</Text>
                  </View>

                  <View style={styles.chipBadge}>
                    <Text style={styles.chipBadgeText}>{item.categoryLabel}</Text>
                  </View>

                  <View style={styles.chipBadge}>
                    <Text style={styles.chipBadgeText}>{item.qualityBadge}</Text>
                  </View>
                </View>

                {/* Title & English Subtitle */}
                <Text
                  style={[
                    styles.title,
                    {
                      fontSize: isNarrowPhone ? 19 : scaleSize(22, 28),
                      lineHeight: isNarrowPhone ? 28 : scaleSize(33, 40),
                    },
                  ]}
                  numberOfLines={2}
                >
                  {item.titleAr}
                </Text>

                <Text style={styles.subtitleLine} numberOfLines={1}>
                  {[
                    item.titleEn && item.titleEn.trim() !== item.titleAr.trim()
                      ? item.titleEn
                      : null,
                    item.year,
                    item.categoryLabel,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>

                {/* Genre pills */}
                <View style={styles.genresRow}>
                  {item.genres.slice(0, 3).map((g) => (
                    <View key={g} style={styles.genrePill}>
                      <Text style={styles.genreText}>{g}</Text>
                    </View>
                  ))}
                </View>

                {/* Buttons row: flex shares of the slide width so neither
                    button can overflow or clip on narrow phones. */}
                <View style={[styles.btnRow, { gap: 8, width: "auto", flexDirection: "row-reverse", alignItems: "center", zIndex: 10, elevation: 6 }]}>
                  <Pressable
                    ref={onWatchNode}
                    nextFocusDown={nextFocusDownTag}
                    onPress={() => quickWatch(item)}
                    focusable={tvMode && tvFocusable && slideIdx === safeIdx}
                    nativeFocusOnly
                    hasTVPreferredFocus={tvMode && initialTVFocus && slideIdx === safeIdx && !initialFocusDone}
                    onFocus={handleBtnFocus}
                    onBlur={handleBtnBlur}
                    style={({ focused, pressed }) => [
                      styles.watchBtn,
                      {
                        opacity: pressed ? 0.88 : 1,
                        flex: undefined,
                        paddingHorizontal: 17,
                        paddingVertical: 8,
                        borderWidth: 2,
                        borderColor: focused ? "#FACC15" : "transparent",
                      },
                      tvMode && tvFocusStyle(focused),
                    ]}
                  >
                    <Ionicons name="play" size={isNarrowPhone ? 13 : 14} color="#FFFFFF" />
                    <Text
                      style={[
                        styles.watchBtnText,
                        { fontSize: isNarrowPhone ? 11.5 : 12.5 },
                      ]}
                      numberOfLines={1}
                    >
                      مشاهدة الآن
                    </Text>
                  </Pressable>

                  <Pressable
                    nextFocusDown={nextFocusDownTag}
                    onPress={() => openDetails(item)}
                    focusable={tvMode && tvFocusable && slideIdx === safeIdx}
                    nativeFocusOnly
                    onFocus={handleBtnFocus}
                    onBlur={handleBtnBlur}
                    style={({ focused, pressed }) => [
                      styles.detailBtn,
                      {
                        opacity: pressed ? 0.85 : 1,
                        flex: undefined,
                        paddingHorizontal: 15,
                        paddingVertical: 8,
                        borderWidth: 2,
                        borderColor: focused ? "#FACC15" : "rgba(255, 255, 255, 0.24)",
                      },
                      tvMode && tvFocusStyle(focused),
                    ]}
                  >
                    <Ionicons
                      name="information-circle-outline"
                      size={isNarrowPhone ? 15 : 16}
                      color="#FFFFFF"
                    />
                    <Text
                      style={[
                        styles.detailBtnText,
                        { fontSize: isNarrowPhone ? 11.5 : 12 },
                      ]}
                      numberOfLines={1}
                    >
                      التفاصيل والحلقات
                    </Text>
                  </Pressable>
                  {items.length > 1 && (
                    <View style={{ flexDirection: "row-reverse", gap: 6, marginRight: 6 }}>
                      <Pressable
                        nextFocusDown={nextFocusDownTag}
                        onPress={() => { const n = (safeIdx - 1 + items.length) % items.length; idxRef.current = n; setIdx(n); }}
                        focusable={tvFocusable}
                        onFocus={handleBtnFocus}
                        onBlur={handleBtnBlur}
                        accessibilityLabel="العمل السابق"
                        style={({ focused }) => [
                          styles.tvSlideBtn,
                          focused && { borderColor: "#FACC15", backgroundColor: "rgba(250,204,21,0.22)" },
                        ]}
                      >
                        <Ionicons name="chevron-forward" size={18} color="#fff" />
                      </Pressable>
                      <Pressable
                        nextFocusDown={nextFocusDownTag}
                        onPress={() => { const n = (safeIdx + 1) % items.length; idxRef.current = n; setIdx(n); }}
                        focusable={tvFocusable}
                        onFocus={handleBtnFocus}
                        onBlur={handleBtnBlur}
                        accessibilityLabel="العمل التالي"
                        style={({ focused }) => [
                          styles.tvSlideBtn,
                          focused && { borderColor: "#FACC15", backgroundColor: "rgba(250,204,21,0.22)" },
                        ]}
                      >
                        <Ionicons name="chevron-back" size={18} color="#fff" />
                      </Pressable>
                    </View>
                  )}
                </View>
              </View>
            </View>
          ))}</View>
        ) : (
        <ScrollView
          ref={scrollRef}
          focusable={false}
          horizontal
          pagingEnabled
          scrollEnabled={!tvMode && items.length > 1}
          showsHorizontalScrollIndicator={false}
          overScrollMode="never"
          onMomentumScrollEnd={(e) => {
            const x = e.nativeEvent.contentOffset.x;
            const next = Math.round(x / slideWidth);
            if (next >= 0 && next < items.length) {
              idxRef.current = next;
              setIdx(next);
            }
          }}
        >
          {visibleSlides.map(({ item, slideIdx }) => (
            <View key={item.id} style={{ width: slideWidth, height: heroHeight, position: "relative" }}>
              <Image
                source={getImageSource(item.backdropUrl || item.posterUrl)}
                style={StyleSheet.absoluteFill}
                resizeMode="cover"
                fadeDuration={0}
                resizeMethod={Platform.OS === "android" ? "resize" : undefined}
              />
              <LinearGradient
                colors={[
                  "rgba(9,10,12,0.18)",
                  "rgba(9,10,12,0.22)",
                  "rgba(9,10,12,0.78)",
                  "rgba(9,10,12,0.97)",
                ]}
                locations={[0, 0.32, 0.7, 1]}
                style={StyleSheet.absoluteFill}
              />

              <View
                style={[
                  styles.overlay,
                  { left: isNarrowPhone ? 12 : 16, right: isNarrowPhone ? 12 : 16 },
                ]}
              >
                {/* Top badges row — generous padding so NO Arabic text ever clips */}
                <View style={styles.badgeRow}>
                  <View style={styles.featuredBadge}>
                    <Ionicons name="sparkles" size={11} color="#FFFFFF" />
                    <Text style={styles.featuredBadgeText}>
                      مختارات NOVA #{slideIdx + 1}
                    </Text>
                  </View>

                  <View style={styles.scoreBadge}>
                    <Ionicons name="star" size={11} color="#FBBF24" />
                    <Text style={styles.scoreBadgeText}>{item.imdbRating.toFixed(1)}</Text>
                  </View>

                  <View style={styles.chipBadge}>
                    <Text style={styles.chipBadgeText}>{item.categoryLabel}</Text>
                  </View>

                  <View style={styles.chipBadge}>
                    <Text style={styles.chipBadgeText}>{item.qualityBadge}</Text>
                  </View>
                </View>

                {/* Title & English Subtitle */}
                <Text
                  style={[
                    styles.title,
                    {
                      fontSize: isNarrowPhone ? 19 : scaleSize(22, 28),
                      lineHeight: isNarrowPhone ? 28 : scaleSize(33, 40),
                    },
                  ]}
                  numberOfLines={2}
                >
                  {item.titleAr}
                </Text>

                <Text style={styles.subtitleLine} numberOfLines={1}>
                  {[
                    item.titleEn && item.titleEn.trim() !== item.titleAr.trim()
                      ? item.titleEn
                      : null,
                    item.year,
                    item.categoryLabel,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>

                {/* Genre pills */}
                <View style={styles.genresRow}>
                  {item.genres.slice(0, 3).map((g) => (
                    <View key={g} style={styles.genrePill}>
                      <Text style={styles.genreText}>{g}</Text>
                    </View>
                  ))}
                </View>

                {/* Buttons row: flex shares of the slide width so neither
                    button can overflow or clip on narrow phones. */}
                <View style={[styles.btnRow, { gap: isNarrowPhone ? 8 : 10 }]}>
                  <Pressable
                    onPress={() => quickWatch(item)}
                    focusable={tvMode && tvFocusable && slideIdx === safeIdx}
                    nativeFocusOnly
                    hasTVPreferredFocus={tvMode && initialTVFocus && slideIdx === safeIdx && !initialFocusDone}
                    onFocus={handleBtnFocus}
                    onBlur={handleBtnBlur}
                    style={({ focused, pressed }) => [
                      styles.watchBtn,
                      {
                        opacity: pressed ? 0.88 : 1,
                        paddingHorizontal: isNarrowPhone ? 10 : 18,
                        paddingVertical: isNarrowPhone ? 8 : 9,
                      },
                      tvMode && tvFocusStyle(focused),
                    ]}
                  >
                    <Ionicons name="play" size={isNarrowPhone ? 13 : 14} color="#FFFFFF" />
                    <Text
                      style={[
                        styles.watchBtnText,
                        { fontSize: isNarrowPhone ? 11.5 : 12.5 },
                      ]}
                      numberOfLines={1}
                    >
                      مشاهدة الآن
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => openDetails(item)}
                    focusable={tvMode && tvFocusable && slideIdx === safeIdx}
                    nativeFocusOnly
                    onFocus={handleBtnFocus}
                    onBlur={handleBtnBlur}
                    style={({ focused, pressed }) => [
                      styles.detailBtn,
                      {
                        opacity: pressed ? 0.85 : 1,
                        paddingHorizontal: isNarrowPhone ? 10 : 15,
                        paddingVertical: isNarrowPhone ? 8 : 9,
                      },
                      tvMode && tvFocusStyle(focused),
                    ]}
                  >
                    <Ionicons
                      name="information-circle-outline"
                      size={isNarrowPhone ? 15 : 16}
                      color="#FFFFFF"
                    />
                    <Text
                      style={[
                        styles.detailBtnText,
                        { fontSize: isNarrowPhone ? 11.5 : 12 },
                      ]}
                      numberOfLines={1}
                    >
                      التفاصيل والحلقات
                    </Text>
                  </Pressable>
                </View>
              </View>
            </View>
          ))}
        </ScrollView>
        )}

        {/* Phone dot indicators inside the frame (pressable, non-focusable). */}
        {!tvMode && items.length > 1 ? (
          <View style={styles.dots} pointerEvents="box-none">
            {items.map((h, i) => (
              <Pressable
                key={h.id}
                focusable={false}
                onPress={() => {
                  idxRef.current = i;
                  setIdx(i);
                  scrollRef.current?.scrollTo({ x: i * slideWidth, animated: true });
                }}
                style={[
                  styles.dot,
                  {
                    width: i === safeIdx ? 22 : 7,
                    backgroundColor: i === safeIdx ? "#0EA5E9" : "rgba(255,255,255,0.36)",
                  },
                ]}
              />
            ))}
          </View>
        ) : null}
      </View>
      {/* TV dots: plain Views below the frame, exactly like Anime Nova. */}
      {tvMode && items.length > 1 ? (
        <View style={{ marginTop: 8, flexDirection: "row", justifyContent: "center", gap: 5 }}>
          {items.slice(0, 5).map((_, i) => (
            <View
              key={i}
              style={{
                height: 4,
                borderRadius: 2,
                backgroundColor: i === (safeIdx % 5) ? "#0EA5E9" : "rgba(255,255,255,0.22)",
                width: i === (safeIdx % 5) ? 20 : 10,
              }}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  outerWrap: {
    alignItems: "center",
    marginTop: 4,
    marginBottom: 8,
  },
  frame: {
    borderRadius: 24,
    overflow: "hidden",
    backgroundColor: "#111317",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)",
    position: "relative",
  },
  overlay: {
    position: "absolute",
    bottom: 24,
    left: 16,
    right: 16,
    alignItems: I18nManager.isRTL ? "flex-start" : "flex-end",
    gap: 6,
  },
  badgeRow: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    gap: 6,
    marginBottom: 2,
  },
  featuredBadge: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 5,
    backgroundColor: "#0EA5E9",
    paddingHorizontal: 11,
    paddingVertical: 4,
    borderRadius: 10,
  },
  featuredBadgeText: {
    color: "#FFFFFF",
    fontSize: 10.5,
    lineHeight: 16,
    fontFamily: "Cairo_800ExtraBold",
    includeFontPadding: true,
  },
  scoreBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(15,23,42,0.85)",
    borderWidth: 1,
    borderColor: "rgba(251,191,36,0.38)",
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 10,
  },
  scoreBadgeText: {
    color: "#FBBF24",
    fontSize: 10.5,
    lineHeight: 16,
    fontFamily: "Cairo_800ExtraBold",
  },
  chipBadge: {
    backgroundColor: "rgba(15,23,42,0.82)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.18)",
    paddingHorizontal: 11,
    paddingVertical: 4,
    borderRadius: 10,
  },
  chipBadgeText: {
    color: "#F1F5F9",
    fontSize: 10.5,
    lineHeight: 16,
    fontFamily: "Cairo_700Bold",
    includeFontPadding: true,
  },
  title: {
    color: "#FFFFFF",
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
    writingDirection: "rtl",
    includeFontPadding: true,
  },
  subtitleLine: {
    color: "#CBD5E1",
    fontSize: 12,
    lineHeight: 18,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
    includeFontPadding: true,
  },
  genresRow: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    gap: 6,
    marginTop: 1,
  },
  genrePill: {
    backgroundColor: "rgba(255,255,255,0.12)",
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 2.5,
  },
  genreText: {
    color: "#E2E8F0",
    fontSize: 10,
    lineHeight: 15,
    fontFamily: "Cairo_600SemiBold",
    includeFontPadding: true,
  },
  btnRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    width: "100%",
    marginTop: 6,
  },
  watchBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    flex: 38,
    minWidth: 0,
    backgroundColor: "#0EA5E9",
    borderRadius: 12,
  },
  watchBtnText: {
    flexShrink: 1,
    color: "#FFFFFF",
    fontSize: 12.5,
    lineHeight: 19,
    fontFamily: "Cairo_800ExtraBold",
    includeFontPadding: true,
  },
  detailBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    flex: 58,
    minWidth: 0,
    backgroundColor: "rgba(15, 23, 42, 0.84)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.24)",
    borderRadius: 12,
  },
  detailBtnText: {
    flexShrink: 1,
    color: "#FFFFFF",
    fontSize: 12,
    lineHeight: 19,
    fontFamily: "Cairo_700Bold",
    includeFontPadding: true,
  },
  dots: {
    position: "absolute",
    bottom: 8,
    left: 0,
    right: 0,
    flexDirection: "row",
    justifyContent: "center",
    gap: 5,
  },
  dot: { height: 4.5, borderRadius: 3 },
  tvSlideBtn: { width: 36, height: 36, borderRadius: 11, backgroundColor: "rgba(15, 23, 42, 0.82)", borderWidth: 1.5, borderColor: "rgba(255,255,255,0.22)", alignItems: "center", justifyContent: "center" },
});
