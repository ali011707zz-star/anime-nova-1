import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Dimensions,
  I18nManager,
  Image,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as ScreenOrientation from "expo-screen-orientation";
import { useColors } from "@/hooks/useColors";
import type { ThemePalette } from "@/constants/colors";
import { getBaseUrl } from "@/utils/api";
import { getPrimaryCtaMetrics } from "@/utils/responsiveUiLogic.mjs";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { copyTextToClipboard } from "@/utils/clipboard";
import { SafePosterImage } from "@/components/SafePosterImage";
import { EpisodeAlertBell, type EpisodeAlertBellProps } from "@/components/EpisodeAlertBell";
import { PosterZoomModal } from "@/components/PosterZoomModal";
import { YoutubeTrailerModal } from "@/components/YoutubeTrailerModal";

const { width: W } = Dimensions.get("window");
const ROW_RTL = (I18nManager.isRTL ? "row" : "row-reverse") as "row" | "row-reverse";

export type RichCharacter = {
  id: string;
  name: string;
  characterName?: string;
  role?: "MAIN" | "SUPPORTING" | string;
  image?: string | null;
};

export type DubbedRichMeta = {
  matched: boolean;
  source?: string;
  titleAr?: string | null;
  titleEn?: string | null;
  overviewAr?: string | null;
  posterUrl?: string | null;
  backdropUrl?: string | null;
  rating?: number | null;
  voteCount?: number | null;
  year?: number | null;
  statusAr?: string | null;
  genresAr?: string[];
  runtimeMin?: number | null;
  studio?: string | null;
  trailerYoutubeId?: string | null;
  characters?: RichCharacter[];
};

const _richMetaCache = new Map<string, DubbedRichMeta>();

function hasArabicText(text: string | null | undefined): boolean {
  if (!text) return false;
  const ar = (text.match(/[\u0600-\u06FF]/g) || []).length;
  return ar >= 8;
}

function fmtRuntime(min?: number | null): string | null {
  if (!min || min <= 0) return null;
  if (min >= 60) {
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m > 0 ? `${h} س ${m} د` : `${h} ساعة`;
  }
  return `${min} دقيقة`;
}

function hashStringToId(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) || 1;
}

export interface DubbedRichDetailsProps {
  title: string;
  titleEn?: string | null;
  poster?: string | null;
  backdrop?: string | null;
  sectionLabel: string;
  accentColor?: string;
  mediaType?: "tv" | "movie";
  localOverviewAr?: string | null;
  localYear?: number | string | null;
  localGenresAr?: string[];
  localScore?: number | null;
  localVoteCount?: number | null;
  localRuntimeMin?: number | null;
  localStudio?: string | null;
  localStatusAr?: string | null;
  localTrailerYoutubeId?: string | null;
  localCharacters?: RichCharacter[];
  skipRemoteMeta?: boolean;
  seasonsCount?: number;
  episodesCount?: number;
  episodesLoading?: boolean;
  episodesError?: string | null;
  lastWatchedEp?: number | null;
  isFavorite?: boolean;
  favoriteLabel?: string;
  favoriteColor?: string;
  favoriteIcon?: string;
  ratingStorageKey?: string;
  onToggleFavorite?: () => void;
  onWatchNow: () => void;
  onOpenEpisodes: () => void;
  onBack: () => void;
  onRetryEpisodes?: () => void;
  alertBellProps?: EpisodeAlertBellProps | null;
}

function useDetailStyles() {
  const colors = useColors();
  const d = useMemo(() => createDetailStyles(colors), [colors]);
  return { colors, d };
}

function SectionHeader({ title, tvMode = false }: { title: string; tvMode?: boolean }) {
  const { d } = useDetailStyles();
  return (
    <View style={[d.sectionHeader, tvMode && d.tvSectionHeader]}>
      <View style={[d.sectionBar, tvMode && d.tvSectionBar]} />
      <Text style={[d.sectionTitle, tvMode && d.tvSectionTitle]}>{title}</Text>
    </View>
  );
}

function MetaCard({
  label,
  value,
  badge = false,
  wide = false,
}: {
  label: string;
  value: string;
  badge?: boolean;
  wide?: boolean;
}) {
  const { d } = useDetailStyles();
  return (
    <View style={[d.metaCard, wide && d.metaCardWide]}>
      <Text style={d.metaLabel} numberOfLines={1}>
        {label}
      </Text>
      {badge ? (
        <View style={d.metaBadge}>
          <Text style={d.metaBadgeText} numberOfLines={1}>
            {value}
          </Text>
        </View>
      ) : (
        <Text style={d.metaCardValue} numberOfLines={wide ? 2 : 1}>
          {value}
        </Text>
      )}
    </View>
  );
}

function CharCard({
  c,
  animeId,
  animeTitle,
  favIds,
  onToggle,
  tvMode = false,
  columns = 3,
}: {
  c: { numericId: number; role: string; name: string; sub?: string; image: string | null };
  animeId: number;
  animeTitle: string;
  favIds: number[];
  onToggle: (char: { id: number; name: string; image: string; role: string; animeId: number; animeTitle: string }) => void;
  tvMode?: boolean;
  columns?: number;
}) {
  const { d } = useDetailStyles();
  const { width } = useWindowDimensions();
  const isFav = favIds.includes(c.numericId);
  const horizontalPad = tvMode ? 88 : 32;
  const gap = 12;
  const cardWidth = Math.max(82, Math.floor((width - horizontalPad - gap * (columns - 1)) / columns));

  const toggleItem = () =>
    onToggle({
      id: c.numericId,
      name: c.name || "",
      image: c.image || "",
      role: c.role || "MAIN",
      animeId,
      animeTitle,
    });

  return (
    <Pressable
      onPress={tvMode ? toggleItem : undefined}
      focusable={tvMode}
      style={({ focused }) => [
        d.charCard,
        { width: cardWidth },
        tvMode && { borderRadius: 12, padding: 2 },
        tvMode && tvFocusStyle(focused),
      ]}
    >
      <View style={[d.charImgWrap, { width: cardWidth }, c.role === "MAIN" && d.charImgMain]}>
        {c.image ? (
          <Image source={{ uri: c.image }} style={d.charImg} resizeMode="cover" />
        ) : (
          <View style={[d.charImg, { alignItems: "center", justifyContent: "center" }]}>
            <Ionicons name="person" size={24} color="rgba(255,255,255,0.28)" />
          </View>
        )}
        <Pressable
          onPress={toggleItem}
          focusable={false}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          style={[d.charHeartBtn, isFav && d.charHeartBtnActive]}
        >
          <Ionicons name={isFav ? "heart" : "heart-outline"} size={13} color={isFav ? "#fff" : "rgba(255,255,255,0.9)"} />
        </Pressable>
      </View>
      <Text style={[d.charName, { width: cardWidth }]} numberOfLines={2}>
        {c.name}
      </Text>
    </Pressable>
  );
}

