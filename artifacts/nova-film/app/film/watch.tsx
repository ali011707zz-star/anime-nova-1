import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useWatchPlayerOrientation } from "@/utils/watchOrientation";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  BackHandler,
  Easing,
  I18nManager,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RiftPlayer, type PlayerSource } from "@/components/RiftPlayer";
import { SafePosterImage } from "@/components/SafePosterImage";
import type { ThemePalette } from "@/constants/colors";
import { useColors } from "@/hooks/useColors";
import { getBaseUrl } from "@/utils/baseUrl";
import { resolveVixSrcClient } from "@/utils/vixsrcClient";
import { resolveEgyWatchOnPhone } from "@/utils/egyWatchClient";
import { probeServerHealth } from "@/utils/serverHealth";
import {
  getActiveDownloadsSnapshot,
  getDownloads,
  startGlobalDownload,
  subscribeActiveDownloads,
} from "@/utils/downloadManager";
import {
  fetchFilmDetail,
  fetchFilmSeason,
  fetchFilmSubtitleTracks,
  resolveFilmPlayableUrl,
  streamFilmSources,
} from "@/utils/filmApi";
import {
  buildFilmPlaybackKey,
  type FilmDetail,
  type FilmEpisode,
  type FilmStreamSource,
  type FilmSubtitleTrack,
  type FilmSummary,
  loadEpisodePlaybackProgress,
  loadWatchedMap,
  makeEpisodeKey,
  resolveFilmImageUrl,
  savePlaybackProgress,
  toggleEpisodeWatched,
} from "@/utils/filmCatalog";
import { getAuthToken, getDownloadToken } from "@/utils/secureApi";
import { startMobileWatchAnalytics } from "@/utils/analytics";
import { isNovaVipDownloadSource } from "@/utils/downloadRoutingLogic.mjs";
import { orderSessionSources, sessionStartIndex } from "@/utils/playbackRoutingLogic.mjs";
import { TvFocusGuideView, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { tvFocusStyle, useTvFocusMemory } from "@/utils/tvFocus";
import { getWatchContentId, useApp } from "@/context/AppContext";
import { getAutoNextSameServer } from "@/utils/autoNextSetting";
import { getPlaybackQualityPref, pickPreferredQualityIndex } from "@/utils/playbackQualitySetting";
import {
  getDownloadMethodPref,
  isAdmAvailableOnDevice,
  launchAdmDownload,
  resolveStrictAdmUrlForClient,
  showAdmIneligibleAlert,
} from "@/utils/admDownloader";
import { DownloadMethodModal } from "@/components/DownloadMethodModal";

const ROW_RTL = I18nManager.isRTL ? ("row" as const) : ("row-reverse" as const);

function SpinRing({ size = 48 }: { size?: number }) {
  const colors = useColors();
  const rot = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const anim = Animated.loop(
      Animated.timing(rot, {
        toValue: 1,
        duration: 850,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    anim.start();
    return () => anim.stop();
  }, [rot]);
  const rotate = rot.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return (
    <Animated.View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth: 2.5,
        borderColor: colors.accentSurface,
        borderTopColor: colors.accent,
        transform: [{ rotate }],
      }}
    />
  );
}

function normalizeQualityBucket(src: FilmStreamSource): "2160p" | "1080p" | "720p" | "480p" | "360p" {
  if ((src.site || "").toLowerCase() === "cb") return "1080p";
  const raw = `${src.tier || ""} ${src.quality || ""} ${src.label || ""}`.toLowerCase();
  if (/2160|4k|uhd/.test(raw)) return "2160p";
  if (/1080|fhd/.test(raw)) return "1080p";
  if (/480/.test(raw)) return "480p";
  if (/360|sd/.test(raw)) return "360p";
  return "720p";
}

function serverShortTag(src: FilmStreamSource, idx: number): string {
  const s = (src.site || "").toLowerCase();
  if (s === "egywatch_eg" || s === "eg") return "EG";
  if (s === "egywatch_tk" || s === "tk") return "TK";
  if (s === "egywatch_uq" || s === "uq") return "UQ";
  if (s === "egywatch_eb" || s === "eb") return "EB";
  if (s === "egywatch_vs" || s === "vs") return "VS";
  if (s.startsWith("laroza_")) return s.slice(7, 9).toUpperCase();
  if (s === "cb" || s.includes("cobalt") || s.includes("vixsrc")) return "CB";
  if (s === "vidhls") return "VH";
  if (s === "vidhls-alt") return "CD";
  if (s.includes("dahmer")) return "DH";
  if (s.includes("vidfast")) return "VF";
  if (s.includes("starcima")) return "SC";
  if (s.includes("dulo")) return "DL";
  if (s.includes("nebula")) return "NB";
  if (s.includes("vidbolt")) return "VB";
  if (s.includes("moviztime")) return "MT";
  return s ? s.slice(0, 2).toUpperCase() : `S${idx + 1}`;
}

// Stable TV focus-memory key for a picker row (Anime NOVA pickerSlotKey
// pattern): site + quality only, never the list index, so streaming in more
// sources or reordering rows cannot orphan the remembered focus.
function pickerSlotKey(src: FilmStreamSource, quality: string, tag: string): string {
  return `${String(src.site || tag).toLowerCase()}::${quality}`;
}

function serverDisplayName(src: FilmStreamSource, idx: number): string {
  const raw = String(src.label || "").trim();
  if (raw) return raw;
  return `السيرفر ${idx + 1}`;
}

