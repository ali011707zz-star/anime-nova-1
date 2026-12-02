import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  Image,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  I18nManager,
  Platform,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TvPressable as Pressable, useTvMetrics, tvFocusStyle } from "@/utils/tv";
import { getBaseUrl } from "@/utils/api";
import { PosterZoomModal } from "@/components/PosterZoomModal";
import { YoutubeTrailerModal } from "@/components/YoutubeTrailerModal";
import { copyTextToClipboard } from "@/utils/clipboard";

// Guarantees child[0] is ALWAYS on the physical RIGHT of the phone screen regardless of OS RTL flag.
const ROW_RTL = (I18nManager.isRTL ? "row" : "row-reverse") as "row" | "row-reverse";

export interface RichMetaPayload {
  titleAr: string | null;
  titleEn: string | null;
  overviewAr: string | null;
  backdropUrl: string | null;
  posterUrl: string | null;
  year: number | null;
  rating: number | null;
  genresAr: string[];
  statusAr: string | null;
  studio: string | null;
  episodeRuntime: number | null;
  trailerYoutubeId: string | null;
  characters: Array<{ id: string; name: string; role: string; image: string | null }>;
}

const richMetaMemCache = new Map<string, RichMetaPayload>();

function hasArabicScript(s: string | null | undefined): boolean {
  if (!s) return false;
  const ar = s.match(/[\u0600-\u06FF]/g) || [];
  const lat = s.match(/[A-Za-z]/g) || [];
  return ar.length >= 10 && ar.length >= lat.length;
}

export interface DubbedRichDetailsViewProps {
  title: string;
  titleEn?: string | null;
  poster?: string | null;
  backdrop?: string | null;
  sectionLabel: string;
  accentColor?: string;
  mediaType?: "tv" | "movie";
  localOverviewAr?: string | null;
  localYear?: number | null;
  localRating?: number | null;
  localGenresAr?: string[];
  seasonsCount?: number;
  episodesCount?: number;
  episodesLoading?: boolean;
  episodesError?: string | null;
  resumeEpisodeLabel?: string | null;
  isFavorite?: boolean;
  favoriteLabel?: string;
  onToggleFavorite?: () => void;
  onWatchNow: () => void;
  onOpenEpisodes: () => void;
  onBack: () => void;
  onRetryEpisodes?: () => void;
}

