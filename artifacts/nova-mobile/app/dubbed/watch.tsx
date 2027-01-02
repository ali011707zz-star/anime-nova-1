import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  View, Text, ActivityIndicator, ScrollView, Alert, AppState,
  StyleSheet, Platform, Image, I18nManager, InteractionManager,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { RiftPlayer, PlayerSource } from "@/components/RiftPlayer";
import { HiddenResolverWebView, ResolvedStream } from "@/components/HiddenResolverWebView";
import {
  ClientExtractDescriptor,
  extractDirectStreamOnPhone,
  getDeliveryBadge,
  getDirectRequestHeaders,
  isDirectStreamActive,
  MOBILE_DIRECT_UA,
  resolveMediaFireDirectOnPhone,
  withDirectStreamParams,
} from "@/utils/directClientExtractor";
import { getBaseUrl } from "@/utils/api";
import { reconcileDownloadButtonStates } from "@/utils/downloadIntegrityLogic.mjs";
import { getAuthToken, getDownloadToken } from "@/utils/secureApi";
import { getWatchContentId, useApp } from "@/context/AppContext";
import { ensureWatchAccess } from "@/utils/adPolicy";
import { startMobileWatchAnalytics } from "@/utils/analytics";
import { RewardedAdPrompt } from "@/components/RewardedAdPrompt";
import { isTvDevice, tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { useColors } from "@/hooks/useColors";
import { ServerSkeletonList, SmoothServerGroup, SmoothServerRow, useSmoothServerListLayout } from "@/components/SmoothServerReveal";
import { createTimedServerCache } from "@/utils/serverSmoothLogic.mjs";

const dubbedSlotsCache = createTimedServerCache<any[]>(120_000, 24);
function parsedTargetProvider(target: DubbedEpRef, fallback?: string): string {
  const parsed = parseCarateenEpisodeUrl(target.url);
  return parsed?.provider || fallback || "";
}
import { useWatchPlayerOrientation } from "@/utils/watchOrientation";
import { createPlaybackTraceId, withPlaybackTrace } from "@/utils/playbackTrace";
import { parseWatchedSeasonNumber } from "@/utils/watchHistoryLogic.mjs";
import { markDubbedEpisodeWatched } from "@/utils/watchedStorage";
import { inferDubbedSourceFromKey, parseCarateenEpisodeUrl } from "@/utils/carateenEpisodeRef.mjs";
import {
  fetchLarozaDetailForDubbed,
  fetchLarozaServersForDubbed,
  resolveOneLarozaServerOnPhone,
} from "@/utils/larozaClient";
import type { LarozaClassifiedServer } from "@/utils/larozaLogic.mjs";
import { pickAutoNextDubbedSlot, resolveDubbedAdjacentEpisodes, sortDubbedEpisodesAscending } from "@/utils/nextEpisodeLogic.mjs";
import {
  cancelNextEpisodePrefetch,
  currentConnection,
  isMeteredConnection,
  nextEpisodePrefetcher,
  probeManifestOnly,
  shouldPrefetchNextEpisode,
} from "@/utils/nextEpisodePrefetchLogic.mjs";
import { getAutoNextSameServer, subscribeAutoNextSameServer } from "@/utils/autoNextSetting";
import { currentQualityCapHeight } from "@/utils/qualityPolicy";
import { reportPlaybackTelemetry } from "@/utils/playbackTelemetry";
import {
  orderFallbacksDowngradeFirst,
  parseQualityHeight,
} from "@/utils/qualityPolicyLogic.mjs";
import { extractMediaUrlFromHtml } from "@/utils/directStreamModeLogic.mjs";
import {
  buildDeterministicPlayerSource,
  buildVpsProxyUrl,
  isFixedVpsPlaybackSource,
  isOwnVpsProxyUrl,
  resolveDirectInternalMp4Download,
} from "@/utils/hybridStreamLogic.mjs";
import {
  ActiveDownload,
  formatFileSize,
  getActiveDownloadsSnapshot,
  getActiveSiteDownload,
  getDownloads,
  makeDownloadId,
  startGlobalDownload,
  subscribeActiveDownloads,
} from "@/utils/downloadManager";
import { formatDownloadErrorAr } from "@/utils/downloadProbeLogic.mjs";
import { DownloadMethodModal } from "@/components/DownloadMethodModal";
import { PosterZoomModal } from "@/components/PosterZoomModal";
import { copyTextToClipboard } from "@/utils/clipboard";
import {
  getDownloadMethodPref,
  isAdmAvailableOnDevice,
  isSiteStaticallyEligibleForAdm,
  launchAdmDownload,
  launchOneDmDownload,
  resolveUniversalAdmUrlForClient,
  resolveUniversalOneDmUrlForClient,
  showAdmIneligibleAlert,
  showOneDmErrorAlert,
} from "@/utils/admDownloader";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";
const ROW_LTR = I18nManager.isRTL ? "row-reverse" : "row";
const ALIGN_RIGHT = I18nManager.isRTL ? "flex-start" : "flex-end";

interface DubbedEpRef {
  number: number;
  title: string;
  url: string;
  seasonLabel: string;
  epId?: string;
  videoId?: string;
  watchUrl?: string;
}

type DubbedSlotState = "checking" | "available" | "fetching" | "failed";

type DubbedSlotQuality = "2160p" | "1080p" | "720p" | "480p" | "360p";
function normalizeSlotQuality(raw?: string): DubbedSlotQuality {
  const s = String(raw || "").toLowerCase();
  if (s.includes("2160") || s.includes("4k")) return "2160p";
  if (s.includes("1080") || s.includes("fhd")) return "1080p";
  if (s.includes("480")) return "480p";
  if (s.includes("360")) return "360p";
  return "720p";
}
interface DubbedServerSlot {
  key: string;
  site: string;
  shortName: string;
  badge?: string;
  label: string;
  quality: DubbedSlotQuality;
  mode: "api" | "direct";
  state: DubbedSlotState;
  serverId?: string;
  directUrl?: string;
  rawDirectUrl?: string;
  headers?: Record<string, string>;
  directType?: string;
}

/** Next slot to try after a failure: same server one tier lower first,
 *  then any lower tier, then the original order. Servers are never
 *  reordered beyond that downgrade preference. */
function pickDowngradeFirstSlot(
  slots: DubbedServerSlot[],
  failedKeys: Set<string>,
  current: DubbedServerSlot | undefined,
): DubbedServerSlot | undefined {
  const candidates = slots.filter((s) => s.state !== "failed" && !failedKeys.has(s.key));
  return orderFallbacksDowngradeFirst(candidates, {
    currentSite: current?.site || "",
    currentHeight: parseQualityHeight(current?.quality || ""),
    getSite: (item) => item.site,
    getHeight: (item) => parseQualityHeight(item.quality),
  })[0];
}

export default function DubbedWatchScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router  = useRouter();
  const { tv: tvMode } = useTvMetrics();
  const topPad  = Platform.OS === "web" ? 0 : insets.top;

  const {
    epUrl, series, title, ep, season, poster, totalEps: totalEpsParam,
    provider: providerParam, showId: showIdParam, episodeId: episodeIdParam, videoId: videoIdParam,
    watchUrl: watchUrlParam, slug: slugParam, isMovie: isMovieParam,
    autoPlayNext: autoPlayNextParam, autoSite: autoSiteParam, autoQuality: autoQualityParam, autoLabel: autoLabelParam,
    watchedBase: watchedBaseParam,
  } = useLocalSearchParams<{
    epUrl: string; series: string; title: string; ep: string; season: string;
    poster: string; at: string; totalEps?: string; provider?: string; showId?: string; episodeId?: string; videoId?: string;
    watchUrl?: string; slug?: string; isMovie?: string;
    autoPlayNext?: string; autoSite?: string; autoQuality?: string; autoLabel?: string;
    watchedBase?: string;
  }>();
  const watchedBase = Array.isArray(watchedBaseParam) ? watchedBaseParam[0] : watchedBaseParam;
  const parsedEpisodeRef = parseCarateenEpisodeUrl(epUrl);
  const inferredSeriesRef = inferDubbedSourceFromKey(series, epUrl);
  const requestedProvider = Array.isArray(providerParam) ? providerParam[0] : providerParam;
  const requestedShowId = Array.isArray(showIdParam) ? showIdParam[0] : showIdParam;
  const requestedSlug = Array.isArray(slugParam) ? slugParam[0] : slugParam;
  const requestedEpisodeId = Array.isArray(episodeIdParam) ? episodeIdParam[0] : episodeIdParam;
  const requestedVideoId = Array.isArray(videoIdParam) ? videoIdParam[0] : videoIdParam;
  const requestedWatchUrl = Array.isArray(watchUrlParam) ? watchUrlParam[0] : watchUrlParam;
  const requestedAutoPlayNext = (Array.isArray(autoPlayNextParam) ? autoPlayNextParam[0] : autoPlayNextParam) === "1";
  const requestedAutoSite = (Array.isArray(autoSiteParam) ? autoSiteParam[0] : autoSiteParam) || "";
  const requestedAutoQuality = (Array.isArray(autoQualityParam) ? autoQualityParam[0] : autoQualityParam) || "";
  const requestedAutoLabel = (Array.isArray(autoLabelParam) ? autoLabelParam[0] : autoLabelParam) || "";
  const isMovieEntry = (Array.isArray(isMovieParam) ? isMovieParam[0] : isMovieParam) === "1" || season === "الفيلم" || /\/movie-/i.test(epUrl || "");
  const provider =
    requestedProvider === "sp" || requestedProvider === "carateen" || requestedProvider === "sd2" || requestedProvider === "az" || requestedProvider === "laroza"
      ? requestedProvider
      : (epUrl?.startsWith("laroza://") || series?.startsWith("laroza:"))
        ? "laroza"
        : parsedEpisodeRef?.provider || inferredSeriesRef?.provider;
  const showId = requestedShowId || requestedSlug || parsedEpisodeRef?.showId || inferredSeriesRef?.showId || "";
  const episodeId = requestedEpisodeId || parsedEpisodeRef?.episodeId || inferredSeriesRef?.episodeId || "";
  const isAzSource = provider === "az";
  const isSd2Source = provider === "sd2";
  const isCarateenSource = provider === "sp" || provider === "carateen";
  const isLarozaSource = provider === "laroza";
  const playbackTraceId = useMemo(() => createPlaybackTraceId(), [epUrl, episodeId]);

  const { addToHistory, watchHistory } = useApp();
  const [screen, setScreen] = useState<"picker" | "player">("picker");
  const [serverSectionTab, setServerSectionTab] = useState<"watch" | "download">("watch");
  useEffect(() => {
    setServerSectionTab("watch");
  }, [epUrl, episodeIdParam, ep]);
  const [sources, setSources] = useState<PlayerSource[]>([]);
  const [selectedSlotKey, setSelectedSlotKey] = useState<string | null>(null);
  const slotsRef = useRef<DubbedServerSlot[]>([]);
  const selectedSlotKeyRef = useRef<string | null>(null);
  selectedSlotKeyRef.current = selectedSlotKey;
  const failedSlotKeysRef = useRef<Set<string>>(new Set());
  const lastAzErrorRef = useRef<string>("");
  const larozaBaseRef = useRef<string>("https://laroza.now");
  const larozaSrvMapRef = useRef<Map<string, LarozaClassifiedServer>>(new Map());
  const [slots, setSlots] = useState<DubbedServerSlot[]>([]);
  const hasReturnedFromPlayerRef = useRef(false);
  useEffect(() => {
    hasReturnedFromPlayerRef.current = false;
  }, [epUrl, episodeIdParam, ep]);
  useSmoothServerListLayout(slots.length, screen === "picker" && !tvMode && !hasReturnedFromPlayerRef.current);
  slotsRef.current = slots;
  const [checkingAvailability, setCheckingAvailability] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [resolvingClientExtract, setResolvingClientExtract] = useState<{
    slot: DubbedServerSlot;
    descriptor: ClientExtractDescriptor;
    fallbackType: "hls" | "progressive";
  } | null>(null);
  const [resumeTime, setResumeTime] = useState(0);
  const [episodeList, setEpisodeList] = useState<DubbedEpRef[]>([]);
  const [dlStates, setDlStates] = useState<Record<string, "idle" | "fetching" | "downloading" | "done" | "error">>({});
  const [posterZoomOpen, setPosterZoomOpen] = useState(false);
  const [copiedTitleToast, setCopiedTitleToast] = useState(false);
  const [pendingAdmSlot, setPendingAdmSlot] = useState<DubbedServerSlot | null>(null);
  const [dlProgress, setDlProgress] = useState<Record<string, number>>({});
  const autoNextEnabledRef = useRef(true);
  const lastPlayedSlotRef = useRef<{ site: string; quality: DubbedSlotQuality; label: string } | null>(null);
  const prefetchPrevPosRef = useRef(0);
  const autoNextTriggeredKeyRef = useRef<string>("");
  const [autoNextState, setAutoNextState] = useState<"idle" | "attempting" | "cancelled">("idle");

  useEffect(() => {
    void getAutoNextSameServer().then((enabled) => {
      autoNextEnabledRef.current = enabled;
    });
    return subscribeAutoNextSameServer((enabled) => {
      autoNextEnabledRef.current = enabled;
    });
  }, []);

  const mountedRef = useRef(true);
  const ctrlRef = useRef<AbortController | null>(null);
  const checkCtrlRef = useRef<AbortController | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoRetryCountRef = useRef(0);
  const lastTimeRef = useRef(0);
  const lastDurationRef = useRef(0);
  const savedOnExitRef = useRef(false);
  const preloadedMediaRef = useRef<{ url: string; proxyUrl?: string; contentType: "hls" | "progressive"; rawUrl?: string; serverId?: string; headers?: Record<string, string>; deliveryMode?: string; pendingClientExtract?: ClientExtractDescriptor } | null>(null);
  const preloadingPromiseRef = useRef<{
    serverId?: string;
    promise: Promise<{ url: string; proxyUrl?: string; contentType: "hls" | "progressive"; rawUrl: string; serverId?: string; headers?: Record<string, string>; deliveryMode?: string; pendingClientExtract?: ClientExtractDescriptor } | null>;
  } | null>(null);

  const onToggleOrientation = useWatchPlayerOrientation(screen === "player" && sources.length > 0, tvMode);

  const episodeNumber = Math.max(1, parseInt(ep || "1", 10) || 1);
  const totalEpsCount = Math.max(episodeList.length, parseInt(totalEpsParam || "0", 10) || 0);
  const contentKey = (isLarozaSource && showId) ? `laroza:${showId}` : (isAzSource && showId) ? `az:${showId}` : (isSd2Source && showId) ? `sd2:${showId}` : (isCarateenSource && provider && showId) ? `carateen:${provider}:${showId}` : (series || epUrl || "");
  const numericAnimeId = useMemo(() => getWatchContentId("dubbed", contentKey), [contentKey]);
  const posterUrl = (() => {
    if (!poster) return "";
    try { return decodeURIComponent(poster); } catch { return poster; }
  })();

  /* ── Load Series Episode List for Prev/Next Navigation & ID Resolution ── */
  useEffect(() => {
    let cancelled = false;
    const BASE = getBaseUrl();
    (async () => {
      try {
        if (isLarozaSource && showId) {
          const det = await fetchLarozaDetailForDubbed(showId);
          if (!cancelled && det.episodes.length > 0) {
            setEpisodeList(
              det.episodes.map((e) => ({
                number: e.number,
                title: e.pref || `الحلقة ${e.number}`,
                url: e.url,
                seasonLabel: det.isMovie ? "الفيلم" : "الحلقات",
                epId: e.epId,
              })),
            );
          }
          return;
        }
        if (isSd2Source && showId) {
          const r = await fetch(
            `${BASE}/api/dubbed/sd2/episodes?slug=${encodeURIComponent(showId)}&mediaType=${isMovieEntry ? "movie" : "series"}`,
          );
          if (!r.ok || cancelled) return;
          const d = await r.json();
          const flat: DubbedEpRef[] = [];
          const seasons = Array.isArray(d?.seasons) ? d.seasons : [];
          if (seasons.length > 0) {
            for (const s of seasons) {
              const sLabel = s.label || "الموسم 1";
              const seasonRows: DubbedEpRef[] = [];
              for (const item of s.episodes || []) {
                const epIdVal = String(item.epId ?? item.id ?? "").trim();
                const numVal = Number(item.number) || seasonRows.length + 1;
                seasonRows.push({
                  number: numVal,
                  title: item.title || `الحلقة ${numVal}`,
                  url: item.url || (epIdVal ? `carateen://sd2/${showId}/${epIdVal}` : ""),
                  seasonLabel: sLabel,
                  epId: epIdVal || undefined,
                  watchUrl: String(item.watchUrl || ""),
                });
              }
              flat.push(...sortDubbedEpisodesAscending(seasonRows));
            }
          } else if (Array.isArray(d?.episodes)) {
            for (let i = 0; i < d.episodes.length; i++) {
              const item = d.episodes[i];
              const epIdVal = String(item.epId ?? item.id ?? "").trim();
              const numVal = Number(item.number ?? item.episode_number ?? i + 1) || i + 1;
              flat.push({
                number: numVal,
                title: item.title || `الحلقة ${numVal}`,
                url: item.url || (epIdVal ? `carateen://sd2/${showId}/${epIdVal}` : ""),
                seasonLabel: season || "الموسم 1",
                epId: epIdVal || undefined,
                watchUrl: String(item.watchUrl || ""),
              });
            }
            flat.splice(0, flat.length, ...sortDubbedEpisodesAscending(flat));
          }
          if (!cancelled && flat.length > 0) setEpisodeList(flat);
        } else if (isCarateenSource && provider && showId) {
          const r = await fetch(
            `${BASE}/api/dubbed/carateen/episodes?provider=${encodeURIComponent(provider)}&showId=${encodeURIComponent(showId)}&id=${encodeURIComponent(showId)}`,
          );
          if (!r.ok || cancelled) return;
          const d = await r.json();
          const flat: DubbedEpRef[] = [];
          const seasons = Array.isArray(d?.seasons) ? d.seasons : [];
          if (seasons.length > 0) {
            for (const s of seasons) {
              const sLabel = s.label || "الموسم 1";
              const seasonRows: DubbedEpRef[] = [];
              for (const item of s.episodes || []) {
                const epIdVal = String(item.epId ?? item.id ?? "").trim();
                const numVal = Number(item.number) || seasonRows.length + 1;
                seasonRows.push({
                  number: numVal,
                  title: item.title || item.pref || `الحلقة ${numVal}`,
                  url: item.url || (epIdVal ? `carateen://${provider}/${showId}/${epIdVal}` : ""),
                  seasonLabel: sLabel,
                  epId: epIdVal || undefined,
                  videoId: item.video_id ? String(item.video_id) : undefined,
                });
              }
              flat.push(...sortDubbedEpisodesAscending(seasonRows));
            }
          } else if (Array.isArray(d?.episodes)) {
            for (let i = 0; i < d.episodes.length; i++) {
              const item = d.episodes[i];
              const epIdVal = String(item.epId ?? item.id ?? "").trim();
              const numVal = Number(item.number ?? item.episode_number ?? i + 1) || i + 1;
              flat.push({
                number: numVal,
                title: item.title || item.pref || `الحلقة ${numVal}`,
                url: item.url || (epIdVal ? `carateen://${provider}/${showId}/${epIdVal}` : ""),
                seasonLabel: "الموسم 1",
                epId: epIdVal || undefined,
                videoId: item.video_id ? String(item.video_id) : undefined,
              });
            }
            flat.splice(0, flat.length, ...sortDubbedEpisodesAscending(flat));
          }
          if (!cancelled && flat.length > 0) setEpisodeList(flat);
        } else if (isAzSource && showId) {
          const seasonNumMatch = String(season || "").match(/(\d+)/);
          const seasonParam = seasonNumMatch ? `&season=${encodeURIComponent(seasonNumMatch[1])}` : "";
          const r = await fetch(
            `${BASE}/api/dubbed/animezid/detail?slug=${encodeURIComponent(showId)}${seasonParam}`,
          );
          if (!r.ok || cancelled) return;
          const d = await r.json();
          const flat: DubbedEpRef[] = [];
          const seasonLbl = season || `الموسم ${d?.activeSeason || 1}`;
          for (const item of d?.episodes || []) {
            const vidVal = String(item.vid || "").trim();
            const numVal = Number(item.number) || flat.length + 1;
            flat.push({
              number: numVal,
              title: item.title || `الحلقة ${numVal}`,
              url: item.watchUrl || "",
              seasonLabel: seasonLbl,
              epId: vidVal || undefined,
              watchUrl: String(item.watchUrl || ""),
            });
          }
          const sortedSeasonEps = sortDubbedEpisodesAscending(flat);
          const seasonsArr = Array.isArray(d?.seasons) ? d.seasons : [];
          const activeSeasonNum = Number(d?.activeSeason || (seasonNumMatch ? seasonNumMatch[1] : 1)) || 1;
          const nextSeasonObj = seasonsArr.find((s: any) => Number(s?.seasonNumber) > activeSeasonNum);
          if (nextSeasonObj && !cancelled) {
            try {
              const nr = await fetch(
                `${BASE}/api/dubbed/animezid/detail?slug=${encodeURIComponent(showId)}&season=${encodeURIComponent(String(nextSeasonObj.seasonNumber))}`,
              );
              if (nr.ok && !cancelled) {
                const nd = await nr.json();
                const rawNextSeasonEps: DubbedEpRef[] = (nd?.episodes || []).map((item: any, idx: number) => ({
                    number: Number(item.number) || idx + 1,
                    title: item.title || `الحلقة ${Number(item.number) || idx + 1}`,
                    url: item.watchUrl || "",
                    seasonLabel: nextSeasonObj.label || `الموسم ${nextSeasonObj.seasonNumber}`,
                    epId: String(item.vid || "").trim() || undefined,
                    watchUrl: String(item.watchUrl || ""),
                  }));
                const nextSeasonEps = sortDubbedEpisodesAscending(rawNextSeasonEps) as DubbedEpRef[];
                if (nextSeasonEps.length > 0) sortedSeasonEps.push(nextSeasonEps[0]);
              }
            } catch {}
          }
          if (!cancelled && sortedSeasonEps.length > 0) setEpisodeList(sortedSeasonEps);
        } else if (!isAzSource && !isSd2Source && !isCarateenSource) {
          let targetSeries = series && series !== "https:%" && !series.endsWith(":%") ? series : "";
          const parseAtEpisodes = (d: any): DubbedEpRef[] => {
            const seasons = Array.isArray(d?.seasons) ? d.seasons : [];
            const flat: DubbedEpRef[] = [];
            if (seasons.length > 0) {
              for (const s of seasons) {
                const sLabel = s.label || "الموسم 1";
                const seasonRows: DubbedEpRef[] = [];
                for (const item of s.episodes || []) {
                  seasonRows.push({
                    number: Number(item.number) || seasonRows.length + 1,
                    title: item.title || `الحلقة ${item.number || seasonRows.length + 1}`,
                    url: item.url || "",
                    seasonLabel: sLabel,
                  });
                }
                flat.push(...sortDubbedEpisodesAscending(seasonRows));
              }
            } else if (Array.isArray(d?.episodes)) {
              for (const item of d.episodes) {
                flat.push({
                  number: Number(item.number) || flat.length + 1,
                  title: item.title || `الحلقة ${item.number || flat.length + 1}`,
                  url: item.url || "",
                  seasonLabel: season || "الحلقات",
                });
              }
              flat.sort((a, b) => a.number - b.number);
            }
            return flat;
          };
          let flat: DubbedEpRef[] = [];
          if (targetSeries) {
            const r = await fetch(`${BASE}/api/dubbed/episodes?series=${encodeURIComponent(targetSeries)}`);
            if (r.ok && !cancelled) {
              flat = parseAtEpisodes(await r.json());
            }
          }
          if (flat.length === 0 && title && !cancelled) {
            const sr = await fetch(`${BASE}/api/dubbed/search?q=${encodeURIComponent(title)}`);
            if (sr.ok && !cancelled) {
              const sd = await sr.json();
              const results = Array.isArray(sd?.results) ? sd.results : [];
              const matched = results.find((item: any) => item?.title === title) || results[0];
              const fallbackSeries = matched?.seasons?.[0]?.arabicToonsId || matched?.key || "";
              if (fallbackSeries) {
                const r2 = await fetch(`${BASE}/api/dubbed/episodes?series=${encodeURIComponent(fallbackSeries)}`);
                if (r2.ok && !cancelled) {
                  flat = parseAtEpisodes(await r2.json());
                }
              }
            }
          }
          if (!cancelled && flat.length > 0) setEpisodeList(flat);
        }
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [isLarozaSource, isAzSource, isSd2Source, isCarateenSource, isMovieEntry, provider, showId, series, season]);

  const {
    currentEpIndex,
    matchedEpRef,
    prevEpRef,
    nextEpRef,
    playerTotalEps,
  } = useMemo(
    () =>
      resolveDubbedAdjacentEpisodes(episodeList, {
        episodeId,
        watchUrl: requestedWatchUrl || "",
        epUrl,
        season,
        episodeNumber,
        totalEpsParam,
      }),
    [episodeList, episodeId, requestedWatchUrl, epUrl, season, episodeNumber, totalEpsParam],
  );

  const effectiveEpisodeId = episodeId || matchedEpRef?.epId || "";
  const effectiveVideoId = requestedVideoId || matchedEpRef?.videoId || "";
  const effectiveWatchUrl = requestedWatchUrl || matchedEpRef?.watchUrl || "";
  const effectiveEpUrl = epUrl || matchedEpRef?.url || "";

  useEffect(() => {
    if (screen !== "player") return;
    void markDubbedEpisodeWatched({
      provider,
      showId,
      series,
      title,
      seasonLabel: season,
      watchedBase,
      episodeNumber,
      episodeId: effectiveEpisodeId,
    });
  }, [screen, provider, showId, series, title, season, watchedBase, episodeNumber, effectiveEpisodeId]);

  const navigateToEpisode = useCallback((target: DubbedEpRef | null, auto = false) => {
    if (!target) return;
    const parsedTarget = parseCarateenEpisodeUrl(target.url);
    void markDubbedEpisodeWatched({
      provider,
      showId,
      series,
      title,
      seasonLabel: season,
      watchedBase,
      episodeNumber,
      episodeId: effectiveEpisodeId,
    });
    void markDubbedEpisodeWatched({
      provider: parsedTargetProvider(target, provider),
      showId: parsedTarget?.showId || showId,
      series,
      title,
      seasonLabel: target.seasonLabel || season,
      watchedBase,
      episodeNumber: target.number,
      episodeId: target.epId || parsedTarget?.episodeId,
    });
    if (!savedOnExitRef.current) {
      savedOnExitRef.current = true;
      void saveProgressRef.current?.(true);
    }
    ctrlRef.current?.abort();
    checkCtrlRef.current?.abort();
    setSources([]);
    setScreen("picker");
    lastTimeRef.current = 0;
    lastDurationRef.current = 0;
    setResumeTime(0);
    const autoSlot = auto && autoNextEnabledRef.current ? lastPlayedSlotRef.current : null;
    router.replace({
      pathname: "/dubbed/watch",
      params: {
        epUrl: target.url,
        series: series || "",
        title: title || "",
        ep: String(target.number),
        season: target.seasonLabel || season || "الموسم 1",
        poster: posterUrl,
        ...(watchedBase ? { watchedBase } : {}),
        totalEps: String(totalEpsCount || episodeList.length || ""),
        ...(auto && autoNextEnabledRef.current
          ? {
              autoPlayNext: "1",
              ...(autoSlot?.site ? { autoSite: autoSlot.site } : {}),
              ...(autoSlot?.quality ? { autoQuality: autoSlot.quality } : {}),
              ...(autoSlot?.label ? { autoLabel: autoSlot.label } : {}),
            }
          : {}),
        ...(isAzSource
          ? {
              provider: "az",
              showId: showId || "",
              episodeId: target.epId || "",
              watchUrl: target.watchUrl || "",
            }
          : isSd2Source || parsedTarget?.provider === "sd2"
          ? {
              provider: "sd2",
              showId: parsedTarget?.showId || showId || "",
              slug: parsedTarget?.showId || showId || "",
              episodeId: target.epId || parsedTarget?.episodeId || "",
              watchUrl: target.watchUrl || "",
              isMovie: isMovieEntry ? "1" : "0",
            }
          : isCarateenSource || parsedTarget
            ? {
                provider: parsedTarget?.provider || provider || "sp",
                showId: parsedTarget?.showId || showId || "",
                episodeId: target.epId || parsedTarget?.episodeId || "",
                ...(target.videoId ? { videoId: target.videoId } : {}),
              }
            : {}),
      },
    });
  }, [router, series, title, season, posterUrl, totalEpsCount, episodeList.length, isAzSource, isSd2Source, isCarateenSource, isMovieEntry, provider, showId, watchedBase, episodeNumber, effectiveEpisodeId]);

  /** استخراج رابط الفيديو من HTML — نفس patterns الباكند */
  function extractVideoFromHtml(html: string): string | null {
    const m1 = html.match(/(?:const\s+)?videoSrc\s*=\s*["']([^"']+(?:\.mp4|\.m3u8)[^"']*)["']/);
    if (m1) return m1[1].split('"')[0].split("'")[0];
    const m2 = html.match(/['"](https?:\/\/[^"']+\.mp4[^"']*)['"]/);
    if (m2) return m2[1];
    const m3 = html.match(/src=["']([^"']+\.m3u8[^"']*)["']/);
    if (m3) return m3[1];
    return null;
  }

  /** استخراج رابط تشغيل حلقة سبيستون / كراتين (يدعم /stream و /watch-src و video_id المباشر) */
  const resolveCarateenMedia = useCallback(async (
    signal: AbortSignal,
    mode: "api" | "direct" = "api",
    overrideEpisodeId?: string,
  ): Promise<{ url: string; proxyUrl?: string; contentType: "hls" | "progressive"; rawUrl: string; servers?: any[]; headers?: Record<string, string>; deliveryMode?: string } | null> => {
    const BASE = getBaseUrl();
    const prov = provider || "sp";
    let targetEpId = overrideEpisodeId || effectiveEpisodeId;
    let targetVideoId = effectiveVideoId;

    // If episodeId is still empty (e.g. episodes list hasn't finished loading), fetch it on-demand
    if (!targetEpId && showId) {
      try {
        const epRes = await fetch(
          `${BASE}/api/dubbed/carateen/episodes?provider=${encodeURIComponent(prov)}&showId=${encodeURIComponent(showId)}&id=${encodeURIComponent(showId)}`,
          { signal },
        );
        if (epRes.ok) {
          const epData = await epRes.json();
          const rawList: any[] = Array.isArray(epData?.episodes)
            ? epData.episodes
            : Array.isArray(epData?.seasons?.[0]?.episodes)
              ? epData.seasons[0].episodes
              : [];
          const found = rawList.find((item: any, idx: number) => Number(item?.number ?? idx + 1) === episodeNumber) || rawList[0];
          if (found) {
            targetEpId = String(found.epId ?? found.id ?? "").trim();
            if (found.video_id) targetVideoId = String(found.video_id).trim();
          }
        }
      } catch {}
    }

    // 1. Try /api/dubbed/carateen/stream (skip for Telegram IDs > 9e9 so watch-src runs immediately)
    const isTgNumericId = Number(targetEpId) > 9_000_000_000 || Number(showId) > 9_000_000_000;
    if (targetEpId && showId && !isTgNumericId) {
      try {
        const streamRes = await fetch(
          `${BASE}/api/dubbed/carateen/stream?provider=${encodeURIComponent(prov)}&showId=${encodeURIComponent(showId)}&episodeId=${encodeURIComponent(targetEpId)}`,
          { signal, cache: "no-store" },
        );
        if (streamRes.ok && (streamRes.headers.get("content-type") || "").includes("json")) {
          const d = await streamRes.json();
          const rawStreamUrl = typeof d?.streamUrl === "string" ? d.streamUrl.trim() : "";
          if (rawStreamUrl) {
            const isHls = /\.m3u8(?:[?#]|$)/i.test(rawStreamUrl) || rawStreamUrl.includes("/hls/");
            const absStreamUrl = rawStreamUrl.startsWith("/") ? `${BASE}${rawStreamUrl}` : rawStreamUrl;
            const isInternalApi = absStreamUrl.startsWith(`${BASE}/api/`);
            const mustUseVps = isFixedVpsPlaybackSource({
              url: absStreamUrl,
              provider: prov,
              contentType: isHls ? "hls" : "progressive",
              headers: { Referer: "https://carateen.tv/" },
            });
            if (isDirectStreamActive() && !isInternalApi && !mustUseVps) {
              return {
                url: absStreamUrl,
                contentType: isHls ? "hls" : "progressive",
                rawUrl: absStreamUrl,
                headers: {
                  Referer: "https://carateen.tv/",
                  Origin: "https://carateen.tv",
                  "User-Agent": MOBILE_DIRECT_UA,
                },
                deliveryMode: "direct",
              };
            }
            if (isInternalApi) {
              return {
                url: withPlaybackTrace(absStreamUrl, playbackTraceId, BASE),
                contentType: isHls ? "hls" : "progressive",
                rawUrl: absStreamUrl,
              };
            }
            const proxied = isHls
              ? `${BASE}/api/anime/hls-proxy?url=${encodeURIComponent(rawStreamUrl)}&ref=${encodeURIComponent("https://carateen.tv/")}`
              : `${BASE}/api/anime/video-proxy?url=${encodeURIComponent(rawStreamUrl)}&ref=${encodeURIComponent("https://carateen.tv/")}`;
            const chosenUrl = mode === "direct" ? rawStreamUrl : proxied;
            return {
              url: withPlaybackTrace(chosenUrl, playbackTraceId, BASE),
              contentType: isHls ? "hls" : "progressive",
              rawUrl: proxied,
            };
          }
        }
      } catch (e: any) {
        if (e?.name === "AbortError" || signal.aborted) return null;
      }
    }

    // 2. Try /api/dubbed/carateen/watch-src (if supported by backend)
    if (targetEpId && showId) {
      try {
        const watchRes = await fetch(
          withDirectStreamParams(`${BASE}/api/dubbed/carateen/watch-src?provider=${encodeURIComponent(prov)}&showId=${encodeURIComponent(showId)}&episodeId=${encodeURIComponent(targetEpId)}`),
          { signal, cache: "no-store", headers: { ...getDirectRequestHeaders(), "X-App-Token": (await getAuthToken().catch(() => null)) || "" } },
        );
        if (watchRes.ok && (watchRes.headers.get("content-type") || "").includes("json")) {
          const d = await watchRes.json();
          const proxyUrl = typeof d?.hlsUrl === "string" && d.hlsUrl
            ? (d.hlsUrl.startsWith("/") ? `${BASE}${d.hlsUrl}` : d.hlsUrl)
            : null;
          if (proxyUrl) {
            const cType = d.type === "hls" ? "hls" : "progressive";
            const mustUseVps = !isDirectStreamActive() || isFixedVpsPlaybackSource({
              url: proxyUrl,
              provider: prov,
              contentType: cType,
              headers: d.headers,
              deliveryMode: d.deliveryMode,
            });
            const finalUrl = mustUseVps
              ? withPlaybackTrace(
                  isOwnVpsProxyUrl(proxyUrl)
                    ? proxyUrl
                    : buildVpsProxyUrl({ url: proxyUrl, referer: d.headers?.Referer || "https://carateen.tv/", baseUrl: BASE, contentType: cType }),
                  playbackTraceId,
                  BASE,
                )
              : proxyUrl;
            return {
              url: finalUrl,
              contentType: cType,
              rawUrl: finalUrl,
              headers: mustUseVps ? undefined : d.headers,
              deliveryMode: mustUseVps ? (d.deliveryMode || "vps-proxy") : d.deliveryMode,
              servers: Array.isArray(d?.servers) ? d.servers : undefined,
            };
          }
        }
      } catch (e: any) {
        if (e?.name === "AbortError" || signal.aborted) return null;
      }
    }

    // 3. Carateen / SP HLS requires Referer — route straight via VPS proxy
    if (targetVideoId) {
      const directHls = `https://pegasus.5387692.xyz/api/${prov === "sp" ? "sp" : "ct"}/hls/${encodeURIComponent(targetVideoId)}/playlist.m3u8`;
      const proxiedHls = `${BASE}/api/anime/hls-proxy?url=${encodeURIComponent(directHls)}&ref=${encodeURIComponent("https://carateen.tv/")}`;
      return {
        url: withPlaybackTrace(proxiedHls, playbackTraceId, BASE),
        contentType: "hls",
        rawUrl: proxiedHls,
        deliveryMode: "vps-proxy",
      };
    }

    return null;
  }, [effectiveEpisodeId, effectiveVideoId, episodeNumber, playbackTraceId, provider, showId]);

  const ensureSd2WatchUrl = useCallback(async (signal: AbortSignal): Promise<string> => {
    if (effectiveWatchUrl) return effectiveWatchUrl;
    if (!showId) return "";
    const BASE = getBaseUrl();
    try {
      const epRes = await fetch(
        `${BASE}/api/dubbed/sd2/episodes?slug=${encodeURIComponent(showId)}&mediaType=${isMovieEntry ? "movie" : "series"}`,
        { signal },
      );
      if (!epRes.ok) return "";
      const epData = await epRes.json();
      const flat: any[] = [];
      for (const s of epData?.seasons || []) {
        for (const item of s?.episodes || []) flat.push(item);
      }
      const match =
        (effectiveEpisodeId ? flat.find((it) => String(it?.epId || "") === effectiveEpisodeId) : null) ||
        flat.find((it) => Number(it?.number) === episodeNumber) ||
        flat[0];
      return String(match?.watchUrl || "");
    } catch {
      return "";
    }
  }, [effectiveEpisodeId, effectiveWatchUrl, episodeNumber, isMovieEntry, showId]);

  const resolveSd2Media = useCallback(async (
    signal: AbortSignal,
    serverId?: string,
    preferMp4 = false,
  ): Promise<{ url: string; contentType: "hls" | "progressive"; rawUrl: string; serverId?: string; headers?: Record<string, string>; deliveryMode?: string; pendingClientExtract?: ClientExtractDescriptor } | null> => {
    const BASE = getBaseUrl();
    const wUrl = await ensureSd2WatchUrl(signal);
    if (!wUrl || signal.aborted) return null;
    try {
      const params = new URLSearchParams({ watchUrl: wUrl });
      if (serverId) params.set("serverId", serverId);
      if (preferMp4) params.set("preferMp4", "1");
      withDirectStreamParams(params);
      const res = await fetch(`${BASE}/api/dubbed/sd2/watch-src?${params}`, { signal, cache: "no-store", headers: { "X-App-Token": (await getAuthToken().catch(() => null)) || "" } });
      if (signal.aborted || !res.ok) return null;
      const d = await res.json();
      if (isDirectStreamActive() && d?.clientExtract?.embedUrl) {
        const descriptor: ClientExtractDescriptor = {
          ...d.clientExtract,
          referer: d.clientExtract.referer || d.headers?.Referer || "",
        };
        const extracted = await extractDirectStreamOnPhone(descriptor, signal);
        if (extracted?.url) {
          return {
            url: extracted.url,
            contentType: extracted.type === "hls" ? "hls" : "progressive",
            rawUrl: extracted.url,
            headers: extracted.headers,
            deliveryMode: "client-extract",
            serverId: d.serverId || serverId || undefined,
          };
        }
        return {
          url: "",
          contentType: d.type === "hls" ? "hls" : "progressive",
          rawUrl: descriptor.embedUrl,
          pendingClientExtract: descriptor,
          deliveryMode: "client-extract",
          serverId: d.serverId ? String(d.serverId) : serverId,
        };
      }
      const proxyUrl = typeof d?.hlsUrl === "string" && d.hlsUrl
        ? (d.hlsUrl.startsWith("/") ? `${BASE}${d.hlsUrl}` : d.hlsUrl)
        : null;
      if (!proxyUrl) return null;
      if (isDirectStreamActive() && (proxyUrl.includes("/api/aw-dubbed/mf-stream") || /https?:\/\/(?:www\.)?mediafire\.com\/(?:file|view|download)\//i.test(proxyUrl))) {
        const mfDirect = await resolveMediaFireDirectOnPhone(proxyUrl, BASE, signal);
        if (mfDirect?.url) {
          return {
            url: mfDirect.url,
            headers: mfDirect.headers,
            deliveryMode: "client-extract",
            contentType: "progressive",
            rawUrl: mfDirect.url,
            serverId: d.serverId ? String(d.serverId) : serverId,
          };
        }
      }
      const cType = d.type === "hls" ? "hls" : "progressive";
      const mustUseVps = !isDirectStreamActive() || isFixedVpsPlaybackSource({
        url: proxyUrl,
        provider: "sd2",
        contentType: cType,
        headers: d.headers,
        deliveryMode: d.deliveryMode,
      });
      const finalUrl = mustUseVps
        ? withPlaybackTrace(
            isOwnVpsProxyUrl(proxyUrl)
              ? proxyUrl
              : buildVpsProxyUrl({ url: proxyUrl, referer: d.headers?.Referer || "", baseUrl: BASE, contentType: cType, deliveryMode: d.deliveryMode }),
            playbackTraceId,
            BASE,
          )
        : proxyUrl;
      return {
        url: finalUrl,
        headers: mustUseVps ? undefined : d.headers,
        deliveryMode: mustUseVps ? (d.deliveryMode || "vps-proxy") : d.deliveryMode,
        contentType: cType,
        rawUrl: finalUrl,
        serverId: d.serverId ? String(d.serverId) : serverId,
      };
    } catch {
      return null;
    }
  }, [ensureSd2WatchUrl, playbackTraceId]);

  const ensureAzEpisodeId = useCallback(async (signal: AbortSignal): Promise<string> => {
    if (effectiveEpisodeId) return effectiveEpisodeId;
    if (!showId || signal.aborted) return "";
    const BASE = getBaseUrl();
    try {
      const seasonNumMatch = String(season || "").match(/(\d+)/);
      const seasonParam = seasonNumMatch ? `&season=${encodeURIComponent(seasonNumMatch[1])}` : "";
      const res = await fetch(
        `${BASE}/api/dubbed/animezid/detail?slug=${encodeURIComponent(showId)}${seasonParam}`,
        { signal },
      );
      if (!res.ok || signal.aborted) return "";
      const d = await res.json();
      const list = Array.isArray(d?.episodes) ? d.episodes : [];
      const found = list.find((item: any, idx: number) => Number(item?.number ?? idx + 1) === episodeNumber) || list[0];
      return String(found?.vid || "").trim();
    } catch {
      return "";
    }
  }, [effectiveEpisodeId, episodeNumber, season, showId]);

  const resolveAzMedia = useCallback(async (
    signal: AbortSignal,
    serverId?: string,
  ): Promise<{ url: string; contentType: "hls" | "progressive"; rawUrl: string; serverId?: string; headers?: Record<string, string>; deliveryMode?: string; pendingClientExtract?: ClientExtractDescriptor } | null> => {
    const BASE = getBaseUrl();
    const vid = await ensureAzEpisodeId(signal);
    if (!vid || signal.aborted) return null;
    try {
      const params = new URLSearchParams({ vid });
      if (serverId) params.set("sourceId", serverId);
      withDirectStreamParams(params);
      /* تحضير الحلقة التالية: نفس السيرفر جُلب في آخر 90 ثانية؛
         إعادة تحقق المانيفست قبل استعمال الرابط الموقّع. */
      let d: any = null;
      let resOk = false;
      const prefetched = await nextEpisodePrefetcher.take<any>(
        `dubbed-az:${vid}:${serverId || ""}`, { waitMs: 8_000 });
      if (prefetched?.value) {
        const probeUrl = typeof prefetched.value.hlsUrl === "string"
          ? (prefetched.value.hlsUrl.startsWith("/") ? `${BASE}${prefetched.value.hlsUrl}` : prefetched.value.hlsUrl)
          : "";
        const check = probeUrl
          ? await probeManifestOnly(probeUrl, { signal, timeoutMs: 2_500 })
          : { ok: false };
        if (check.ok) { d = prefetched.value; resOk = true; }
      }
      if (!d) {
        const res = await fetch(`${BASE}/api/dubbed/animezid/watch-src?${params}`, { signal, cache: "no-store", headers: { "X-App-Token": (await getAuthToken().catch(() => null)) || "" } });
        if (signal.aborted) return null;
        d = await res.json().catch(() => null);
        resOk = res.ok;
      }
      if (!resOk) {
        if (d?.code === "animezid_app_exclusive") {
          lastAzErrorRef.current = "هذه الحلقة متاحة حالياً على تطبيق المصدر فقط، ولا توجد لها سيرفرات مشاهدة على الويب بعد.";
        } else if (d?.code === "animezid_premiere" && d?.releaseAt) {
          const when = new Date(d.releaseAt).toLocaleString("ar-EG", {
            timeZone: "Asia/Riyadh", day: "numeric", month: "long", hour: "numeric", minute: "2-digit",
          });
          lastAzErrorRef.current = `هذه الحلقة لم تُتح للمشاهدة بعد من المصدر. تُفتح المشاهدة ${when} بتوقيت الرياض.`;
        } else if (typeof d?.error === "string" && /[\u0600-\u06FF]/.test(d.error)) {
          lastAzErrorRef.current = d.error;
        }
        return null;
      }
      lastAzErrorRef.current = "";
      if (isDirectStreamActive() && d?.clientExtract?.embedUrl) {
        const descriptor: ClientExtractDescriptor = {
          ...d.clientExtract,
          referer: d.clientExtract.referer || d.headers?.Referer || "",
        };
        const extracted = await extractDirectStreamOnPhone(descriptor, signal);
        if (extracted?.url) {
          return {
            url: extracted.url,
            contentType: extracted.type === "hls" ? "hls" : "progressive",
            rawUrl: extracted.url,
            headers: extracted.headers,
            deliveryMode: "client-extract",
            serverId: serverId || undefined,
          };
        }
        return {
          url: "",
          contentType: d.type === "hls" ? "hls" : "progressive",
          rawUrl: descriptor.embedUrl,
          pendingClientExtract: descriptor,
          deliveryMode: "client-extract",
          serverId: serverId || undefined,
        };
      }
      const proxyUrl = typeof d?.hlsUrl === "string" && d.hlsUrl
        ? (d.hlsUrl.startsWith("/") ? `${BASE}${d.hlsUrl}` : d.hlsUrl)
        : null;
      if (!proxyUrl) return null;
      if (isDirectStreamActive() && (proxyUrl.includes("/api/aw-dubbed/mf-stream") || /https?:\/\/(?:www\.)?mediafire\.com\/(?:file|view|download)\//i.test(proxyUrl))) {
        const mfDirect = await resolveMediaFireDirectOnPhone(proxyUrl, BASE, signal);
        if (mfDirect?.url) {
          return {
            url: mfDirect.url,
            headers: mfDirect.headers,
            deliveryMode: "client-extract",
            contentType: "progressive",
            rawUrl: mfDirect.url,
            serverId: serverId || undefined,
          };
        }
      }
      const cType = d.type === "hls" ? "hls" : "progressive";
      const mustUseVps = !isDirectStreamActive() || isFixedVpsPlaybackSource({
        url: proxyUrl,
        provider: "az",
        contentType: cType,
        headers: d.headers,
        deliveryMode: d.deliveryMode,
      });
      const finalUrl = mustUseVps
        ? withPlaybackTrace(
            isOwnVpsProxyUrl(proxyUrl)
              ? proxyUrl
              : buildVpsProxyUrl({ url: proxyUrl, referer: d.headers?.Referer || "", baseUrl: BASE, contentType: cType, deliveryMode: d.deliveryMode }),
            playbackTraceId,
            BASE,
          )
        : proxyUrl;
      return {
        url: finalUrl,
        headers: mustUseVps ? undefined : d.headers,
        deliveryMode: mustUseVps ? (d.deliveryMode || "vps-proxy") : d.deliveryMode,
        contentType: cType,
        rawUrl: finalUrl,
        serverId: serverId || undefined,
      };
    } catch {
      return null;
    }
  }, [ensureAzEpisodeId, playbackTraceId]);

  /* ── Stage 1: Availability Query (مرحلة الاستعلام) ── */
  const dubbedCacheKey = `${isLarozaSource ? "lz" : isAzSource ? "az" : isCarateenSource ? "car" : "at"}|${showId}|${effectiveEpisodeId}|${effectiveEpUrl}|${episodeNumber}`;
  useEffect(() => {
    if (slots.length > 0 && slots.every((s) => s.state !== "checking")) {
      dubbedSlotsCache.set(dubbedCacheKey, slots);
    }
  }, [slots, dubbedCacheKey]);

  const runAvailabilityQuery = useCallback(async () => {
    const cachedSlots = dubbedSlotsCache.get(dubbedCacheKey);
    if (Array.isArray(cachedSlots) && cachedSlots.length > 0) {
      setSlots(cachedSlots.map((s) => ({ ...s, state: "available" })));
      setCheckingAvailability(false);
    }
    checkCtrlRef.current?.abort();
    const ctrl = new AbortController();
    checkCtrlRef.current = ctrl;
    preloadedMediaRef.current = null;
    preloadingPromiseRef.current = null;
    setError(null);
    setCheckingAvailability(true);

    const BASE = getBaseUrl();
    if (isLarozaSource) {
      const targetVid = (effectiveEpisodeId || showId || "").trim();
      if (!targetVid) {
        setError("تعذر تحديد معرف الحلقة");
        setCheckingAvailability(false);
        return;
      }
      try {
        const res = await fetchLarozaServersForDubbed(targetVid, ctrl.signal);
        if (ctrl.signal.aborted || !mountedRef.current) return;
        larozaBaseRef.current = res.base || "https://laroza.now";
        larozaSrvMapRef.current.clear();
        const mapped: DubbedServerSlot[] = res.servers.map((srv, idx) => {
          larozaSrvMapRef.current.set(srv.embedUrl, srv);
          const badge = srv.mode === "packer_hls" ? "HLS" : srv.mode === "direct_mp4" || srv.mode === "mixdrop_mp4" ? "MP4" : srv.code;
          return {
            key: `LZ_${srv.code}_${idx}`,
            site: srv.site,
            shortName: srv.code,
            badge,
            label: srv.label,
            quality: srv.mode === "vk" ? "720p" : "1080p",
            mode: "direct",
            state: "available",
            serverId: srv.embedUrl,
          };
        });
        setSlots(mapped);
        if (mapped.length === 0) {
          setError("لا توجد سيرفرات متاحة لهذا العمل حالياً");
        }
      } catch {
        if (!ctrl.signal.aborted && mountedRef.current) {
          setError("تعذر الاتصال بالسيرفرات — أعد المحاولة");
        }
      } finally {
        if (mountedRef.current && !ctrl.signal.aborted) {
          setCheckingAvailability(false);
        }
      }
      return;
    }
    if (isAzSource) {
      const defaultAzSlots: DubbedServerSlot[] = [
        {
          key: "AZ_AUTO",
          site: "dubbed_az_auto",
          shortName: "تلقائي",
          label: "تشغيل تلقائي",
          quality: "720p",
          mode: "api",
          state: "checking",
        },
      ];
      setSlots(defaultAzSlots);
      setCheckingAvailability(false);
      try {
        const resolvedVid = await ensureAzEpisodeId(ctrl.signal);
        if (resolvedVid && !ctrl.signal.aborted) {
          const srvRes = await fetch(`${BASE}/api/dubbed/animezid/servers?vid=${encodeURIComponent(resolvedVid)}`, { signal: ctrl.signal });
          if (srvRes.status === 423 && !ctrl.signal.aborted && mountedRef.current) {
            const srvErr = await srvRes.json().catch(() => null);
            if (srvErr?.code === "animezid_app_exclusive") {
              // App-only at the source: no web servers exist, so the honest
              // auto slot must disappear instead of failing when tapped.
              lastAzErrorRef.current = "هذه الحلقة متاحة حالياً على تطبيق المصدر فقط، ولا توجد لها سيرفرات مشاهدة على الويب بعد.";
              setSlots([]);
              setError(lastAzErrorRef.current);
              setCheckingAvailability(false);
              return;
            }
            const when = srvErr?.releaseAt
              ? new Date(srvErr.releaseAt).toLocaleString("ar-EG", {
                  timeZone: "Asia/Riyadh", day: "numeric", month: "long", hour: "numeric", minute: "2-digit",
                })
              : "";
            lastAzErrorRef.current = when
              ? `هذه الحلقة لم تُتح للمشاهدة بعد من المصدر. تُفتح المشاهدة ${when} بتوقيت الرياض.`
              : "هذه الحلقة لم تُتح للمشاهدة بعد من المصدر.";
            setSlots([]);
            setError(lastAzErrorRef.current);
            setCheckingAvailability(false);
            return;
          }
          if (srvRes.ok && !ctrl.signal.aborted && mountedRef.current) {
            const srvJson = await srvRes.json();
            const list: any[] = Array.isArray(srvJson?.watchSources) ? srvJson.watchSources : [];
            // Show every real server the source returns, in its order.
            // Filtering to supportsNative hid real servers (e.g. Bleach
            // DoodStream/StreamWish) and left only server 1 on screen;
            // a server that fails extraction falls back automatically.
            const shown = list.slice(0, 8);
            if (shown.length > 0) {
              const dynamicSlots: DubbedServerSlot[] = shown.map((srv, idx) => {
                const numName = String(idx + 1);
                const isNovaVip = /NOVA/i.test(String(srv.provider || srv.label || ""));
                return {
                  key: `AZ_${srv.id}_${idx}`,
                  site: isNovaVip ? "nova_vip" : `dubbed_az_${numName}`,
                  shortName: isNovaVip ? "NOVA VIP" : numName,
                  badge: isNovaVip ? "VIP" : numName,
                  label: isNovaVip ? `سيرفر NOVA VIP · ${normalizeSlotQuality(srv.quality).toUpperCase()}` : `السيرفر ${numName} · ${srv.provider || "مباشر"}`,
                  quality: isNovaVip ? normalizeSlotQuality(srv.quality) : (srv.quality === "1080p" ? "1080p" : "720p"),
                  mode: "api",
                  state: "available",
                  serverId: String(srv.id),
                };
              });
              setSlots(dynamicSlots);
              setCheckingAvailability(false);
              const firstSrvId = dynamicSlots[0]?.serverId;
              const azPromise = resolveAzMedia(ctrl.signal, firstSrvId).then((resolved) => {
                if (resolved && !ctrl.signal.aborted && mountedRef.current) {
                  preloadedMediaRef.current = resolved;
                }
                if (preloadingPromiseRef.current?.promise === azPromise) {
                  preloadingPromiseRef.current = null;
                }
                return resolved;
              });
              preloadingPromiseRef.current = { serverId: firstSrvId, promise: azPromise };
              return;
            }
          }
        }
      } catch (e: any) {
        if (e?.name === "AbortError" || !mountedRef.current) return;
      }
      if (!mountedRef.current || ctrl.signal.aborted) return;
      setSlots((prev) => prev.map((s) => ({ ...s, state: "available" })));
      setCheckingAvailability(false);
      return;
    }
    if (isSd2Source) {
      const defaultSd2Slots: DubbedServerSlot[] = [
        {
          key: "SD2_AUTO_1080p",
          site: "dubbed_sd2_1",
          shortName: "1",
          label: "السيرفر 1",
          quality: "1080p",
          mode: "api",
          state: "checking",
        },
        {
          key: "SD2_FALLBACK_720p",
          site: "dubbed_sd2_2",
          shortName: "2",
          label: "السيرفر 2",
          quality: "720p",
          mode: "direct",
          state: "checking",
        },
      ];
      setSlots(defaultSd2Slots);
      setCheckingAvailability(false);
      try {
        const wUrl = await ensureSd2WatchUrl(ctrl.signal);
        if (ctrl.signal.aborted || !mountedRef.current) return;
        if (wUrl) {
          let sd2FirstSrvId: string | undefined;
          const srvRes = await fetch(`${BASE}/api/dubbed/sd2/servers?watchUrl=${encodeURIComponent(wUrl)}`, { signal: ctrl.signal });
          if (srvRes.ok && !ctrl.signal.aborted && mountedRef.current) {
            const srvJson = await srvRes.json();
            const list: any[] = Array.isArray(srvJson?.servers) ? srvJson.servers : [];
            if (list.length > 0) {
              const dynamicSlots: DubbedServerSlot[] = list.map((srv, idx) => {
                const numName = String(idx + 1);
                const isNovaVip = /NOVA/i.test(String(srv.name || ""));
                return {
                  key: `SD2_${srv.id}_${idx}`,
                  site: isNovaVip ? "nova_vip" : `dubbed_sd2_${numName}`,
                  shortName: isNovaVip ? "NOVA VIP" : numName,
                  badge: isNovaVip ? "VIP" : numName,
                  label: isNovaVip ? `سيرفر NOVA VIP · ${normalizeSlotQuality(srv.quality).toUpperCase()}` : `السيرفر ${numName}`,
                  quality: isNovaVip ? normalizeSlotQuality(srv.quality) : (srv.quality === "1080p" || idx === 0 ? "1080p" : "720p"),
                  mode: "api",
                  state: "available",
                  serverId: String(srv.id),
                };
              });
              sd2FirstSrvId = dynamicSlots[0]?.serverId;
              setSlots(dynamicSlots);
              setCheckingAvailability(false);
            }
          }
          setSlots((prev) => prev.map((s) => ({ ...s, state: "available" })));
          setCheckingAvailability(false);
          const sd2Promise = resolveSd2Media(ctrl.signal, sd2FirstSrvId).then((resolved) => {
            if (resolved && !ctrl.signal.aborted && mountedRef.current) {
              preloadedMediaRef.current = resolved;
            }
            if (preloadingPromiseRef.current?.promise === sd2Promise) {
              preloadingPromiseRef.current = null;
            }
            return resolved;
          });
          preloadingPromiseRef.current = { serverId: sd2FirstSrvId, promise: sd2Promise };
          return;
        }
      } catch (e: any) {
        if (e?.name === "AbortError" || !mountedRef.current) return;
      }
      if (!mountedRef.current || ctrl.signal.aborted) return;
      setSlots((prev) => prev.map((s) => ({ ...s, state: "available" })));
      setCheckingAvailability(false);
      return;
    }

    const primaryShort = provider === "sp" ? "SP" : isCarateenSource ? "CT" : "AT";
    const isTgHosted =
      Number(showId) > 9_000_000_000 ||
      Number(effectiveEpisodeId) > 9_000_000_000 ||
      String(effectiveEpUrl || "").startsWith("tg://") ||
      String(series || "").startsWith("tg://");
    const initialSlots: DubbedServerSlot[] = isTgHosted
      ? [
          {
            key: "NOVA_VIP_CHECKING",
            site: "nova_vip",
            shortName: "NOVA VIP",
            badge: "VIP",
            label: "سيرفر NOVA VIP",
            quality: "720p",
            mode: "api",
            state: "checking",
          },
        ]
      : [
          {
            key: `${primaryShort}_1080p`,
            site: `dubbed_${primaryShort.toLowerCase()}_1080`,
            shortName: primaryShort,
            label: provider === "sp" ? "سيرفر سبيستون الرئيسي FHD" : "سيرفر المدبلج الرئيسي FHD",
            quality: "1080p",
            mode: "api",
            state: "checking",
          },
          {
            key: `${primaryShort}_720p`,
            site: `dubbed_${primaryShort.toLowerCase()}_720`,
            shortName: primaryShort,
            label: provider === "sp" ? "سيرفر سبيستون السريع HD" : "سيرفر المدبلج السريع HD",
            quality: "720p",
            mode: "api",
            state: "checking",
          },
          {
            key: "DIRECT_720p",
            site: "dubbed_direct_720",
            shortName: "احتياطي",
            label: "السيرفر الاحتياطي المباشر",
            quality: "720p",
            mode: "direct",
            state: "checking",
          },
        ];
    setSlots(initialSlots.map((s) => ({ ...s, state: "available" })));
    setCheckingAvailability(false);

    const mapBackendServersToSlots = (serverList: any[]): DubbedServerSlot[] =>
      serverList.map((srv, idx) => {
        const q = normalizeSlotQuality(srv?.quality);
        const sName = String(srv?.shortName || srv?.name || "NOVA VIP").trim();
        const badge = String(srv?.badge || (sName.includes("NOVA") ? "VIP" : sName.slice(0, 3))).trim();
        const rawPath = typeof srv?.hlsUrl === "string" && srv.hlsUrl
          ? (srv.hlsUrl.startsWith("/") ? `${BASE}${srv.hlsUrl}` : srv.hlsUrl)
          : (typeof srv?.rawUrl === "string" ? srv.rawUrl : undefined);
        const spEpId = srv?.spacetoonEpisodeId ? String(srv.spacetoonEpisodeId) : (srv?.id ? String(srv.id) : undefined);
        return {
          key: `NOVA_VIP_${srv?.id || idx}_${q}`,
          site: "nova_vip",
          shortName: sName,
          badge,
          label: `سيرفر ${sName} · ${q.toUpperCase()}`,
          quality: q,
          mode: "api",
          state: "available",
          serverId: spEpId,
          directUrl: rawPath ? withPlaybackTrace(rawPath, playbackTraceId, BASE) : undefined,
          rawDirectUrl: rawPath,
          headers: (srv?.headers && typeof srv.headers === "object") ? srv.headers : undefined,
          directType: String(srv?.directType || srv?.type || srv?.contentType || "") || undefined,
        };
      });

    try {
      if (isCarateenSource) {
        const carPromise = resolveCarateenMedia(ctrl.signal, "api").then((resolved) => {
          if (resolved && !ctrl.signal.aborted && mountedRef.current) {
            preloadedMediaRef.current = resolved;
            if (Array.isArray(resolved.servers) && resolved.servers.length > 0) {
              setSlots(mapBackendServersToSlots(resolved.servers));
            }
          }
          if (preloadingPromiseRef.current?.promise === carPromise) {
            preloadingPromiseRef.current = null;
          }
          return resolved;
        });
        preloadingPromiseRef.current = { serverId: undefined, promise: carPromise };
        await carPromise;
      } else if (effectiveEpUrl) {
        const atPromise = (async () => {
          const prefetched = await nextEpisodePrefetcher.take<any>(
            `dubbed-at:${effectiveEpUrl}`, { waitMs: 8_000 });
          let d: any = prefetched?.value ?? null;
          if (!d) {
            const sourceUrl = withDirectStreamParams(`${BASE}/api/dubbed/watch-src?epUrl=${encodeURIComponent(effectiveEpUrl)}&trace=${encodeURIComponent(playbackTraceId)}`);
            const r = await fetch(sourceUrl, { signal: ctrl.signal, cache: "no-store", headers: { "X-App-Token": (await getAuthToken().catch(() => null)) || "" } });
            if (ctrl.signal.aborted || !mountedRef.current) return null;
            if (r.ok && (r.headers.get("content-type") || "").includes("json")) d = await r.json();
          }
          if (d) {
            if (Array.isArray(d?.servers) && d.servers.length > 0) {
              setSlots(mapBackendServersToSlots(d.servers));
              return null;
            }
            const proxyUrl = typeof d.hlsUrl === "string" && d.hlsUrl
              ? (d.hlsUrl.startsWith("/") ? `${BASE}${d.hlsUrl}` : d.hlsUrl)
              : null;
            if (proxyUrl) {
              const cType = d.type === "hls" ? "hls" : "progressive";
              const mustUseVps = !isDirectStreamActive() || isFixedVpsPlaybackSource({
                url: proxyUrl,
                provider: "arabic-toons",
                contentType: cType,
                headers: d.headers,
                deliveryMode: d.deliveryMode,
              });
              const finalUrl = mustUseVps
                ? withPlaybackTrace(
                    isOwnVpsProxyUrl(proxyUrl)
                      ? proxyUrl
                      : buildVpsProxyUrl({ url: proxyUrl, referer: d.headers?.Referer || "https://www.arabic-toons.com/", baseUrl: BASE, contentType: cType }),
                    playbackTraceId,
                    BASE,
                  )
                : proxyUrl;
              const resolved = {
                url: finalUrl,
                contentType: cType as "hls" | "progressive",
                rawUrl: finalUrl,
                headers: mustUseVps ? undefined : d.headers,
                deliveryMode: mustUseVps ? (d.deliveryMode || "vps-proxy") : d.deliveryMode,
              };
              preloadedMediaRef.current = resolved;
              return resolved;
            }
          }
          return null;
        })().finally(() => {
          if (preloadingPromiseRef.current?.promise === atPromise) {
            preloadingPromiseRef.current = null;
          }
        });
        preloadingPromiseRef.current = { serverId: undefined, promise: atPromise };
        await atPromise;
      }
    } catch (e: any) {
      if (e?.name === "AbortError" || !mountedRef.current) return;
    }

    if (!mountedRef.current || ctrl.signal.aborted) return;
    setSlots((prev) =>
      prev.map((s) => ({
        ...s,
        state: "available",
      })),
    );
    setCheckingAvailability(false);
  }, [effectiveEpUrl, effectiveEpisodeId, ensureAzEpisodeId, ensureSd2WatchUrl, isAzSource, isCarateenSource, isLarozaSource, isSd2Source, playbackTraceId, provider, resolveAzMedia, resolveCarateenMedia, resolveSd2Media, showId]);

  const screenRef = useRef<"picker" | "player">("picker");
  screenRef.current = screen;
  const saveProgressRef = useRef<((forceStart?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    const historyItem = watchHistory.find(
      (h) =>
        (h.contentKey === contentKey || (h.animeId && h.animeId === numericAnimeId)) &&
        h.ep === episodeNumber,
    );
    if (historyItem?.position && historyItem.position > 0) {
      setResumeTime(Math.floor(historyItem.position));
    }
  }, [contentKey, numericAnimeId, episodeNumber]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    mountedRef.current = true;
    if (screenRef.current === "player") return;
    setScreen("picker");
    setSources([]);
    setSelectedSlotKey(null);
    failedSlotKeysRef.current.clear();
    void runAvailabilityQuery();
    return () => {
      mountedRef.current = false;
      ctrlRef.current?.abort();
      checkCtrlRef.current?.abort();
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [runAvailabilityQuery]);

  /* ── Stage 2: Full Extraction on Server Click (الاستخراج الكامل لحظة ضغط السيرفر) ── */
  const extractPlayableSource = useCallback(async (
    mode: "api" | "direct",
    signal: AbortSignal,
    bypassCache = false,
    serverId?: string,
    preferMp4 = false,
  ): Promise<{ url: string; proxyUrl?: string; contentType: "hls" | "progressive"; rawUrl: string; headers?: Record<string, string>; deliveryMode?: string; pendingClientExtract?: ClientExtractDescriptor } | null> => {
    if (isLarozaSource) {
      const targetSrv =
        (serverId ? larozaSrvMapRef.current.get(serverId) : undefined) ||
        Array.from(larozaSrvMapRef.current.values())[0];
      if (!targetSrv) return null;
      return await resolveOneLarozaServerOnPhone(targetSrv, larozaBaseRef.current, signal);
    }
    if (isAzSource) {
      if (
        !bypassCache &&
        preloadedMediaRef.current &&
        (!serverId || !preloadedMediaRef.current.serverId || serverId === preloadedMediaRef.current.serverId)
      ) {
        return {
          url: preloadedMediaRef.current.url,
          proxyUrl: preloadedMediaRef.current.proxyUrl,
          contentType: preloadedMediaRef.current.contentType,
          rawUrl: preloadedMediaRef.current.rawUrl || preloadedMediaRef.current.url,
          headers: preloadedMediaRef.current.headers,
          deliveryMode: preloadedMediaRef.current.deliveryMode,
          pendingClientExtract: preloadedMediaRef.current.pendingClientExtract,
        };
      }
      if (!bypassCache && preloadingPromiseRef.current && (!serverId || !preloadingPromiseRef.current.serverId || serverId === preloadingPromiseRef.current.serverId)) {
        const inFlight = await preloadingPromiseRef.current.promise.catch(() => null);
        if (inFlight && !signal.aborted) return inFlight;
      }
      const resolved = await resolveAzMedia(signal, serverId);
      if (resolved) {
        if (!serverId || serverId === resolved.serverId) {
          preloadedMediaRef.current = resolved;
        }
        return resolved;
      }
      return null;
    }
    if (isSd2Source) {
      if (
        !bypassCache &&
        !preferMp4 &&
        preloadedMediaRef.current &&
        (!serverId || !preloadedMediaRef.current.serverId || serverId === preloadedMediaRef.current.serverId)
      ) {
        return {
          url: preloadedMediaRef.current.url,
          proxyUrl: preloadedMediaRef.current.proxyUrl,
          contentType: preloadedMediaRef.current.contentType,
          rawUrl: preloadedMediaRef.current.rawUrl || preloadedMediaRef.current.url,
          headers: preloadedMediaRef.current.headers,
          deliveryMode: preloadedMediaRef.current.deliveryMode,
          pendingClientExtract: preloadedMediaRef.current.pendingClientExtract,
        };
      }
      if (!bypassCache && !preferMp4 && preloadingPromiseRef.current && (!serverId || !preloadingPromiseRef.current.serverId || serverId === preloadingPromiseRef.current.serverId)) {
        const inFlight = await preloadingPromiseRef.current.promise.catch(() => null);
        if (inFlight && !signal.aborted) return inFlight;
      }
      const resolved = await resolveSd2Media(signal, serverId, preferMp4);
      if (resolved) {
        if (!preferMp4 && (!serverId || serverId === resolved.serverId)) {
          preloadedMediaRef.current = resolved;
        }
        return resolved;
      }
      return null;
    }

    if (!bypassCache && !serverId && preloadedMediaRef.current) {
      return {
        url: preloadedMediaRef.current.url,
        proxyUrl: preloadedMediaRef.current.proxyUrl,
        contentType: preloadedMediaRef.current.contentType,
        rawUrl: preloadedMediaRef.current.rawUrl || preloadedMediaRef.current.url,
        headers: preloadedMediaRef.current.headers,
        deliveryMode: preloadedMediaRef.current.deliveryMode,
        pendingClientExtract: preloadedMediaRef.current.pendingClientExtract,
      };
    }
    if (!bypassCache && !serverId && preloadingPromiseRef.current) {
      const inFlight = await preloadingPromiseRef.current.promise.catch(() => null);
      if (inFlight && !signal.aborted) return inFlight;
    }

    if (isCarateenSource) {
      const resolved = await resolveCarateenMedia(signal, mode, serverId);
      if (resolved) {
        if (mode === "api") preloadedMediaRef.current = resolved;
        return resolved;
      }
      // If direct failed, try api mode as fallback
      if (mode === "direct") {
        const fallback = await resolveCarateenMedia(signal, "api");
        if (fallback) return fallback;
      }
      return null;
    }

    const BASE = getBaseUrl();
    let targetEpUrl = effectiveEpUrl;
    if (!targetEpUrl && !isCarateenSource && !isAzSource && !isSd2Source) {
      try {
        let targetSeries = series && series !== "https:%" && !series.endsWith(":%") ? series : "";
        if (!targetSeries && title) {
          const sr = await fetch(`${BASE}/api/dubbed/search?q=${encodeURIComponent(title)}`, { signal });
          if (sr.ok) {
            const sd = await sr.json();
            const results = Array.isArray(sd?.results) ? sd.results : [];
            const matched = results.find((item: any) => item?.title === title) || results[0];
            targetSeries = matched?.seasons?.[0]?.arabicToonsId || matched?.key || "";
          }
        }
        if (targetSeries && !signal.aborted) {
          const er = await fetch(`${BASE}/api/dubbed/episodes?series=${encodeURIComponent(targetSeries)}`, { signal });
          if (er.ok) {
            const ed = await er.json();
            const eps = Array.isArray(ed?.episodes) ? ed.episodes : [];
            const found = eps.find((item: any) => Number(item?.number) === episodeNumber) || eps[0];
            if (found?.url) targetEpUrl = String(found.url);
          }
        }
      } catch {}
    }
    const fetchViaWatchSrc = async (): Promise<{ url: string; contentType: "hls" | "progressive"; rawUrl: string; headers?: Record<string, string>; deliveryMode?: string } | null> => {
      if (!targetEpUrl) return null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const sourceUrl = withDirectStreamParams(`${BASE}/api/dubbed/watch-src?epUrl=${encodeURIComponent(targetEpUrl)}&trace=${encodeURIComponent(playbackTraceId)}`);
          const r = await fetch(sourceUrl, { signal, cache: "no-store", headers: { "X-App-Token": (await getAuthToken().catch(() => null)) || "" } });
          if (signal.aborted) return null;
          if (r.ok && (r.headers.get("content-type") || "").includes("json")) {
            const d = await r.json();
            const proxyUrl = typeof d.hlsUrl === "string" && d.hlsUrl
              ? (d.hlsUrl.startsWith("/") ? `${BASE}${d.hlsUrl}` : d.hlsUrl)
              : null;
            if (proxyUrl) {
              const resolved = {
                url: withPlaybackTrace(proxyUrl, playbackTraceId, BASE),
                contentType: (d.type === "hls" ? "hls" : "progressive") as "hls" | "progressive",
                rawUrl: proxyUrl,
                headers: d.headers,
                deliveryMode: d.deliveryMode,
              };
              preloadedMediaRef.current = resolved;
              return resolved;
            }
          }
        } catch (e: any) {
          if (e?.name === "AbortError" || signal.aborted) return null;
        }
        if (attempt < 1) {
          await new Promise<void>((r) => setTimeout(r, 400));
        }
      }
      return null;
    };
    const fetchArabicToonsDirect = async (): Promise<{ url: string; contentType: "hls" | "progressive"; rawUrl: string; headers?: Record<string, string>; deliveryMode?: string } | null> => {
      if (!targetEpUrl) return null;
      const directCtrl = new AbortController();
      const directTimer = setTimeout(() => directCtrl.abort(), 3500);
      const onOuterAbort = () => directCtrl.abort();
      signal.addEventListener("abort", onOuterAbort);
      try {
        const pageR = await fetch(targetEpUrl, {
          signal: directCtrl.signal,
          headers: {
            "User-Agent": MOBILE_DIRECT_UA,
            Referer: "https://www.arabic-toons.com/",
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "ar,en-US;q=0.9,en;q=0.8",
          },
        });
        if (signal.aborted || !pageR.ok) return null;
        const html = await pageR.text();
        const rawVideoUrl = extractVideoFromHtml(html) || extractMediaUrlFromHtml(html, targetEpUrl)?.url || null;
        if (!rawVideoUrl) return null;
        let videoUrl = rawVideoUrl;
        try { videoUrl = new URL(rawVideoUrl, targetEpUrl).toString(); } catch {}
        const mediaHost = (() => {
          try { return new URL(videoUrl).hostname.toLowerCase(); } catch { return ""; }
        })();
        const isHls = /\.m3u8(?:[?#]|$)/i.test(videoUrl);
        const ref = "https://www.arabic-toons.com/";
        const mustUseVps = !isDirectStreamActive() || isFixedVpsPlaybackSource({
          url: videoUrl,
          provider: "arabic-toons",
          contentType: isHls ? "hls" : "progressive",
          headers: { Referer: ref },
        });
        if (!mustUseVps) {
          const resolved = {
            url: videoUrl,
            contentType: (isHls ? "hls" : "progressive") as "hls" | "progressive",
            rawUrl: videoUrl,
            headers: { Referer: ref, Origin: "https://www.arabic-toons.com", "User-Agent": MOBILE_DIRECT_UA },
            deliveryMode: "direct",
          };
          preloadedMediaRef.current = resolved;
          return resolved;
        }
        const proxyUrl = isHls
          ? `${BASE}/api/anime/hls-proxy?url=${encodeURIComponent(videoUrl)}&ref=${encodeURIComponent(ref)}`
          : mediaHost === "stream.foupix.com"
            ? `${BASE}/api/dubbed/stream?url=${encodeURIComponent(videoUrl)}${targetEpUrl ? `&epUrl=${encodeURIComponent(targetEpUrl)}` : ""}`
            : `${BASE}/api/anime/video-proxy?url=${encodeURIComponent(videoUrl)}&ref=${encodeURIComponent(ref)}`;
        return {
          url: withPlaybackTrace(proxyUrl, playbackTraceId, BASE),
          contentType: isHls ? "hls" : "progressive",
          rawUrl: proxyUrl,
        };
      } catch {
        return null;
      } finally {
        clearTimeout(directTimer);
        signal.removeEventListener("abort", onOuterAbort);
      }
    };
    if (!isCarateenSource && targetEpUrl) {
      const viaApi = await fetchViaWatchSrc();
      if (viaApi) return viaApi;
      const directRes = await fetchArabicToonsDirect();
      if (directRes) return directRes;
      return null;
    }
    if (!isCarateenSource && targetEpUrl) {
      const directRes = await fetchArabicToonsDirect();
      if (directRes) return directRes;
      if (mode === "direct") {
        const fallbackApi = await fetchViaWatchSrc();
        if (fallbackApi) return fallbackApi;
      }
    }
    return null;
  }, [effectiveEpUrl, episodeNumber, isAzSource, isCarateenSource, isLarozaSource, isSd2Source, playbackTraceId, resolveAzMedia, resolveCarateenMedia, resolveSd2Media, series, title]);

  const pickerOpenedAtRef = useRef(Date.now());
  useEffect(() => {
    if (screen === "picker") {
      pickerOpenedAtRef.current = Date.now();
    }
  }, [screen, epUrl, episodeId]);

  const handlePickSlot = useCallback(async (slot: DubbedServerSlot, bypassTvGuard = false, isAutoFallback = false) => {
    if (!bypassTvGuard && tvMode && Date.now() - pickerOpenedAtRef.current < 750) return;
    if (slot.state === "fetching") return;
    const isReusingPreload = Boolean(
      preloadingPromiseRef.current &&
      (!slot.serverId || !preloadingPromiseRef.current.serverId || slot.serverId === preloadingPromiseRef.current.serverId)
    );
    if (!isReusingPreload) {
      checkCtrlRef.current?.abort();
    }
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;

    if (!isAutoFallback) {
      failedSlotKeysRef.current.clear();
      autoRetryCountRef.current = 0;
    }
    lastPlayedSlotRef.current = { site: slot.site, quality: slot.quality, label: slot.label };
    setSelectedSlotKey(slot.key);
    selectedSlotKeyRef.current = slot.key;
    setResolvingClientExtract(null);
    if (!isAutoFallback) setError(null);
    setSlots((prev) =>
      prev.map((s) => (s.key === slot.key ? { ...s, state: "fetching" } : s)),
    );

    if (!isAutoFallback && !(await ensureWatchAccess())) {
      if (mountedRef.current) {
        setSlots((prev) =>
          prev.map((s) => (s.key === slot.key ? { ...s, state: "available" } : s)),
        );
      }
      return;
    }

    const extracted = slot.directUrl
      ? {
          url: slot.directUrl,
          contentType: (/\.m3u8(?:[?#]|$)/i.test(slot.directUrl) ? "hls" : "progressive") as "hls" | "progressive",
          rawUrl: slot.rawDirectUrl || slot.directUrl,
          headers: slot.headers,
          deliveryMode: slot.headers ? "client-extract" : undefined,
        }
      : await extractPlayableSource(slot.mode, ctrl.signal, false, slot.serverId, false);
    if (ctrl.signal.aborted || !mountedRef.current) return;

    if (extracted && (extracted as any).pendingClientExtract?.embedUrl) {
      setResolvingClientExtract({
        slot,
        descriptor: (extracted as any).pendingClientExtract,
        fallbackType: extracted.contentType,
      });
      return;
    }

    if (!extracted || !extracted.url) {
      failedSlotKeysRef.current.add(slot.key);
      setSlots((prev) =>
        prev.map((s) => (s.key === slot.key ? { ...s, state: "failed" } : s)),
      );
      const nextSlot = pickDowngradeFirstSlot(slotsRef.current, failedSlotKeysRef.current, slot);
      if (nextSlot && !ctrl.signal.aborted && mountedRef.current) {
        setError("تعذّر استخراج رابط الحلقة من هذا السيرفر — جارٍ تجربة سيرفر آخر تلقائياً...");
        await handlePickSlot(nextSlot, true, true);
        return;
      }
      setAutoNextState("idle");
      setError(lastAzErrorRef.current || "تعذّر استخراج رابط الحلقة من السيرفرات المتاحة — أعد المحاولة بعد قليل");
      return;
    }

    setSlots((prev) =>
      prev.map((s) => (s.key === slot.key ? { ...s, state: "available" } : s)),
    );
    const base = getBaseUrl();
    const effectiveProvider = isLarozaSource ? "laroza" : isAzSource ? "az" : isSd2Source ? "sd2" : isCarateenSource ? provider : "arabic-toons";
    const builtPrimary = buildDeterministicPlayerSource({
      url: extracted.url,
      contentType: extracted.contentType,
      headers: (extracted as any).headers,
      baseUrl: base,
      deliveryMode: (extracted as any).deliveryMode,
      site: slot.site,
      provider: effectiveProvider,
      label: slot.label,
      quality: slot.quality === "2160p" ? "4K UHD" : slot.quality === "1080p" ? "1080p FHD" : slot.quality === "720p" ? "720p HD" : slot.quality.toUpperCase(),
    });
    const primaryBadge = isDirectStreamActive()
      ? ` · ${getDeliveryBadge(builtPrimary.url, (extracted as any).deliveryMode).badgeLabel}`
      : "";
    setSources([{ ...builtPrimary, label: slot.label + primaryBadge }]);
    setScreen("player");

    // Pre-resolve one backup server quietly after initial stream startup so it never slows buffering
    const qualityRank = (q: string) => q === "360p" ? 0 : q === "480p" ? 1 : q === "720p" ? 2 : q === "1080p" ? 3 : 4;
    const backupSlots = slotsRef.current
      .filter((s) => s.key !== slot.key && s.state !== "failed")
      .sort((a, b) => qualityRank(a.quality) - qualityRank(b.quality))
      .slice(0, 2);
    if (backupSlots.length > 0) {
      setTimeout(() => {
        if (ctrl.signal.aborted || !mountedRef.current) return;
        void (async () => {
          for (const alt of backupSlots) {
          if (ctrl.signal.aborted || !mountedRef.current) return;
          const altRes = await extractPlayableSource(alt.mode, ctrl.signal, true, alt.serverId, false);
          if (altRes && altRes.url && !altRes.pendingClientExtract && !ctrl.signal.aborted && mountedRef.current) {
            setSources((prev) => {
              if (prev.some((x) => x.url === altRes.url)) return prev;
              return [
                ...prev,
                (() => {
                  const builtAlt = buildDeterministicPlayerSource({
                    url: altRes.url,
                    contentType: altRes.contentType,
                    headers: (altRes as any).headers,
                    baseUrl: base,
                    deliveryMode: (altRes as any).deliveryMode,
                    site: alt.site,
                    provider: effectiveProvider,
                    label: alt.label,
                    quality: alt.quality === "1080p" ? "1080p FHD" : "720p HD",
                  });
                  return {
                    ...builtAlt,
                    label: alt.label + (isDirectStreamActive() ? ` · ${getDeliveryBadge(builtAlt.url, (altRes as any).deliveryMode).badgeLabel}` : ""),
                  };
                })(),
              ];
            });
            break;
          }
        }
        })();
      }, 3500);
    }
  }, [extractPlayableSource, ensureWatchAccess, isSd2Source]);

  const [activeEpisodeDownloads, setActiveEpisodeDownloads] = useState<ActiveDownload[]>([]);
  const startingDlKeysRef = useRef<Set<string>>(new Set());

  /* ── Sync Active & Completed Downloads (verified against getDownloads) ── */
  useEffect(() => {
    let cancelled = false;
    const sync = () => {
      const snapshot = getActiveDownloadsSnapshot();
      const epActive = snapshot.filter(
        (d) => d.animeId === numericAnimeId && d.ep === episodeNumber,
      );
      setActiveEpisodeDownloads(epActive);

      const activeById = new Map(epActive.map((d) => [d.id, d]));
      const activeStatusByKey: Record<string, string> = {};
      for (const slot of slots) {
        const activeDl = activeById.get(makeDownloadId(numericAnimeId, episodeNumber, slot.site, slot.quality));
        if (activeDl) {
          activeStatusByKey[slot.key] = activeDl.status;
        } else if (startingDlKeysRef.current.has(slot.key)) {
          activeStatusByKey[slot.key] = "downloading";
        }
      }
      setDlProgress((prev) => {
        const next = { ...prev };
        for (const slot of slots) {
          const activeDl = activeById.get(makeDownloadId(numericAnimeId, episodeNumber, slot.site, slot.quality));
          if (activeDl) {
            next[slot.key] = Math.round(activeDl.progress * 100);
          }
        }
        return next;
      });
      getDownloads().then((list) => {
        if (cancelled) return;
        const completedKeys = new Set<string>();
        for (const slot of slots) {
          const dlId = makeDownloadId(numericAnimeId, episodeNumber, slot.site, slot.quality);
          if (list.some((d) => d.id === dlId)) {
            completedKeys.add(slot.key);
          }
        }
        setDlStates((prev) =>
          reconcileDownloadButtonStates({
            prevStates: prev,
            activeStatusByKey,
            completedKeys,
            allKeys: slots.map((s) => s.key),
          }),
        );
      }).catch(() => {});
    };
    sync();
    const unsub = subscribeActiveDownloads(sync);
    return () => {
      cancelled = true;
      unsub();
    };
  }, [slots, numericAnimeId, episodeNumber]);

  const handleDownloadSlot = useCallback(async (slot: DubbedServerSlot, downloadMode: "internal" | "adm" | "1dm" = "internal") => {
    const current = dlStates[slot.key] ?? "idle";
    if (current === "fetching" || current === "downloading" || current === "done") return;

    setDlStates((p) => ({ ...p, [slot.key]: "fetching" }));
    try {
      const ctrl = new AbortController();
      const directSlotIsHls = Boolean(slot.directUrl) && (
        String(slot.directType || "").toLowerCase() === "hls" ||
        /\.m3u8(?:[?#]|$)|\/api\/anime\/hls-proxy|\/(?:hls|playlist)(?:\/|$)/i.test(slot.rawDirectUrl || slot.directUrl || "")
      );
      const extracted = slot.directUrl
        ? { url: slot.directUrl, contentType: (directSlotIsHls ? "hls" : "progressive") as "hls" | "progressive", rawUrl: slot.rawDirectUrl || slot.directUrl, headers: slot.headers }
        : await extractPlayableSource(slot.mode, ctrl.signal, false, slot.serverId, true);
      if (!extracted) {
        setDlStates((p) => ({ ...p, [slot.key]: "error" }));
        Alert.alert("تعذر التنزيل", "لم يتم العثور على رابط تنزيل صالح من هذا السيرفر. جرّب سيرفراً آخر.");
        return;
      }

      const base = getBaseUrl();

      if (downloadMode === "adm" || downloadMode === "1dm") {
        const effectiveProvider = isLarozaSource
          ? "laroza"
          : isAzSource
          ? "az"
          : isSd2Source
            ? "sd2"
            : isCarateenSource
              ? provider
              : "arabic-toons";
        let extUrl = extracted.url;
        let extRaw = extracted.rawUrl;
        let extType: "hls" | "mp4" = extracted.contentType === "hls" ? "hls" : "mp4";
        let extHeaders: Record<string, string> | undefined = (extracted as any).headers;
        if ((extracted as any).pendingClientExtract?.embedUrl) {
          const phoneExt = await extractDirectStreamOnPhone({
            ...(extracted as any).pendingClientExtract,
            referer: (extracted as any).pendingClientExtract.referer || extHeaders?.Referer || "",
          }).catch(() => null);
          if (phoneExt?.url) {
            extUrl = phoneExt.url;
            extRaw = phoneExt.url;
            extType = phoneExt.type === "hls" ? "hls" : "mp4";
            extHeaders = phoneExt.headers;
          }
        }
        if (downloadMode === "1dm") {
          const oneDmCheck = await resolveUniversalOneDmUrlForClient({
            url: extUrl,
            rawUrl: extRaw,
            directType: extType,
            site: slot.site,
            provider: effectiveProvider,
            headers: extHeaders,
            apiBase: base,
            title: title || "مدبلج",
            ep: episodeNumber,
            quality: slot.quality,
          });
          setDlStates((p) => ({ ...p, [slot.key]: "idle" }));
          if (oneDmCheck.eligible && oneDmCheck.directUrl) {
            await launchOneDmDownload({
              targetUrl: oneDmCheck.directUrl,
              title: title || "مدبلج",
              ep: episodeNumber,
              quality: slot.quality,
              kind: oneDmCheck.oneDmKind === "hls" ? "hls" : "mp4",
              onFallbackInternal: () => {
                void handleDownloadSlot(slot, "internal");
              },
            });
            return;
          }
          showOneDmErrorAlert(oneDmCheck.messageAr, () => {
            void handleDownloadSlot(slot, "internal");
          });
          return;
        }
        const admCheck = await resolveUniversalAdmUrlForClient({
          url: extUrl,
          rawUrl: extRaw,
          directType: extType,
          site: slot.site,
          provider: effectiveProvider,
          headers: extHeaders,
          apiBase: base,
          title: title || "مدبلج",
          ep: episodeNumber,
          quality: slot.quality,
        });
        setDlStates((p) => ({ ...p, [slot.key]: "idle" }));
        if (admCheck.eligible && admCheck.directUrl) {
          await launchAdmDownload({
            directUrl: admCheck.directUrl,
            title: title || "مدبلج",
            ep: episodeNumber,
            quality: slot.quality,
            alreadyProbed: true,
            onFallbackInternal: () => {
              void handleDownloadSlot(slot, "internal");
            },
          });
          return;
        }
        showAdmIneligibleAlert(admCheck.messageAr, () => {
          void handleDownloadSlot(slot, "internal");
        });
        return;
      }
      const effectiveProvider = isLarozaSource
        ? "laroza"
        : isAzSource
        ? "az"
        : isSd2Source
          ? "sd2"
          : isCarateenSource
            ? provider
            : "arabic-toons";

      let candidateUrl = extracted.url || extracted.rawUrl;
      let candidateRawUrl = extracted.rawUrl || extracted.url;
      let candidateType: "hls" | "progressive" = extracted.contentType;
      let candidateHeaders: Record<string, string> | undefined = (extracted as any).headers;
      let candidateDelivery: string | undefined = (extracted as any).deliveryMode;

      if ((extracted as any).pendingClientExtract?.embedUrl) {
        const phoneExt = await extractDirectStreamOnPhone({
          ...(extracted as any).pendingClientExtract,
          referer: (extracted as any).pendingClientExtract.referer || candidateHeaders?.Referer || "",
        });
        if (phoneExt?.url) {
          candidateUrl = phoneExt.url;
          candidateRawUrl = phoneExt.url;
          candidateType = phoneExt.type === "hls" ? "hls" : "progressive";
          candidateHeaders = phoneExt.headers;
          candidateDelivery = "client-extract";
        }
      }

      const mfCandidate = [candidateUrl, candidateRawUrl].find(
        (u) =>
          typeof u === "string" &&
          (u.includes("/api/aw-dubbed/mf-stream") || /https?:\/\/(?:www\.)?mediafire\.com\/(?:file|view|download)\//i.test(u)),
      );
      if (mfCandidate) {
        const mfDirect = await resolveMediaFireDirectOnPhone(mfCandidate, base);
        if (mfDirect?.url) {
          candidateUrl = mfDirect.url;
          candidateRawUrl = mfDirect.url;
          candidateType = "progressive";
          candidateHeaders = mfDirect.headers;
          candidateDelivery = "client-extract";
        }
      }

      const directMp4 = resolveDirectInternalMp4Download({
        url: candidateUrl,
        rawUrl: candidateRawUrl,
        directType: candidateType === "hls" ? "hls" : "mp4",
        site: slot.site,
        provider: effectiveProvider,
        deliveryMode: candidateDelivery,
        headers: candidateHeaders,
        baseUrl: base,
      });

      const [authToken, downloadToken] = await Promise.all([
        getAuthToken(),
        getDownloadToken(),
      ]);

      let downloadUrl: string;
      let downloadHeaders: Record<string, string> | undefined;
      let hlsManifestUrl: string | undefined;

      if (directMp4.isDirect && directMp4.url) {
        downloadUrl = directMp4.url;
        downloadHeaders = directMp4.headers;
        hlsManifestUrl = undefined;
      } else {
        const isTgDirectStream =
          candidateRawUrl.includes("/api/tg-media/stream/") ||
          candidateUrl.includes("/api/tg-media/stream/");
        const isDirectProgressiveProxy =
          isTgDirectStream ||
          candidateRawUrl.includes("/api/dubbed/stream") ||
          candidateRawUrl.includes("/api/anime/video-proxy") ||
          candidateUrl.includes("/api/dubbed/stream") ||
          candidateUrl.includes("/api/anime/video-proxy");
        const downloadSite =
          isSd2Source || isCarateenSource || isAzSource
            ? (slot.site || "dubbed")
            : "dubbed";
        const proxiedHlsManifest =
          candidateType === "hls"
            ? (isOwnVpsProxyUrl(candidateRawUrl)
                ? (candidateRawUrl.startsWith("/") ? `${base}${candidateRawUrl}` : candidateRawUrl)
                : buildVpsProxyUrl({
                    url: candidateRawUrl,
                    referer: candidateHeaders?.Referer || "",
                    baseUrl: base,
                    contentType: "hls",
                    site: slot.site,
                    deliveryMode: candidateDelivery,
                  }))
            : undefined;
        downloadUrl =
          candidateType === "hls" && proxiedHlsManifest && !proxiedHlsManifest.includes("/api/anime/download-mp4")
            ? `${base}/api/anime/download-mp4?site=${encodeURIComponent(downloadSite)}&url=${encodeURIComponent(proxiedHlsManifest)}${downloadToken ? `&dlToken=${encodeURIComponent(downloadToken)}` : ""}`
            : isTgDirectStream
              ? `${candidateRawUrl}${candidateRawUrl.includes("?") ? "&" : "?"}dl=1`
              : isDirectProgressiveProxy
                ? candidateRawUrl
                : `${base}/api/anime/download-mp4?site=${encodeURIComponent(downloadSite)}&url=${encodeURIComponent(
                    `${base}/api/anime/video-proxy?url=${encodeURIComponent(candidateRawUrl)}${candidateHeaders?.Referer ? `&ref=${encodeURIComponent(candidateHeaders.Referer)}` : ""}`,
                  )}${downloadToken ? `&dlToken=${encodeURIComponent(downloadToken)}` : ""}`;
        downloadHeaders = candidateHeaders;
        hlsManifestUrl = candidateType === "hls" ? candidateRawUrl : undefined;
      }

      startingDlKeysRef.current.add(slot.key);
      setDlStates((p) => ({ ...p, [slot.key]: "downloading" }));
      setDlProgress((p) => ({ ...p, [slot.key]: 0 }));

      try {
        const parsedServerIdx = Number.parseInt(String(slot.serverId || "0").replace(/[^0-9]/g, ""), 10) || 0;
        const dubbedResolveContext = isAzSource
          ? { section: "animezid" as const, vid: requestedVideoId || episodeId || "", serverIndex: parsedServerIdx }
          : isSd2Source
            ? { section: "sd2" as const, watchUrl: requestedWatchUrl || epUrl || "" }
            : isCarateenSource
              ? { section: "carateen" as const, pageUrl: epUrl || "" }
              : isLarozaSource
                ? { section: "laroza" as const, embedUrl: slot.serverId || epUrl || "" }
                : (epUrl && epUrl.includes("arabic-toons.com"))
                  ? { section: "arabic-toons" as const, pageUrl: epUrl }
                  : (series && !series.includes("://"))
                    ? { section: "aw-dubbed" as const, seriesSlug: series }
                    : undefined;
        await startGlobalDownload({
          animeId: numericAnimeId,
          ep: episodeNumber,
          title: title || "مدبلج",
          cover: posterUrl,
          site: slot.site,
          quality: slot.quality,
          url: downloadUrl,
          authToken: authToken ?? undefined,
          downloadToken: downloadToken ?? undefined,
          headers: downloadHeaders,
          hlsManifestUrl,
          resolveContext: dubbedResolveContext,
        });
      } finally {
        startingDlKeysRef.current.delete(slot.key);
      }
    } catch (err) {
      startingDlKeysRef.current.delete(slot.key);
      setDlStates((p) => ({ ...p, [slot.key]: "error" }));
      Alert.alert("تعذر التنزيل", formatDownloadErrorAr(err, "حدث خطأ أثناء بدء التنزيل. جرّب سيرفراً آخر."));
    }
  }, [dlStates, episodeNumber, extractPlayableSource, isAzSource, isCarateenSource, isSd2Source, numericAnimeId, posterUrl, provider, title]);

  const handleDownloadSlotPress = useCallback(async (slot: DubbedServerSlot) => {
    if (!isAdmAvailableOnDevice({ platformOs: Platform.OS, tvMode })) {
      void handleDownloadSlot(slot, "internal");
      return;
    }
    const pref = await getDownloadMethodPref();
    if (pref === "internal") {
      void handleDownloadSlot(slot, "internal");
    } else if (pref === "adm") {
      void handleDownloadSlot(slot, "adm");
    } else if (pref === "1dm") {
      void handleDownloadSlot(slot, "1dm");
    } else {
      setPendingAdmSlot(slot);
    }
  }, [handleDownloadSlot, tvMode]);

  const retryAfterPlaybackError = useCallback(() => {
    if (!mountedRef.current) return;
    if (lastTimeRef.current > 1) setResumeTime(Math.floor(lastTimeRef.current));
    if (selectedSlotKeyRef.current) {
      failedSlotKeysRef.current.add(selectedSlotKeyRef.current);
    }
    const failedSlot = slotsRef.current.find((s) => s.key === selectedSlotKeyRef.current);
    reportPlaybackTelemetry({
      event: "switch",
      section: "dubbed",
      site: failedSlot?.site,
      quality: failedSlot?.quality,
      outcome: "source-fail",
    });
    const nextSlot = pickDowngradeFirstSlot(slotsRef.current, failedSlotKeysRef.current, failedSlot);
    if (autoRetryCountRef.current >= 6 || (!nextSlot && autoRetryCountRef.current >= 1)) {
      setSources([]);
      setScreen("picker");
      setError("تعذّر تشغيل الحلقة على السيرفر المختار — جرب سيرفر آخر");
      return;
    }

    autoRetryCountRef.current += 1;
    ctrlRef.current?.abort();
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    setSources([]);
    retryTimerRef.current = setTimeout(async () => {
      retryTimerRef.current = null;
      if (!mountedRef.current) return;
      const ctrl = new AbortController();
      ctrlRef.current = ctrl;
      let candidate: DubbedServerSlot | undefined = nextSlot ?? slotsRef.current[0];
      let hops = 0;
      while (candidate && hops < 4 && mountedRef.current && !ctrl.signal.aborted) {
        hops += 1;
        setSelectedSlotKey(candidate.key);
        selectedSlotKeyRef.current = candidate.key;
        const fresh = await extractPlayableSource(
          candidate.mode || "api",
          ctrl.signal,
          true,
          candidate.serverId,
          false,
        );
        if (!mountedRef.current || ctrl.signal.aborted) return;
        if (fresh && (fresh as any).pendingClientExtract?.embedUrl) {
          setResolvingClientExtract({
            slot: candidate,
            descriptor: (fresh as any).pendingClientExtract,
            fallbackType: fresh.contentType,
          });
          return;
        }
        if (fresh && fresh.url) {
          setSources([
            buildDeterministicPlayerSource({
              url: fresh.url,
              contentType: fresh.contentType,
              headers: (fresh as any).headers,
              baseUrl: getBaseUrl(),
              deliveryMode: (fresh as any).deliveryMode,
              site: candidate.site,
              provider: isAzSource ? "az" : isSd2Source ? "sd2" : isCarateenSource ? provider : "arabic-toons",
              label: candidate.label || "مدبلج عربي عبر الخادم",
              quality: candidate.quality === "1080p" ? "1080p FHD" : "720p HD",
            }),
          ]);
          return;
        }
        failedSlotKeysRef.current.add(candidate.key);
        candidate = pickDowngradeFirstSlot(slotsRef.current, failedSlotKeysRef.current, candidate);
      }
      if (mountedRef.current) {
        setScreen("picker");
        setError("تعذّر تشغيل الحلقة — اختر سيرفر آخر");
      }
    }, 150);
  }, [extractPlayableSource, isSd2Source]);

  const saveProgress = useCallback(async (forceStart = false) => {
    const rawPosition = lastTimeRef.current;
    const position = forceStart ? Math.max(1, rawPosition) : rawPosition;
    if (position > 1) setResumeTime(Math.floor(position));
    if (!contentKey || (!forceStart && position <= 2)) return;
    const duration = lastDurationRef.current || undefined;
    const savedEpUrl =
      effectiveEpUrl ||
      effectiveWatchUrl ||
      (isAzSource && showId ? `carateen://az/${showId}/${effectiveEpisodeId || episodeNumber}` : "");
    const parsedSeasonNum = parseWatchedSeasonNumber(season);
    await addToHistory({
      animeId: numericAnimeId,
      ep: episodeNumber,
      season: parsedSeasonNum,
      totalEps: totalEpsCount || undefined,
      contentKind: "dubbed",
      contentKey,
      episodeUrl: savedEpUrl,
      catalogEpisodeId: effectiveEpisodeId || undefined,
      catalogMediaType: isMovieEntry ? "movie" : "series",
      seasonLabel: season || "الموسم 1",
      title: title || "كرتون مدبلج",
      english: title || "كرتون مدبلج",
      thumbnail: posterUrl,
      position,
      duration,
      updatedAt: Date.now(),
    });
  }, [
    addToHistory, contentKey, effectiveEpUrl, effectiveEpisodeId, effectiveWatchUrl,
    episodeNumber, isAzSource, isMovieEntry, numericAnimeId, posterUrl, season,
    showId, title, totalEpsCount,
  ]);
  saveProgressRef.current = saveProgress;

  const handleBack = useCallback(() => {
    if (screen === "player") {
      hasReturnedFromPlayerRef.current = true;
      if (lastTimeRef.current > 1) setResumeTime(Math.floor(lastTimeRef.current));
      setScreen("picker");
      let ran = false;
      const run = () => {
        if (ran) return;
        ran = true;
        void saveProgress();
      };
      const fallback = setTimeout(run, 160);
      InteractionManager.runAfterInteractions(() => {
        clearTimeout(fallback);
        run();
      });
      return;
    }
    if (!savedOnExitRef.current) {
      savedOnExitRef.current = true;
      void saveProgress();
    }
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)" as any);
  }, [router, saveProgress, screen]);

  const analyticsRef = useRef<ReturnType<typeof startMobileWatchAnalytics> | null>(null);
  useEffect(() => {
    const key = showId || series || title;
    if (!key) return;
    const tracker = startMobileWatchAnalytics({
      animeId: String(key),
      episode: episodeNumber,
      title: title || "كرتون مدبلج",
      source: provider || "dubbed",
    });
    analyticsRef.current = tracker;
    return () => {
      analyticsRef.current = null;
      tracker.stop();
    };
  }, [showId, series, title, episodeNumber, provider]);

  const startedHistoryKeyRef = useRef<string>("");
  const autoMarkedWatchedKeyRef = useRef<string>("");
  const lastHistorySaveAtRef = useRef(0);
  const onProgress = useCallback((position: number, duration: number) => {
    /* تحضير الحلقة التالية فقط (AnimeZid + ArabicToons): آخر 90 ثانية،
       نفس السيرفر، طلب واحد قابل للإلغاء + مانيفست فقط. */
    const prevPos = prefetchPrevPosRef.current;
    prefetchPrevPosRef.current = position;
    if (nextEpRef && screenRef.current === "player" && shouldPrefetchNextEpisode({
      position, duration, previousPosition: prevPos, hasNextEpisode: true,
      enabled: autoNextEnabledRef.current,
      appActive: !AppState.currentState || AppState.currentState === "active",
      metered: isMeteredConnection(currentConnection()),
    })) {
      const activeSlot = slotsRef.current.find((s) => s.key === selectedSlotKeyRef.current);
      if (isAzSource && nextEpRef.epId) {
        const serverId = activeSlot?.serverId || "";
        void nextEpisodePrefetcher.start(`dubbed-az:${nextEpRef.epId}:${serverId}`, async (signal) => {
          const params = new URLSearchParams({ vid: nextEpRef.epId! });
          if (serverId) params.set("sourceId", serverId);
          withDirectStreamParams(params);
          const res = await fetch(`${getBaseUrl()}/api/dubbed/animezid/watch-src?${params}`, {
            signal, cache: "no-store",
            headers: { "X-App-Token": (await getAuthToken().catch(() => null)) || "" },
          });
          if (!res.ok) return null;
          const d = await res.json().catch(() => null);
          const probeUrl = typeof d?.hlsUrl === "string" && d.hlsUrl
            ? (d.hlsUrl.startsWith("/") ? `${getBaseUrl()}${d.hlsUrl}` : d.hlsUrl) : "";
          if (!probeUrl || d?.clientExtract?.embedUrl) return null;
          const probe = await probeManifestOnly(probeUrl, { signal });
          return probe.ok ? { value: d, url: probeUrl } : null;
        });
      } else if (!isAzSource && !isSd2Source && !isCarateenSource && !isLarozaSource && nextEpRef.url) {
        const targetUrl = nextEpRef.url;
        void nextEpisodePrefetcher.start(`dubbed-at:${targetUrl}`, async (signal) => {
          const sourceUrl = withDirectStreamParams(
            `${getBaseUrl()}/api/dubbed/watch-src?epUrl=${encodeURIComponent(targetUrl)}`);
          const r = await fetch(sourceUrl, {
            signal, cache: "no-store",
            headers: { "X-App-Token": (await getAuthToken().catch(() => null)) || "" },
          });
          if (!r.ok || !(r.headers.get("content-type") || "").includes("json")) return null;
          const d = await r.json().catch(() => null);
          const probeUrl = typeof d?.hlsUrl === "string" && d.hlsUrl
            ? (d.hlsUrl.startsWith("/") ? `${getBaseUrl()}${d.hlsUrl}` : d.hlsUrl) : "";
          if (probeUrl) {
            const probe = await probeManifestOnly(probeUrl, { signal });
            if (!probe.ok) return null;
          }
          return d ? { value: d, url: probeUrl } : null;
        });
      }
    }
    lastTimeRef.current = position;
    if (duration > 0) lastDurationRef.current = duration;
    analyticsRef.current?.markProgress(position);
    const startKey = `${contentKey}:${episodeNumber}:${effectiveEpisodeId || effectiveEpUrl}`;
    if (duration > 60 && Number.isFinite(position) && position / duration >= 0.85 && autoMarkedWatchedKeyRef.current !== startKey) {
      autoMarkedWatchedKeyRef.current = startKey;
      void markDubbedEpisodeWatched({
        provider,
        showId,
        series,
        title,
        seasonLabel: season,
        watchedBase,
        episodeNumber,
        episodeId: effectiveEpisodeId,
      });
    }
    if (position > 0 && startedHistoryKeyRef.current !== startKey) {
      startedHistoryKeyRef.current = startKey;
      lastHistorySaveAtRef.current = Date.now();
      void saveProgress(true);
    } else if (position > 2 && Date.now() - lastHistorySaveAtRef.current >= 20_000) {
      lastHistorySaveAtRef.current = Date.now();
      void saveProgress();
    }
  }, [contentKey, effectiveEpUrl, effectiveEpisodeId, episodeNumber, saveProgress,
      nextEpRef, isAzSource, isSd2Source, isCarateenSource, isLarozaSource]);

  /* خلفية أو إيقاف مؤقت (الموضع لا يتقدم): ألغِ التحضير الجاري. */
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") cancelNextEpisodePrefetch();
    });
    let lastSeen = -1;
    const id = setInterval(() => {
      if (screenRef.current !== "player") return;
      const pos = lastTimeRef.current;
      const dur = lastDurationRef.current;
      if (pos === lastSeen && dur > 0 && dur - pos > 10) cancelNextEpisodePrefetch();
      lastSeen = pos;
    }, 2_500);
    return () => { sub.remove(); clearInterval(id); };
  }, []);

  useEffect(() => {
    savedOnExitRef.current = false;
  }, [contentKey, effectiveEpUrl, effectiveEpisodeId, episodeNumber]);
  useEffect(() => () => {
    if (!savedOnExitRef.current) {
      savedOnExitRef.current = true;
      void saveProgressRef.current?.();
    }
  }, []);

  /* ── Auto-play next episode directly on the same server when navigating from RiftPlayer ── */
  useEffect(() => {
    setAutoNextState("idle");
    autoNextTriggeredKeyRef.current = "";
  }, [effectiveEpUrl, effectiveEpisodeId, episodeNumber, requestedAutoPlayNext]);

  useEffect(() => {
    if (!requestedAutoPlayNext || !autoNextEnabledRef.current) return;
    if (screen !== "picker" || checkingAvailability || autoNextState === "cancelled") return;
    const runKey = `${provider || "at"}:${showId || series || effectiveEpUrl}:${episodeNumber}:${effectiveEpisodeId}`;
    if (autoNextTriggeredKeyRef.current === runKey) return;
    const autoMatched = pickAutoNextDubbedSlot(slots, {
      autoSite: requestedAutoSite,
      autoQuality: requestedAutoQuality,
      autoLabel: requestedAutoLabel,
    });
    const qualityCap = currentQualityCapHeight();
    const matched = autoMatched && qualityCap && (parseQualityHeight(autoMatched.quality) || 0) > qualityCap
      ? (slots
          .filter((s) => s.site === autoMatched.site && s.state !== "failed"
            && (parseQualityHeight(s.quality) || 0) <= qualityCap)
          .sort((a, b) => (parseQualityHeight(b.quality) || 0) - (parseQualityHeight(a.quality) || 0))[0]
        || autoMatched)
      : autoMatched;
    if (!matched) return;
    autoNextTriggeredKeyRef.current = runKey;
    setAutoNextState("attempting");
    void handlePickSlot(matched, true);
  }, [
    requestedAutoPlayNext,
    requestedAutoSite,
    requestedAutoQuality,
    requestedAutoLabel,
    screen,
    checkingAvailability,
    autoNextState,
    slots,
    provider,
    showId,
    series,
    effectiveEpUrl,
    effectiveEpisodeId,
    episodeNumber,
    handlePickSlot,
  ]);

  /* ── RiftPlayer Screen ── */
  if (screen === "player" && sources.length > 0) {
    const activeSlot = selectedSlotKey ? slots.find((s) => s.key === selectedSlotKey) : undefined;
    const rawDlState = activeSlot ? (dlStates[activeSlot.key] || "idle") : "idle";
    const mappedDlState: "idle" | "downloading" | "done" | "error" =
      rawDlState === "fetching" ? "downloading" : rawDlState;
    return (
      <>
        <RewardedAdPrompt />
        <RiftPlayer
          key={`${effectiveEpisodeId || effectiveEpUrl || episodeNumber}-${selectedSlotKey || "default"}`}
          sources={sources}
          title={`${title || ""} · ${season || ""}`}
          episode={episodeNumber}
          totalEps={playerTotalEps}
          posterUrl={posterUrl || undefined}
          episodeItems={episodeList.length > 1
            ? episodeList.map((item, index) => ({
                id: `dubbed-${index}-${item.epId || item.url || item.number}`,
                episode: item.number,
                title: item.title || `الحلقة ${item.number}`,
                subtitle: item.seasonLabel,
                posterUrl: posterUrl || undefined,
                selectIndex: index,
              }))
            : undefined}
          currentEpisodeItemId={currentEpIndex >= 0 && episodeList[currentEpIndex]
            ? `dubbed-${currentEpIndex}-${episodeList[currentEpIndex].epId || episodeList[currentEpIndex].url || episodeList[currentEpIndex].number}`
            : undefined}
          onEpisodeItemSelect={(item) => {
            const target = episodeList[item.selectIndex ?? -1];
            if (target) navigateToEpisode(target, true);
          }}
          initialPosition={resumeTime}
          onToggleOrientation={onToggleOrientation}
          onProgress={onProgress}
          onBack={handleBack}
          onError={retryAfterPlaybackError}
          onNextEpisode={nextEpRef ? () => navigateToEpisode(nextEpRef, true) : undefined}
          onPrevEpisode={prevEpRef ? () => navigateToEpisode(prevEpRef) : undefined}
          onDownloadCurrent={activeSlot ? () => { void handleDownloadSlot(activeSlot, "internal"); } : undefined}
          downloadState={mappedDlState}
          downloadProgress={activeSlot ? (dlProgress[activeSlot.key] ?? 0) : 0}
          downloadQualityLabel={activeSlot?.quality}
          animePlayback
        />
      </>
    );
  }

  const uhdSlots = slots.filter((s) => s.quality === "2160p");
  const fhdSlots = slots.filter((s) => s.quality === "1080p");
  const hdSlots = slots.filter((s) => s.quality === "720p");
  const sdSlots = slots.filter((s) => s.quality === "480p");
  const lowSlots = slots.filter((s) => s.quality === "360p");

  const isLightTheme = !colors.background.startsWith("#0");

  const compactSeason = (() => {
    const raw = String(season || "").trim();
    if (!raw) return isMovieEntry ? "الفيلم" : "";
    const sMatch = raw.match(/(?:\bS|Season\s*|الموسم\s*)(\d{1,2})\b/i);
    if (sMatch) return `الموسم ${parseInt(sMatch[1], 10)}`;
    if (raw.length > 18) return isMovieEntry ? "الفيلم" : "الموسم 1";
    return raw;
  })();

  // 720p first: the default starting quality. Server order inside each
  // group is untouched; higher tiers stay one tap away below it.
  const tierGroups: Array<{ quality: DubbedSlotQuality; label: string; dotColor: string; items: DubbedServerSlot[] }> = [
    { quality: "720p" as const, label: "720P", dotColor: colors.textSecondary, items: hdSlots },
    { quality: "1080p" as const, label: "1080P", dotColor: "#D4AF37", items: fhdSlots },
    { quality: "2160p" as const, label: "4K", dotColor: colors.accent, items: uhdSlots },
    { quality: "480p" as const, label: "480P", dotColor: colors.textMuted, items: sdSlots },
    { quality: "360p" as const, label: "360P", dotColor: isLightTheme ? "#64748B" : "#94a3b8", items: lowSlots },
  ].filter(g => g.items.length > 0);

  /* ── Unified Server Picker Screen (Matching app/watch.tsx) ── */
  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <RewardedAdPrompt />
      {/* ── Header (Matching app/watch.tsx) ── */}
      <View style={[styles.header, { paddingTop: topPad + 6, borderBottomColor: colors.border }]}>
        <Pressable
          onPress={handleBack}
          focusable={tvMode}
          style={({ focused }) => [
            styles.headerBack,
            { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
            tvMode && tvFocusStyle(focused),
          ]}
        >
          <Ionicons name="chevron-forward" size={19} color={colors.textPrimary} />
        </Pressable>

        <View style={styles.headerCenter}>
          <Text style={[styles.headerTitle, { color: colors.textPrimary }]} numberOfLines={1} ellipsizeMode="tail">
            {title}
          </Text>
          <Text style={[styles.headerSub, { color: colors.textMuted }]} numberOfLines={1} ellipsizeMode="tail">
            {compactSeason ? `${compactSeason} · ` : ""}الحلقة {episodeNumber}
          </Text>
        </View>

        <View style={styles.headerLeft}>
          <Pressable
            disabled={!prevEpRef}
            onPress={() => navigateToEpisode(prevEpRef)}
            focusable={tvMode && Boolean(prevEpRef)}
            style={({ focused }) => [
              styles.epNavBtn,
              { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
              !prevEpRef && { opacity: 0.32 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name="chevron-forward" size={12} color={colors.textSecondary} />
            <Text style={[styles.epNavText, { color: colors.textSecondary }]}>السابقة</Text>
          </Pressable>

          <Pressable
            disabled={!nextEpRef}
            onPress={() => navigateToEpisode(nextEpRef)}
            focusable={tvMode && Boolean(nextEpRef)}
            style={({ focused }) => [
              styles.epNavBtn,
              { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
              !nextEpRef && { opacity: 0.32 },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Text style={[styles.epNavText, { color: colors.accent }]}>التالية</Text>
            <Ionicons name="chevron-back" size={12} color={colors.accent} />
          </Pressable>

          <Pressable
            onPress={() => void runAvailabilityQuery()}
            focusable={tvMode}
            style={({ focused }) => [
              styles.headerRefreshBtn,
              { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <Ionicons name="refresh" size={13} color={colors.accent} />
          </Pressable>
        </View>
      </View>

      <ScrollView
        focusable={false}
        contentContainerStyle={styles.pickerContent}
        showsVerticalScrollIndicator={false}
        removeClippedSubviews={false}
      >
        {/* ── Info Card (Matching app/watch.tsx) ── */}
        <View style={[styles.infoCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Pressable onPress={() => posterUrl && setPosterZoomOpen(true)} focusable={tvMode && Boolean(posterUrl)} style={({ focused }) => [styles.infoPosterWrap, tvMode && tvFocusStyle(focused)]}>
            <View style={[styles.infoPosterGlow, { backgroundColor: colors.accentSurface }]} />
            {posterUrl ? (
              <Image
                source={{ uri: posterUrl }}
                style={[styles.posterThumb, { borderColor: colors.accentBorder }]}
                resizeMode="cover"
              />
            ) : (
              <View
                style={[
                  styles.posterThumb,
                  {
                    backgroundColor: colors.accentSurface,
                    borderColor: colors.accentBorder,
                    alignItems: "center",
                    justifyContent: "center",
                  },
                ]}
              >
                <Ionicons name="film-outline" size={24} color={colors.accent} />
              </View>
            )}
          </Pressable>
          <View style={styles.infoMeta}>
            <Pressable onLongPress={async () => { if (await copyTextToClipboard(title)) { setCopiedTitleToast(true); setTimeout(() => setCopiedTitleToast(false), 1800); } }} delayLongPress={320} focusable={false}>
              <Text style={[styles.infoTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                {title}
              </Text>
            </Pressable>
            {compactSeason ? (
              <Text style={[styles.infoSeasonSub, { color: colors.textSecondary }]} numberOfLines={1}>
                {compactSeason}
              </Text>
            ) : null}
            <View style={styles.infoEpRow}>
              <View
                style={[
                  styles.infoEpBadge,
                  { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder },
                ]}
              >
                <Ionicons name="play-circle" size={12} color={colors.accent} />
                <Text style={[styles.infoEpText, { color: colors.accent }]}>
                  {isMovieEntry ? "الفيلم" : `الحلقة ${episodeNumber}`}
                </Text>
              </View>
            </View>
          </View>
        </View>

        {autoNextState === "attempting" && screen === "picker" && (
          <View
            style={[
              styles.dlActiveBanner,
              {
                backgroundColor: colors.accentSurface,
                borderColor: colors.accentBorder,
                flexDirection: ROW_RTL,
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              },
            ]}
          >
            <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 8, flex: 1 }}>
              <ActivityIndicator size={15} color={colors.accent} />
              <Text style={{ color: colors.textPrimary, fontSize: 12, fontFamily: "Cairo_700Bold", flex: 1 }} numberOfLines={1}>
                جارٍ تشغيل الحلقة التالية على نفس السيرفر...
              </Text>
            </View>
            <Pressable
              onPress={() => {
                setAutoNextState("cancelled");
                ctrlRef.current?.abort();
                setSlots((prev) => prev.map((s) => (s.state === "fetching" ? { ...s, state: "available" } : s)));
              }}
              style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, backgroundColor: "rgba(255,255,255,0.08)" }}
            >
              <Text style={{ color: colors.textSecondary, fontSize: 11, fontFamily: "Cairo_700Bold" }}>إلغاء</Text>
            </Pressable>
          </View>
        )}

        {activeEpisodeDownloads.length > 0 && (
          <Pressable
            onPress={() => router.push("/(tabs)/downloads" as any)}
            style={[
              styles.dlActiveBanner,
              {
                backgroundColor: isLightTheme ? "rgba(2, 132, 199, 0.10)" : "rgba(6, 182, 212, 0.14)",
                borderColor: isLightTheme ? "rgba(2, 132, 199, 0.35)" : "rgba(6, 182, 212, 0.40)",
              },
            ]}
          >
            {activeEpisodeDownloads.map((dl) => {
              const pct = Math.max(1, Math.round(dl.progress * 100));
              const sizeText = dl.totalBytes > 0
                ? `${formatFileSize(dl.bytesWritten)} / ${formatFileSize(dl.totalBytes)}`
                : dl.bytesWritten > 0
                  ? `تم تنزيل ${formatFileSize(dl.bytesWritten)}`
                  : "جارٍ تجهيز وتحويل الحلقة...";
              return (
                <View key={dl.id} style={{ gap: 6 }}>
                  <View style={{ flexDirection: ROW_RTL, alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 6, flex: 1 }}>
                      <ActivityIndicator size={14} color={colors.accent} />
                      <Text style={{ color: colors.textPrimary, fontSize: 12, fontFamily: "Cairo_800ExtraBold" }} numberOfLines={1}>
                        جاري تنزيل الحلقة {dl.ep} ({pct}%)
                      </Text>
                    </View>
                    <Text style={{ color: colors.textPrimary, fontSize: 10.5, fontFamily: "Cairo_700Bold" }}>
                      {sizeText} · تنزيلاتي ←
                    </Text>
                  </View>
                  <View style={{ height: 5, borderRadius: 3, backgroundColor: colors.border, overflow: "hidden" }}>
                    <View style={{ height: 5, borderRadius: 3, width: `${pct}%` as any, backgroundColor: colors.accent }} />
                  </View>
                </View>
              );
            })}
          </Pressable>
        )}

        <Text style={[styles.noticeText, { color: colors.textSecondary }]}>
          التوفر مؤشر أولي وليس تأكيداً للتشغيل. عند الاختيار يُجلب رابط الحلقة المطلوب، وتُجرّب الروابط الاحتياطية عند فشل التشغيل.
        </Text>

        {error ? (
          <View style={[styles.errorBanner, { backgroundColor: colors.destructiveSurface, borderColor: colors.destructiveBorder }]}>
            <Ionicons name="alert-circle" size={18} color={colors.destructive} />
            <Text style={[styles.errorBannerText, { color: colors.destructive }]}>{error}</Text>
          </View>
        ) : null}

        {/* ── Smooth Skeleton while initial servers load ── */}
        {checkingAvailability && slots.length === 0 && !error && (
          <ServerSkeletonList rows={3} label="جارٍ تجهيز أسرع السيرفرات…" />
        )}

        {/* ── Watch / Download top segmented bar ── */}
        {slots.length > 0 && (
          <View
            style={{
              flexDirection: ROW_RTL,
              alignItems: "center",
              backgroundColor: colors.card,
              borderColor: colors.border,
              borderWidth: 1,
              borderRadius: 12,
              padding: 4,
              gap: 6,
              marginBottom: 8,
            }}
          >
            <Pressable
              onPress={() => setServerSectionTab("watch")}
              focusable={tvMode}
              accessibilityRole="tab"
              accessibilityState={{ selected: serverSectionTab === "watch" }}
              style={({ focused, pressed }) => [
                {
                  flex: 1,
                  minHeight: tvMode ? 46 : 38,
                  borderRadius: 9,
                  borderWidth: 1,
                  flexDirection: ROW_RTL,
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  paddingHorizontal: 10,
                  backgroundColor: serverSectionTab === "watch" ? colors.accentSurface : "transparent",
                  borderColor: serverSectionTab === "watch" ? colors.accentBorder : "transparent",
                },
                tvMode && tvFocusStyle(focused),
                pressed && { opacity: 0.82 },
              ]}
            >
              <Ionicons
                name="play-circle-outline"
                size={tvMode ? 19 : 16}
                color={serverSectionTab === "watch" ? colors.textPrimary : colors.textSecondary}
              />
              <Text
                style={{
                  color: serverSectionTab === "watch" ? colors.textPrimary : colors.textSecondary,
                  fontSize: tvMode ? 15 : 13,
                  fontFamily: "Cairo_800ExtraBold",
                }}
                numberOfLines={1}
              >
                المشاهدة ({slots.length})
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setServerSectionTab("download")}
              focusable={tvMode}
              accessibilityRole="tab"
              accessibilityState={{ selected: serverSectionTab === "download" }}
              style={({ focused, pressed }) => [
                {
                  flex: 1,
                  minHeight: tvMode ? 46 : 38,
                  borderRadius: 9,
                  borderWidth: 1,
                  flexDirection: ROW_RTL,
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  paddingHorizontal: 10,
                  backgroundColor: serverSectionTab === "download" ? "rgba(2, 132, 199, 0.20)" : "transparent",
                  borderColor: serverSectionTab === "download" ? "rgba(56, 189, 248, 0.48)" : "transparent",
                },
                tvMode && tvFocusStyle(focused),
                pressed && { opacity: 0.82 },
              ]}
            >
              <Ionicons
                name="cloud-download-outline"
                size={tvMode ? 19 : 16}
                color={serverSectionTab === "download" ? "#38bdf8" : colors.textSecondary}
              />
              <Text
                style={{
                  color: serverSectionTab === "download" ? colors.textPrimary : colors.textSecondary,
                  fontSize: tvMode ? 15 : 13,
                  fontFamily: "Cairo_800ExtraBold",
                }}
                numberOfLines={1}
              >
                التحميل ({slots.length})
              </Text>
            </Pressable>
          </View>
        )}

        {/* ── Quality Sections (Matching app/watch.tsx) ── */}
        {serverSectionTab === "watch" && tierGroups.map((group, gIdx) => (
          <SmoothServerGroup key={group.quality} index={gIdx} tvMode={tvMode} animate={!hasReturnedFromPlayerRef.current} style={styles.qualityBlock}>
            <View style={styles.qualityHeader}>
              <Text style={[styles.qualityTitle, { color: group.dotColor }]}>{group.label}</Text>
              <View style={[styles.qualityDot, { backgroundColor: group.dotColor }]} />
            </View>
            <View
              style={[
                styles.serverListCard,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              {group.items.map((slot, idx) => {
                const isBusy = slot.state === "fetching";
                const isFailed = slot.state === "failed";
                const inlineDlState = dlStates[slot.key] ?? "idle";
                const inlineDlProg = dlProgress[slot.key] ?? 0;
                const inlineDlBusy = inlineDlState === "fetching" || inlineDlState === "downloading";
                return (
                  <SmoothServerRow key={slot.key} index={idx} tvMode={tvMode} animate={!hasReturnedFromPlayerRef.current}>
                  <View
                    style={[
                      { flexDirection: "row", alignItems: "center" },
                      idx < group.items.length - 1 && [styles.serverRowBorder, { borderBottomColor: colors.border }],
                    ]}
                  >
                  {!tvMode && (
                    <Pressable
                      onPress={() => void handleDownloadSlotPress(slot)}
                      disabled={inlineDlBusy || inlineDlState === "done"}
                      accessibilityRole="button"
                      accessibilityLabel={`تحميل السيرفر ${slot.shortName}`}
                      hitSlop={6}
                      style={({ pressed }) => [
                        {
                          marginLeft: 10,
                          width: inlineDlState === "downloading" ? 46 : 36,
                          height: 36,
                          borderRadius: 9,
                          borderWidth: 1,
                          alignItems: "center",
                          justifyContent: "center",
                          backgroundColor:
                            inlineDlState === "done"
                              ? "rgba(46, 158, 107, 0.16)"
                              : inlineDlState === "error"
                                ? "rgba(239, 68, 68, 0.16)"
                                : "rgba(2, 132, 199, 0.16)",
                          borderColor:
                            inlineDlState === "done"
                              ? "rgba(46, 158, 107, 0.40)"
                              : inlineDlState === "error"
                                ? "rgba(239, 68, 68, 0.42)"
                                : "rgba(56, 189, 248, 0.36)",
                          opacity: pressed && !inlineDlBusy && inlineDlState !== "done" ? 0.75 : 1,
                          flexShrink: 0,
                        },
                      ]}
                    >
                      {inlineDlState === "fetching" ? (
                        <ActivityIndicator size={14} color="#38bdf8" />
                      ) : inlineDlState === "downloading" ? (
                        <Text style={{ color: "#38bdf8", fontSize: 10, fontFamily: "Cairo_800ExtraBold" }}>
                          {Math.max(1, inlineDlProg)}%
                        </Text>
                      ) : inlineDlState === "done" ? (
                        <Ionicons name="checkmark" size={17} color="#2E9E6B" />
                      ) : inlineDlState === "error" ? (
                        <Ionicons name="refresh" size={16} color="#f87171" />
                      ) : (
                        <Ionicons name="arrow-down-outline" size={17} color="#38bdf8" />
                      )}
                    </Pressable>
                  )}
                  <Pressable
                    onPress={() => void handlePickSlot(slot)}
                    disabled={isBusy}
                    focusable={tvMode}
                    style={({ focused, pressed }) => [
                      styles.serverRow,
                      { flex: 1 },
                      !tvMode && { paddingLeft: 8 },
                      tvMode && tvFocusStyle(focused),
                      pressed && { opacity: 0.75 },
                    ]}
                  >
                    <View style={styles.webRowActions}>
                      <View style={[styles.playActionPill, { backgroundColor: colors.textPrimary }]}>
                        {slot.state === "fetching" ? (
                          <ActivityIndicator size={13} color={colors.background} />
                        ) : (
                          <>
                            <Ionicons name="play" size={11} color={colors.background} />
                            <Text style={[styles.playActionText, { color: colors.background }]}>تشغيل</Text>
                          </>
                        )}
                      </View>
                    </View>
                    <View style={styles.serverRightInfo}>
                      <Text
                        style={[
                          styles.serverRowTitle,
                          { color: isFailed ? colors.destructive : colors.textPrimary },
                        ]}
                        numberOfLines={1}
                      >
                        السيرفر {slot.shortName}
                      </Text>
                      {checkingAvailability ? (
                        <ActivityIndicator size={10} color={colors.accent} />
                      ) : (
                        <View
                          style={[
                            styles.statusDot,
                            { backgroundColor: isFailed ? colors.destructive : "#2E9E6B" },
                          ]}
                        />
                      )}
                    </View>
                  </Pressable>
                  </View>
                  </SmoothServerRow>
                );
              })}
            </View>
          </SmoothServerGroup>
        ))}

        {/* ── Download Servers Section (سيرفرات التحميل المباشر) ── */}
        {serverSectionTab === "download" && slots.length > 0 && (
          <View
            style={[
              styles.dlSection,
              { marginTop: 4 },
              {
                backgroundColor: colors.card,
                borderColor: isLightTheme ? "rgba(2, 132, 199, 0.30)" : "rgba(6, 182, 212, 0.24)",
              },
            ]}
          >
            <View style={styles.dlSectionHeader}>
              <View style={styles.dlHeaderTitleWrap}>
                <View
                  style={[
                    styles.dlHeaderIcon,
                    {
                      backgroundColor: isLightTheme ? "rgba(2, 132, 199, 0.10)" : "rgba(6, 182, 212, 0.14)",
                      borderColor: isLightTheme ? "rgba(2, 132, 199, 0.28)" : "rgba(6, 182, 212, 0.35)",
                    },
                  ]}
                >
                  <Ionicons name="cloud-download-outline" size={18} color={colors.accent} />
                </View>
                <View style={styles.dlHeaderTexts}>
                  <Text style={[styles.dlSectionTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                    سيرفرات التحميل المباشر
                  </Text>
                  <Text style={[styles.dlSectionSub, { color: colors.textSecondary }]} numberOfLines={1}>
                    تحميل مباشر سريع للحلقة المدبلجة يعمل في الخلفية
                  </Text>
                </View>
              </View>
              <View
                style={[
                  styles.dlCountBadge,
                  {
                    backgroundColor: isLightTheme ? "rgba(2, 132, 199, 0.10)" : "rgba(6, 182, 212, 0.14)",
                    borderColor: isLightTheme ? "rgba(2, 132, 199, 0.28)" : "rgba(6, 182, 212, 0.30)",
                  },
                ]}
              >
                <Text style={[styles.dlCountBadgeText, { color: colors.textPrimary }]}>
                  {slots.length} سيرفر
                </Text>
              </View>
            </View>

            <View
              style={[
                styles.dlCardsContainer,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                },
              ]}
            >
              {slots.map((slot, idx) => {
                const dlState = dlStates[slot.key] ?? "idle";
                const prog = dlProgress[slot.key] ?? 0;
                const isBusy = dlState === "fetching" || dlState === "downloading";
                const qColor =
                  slot.quality === "1080p"
                    ? "#D4AF37"
                    : colors.textSecondary;
                return (
                  <Pressable
                    key={`dl-${slot.key}`}
                    onPress={() => void handleDownloadSlotPress(slot)}
                    disabled={isBusy || dlState === "done"}
                    focusable={tvMode}
                    style={({ focused, pressed }) => [
                      styles.dlRow,
                      idx < slots.length - 1 && [styles.serverRowBorder, { borderBottomColor: colors.border }],
                      tvMode && tvFocusStyle(focused),
                      pressed && { opacity: 0.78 },
                    ]}
                  >
                    <View style={styles.webRowActions}>
                      <View
                        style={[
                          styles.dlActionBtn,
                          dlState === "done" && styles.dlActionBtnDone,
                          dlState === "error" && styles.dlActionBtnError,
                        ]}
                      >
                        {isBusy ? (
                          <>
                            <ActivityIndicator size={13} color="#ffffff" />
                            <Text style={styles.dlActionBtnText}>
                              {dlState === "downloading" ? `${Math.max(1, prog)}%` : "جاري..."}
                            </Text>
                          </>
                        ) : dlState === "done" ? (
                          <>
                            <Ionicons name="checkmark-circle" size={14} color="#ffffff" />
                            <Text style={styles.dlActionBtnText}>مكتمل</Text>
                          </>
                        ) : dlState === "error" ? (
                          <>
                            <Ionicons name="refresh" size={14} color="#ffffff" />
                            <Text style={styles.dlActionBtnText}>إعادة</Text>
                          </>
                        ) : (
                          <>
                            <Ionicons name="download-outline" size={14} color="#ffffff" />
                            <Text style={styles.dlActionBtnText}>تنزيل</Text>
                          </>
                        )}
                      </View>
                    </View>

                    <View style={styles.dlRightInfo}>
                      <View
                        style={[
                          styles.dlQualityTag,
                          { borderColor: `${qColor}44`, backgroundColor: `${qColor}18` },
                        ]}
                      >
                        <Text style={[styles.dlQualityTagText, { color: qColor }]}>
                          {slot.quality.toUpperCase()}
                        </Text>
                      </View>
                      <Text
                        style={[styles.dlServerName, { color: colors.textPrimary }]}
                        numberOfLines={1}
                      >
                        السيرفر {slot.shortName}
                      </Text>
                      <View
                        style={[
                          styles.dlTagBadge,
                          {
                            backgroundColor: isLightTheme ? "rgba(2, 132, 199, 0.10)" : "rgba(6, 182, 212, 0.14)",
                            borderColor: isLightTheme ? "rgba(2, 132, 199, 0.28)" : "rgba(6, 182, 212, 0.32)",
                          },
                        ]}
                      >
                        <Text style={{ color: colors.textPrimary, fontSize: 10, fontFamily: "Cairo_800ExtraBold" }}>
                          {slot.badge || slot.shortName}
                        </Text>
                      </View>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
        )}
      </ScrollView>
      {resolvingClientExtract && (
        <HiddenResolverWebView
          key={`${resolvingClientExtract.slot.key}-${resolvingClientExtract.descriptor.embedUrl}`}
          pageUrl={resolvingClientExtract.descriptor.embedUrl}
          refererOverride={resolvingClientExtract.descriptor.referer}
          onResolved={(stream: ResolvedStream) => {
            const active = resolvingClientExtract;
            setResolvingClientExtract(null);
            if (!mountedRef.current) return;
            setSlots((prev) =>
              prev.map((s) => (s.key === active.slot.key ? { ...s, state: "available" } : s)),
            );
            const badge = isDirectStreamActive()
              ? ` · ${getDeliveryBadge(stream.url, "client-extract").badgeLabel}`
              : "";
            const contentType = stream.type === "hls" || /\.m3u8(?:[?#]|$)/i.test(stream.url) ? "hls" : "progressive";
            setSources([
              buildDeterministicPlayerSource({
                url: stream.url,
                contentType,
                headers: stream.headers,
                baseUrl: getBaseUrl(),
                deliveryMode: "client-extract",
                site: active.slot.site,
                provider: isAzSource ? "az" : isSd2Source ? "sd2" : isCarateenSource ? provider : "arabic-toons",
                label: active.slot.label + badge,
                quality: active.slot.quality === "2160p" ? "4K UHD" : active.slot.quality === "1080p" ? "1080p FHD" : active.slot.quality === "720p" ? "720p HD" : active.slot.quality.toUpperCase(),
              }),
            ]);
            setScreen("player");
          }}
          onFailed={() => {
            const active = resolvingClientExtract;
            setResolvingClientExtract(null);
            if (!mountedRef.current) return;
            failedSlotKeysRef.current.add(active.slot.key);
            setSlots((prev) =>
              prev.map((s) => (s.key === active.slot.key ? { ...s, state: "failed" } : s)),
            );
            const nextSlot = pickDowngradeFirstSlot(slotsRef.current, failedSlotKeysRef.current, active.slot);
            if (nextSlot) {
              setError("تعذّر استخراج رابط الحلقة من هذا السيرفر — جارٍ تجربة سيرفر آخر تلقائياً...");
              void handlePickSlot(nextSlot, true, true);
            } else {
              setError(lastAzErrorRef.current || "تعذّر استخراج رابط الحلقة من السيرفرات المتاحة — أعد المحاولة بعد قليل");
            }
          }}
        />
      )}
      <PosterZoomModal visible={posterZoomOpen} uri={posterUrl || null} title={title} onClose={() => setPosterZoomOpen(false)} />
      {copiedTitleToast ? (
        <View style={{ position: "absolute", bottom: Math.max(insets.bottom, 20) + 20, alignSelf: "center", flexDirection: ROW_RTL, alignItems: "center", gap: 7, backgroundColor: "rgba(15,23,42,0.95)", borderWidth: 1, borderColor: "rgba(16,185,129,0.45)", paddingHorizontal: 14, paddingVertical: 9, borderRadius: 12 }}>
          <Ionicons name="checkmark-circle" size={15} color="#2E9E6B" />
          <Text style={{ color: "#fff", fontSize: 12, fontFamily: "Cairo_700Bold" }}>تم نسخ الاسم إلى الحافظة</Text>
        </View>
      ) : null}
      {!tvMode && (
        <DownloadMethodModal
          visible={Boolean(pendingAdmSlot)}
          serverLabel={pendingAdmSlot ? `السيرفر ${pendingAdmSlot.shortName}` : undefined}
          qualityLabel={pendingAdmSlot ? pendingAdmSlot.quality.toUpperCase() : undefined}
          onClose={() => setPendingAdmSlot(null)}
          onChooseInternal={() => {
            const picked = pendingAdmSlot;
            setPendingAdmSlot(null);
            if (picked) void handleDownloadSlot(picked, "internal");
          }}
          onChooseAdm={() => {
            const picked = pendingAdmSlot;
            setPendingAdmSlot(null);
            if (picked) void handleDownloadSlot(picked, "adm");
          }}
          onChooseOneDm={() => {
            const picked = pendingAdmSlot;
            setPendingAdmSlot(null);
            if (picked) void handleDownloadSlot(picked, "1dm");
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    paddingHorizontal: 12,
    paddingBottom: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  headerBack: {
    width: 36,
    height: 36,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  headerCenter: {
    flex: 1,
    minWidth: 0,
    alignItems: ALIGN_RIGHT,
  },
  headerTitle: {
    fontSize: 13,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
  },
  headerSub: {
    fontSize: 10,
    fontFamily: "Cairo_400Regular",
    textAlign: "right",
  },
  headerLeft: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 5,
    flexShrink: 0,
  },
  epNavBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 3,
    height: 32,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 8,
    justifyContent: "center",
  },
  epNavText: {
    fontSize: 10,
    fontFamily: "Cairo_700Bold",
  },
  headerRefreshBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  pickerContent: {
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 80,
    gap: 8,
  },
  infoCard: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 11,
    padding: 10,
    borderRadius: 15,
    borderWidth: 1,
  },
  infoPosterWrap: {
    width: 56,
    height: 80,
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
  },
  infoPosterGlow: {
    position: "absolute",
    width: 62,
    height: 86,
    borderRadius: 14,
  },
  posterThumb: {
    width: 56,
    height: 80,
    borderRadius: 10,
    borderWidth: 1,
  },
  infoMeta: {
    flex: 1,
    minWidth: 0,
    gap: 6,
    paddingTop: 1,
    alignItems: ALIGN_RIGHT,
  },
  infoTitle: {
    fontSize: 15,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
    lineHeight: 22,
    width: "100%",
  },
  infoSeasonSub: {
    fontSize: 12,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
    width: "100%",
  },
  infoEpRow: {
    flexDirection: ROW_RTL,
    gap: 8,
    flexWrap: "wrap",
  },
  infoEpBadge: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 5,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  infoEpText: {
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
  },
  noticeText: {
    fontSize: 10.5,
    lineHeight: 16,
    fontFamily: "Cairo_400Regular",
    textAlign: "center",
  },
  errorBanner: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 8,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  errorBannerText: {
    flex: 1,
    fontSize: 12,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
  },
  qualityBlock: {
    gap: 8,
  },
  qualityHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
    paddingHorizontal: 4,
  },
  qualityDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  qualityTitle: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },
  serverListCard: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
  },
  serverRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  serverRowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  webRowActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  playActionPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: "#F4F4F6",
  },
  playActionText: {
    color: "#ffffff",
    fontSize: 12,
    fontFamily: "Cairo_700Bold",
  },
  serverRightInfo: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
  serverRowTitle: {
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dlActiveBanner: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    gap: 8,
  },
  dlSection: {
    marginTop: 6,
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  dlSectionHeader: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  dlHeaderTitleWrap: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 10,
    flex: 1,
    minWidth: 0,
  },
  dlHeaderIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  dlHeaderTexts: {
    flex: 1,
    minWidth: 0,
    alignItems: ALIGN_RIGHT,
  },
  dlSectionTitle: {
    fontSize: 13.5,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "right",
    width: "100%",
  },
  dlSectionSub: {
    fontSize: 10,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
    width: "100%",
  },
  dlCountBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    flexShrink: 0,
  },
  dlCountBadgeText: {
    fontSize: 10,
    fontFamily: "Cairo_700Bold",
  },
  dlCardsContainer: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
  },
  dlRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 54,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  dlActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    minWidth: 92,
    height: 36,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: "#0284c7",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.22)",
  },
  dlActionBtnDone: {
    backgroundColor: "#059669",
    borderColor: "rgba(46,158,107,0.45)",
  },
  dlActionBtnError: {
    backgroundColor: "#dc2626",
    borderColor: "#f87171",
  },
  dlActionBtnText: {
    color: "#ffffff",
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
  },
  dlRightInfo: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
  dlQualityTag: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 7,
    borderWidth: 1,
  },
  dlQualityTagText: {
    fontSize: 10,
    fontFamily: "Cairo_800ExtraBold",
  },
  dlServerName: {
    fontSize: 12.5,
    fontFamily: "Cairo_700Bold",
    textAlign: "right",
    flexShrink: 1,
  },
  dlTagBadge: {
    width: 30,
    height: 30,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
});