export default function FilmWatchScreen() {
  const params = useLocalSearchParams<{
    id: string;
    type?: string;
    season?: string;
    episode?: string;
    title?: string;
    english?: string;
    poster?: string;
    ewId?: string;
    ewType?: string;
    audioLabel?: string;
    origLang?: string;
    larozaVid?: string;
  }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const d = useMemo(() => createWatchStyles(colors), [colors]);
  const { isTv: tvMode } = useTvMetrics();
  const { addToHistory } = useApp();

  const filmId = Number.parseInt(String(params.id || "0"), 10) || 0;
  const tmdbType: "movie" | "tv" = params.type === "tv" ? "tv" : "movie";
  const initialSeason = Math.max(1, Number.parseInt(String(params.season || "1"), 10) || 1);
  const initialEp = Math.max(1, Number.parseInt(String(params.episode || "1"), 10) || 1);
  const paramEwId = Number.parseInt(String(params.ewId || "0"), 10) || 0;
  const paramEwType = (params.ewType === "movie" || params.ewType === "serie" || params.ewType === "anime"
    ? params.ewType
    : null) as "movie" | "serie" | "anime" | null;
  const paramAudioLabel = String(params.audioLabel || "").trim();
  const paramOrigLang = String(params.origLang || "").trim().toLowerCase();

  const [detail, setDetail] = useState<FilmDetail | null>(null);
  const [episodes, setEpisodes] = useState<FilmEpisode[]>([]);
  const [currentSeason, setCurrentSeason] = useState<number>(initialSeason);
  const [currentEpNum, setCurrentEpNum] = useState<number>(initialEp);

  const [sources, setSources] = useState<FilmStreamSource[]>([]);
  const [subtitles, setSubtitles] = useState<FilmSubtitleTrack[]>([]);
  const [scanning, setScanning] = useState<boolean>(true);
  const [statusMsg, setStatusMsg] = useState<string>("جاري فحص السيرفرات المتاحة...");
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [activePlayerSrcIdx, setActivePlayerSrcIdx] = useState<number>(0);
  const [screen, setScreen] = useState<"picker" | "player">("picker");
  const [failedUrls, setFailedUrls] = useState<Record<string, boolean>>({});
  // Anime NOVA watch-picker pattern: persisted focus memory instead of local
  // state, so moving across server rows never re-renders the whole picker.
  const { preferredKey: pickerPreferredKey, rememberFocus: rememberPickerFocus } =
    useTvFocusMemory(`watch-picker:${tmdbType}:${filmId}:${currentSeason}:${currentEpNum}`);
  const pickerFocusKey = pickerPreferredKey || "";

  const [watchedMap, setWatchedMap] = useState<Record<string, boolean>>({});
  const [savedResumeSec, setSavedResumeSec] = useState<number>(0);
  // Latest playback position (Anime NOVA lastTimeRef/saveProgress pattern):
  // refreshed on every progress tick so leaving the player can restore the
  // exact resume point instead of the stale value loaded at picker time.
  const lastTimeRef = useRef(0);
  const [refreshNonce, setRefreshNonce] = useState<number>(0);

  const [downloadStates, setDownloadStates] = useState<Record<string, "idle" | "downloading" | "done" | "error">>({});
  const lastPlayedSourceRef = useRef<{ site: string; tag: string; quality: string } | null>(null);
  const pendingAutoNextRef = useRef<{ episode: number; season: number; site: string; tag: string; quality: string } | null>(null);
  const autoNextAttemptedRef = useRef<string>("");
  const [downloadMethodChoice, setDownloadMethodChoice] = useState<{ src: FilmStreamSource; idx: number } | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({});

  const topPad = Platform.OS === "web" ? 20 : insets.top;

  const onToggleOrientation = useWatchPlayerOrientation(screen === "player", tvMode);

  // Sync download progress
  useEffect(() => {
    const syncDl = async () => {
      const active = getActiveDownloadsSnapshot();
      const doneList = await getDownloads();
      const nextState: Record<string, "idle" | "downloading" | "done" | "error"> = {};
      const nextProg: Record<string, number> = {};
      for (const item of doneList) {
        if (item.animeId === filmId && item.ep === currentEpNum) {
          nextState[`${item.site}:${item.quality}`] = "done";
          nextProg[`${item.site}:${item.quality}`] = 1;
        }
      }
      for (const act of active) {
        if (act.animeId === filmId && act.ep === currentEpNum) {
          const k = `${act.site}:${act.quality}`;
          nextState[k] = act.status === "error" ? "error" : "downloading";
          nextProg[k] = act.progress || 0;
        }
      }
      setDownloadStates((prev) => ({ ...prev, ...nextState }));
      setDownloadProgress((prev) => ({ ...prev, ...nextProg }));
    };
    void syncDl();
    return subscribeActiveDownloads(() => {
      void syncDl();
    });
  }, [filmId, currentEpNum]);

  // Load detail & season episodes
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [dRes, wMap] = await Promise.all([
          fetchFilmDetail(filmId, tmdbType),
          loadWatchedMap(),
        ]);
        if (!active) return;
        setDetail(dRes);
        setWatchedMap(wMap);

        if (tmdbType === "tv") {
          const defaultSeason = dRes.seasons[0]?.seasonNumber || 1;
          if (currentSeason !== defaultSeason) {
            const sData = await fetchFilmSeason(filmId, currentSeason);
            if (active) setEpisodes(sData.episodes || []);
          } else {
            setEpisodes(dRes.episodes || []);
          }
        } else {
          setEpisodes(dRes.episodes || []);
        }
      } catch {}
    })();
    return () => {
      active = false;
    };
  }, [filmId, tmdbType, currentSeason]);

  // Load saved resume position
  useEffect(() => {
    let active = true;
    loadEpisodePlaybackProgress(filmId, currentSeason, currentEpNum, tmdbType).then((sec) => {
      if (active) setSavedResumeSec(sec);
    });
    return () => {
      active = false;
    };
  }, [filmId, currentSeason, currentEpNum, tmdbType]);

  const detailRef = useRef<FilmDetail | null>(null);
  detailRef.current = detail;

  // Stream sources & subtitles (stable deps so detail load NEVER aborts & restarts an in-flight stream!)
  useEffect(() => {
    const controller = new AbortController();
    setScanning(true);
    setSources([]);
    setSubtitles([]);
    setFailedUrls({});
    setSelectedIndex(0);
    setStatusMsg("جاري فحص السيرفرات المتاحة...");

    const dNow = detailRef.current;
    const lookupTitle = dNow?.titleEn || params.english || dNow?.titleAr || params.title || "";
    const lookupYear = dNow?.year;

    const effEwId = paramEwId || dNow?.egyWatchId || 0;
    const effEwType = paramEwType || dNow?.egyWatchType || null;
    const effDubbed =
      paramAudioLabel === "مدبلج عربي" ||
      dNow?.audioLabel === "مدبلج عربي" ||
      effEwType === "anime";
    const effNativeArabic =
      paramOrigLang === "ar" ||
      String(dNow?.originalLanguage || "").toLowerCase() === "ar";

    if (!effDubbed && !effNativeArabic) {
      void fetchFilmSubtitleTracks({
        tmdbId: filmId,
        type: tmdbType,
        season: currentSeason,
        episode: currentEpNum,
        title: lookupTitle,
        signal: controller.signal,
      }).then((tracks) => {
        if (!controller.signal.aborted) setSubtitles(tracks);
      });
    }

    void streamFilmSources({
      tmdbId: filmId,
      type: tmdbType,
      season: currentSeason,
      episode: currentEpNum,
      title: lookupTitle,
      titleAr: String(dNow?.titleAr || params.title || "").trim() || lookupTitle,
      titleEn: String(dNow?.titleEn || params.english || "").trim() || lookupTitle,
      year: lookupYear,
      realTmdbId: dNow?.realTmdbId,
      egyWatchId: effEwId || undefined,
      egyWatchType: effEwType || undefined,
      larozaVid: String(params.larozaVid || dNow?.larozaVid || "").trim() || undefined,
      preferDubbed: effDubbed,
      origLang: paramOrigLang || String(dNow?.originalLanguage || "").trim().toLowerCase() || undefined,
      forceRefresh: refreshNonce > 0,
      signal: controller.signal,
      onStatus: (msg) => {
        if (!controller.signal.aborted && msg) setStatusMsg(msg);
      },
      onSource: (src) => {
        if (controller.signal.aborted) return;
        if (src.isEmbed) return;
        setSources((prev) => {
          const playUrl = resolveFilmPlayableUrl(src);
          if (!playUrl || prev.some((x) => resolveFilmPlayableUrl(x) === playUrl)) return prev;
          return src.recommended ? [src, ...prev] : [...prev, src];
        });
      },
      onSourceVerified: (src) => {
        if (controller.signal.aborted) return;
        setSources((prev) => prev.map((x) =>
          resolveFilmPlayableUrl(x) === resolveFilmPlayableUrl(src)
            ? { ...x, verified: src.verified, verifiedMs: src.verifiedMs, healthScore: src.healthScore }
            : x));
      },
      onDone: () => {
        if (!controller.signal.aborted) setScanning(false);
      },
    });

    return () => controller.abort();
  }, [filmId, tmdbType, currentSeason, currentEpNum, refreshNonce]);

  // Trigger direct phone EgyWatch if detail.egyWatchId arrives after mount (e.g. from Favorites/Search/History)
  useEffect(() => {
    const detEwId = Number(detail?.egyWatchId || 0) || 0;
    if (!detEwId || detEwId === paramEwId) return;
    const controller = new AbortController();
    void resolveEgyWatchOnPhone({
      tmdbId: detail?.realTmdbId || null,
      tmdbType,
      titleAr: detail?.titleAr || params.title || "",
      titleEn: detail?.titleEn || params.english || "",
      year: detail?.year,
      season: currentSeason,
      episode: currentEpNum,
      preferDubbed: detail?.audioLabel === "مدبلج عربي" || detail?.egyWatchType === "anime",
      egyWatchId: detEwId,
      egyWatchType: detail?.egyWatchType || null,
      signal: controller.signal,
      onSource: (src) => {
        if (controller.signal.aborted || src.isEmbed) return;
        setSources((prev) => {
          const playUrl = resolveFilmPlayableUrl(src);
          if (!playUrl || prev.some((x) => resolveFilmPlayableUrl(x) === playUrl)) return prev;
          return src.recommended ? [src, ...prev] : [...prev, src];
        });
        void probeServerHealth({ url: src.directUrl || src.url, headers: src.headers, kind: src.kind, isEmbed: src.isEmbed }, controller.signal).then((r) => {
          if (controller.signal.aborted) return;
          setSources((prev) => prev.map((x) =>
            resolveFilmPlayableUrl(x) === resolveFilmPlayableUrl(src)
              ? { ...x, verified: r.ok, verifiedMs: r.ms } : x));
        });
      },
    }).catch(() => {});
    return () => controller.abort();
  }, [detail?.egyWatchId, detail?.egyWatchType, paramEwId, tmdbType, currentSeason, currentEpNum, refreshNonce]);

    // Trigger client-side Cobalt (CB / VixSrc) immediately when detail.realTmdbId arrives (Western/Animation only!)
  useEffect(() => {
    const rid = detail?.realTmdbId;
    const oLang = String(paramOrigLang || detail?.originalLanguage || "").trim().toLowerCase();
    const isRegional =
      paramAudioLabel === "مدبلج عربي" ||
      detail?.audioLabel === "مدبلج عربي" ||
      paramEwType === "anime" ||
      detail?.egyWatchType === "anime" ||
      ["ar", "tr", "hi", "ta", "te", "ml"].includes(oLang);
    if (isRegional || !rid || !Number.isFinite(rid) || rid <= 0) return;
    const controller = new AbortController();
    void resolveVixSrcClient({
      tmdbId: rid,
      type: tmdbType,
      season: currentSeason,
      episode: currentEpNum,
      forceRefresh: refreshNonce > 0,
      signal: controller.signal,
    }).then(async (cbLink) => {
      if (!cbLink || controller.signal.aborted) return;
      setSources((prev) => {
        const playUrl = resolveFilmPlayableUrl(cbLink);
        if (!playUrl || prev.some((x) => x.site === "cb" || resolveFilmPlayableUrl(x) === playUrl)) return prev;
        return [cbLink, ...prev];
      });
      if (cbLink.verified === true) return;
      const r = await probeServerHealth({ url: cbLink.directUrl || cbLink.url, headers: cbLink.headers, kind: cbLink.kind, isEmbed: cbLink.isEmbed }, controller.signal);
      if (controller.signal.aborted) return;
      setSources((prev) => prev.map((x) =>
        resolveFilmPlayableUrl(x) === resolveFilmPlayableUrl(cbLink)
          ? { ...x, verified: cbLink.verified === false ? false : r.ok, verifiedMs: r.ms } : x));
    });
    return () => controller.abort();
  }, [detail?.realTmdbId, tmdbType, currentSeason, currentEpNum, refreshNonce]);

  const titleSnapshot: FilmSummary = useMemo(
    () =>
      detail || {
        id: filmId,
        tmdbType,
        mediaType: tmdbType === "tv" ? "series" : "movie",
        titleAr: params.title || "عمل سينمائي",
        titleEn: params.english || params.title || "",
        overviewAr: "",
        posterUrl: resolveFilmImageUrl(params.poster) || null,
        backdropUrl: resolveFilmImageUrl(params.poster) || null,
        year: 2025,
        imdbRating: 7.8,
        qualityBadge: "1080p FHD",
        audioLabel: "مترجم",
        categoryLabel: tmdbType === "tv" ? "مسلسلات عالمية" : "أفلام أجنبية",
        genres: [],
      },
    [detail, filmId, tmdbType, params.title, params.english, params.poster],
  );

  const displayTitle = titleSnapshot.titleAr || titleSnapshot.titleEn;
  const coverUrl = titleSnapshot.posterUrl || params.poster || "";

  // عدّ المشاهدات المؤكدة: نفس منطق مشغلي الأنيميشن وStarDima حرفياً —
  // تُسجَّل المشاهدة بعد 10 ثوانٍ تشغيل فعلي، مرة واحدة لكل عمل/حلقة،
  // والخادم يمنع التكرار لنفس الزائر والعمل والحلقة في اليوم نفسه
  // (event_key upsert) حتى لو أُعيد فتح المشغل أو بُدِّل السيرفر.
  const analyticsRef = useRef<ReturnType<typeof startMobileWatchAnalytics> | null>(null);
  const analyticsTitleRef = useRef(displayTitle);
  analyticsTitleRef.current = displayTitle;
  useEffect(() => {
    const workKey = filmId > 0
      ? `film:${tmdbType}:${filmId}:s${currentSeason}`
      : paramEwId > 0
        ? `film:ew:${paramEwId}:s${currentSeason}`
        : "";
    if (!workKey) return;
    const tracker = startMobileWatchAnalytics({
      animeId: workKey,
      episode: currentEpNum,
      title: analyticsTitleRef.current,
      source: "film",
    });
    analyticsRef.current = tracker;
    return () => {
      analyticsRef.current = null;
      tracker.stop();
    };
  }, [filmId, paramEwId, tmdbType, currentSeason, currentEpNum]);

  const currentEpIndex = useMemo(
    () => episodes.findIndex((e) => e.episodeNumber === currentEpNum),
    [episodes, currentEpNum],
  );
  const canGoPrevEpisode = tmdbType === "tv" && currentEpIndex > 0;
  const canGoNextEpisode =
    tmdbType === "tv" && currentEpIndex >= 0 && currentEpIndex < episodes.length - 1;

  const isCurrentWatched = Boolean(
    watchedMap[makeEpisodeKey(filmId, currentSeason, currentEpNum, tmdbType)],
  );

  const handleToggleWatched = useCallback(async () => {
    const next = await toggleEpisodeWatched(filmId, currentSeason, currentEpNum, tmdbType);
    setWatchedMap(next);
  }, [filmId, currentSeason, currentEpNum, tmdbType]);

  const handlePrevEpisode = useCallback(() => {
    if (!canGoPrevEpisode) return;
    const prevEp = episodes[currentEpIndex - 1];
    if (prevEp) {
      setScreen("picker");
      setCurrentEpNum(prevEp.episodeNumber);
    }
  }, [canGoPrevEpisode, episodes, currentEpIndex]);

  const handleNextEpisode = useCallback(() => {
    if (!canGoNextEpisode) return;
    const nextEp = episodes[currentEpIndex + 1];
    if (!nextEp) return;
    const last = lastPlayedSourceRef.current;
    setScreen("picker");
    setCurrentEpNum(nextEp.episodeNumber);
    if (last) {
      void getAutoNextSameServer().then((enabled) => {
        if (enabled) {
          pendingAutoNextRef.current = {
            episode: nextEp.episodeNumber,
            season: currentSeason,
            site: last.site,
            tag: last.tag,
            quality: last.quality,
          };
          autoNextAttemptedRef.current = "";
        }
      }).catch(() => {});
    }
  }, [canGoNextEpisode, episodes, currentEpIndex, currentSeason]);

  const handleEpisodeSelect = useCallback((epNum: number) => {
    setScreen("picker");
    setCurrentEpNum(epNum);
  }, []);

  const handleBack = useCallback(() => {
    if (screen === "player") {
      setScreen("picker");
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)");
  }, [screen, router]);

  useEffect(() => {
    if (Platform.OS !== "android" || screen === "player") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      handleBack();
      return true;
    });
    return () => sub.remove();
  }, [screen, handleBack]);

  // Re-fetch Arabic subtitles once detail.realTmdbId / titleEn arrives if initial fetch had no Arabic track
  useEffect(() => {
    const isNativeArabicOrDubbed =
      paramOrigLang === "ar" ||
      String(detail?.originalLanguage || "").toLowerCase() === "ar" ||
      paramAudioLabel === "مدبلج عربي" ||
      detail?.audioLabel === "مدبلج عربي" ||
      paramEwType === "anime" ||
      detail?.egyWatchType === "anime";
    if (isNativeArabicOrDubbed) return;
    const hasAr = subtitles.some((t) => t.lang === "ar");
    if (hasAr) return;
    const resolvedId = detail?.realTmdbId || 0;
    const resolvedTitle = detail?.titleEn || detail?.titleAr || "";
    if (!resolvedId && !resolvedTitle) return;
    const ctrl = new AbortController();
    void fetchFilmSubtitleTracks({
      tmdbId: resolvedId > 0 ? resolvedId : filmId,
      type: tmdbType,
      season: currentSeason,
      episode: currentEpNum,
      title: resolvedTitle,
      signal: ctrl.signal,
    }).then((tracks) => {
      if (!ctrl.signal.aborted && tracks.length > 0) {
        setSubtitles((prev) => {
          if (prev.some((t) => t.lang === "ar") && !tracks.some((t) => t.lang === "ar")) return prev;
          return tracks;
        });
      }
    });
    return () => ctrl.abort();
  }, [detail?.realTmdbId, detail?.titleEn, detail?.titleAr, filmId, tmdbType, currentSeason, currentEpNum, subtitles.length]);

  // Convert FilmStreamSource[] to RiftPlayer PlayerSource[]
  const resolveSubTrackUrl = useCallback((raw?: string) => {
    if (!raw) return undefined;
    return raw.startsWith("http") ? raw : `${getBaseUrl()}${raw}`;
  }, []);

  const selectedSubTrack = useMemo(() => {
    return subtitles.find((t) => t.lang === "ar") || subtitles[0] || null;
  }, [subtitles]);

  const subtitlesRetryRef = useRef<string>("");
  useEffect(() => {
    if (subtitles.length > 0) return;
    const rid = detail?.realTmdbId;
    const titleEn = detail?.titleEn || detail?.titleAr || "";
    if (!rid && !titleEn) return;
    const retryKey = `${rid || filmId}:${tmdbType}:${currentSeason}:${currentEpNum}:${titleEn}`;
    if (subtitlesRetryRef.current === retryKey) return;
    subtitlesRetryRef.current = retryKey;
    const controller = new AbortController();
    void fetchFilmSubtitleTracks({
      tmdbId: rid || filmId,
      type: tmdbType,
      season: currentSeason,
      episode: currentEpNum,
      title: titleEn,
      signal: controller.signal,
    }).then((tracks) => {
      if (!controller.signal.aborted && tracks.length > 0) {
        setSubtitles(tracks);
      }
    }).catch(() => {});
    return () => controller.abort();
  }, [subtitles.length, detail?.realTmdbId, detail?.titleEn, detail?.titleAr, filmId, tmdbType, currentSeason, currentEpNum]);

  const arSubTrackUrl = useMemo(
    () => resolveSubTrackUrl(selectedSubTrack?.url),
    [selectedSubTrack, resolveSubTrackUrl],
  );

  const enSubTrackUrl = useMemo(() => {
    const enTrack = subtitles.find((t) => t.lang === "en");
    return resolveSubTrackUrl(enTrack?.url);
  }, [subtitles, resolveSubTrackUrl]);

  const externalSubTracks = useMemo(() => {
    const out: Array<{ lang: string; label?: string; url: string }> = [];
    const seenUrl = new Set<string>();
    let arCount = 0;
    let enCount = 0;
    for (const tr of subtitles) {
      const abs = resolveSubTrackUrl(tr.url);
      if (!abs || seenUrl.has(abs)) continue;
      if (tr.lang === "ar") {
        if (arCount >= 4) continue;
        arCount += 1;
      } else if (tr.lang === "en") {
        if (enCount >= 1) continue;
        enCount += 1;
      } else {
        continue;
      }
      seenUrl.add(abs);
      out.push({ lang: tr.lang, label: tr.label, url: abs });
    }
    return out;
  }, [subtitles, resolveSubTrackUrl]);

  const arSubIsNativeArabic = useMemo(() => {
    return selectedSubTrack?.lang === "ar";
  }, [selectedSubTrack]);

  const playerSources: PlayerSource[] = useMemo(() => {
    return sources.map((src, idx) => {
      const playUrl = resolveFilmPlayableUrl(src);
      const lower = playUrl.toLowerCase();
      const isHls =
        src.type === "hls" ||
        src.kind === "hls" ||
        lower.includes("/api/anime/hls-proxy") ||
        lower.includes("/proxy/hls") ||
        lower.includes(".m3u8") ||
        lower.includes("/hls/") ||
        lower.includes("ex.divhard.com/api/media.php") ||
        lower.includes("master.txt");
      const siteLower = String(src.site || "").toLowerCase();
      const isNativeArabicOrDubbed =
        paramOrigLang === "ar" ||
        String(detail?.originalLanguage || "").toLowerCase() === "ar" ||
        paramAudioLabel === "مدبلج عربي" ||
        detail?.audioLabel === "مدبلج عربي" ||
        paramEwType === "anime" ||
        detail?.egyWatchType === "anime";
      const isHardsub =
        isNativeArabicOrDubbed ||
        Boolean(src.hardsubbed) ||
        siteLower.startsWith("egywatch_") ||
        siteLower === "vidhls" ||
        siteLower === "vidhls-alt";
      const tag = serverShortTag(src, idx);
      return {
        url: playUrl,
        label: `السيرفر ${tag}`,
        quality: normalizeQualityBucket(src),
        contentType: isHls ? "hls" : "progressive",
        site: src.site || `film-${idx + 1}`,
        subtitleUrl: isHardsub
          ? undefined
          : arSubTrackUrl
            ? arSubTrackUrl
            : src.subtitleUrl && !/rezesubs\.com/i.test(src.subtitleUrl)
              ? src.subtitleUrl.startsWith("http")
                ? src.subtitleUrl
                : `${getBaseUrl()}${src.subtitleUrl}`
              : undefined,
        subtitleTracks: isHardsub
          ? []
          : externalSubTracks.map((t) => ({ lang: t.lang, label: t.label, url: t.url })),
        isArabic: isHardsub ? true : arSubIsNativeArabic,
        hardsubbed: isHardsub,
        verified: src.verified,
        headers: src.headers,
      };
    });
  }, [sources, arSubTrackUrl, arSubIsNativeArabic, externalSubTracks, detail?.originalLanguage, detail?.audioLabel, detail?.egyWatchType, paramOrigLang, paramAudioLabel, paramEwType]);

  const orderedPlaySources = useMemo(() => {
    if (playerSources.length === 0) return [];
    const picked = playerSources[selectedIndex];
    if (!picked) return playerSources;
    const rest = playerSources.filter((_, i) => i !== selectedIndex);
    const verifiedFirst = [...rest].sort((a, b) => Number(b.verified || false) - Number(a.verified || false));
    return [picked, ...verifiedFirst];
  }, [playerSources, selectedIndex]);

  const [sessionPlaySources, setSessionPlaySources] = useState<PlayerSource[]>([]);
  const handleRiftBack = useCallback(() => {
    const last = lastTimeRef.current;
    if (last > 3) setSavedResumeSec(Math.floor(last));
    setScreen("picker");
  }, []);
  const startPlaybackAt = useCallback(
    (index: number) => {
      const list = playerSources;
      const picked = list[index];
      // Internal routing only: if the tapped server is proven dead
      // (probe fetched its bytes and failed) and another server is
      // proven alive, the session starts with the alive one and the
      // tapped server stays next for failover. The visible list order
      // and membership never change.
      const ordered = picked ? orderSessionSources(list, index) : list;
      const pickedSrc = sources[sessionStartIndex(sources, index)];
      if (pickedSrc) {
        lastPlayedSourceRef.current = {
          site: String(pickedSrc.site || ""),
          tag: serverShortTag(pickedSrc, sessionStartIndex(sources, index)),
          quality: normalizeQualityBucket(pickedSrc),
        };
      }
      setSelectedIndex(index);
      setActivePlayerSrcIdx(0);
      lastTimeRef.current = 0;
      setSessionPlaySources(ordered);
      setScreen("player");
      void addToHistory({
        animeId: getWatchContentId("film", `${tmdbType}:${filmId}`),
        ep: currentEpNum,
        totalEps: tmdbType === "tv" ? episodes.length || undefined : 1,
        season: currentSeason,
        contentKind: "film",
        contentKey: `${tmdbType}:${filmId}`,
        catalogMediaType: tmdbType === "tv" ? "series" : "movie",
        episodeTitle: tmdbType === "tv" ? `الحلقة ${currentEpNum}` : "الفيلم الكامل",
        seasonLabel: `الموسم ${currentSeason}`,
        title: displayTitle,
        titleAr: displayTitle,
        english: titleSnapshot.titleEn || displayTitle,
        thumbnail: coverUrl,
        position: Math.floor(savedResumeSec || 0),
        updatedAt: Date.now(),
      }).catch(() => {});
      void toggleEpisodeWatched(filmId, currentSeason, currentEpNum, tmdbType, true)
        .then(setWatchedMap)
        .catch(() => {});
    },
    [playerSources, sources, filmId, currentSeason, currentEpNum, tmdbType, addToHistory, episodes.length, displayTitle, titleSnapshot.titleEn, coverUrl, savedResumeSec],
  );

  // Auto-next on the same server (settings-gated). The visible server list
  // order is never changed; this only picks which source starts playing.
  useEffect(() => {
    const pending = pendingAutoNextRef.current;
    if (!pending || screen !== "picker") return;
    if (pending.episode !== currentEpNum || pending.season !== currentSeason) return;
    const attemptKey = `${currentSeason}:${currentEpNum}`;
    if (autoNextAttemptedRef.current === attemptKey) return;
    if (!sources.length) return;
    const validIdx = sources
      .map((src, idx) => ({ src, idx }))
      .filter(({ src }) => !src.isEmbed && Boolean(resolveFilmPlayableUrl(src)));
    if (!validIdx.length) return;
    const sameServer = validIdx.find(
      ({ src, idx }) =>
        (pending.site && String(src.site || "") === pending.site) ||
        serverShortTag(src, idx) === pending.tag,
    );
    if (sameServer) {
      autoNextAttemptedRef.current = attemptKey;
      pendingAutoNextRef.current = null;
      startPlaybackAt(sameServer.idx);
      return;
    }
    if (scanning) return; // wait for the full list before falling back
    autoNextAttemptedRef.current = attemptKey;
    pendingAutoNextRef.current = null;
    void getPlaybackQualityPref().then((pref) => {
      const qualities = validIdx.map(({ src }) => normalizeQualityBucket(src));
      const pickedLocal = pickPreferredQualityIndex(qualities, pref);
      const target = pickedLocal >= 0 ? validIdx[pickedLocal] : validIdx[0];
      if (target) startPlaybackAt(target.idx);
    }).catch(() => {
      if (validIdx[0]) startPlaybackAt(validIdx[0].idx);
    });
  }, [sources, scanning, screen, currentEpNum, currentSeason, startPlaybackAt]);

  const handleProgress = useCallback(
    (posSec: number, durSec: number) => {
      analyticsRef.current?.markProgress(posSec);
      if (Number.isFinite(posSec) && posSec > 0) lastTimeRef.current = posSec;
      if (durSec <= 0) return;
      const key = buildFilmPlaybackKey(filmId, currentSeason, currentEpNum, tmdbType);
      void savePlaybackProgress({
        key,
        titleId: filmId,
        tmdbType,
        seasonNumber: currentSeason,
        episodeNumber: currentEpNum,
        positionSec: posSec,
        durationSec: durSec,
        updatedAt: Date.now(),
        titleSnapshot,
      });
      if (posSec / durSec >= 0.85 && !isCurrentWatched) {
        void toggleEpisodeWatched(filmId, currentSeason, currentEpNum, tmdbType, true).then(
          setWatchedMap,
        );
      }
    },
    [filmId, currentSeason, currentEpNum, tmdbType, titleSnapshot, isCurrentWatched],
  );

  const handleRiftError = useCallback(() => {
    // Mark the source that was actually playing (tracked via RiftPlayer
    // onSourceChange -> activePlayerSrcIdx), not the first ordered source:
    // the player may have failed over to a later source before erroring.
    const sessionList = sessionPlaySources.length > 0 ? sessionPlaySources : orderedPlaySources;
    const failedSrc = sessionList[activePlayerSrcIdx] || sessionList[0];
    if (failedSrc?.url) {
      setFailedUrls((prev) => ({ ...prev, [failedSrc.url]: true }));
    }
    const last = lastTimeRef.current;
    if (last > 3) setSavedResumeSec(Math.floor(last));
    setScreen("picker");
  }, [orderedPlaySources, sessionPlaySources, activePlayerSrcIdx]);

  const handleInternalDownloadSource = useCallback(
    async (src: FilmStreamSource, idx: number) => {
      if (isNovaVipDownloadSource(src)) return;
      const qk = normalizeQualityBucket(src);
      const siteTag = serverShortTag(src, idx);
      const stateKey = `${siteTag}:${qk}`;
      if (downloadStates[stateKey] === "downloading" || downloadStates[stateKey] === "done") return;

      const playUrl = resolveFilmPlayableUrl(src);
      if (!playUrl) return;

      setDownloadStates((prev) => ({ ...prev, [stateKey]: "downloading" }));
      try {
        const [token, downloadToken] = await Promise.all([getAuthToken(), getDownloadToken()]);
        const isHls =
          playUrl.includes("/api/anime/hls-proxy") ||
          playUrl.includes(".m3u8") ||
          playUrl.includes("master.txt");
        const siteLower = String(src.site || "").toLowerCase();
        const isHardsub = Boolean(src.hardsubbed) || siteLower.startsWith("egywatch_") || siteLower === "vidhls" || siteLower === "vidhls-alt";
        // Direct client-side download straight from CDN on the user's phone (0% VPS bandwidth!)
        const downloadUrl = playUrl;
        // Automatic fallback servers for the same title, same quality
        // bucket first, in the visible list's original order.
        const altCandidates = sources
          .filter((other) => other !== src && !other.isEmbed && !isNovaVipDownloadSource(other))
          .map((other) => ({ other, url: resolveFilmPlayableUrl(other), bucket: normalizeQualityBucket(other) }))
          .filter((x) => x.url && x.url !== downloadUrl);
        const alternatives = [
          ...altCandidates.filter((x) => x.bucket === qk),
          ...altCandidates.filter((x) => x.bucket !== qk),
        ].slice(0, 6).map((x) => ({
          url: x.url,
          headers: x.other.headers,
          hlsManifestUrl: x.url.includes(".m3u8") || x.url.includes("master.txt") ? x.url : undefined,
          mediaType: (x.other.kind === "hls" || x.url.includes(".m3u8") ? "hls" : "mp4") as "hls" | "mp4",
          site: x.other.site,
          quality: x.bucket,
        }));
        await startGlobalDownload({
          animeId: filmId,
          ep: currentEpNum,
          title: displayTitle,
          cover: coverUrl,
          site: siteTag,
          quality: qk,
          url: downloadUrl,
          authToken: token,
          downloadToken,
          headers: src.headers,
          subtitleUrl: isHardsub ? undefined : (src.subtitleUrl || arSubTrackUrl),
          englishSubtitleUrl: enSubTrackUrl,
          subtitleTracks: isHardsub ? [] : externalSubTracks,
          hlsManifestUrl: isHls ? playUrl : undefined,
          mediaType: src.kind === "hls" || isHls ? "hls" : "mp4",
          alternatives,
        });
      } catch {
        setDownloadStates((prev) => ({ ...prev, [stateKey]: "error" }));
      }
    },
    [downloadStates, filmId, currentEpNum, displayTitle, coverUrl, arSubTrackUrl, enSubTrackUrl, externalSubTracks, sources],
  );


  const handleAdmDownloadSource = useCallback(
    async (src: FilmStreamSource, idx: number) => {
      if (isNovaVipDownloadSource(src)) return;
      const playUrl = resolveFilmPlayableUrl(src);
      const resolved = await resolveStrictAdmUrlForClient({
        url: playUrl,
        directUrl: src.directUrl || playUrl,
        mediaType: src.kind || src.type,
        site: src.site,
        isEmbed: src.isEmbed,
        headers: src.headers,
      }).catch(() => null);
      if (!resolved?.eligible || !resolved.directUrl) {
        showAdmIneligibleAlert(
          resolved?.messageAr || "هذا السيرفر لا يقدّم ملف MP4 مباشراً صالحاً لـ ADM.",
          () => void handleInternalDownloadSource(src, idx),
        );
        return;
      }
      await launchAdmDownload({
        directUrl: resolved.directUrl,
        title: displayTitle,
        ep: tmdbType === "tv" ? currentEpNum : undefined,
        quality: normalizeQualityBucket(src),
        headers: src.headers,
        onFallbackInternal: () => void handleInternalDownloadSource(src, idx),
      });
    },
    [displayTitle, tmdbType, currentEpNum, handleInternalDownloadSource],
  );

  const handleDownloadSource = useCallback(
    async (src: FilmStreamSource, idx: number) => {
      if (isNovaVipDownloadSource(src)) return;
      if (!isAdmAvailableOnDevice({ platformOs: Platform.OS, tvMode })) {
        await handleInternalDownloadSource(src, idx);
        return;
      }
      const pref = await getDownloadMethodPref().catch(() => "ask" as const);
      if (pref === "internal") {
        await handleInternalDownloadSource(src, idx);
      } else if (pref === "adm") {
        await handleAdmDownloadSource(src, idx);
      } else {
        setDownloadMethodChoice({ src, idx });
      }
    },
    [tvMode, handleInternalDownloadSource, handleAdmDownloadSource],
  );

  // Group sources by quality bucket matching Anime NOVA watch.tsx
  const qualityGroups = useMemo(() => {
    const map: Record<"2160p" | "1080p" | "720p" | "480p" | "360p", Array<{ src: FilmStreamSource; index: number; tag: string }>> = {
      "2160p": [],
      "1080p": [],
      "720p": [],
      "480p": [],
      "360p": [],
    };
    sources.forEach((src, index) => {
      const q = normalizeQualityBucket(src);
      map[q].push({ src, index, tag: serverShortTag(src, index) });
    });
    return map;
  }, [sources]);

  // TV picker preferred focus: the remembered watch-picker row when it is
  // still present and not failed, otherwise the first available row in
  // displayed (quality-group) order, excluding failedUrls. Resolved to a
  // single row index so duplicate site+quality rows never both claim
  // hasTVPreferredFocus; the memory key itself stays index-free.
  const preferredPickerIndex = useMemo(() => {
    const orderedSlots = (["2160p", "1080p", "720p", "480p", "360p"] as const).flatMap(
      (qk) => qualityGroups[qk].map((slot) => ({ ...slot, qk })),
    );
    const isAvailable = (slot: (typeof orderedSlots)[number]) => {
      const playUrl = resolveFilmPlayableUrl(slot.src);
      return Boolean(playUrl) && !failedUrls[playUrl];
    };
    if (pickerFocusKey) {
      const remembered = orderedSlots.find(
        (slot) => isAvailable(slot) && pickerSlotKey(slot.src, slot.qk, slot.tag) === pickerFocusKey,
      );
      if (remembered) return remembered.index;
    }
    const firstAvailable = orderedSlots.find(isAvailable);
    return firstAvailable ? firstAvailable.index : -1;
  }, [qualityGroups, failedUrls, pickerFocusKey]);

  /* ══════════════ RIFT PLAYER (Original Glassy v5 Player) ══════════════ */
  const activePlayerSources = useMemo(() => {
    const baseList = sessionPlaySources.length > 0 ? sessionPlaySources : orderedPlaySources;
    return baseList.map((ps) => {
      if (ps.hardsubbed) return ps;
      const nextTracks = externalSubTracks.length > 0 ? externalSubTracks : ps.subtitleTracks;
      const existingOk =
        Boolean(ps.subtitleUrl) &&
        !/rezesubs\.com/i.test(ps.subtitleUrl || "") &&
        (ps.subtitleUrl || "").includes("/api/film/sub-vtt");
      const nextSubUrl = existingOk ? ps.subtitleUrl : (arSubTrackUrl || ps.subtitleUrl);
      return {
        ...ps,
        subtitleUrl: nextSubUrl,
        subtitleTracks: nextTracks,
        isArabic: nextSubUrl === arSubTrackUrl ? arSubIsNativeArabic : ps.isArabic,
      };
    });
  }, [sessionPlaySources, orderedPlaySources, arSubTrackUrl, arSubIsNativeArabic, externalSubTracks]);

  const playingDownloadMeta = useMemo(() => {
    if (screen !== "player") return null;
    const currentPs = activePlayerSources[activePlayerSrcIdx] || activePlayerSources[0];
    if (!currentPs?.url || currentPs.url.startsWith("file://")) return null;
    const matchIdx = sources.findIndex((s) => resolveFilmPlayableUrl(s) === currentPs.url);
    const srcIdxInList = matchIdx >= 0 ? matchIdx : selectedIndex;
    const src = sources[srcIdxInList];
    if (!src || isNovaVipDownloadSource(src)) return null;
    const qk = normalizeQualityBucket(src);
    const siteTag = serverShortTag(src, srcIdxInList);
    return {
      src,
      idx: srcIdxInList,
      stateKey: `${siteTag}:${qk}`,
      qualityLabel: `${qk} · ${siteTag}`,
    };
  }, [screen, activePlayerSources, activePlayerSrcIdx, sources, selectedIndex]);

  const handleDownloadCurrentPlaying = useCallback(() => {
    if (!playingDownloadMeta) return;
    void handleDownloadSource(playingDownloadMeta.src, playingDownloadMeta.idx);
  }, [playingDownloadMeta, handleDownloadSource]);

  if (screen === "player" && activePlayerSources.length > 0) {
    return (
      <>
      <RiftPlayer
        key={`film-${filmId}-s${currentSeason}-e${currentEpNum}-${selectedIndex}`}
        sources={activePlayerSources}
        initialSourceIndex={0}
        animePlayback={true}
        title={displayTitle}
        episode={currentEpNum}
        episodeTitle={
          tmdbType === "tv"
            ? `الموسم ${currentSeason} · الحلقة ${currentEpNum}`
            : "الفيلم الكامل"
        }
        initialPosition={savedResumeSec}
        totalEps={tmdbType === "tv" ? episodes.length : 1}
        onBack={handleRiftBack}
        onToggleOrientation={onToggleOrientation}
        onError={handleRiftError}
        onProgress={handleProgress}
        onNextEpisode={canGoNextEpisode ? handleNextEpisode : undefined}
        onPrevEpisode={canGoPrevEpisode ? handlePrevEpisode : undefined}
        onEpisodeSelect={tmdbType === "tv" ? handleEpisodeSelect : undefined}
        onSourceChange={setActivePlayerSrcIdx}
        onDownloadCurrent={playingDownloadMeta ? handleDownloadCurrentPlaying : undefined}
        downloadState={playingDownloadMeta ? (downloadStates[playingDownloadMeta.stateKey] || "idle") : "idle"}
        downloadProgress={playingDownloadMeta ? (downloadProgress[playingDownloadMeta.stateKey] ?? 0) : 0}
        downloadQualityLabel={playingDownloadMeta?.qualityLabel}
      />
      <DownloadMethodModal
        visible={Boolean(downloadMethodChoice)}
        serverLabel={downloadMethodChoice ? `السيرفر ${serverShortTag(downloadMethodChoice.src, downloadMethodChoice.idx)}` : undefined}
        qualityLabel={downloadMethodChoice ? normalizeQualityBucket(downloadMethodChoice.src) : undefined}
        onClose={() => setDownloadMethodChoice(null)}
        onChooseInternal={() => {
          const choice = downloadMethodChoice;
          setDownloadMethodChoice(null);
          if (choice) void handleInternalDownloadSource(choice.src, choice.idx);
        }}
        onChooseAdm={() => {
          const choice = downloadMethodChoice;
          setDownloadMethodChoice(null);
          if (choice) void handleAdmDownloadSource(choice.src, choice.idx);
        }}
      />
      </>
    );
  }

  /* ══════════════ SERVER & QUALITY PICKER (1:1 Match with Anime NOVA) ══════════════ */
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      {coverUrl ? (
        <SafePosterImage
          uri={coverUrl}
          style={[StyleSheet.absoluteFill, { opacity: 0.08 }]}
          blurRadius={Platform.OS === "ios" ? 28 : 10}
          resizeMode="cover"
        />
      ) : null}
      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: colors.background, opacity: 0.93 }]}
      />

      {/* ── Header ── */}
      <View style={[d.header, tvMode && d.tvHeader, { paddingTop: topPad + 4 }]}>
        <Pressable
          onPress={handleBack}
          focusable={tvMode}
          nativeFocusOnly
          testID="nova-tv-header-action"
          hasTVPreferredFocus={false}
          style={({ focused }) => [d.headerBack, tvMode && d.tvHeaderActionBtn, tvMode && tvFocusStyle(focused)]}
        >
          <Ionicons name="chevron-forward" size={tvMode ? 25 : 19} color={colors.textPrimary} />
        </Pressable>

        <View style={d.headerCenter}>
          <Text style={[d.headerTitle, tvMode && d.tvHeaderTitle]} numberOfLines={1}>
            {displayTitle}
          </Text>
          <Text style={[d.headerSub, tvMode && d.tvHeaderSub]} numberOfLines={1}>
            {tmdbType === "tv"
              ? `الموسم ${currentSeason} · الحلقة ${currentEpNum}`
              : `${titleSnapshot.durationOrSeasons || "فيلم كامل"} · ${titleSnapshot.qualityBadge || "1080p FHD"}`}
          </Text>
        </View>

        <View style={d.headerLeft}>
          <Pressable
            onPress={() =>
              router.push(
                `/comments?animeId=${filmId}&episode=${tmdbType === "tv" ? currentEpNum : ""}&title=${encodeURIComponent(displayTitle)}` as any,
              )
            }
            focusable={tvMode}
            nativeFocusOnly
            testID="nova-tv-header-action"
            hasTVPreferredFocus={false}
            accessibilityLabel="التعليقات"
            style={({ focused }) => [d.headerBack, tvMode && d.tvHeaderActionBtn, tvMode && tvFocusStyle(focused)]}
          >
            <Ionicons name="chatbubble-outline" size={tvMode ? 22 : 17} color={colors.textPrimary} />
          </Pressable>
          {tmdbType === "tv" && (
            <>
              <Pressable
                disabled={!canGoPrevEpisode}
                onPress={handlePrevEpisode}
                focusable={tvMode && canGoPrevEpisode}
                nativeFocusOnly
                testID="nova-tv-header-action"
                hasTVPreferredFocus={false}
                style={({ focused }) => [
                  d.epNavBtn,
                  tvMode && d.tvEpNavBtn,
                  !canGoPrevEpisode && { opacity: 0.22 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons name="chevron-forward" size={tvMode ? 22 : 12} color={colors.textSecondary} />
                <Text style={[d.epNavText, tvMode && d.tvEpNavText]}>السابقة</Text>
              </Pressable>

              <Pressable
                disabled={!canGoNextEpisode}
                onPress={handleNextEpisode}
                focusable={tvMode && canGoNextEpisode}
                nativeFocusOnly
                testID="nova-tv-header-action"
                hasTVPreferredFocus={false}
                style={({ focused }) => [
                  d.epNavBtn,
                  tvMode && d.tvEpNavBtn,
                  { borderColor: colors.accentBorder, backgroundColor: colors.accentSurface },
                  !canGoNextEpisode && { opacity: 0.22 },
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Text style={[d.epNavText, tvMode && d.tvEpNavText, { color: colors.accent }]}>التالية</Text>
                <Ionicons name="chevron-back" size={tvMode ? 22 : 12} color={colors.accent} />
              </Pressable>
            </>
          )}

          <Pressable
            onPress={() => setRefreshNonce((n) => n + 1)}
            focusable={tvMode}
            nativeFocusOnly
            testID="nova-tv-header-action"
            hasTVPreferredFocus={false}
            style={({ focused }) => [d.headerRefreshBtn, tvMode && d.tvHeaderActionBtn, tvMode && tvFocusStyle(focused)]}
          >
            <Ionicons name="refresh" size={tvMode ? 24 : 13} color={colors.accent} />
          </Pressable>
        </View>
      </View>

      <TvFocusGuideView autoFocus={false} style={d.tvFocusGuide}>
        <ScrollView
          focusable={false}
          showsVerticalScrollIndicator={false}
          removeClippedSubviews={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[d.scrollContent, tvMode && d.tvScrollContent]}
        >
          {/* ── Info Card ── */}
          <View style={[d.infoCard, tvMode && d.tvInfoCard]}>
            <View style={[d.infoPosterWrap, tvMode && d.tvInfoPosterWrap]}>
              <View style={[d.infoPosterGlow, tvMode && d.tvInfoPosterGlow]} />
              <SafePosterImage
                uri={coverUrl}
                style={[d.infoPoster, tvMode && d.tvInfoPoster]}
                resizeMode="cover"
              />
            </View>
            <View style={d.infoMeta}>
              <Text style={[d.infoTitle, tvMode && d.tvInfoTitle]} numberOfLines={2}>
                {displayTitle}
              </Text>
              {titleSnapshot.titleEn && titleSnapshot.titleEn !== displayTitle ? (
                <Text
                  style={{
                    fontSize: tvMode ? 14 : 11,
                    fontFamily: "Cairo_600SemiBold",
                    color: colors.textSecondary,
                    textAlign: "right",
                    marginTop: 1,
                  }}
                  numberOfLines={1}
                >
                  {titleSnapshot.titleEn}
                </Text>
              ) : null}
              <View style={d.infoEpRow}>
                <View style={[d.infoEpBadge, tvMode && d.tvInfoEpBadge]}>
                  <Ionicons name="play-circle" size={tvMode ? 22 : 12} color={colors.accent} />
                  <Text style={[d.infoEpText, tvMode && d.tvInfoEpText]}>
                    {tmdbType === "tv" ? `الحلقة ${currentEpNum}` : "الفيلم الكامل"}
                  </Text>
                </View>

                <Pressable
                  onPress={handleToggleWatched}
                  focusable={tvMode}
                  nativeFocusOnly
                  style={({ focused }) => [
                    d.infoEpBadge,
                    tvMode && d.tvInfoEpBadge,
                    isCurrentWatched
                      ? { backgroundColor: "rgba(16,185,129,0.16)", borderColor: "rgba(16,185,129,0.4)" }
                      : { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
                    tvMode && tvFocusStyle(focused),
                  ]}
                >
                  <Ionicons
                    name={isCurrentWatched ? "checkmark-circle" : "eye-outline"}
                    size={tvMode ? 20 : 12}
                    color={isCurrentWatched ? "#10B981" : colors.textSecondary}
                  />
                  <Text
                    style={[
                      d.infoEpText,
                      tvMode && d.tvInfoEpText,
                      { color: isCurrentWatched ? "#10B981" : colors.textSecondary },
                    ]}
                  >
                    {isCurrentWatched ? "تمت المشاهدة" : "تحديد كمشاهد"}
                  </Text>
                </Pressable>
              </View>
            </View>
          </View>

          {/* ── Scanning / Availability State ── */}
          {scanning && sources.length === 0 ? (
            <View style={d.availabilityState}>
              <View style={d.serverScanAnimation}>
                <SpinRing size={54} />
              </View>
              <Text style={d.availabilityTitle}>جاري فحص السيرفرات المتاحة</Text>
              <Text style={d.availabilitySub}>{statusMsg}</Text>
            </View>
          ) : null}

          {/* ── Empty State ── */}
          {!scanning && sources.length === 0 ? (
            <View style={d.empty}>
              <View style={d.emptyIcon}>
                <Ionicons name="alert-circle-outline" size={34} color={colors.destructive} />
              </View>
              <Text style={d.emptyTitle}>لا تتوفر سيرفرات نشطة حالياً</Text>
              <Text style={d.emptySub}>
                تعذّر العثور على سيرفر مباشر لهذا العمل في الوقت الحالي. أعد المحاولة بعد قليل.
              </Text>
              <Pressable
                onPress={() => setRefreshNonce((n) => n + 1)}
                focusable={tvMode}
                nativeFocusOnly
                hasTVPreferredFocus={tvMode}
                style={({ focused }) => [d.retryBtn, tvMode && tvFocusStyle(focused)]}
              >
                <Ionicons name="refresh" size={16} color={colors.accent} />
                <Text style={d.retryBtnText}>إعادة فحص السيرفرات</Text>
              </Pressable>
            </View>
          ) : null}

          {/* ── Quality Groups (1080P / 720P / 480P matching Anime NOVA) ── */}
          {(["2160p", "1080p", "720p", "480p", "360p"] as const).map((qk) => {
            const slots = qualityGroups[qk];
            if (!slots || slots.length === 0) return null;
            const dotColor =
              qk === "2160p" ? "#f472b6" : qk === "1080p" ? "#fbbf24" : qk === "720p" ? "#34d399" : "#94a3b8";

            return (
              <View key={qk} style={{ gap: 6, marginTop: 10 }}>
                {/* شريط الجودة */}
                <View
                  style={[
                    d.qPill,
                    tvMode && d.tvQPill,
                    { justifyContent: "flex-end", gap: 6, paddingHorizontal: 4 },
                  ]}
                >
                  <Text
                    style={[
                      d.qPillText,
                      tvMode && d.tvQPillText,
                      { color: dotColor, fontSize: 13, fontFamily: "Cairo_700Bold" },
                    ]}
                  >
                    {qk.replace("p", "P")}
                  </Text>
                  <View
                    style={[
                      d.qPillDot,
                      { width: 7, height: 7, borderRadius: 4, backgroundColor: dotColor },
                    ]}
                  />
                </View>

                {/* قائمة السيرفرات */}
                <View
                  style={[
                    d.srcSection,
                    {
                      backgroundColor: colors.card,
                      borderColor: colors.border,
                      borderWidth: 1,
                      borderRadius: 14,
                      padding: tvMode ? 6 : 0,
                      gap: tvMode ? 6 : 0,
                      overflow: tvMode ? "visible" : "hidden",
                    },
                  ]}
                >
                  {slots.map(({ src, index, tag }, idx) => {
                    const playUrl = resolveFilmPlayableUrl(src);
                    const isFailed = Boolean(playUrl && failedUrls[playUrl]);
                    const slotKey = pickerSlotKey(src, qk, tag);
                    const shouldPreferTvFocus = Boolean(
                      tvMode && index === preferredPickerIndex,
                    );

                    return (
                      <Pressable
                        key={`${slotKey}:${index}`}
                        testID={shouldPreferTvFocus ? "nova-tv-preferred-focus" : undefined}
                        onPress={() => startPlaybackAt(index)}
                        focusable={tvMode}
                        nativeFocusOnly
                        hasTVPreferredFocus={shouldPreferTvFocus}
                        onFocus={() => {
                          if (tvMode) rememberPickerFocus(slotKey);
                        }}
                        style={({ focused, pressed }) => [
                          d.webRow,
                          tvMode && d.tvWebRow,
                          !tvMode && idx < slots.length - 1 && d.webRowBorder,
                          {
                            minHeight: tvMode ? 64 : 52,
                            paddingHorizontal: tvMode ? 16 : 12,
                            paddingVertical: tvMode ? 12 : 10,
                            justifyContent: "space-between",
                            borderRadius: tvMode ? 12 : 0,
                            borderWidth: tvMode ? 2.5 : 0,
                            borderColor: "transparent",
                            backgroundColor: tvMode
                              ? focused
                                ? colors.accentSurface
                                : colors.surfaceElevated
                              : "transparent",
                          },
                          tvMode && tvFocusStyle(focused),
                          pressed && { opacity: 0.75 },
                        ]}
                      >
                        {/* Left: زر التشغيل الأخضر المباشر تشغيل ▶ */}
                        <View style={d.webRowActions}>
                          <View
                            style={[
                              d.playBtnGreen,
                              tvMode && d.tvPlayBtn,
                              {
                                backgroundColor: "#10b981",
                                borderRadius: 10,
                                paddingHorizontal: 14,
                                paddingVertical: 6,
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 4,
                              },
                            ]}
                          >
                            <Ionicons name="play" size={tvMode ? 18 : 11} color="#ffffff" />
                            <Text
                              style={[
                                d.playBtnGreenText,
                                tvMode && d.tvActionText,
                                {
                                  color: "#ffffff",
                                  fontSize: tvMode ? 14 : 12,
                                  fontFamily: "Cairo_700Bold",
                                },
                              ]}
                            >
                              تشغيل
                            </Text>
                          </View>
                        </View>

                        {/* Right: السيرفر XX مع شارة نوع الترجمة (مثل أنمي نوفا) */}
                        {(() => {
                          const siteL = String(src.site || "").toLowerCase();
                          const isDubRow =
                            paramAudioLabel === "مدبلج عربي" ||
                            detail?.audioLabel === "مدبلج عربي" ||
                            paramEwType === "anime" ||
                            detail?.egyWatchType === "anime";
                          const isNativeArRow =
                            paramOrigLang === "ar" ||
                            String(detail?.originalLanguage || "").toLowerCase() === "ar";
                          const isHardsubRow =
                            isDubRow ||
                            isNativeArRow ||
                            Boolean(src.hardsubbed) ||
                            siteL.startsWith("egywatch_") ||
                            siteL === "vidhls" ||
                            siteL === "vidhls-alt";
                          return (
                            <View
                              style={{
                                flex: 1,
                                flexDirection: "column",
                                alignItems: "flex-end",
                                justifyContent: "center",
                                gap: 4,
                              }}
                            >
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "flex-end",
                                  gap: 8,
                                }}
                              >
                                {src.recommended ? (
                                  <View
                                    style={{
                                      paddingHorizontal: 7,
                                      paddingVertical: 2,
                                      borderRadius: 6,
                                      backgroundColor: "rgba(16, 185, 129, 0.14)",
                                      borderWidth: 1,
                                      borderColor: "rgba(16, 185, 129, 0.35)",
                                    }}
                                  >
                                    <Text
                                      style={{
                                        color: "#10b981",
                                        fontSize: tvMode ? 12 : 10,
                                        fontFamily: "Cairo_700Bold",
                                      }}
                                    >
                                      موصى به
                                    </Text>
                                  </View>
                                ) : null}
                                <Text
                                  style={[
                                    d.webRowTag,
                                    tvMode && d.tvWebRowTag,
                                    {
                                      textAlign: "right",
                                      color: colors.textPrimary,
                                      fontSize: tvMode ? 15 : 13,
                                      fontFamily: "Cairo_700Bold",
                                    },
                                    isFailed && { color: colors.destructive },
                                  ]}
                                  numberOfLines={1}
                                >
                                  السيرفر {tag}
                                </Text>
                                <View
                                  style={[
                                    d.webRowDot,
                                    tvMode && d.tvWebRowDot,
                                    {
                                      width: 8,
                                      height: 8,
                                      borderRadius: 4,
                                      backgroundColor: isFailed ? colors.destructive : "#34d399",
                                    },
                                  ]}
                                />
                              </View>
                              <View
                                style={{
                                  paddingHorizontal: tvMode ? 10 : 8,
                                  paddingVertical: tvMode ? 2.5 : 2,
                                  borderRadius: 6,
                                  borderWidth: 1,
                                  backgroundColor: isHardsubRow
                                    ? "rgba(16, 185, 129, 0.13)"
                                    : "rgba(245, 158, 11, 0.11)",
                                  borderColor: isHardsubRow
                                    ? "rgba(16, 185, 129, 0.34)"
                                    : "rgba(245, 158, 11, 0.30)",
                                }}
                              >
                                <Text
                                  style={{
                                    fontFamily: "Cairo_700Bold",
                                    fontSize: tvMode ? 12 : 10,
                                    color: isHardsubRow ? "#10b981" : "#f59e0b",
                                    includeFontPadding: false,
                                  }}
                                >
                                  {isDubRow ? "مدبلج عربي" : isNativeArRow ? "صوت عربي أصلي" : isHardsubRow ? "ترجمة عربية مدمجة" : "ترجمة عربية خارجية"}
                                </Text>
                              </View>
                            </View>
                          );
                        })()}
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            );
          })}

          {/* ── Direct Download Servers Section (matching Anime NOVA downloadSection) ── */}
          {sources.length > 0 && (
            <View
              style={[
                d.downloadSection,
                {
                  backgroundColor: "#0b111d",
                  borderColor: "rgba(6, 182, 212, 0.22)",
                  borderWidth: 1,
                  borderRadius: 18,
                  padding: 14,
                  marginTop: 18,
                },
              ]}
            >
              <View
                style={[
                  d.downloadHeader,
                  {
                    flexDirection: "row-reverse",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  },
                ]}
              >
                <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: 10, flex: 1 }}>
                  <View
                    style={[
                      d.downloadHeaderIcon,
                      {
                        width: 38,
                        height: 38,
                        borderRadius: 12,
                        backgroundColor: "rgba(6, 182, 212, 0.14)",
                        borderColor: "rgba(6, 182, 212, 0.35)",
                      },
                    ]}
                  >
                    <Ionicons name="cloud-download-outline" size={20} color="#22d3ee" />
                  </View>
                  <View style={{ flex: 1, alignItems: "flex-end" }}>
                    <Text
                      style={[
                        d.downloadTitle,
                        { color: "#f8fafc", fontSize: 14, fontFamily: "Cairo_800ExtraBold" },
                      ]}
                    >
                      سيرفرات التحميل المباشر
                    </Text>
                    <Text
                      style={[
                        d.downloadSubtitle,
                        { color: "#94a3b8", fontSize: 10, fontFamily: "Cairo_600SemiBold" },
                      ]}
                    >
                      تحميل مباشر من جهازك بدون المرور بالخادم · يعمل بدون إنترنت
                    </Text>
                  </View>
                </View>

                <View
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 4,
                    borderRadius: 999,
                    backgroundColor: "rgba(6, 182, 212, 0.14)",
                    borderWidth: 1,
                    borderColor: "rgba(6, 182, 212, 0.3)",
                  }}
                >
                  <Text style={{ color: "#22d3ee", fontSize: 10, fontFamily: "Cairo_700Bold" }}>
                    {sources.length} سيرفر
                  </Text>
                </View>
              </View>

              <View
                style={[
                  d.downloadRows,
                  {
                    backgroundColor: "#070b12",
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: "rgba(255,255,255,0.07)",
                    marginTop: 6,
                  },
                ]}
              >
                {sources.filter((src) => !isNovaVipDownloadSource(src)).map((src, idx, arr) => {
                  const qk = normalizeQualityBucket(src);
                  const tag = serverShortTag(src, idx);
                  const stateKey = `${tag}:${qk}`;
                  const dlState = downloadStates[stateKey] || "idle";
                  const dlPct = Math.round((downloadProgress[stateKey] || 0) * 100);
                  const qColor =
                    qk === "1080p" ? "#fbbf24" : qk === "720p" ? "#34d399" : "#60a5fa";

                  return (
                    <View
                      key={`dl-${stateKey}-${idx}`}
                      style={[
                        d.downloadRow,
                        idx === arr.length - 1 && { borderBottomWidth: 0 },
                      ]}
                    >
                      {/* Left: Download button */}
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        {dlState === "idle" || dlState === "error" ? (
                          <Pressable
                            onPress={() => handleDownloadSource(src, idx)}
                            focusable={tvMode}
                            nativeFocusOnly
                            style={({ focused }) => [
                              d.downloadAction,
                              {
                                backgroundColor: "rgba(6, 182, 212, 0.18)",
                                borderColor: "rgba(6, 182, 212, 0.42)",
                              },
                              tvMode && tvFocusStyle(focused),
                            ]}
                          >
                            <Ionicons name="download-outline" size={14} color="#22d3ee" />
                            <Text style={[d.downloadActionText, { color: "#22d3ee" }]}>
                              {dlState === "error" ? "إعادة" : "تنزيل"}
                            </Text>
                          </Pressable>
                        ) : dlState === "downloading" ? (
                          <View style={d.dlPctBadge}>
                            <Text style={d.dlPctText}>{dlPct}%</Text>
                          </View>
                        ) : (
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              paddingHorizontal: 10,
                              paddingVertical: 6,
                              borderRadius: 10,
                              backgroundColor: "rgba(16, 185, 129, 0.16)",
                              borderWidth: 1,
                              borderColor: "rgba(52, 211, 153, 0.35)",
                            }}
                          >
                            <Ionicons name="checkmark-circle" size={15} color="#34d399" />
                            <Text style={{ color: "#34d399", fontSize: 11, fontFamily: "Cairo_700Bold" }}>
                              تم التنزيل
                            </Text>
                          </View>
                        )}
                      </View>

                      {/* Right: Server info + Quality badge */}
                      <View
                        style={{
                          flex: 1,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "flex-end",
                          gap: 9,
                        }}
                      >
                        <View
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 2,
                            borderRadius: 7,
                            backgroundColor: "rgba(255,255,255,0.05)",
                            borderWidth: 1,
                            borderColor: "rgba(255,255,255,0.12)",
                          }}
                        >
                          <Text style={{ color: qColor, fontSize: 10, fontFamily: "Cairo_800ExtraBold" }}>
                            {qk.replace("p", "P")}
                          </Text>
                        </View>
                        <View style={{ alignItems: "flex-end" }}>
                          <Text
                            style={{
                              color: "#f8fafc",
                              fontSize: 12.5,
                              fontFamily: "Cairo_700Bold",
                              textAlign: "right",
                            }}
                          >
                            السيرفر {tag}
                          </Text>
                        </View>
                        <View
                          style={{
                            width: 32,
                            height: 32,
                            borderRadius: 9,
                            alignItems: "center",
                            justifyContent: "center",
                            backgroundColor: "rgba(6, 182, 212, 0.14)",
                            borderWidth: 1,
                            borderColor: "rgba(6, 182, 212, 0.32)",
                          }}
                        >
                          <Text style={{ color: "#22d3ee", fontSize: 10, fontFamily: "Cairo_800ExtraBold" }}>
                            {tag}
                          </Text>
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>
            </View>
          )}
        </ScrollView>
      </TvFocusGuideView>
      <DownloadMethodModal
        visible={Boolean(downloadMethodChoice)}
        serverLabel={downloadMethodChoice ? `السيرفر ${serverShortTag(downloadMethodChoice.src, downloadMethodChoice.idx)}` : undefined}
        qualityLabel={downloadMethodChoice ? normalizeQualityBucket(downloadMethodChoice.src) : undefined}
        onClose={() => setDownloadMethodChoice(null)}
        onChooseInternal={() => {
          const choice = downloadMethodChoice;
          setDownloadMethodChoice(null);
          if (choice) void handleInternalDownloadSource(choice.src, choice.idx);
        }}
        onChooseAdm={() => {
          const choice = downloadMethodChoice;
          setDownloadMethodChoice(null);
          if (choice) void handleAdmDownloadSource(choice.src, choice.idx);
        }}
      />
    </View>
  );
}

function createWatchStyles(colors: ThemePalette) {
  return StyleSheet.create({
    tvFocusGuide: { flex: 1 },
    scrollContent: { padding: 14, paddingBottom: 60, gap: 14 },
    tvScrollContent: { paddingHorizontal: 28, paddingTop: 12, paddingBottom: 80, gap: 12 },
    header: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      paddingHorizontal: 12,
      paddingBottom: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      gap: 8,
    },
    tvHeader: { paddingHorizontal: 28, paddingBottom: 10, gap: 8 },
    headerLeft: { flexDirection: ROW_RTL, alignItems: "center", gap: 5 },
    headerCenter: { flex: 1, alignItems: "flex-end" },
    headerBack: {
      width: 36,
      height: 36,
      borderRadius: 12,
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    },
    headerTitle: {
      fontSize: 13,
      fontFamily: "Cairo_800ExtraBold",
      color: colors.textPrimary,
      textAlign: "right",
    },
    headerSub: {
      fontSize: 10,
      color: colors.textMuted,
      fontFamily: "Cairo_400Regular",
      textAlign: "right",
    },
    tvHeaderTitle: { fontSize: 19, lineHeight: 27 },
    tvHeaderSub: { fontSize: 13, lineHeight: 20 },
    headerRefreshBtn: {
      width: 32,
      height: 32,
      borderRadius: 10,
      backgroundColor: colors.accentSurface,
      borderWidth: 1,
      borderColor: colors.accentBorder,
      alignItems: "center",
      justifyContent: "center",
    },
    tvHeaderActionBtn: { width: 42, height: 42, borderRadius: 12 },
    epNavBtn: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 2,
      height: 32,
      borderRadius: 10,
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 8,
      justifyContent: "center",
    },
    tvEpNavBtn: { minWidth: 96, height: 44, borderRadius: 12, paddingHorizontal: 12, gap: 5 },
    epNavText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
    tvEpNavText: { fontSize: 13, lineHeight: 20 },
    infoCard: {
      flexDirection: ROW_RTL,
      alignItems: "flex-start",
      gap: 14,
      backgroundColor: colors.card,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 14,
    },
    tvInfoCard: { padding: 10, paddingHorizontal: 16, gap: 12, borderRadius: 14 },
    infoPosterWrap: { width: 72, height: 102, position: "relative", alignItems: "center", justifyContent: "center" },
    tvInfoPosterWrap: { width: 56, height: 80 },
    infoPosterGlow: {
      position: "absolute",
      width: 80,
      height: 110,
      borderRadius: 20,
      backgroundColor: colors.accentSurface,
    },
    tvInfoPosterGlow: { width: 54, height: 76, borderRadius: 10 },
    infoPoster: { width: 72, height: 102, borderRadius: 12, borderWidth: 1, borderColor: colors.accentBorder },
    tvInfoPoster: { width: 56, height: 80, borderRadius: 10, borderWidth: 1 },
    infoMeta: { flex: 1, gap: 6, paddingTop: 1, alignItems: "flex-end" },
    infoTitle: {
      fontSize: 15,
      fontFamily: "Cairo_800ExtraBold",
      color: colors.textPrimary,
      textAlign: "right",
      lineHeight: 22,
    },
    tvInfoTitle: { fontSize: 16, lineHeight: 22 },
    infoEpRow: { flexDirection: ROW_RTL, gap: 8, flexWrap: "wrap", marginTop: 4 },
    infoEpBadge: {
      flexDirection: ROW_RTL,
      alignItems: "center",
      gap: 5,
      backgroundColor: colors.accentSurface,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.accentBorder,
      paddingHorizontal: 10,
      paddingVertical: 5,
    },
    tvInfoEpBadge: { gap: 6, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7 },
    infoEpText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.accent },
    tvInfoEpText: { fontSize: 14, lineHeight: 21 },
    availabilityState: { alignItems: "center", justifyContent: "center", gap: 10, paddingVertical: 30 },
    serverScanAnimation: {
      width: 110,
      height: 110,
      borderRadius: 55,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.accentSurface,
      borderWidth: 1,
      borderColor: colors.accentBorder,
    },
    availabilityTitle: {
      fontSize: 15,
      fontFamily: "Cairo_800ExtraBold",
      color: colors.textPrimary,
      textAlign: "center",
    },
    availabilitySub: {
      fontSize: 12,
      lineHeight: 20,
      fontFamily: "Cairo_400Regular",
      color: colors.textSecondary,
      textAlign: "center",
      paddingHorizontal: 16,
    },
    srcSection: {
      backgroundColor: colors.card,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.border,
      overflow: "hidden",
    },
    empty: { alignItems: "center", justifyContent: "center", gap: 14, paddingVertical: 50 },
    emptyIcon: {
      width: 72,
      height: 72,
      borderRadius: 36,
      backgroundColor: colors.destructiveSurface,
      borderWidth: 1,
      borderColor: colors.destructiveBorder,
      alignItems: "center",
      justifyContent: "center",
    },
    emptyTitle: { fontSize: 15, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
    emptySub: {
      fontSize: 12,
      color: colors.textMuted,
      fontFamily: "Cairo_400Regular",
      textAlign: "center",
      lineHeight: 20,
      paddingHorizontal: 24,
    },
    retryBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      backgroundColor: colors.accentSurface,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.accentBorder,
      paddingHorizontal: 20,
      paddingVertical: 11,
    },
    retryBtnText: { fontSize: 13, fontFamily: "Cairo_700Bold", color: colors.accent },
    qPill: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 },
    qPillText: { fontSize: 12, fontFamily: "Cairo_800ExtraBold", letterSpacing: 0.5 },
    tvQPill: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 11 },
    tvQPillText: { fontSize: 15, lineHeight: 22 },
    qPillDot: { width: 6, height: 6, borderRadius: 3 },
    webRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 10, paddingVertical: 11, gap: 7 },
    tvWebRow: { minHeight: 82, paddingHorizontal: 16, paddingVertical: 14, gap: 12, borderRadius: 14 },
    tvWebRowTag: { fontSize: 16, lineHeight: 24 },
    tvWebRowDot: { width: 12, height: 12, borderRadius: 6 },
    webRowBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
    webRowActions: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
    webRowTag: {
      flex: 1,
      minWidth: 0,
      flexShrink: 1,
      fontFamily: "Cairo_800ExtraBold",
      letterSpacing: 0.2,
      fontSize: 10,
      lineHeight: 16,
      color: colors.textPrimary,
    },
    webRowDot: { width: 8, height: 8, borderRadius: 4 },
    tvPlayBtn: { minWidth: 132, minHeight: 46, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 12, gap: 6 },
    tvActionText: { fontSize: 15, lineHeight: 23 },
    playBtnGreen: {
      flexDirection: "row",
      alignItems: "center",
      gap: 3,
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: 9,
      backgroundColor: "rgba(16,185,129,0.88)",
      borderWidth: 1,
      borderColor: "rgba(52,211,153,0.35)",
    },
    playBtnGreenText: { fontSize: 11, fontFamily: "Cairo_800ExtraBold", color: "#fff" },
    downloadSection: {
      marginTop: 18,
      gap: 9,
      padding: 12,
      borderRadius: 18,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    downloadHeader: { flexDirection: "row", alignItems: "center", gap: 9 },
    downloadHeaderIcon: {
      width: 32,
      height: 32,
      borderRadius: 10,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.accentSurface,
      borderWidth: 1,
      borderColor: colors.accentBorder,
    },
    downloadTitle: { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.accent, textAlign: "right" },
    downloadSubtitle: { marginTop: 2, fontSize: 9, fontFamily: "Cairo_400Regular", color: colors.textMuted, textAlign: "right" },
    downloadRows: { borderRadius: 13, overflow: "hidden", backgroundColor: colors.surface },
    downloadRow: {
      minHeight: 52,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      paddingHorizontal: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    downloadAction: {
      minWidth: 78,
      height: 36,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 5,
      borderRadius: 10,
      backgroundColor: colors.primary,
      borderWidth: 1,
      borderColor: colors.accentBorder,
    },
    downloadActionText: { fontSize: 10, fontFamily: "Cairo_800ExtraBold", color: colors.primaryForeground },
    dlPctBadge: {
      minWidth: 40,
      height: 40,
      paddingHorizontal: 8,
      borderRadius: 12,
      backgroundColor: colors.accentSurface,
      borderWidth: 1,
      borderColor: colors.accentBorder,
      alignItems: "center",
      justifyContent: "center",
    },
    dlPctText: { fontSize: 11, fontFamily: "Cairo_800ExtraBold", color: colors.accent },
  });
}