export function DubbedRichDetailsView({
  title,
  titleEn,
  poster,
  backdrop,
  sectionLabel,
  accentColor = "#06B6D4",
  mediaType = "tv",
  localOverviewAr,
  localYear,
  localRating,
  localGenresAr,
  seasonsCount = 1,
  episodesCount = 0,
  episodesLoading = false,
  episodesError = null,
  resumeEpisodeLabel = null,
  isFavorite = false,
  favoriteLabel,
  onToggleFavorite,
  onWatchNow,
  onOpenEpisodes,
  onBack,
  onRetryEpisodes,
}: DubbedRichDetailsViewProps) {
  const insets = useSafeAreaInsets();
  const { tv: tvMode } = useTvMetrics();
  const topPad = Platform.OS === "web" ? 8 : Math.max(insets.top, 14);
  const bottomPad = Platform.OS === "web" ? 18 : Math.max(insets.bottom, 16);

  const [meta, setMeta] = useState<RichMetaPayload | null>(null);
  const [metaLoading, setMetaLoading] = useState(true);
  const [expandStory, setExpandStory] = useState(false);
  const [posterZoom, setPosterZoom] = useState(false);
  const [trailerVisible, setTrailerVisible] = useState(false);
  const [copyToast, setCopyToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const cleanT = String(title || "").trim();
    const cleanEn = String(titleEn || "").trim();
    if (!cleanT && !cleanEn) {
      setMetaLoading(false);
      return;
    }
    const key = `${cleanT}|${cleanEn}|${mediaType}`.toLowerCase();
    const cached = richMetaMemCache.get(key);
    if (cached) {
      setMeta(cached);
      setMetaLoading(false);
      return;
    }

    let alive = true;
    const ctrl = new AbortController();
    setMetaLoading(true);
    const qs = new URLSearchParams();
    if (cleanT) qs.set("title", cleanT);
    if (cleanEn) qs.set("titleEn", cleanEn);
    qs.set("mediaType", mediaType);

    fetch(`${getBaseUrl()}/api/dubbed/rich-meta?${qs.toString()}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!alive) return;
        const m = json?.meta as RichMetaPayload | undefined;
        if (m) {
          richMetaMemCache.set(key, m);
          setMeta(m);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setMetaLoading(false);
      });

    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [title, titleEn, mediaType]);

  const handleCopyTitle = useCallback(() => {
    const target = (title || meta?.titleAr || meta?.titleEn || "").trim();
    if (!target) return;
    void copyTextToClipboard(target).then((ok) => {
      if (!ok) return;
      setCopyToast("تم نسخ اسم العمل إلى الحافظة");
      if (toastTimer.current) clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setCopyToast(null), 2200);
    });
  }, [title, meta?.titleAr, meta?.titleEn]);

  const displayPoster = poster || meta?.posterUrl || null;
  const displayBackdrop = backdrop || meta?.backdropUrl || displayPoster;
  const displayYear = localYear || meta?.year || null;
  const displayRating = localRating || meta?.rating || null;
  const displayGenres = (localGenresAr && localGenresAr.length > 0)
    ? localGenresAr
    : (meta?.genresAr || []);
  // Strictly Arabic-only story: prefer verified Arabic local overview or Arabic translated TMDB overview
  const arabicOverview = hasArabicScript(localOverviewAr)
    ? String(localOverviewAr).trim()
    : (meta?.overviewAr && hasArabicScript(meta.overviewAr) ? meta.overviewAr.trim() : null);
  const trailerId = meta?.trailerYoutubeId || null;
  const characters = meta?.characters || [];
  const isSingleMovie = mediaType === "movie" && episodesCount <= 1;

  return (
    <View style={styles.root}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: bottomPad + 28 }}
      >
        {/* ── Hero Backdrop + Top Header (Physical Top-Right Back Arrow) ── */}
        <View style={[styles.heroWrap, tvMode && styles.tvHeroWrap]}>
          {displayBackdrop ? (
            <Image
              source={{ uri: displayBackdrop }}
              style={StyleSheet.absoluteFill}
              resizeMode="cover"
              blurRadius={Platform.OS === "ios" ? 10 : 4}
            />
          ) : null}
          <LinearGradient
            colors={["rgba(5,8,17,0.45)", "rgba(5,8,17,0.82)", "#050811"]}
            style={StyleSheet.absoluteFill}
          />

          {/* Top Bar: Physical Top-Right Back Arrow + Top-Left Favorite */}
          <View style={[styles.topBar, { paddingTop: topPad + 4 }]}>
            <Pressable
              onPress={onBack}
              focusable={tvMode}
              accessibilityRole="button"
              accessibilityLabel="رجوع"
              style={({ pressed, focused }) => [
                styles.circleBtn,
                pressed && { opacity: 0.78 },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons name="chevron-forward" size={tvMode ? 25 : 21} color="#F8FAFC" />
            </Pressable>

            {onToggleFavorite ? (
              <Pressable
                onPress={onToggleFavorite}
                focusable={tvMode}
                accessibilityRole="button"
                accessibilityLabel={isFavorite ? "إزالة من المفضلة" : "إضافة للمفضلة"}
                style={({ pressed, focused }) => [
                  styles.favTopBtn,
                  isFavorite && {
                    backgroundColor: "rgba(244, 63, 94, 0.22)",
                    borderColor: "rgba(244, 63, 94, 0.55)",
                  },
                  pressed && { opacity: 0.8 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons
                  name={isFavorite ? "heart" : "heart-outline"}
                  size={tvMode ? 22 : 18}
                  color={isFavorite ? "#FB7185" : "#E2E8F0"}
                />
                {favoriteLabel ? (
                  <Text style={[styles.favTopText, isFavorite && { color: "#FDA4AF" }]}>
                    {favoriteLabel}
                  </Text>
                ) : null}
              </Pressable>
            ) : (
              <View style={{ width: 42 }} />
            )}
          </View>

          {/* Main Poster + Title & Meta Row */}
          <View style={styles.heroContentRow}>
            <Pressable
              onPress={() => displayPoster && setPosterZoom(true)}
              focusable={tvMode && Boolean(displayPoster)}
              accessibilityRole="button"
              accessibilityLabel="تكبير البوستر"
              style={({ pressed, focused }) => [
                styles.posterWrap,
                tvMode && styles.tvPosterWrap,
                pressed && { opacity: 0.86, transform: [{ scale: 0.98 }] },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              {displayPoster ? (
                <Image source={{ uri: displayPoster }} style={styles.posterImg} resizeMode="cover" />
              ) : (
                <View style={styles.posterFallback}>
                  <Ionicons name="film-outline" size={34} color="#64748B" />
                </View>
              )}
              {displayPoster ? (
                <View pointerEvents="none" style={styles.zoomHint}>
                  <Ionicons name="expand-outline" size={12} color="#F8FAFC" />
                </View>
              ) : null}
            </Pressable>

            <View style={styles.heroInfoCol}>
              <View style={[styles.sectionPill, { backgroundColor: `${accentColor}22`, borderColor: `${accentColor}66` }]}>
                <Text style={[styles.sectionPillText, { color: accentColor }]}>{sectionLabel}</Text>
              </View>

              <Pressable
                onLongPress={handleCopyTitle}
                delayLongPress={380}
                focusable={false}
              >
                <Text style={[styles.titleAr, tvMode && styles.tvTitleAr]} numberOfLines={3}>
                  {title}
                </Text>
              </Pressable>

              {(meta?.titleEn || titleEn) && (meta?.titleEn || titleEn) !== title ? (
                <Pressable onLongPress={handleCopyTitle} delayLongPress={380} focusable={false}>
                  <Text style={styles.titleEn} numberOfLines={1}>
                    {meta?.titleEn || titleEn}
                  </Text>
                </Pressable>
              ) : null}

              {/* Metadata Pills */}
              <View style={styles.metaPillsRow}>
                {displayRating ? (
                  <View style={[styles.metaPill, styles.ratingPill]}>
                    <Ionicons name="star" size={12} color="#FACC15" />
                    <Text style={[styles.metaPillText, { color: "#FDE047" }]}>{displayRating.toFixed(1)}</Text>
                  </View>
                ) : null}
                {displayYear ? (
                  <View style={styles.metaPill}>
                    <Text style={styles.metaPillText}>{displayYear}</Text>
                  </View>
                ) : null}
                {meta?.statusAr ? (
                  <View style={styles.metaPill}>
                    <Text style={styles.metaPillText}>{meta.statusAr}</Text>
                  </View>
                ) : null}
                {seasonsCount > 1 ? (
                  <View style={styles.metaPill}>
                    <Text style={styles.metaPillText}>{seasonsCount} مواسم</Text>
                  </View>
                ) : null}
                {episodesCount > 0 && !isSingleMovie ? (
                  <View style={styles.metaPill}>
                    <Text style={styles.metaPillText}>{episodesCount} حلقة</Text>
                  </View>
                ) : null}
                {meta?.episodeRuntime ? (
                  <View style={styles.metaPill}>
                    <Text style={styles.metaPillText}>{meta.episodeRuntime} د</Text>
                  </View>
                ) : null}
              </View>
            </View>
          </View>
        </View>

        {/* ── Main CTA Buttons (Watch Now + Browse Episodes) ── */}
        <View style={styles.bodyPad}>
          {episodesError && episodesCount === 0 ? (
            <View style={styles.errorCard}>
              <Ionicons name="cloud-offline-outline" size={20} color="#F87171" />
              <Text style={styles.errorText}>{episodesError}</Text>
              {onRetryEpisodes ? (
                <Pressable
                  onPress={onRetryEpisodes}
                  focusable={tvMode}
                  style={({ focused }) => [styles.retryBtn, tvMode && tvFocusStyle(focused)]}
                >
                  <Text style={styles.retryBtnText}>إعادة المحاولة</Text>
                </Pressable>
              ) : null}
            </View>
          ) : (
            <View style={styles.ctaStack}>
              <Pressable
                onPress={isSingleMovie ? onWatchNow : onOpenEpisodes}
                disabled={episodesLoading && episodesCount === 0}
                focusable={tvMode}
                hasTVPreferredFocus={tvMode}
                style={({ pressed, focused }) => [
                  styles.primaryCtaWrap,
                  (pressed || (episodesLoading && episodesCount === 0)) && { opacity: 0.85 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <LinearGradient
                  colors={[accentColor, "#4F46E5"]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 0 }}
                  style={styles.primaryCtaGrad}
                >
                  {episodesLoading && episodesCount === 0 ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Ionicons name="play" size={tvMode ? 22 : 18} color="#FFFFFF" />
                  )}
                  <View style={{ alignItems: "flex-end", flex: 1 }}>
                    <Text style={[styles.primaryCtaTitle, tvMode && styles.tvPrimaryCtaTitle]}>
                      {episodesLoading && episodesCount === 0
                        ? "جارٍ تجهيز الحلقات..."
                        : isSingleMovie
                          ? "مشاهدة الفيلم الآن"
                          : resumeEpisodeLabel
                            ? `متابعة المشاهدة (${resumeEpisodeLabel})`
                            : "مشاهدة الآن — عرض الحلقات"}
                    </Text>
                    <Text style={styles.primaryCtaSub}>
                      {isSingleMovie
                        ? "انتقل مباشرة لاختيار السيرفر والمشاهدة"
                        : "تصفح الحلقات والمواسم ثم اختر السيرفر المناسب"}
                    </Text>
                  </View>
                  <Ionicons name="chevron-back" size={20} color="rgba(255,255,255,0.85)" />
                </LinearGradient>
              </Pressable>

              {!isSingleMovie && resumeEpisodeLabel ? (
                <Pressable
                  onPress={onWatchNow}
                  focusable={tvMode}
                  style={({ pressed, focused }) => [
                    styles.secondaryCta,
                    pressed && { opacity: 0.82 },
                    tvMode && tvFocusStyle(focused),
                  ]}
                >
                  <Ionicons name="play-circle-outline" size={18} color={accentColor} />
                  <Text style={[styles.secondaryCtaText, { color: accentColor }]}>
                    تشغيل مباشر: {resumeEpisodeLabel}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          )}

          {/* ── Arabic Genres ── */}
          {displayGenres.length > 0 ? (
            <View style={styles.genresWrap}>
              {displayGenres.map((g) => (
                <View key={g} style={styles.genreChip}>
                  <Text style={styles.genreChipText}>{g}</Text>
                </View>
              ))}
              {meta?.studio ? (
                <View style={[styles.genreChip, { borderColor: "rgba(56,189,248,0.3)" }]}>
                  <Ionicons name="business-outline" size={11} color="#38BDF8" />
                  <Text style={[styles.genreChipText, { color: "#BAE6FD" }]}>{meta.studio}</Text>
                </View>
              ) : null}
            </View>
          ) : null}

          {/* ── Arabic-Only Story Section ── */}
          <View style={styles.sectionBlock}>
            <View style={styles.sectionHeadRow}>
              <View style={[styles.sectionAccentBar, { backgroundColor: accentColor }]} />
              <Text style={[styles.sectionHeading, tvMode && styles.tvSectionHeading]}>القصة</Text>
            </View>
            {metaLoading && !arabicOverview ? (
              <View style={styles.storySkeletonBox}>
                <ActivityIndicator size="small" color={accentColor} />
                <Text style={styles.storyMutedText}>جارٍ جلب القصة بالعربية...</Text>
              </View>
            ) : arabicOverview ? (
              <View style={styles.storyCard}>
                <Text
                  style={[styles.storyText, tvMode && styles.tvStoryText]}
                  numberOfLines={expandStory ? undefined : 4}
                >
                  {arabicOverview}
                </Text>
                {arabicOverview.length > 180 ? (
                  <Pressable
                    onPress={() => setExpandStory((v) => !v)}
                    focusable={tvMode}
                    style={({ focused }) => [styles.expandBtn, tvMode && tvFocusStyle(focused)]}
                  >
                    <Text style={[styles.expandBtnText, { color: accentColor }]}>
                      {expandStory ? "عرض أقل" : "اقرأ المزيد"}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : (
              <View style={styles.storyCard}>
                <Text style={styles.storyMutedText}>
                  استمتع بمشاهدة {title} مدبلجاً بالعربية بجودة عالية على Anime NOVA.
                </Text>
              </View>
            )}
          </View>

          {/* ── YouTube Trailer Card (when available) ── */}
          {trailerId ? (
            <View style={styles.sectionBlock}>
              <View style={styles.sectionHeadRow}>
                <View style={[styles.sectionAccentBar, { backgroundColor: "#EF4444" }]} />
                <Text style={[styles.sectionHeading, tvMode && styles.tvSectionHeading]}>العرض الدعائي</Text>
              </View>
              <Pressable
                onPress={() => setTrailerVisible(true)}
                focusable={tvMode}
                style={({ pressed, focused }) => [
                  styles.trailerCard,
                  tvMode && styles.tvTrailerCard,
                  pressed && { opacity: 0.88 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Image
                  source={{ uri: `https://img.youtube.com/vi/${trailerId}/hqdefault.jpg` }}
                  style={StyleSheet.absoluteFill}
                  resizeMode="cover"
                />
                <LinearGradient
                  colors={["rgba(0,0,0,0.2)", "rgba(0,0,0,0.82)"]}
                  style={StyleSheet.absoluteFill}
                />
                <View style={styles.trailerPlayCircle}>
                  <Ionicons name="play" size={26} color="#FFFFFF" style={{ marginLeft: 3 }} />
                </View>
                <View style={styles.trailerFooter}>
                  <View style={styles.ytBadge}>
                    <Ionicons name="logo-youtube" size={14} color="#EF4444" />
                    <Text style={styles.ytBadgeText}>YouTube</Text>
                  </View>
                  <Text style={styles.trailerLabel}>اضغط لمشاهدة الإعلان الرسمي</Text>
                </View>
              </Pressable>
            </View>
          ) : null}

          {/* ── Characters / Cast Rail (when available) ── */}
          {characters.length > 0 ? (
            <View style={styles.sectionBlock}>
              <View style={styles.sectionHeadRow}>
                <View style={[styles.sectionAccentBar, { backgroundColor: "#A855F7" }]} />
                <Text style={[styles.sectionHeading, tvMode && styles.tvSectionHeading]}>الشخصيات</Text>
              </View>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 10, paddingVertical: 4, flexDirection: ROW_RTL }}
              >
                {characters.map((ch) => (
                  <View key={ch.id} style={[styles.charCard, tvMode && styles.tvCharCard]}>
                    {ch.image ? (
                      <Image source={{ uri: ch.image }} style={styles.charAvatar} resizeMode="cover" />
                    ) : (
                      <View style={[styles.charAvatar, styles.charFallback]}>
                        <Ionicons name="person" size={24} color="#64748B" />
                      </View>
                    )}
                    <Text style={styles.charName} numberOfLines={2}>{ch.name}</Text>
                    <Text style={styles.charRole} numberOfLines={1}>{ch.role}</Text>
                  </View>
                ))}
              </ScrollView>
            </View>
          ) : null}
        </View>
      </ScrollView>

      <PosterZoomModal
        visible={posterZoom}
        uri={displayPoster}
        title={title}
        subtitle={sectionLabel}
        onClose={() => setPosterZoom(false)}
      />

      <YoutubeTrailerModal
        visible={trailerVisible}
        videoId={trailerId}
        title={title}
        onClose={() => setTrailerVisible(false)}
        tvMode={tvMode}
      />

      {copyToast ? (
        <View pointerEvents="none" style={styles.copyToast}>
          <Ionicons name="checkmark-circle" size={16} color="#38BDF8" />
          <Text style={styles.copyToastText}>{copyToast}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#050811",
  },
  heroWrap: {
    minHeight: 270,
    paddingBottom: 18,
  },
  tvHeroWrap: {
    minHeight: 320,
  },
  topBar: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingBottom: 12,
  },
  circleBtn: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: "rgba(15, 23, 42, 0.8)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.28)",
    alignItems: "center",
    justifyContent: "center",
  },
  favTopBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    height: 40,
    borderRadius: 14,
    backgroundColor: "rgba(15, 23, 42, 0.8)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.26)",
  },
  favTopText: {
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
    color: "#E2E8F0",
  },
  heroContentRow: {
    flexDirection: ROW_RTL,
    paddingHorizontal: 16,
    gap: 14,
    alignItems: "flex-end",
  },
  posterWrap: {
    width: 116,
    height: 170,
    borderRadius: 16,
    overflow: "hidden",
    backgroundColor: "#0F172A",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.16)",
    shadowColor: "#000",
    shadowOpacity: 0.5,
    shadowRadius: 16,
    elevation: 10,
  },
  tvPosterWrap: {
    width: 148,
    height: 216,
  },
  posterImg: {
    width: "100%",
    height: "100%",
  },
  posterFallback: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  zoomHint: {
    position: "absolute",
    bottom: 6,
    left: 6,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: "rgba(2, 6, 23, 0.78)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.25)",
    alignItems: "center",
    justifyContent: "center",
  },
  heroInfoCol: {
    flex: 1,
    alignItems: "flex-end",
    paddingBottom: 2,
  },
  sectionPill: {
    paddingHorizontal: 9,
    paddingVertical: 2.5,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 6,
  },
  sectionPillText: {
    fontSize: 10.5,
    fontFamily: "Cairo_700Bold",
  },
  titleAr: {
    fontSize: 19,
    lineHeight: 27,
    fontFamily: "Cairo_800ExtraBold",
    color: "#F8FAFC",
    textAlign: "right",
  },
  tvTitleAr: {
    fontSize: 25,
    lineHeight: 34,
  },
  titleEn: {
    fontSize: 12,
    fontFamily: "Cairo_600SemiBold",
    color: "#94A3B8",
    marginTop: 2,
    textAlign: "right",
  },
  metaPillsRow: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    gap: 6,
    marginTop: 9,
  },
  metaPill: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    backgroundColor: "rgba(15, 23, 42, 0.85)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.22)",
  },
  ratingPill: {
    backgroundColor: "rgba(250, 204, 21, 0.14)",
    borderColor: "rgba(250, 204, 21, 0.38)",
  },
  metaPillText: {
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
    color: "#CBD5E1",
  },
  bodyPad: {
    paddingHorizontal: 16,
  },
  ctaStack: {
    gap: 10,
    marginBottom: 14,
  },
  primaryCtaWrap: {
    borderRadius: 16,
    overflow: "hidden",
  },
  primaryCtaGrad: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  primaryCtaTitle: {
    fontSize: 15,
    fontFamily: "Cairo_800ExtraBold",
    color: "#FFFFFF",
    textAlign: "right",
  },
  tvPrimaryCtaTitle: {
    fontSize: 18,
  },
  primaryCtaSub: {
    fontSize: 11,
    fontFamily: "Cairo_600SemiBold",
    color: "rgba(255,255,255,0.82)",
    textAlign: "right",
    marginTop: 1,
  },
  secondaryCta: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 11,
    borderRadius: 14,
    backgroundColor: "rgba(15, 23, 42, 0.85)",
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.32)",
  },
  secondaryCtaText: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },
  errorCard: {
    padding: 14,
    borderRadius: 14,
    backgroundColor: "rgba(239, 68, 68, 0.12)",
    borderWidth: 1,
    borderColor: "rgba(239, 68, 68, 0.35)",
    alignItems: "center",
    gap: 8,
    marginBottom: 14,
  },
  errorText: {
    fontSize: 12.5,
    fontFamily: "Cairo_700Bold",
    color: "#FCA5A5",
    textAlign: "center",
  },
  retryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: "rgba(56, 189, 248, 0.18)",
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.4)",
  },
  retryBtnText: {
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
    color: "#38BDF8",
  },
  genresWrap: {
    flexDirection: ROW_RTL,
    flexWrap: "wrap",
    gap: 7,
    marginBottom: 14,
  },
  genreChip: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
    backgroundColor: "rgba(15, 23, 42, 0.82)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.18)",
  },
  genreChipText: {
    fontSize: 11.5,
    fontFamily: "Cairo_700Bold",
    color: "#CBD5E1",
  },
  sectionBlock: {
    marginTop: 14,
  },
  sectionHeadRow: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    marginBottom: 9,
  },
  sectionAccentBar: {
    width: 4,
    height: 18,
    borderRadius: 2,
  },
  sectionHeading: {
    fontSize: 15.5,
    fontFamily: "Cairo_800ExtraBold",
    color: "#F8FAFC",
  },
  tvSectionHeading: {
    fontSize: 19,
  },
  storySkeletonBox: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
    padding: 14,
    borderRadius: 15,
    backgroundColor: "rgba(15, 23, 42, 0.65)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.14)",
  },
  storyCard: {
    padding: 14,
    borderRadius: 15,
    backgroundColor: "rgba(15, 23, 42, 0.7)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.14)",
  },
  storyText: {
    fontSize: 13.5,
    lineHeight: 23,
    fontFamily: "Cairo_400Regular",
    color: "#E2E8F0",
    textAlign: "right",
    writingDirection: "rtl",
  },
  tvStoryText: {
    fontSize: 16,
    lineHeight: 27,
  },
  storyMutedText: {
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
    color: "#94A3B8",
    textAlign: "right",
  },
  expandBtn: {
    alignSelf: "flex-start",
    marginTop: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  expandBtnText: {
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
  },
  trailerCard: {
    height: 195,
    borderRadius: 16,
    overflow: "hidden",
    backgroundColor: "#0F172A",
    borderWidth: 1,
    borderColor: "rgba(239, 68, 68, 0.35)",
    alignItems: "center",
    justifyContent: "center",
  },
  tvTrailerCard: {
    height: 240,
  },
  trailerPlayCircle: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: "rgba(239, 68, 68, 0.92)",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#EF4444",
    shadowOpacity: 0.55,
    shadowRadius: 14,
    elevation: 10,
  },
  trailerFooter: {
    position: "absolute",
    bottom: 10,
    left: 12,
    right: 12,
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
  },
  ytBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    backgroundColor: "rgba(2, 6, 23, 0.8)",
  },
  ytBadgeText: {
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
    color: "#F8FAFC",
  },
  trailerLabel: {
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
    color: "#F8FAFC",
  },
  charCard: {
    width: 96,
    padding: 8,
    borderRadius: 14,
    backgroundColor: "rgba(15, 23, 42, 0.78)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.14)",
    alignItems: "center",
  },
  tvCharCard: {
    width: 116,
  },
  charAvatar: {
    width: 68,
    height: 68,
    borderRadius: 34,
    marginBottom: 7,
    backgroundColor: "#1E293B",
  },
  charFallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  charName: {
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
    color: "#F8FAFC",
    textAlign: "center",
    lineHeight: 15,
  },
  charRole: {
    fontSize: 9.5,
    fontFamily: "Cairo_600SemiBold",
    color: "#94A3B8",
    textAlign: "center",
    marginTop: 2,
  },
  copyToast: {
    position: "absolute",
    bottom: 28,
    alignSelf: "center",
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 14,
    backgroundColor: "rgba(15, 23, 42, 0.94)",
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.55)",
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    zIndex: 50,
  },
  copyToastText: {
    fontFamily: "Cairo_700Bold",
    fontSize: 12.5,
    color: "#F8FAFC",
  },
});