export function DubbedRichDetailsView({
  title,
  titleEn,
  poster,
  backdrop,
  sectionLabel,
  mediaType = "tv",
  localOverviewAr,
  localYear,
  localGenresAr,
  localScore,
  localVoteCount,
  localRuntimeMin,
  localStudio,
  localStatusAr,
  localTrailerYoutubeId,
  localCharacters,
  skipRemoteMeta = false,
  seasonsCount = 1,
  episodesCount = 0,
  episodesLoading = false,
  episodesError = null,
  lastWatchedEp = null,
  isFavorite = false,
  favoriteLabel,
  favoriteColor,
  favoriteIcon,
  ratingStorageKey,
  onToggleFavorite,
  onWatchNow,
  onOpenEpisodes,
  onBack,
  onRetryEpisodes,
  alertBellProps = null,
}: DubbedRichDetailsProps) {
  const { colors, d } = useDetailStyles();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { tv: tvMode } = useTvMetrics();
  const topPad = Platform.OS === "web" ? 0 : insets.top;

  const cacheKey = `${mediaType}:${(title || "").trim().toLowerCase()}:${(titleEn || "").trim().toLowerCase()}`;
  const [meta, setMeta] = useState<DubbedRichMeta | null>(() => _richMetaCache.get(cacheKey) || null);
  const [metaLoading, setMetaLoading] = useState(!skipRemoteMeta && !_richMetaCache.has(cacheKey));
  const [showFullStory, setShowFullStory] = useState(false);
  const [posterZoomOpen, setPosterZoomOpen] = useState(false);
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [copiedToast, setCopiedToast] = useState(false);
  const [myRating, setMyRating] = useState<number>(0);
  const [showRating, setShowRating] = useState(false);
  const [favCharIds, setFavCharIds] = useState<number[]>([]);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const effectiveRatingKey = ratingStorageKey || `dubbed-rich:${cacheKey}`;
  const contentNumericId = useMemo(() => hashStringToId(effectiveRatingKey), [effectiveRatingKey]);

  useEffect(() => {
    if (tvMode || Platform.OS === "web") return;
    if (trailerOpen) {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
    } else {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    }
    return () => {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    };
  }, [trailerOpen, tvMode]);

  useEffect(() => {
    AsyncStorage.getItem("fav-chars")
      .then((raw) => {
        if (!raw) return;
        const list = JSON.parse(raw);
        if (Array.isArray(list)) setFavCharIds(list.map((c: any) => Number(c.id)).filter(Boolean));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    AsyncStorage.getItem("user-ratings")
      .then((raw) => {
        if (!raw) return;
        const ratings = JSON.parse(raw);
        const val = ratings[effectiveRatingKey];
        if (val) setMyRating(Number(val));
      })
      .catch(() => {});
  }, [effectiveRatingKey]);

  const toggleChar = useCallback(
    async (char: { id: number; name: string; image: string; role: string; animeId: number; animeTitle: string }) => {
      try {
        const raw = await AsyncStorage.getItem("fav-chars");
        const list: any[] = raw ? JSON.parse(raw) : [];
        const exists = list.some((c) => Number(c.id) === char.id);
        const updated = exists
          ? list.filter((c) => Number(c.id) !== char.id)
          : [...list, { ...char, addedAt: Date.now() }];
        await AsyncStorage.setItem("fav-chars", JSON.stringify(updated));
        setFavCharIds(updated.map((c) => Number(c.id)).filter(Boolean));
      } catch {}
    },
    [],
  );

  const submitRating = useCallback(
    async (r: number) => {
      setMyRating(r);
      setShowRating(false);
      try {
        const raw = await AsyncStorage.getItem("user-ratings");
        const ratings = raw ? JSON.parse(raw) : {};
        if (r === 0) {
          delete ratings[effectiveRatingKey];
        } else {
          ratings[effectiveRatingKey] = r;
        }
        await AsyncStorage.setItem("user-ratings", JSON.stringify(ratings));
      } catch {}
    },
    [effectiveRatingKey],
  );

  useEffect(() => {
    if (skipRemoteMeta) {
      setMetaLoading(false);
      return;
    }
    const cleanTitle = (title || "").trim();
    if (!cleanTitle) {
      setMetaLoading(false);
      return;
    }
    const cached = _richMetaCache.get(cacheKey);
    if (cached) {
      setMeta(cached);
      setMetaLoading(false);
      return;
    }
    let alive = true;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 14000);
    setMetaLoading(true);
    const qs = new URLSearchParams({ title: cleanTitle, mediaType });
    if (titleEn && titleEn.trim()) qs.set("titleEn", titleEn.trim());

    fetch(`${getBaseUrl()}/api/dubbed/rich-meta?${qs.toString()}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: DubbedRichMeta | null) => {
        if (!alive) return;
        if (data && typeof data === "object") {
          _richMetaCache.set(cacheKey, data);
          setMeta(data);
        }
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        if (alive) setMetaLoading(false);
      });

    return () => {
      alive = false;
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [cacheKey, title, titleEn, mediaType, skipRemoteMeta]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyTitle = useCallback(async () => {
    const clean = (title || "").trim();
    if (!clean) return;
    const ok = await copyTextToClipboard(clean);
    if (ok) {
      setCopiedToast(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedToast(false), 1800);
    }
  }, [title]);

  const displayTitle = (title || meta?.titleAr || "عمل مدبلج").trim();
  const englishTitle = (titleEn || meta?.titleEn || "").trim();
  const posterUri = poster || meta?.posterUrl || null;
  const bannerUri = backdrop || meta?.backdropUrl || posterUri;

  // Strictly Arabic-only story — NEVER raw English and NEVER fake filler text
  const storyAr = useMemo(() => {
    if (hasArabicText(localOverviewAr)) return localOverviewAr!.trim();
    if (hasArabicText(meta?.overviewAr)) return meta!.overviewAr!.trim();
    return "";
  }, [localOverviewAr, meta?.overviewAr]);

  const ratingNum = useMemo(() => {
    const r = localScore ?? meta?.rating ?? null;
    return typeof r === "number" && r > 0 ? r : null;
  }, [localScore, meta?.rating]);
  const scoreText = ratingNum ? ratingNum.toFixed(1) : null;
  const voteCount = localVoteCount ?? meta?.voteCount ?? null;

  const year = localYear || meta?.year || null;
  const runtimeMin = localRuntimeMin || meta?.runtimeMin || null;
  const studio = localStudio || meta?.studio || null;
  const statusAr = localStatusAr || meta?.statusAr || null;
  const trailerYT = localTrailerYoutubeId || meta?.trailerYoutubeId || null;

  const genresAr = useMemo(() => {
    const combined = [...(localGenresAr || []), ...(meta?.genresAr || [])].filter(Boolean);
    return Array.from(new Set(combined)).slice(0, 8);
  }, [localGenresAr, meta?.genresAr]);

  const characters = useMemo(() => {
    const raw = (localCharacters && localCharacters.length > 0 ? localCharacters : meta?.characters) || [];
    return raw.slice(0, 15).map((c, idx) => ({
      numericId: hashStringToId(`${c.id || c.name || idx}`),
      name: c.characterName ? `${c.characterName}` : c.name,
      sub: c.characterName && c.name && c.characterName !== c.name ? c.name : undefined,
      role: c.role || (idx < 6 ? "MAIN" : "SUPPORTING"),
      image: c.image || null,
    }));
  }, [localCharacters, meta?.characters]);

  const mainChars = useMemo(() => characters.filter((c) => c.role === "MAIN").slice(0, 9), [characters]);
  const suppChars = useMemo(() => characters.filter((c) => c.role !== "MAIN").slice(0, 10), [characters]);

  const isMovie = mediaType === "movie" && episodesCount <= 1;
  const primaryAction = isMovie ? onWatchNow : onOpenEpisodes;
  const primaryTitle = isMovie
    ? "مشاهدة الفيلم الآن"
    : lastWatchedEp
      ? `متابعة المشاهدة (الحلقة ${lastWatchedEp})`
      : "مشاهدة الآن";
  const primarySub = isMovie
    ? "اختر السيرفر المناسب وابدأ المشاهدة فوراً"
    : "تصفح الحلقات والمواسم وابدأ المشاهدة فوراً";
  const primaryPillText = isMovie
    ? "فيلم"
    : episodesCount > 0
      ? `${episodesCount} حلقة`
      : "الحلقات";

  const activeFavColor = favoriteColor || colors.textPrimary;
  const activeFavIcon = favoriteIcon || (isFavorite ? "bookmark" : "bookmark-outline");
  const cta = getPrimaryCtaMetrics({ width, tvMode });

  return (
    <View style={[d.container, { paddingTop: topPad }]}>
      {/* ── Top Bar: Exact match of app/dubbed-anime/[slug].tsx & app/anime/[id].tsx ── */}
      <View style={[d.topBar, tvMode && d.tvTopBar]}>
        <Pressable
          onPress={onBack}
          focusable={tvMode}
          testID="nova-tv-header-action"
          accessibilityRole="button"
          accessibilityLabel="رجوع"
          style={({ focused }) => [d.topBarBack, tvMode && d.tvTopBarBack, tvMode && tvFocusStyle(focused)]}
        >
          <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
        </Pressable>
        <Text style={[d.topBarTitle, tvMode && d.tvTopBarTitle]} numberOfLines={1}>
          {displayTitle}
        </Text>
        <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 8 }}>
          {statusAr ? (
            <View style={[d.topBarStatus, tvMode && d.tvTopBarStatus]}>
              <View style={d.topBarStatusDot} />
              <Text style={[d.topBarStatusText, tvMode && d.tvTopBarStatusText]}>{statusAr}</Text>
            </View>
          ) : null}
          {!tvMode && alertBellProps?.contentKey ? (
            <EpisodeAlertBell {...alertBellProps} />
          ) : null}
          {onToggleFavorite ? (
            <Pressable
              onPress={onToggleFavorite}
              focusable={tvMode}
              accessibilityRole="button"
              accessibilityLabel="قائمتي"
              style={({ focused }) => [
                d.topBarBack,
                tvMode && d.tvTopBarBack,
                isFavorite && { backgroundColor: activeFavColor + "20", borderColor: activeFavColor + "55" },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons
                name={activeFavIcon as any}
                size={19}
                color={isFavorite ? activeFavColor : colors.textPrimary}
              />
            </Pressable>
          ) : null}
        </View>
      </View>

      <ScrollView
        focusable={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[{ paddingBottom: Math.max(insets.bottom, 20) + 84 }, tvMode && d.tvContent]}
      >
        {/* ── Hero Banner ── */}
        <View style={[d.hero, tvMode && d.tvHero]}>
          {bannerUri ? (
            <Image source={{ uri: bannerUri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
          ) : (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.surfaceElevated }]} />
          )}
          <LinearGradient
            colors={["rgba(9,9,11,0.05)", "rgba(9,9,11,0.52)", colors.background]}
            style={StyleSheet.absoluteFill}
          />
        </View>

        {/* ── Cover (Physical Right) + Title & Badges ── */}
        <View style={[d.infoRow, tvMode && d.tvInfoRow]}>
          <Pressable
            onPress={() => posterUri && setPosterZoomOpen(true)}
            focusable={tvMode && Boolean(posterUri)}
            accessibilityRole="button"
            accessibilityLabel="تكبير البوستر"
            style={({ focused }) => [
              { borderRadius: 16 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <SafePosterImage
              uri={posterUri}
              fallbackUris={[meta?.posterUrl, meta?.backdropUrl, bannerUri]}
              style={[d.cover, tvMode && d.tvCover]}
              resizeMode="cover"
            />
          </Pressable>

          <View style={d.infoText}>
            <Pressable onLongPress={() => void handleCopyTitle()} delayLongPress={320} focusable={false}>
              <Text style={[d.titleMain, d.titleArabicMain, tvMode && d.tvTitleMain]} numberOfLines={2}>
                {displayTitle}
              </Text>
            </Pressable>
            {englishTitle && englishTitle.toLowerCase() !== displayTitle.toLowerCase() ? (
              <Text
                style={[d.titleArabic, tvMode && d.tvTitleArabic]}
                numberOfLines={1}
              >
                {englishTitle}
              </Text>
            ) : null}
            <View style={d.badgeRow}>
              <View
                style={[
                  d.badge,
                  { backgroundColor: "rgba(255,255,255,0.16)", borderColor: "rgba(255,255,255,0.45)" },
                ]}
              >
                <Ionicons name="volume-high" size={11} color="#E4E6EB" />
                <Text style={{ fontSize: 11, fontFamily: "Cairo_700Bold", color: "#E4E6EB" }}>
                  {sectionLabel}
                </Text>
              </View>
              <View style={[d.badge, d.badgeDefault]}>
                <Text style={d.badgeDefaultText}>{isMovie ? "فيلم" : "مسلسل"}</Text>
              </View>
              {year ? (
                <View style={[d.badge, d.badgeDefault]}>
                  <Text style={d.badgeDefaultText}>{year}</Text>
                </View>
              ) : null}
              {episodesCount > 0 && !isMovie ? (
                <View style={[d.badge, d.badgeDefault]}>
                  <Text style={d.badgeDefaultText}>{episodesCount} حلقة</Text>
                </View>
              ) : null}
              {scoreText ? (
                <View style={[d.badge, d.badgeScore]}>
                  <Ionicons name="star" size={11} color="#D4AF37" />
                  <Text style={d.badgeScoreText}>{scoreText}</Text>
                </View>
              ) : null}
            </View>
          </View>
        </View>

        {/* ── Watch CTA Bar (EXACT match of app/dubbed-anime/[slug].tsx & app/anime/[id].tsx) ── */}
        <View style={{ paddingHorizontal: 16, marginTop: 16 }}>
          <Pressable
            onPress={primaryAction}
            disabled={episodesLoading && episodesCount === 0}
            focusable={tvMode}
            hasTVPreferredFocus={tvMode}
            testID={tvMode ? "nova-tv-preferred-focus" : undefined}
            style={({ focused }) => [
              d.watchBtn,
              {
                width: "100%",
                maxWidth: cta.maxWidth,
                alignSelf: cta.maxWidth ? "center" : undefined,
                minHeight: cta.minHeight,
                borderRadius: cta.borderRadius,
                paddingHorizontal: cta.paddingHorizontal,
                paddingVertical: cta.paddingVertical,
                opacity: episodesLoading && episodesCount === 0 ? 0.78 : 1,
              },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <View style={[d.watchBtnRight, { gap: cta.gap }]}>
              <View
                style={[
                  d.watchBtnIcon,
                  { width: cta.iconBoxSize, height: cta.iconBoxSize, borderRadius: cta.iconBoxRadius },
                ]}
              >
                {episodesLoading && episodesCount === 0 ? (
                  <ActivityIndicator size="small" color={colors.buttonText} />
                ) : (
                  <Ionicons name="play" size={cta.iconSize} color={colors.buttonText} style={{ marginLeft: 2 }} />
                )}
              </View>
              <View style={d.watchBtnTextWrap}>
                <Text
                  style={[d.watchBtnText, { fontSize: cta.titleSize, lineHeight: cta.titleLineHeight }]}
                  numberOfLines={1}
                >
                  {episodesLoading && episodesCount === 0 ? "جاري تجهيز الحلقات..." : primaryTitle}
                </Text>
                <Text
                  style={[d.watchBtnSub, { fontSize: cta.subSize, lineHeight: cta.subLineHeight }]}
                  numberOfLines={1}
                >
                  {primarySub}
                </Text>
              </View>
            </View>
            <View
              style={[
                d.watchBtnEpPill,
                { paddingHorizontal: cta.pillPadH, paddingVertical: cta.pillPadV, borderRadius: cta.pillRadius },
              ]}
            >
              <Ionicons name="chevron-back" size={12} color={colors.buttonText} />
              <Text style={[d.watchBtnEpPillText, { fontSize: cta.pillTextSize }]}>{primaryPillText}</Text>
            </View>
          </Pressable>

          {episodesError ? (
            <Pressable
              onPress={onRetryEpisodes}
              focusable={tvMode && Boolean(onRetryEpisodes)}
              style={({ focused }) => [d.errorBanner, tvMode && tvFocusStyle(focused)]}
            >
              <Ionicons name="alert-circle-outline" size={16} color="#F87171" />
              <Text style={d.errorBannerText} numberOfLines={2}>
                {episodesError}
              </Text>
              {onRetryEpisodes ? <Text style={d.errorRetryText}>إعادة</Text> : null}
            </Pressable>
          ) : null}
        </View>

        {/* ── 3-col Action Grid (Matches app/anime/[id].tsx & app/dubbed-anime/[slug].tsx) ── */}
        <View style={[d.actionGrid, tvMode && d.tvActionGrid]}>
          {[
            {
              key: "episodes",
              icon: isMovie ? "server-outline" : "list-outline",
              activeIcon: isMovie ? "server" : "list",
              label: isMovie ? "السيرفرات" : "الحلقات",
              active: false,
              activeColor: colors.textPrimary,
              onPress: primaryAction,
            },
            ...(onToggleFavorite
              ? [
                  {
                    key: "fav",
                    icon: "bookmark-outline",
                    activeIcon: activeFavIcon,
                    label: isFavorite && favoriteLabel ? favoriteLabel : "قائمتي",
                    active: isFavorite,
                    activeColor: activeFavColor,
                    onPress: onToggleFavorite,
                  },
                ]
              : []),
            {
              key: "rating",
              icon: "star-outline",
              activeIcon: "star",
              label: myRating > 0 ? `تقييمي (${myRating}/10)` : "تقييمي",
              active: myRating > 0,
              activeColor: "#D4AF37",
              onPress: () => setShowRating(true),
            },
          ].map(({ key, icon, activeIcon, label, active, activeColor, onPress }) => (
            <Pressable
              key={key}
              onPress={onPress}
              focusable={tvMode}
              style={({ focused }) => [
                d.actionBtn,
                tvMode && d.tvActionBtn,
                active && { backgroundColor: activeColor + "18", borderColor: activeColor + "45" },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Ionicons
                name={(active ? activeIcon : icon) as any}
                size={tvMode ? 18 : 16}
                color={active ? activeColor : colors.textPrimary}
              />
              <Text style={[d.actionBtnLabel, tvMode && d.tvActionBtnLabel, active && { color: activeColor }]} numberOfLines={1}>
                {label}
              </Text>
            </Pressable>
          ))}
        </View>

        {/* ── Global Stats & Rating Box ── */}
        {scoreText ? (
          <Pressable
            focusable={tvMode}
            style={({ focused }) => [d.malBox, { marginHorizontal: 16 }, tvMode && tvFocusStyle(focused)]}
          >
            <View style={d.malHeader}>
              <Text style={d.malTitle}>الإحصائيات والتقييم العالمي</Text>
              <Text style={d.malId}>{meta?.source === "anilist" ? "AniList" : "TMDB"}</Text>
            </View>
            <View style={d.malStats}>
              <View style={d.malStat}>
                <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 5 }}>
                  <Text style={d.malStatVal}>{scoreText}</Text>
                  <Ionicons name="star" size={14} color="#D4AF37" />
                </View>
                <Text style={d.malStatSub}>
                  {voteCount ? `${voteCount.toLocaleString()} مصوت` : "التقييم العام"}
                </Text>
              </View>
              <View style={[d.malStat, d.malStatDivider]}>
                <Text style={d.malStatVal}>{year || "—"}</Text>
                <Text style={d.malStatSub}>سنة الإصدار</Text>
              </View>
              <View style={[d.malStat, d.malStatDivider]}>
                <Text style={d.malStatVal}>
                  {isMovie ? (runtimeMin ? `${runtimeMin} د` : "فيلم") : episodesCount > 0 ? episodesCount : seasonsCount}
                </Text>
                <Text style={d.malStatSub}>
                  {isMovie ? "المدة" : episodesCount > 0 ? "عدد الحلقات" : "المواسم"}
                </Text>
              </View>
            </View>
          </Pressable>
        ) : null}

        {/* ── Synopsis (Arabic ONLY — never English, never fake filler) ── */}
        {storyAr ? (
          <View style={[d.section, tvMode && d.tvSection]}>
            <SectionHeader title="القصة" tvMode={tvMode} />
            <Pressable
              onPress={() => setShowFullStory((f) => !f)}
              focusable={tvMode}
              style={({ focused }) => [d.descBox, tvMode && d.tvDescBox, tvMode && tvFocusStyle(focused)]}
            >
              <Text style={[d.descText, tvMode && d.tvBodyText]} numberOfLines={showFullStory ? undefined : 4}>
                {storyAr}
              </Text>
              {storyAr.length > 180 ? (
                <View style={[d.readMoreBtn, tvMode && d.tvReadMoreBtn]}>
                  <Text style={[d.readMoreText, tvMode && d.tvReadMoreText]}>
                    {showFullStory ? "عرض أقل" : "قراءة المزيد"}
                  </Text>
                  <Ionicons name={showFullStory ? "chevron-up" : "chevron-down"} size={14} color={colors.textPrimary} />
                </View>
              ) : null}
            </Pressable>
          </View>
        ) : metaLoading ? (
          <View style={[d.section, tvMode && d.tvSection]}>
            <SectionHeader title="القصة" tvMode={tvMode} />
            <View style={[d.descBox, { flexDirection: ROW_RTL, alignItems: "center", gap: 8 }]}>
              <ActivityIndicator size="small" color={colors.textPrimary} />
              <Text style={[d.descText, { color: colors.textMuted }]}>جارٍ جلب التفاصيل بالعربية...</Text>
            </View>
          </View>
        ) : null}

        {/* ── Genres ── */}
        {genresAr.length > 0 ? (
          <ScrollView
            horizontal
            focusable={false}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: 16, gap: 8, marginTop: 14, flexDirection: ROW_RTL }}
          >
            {genresAr.map((g) => (
              <View key={g} style={[d.genreChip, tvMode && d.tvGenreChip]}>
                <Text style={[d.genreChipText, tvMode && d.tvGenreChipText]}>{g}</Text>
              </View>
            ))}
          </ScrollView>
        ) : null}

        {/* ── Production Metadata (`معلومات الإنتاج`) ── */}
        <View style={[d.section, tvMode && d.tvSection]}>
          <SectionHeader title="معلومات الإنتاج" tvMode={tvMode} />
          <Pressable
            focusable={tvMode}
            style={({ focused }) => [
              d.metaGrid,
              tvMode && { borderRadius: 16, padding: 4 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            {studio ? <MetaCard label="الاستوديو المنتج" value={studio} badge /> : null}
            <MetaCard label="الدبلجة" value={sectionLabel || "مدبلج للعربية"} badge />
            {runtimeMin ? (
              <MetaCard label={isMovie ? "مدة الفيلم" : "مدة الحلقة"} value={fmtRuntime(runtimeMin) || ""} />
            ) : !isMovie && seasonsCount > 0 ? (
              <MetaCard label="عدد المواسم" value={seasonsCount === 1 ? "موسم واحد" : `${seasonsCount} مواسم`} />
            ) : null}
            {year ? <MetaCard label="سنة الإصدار" value={String(year)} /> : null}
            {statusAr ? <MetaCard label="الحالة" value={statusAr} /> : null}
            {englishTitle && englishTitle.toLowerCase() !== displayTitle.toLowerCase() ? (
              <MetaCard label="الاسم الإنجليزي" value={englishTitle} wide />
            ) : null}
          </Pressable>
        </View>

        {/* ── YouTube Trailer (`الإعلان الدعائي`) ── */}
        {trailerYT ? (
          <View style={[d.section, tvMode && d.tvSection]}>
            <SectionHeader title="الإعلان الدعائي" tvMode={tvMode} />
            <Pressable
              onPress={() => setTrailerOpen(true)}
              focusable={tvMode}
              style={({ focused }) => [d.trailerBtn, tvMode && tvFocusStyle(focused)]}
            >
              <Image
                source={{ uri: `https://img.youtube.com/vi/${trailerYT}/hqdefault.jpg` }}
                style={d.trailerImg}
              />
              <LinearGradient colors={["transparent", "rgba(0,0,0,0.8)"]} style={StyleSheet.absoluteFill} />
              <View style={d.trailerPlayBtn}>
                <View style={d.trailerPlay}>
                  <Ionicons name="play" size={24} color="#fff" style={{ marginLeft: 2 }} />
                </View>
              </View>
              <View style={d.trailerBottom}>
                <Text style={d.trailerLabel}>العرض الدعائي</Text>
                <Text style={d.trailerSub}>انقر للمشاهدة</Text>
              </View>
            </Pressable>
          </View>
        ) : null}

        {/* ── Characters (`الشخصيات`) ── */}
        {characters.length > 0 ? (
          <View style={[d.section, tvMode && d.tvSection]}>
            <SectionHeader title="الشخصيات" tvMode={tvMode} />
            {mainChars.length > 0 ? (
              <>
                {suppChars.length > 0 ? <Text style={d.tabSubTitle}>الشخصيات الرئيسية</Text> : null}
                <View style={[d.charGrid, tvMode && d.tvCharGrid]}>
                  {mainChars.map((c) => (
                    <CharCard
                      key={c.numericId}
                      c={c}
                      animeId={contentNumericId}
                      animeTitle={displayTitle}
                      favIds={favCharIds}
                      onToggle={toggleChar}
                      tvMode={tvMode}
                      columns={tvMode ? 5 : 3}
                    />
                  ))}
                </View>
              </>
            ) : null}
            {suppChars.length > 0 ? (
              <>
                <Text style={[d.tabSubTitle, { marginTop: 14 }]}>الشخصيات الداعمة</Text>
                {tvMode ? (
                  <View style={[d.charGrid, d.tvCharGrid]}>
                    {suppChars.map((c) => (
                      <CharCard
                        key={c.numericId}
                        c={c}
                        animeId={contentNumericId}
                        animeTitle={displayTitle}
                        favIds={favCharIds}
                        onToggle={toggleChar}
                        tvMode={tvMode}
                        columns={5}
                      />
                    ))}
                  </View>
                ) : (
                  <ScrollView horizontal focusable={false} showsHorizontalScrollIndicator={false}>
                    <View style={[d.charGrid, d.charGridHorizontal]}>
                      {suppChars.map((c) => (
                        <CharCard
                          key={c.numericId}
                          c={c}
                          animeId={contentNumericId}
                          animeTitle={displayTitle}
                          favIds={favCharIds}
                          onToggle={toggleChar}
                          tvMode={false}
                          columns={5}
                        />
                      ))}
                    </View>
                  </ScrollView>
                )}
              </>
            ) : null}
          </View>
        ) : null}
      </ScrollView>

      {/* ── Copied Toast ── */}
      {copiedToast ? (
        <View style={[d.copiedToast, { bottom: Math.max(insets.bottom, 20) + 20 }]}>
          <Ionicons name="checkmark-circle" size={16} color="#2E9E6B" />
          <Text style={d.copiedToastText}>تم نسخ الاسم إلى الحافظة</Text>
        </View>
      ) : null}

      {/* ── Rating Modal (Matches app/dubbed-anime/[slug].tsx & app/anime/[id].tsx) ── */}
      {showRating ? (
        <Modal transparent animationType="slide" onRequestClose={() => setShowRating(false)}>
          <View testID="nova-tv-modal-root" nativeID="nova-tv-modal-root" style={d.ratingOverlay}>
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setShowRating(false)} focusable={false} />
            <View style={[d.ratingSheet, { paddingBottom: Math.max(insets.bottom, 16) + 12 }]}>
              <Text style={d.ratingTitle}>قيّم هذا العمل</Text>
              <Text style={d.ratingSub} numberOfLines={1}>
                {displayTitle}
              </Text>
              <View style={d.ratingBtns}>
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((num) => {
                  const active = myRating === num;
                  return (
                    <Pressable
                      key={num}
                      onPress={() => void submitRating(num)}
                      focusable={tvMode}
                      style={({ focused }) => [
                        d.ratingNum,
                        active && d.ratingNumActive,
                        tvMode && tvFocusStyle(focused),
                      ]}
                    >
                      <Text style={[d.ratingNumText, active && d.ratingNumTextActive]}>{num}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {myRating > 0 ? (
                <Pressable onPress={() => void submitRating(0)} focusable={tvMode} style={{ paddingVertical: 8 }}>
                  <Text
                    style={{
                      color: colors.destructive,
                      fontSize: 12,
                      fontFamily: "Cairo_700Bold",
                      textAlign: "center",
                    }}
                  >
                    حذف التقييم
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        </Modal>
      ) : null}

      <PosterZoomModal
        visible={posterZoomOpen}
        uri={posterUri}
        title={displayTitle}
        onClose={() => setPosterZoomOpen(false)}
      />

      {trailerYT ? (
        <YoutubeTrailerModal
          visible={trailerOpen}
          videoId={trailerYT}
          title={displayTitle}
          onClose={() => setTrailerOpen(false)}
        />
      ) : null}
    </View>
  );
}

function createDetailStyles(colors: ThemePalette) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    topBar: {
      height: 54,
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "space-between",
      gap: 10,
      paddingHorizontal: 14,
      backgroundColor: colors.surface,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    topBarTitle: {
      flex: 1,
      textAlign: "right",
      color: colors.textPrimary,
      fontSize: 15,
      lineHeight: 22,
      fontFamily: "Cairo_800ExtraBold",
    },
    topBarStatus: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: 20,
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
    },
    topBarStatusDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "#2E9E6B" },
    topBarStatusText: { fontSize: 11, lineHeight: 16, fontFamily: "Cairo_700Bold", color: colors.textPrimary },
    topBarBack: {
      width: 38,
      height: 38,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
    },
    hero: { height: 240, justifyContent: "flex-end", overflow: "hidden" },
    infoRow: { flexDirection: ROW_RTL, paddingHorizontal: 16, marginTop: -76, gap: 14, alignItems: "flex-end" },
    cover: { width: 112, height: 162, borderRadius: 16, borderWidth: 2, borderColor: "rgba(255,255,255,0.12)" },
    infoText: { flex: 1, paddingBottom: 6, gap: 6 },
    titleMain: {
      fontSize: 20,
      fontFamily: "Cairo_800ExtraBold",
      color: colors.textPrimary,
      lineHeight: 28,
      textAlign: "right",
      writingDirection: "rtl",
    },
    titleArabicMain: { writingDirection: "rtl", textAlign: "right" },
    titleArabic: {
      fontSize: 13,
      color: colors.textSecondary,
      fontFamily: "Cairo_700Bold",
      lineHeight: 19,
      textAlign: "left",
      writingDirection: "ltr",
    },
    tvTitleArabic: { fontSize: 14, lineHeight: 21 },
    badgeRow: { flexDirection: ROW_RTL, gap: 6, flexWrap: "wrap", marginTop: 4 },
    badge: {
      borderRadius: 10,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderWidth: 1,
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 4,
    },
    badgeDefault: { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
    badgeDefaultText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.textPrimary },
    badgeScore: { backgroundColor: "rgba(255,255,255,0.10)", borderColor: "rgba(255,255,255,0.22)" },
    badgeScoreText: { fontSize: 11, fontFamily: "Cairo_800ExtraBold", color: "#fff" },
    watchBtn: {
      minHeight: 62,
      borderRadius: 16,
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: 14,
      paddingVertical: 10,
      backgroundColor: colors.button,
    },
    watchBtnRight: { flexDirection: ROW_RTL, alignItems: "center", gap: 12, flex: 1 },
    watchBtnIcon: {
      width: 38,
      height: 38,
      backgroundColor: colors.buttonText === "#0B0C10" ? "rgba(11,12,16,0.10)" : "rgba(255,255,255,0.18)",
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
    },
    watchBtnTextWrap: { flex: 1, alignItems: "flex-end", gap: 1 },
    watchBtnText: {
      fontSize: 16,
      fontFamily: "Cairo_800ExtraBold",
      color: colors.buttonText,
      lineHeight: 22,
      textAlign: "right",
    },
    watchBtnSub: {
      fontSize: 10,
      fontFamily: "Cairo_600SemiBold",
      color: colors.buttonText === "#0B0C10" ? "rgba(11,12,16,0.72)" : "rgba(255,255,255,0.84)",
      lineHeight: 15,
      textAlign: "right",
    },
    watchBtnEpPill: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 4,
      backgroundColor: colors.buttonText === "#0B0C10" ? "rgba(11,12,16,0.09)" : "rgba(255,255,255,0.18)",
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.buttonText === "#0B0C10" ? "rgba(11,12,16,0.14)" : "rgba(255,255,255,0.22)",
    },
    watchBtnEpPillText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.buttonText },
    errorBanner: {
      marginTop: 10,
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderRadius: 12,
      backgroundColor: "rgba(239,68,68,0.12)",
      borderWidth: 1,
      borderColor: "rgba(239,68,68,0.3)",
    },
    errorBannerText: { flex: 1, color: "#FCA5A5", fontSize: 12, fontFamily: "Cairo_600SemiBold", textAlign: "right" },
    errorRetryText: { color: "#fff", fontSize: 12, fontFamily: "Cairo_700Bold" },
    actionGrid: { flexDirection: ROW_RTL, gap: 10, paddingHorizontal: 16, marginTop: 12 },
    actionBtn: {
      flex: 1,
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "center",
      gap: 7,
      minHeight: 46,
      paddingVertical: 11,
      paddingHorizontal: 8,
      borderRadius: 14,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    actionBtnLabel: { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.textPrimary },
    malBox: {
      borderRadius: 18,
      overflow: "hidden",
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      marginTop: 14,
    },
    malHeader: {
      flexDirection: ROW_RTL,
      justifyContent: "space-between",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    malTitle: { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
    malId: { fontSize: 11, color: colors.textPrimary, fontFamily: "Cairo_700Bold" },
    malStats: { flexDirection: ROW_RTL },
    malStat: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 14 },
    malStatDivider: { borderRightWidth: 1, borderRightColor: colors.border },
    malStatVal: { fontSize: 18, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary },
    malStatSub: { fontSize: 10, color: colors.textMuted, fontFamily: "Cairo_400Regular", marginTop: 3 },
    section: { paddingHorizontal: 16, marginTop: 18 },
    sectionHeader: { flexDirection: ROW_RTL, alignItems: "center", gap: 8, marginBottom: 10 },
    sectionBar: { width: 4, height: 18, backgroundColor: colors.button, borderRadius: 2 },
    sectionTitle: { fontSize: 15, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary },
    descBox: {
      backgroundColor: colors.card,
      borderRadius: 16,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.border,
    },
    descText: {
      fontSize: 13,
      color: colors.textPrimary,
      lineHeight: 24,
      fontFamily: "Cairo_400Regular",
      textAlign: "right",
    },
    readMoreBtn: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      marginTop: 12,
      paddingTop: 10,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    readMoreText: { fontSize: 12, color: colors.textPrimary, fontFamily: "Cairo_700Bold" },
    genreChip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 20,
      backgroundColor: colors.accentSurface,
      borderWidth: 1,
      borderColor: colors.accentBorder,
    },
    genreChipText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.accent },
    metaGrid: { flexDirection: "row-reverse", flexWrap: "wrap", columnGap: 8, rowGap: 8 },
    metaCard: {
      width: "48%",
      minHeight: 68,
      justifyContent: "space-between",
      gap: 7,
      padding: 11,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },
    metaCardWide: { width: "100%" },
    metaLabel: { fontSize: 10, color: colors.textMuted, fontFamily: "Cairo_400Regular", textAlign: "right" },
    metaCardValue: { fontSize: 12, color: colors.textPrimary, fontFamily: "Cairo_700Bold", textAlign: "right" },
    metaBadge: {
      alignSelf: "flex-end",
      backgroundColor: colors.accentSurface,
      borderRadius: 8,
      paddingHorizontal: 8,
      paddingVertical: 2,
      maxWidth: "100%",
    },
    metaBadgeText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.accent },
    trailerBtn: {
      height: 180,
      borderRadius: 16,
      overflow: "hidden",
      position: "relative",
      backgroundColor: "#111",
    },
    trailerImg: { width: "100%", height: "100%", resizeMode: "cover" },
    trailerPlayBtn: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      alignItems: "center",
      justifyContent: "center",
    },
    trailerPlay: {
      width: 56,
      height: 56,
      backgroundColor: "rgba(255,0,0,0.85)",
      borderRadius: 28,
      alignItems: "center",
      justifyContent: "center",
      shadowColor: "#FF0000",
      shadowOpacity: 0.5,
      shadowRadius: 12,
      elevation: 8,
    },
    trailerBottom: { position: "absolute", bottom: 0, left: 0, right: 0, padding: 12 },
    trailerLabel: { fontSize: 14, fontFamily: "Cairo_800ExtraBold", color: "#fff", textAlign: "right" },
    trailerSub: {
      fontSize: 10,
      color: "rgba(255,255,255,0.55)",
      fontFamily: "Cairo_400Regular",
      marginTop: 2,
      textAlign: "right",
    },
    tabSubTitle: {
      fontSize: 10,
      color: colors.textSecondary,
      fontFamily: "Cairo_700Bold",
      marginBottom: 10,
      textAlign: "right",
    },
    charGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", columnGap: 12, rowGap: 12 },
    charGridHorizontal: { flexWrap: "nowrap", justifyContent: "flex-start" },
    charCard: { alignItems: "center", gap: 4 },
    charImgWrap: {
      aspectRatio: 0.72,
      borderRadius: 10,
      overflow: "hidden",
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceElevated,
      position: "relative",
    },
    charImgMain: { borderColor: colors.accent, borderWidth: 2 },
    charImg: { width: "100%", height: "100%" },
    charHeartBtn: {
      position: "absolute",
      bottom: 4,
      right: 4,
      backgroundColor: "rgba(0,0,0,0.65)",
      borderRadius: 10,
      padding: 5,
      zIndex: 20,
      elevation: 8,
      borderWidth: 1.5,
      borderColor: "rgba(255,255,255,0.35)",
    },
    charHeartBtnActive: { backgroundColor: "rgba(244,63,94,0.85)", borderColor: "#f43f5e" },
    charName: {
      fontSize: 10,
      color: colors.textSecondary,
      fontFamily: "Cairo_400Regular",
      textAlign: "center",
      lineHeight: 15,
    },
    copiedToast: {
      position: "absolute",
      alignSelf: "center",
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 7,
      backgroundColor: "rgba(15,23,42,0.95)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.45)",
      paddingHorizontal: 14,
      paddingVertical: 9,
      borderRadius: 12,
    },
    copiedToastText: { color: "#fff", fontSize: 12, fontFamily: "Cairo_700Bold" },
    ratingOverlay: { flex: 1, backgroundColor: colors.overlay, justifyContent: "flex-end" },
    ratingSheet: {
      backgroundColor: colors.surface,
      borderTopLeftRadius: 28,
      borderTopRightRadius: 28,
      padding: 24,
      gap: 16,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    ratingTitle: { fontSize: 18, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "center" },
    ratingSub: { fontSize: 12, color: colors.textMuted, fontFamily: "Cairo_400Regular", textAlign: "center" },
    ratingBtns: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" },
    ratingNum: {
      width: 44,
      height: 44,
      borderRadius: 14,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
    },
    ratingNumActive: { backgroundColor: colors.accentSurface, borderColor: colors.accent },
    ratingNumText: { fontSize: 14, fontFamily: "Cairo_800ExtraBold", color: colors.textSecondary },
    ratingNumTextActive: { color: colors.textPrimary },
    tvContent: { paddingHorizontal: 28, paddingBottom: 100 },
    tvTopBar: { height: 52, paddingHorizontal: 22 },
    tvTopBarTitle: { fontSize: 15, lineHeight: 22 },
    tvTopBarStatus: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 9 },
    tvTopBarStatusText: { fontSize: 11, lineHeight: 17 },
    tvTopBarBack: { width: 38, height: 38, borderRadius: 11 },
    tvCharGrid: { columnGap: 12, rowGap: 12 },
    tvSection: { marginTop: 16 },
    tvSectionHeader: { gap: 8, marginBottom: 10 },
    tvSectionBar: { width: 3.5, height: 18, borderRadius: 2 },
    tvSectionTitle: { fontSize: 16, lineHeight: 24 },
    tvActionGrid: { paddingHorizontal: 16, gap: 10, marginTop: 12 },
    tvHero: { height: 220 },
    tvInfoRow: { paddingHorizontal: 24, gap: 16, marginTop: -68 },
    tvCover: { width: 124, height: 180, borderRadius: 14 },
    tvTitleMain: { fontSize: 21, lineHeight: 29 },
    tvBodyText: { fontSize: 14, lineHeight: 23 },
    tvActionBtn: { minHeight: 52, paddingVertical: 10, borderRadius: 14, gap: 7 },
    tvActionBtnLabel: { fontSize: 13, lineHeight: 20 },
    tvDescBox: { padding: 16, borderRadius: 15 },
    tvReadMoreBtn: { minHeight: 40, paddingHorizontal: 16, borderRadius: 11, backgroundColor: colors.accentSurface },
    tvReadMoreText: { fontSize: 13, lineHeight: 20 },
    tvGenreChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14 },
    tvGenreChipText: { fontSize: 12, lineHeight: 18 },
  });
}
