/**
 * RiftPlayer v5 — مشغل نوفا موبايل الزجاجي
 * مطابق لمشغّل الويب Glassy v5 بالكامل:
 * ترجمة + إعدادات ترجمة كاملة + قفل + تدوير + لقطة شاشة + زر إغلاق
 * سحب شريط + إيماءات + تخطي + سرعة + وضع عرض
 */
import { Ionicons, MaterialCommunityIcons, MaterialIcons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import * as ScreenOrientation from "expo-screen-orientation";
import { StatusBar } from "expo-status-bar";
import { useVideoPlayer, VideoView, type BufferOptions } from "expo-video";
import {
  NovaMedia3View,
  isNovaMedia3Available,
  isNovaMedia3SurfaceViewSupported,
  useNovaMedia3Player,
  type NovaMedia3ViewProps,
} from "@/lib/nova-media3";
import { isIsolatedPlayerAvailable, openIsolatedPlayer } from "@/lib/isolatedPlayer";
import {
  beginPlayerLaunchGuard,
  markPlayerLaunchOutcome,
  markPlayerLaunchReady,
} from "@/utils/playerLaunchGuard";
import * as Brightness from "expo-brightness";
import { VolumeManager } from "../lib/volume-manager";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator, Alert, Animated, AppState, DeviceEventEmitter, Dimensions, Easing, I18nManager, InteractionManager, Linking, Platform,
  BackHandler, findNodeHandle, PanResponder, Pressable as RNPressable, ScrollView, StyleSheet, Text, View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system";
import { convertSubtitleToVtt, normalizeAndSortSubtitleCues } from "@/utils/donghuaLogic.mjs";
import { getAutoNextSameServer, setAutoNextSameServer, subscribeAutoNextSameServer } from "@/utils/autoNextSetting";
import {
  findActiveSubtitleCue,
  resolveStableSubtitleTime,
  resolveDoubleTapSide,
  evaluatePlayerTap,
  resolveTvBackAction,
  isTvProgressBarFocused,
  resolveTvRingSeekDirection,
  computeTvSeekStep,
  shouldAcceptTvSeekEvent,
  getTvSeekCommitDelayMs,
  isRemoteVolumeKeyCode,
  shouldSyncVolumeChangeInPlayer,
} from "@/utils/playerUxLogic.mjs";
import {
  getHybridBufferProfile,
  resolveHybridLoadTimeoutMs,
  resolveHybridStallTimings,
  shouldPromoteOnRebufferBurst,
  type ProxyFallbackDescriptor,
} from "@/utils/hybridStreamLogic.mjs";
import { evaluateStallAction, shouldMonitorPlaybackStall } from "@/utils/playbackStallGuard.mjs";
import { getBaseUrl } from "@/utils/api";
import { downloadSubtitleFilesWithFeedback, subtitleFileCandidatesFor } from "@/utils/subtitleFileDownload";
import { logPlayerError } from "@/utils/crashLogger";
import {
  capSubtitleCues,
  hasLocalPlaybackSource,
  isBlackScreenSurfaceDevice,
  resolveBlackScreenSurfaceRoute,
  isOpenSubtitlesDirectUrl,
  resolveForwardBufferSeconds,
  resolvePlayerEngine,
  resolveMaxBufferBytes,
  shouldAllowAutoSourceSwitch,
  resolvePlayerSurfaceType,
  resolveTabletBlackScreenAction,
  resolveSubtitleFetchUrl,
  shouldApplyBufferOptionsBeforeReplace,
  shouldDeferPlayerSurfaceMount,
  shouldFetchSubtitleTracks,
  shouldLogPlayerErrorOnce,
  shouldPreferIsolatedNote10Player,
  shouldPreferIsolatedTabletPlayer,
  shouldReplaceNativeSource,
  toNovaMedia3Url,
  type PlayerEngine,
} from "@/utils/playerCrashGuardLogic.mjs";
import { shouldReleasePendingSeek } from "@/utils/novaMedia3ProgressLogic.mjs";
import { canAdvanceToNextEpisode } from "@/utils/nextEpisodeLogic.mjs";
import { secureFetch, getAuthToken, peekCachedAuthToken, refreshAuthToken } from "@/utils/secureApi";
import { withMediaToken, shouldRetryWithFreshToken } from "@/utils/mediaTokenLogic.mjs";
import { getLastNativeTvFocusTag, hasNativeTvKeyBridge, isNativeTvRingActive, TvPressable, useTvMetrics } from "@/utils/tv";
import { useColors } from "@/hooks/useColors";
import { usePlayerContentFit, usePlayerStyle } from "@/utils/playerThemeStore";
import {
  clearSmartSleepEpisodes,
  consumeEpisodeSleepTimer,
  formatSleepMinutesLabel,
  getSmartSleepEpisodes,
  setSmartSleepEpisodes,
} from "@/utils/sleepTimerStore";
import { PartyOverlayModal, usePartyRoom, type PartyNavParams, type PartyRoom } from "./PartyOverlayModal";
import { EpisodePanel, type EpisodePanelItem } from "./EpisodePanel";
import { canShowEpisodePanel } from "@/utils/episodePanelLogic.mjs";
import { recordAnimeWatchedForBadges } from "@/utils/achievements";
import {
  buildSkipScopeKey,
  computeEffectiveSkipTarget,
  decideSkipConfirmation,
  isDuplicateSkipPress,
  isSkipInRange,
  isSkipKeyframeLanded,
  resolveSkipTimes,
  shouldRemoteOkSkip,
  validateSkipInterval,
} from "@/lib/skipTimes.mjs";

const { width: W, height: H } = Dimensions.get("window");
const PLAYER_CONTROL_ICON = "rgba(255,255,255,0.90)";
const PLAYER_ACTIVE_ICON = "#fda4af";
const PLAYER_MUTED_ICON = "#fca5a5";
const PLAYER_CONTROL_LABEL = "rgba(255,255,255,0.80)";
// Keep the existing player controls in one place while making every control
// visible to Android TV's D-pad focus engine.
const Pressable = TvPressable;

/* ─── Types ─── */
export type PlayerSource = {
  url: string;
  label: string;
  quality?: string;
  contentType?: "hls" | "progressive";
  site?: string;
  subtitleUrl?: string;
  isArabic?: boolean;
  /** المزوّد يحتاج ترجمة ذكية تلقائية (مصدر ياباني بدون ترجمة عربية مدمجة) */
  wantsSmartSub?: boolean;
  /**
   * HTTP headers مخصّصة (Referer/Origin) تُرسَل مع كل طلب عبر ExoPlayer/AVPlayer.
   * ضرورية لـ CDN تتحقق من Referer حين تذهب الـ segments مباشرةً (mobile=1).
   */
  headers?: Record<string, string>;
  /** أوقات تخطي المقدمة/النهاية التي أعادها مزود المصدر نفسه. */
  skipIntro?: { start: number; end: number };
  skipOutro?: { start: number; end: number };
  /** مسار خادم احتياطي صامت (لا يُستدعى إلا عند فشل أو بطء البث المباشر) */
  proxyFallback?: ProxyFallbackDescriptor;
};

type SeekRecoveryState = {
  target: number;
  retries: number;
  restorePending: boolean;
};

type NovaVideoSource = string | {
  uri: string;
  /**
   * expo-video otherwise infers a proxy URL as progressive media because the
   * encrypted query no longer exposes the upstream `.m3u8` suffix.
   */
  contentType?: "hls" | "progressive";
  /** Provider headers are needed by signed CDNs on direct mobile playback. */
  headers?: Record<string, string>;
};

function isHlsSourceUrl(url: string, contentType?: PlayerSource["contentType"]): boolean {
  if (contentType === "hls") return true;
  if (contentType === "progressive") return false;
  const lower = url.toLowerCase();
  return (
    /\.m3u8(?:[?#]|$)/i.test(lower) ||
    lower.includes("/api/anime/hls-proxy") ||
    lower.includes("/proxy/hls") ||
    /\/(?:hls|playlist)(?:\/|[?#]|$)/i.test(lower)
  );
}

function isProgressiveSourceUrl(url: string, contentType?: PlayerSource["contentType"]): boolean {
  if (contentType === "progressive") return true;
  if (contentType === "hls") return false;
  const lower = url.toLowerCase();
  return (
    /\.(?:mp4|m4v|webm|mov|ts)(?:[?#]|$)/i.test(lower) ||
    lower.includes("/api/dubbed/stream") ||
    lower.includes("/api/aw-dubbed/mf-stream") ||
    lower.includes("/api/anime/video-proxy") ||
    lower.includes("pixeldrain.com/api/file/")
  );
}

function toExpoVideoSource(source: PlayerSource | undefined, mediaToken?: string | null): NovaVideoSource | null {
  if (!source?.url) return null;
  if (/^(?:file|content):\/\//i.test(source.url)) {
    return { uri: source.url, contentType: "progressive" as const };
  }
  const hls = isHlsSourceUrl(source.url, source.contentType);
  const progressive = !hls && isProgressiveSourceUrl(source.url, source.contentType);
  return hls || progressive || source.headers
    ? {
        uri: withMediaToken(source.url, mediaToken, getBaseUrl()),
        ...(hls ? { contentType: "hls" as const } : {}),
        ...(progressive ? { contentType: "progressive" as const } : {}),
        ...(source.headers ? { headers: source.headers } : {}),
      }
    : withMediaToken(source.url, mediaToken, getBaseUrl());
}

function playbackTraceIdFromUrl(url: string | undefined): string {
  if (!url) return "";
  try {
    const trace = new URL(url).searchParams.get("trace") || "";
    return /^[a-z0-9_-]{8,36}$/i.test(trace) ? trace : "";
  } catch {
    return "";
  }
}

function logPlaybackStage(url: string | undefined, stage: string, detail = ""): void {
  const trace = playbackTraceIdFromUrl(url);
  if (!trace) return;
  const safeDetail = detail ? ` ${detail.replace(/[^a-zA-Z0-9_=.:-]/g, "").slice(0, 80)}` : "";
  console.info(`[playback-trace] id=${trace} component=player stage=${stage}${safeDetail}`);
}

function getPlaybackBufferOptions(
  _animePlayback: boolean,
  isTablet = false,
  tvMode = false,
): BufferOptions {
  return {
    ...getHybridBufferProfile(),
    // Pad6-class tablets: 45s of forward buffer on a large surface is heavy
    // native memory; 20s still rides out dips. Phone/TV keep 45s.
    preferredForwardBufferDuration: resolveForwardBufferSeconds({ isTablet, tvMode }),
    // Duration alone is unbounded memory at high bitrates and can kill
    // low-RAM phones silently; cap bytes too (ordinary bitrates unaffected).
    maxBufferBytes: resolveMaxBufferBytes({ isTablet, tvMode }),
    prioritizeTimeOverSizeThreshold: false,
  };
}

/** Never pass malformed URLs into the native player.
 *  Some Media3/AVPlayer versions crash before emitting statusChange(error)
 *  when the source is empty, relative, or otherwise not an HTTP URL.
 *  ملاحظة: file:// مسموح — يُستخدم لتشغيل الحلقات المحمَّلة محلياً.
 */
export function isValidPlayerSourceUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    // Local file — valid on mobile (pathname كافٍ، hostname فارغ)
    if (parsed.protocol === "file:") return !!parsed.pathname;
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && !!parsed.hostname;
  } catch {
    return false;
  }
}

export interface SubCue { start: number; end: number; text: string }

export interface SubSettings {
  fontSize: number;
  color: string;
  bgOpacity: number;
  bold: boolean;
  extraBold: boolean;
  position: "top" | "center" | "bottom";
  /** Pixel adjustment inside the selected position; negative = higher. */
  verticalOffset: number;
  fontFamily?: "Cairo" | "System";
  shadowLevel?: "none" | "light" | "heavy";
}

type Props = {
  sources: PlayerSource[];
  initialSourceIndex?: number;
  title?: string;
  episode?: number;
  anilistId?: number;
  onBack: () => void;
  /** Watch routes own phone orientation; standalone player surfaces use the local fallback. */
  onToggleOrientation?: (nextPortrait?: boolean) => void;
  onNextEpisode?: () => void;
  onPrevEpisode?: () => void;
  onPreviousEpisode?: () => void;
  onEpisodeSelect?: (ep: number) => void;
  /** قائمة حلقات اختيارية للوحة الجانبية؛ عند غيابها تُبنى من totalEps. */
  episodeItems?: EpisodePanelItem[];
  /** اختيار عنصر كامل (يلزم للمدبلج/StarDima حيث يتكرر رقم الحلقة بين المواسم). */
  onEpisodeItemSelect?: (item: EpisodePanelItem) => void;
  currentEpisodeItemId?: string;
  posterUrl?: string;
  partyNavParams?: PartyNavParams;
  onPartyEpisodeChange?: (ep: number) => void;
  onPartyNavigateRoom?: (room: PartyRoom) => void;
  onProgress?: (pos: number, dur: number) => void;
  initialPosition?: number;
  skipIntro?: { start: number; end: number };
  skipOutro?: { start: number; end: number };
  subCues?: SubCue[];
  subEnabled?: boolean;
  autoPlayNext?: boolean;
  totalEps?: number;
  totalEpisodes?: number;
  episodeTitle?: string;
  /** يُستدعى عند فشل جميع المصادر المتاحة */
  onError?: () => void;
  /** Use anime-specific buffering and seek handling; other catalogs stay unchanged. */
  animePlayback?: boolean;
  /** تنزيل الحلقة الحالية داخلياً بنفس السيرفر والجودة المشغّلة حالياً */
  onDownloadCurrent?: () => void;
  /** حالة تنزيل المصدر النشط حالياً */
  downloadState?: "idle" | "downloading" | "done" | "error";
  /** نسبة تقدّم التنزيل (0..100 أو 0..1) */
  downloadProgress?: number;
  /** وسم الجودة/السيرفر لعرضه في إشعار بدء التنزيل */
  downloadQualityLabel?: string;
  /** زر ذكي يظهر بعد انتهاء الحلقة للانتقال مباشرة إلى الفصل المقابل في المانجا/المانهوا */
  mangaBridge?: {
    title: string;
    chapter?: number | null;
    mediaKind?: string;
    chapterNote?: string;
    onOpen: () => void;
  } | null;
  /** Overlay opaque backdrop and raise bottom offset slightly when source has burned-in Chinese subs. */
  hardsubOverlap?: boolean;
};

/**
 * A TV-only native view can fail during React rendering when an APK has a
 * stale/missing native module. Keep that failure local to the watch screen so
 * the app shell and the rest of the TV navigation remain usable.
 */
/* هذه المصادر لا يجب أن تظهر معها ترجمة تلقائية أو ترجمة محفوظة من مصدر آخر. */
const SUBTITLE_DISABLED_SITES = new Set([
  "animeify", "af",
  "animewitcher", "aw",
  "sanime", "sa",
  "anifox", "fx",
  "anime4up2_hard", "ad 1", "ad1",
  "anslayer", "as",
  "stardima_catalog",
  "animerift_cr2", "cr2", "ax",
  "animerift_bbz", "bbz", "nv",
  "animerift_cr2_dub", "cr2 dub",
]);

function subtitlesDisabledForSite(site?: string): boolean {
  return SUBTITLE_DISABLED_SITES.has(String(site || "").trim().toLowerCase());
}

/* ─── Constants ─── */
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
// Watch routes remount RiftPlayer between episodes; retain the user's choice
// for the next native player created in this app session.
let preferredPlaybackSpeed = 1;

const FONT_SIZES = [
  { sz: 14, label: "ص", name: "صغير" },
  { sz: 17, label: "م", name: "متوسط" },
  { sz: 20, label: "ك", name: "كبير" },
  { sz: 24, label: "ك+", name: "كبير جدًا" },
  { sz: 28, label: "ض", name: "ضخم" },
  { sz: 32, label: "ع", name: "عملاق" },
];

const SUB_COLORS = [
  { v: "#ffffff", label: "أبيض" },
  { v: "#fde047", label: "ذهبي" },
  { v: "#67e8f9", label: "سماوي" },
  { v: "#86efac", label: "أخضر" },
  { v: "#fca5a5", label: "وردي" },
];

const SUB_POSITIONS = [
  { v: "top"    as const, label: "أعلى",  icon: "↑" },
  { v: "center" as const, label: "وسط",   icon: "⊡" },
  { v: "bottom" as const, label: "أسفل",  icon: "↓" },
];

const DEFAULT_SUB_SETTINGS: SubSettings = {
  fontSize: 18,
  color: "#ffffff",
  bgOpacity: 0.35,
  bold: true,
  extraBold: false,
  position: "bottom",
  verticalOffset: 0,
  fontFamily: "Cairo",
  shadowLevel: "heavy",
};

const QUALITY_COLOR: Record<string, string> = {
  "1080p FHD": "#fbbf24",
  "720p HD":   "#34d399",
  "360p SD":   "#94a3b8",
};
const Q_SHORT: Record<string, string> = {
  "1080p FHD": "FHD",
  "720p HD":   "HD",
  "360p SD":   "SD",
};

function fmtTime(secs: number): string {
  if (!secs || isNaN(secs)) return "0:00";
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * Binary search for active subtitle cue — O(log n).
 * Vidstack technique applied to React Native: cues pre-sorted once,
 * bisect replaces linear find() for 60fps subtitle loop.
 */
function bisectCue(cues: SubCue[], ct: number): SubCue | null {
  let lo = 0, hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= ct) lo = mid + 1;
    else hi = mid - 1;
  }
  if (hi >= 0 && cues[hi].end >= ct) return cues[hi];
  return null;
}

/* ─── VTT Parser ─── */
function parseVTTTime(s: string): number {
  const parts = s.replace(",", ".").split(":");
  let sec = 0;
  for (const p of parts) sec = sec * 60 + parseFloat(p);
  return isNaN(sec) ? 0 : sec;
}

/* ─── Merge + sort subtitle cue arrays by start time ─── */
function _hasCompleteArabicCoverage(cues: SubCue[]): boolean {
  if (!cues.length) return false;
  let dialogue = 0;
  let enOnly = 0;
  for (const c of cues) {
    const t = String(c.text || "").trim();
    if (!t || t.length < 3) continue;
    const hasAr = /[؀-ۿ]/.test(t);
    const hasEn = /[A-Za-z]{3,}/.test(t);
    if (!hasAr && !hasEn) continue;
    dialogue++;
    if (hasEn && !hasAr) enOnly++;
  }
  if (dialogue < 10) return true;
  return !(enOnly >= 10 && enOnly / dialogue >= 0.18);
}

function _mergeCues(existing: SubCue[], incoming: SubCue[]): SubCue[] {
  return capSubtitleCues(normalizeAndSortSubtitleCues([...existing, ...incoming]));
}

/**
 * Fetch translated subtitles progressively via /translate-vtt-stream SSE.
 * Uses fetch + ReadableStream (works in React Native / Expo).
 * Calls onChunk for each arriving batch of cues.
 * Returns total cue count when done.
 */
async function _fetchStreamedSubtitles(
  url: string,
  onChunk: (cues: SubCue[]) => void,
  signal?: AbortSignal,
): Promise<number> {
  const streamUrl = url.includes("/translate-vtt-stream")
    ? url
    : url.replace("/translate-vtt?", "/translate-vtt-stream?");

  const r = await fetch(streamUrl, {
    headers: { Accept: "text/event-stream,application/json,text/vtt,text/plain,*/*" },
    signal: signal ?? AbortSignal.timeout(90_000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);

  const reader = r.body?.getReader();
  if (!reader) {
    // Fallback: read body as text and treat as single chunk
    const text = await r.text();
    try {
      const lines = text.split("\n");
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const msg = JSON.parse(line.slice(6)) as { type: string; cues?: any[]; totalCues?: number };
        if (msg.type === "chunk" && msg.cues?.length) {
          const parsed = msg.cues.map((c: any) => {
            const pts = (c.timing || "").split("-->");
            return { start: parseVTTTime((pts[0] || "").trim()), end: parseVTTTime((pts[1] || "").trim()), text: (c.text || "").trim() };
          }).filter((c: SubCue) => c.start < c.end && c.text.length > 0);
          if (parsed.length) onChunk(parsed);
        } else if (msg.type === "done") return msg.totalCues ?? 0;
      }
    } catch {}
    return 0;
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let total = 0;
  let streamClosed = false;
  let cancelCalled = false;

  const safeCancel = () => {
    if (streamClosed || cancelCalled) return;
    cancelCalled = true;
    try {
      const maybePromise = reader.cancel();
      if (maybePromise && typeof (maybePromise as Promise<void>).catch === "function") {
        (maybePromise as Promise<void>).catch(() => {});
      }
    } catch {}
  };

  try {
    while (true) {
      if (signal?.aborted) {
        safeCancel();
        break;
      }
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch {
        // React Native fetch/ReadableStream can throw when aborted or closed concurrently
        streamClosed = true;
        break;
      }
      if (chunk.done) {
        streamClosed = true;
        break;
      }
      if (signal?.aborted) {
        safeCancel();
        break;
      }
      buffer += decoder.decode(chunk.value, { stream: true });

      // Parse complete SSE events (delimited by \n\n)
      let sepIdx: number;
      while ((sepIdx = buffer.indexOf("\n\n")) >= 0) {
        const event = buffer.slice(0, sepIdx);
        buffer = buffer.slice(sepIdx + 2);
        for (const line of event.split("\n")) {
          if (!line.startsWith("data: ")) continue;
          try {
            const msg = JSON.parse(line.slice(6)) as { type: string; cues?: any[]; totalCues?: number };
            if (msg.type === "chunk" && msg.cues?.length) {
              const parsed = msg.cues.map((c: any) => {
                const pts = (c.timing || "").split("-->");
                return { start: parseVTTTime((pts[0] || "").trim()), end: parseVTTTime((pts[1] || "").trim()), text: (c.text || "").trim() };
              }).filter((c: SubCue) => c.start < c.end && c.text.length > 0);
              if (parsed.length) { onChunk(parsed); total += parsed.length; }
            } else if (msg.type === "done") {
              safeCancel();
              return msg.totalCues ?? total;
            }
          } catch {}
        }
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
  return total;
}

function parseVTT(rawText: string): SubCue[] {
  const cues: SubCue[] = [];
  let text = String(rawText || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!/^WEBVTT\b/i.test(text.trim())) {
    const converted = convertSubtitleToVtt(text);
    if (converted) text = converted;
  }
  // ── X-TIMESTAMP-MAP: HLS-native VTT (e.g. Videasy cc.boopigcdn.com) ──
  // Header: X-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000
  // → offset = 900000/90000 = 10 s → subtract from every cue to fix late-subtitle bug.
  let tsOffset = 0;
  const tsMapM = text.match(/X-TIMESTAMP-MAP=MPEGTS:(\d+),LOCAL:([\d:.]+)/i);
  if (tsMapM) {
    const mpegts = parseInt(tsMapM[1], 10) / 90000;
    const local  = parseVTTTime(tsMapM[2].trim());
    tsOffset = Math.max(0, mpegts - local);
  }
  const blocks = text.split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.trim().split("\n");
    let ti = 0;
    if (ti < lines.length && !lines[ti].includes("-->")) ti++;
    if (ti >= lines.length) continue;
    const m = lines[ti].match(/(\d[\d:.,]*)\s*-->\s*(\d[\d:.,]*)/);
    if (!m) continue;
    const start = Math.max(0, parseVTTTime(m[1]) - tsOffset);
    const end   = Math.max(0, parseVTTTime(m[2]) - tsOffset);
    const textLines = lines.slice(ti + 1)
      .map(l => l.replace(/<[^>]*>/g, "")
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").trim())
      .filter(Boolean)
      .filter(l => !/^kaa\.m\s*$/i.test(l)); // حذف علامة ترجمة kaa.m من مصدر Kawaii
    if (textLines.length > 0) cues.push({ start, end, text: textLines.join("\n") });
  }
  return capSubtitleCues(normalizeAndSortSubtitleCues(cues));
}

/* ─── SpinRing ─── */
function SpinRing({ size = 52 }: { size?: number }) {
  const rot = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const anim = Animated.loop(
      Animated.timing(rot, { toValue: 1, duration: 900, easing: Easing.linear, useNativeDriver: true })
    );
    anim.start();
    return () => anim.stop();
  }, []);
  const rotate = rot.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  const r = size / 2;
  return (
    <View style={{ width: size, height: size }}>
      <View style={[StyleSheet.absoluteFill, { borderRadius: r, borderWidth: 2.5, borderColor: "rgba(244,63,94,0.18)" }]} />
      <Animated.View style={[StyleSheet.absoluteFill, {
        borderRadius: r, borderWidth: 2.5, borderColor: "transparent",
        borderTopColor: "#f43f5e", borderRightColor: "rgba(244,63,94,0.45)",
        transform: [{ rotate }],
      }]} />
    </View>
  );
}

/* ─── Isolated (:player) Crash-Recovery Host ─── */
function IsolatedPlayerHost({
  sources,
  initialSourceIndex = 0,
  title,
  episode,
  episodeTitle,
  initialPosition = 0,
  skipIntro,
  skipOutro,
  onProgress,
  onBack,
  onFallbackInProcess,
  isolatedSourceUrl,
}: Props & { onFallbackInProcess: () => void; isolatedSourceUrl?: string }) {
  const [statusText, setStatusText] = useState("جاري فتح المشغّل المعزول…");
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  const firstPlayable = useMemo(() => {
    const valid = sources.filter((src) => isValidPlayerSourceUrl(src?.url?.trim()));
    // Watchdog escalation must keep the server the user is actually on
    // (e.g. KW), not silently restart from the initially selected one.
    const current = isolatedSourceUrl
      ? valid.find((src) => src?.url?.trim() === isolatedSourceUrl.trim())
      : undefined;
    if (current) return current;
    const idx = Math.min(Math.max(initialSourceIndex, 0), Math.max(valid.length - 1, 0));
    return valid[idx] || valid[0];
  }, [sources, initialSourceIndex, isolatedSourceUrl]);

  useEffect(() => {
    let cancelled = false;
    if (!firstPlayable) {
      setStatusText("تعذّر العثور على رابط فيديو صالح");
      return;
    }
    const tokenizedUrl = withMediaToken(
      firstPlayable.url.trim(),
      peekCachedAuthToken(),
      getBaseUrl(),
    );
    const epLabel = episode != null
      ? (episodeTitle && episodeTitle !== `الحلقة ${episode}` ? `الحلقة ${episode} · ${episodeTitle}` : `الحلقة ${episode}`)
      : episodeTitle;
    openIsolatedPlayer({
      sourceUrl: toNovaMedia3Url(tokenizedUrl, isHlsSourceUrl(firstPlayable.url, firstPlayable.contentType)),
      sourceHeaders: firstPlayable.headers,
      subtitleUrl: firstPlayable.subtitleUrl,
      subtitleLanguage: "ar",
      title,
      episodeLabel: epLabel,
      initialPositionSeconds: initialPosition > 5 ? initialPosition : 0,
      introStartSeconds: skipIntro?.start,
      introEndSeconds: skipIntro?.end,
      outroStartSeconds: skipOutro?.start,
      outroEndSeconds: skipOutro?.end,
    })
      .then((res) => {
        if (cancelled) return;
        if (res.positionSeconds > 0) {
          onProgressRef.current?.(res.positionSeconds, res.durationSeconds || 0);
        }
        void markPlayerLaunchOutcome("clean");
        onBackRef.current?.();
      })
      .catch(() => {
        if (!cancelled) onFallbackInProcess();
      });
    return () => {
      cancelled = true;
    };
  }, [firstPlayable, title, episode, episodeTitle, initialPosition, skipIntro, skipOutro, onFallbackInProcess]);

  return (
    <View style={s.errorWrap}>
      <SpinRing size={42} />
      <Text style={s.entryLoadingText}>{statusText}</Text>
      <Pressable onPress={onFallbackInProcess} style={s.errorBtn}>
        <Text style={s.errorBtnText}>العودة للمشغّل الداخلي</Text>
      </Pressable>
      <Pressable onPress={onBack} style={s.errorBtnBack}>
        <Text style={s.errorBtnBackText}>رجوع</Text>
      </Pressable>
    </View>
  );
}

type InnerEngineProps = Props & {
  engine: PlayerEngine;
  player: any;
  novaViewProps?: NovaMedia3ViewProps;
  novaSurfaceKey?: number;
  novaSurfaceType?: "surfaceView" | "textureView";
  onOpenIsolated?: (positionSeconds?: number, sourceUrl?: string) => void;
};

/* ─── Main Component ─── */
export function RiftPlayer(props: Props) {
  const { tv: tvMode, isTablet, width: winWidth, height: winHeight } = useTvMetrics();
  const hasLocalSource = useMemo(() => hasLocalPlaybackSource(props.sources), [props.sources]);
  const isolatedAvailable = Platform.OS === "android" && !tvMode && !hasLocalSource && isIsolatedPlayerAvailable();
  // Pad 6 class: NovaMedia3 TextureView can stay black while position,
  // duration, audio and subtitles advance, so no watchdog signature
  // exists. Start in the isolated SurfaceView player instead; the
  // in-process fallback below still applies if it fails to open.
  const preferIsolatedTablet = shouldPreferIsolatedTabletPlayer({
    platformOS: Platform.OS, isTablet, tvMode, hasLocalSource,
    isolatedAvailable, winWidth, winHeight,
  });
  // Galaxy Note 10/10+: same black TextureView as Pad 6 (2026-12-20,
  // Black Clover S2E12). Route known model codes to the isolated
  // SurfaceView player from the start.
  const deviceModel = String((Platform.constants as any)?.Model || "");
  const preferIsolatedNote10 = shouldPreferIsolatedNote10Player({
    platformOS: Platform.OS, tvMode, hasLocalSource, isolatedAvailable,
    model: deviceModel,
  });
  // BLACK-SCREEN SPECIAL BUILD: full RiftPlayer design/buttons/features,
  // backed by SurfaceView inside NovaMedia3 on every Android phone/tablet.
  // OTA is disabled in this build so general OTA can never revert it.
  const blackScreenSurfaceDevice = isBlackScreenSurfaceDevice({
    platformOS: Platform.OS, isTablet, tvMode, hasLocalSource,
    winWidth, winHeight, model: deviceModel,
  });
  const surfaceViewSupported = isNovaMedia3SurfaceViewSupported();
  const surfaceRoute = resolveBlackScreenSurfaceRoute({
    affected: blackScreenSurfaceDevice,
    surfaceViewSupported,
    isolatedAvailable,
  });
  const useInProcessSurfaceView = surfaceRoute === "in-process-surface";

  const [guardState, setGuardState] = useState<{ ready: boolean; useIsolated: boolean; useSurfaceView?: boolean; isolatedPosition?: number; isolatedSourceUrl?: string }>(() => ({
    ready: !(Platform.OS === "android" && !tvMode && !hasLocalSource),
    useIsolated: false,
  }));

  useEffect(() => {
    if (guardState.ready) return;
    let cancelled = false;
    beginPlayerLaunchGuard()
      .then((res) => {
        if (cancelled) return;
        if (preferIsolatedTablet) {
          logPlayerError({ message: "tablet_isolated_surface_route_iso1" });
        }
        if (preferIsolatedNote10) {
          logPlayerError({ message: "note10_isolated_surface_route_iso1" });
        }
        if (useInProcessSurfaceView) {
          logPlayerError({ message: "black_screen_special_surface_inprocess_sv1" });
        }
        setGuardState({
          ready: true,
          useSurfaceView: useInProcessSurfaceView,
          // Crash-guard fallback still wins: if the in-process player
          // previously crashed on launch, isolated remains the escape.
          useIsolated: Boolean(
            (res.shouldUseIsolated
              || (!useInProcessSurfaceView && surfaceRoute === "isolated"))
            && isolatedAvailable,
          ),
        });
      })
      .catch(() => {
        if (!cancelled) {
          setGuardState({
            ready: true,
            useSurfaceView: useInProcessSurfaceView,
            useIsolated: Boolean(!useInProcessSurfaceView && surfaceRoute === "isolated" && isolatedAvailable),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [guardState.ready, isolatedAvailable, preferIsolatedTablet, preferIsolatedNote10, useInProcessSurfaceView, surfaceRoute, surfaceViewSupported]);

  const handleOpenIsolated = useCallback((positionSeconds?: number, sourceUrl?: string) => {
    if (isolatedAvailable) {
      setGuardState({ ready: true, useIsolated: true, isolatedPosition: positionSeconds, isolatedSourceUrl: sourceUrl });
    }
  }, [isolatedAvailable]);

  const handleFallbackInProcess = useCallback(() => {
    void markPlayerLaunchOutcome("clean");
    setGuardState({ ready: true, useIsolated: false });
  }, []);

  if (!guardState.ready) {
    return (
      <View style={s.root}>
        <StatusBar hidden />
        <View style={s.entryLoadingOverlay} pointerEvents="none">
          <SpinRing size={42} />
          <Text style={s.entryLoadingText}>جارٍ فتح الحلقة…</Text>
        </View>
      </View>
    );
  }

  if (guardState.useIsolated && isolatedAvailable) {
    return (
      <IsolatedPlayerHost
        {...props}
        isolatedSourceUrl={guardState.isolatedSourceUrl}
        initialPosition={guardState.isolatedPosition && guardState.isolatedPosition > 0.5
          ? guardState.isolatedPosition
          : props.initialPosition}
        onFallbackInProcess={handleFallbackInProcess}
      />
    );
  }

  const engine = resolvePlayerEngine({
    platformOS: Platform.OS,
    hasLocalSource,
    novaMedia3Available: isNovaMedia3Available(),
  });

  if (engine === "nova-media3") {
    return (
      <NovaMedia3RiftPlayer
        {...props}
        novaSurfaceType={(useInProcessSurfaceView || guardState.useSurfaceView) ? "surfaceView" : undefined}
        onOpenIsolated={isolatedAvailable ? handleOpenIsolated : undefined}
      />
    );
  }

  return (
    <ExpoVideoRiftPlayer
      {...props}
      onOpenIsolated={isolatedAvailable ? handleOpenIsolated : undefined}
    />
  );
}

function NovaMedia3RiftPlayer(props: Props & { onOpenIsolated?: (positionSeconds?: number, sourceUrl?: string) => void; novaSurfaceType?: "surfaceView" | "textureView" }) {
  const player = useNovaMedia3Player("", undefined, 0);
  return (
    <RiftPlayerInner
      {...props}
      engine="nova-media3"
      player={player}
      novaViewProps={player.viewProps}
      novaSurfaceKey={player.surfaceKey}
      novaSurfaceType={props.novaSurfaceType}
    />
  );
}

function ExpoVideoRiftPlayer(props: Props & { onOpenIsolated?: (positionSeconds?: number, sourceUrl?: string) => void }) {
  const preferredSpeed = useMemo(() => {
    if (typeof preferredPlaybackSpeed === "number" && preferredPlaybackSpeed > 0) {
      return preferredPlaybackSpeed;
    }
    return 1;
  }, []);
  /* ─── expo-video player ─── */
  /* نستخدم ref ثابت للـ VideoSource الأولي حتى لا يُعيد useVideoPlayer
     تهيئة المشغّل عند تغيير srcIdx (التبديل يتم عبر player.replace فقط). */
  const player = useVideoPlayer(null, (p) => {
    // expo-video 3.0.16's Android native player defaults this to false.
    p.preservesPitch = true;
    p.playbackRate = preferredSpeed;
    p.loop = false;
    p.volume = 1;
    try { (p as any).keepScreenOnWhilePlaying = true; } catch {}
    try { (p as any).audioMixingMode = "duckOthers"; } catch {}
  });
  return (
    <RiftPlayerInner
      {...props}
      engine="expo-video"
      player={player}
    />
  );
}

function RiftPlayerInner({
  engine,
  player,
  novaViewProps,
  novaSurfaceKey,
  novaSurfaceType,
  onOpenIsolated,
  sources,
  initialSourceIndex = 0,
  title,
  episode,
  anilistId,
  onBack,
  onToggleOrientation,
  onNextEpisode,
  onPrevEpisode,
  onEpisodeSelect,
  episodeItems,
  onEpisodeItemSelect,
  currentEpisodeItemId,
  posterUrl,
  partyNavParams,
  onPartyEpisodeChange,
  onPartyNavigateRoom,
  onProgress,
  initialPosition,
  skipIntro: skipIntroProp,
  skipOutro: skipOutroProp,
  subCues,
  subEnabled = false,
  autoPlayNext = true,
  animePlayback = false,
  hardsubOverlap = false,
  mangaBridge = null,
  /* Unknown totals must be fail-closed. A synthetic 999 allowed automatic
     and manual navigation into episodes that do not exist. */
  totalEps = 0,
  episodeTitle,
  onError,
  onDownloadCurrent,
  downloadState = "idle",
  downloadProgress = 0,
  downloadQualityLabel,
}: InnerEngineProps) {
  // Theme updates affect controls only; the video surface remains black.
  const colors = useColors();
  const [playerStyle] = usePlayerStyle();
  const isCrimsonPlayer = playerStyle === "crimson";
  // Keep the playback timeline physically left-to-right even when the app is RTL.
  // React Native swaps left/right style properties on native RTL layouts.
  const timelineNativeRTL = Platform.OS !== "web" && I18nManager.isRTL;
  const timelineStartEdge: "left" | "right" = timelineNativeRTL ? "right" : "left";
  const timelineEndEdge: "left" | "right" = timelineNativeRTL ? "left" : "right";
  const insets = useSafeAreaInsets();
  const { tv: tvMode, isTablet, hasNativeKeyBridge, width: winWidth, height: winHeight } = useTvMetrics();
  const useNativeKeyBridge = tvMode && (hasNativeKeyBridge || hasNativeTvKeyBridge());
  const tvModeRef = useRef(tvMode);
  tvModeRef.current = tvMode;
  const winSizeRef = useRef({ width: winWidth || W, height: winHeight || H });
  winSizeRef.current = { width: winWidth || W, height: winHeight || H };
  const [nativeSurfaceReady, setNativeSurfaceReady] = useState(() =>
    engine === "nova-media3" ||
    !shouldDeferPlayerSurfaceMount({
      platformOS: Platform.OS,
      tvMode,
      winWidth,
      winHeight,
      settled: false,
    }),
  );
  useEffect(() => {
    if (nativeSurfaceReady) return;
    const stillPortrait = shouldDeferPlayerSurfaceMount({
      platformOS: Platform.OS,
      tvMode,
      winWidth,
      winHeight,
      settled: false,
    });
    if (!stillPortrait) {
      const settleTimer = setTimeout(() => {
        if (aliveRef.current) setNativeSurfaceReady(true);
      }, 120);
      return () => clearTimeout(settleTimer);
    }
  }, [nativeSurfaceReady, tvMode, winWidth, winHeight]);
  useEffect(() => {
    if (nativeSurfaceReady) return;
    const maxWaitTimer = setTimeout(() => {
      if (aliveRef.current) setNativeSurfaceReady(true);
    }, 520);
    return () => clearTimeout(maxWaitTimer);
  }, [nativeSurfaceReady]);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [showFitMenu, setShowFitMenu]     = useState(false);
  const [showSubPanel, setShowSubPanel]   = useState(false);
  const [showEpisodePanel, setShowEpisodePanel] = useState(false);
  const menuOpenRef = useRef(false);
  menuOpenRef.current = showSpeedMenu || showFitMenu || showSubPanel || showEpisodePanel;

  const fadeOutRef = useRef<(durationMs?: number) => void>(() => {});
  const playerLayoutWidthRef = useRef<number>(0);
  const playerLayoutLeftRef = useRef<number>(0);
  const gestureLayerRef = useRef<View | null>(null);


  /* ─── Source ─── */
  const playableSources = useMemo(() => {
    const seen = new Set<string>();
    return sources.filter(source => {
      const url = source?.url?.trim();
      if (!isValidPlayerSourceUrl(url) || seen.has(url)) return false;
      seen.add(url);
      return true;
    });
  }, [sources]);
  const safeInitialIndex = Math.min(
    Math.max(initialSourceIndex, 0),
    Math.max(playableSources.length - 1, 0),
  );
  const [srcIdx, setSrcIdx]         = useState(safeInitialIndex);
  const srcIdxRef                   = useRef(safeInitialIndex);
  useEffect(() => { srcIdxRef.current = srcIdx; }, [srcIdx]);
  const playableSourcesRef          = useRef(playableSources);
  useEffect(() => { playableSourcesRef.current = playableSources; }, [playableSources]);
  const currentSrc                  = playableSources[srcIdx];
  const playbackTraceStateRef = useRef({
    url: "",
    assignedAt: 0,
    loadingAt: 0,
    readyLogged: false,
    playingLogged: false,
    progressLogged: false,
    rebufferStartedAt: 0,
    rebufferCount: 0,
    rebufferTimestamps: [] as number[],
  });
  useEffect(() => {
    const url = currentSrc?.url || "";
    playbackTraceStateRef.current = {
      url,
      assignedAt: Date.now(),
      loadingAt: 0,
      readyLogged: false,
      playingLogged: false,
      progressLogged: false,
      rebufferStartedAt: 0,
      rebufferCount: 0,
      rebufferTimestamps: [] as number[],
    };
    logPlaybackStage(url, "source_assigned");
  }, [currentSrc?.url]);
  const isLocalPlayback = playableSources.length > 0
    && playableSources.every(source => /^(?:file|content):\/\//i.test(source.url));
  const subtitlesDisabled = subtitlesDisabledForSite(currentSrc?.site);
  const subtitleShadowOnly = new Set(["kawaii", "kw", "megaplay", "mp", "reflix", "reanime", "re"]).has(
    String(currentSrc?.site || "").trim().toLowerCase(),
  );
  const aliveRef                    = useRef(true);
  const terminalErrorRef            = useRef(false);
  /* switchGenerationRef: يُزاد عند كل استدعاء switchSource. أحداث player.replace()
     (statusChange/playingChange) من مصدر سابق قد تصل بعد أن بدأنا التبديل للمصدر
     التالي (native ExoPlayer غير متزامن) — بدون هذا الحارس، حدث "error" متأخر من
     المصدر القديم يُشغِّل setError(true) فوق مصدر جديد قيد التحضير فعلاً، فتتسابق
     دورتان من player.replace() على نفس native player → هذا هو سبب الكراش الفوري
     (أقل من ثانية) الذي ظهر بعد إضافة "انتظار 8 ثوانٍ قبل الاستسلام". كل useEffect
     يستمع لأحداث المشغّل يلتقط جيله عند التسجيل ويتجاهل أي حدث وصل بعد تغيّره. */
  const switchGenerationRef         = useRef(0);
  /* replaceInFlightRef/pendingSwitchIdxRef: يمنعان استدعاء player.replace() مرتين
     متتاليتين قبل أن ينتهي native ExoPlayer من معالجة الاستبدال الأول. switchSource
     كانت تُنفَّذ فوراً حتى لو كانت هناك عملية replace() سابقة لا تزال قيد التحضير —
     استدعاءان متزامنان لـ pause()/replace() على نفس native player هما سبب رئيسي
     لتسابق native وكراش فوري. الآن: إذا كانت هناك عملية جارية، نُخزِّن آخر idx مطلوب
     فقط وننفّذه بمجرد أن تُبلِّغ statusChange (أو timeout احتياطي) بانتهاء الحالية. */
  const replaceInFlightRef          = useRef(false);
  const pendingSwitchIdxRef         = useRef<number | null>(null);
  const replaceSafetyTimerRef       = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* ─── Playback state ─── */
  const [position, setPosition]       = useState(0);
  const [duration, setDuration]       = useState(0);
  const [buffering, setBuffering]     = useState(true);
  const [isPlaying, setIsPlaying]     = useState(true);
  const [error, setError]             = useState(false);
  const [isAutoCycling, setIsAutoCycling] = useState(false);
  const [isWaitingForSources, setIsWaitingForSources] = useState(false);
  const [isEnded, setIsEnded]         = useState(false);

  /* ─── UI state ─── */
  // Keep the normal overlay available on TV; its controls are enlarged below
  // and remain D-pad focusable through TvPressable.
  const [showControls, setShowControls] = useState(true);
  const [showTvRevealHint, setShowTvRevealHint] = useState(false);
  const tvHintOpacity = useRef(new Animated.Value(0)).current;
  const progressFocusedRef = useRef(false);
  const [isTvProgressFocused, setIsTvProgressFocused] = useState(false);
  const lastTvSeekAtRef = useRef(0);
  const lastTvSeekExecAtRef = useRef(0);
  const tvSeekBurstStartRef = useRef<number | null>(null);
  const tvProgressRef = useRef<View | null>(null);
  const tvProgressRingRefs = useRef<[View | null, View | null, View | null]>([null, null, null]);
  const tvProgressRingRefCallbacks = useMemo(
    () =>
      ([0, 1, 2] as const).map((slotIdx) => (node: View | null) => {
        tvProgressRingRefs.current[slotIdx] = node;
        if (slotIdx === 1) tvProgressRef.current = node;
      }),
    [],
  );
  const activeTvProgressSlotRef = useRef<0 | 1 | 2 | null>(null);
  const tvRingRepeatCountRef = useRef<number>(0);
  const tvRingLastStepAtRef = useRef<number>(0);
  const tvProgressBlurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tvBackBtnRef = useRef<View | null>(null);
  const tvCcBtnRef = useRef<View | null>(null);
  const tvSeekBackBtnRef = useRef<View | null>(null);
  const tvPlayBtnRef = useRef<View | null>(null);
  const tvSeekFwdBtnRef = useRef<View | null>(null);
  const tvLockBtnRef = useRef<View | null>(null);
  const tvMuteBtnRef = useRef<View | null>(null);
  const tvEpisodesBtnRef = useRef<View | null>(null);
  const tvFitBtnRef = useRef<View | null>(null);
  const tvSpeedBtnRef = useRef<View | null>(null);
  const [tvProgressHandles, setTvProgressHandles] = useState<{ left?: number; center?: number; right?: number }>({});
  const [tvNavHandles, setTvNavHandles] = useState<{
    back?: number;
    cc?: number;
    seekBack?: number;
    play?: number;
    seekFwd?: number;
    lock?: number;
    mute?: number;
    episodes?: number;
    fit?: number;
    speed?: number;
  }>({});
  const [tvSkipHandles, setTvSkipHandles] = useState<{ intro?: number; outro?: number }>({});
  const tvFitOptionRefs = useRef<Array<View | null>>([null, null, null]);
  const tvSpeedOptionRefs = useRef<Array<View | null>>([null, null, null, null, null, null]);
  const [tvFitHandles, setTvFitHandles] = useState<Array<number | undefined>>([]);
  const [tvSpeedHandles, setTvSpeedHandles] = useState<Array<number | undefined>>([]);
  const lastNativeFocusTagRef = useRef<number | null>(null);
  const controlsShownAtRef = useRef<number>(Date.now());
  const lastFocusedOtherAtRef = useRef<number>(0);
  const allowProgressPreferredRef = useRef<boolean>(false);
  const suppressProgressAutoFocusUntilRef = useRef(0);
  const controlsVisibleRef = useRef(true);
  const isHidingControlsRef = useRef(false);
  const controlsAtFullOpacityRef = useRef(true);
  const playIntentRef = useRef(true);
  const lastPlayToggleAtRef = useRef(0);
  const btnSeekCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const btnSeekBurstStartRef = useRef<number | null>(null);
  const rotationAnimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isRotatingRef = useRef(false);
  const lockLastTapRef = useRef(0);
  const UNLOCK_TRACK_W = 256;
  const UNLOCK_THUMB_SIZE = 46;
  const UNLOCK_PAD = 5;
  const MAX_UNLOCK_SLIDE = UNLOCK_TRACK_W - UNLOCK_THUMB_SIZE - UNLOCK_PAD * 2;
  const unlockSlideX = useRef(new Animated.Value(0)).current;
  const unlockRevealAnim = useRef(new Animated.Value(0)).current;
  const isSlidingUnlockRef = useRef(false);
  const [showSpeedSheet, setShowSpeedSheet] = useState(false);
  const [showViewSheet, setShowViewSheet] = useState(false);
  const [showSubSheet, setShowSubSheet]   = useState(false);
  const [isLocked, setIsLocked]         = useState(false);

  /* زر الرجوع في الهاتف/التلفاز: يغلق القوائم المفتوحة أولاً، وفي التلفاز يخفي عناصر التحكم قبل الخروج من الحلقة */
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (showEpisodePanel) {
        setShowEpisodePanel(false);
        if (tvMode) setTimeout(() => { try { (tvEpisodesBtnRef.current as any)?.focus?.(); } catch {} }, 90);
        return true;
      }
      const action = resolveTvBackAction({
        showSubPanel,
        showFitMenu,
        showSpeedMenu,
        showControls: controlsVisibleRef.current,
        tvMode,
        isLocked,
        error,
        isEnded,
      });
      if (action === "close_sub_panel") {
        setShowSubPanel(false);
        return true;
      }
      if (action === "close_fit_menu") {
        suppressProgressAutoFocusUntilRef.current = Date.now() + 450;
        setShowFitMenu(false);
        if (tvMode) setTimeout(() => { try { (tvFitBtnRef.current as any)?.focus?.(); } catch {} }, 90);
        return true;
      }
      if (action === "close_speed_menu") {
        suppressProgressAutoFocusUntilRef.current = Date.now() + 450;
        setShowSpeedMenu(false);
        if (tvMode) setTimeout(() => { try { (tvSpeedBtnRef.current as any)?.focus?.(); } catch {} }, 90);
        return true;
      }
      if (action === "hide_controls") {
        fadeOutRef.current(150);
        return true;
      }
      onBack();
      return true;
    });
    return () => subscription.remove();
  }, [onBack, showEpisodePanel, showSubPanel, showFitMenu, showSpeedMenu, tvMode, isLocked, error, isEnded]);
  const [showUnlock, setShowUnlock]     = useState(false);
  const [contentFit, setContentFit]     = usePlayerContentFit();
  const [screenshotSaved, setScreenshotSaved] = useState(false);
  const [downloadToast, setDownloadToast] = useState<{ text: string; tone: "info" | "done" } | null>(null);
  const [isFlipped, setIsFlipped]       = useState(false);
  /* ─── Subtitle state ─── */
  const [subOn, setSubOn]               = useState(subEnabled);
  const [loadedCues, setLoadedCues]     = useState<SubCue[]>([]);
  const [subLoading, setSubLoading]     = useState(false);
  const [subFileDownloading, setSubFileDownloading] = useState(false);
  const [autoSubSource, setAutoSubSource] = useState<string | null>(null);
  const [subSettings, setSubSettings]   = useState<SubSettings>(() => ({
    ...DEFAULT_SUB_SETTINGS,
    fontSize: tvMode ? 30 : DEFAULT_SUB_SETTINGS.fontSize,
    bold: tvMode ? true : DEFAULT_SUB_SETTINGS.bold,
  }));
  const [subOpenSection, setSubOpenSection] = useState<string | null>(null);
  const [showOffsetControls, setShowOffsetControls] = useState(false);
  /* subOffset: seconds to shift subtitle timing; positive = show earlier (fix late subs) */
  const [subOffset, setSubOffset]       = useState(0);
  const subOffsetRef                    = useRef(0);

  /* ─── Seekbar drag ─── */
  const [isDragging, setIsDragging]     = useState(false);
  const isDraggingRef                   = useRef(false);
  const dragLastMoveAtRef               = useRef(0);
  const restoreAwaitSinceRef            = useRef(0);
  const [dragPct, setDragPct]           = useState(0);
  /* Keep the requested position visible until native playback confirms the seek. */
  const [postSeekPct, setPostSeekPct]   = useState<number | null>(null);
  const postSeekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSeekRef = useRef<{ target: number; expiresAt: number } | null>(null);

  /* ─── Speed ─── */
  const [speed, setSpeed]             = useState(preferredPlaybackSpeed);
  const [longPressSpeed, setLongPressSpeed] = useState(false);
  const prevSpeedRef                  = useRef(1);

  /* ─── Volume / Brightness ─── */
  /* الصوت والسطوع يعكسان القيم الحقيقية للنظام:
     - expo-brightness: يقرأ/يضبط سطوع الشاشة الحقيقي (Activity-level)
     - react-native-volume-manager: يقرأ/يضبط صوت الوسائط في النظام
       ويُبرز HUD أزرار الصوت الفيزيائية عند التغيير */
  const [volume, setVolume]           = useState(1);
  const [brightness, setBrightness]   = useState(0.5);
  const volumeRef                     = useRef(1);
  const brightnessRef                 = useRef(0.5);

  /* ─── Gesture feedback ─── */
  const [feedback, setFeedback]       = useState<{ type: "volume" | "brightness" | "seek"; value: number; delta?: number } | null>(null);
  const feedbackTimer                 = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* ─── Double tap ─── */
  const [dblTap, setDblTap]           = useState<{ side: "L" | "R"; secs: number; id: number } | null>(null);

  /* ─── Auto-play countdown ─── */
  const [autoCountdown, setAutoCountdown] = useState(0);

  /* ─── Subtitle ─── */
  const [activeCue, setActiveCue]     = useState<SubCue | null>(null);

  /* ─── Anime Rift features ─── */
  const [seekDuration, setSeekDuration] = useState(10);
  const seekDurationRef               = useRef(10);
  const [showReportSheet, setShowReportSheet] = useState(false);
  const [showSeekSheet, setShowSeekSheet]     = useState(false);
  const [reportSent, setReportSent]           = useState(false);

  /* ─── Web player features ported to mobile ─── */
  const [bufferedPct, setBufferedPct]       = useState(0);        // buffer bar
  const [sleepTimer, setSleepTimer]         = useState(0);
  const [sleepRemaining, setSleepRemaining] = useState(0);
  const [showSleepSheet, setShowSleepSheet] = useState(false);
  const sleepSeriesKey = String(anilistId || title || "anime");
  useEffect(() => {
    if (anilistId || title) {
      void recordAnimeWatchedForBadges(anilistId || title || "");
    }
  }, [anilistId, title]);
  const [sleepEpisodesLeft, setSleepEpisodesLeft] = useState<number>(() => getSmartSleepEpisodes(sleepSeriesKey));
  const [sleepTriggeredCard, setSleepTriggeredCard] = useState(false);
  const [sleepNextCountdown, setSleepNextCountdown] = useState(0);
  const sleepEndHandledRef = useRef(false);
  const [showPartyModal, setShowPartyModal] = useState(false);

  /* ─── New UI state ─── */
  const [isMuted, setIsMuted]             = useState(false);
  const [requestedPortrait, setRequestedPortrait] = useState(() => !tvMode && winHeight > winWidth);
  // Layout orientation follows the ACTUAL window geometry, never the toggle
  // request: flipping isPortrait optimistically on tap applied the other
  // orientation's paddings (center overlay, subtitle offset, top/bottom bars)
  // in the old geometry for a few hundred ms, so the content visibly jumped
  // up/down before the native rotation even started. Deriving it from
  // winWidth/winHeight makes every portrait-dependent style change in the
  // same layout pass as the window resize itself — no pre-rotation jump.
  const isPortrait = !tvMode && winWidth > 0 && winHeight > 0
    ? winHeight > winWidth
    : requestedPortrait;
  /* showSpeedMenu / showFitMenu / showSubPanel hoisted above for BackHandler */
  const [subLang, setSubLang]             = useState<"ar" | "en">("ar");
  const userSelectedSubLangRef            = useRef(false);
  const rawSubUrlRef      = useRef<string | null>(null); // original English VTT URL before translation
  const autoRawSubUrlRef  = useRef<string | null>(null); // English URL discovered by auto-fetch
  const [autoPlayEnabled, setAutoPlayEnabled] = useState(!tvMode);
  useEffect(() => {
    if (tvMode) setAutoPlayEnabled(false);
  }, [tvMode]);
  const prevVolRef                        = useRef(1);
  const subPanelX                         = useRef(new Animated.Value(400)).current;
  /* ─── Whisper audio transcription ─── */
  const [whisperStatus, setWhisperStatus] = useState<"idle"|"loading"|"ready"|"error">("idle");
  const [whisperLang,   setWhisperLang]   = useState<string>("");
  /* ─── Position to restore when switching sources (keeps resumedRef approach) ─── */
  const switchPosRef = useRef(0);
  /* يضمن عدم إرسال onProgress(0) أثناء انتظار استقرار القفزة الأولية أو تبديل السيرفر
     ويُعيد تطبيق القفزة على بث HLS إذا تجاهل ExoPlayer المحاولة الأولى قبل جاهزية المدة */
  const pendingRestoreRef = useRef<{ target: number; retries: number; expiresAt: number } | null>(null);

  /* ─── Independent source/AniSkip/fallback timings ─── */
  const sourceIntroTiming = validateSkipInterval(skipIntroProp)
    ?? validateSkipInterval(currentSrc?.skipIntro);
  const sourceOutroTiming = validateSkipInterval(skipOutroProp)
    ?? validateSkipInterval(currentSrc?.skipOutro);
  const skipScopeKey = buildSkipScopeKey({
    anilistId,
    episode,
    title,
    sourceSite: currentSrc?.site,
    sourceUrl: currentSrc?.url,
    intro: sourceIntroTiming,
    outro: sourceOutroTiming,
  });
  const [fetchedSkipTimes, setFetchedSkipTimes] = useState<{
    key: string;
    intro: { start: number; end: number } | null;
    outro: { start: number; end: number } | null;
    checkedIntro: boolean;
    checkedOutro: boolean;
    retryAt: number;
  } | null>(null);
  const [skipFetchRetryTick, setSkipFetchRetryTick] = useState(0);
  const skipScopeKeyRef = useRef(skipScopeKey);
  skipScopeKeyRef.current = skipScopeKey;
  const fetchedSkipForScope = fetchedSkipTimes?.key === skipScopeKey
    ? fetchedSkipTimes
    : null;
  const resolvedSkipTimes = resolveSkipTimes({
    sourceIntroProp: skipIntroProp,
    sourceIntro: currentSrc?.skipIntro,
    sourceOutroProp: skipOutroProp,
    sourceOutro: currentSrc?.skipOutro,
    fetchedIntro: fetchedSkipForScope?.intro,
    fetchedOutro: fetchedSkipForScope?.outro,
    duration,
  });
  const skipIntro = resolvedSkipTimes.intro ?? undefined;
  const skipOutro = resolvedSkipTimes.outro ?? undefined;
  const [dismissedSkipRanges, setDismissedSkipRanges] = useState<{
    key: string;
    intro: boolean;
    outro: boolean;
  }>({ key: "", intro: false, outro: false });
  const skipIntroDismissed = dismissedSkipRanges.key === skipScopeKey
    && dismissedSkipRanges.intro;
  const skipOutroDismissed = dismissedSkipRanges.key === skipScopeKey
    && dismissedSkipRanges.outro;

  /* ─── Animated values ─── */
  const entryFadeAnim     = useRef(new Animated.Value(0)).current;
  const [entryFadeDone, setEntryFadeDone] = useState(false);
  const controlsOpacity   = useRef(new Animated.Value(1)).current;
  const dblTapLeft        = useRef(new Animated.Value(0)).current;
  const dblTapRight       = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!nativeSurfaceReady) return;
    const raf = requestAnimationFrame(() => {
      /* Fade out a sibling black cover instead of wrapping VideoView inside an
         Animated.View hardware layer during surface creation. */
      Animated.timing(entryFadeAnim, {
        toValue: 1,
        duration: 220,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished && aliveRef.current) setEntryFadeDone(true);
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [entryFadeAnim, nativeSurfaceReady]);

  /* ─── Refs ─── */
  const hideTimer         = useRef<ReturnType<typeof setTimeout> | null>(null);
  const revealHintTimer   = useRef<ReturnType<typeof setTimeout> | null>(null);
  const progressTimer     = useRef<ReturnType<typeof setInterval> | null>(null);
  /** كاشف الـ stall: موضع آخر حركة + وقتها (لكشف "يشتغل بدون تقدّم") */
  const stallRef          = useRef<{ lastPos: number; lastAt: number }>({ lastPos: -1, lastAt: 0 });
  /* stallNudgeTriedRef: قبل الاستسلام والانتقال لمصدر آخر، نجرّب "نقرة" صغيرة
     (seek +0.4ث ثم play()) — هذا بالضبط ما يفعله المستخدم يدوياً بالتقديم/الإرجاع
     ويُصلح كثيراً من حالات "شغّال لكن بدون تقدّم" الناتجة عن اختناق مؤقت في
     الـ HLS proxy، بدون الحاجة لإزعاجه بشاشة "البحث عن مصادر بديلة". */
  const stallNudgeTriedRef = useRef(false);
  /* أثناء seek قد يرسل ExoPlayer حالة loading/error مؤقتة لأن HLS يحتاج
     جلب segment جديد. لا نعتبرها فشلاً للمصدر ولا نبدأ auto-cycle فوراً. */
  const seekRecoveryRef = useRef<SeekRecoveryState | null>(null);
  const fadeInRef = useRef<(() => void) | null>(null);
  const seekRecoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sourceReloadNonce, setSourceReloadNonce] = useState(0);
  const [mediaToken, setMediaToken] = useState<string | null>(() => peekCachedAuthToken());
  const mediaTokenRef = useRef<string | null>(mediaToken);
  const authRetryKeyRef = useRef<string>("");
  useEffect(() => { mediaTokenRef.current = mediaToken; }, [mediaToken]);
  useEffect(() => { let alive = true; getAuthToken().then(t => { if (alive && t) setMediaToken(t); }).catch(() => {}); return () => { alive = false; }; }, []);
  const nativeLoadNonceRef = useRef(0);
  /** refs للحالات التي يحتاجها الـ polling interval بدون stale closure */
  const isPlayingRef      = useRef(false);
  const userPausedRef     = useRef(false);
  const unexpectedPauseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unexpectedPauseTimesRef = useRef<number[]>([]);
  const onProgressRef     = useRef(onProgress);
  onProgressRef.current   = onProgress;
  /* Keep explicit Anime play/pause intent across source replacement. Native
     readyToPlay can arrive after a user pauses while a new source is loading. */
  const animePlaybackIntentRef = useRef(true);
  const isErrorRef        = useRef(false);
  const isEndedRef        = useRef(false);
  const lastTap           = useRef<{ time: number; side: "L" | "R" } | null>(null);
  const lastDoubleTapRef  = useRef<{ time: number; side: "L" | "R"; count: number } | null>(null);
  const tapTimer          = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTimer    = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gestureTapXRef    = useRef<number>(0);
  const touchActiveRef    = useRef<boolean>(false);
  const didLongPressRef   = useRef<boolean>(false);
  const isLockedRef       = useRef<boolean>(false);
  isLockedRef.current     = isLocked;
  const handleTapRef      = useRef<(physX: number) => void>(() => {});
  const handleLongPressRef = useRef<() => void>(() => {});
  const handleLongPressReleaseRef = useRef<() => void>(() => {});
  const unlockTimer       = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gestureSide       = useRef<"L" | "R" | null>(null);
  const gestureStartY     = useRef(0);
  const gestureStartVal   = useRef(0);
  const barRef            = useRef<View>(null);
  const seekBarBoundsRef  = useRef<{ left: number; width: number } | null>(null);
  const seekBarMeasureGenerationRef = useRef(0);
  const lastMoveX         = useRef<number | null>(null);
  const resumedRef        = useRef(false);
  const subRafRef         = useRef<any>(null);
  const durationRef       = useRef(0);
  const positionRef       = useRef(0);
  const urlCueCacheRef    = useRef<Map<string, SubCue[]>>(new Map());
  /** أضِف إدخالاً للـ subtitle cache مع حد أقصى 30 مدخل — منع تراكم الذاكرة */
  const setCueCacheEntry  = useCallback((url: string, cues: SubCue[]) => {
    const map = urlCueCacheRef.current;
    if (!map.has(url) && map.size >= 30) {
      /* أزِل أقدم مدخل (first-inserted key in insertion-order Map) */
      const firstKey = map.keys().next().value;
      if (firstKey !== undefined) map.delete(firstKey);
    }
    map.set(url, cues);
  }, []);
  const seekRef           = useRef<(s: number) => void>(() => {});
  const gestureTypeRef    = useRef<"vol" | "bri" | "seek" | null>(null);
  const gestureStartPosRef= useRef(0);
  const gestureStartXRef  = useRef(0);
  const orientLockRef     = useRef<"left" | "right">("left");
  const orientationPendingRef = useRef<ScreenOrientation.OrientationLock | null>(null);
  const orientationRunningRef = useRef(false);
  /* timeout لاكتشاف الشاشة السوداء: إذا بقي المشغّل في "loading" أكثر من 25ث
     نعامله كخطأ ونتجاوز للمصدر التالي تلقائياً */
  const loadTimeoutRef    = useRef<ReturnType<typeof setTimeout> | null>(null);
  /* timer الانتظار لوصول مصادر إضافية عندما يفشل المصدر الوحيد */
  const waitForSrcTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
      /* timers صغيرة غير مُتتبَّعة سابقاً — يجب مسحها في master cleanup لمنع كراش الـ native player */
  const replayTimeoutRef         = useRef<ReturnType<typeof setTimeout> | null>(null);
  const manualSeekErrorTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const screenshotSavedTimerRef  = useRef<ReturnType<typeof setTimeout> | null>(null);
  const downloadToastTimerRef    = useRef<ReturnType<typeof setTimeout> | null>(null);
  /* طلبات الشبكة المرتبطة بالمصدر الحالي — تُلغى قبل تبديل الحلقة أو إغلاقها. */
  const subtitleAbortRef         = useRef<AbortController | null>(null);
  const whisperAbortRef          = useRef<AbortController | null>(null);
  const subtitleTimeoutRef       = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playerSubscriptionsRef  = useRef<Array<{ remove: () => void }>>([]);
  /* يؤجل replace إلى effect بعد إعادة تسجيل listeners الخاصة بالمصدر الجديد. */
  const nativeSrcIdxRef          = useRef(-1);
  /* URL identity of what the native player actually holds. An alternative
     candidate can replace the source at the same srcIdx; comparing only
     the index meant player.replace() never ran for the new URL. */
  const nativeSrcUrlRef          = useRef("");
  const nativeBufferAppliedRef   = useRef(false);
  const replaceCallTimerRef      = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loggedPlayerErrorKeysRef = useRef<Set<string>>(new Set());
  const logPlayerErrorOnce = useCallback((message: string, src?: PlayerSource | null) => {
    const key = src?.url || message;
    if (!shouldLogPlayerErrorOnce(loggedPlayerErrorKeysRef.current, key)) return;
    logPlayerError({ message, url: src?.url, site: src?.site });
  }, []);

  const measureSeekBar = useCallback(() => {
    const generation = seekBarMeasureGenerationRef.current;
    barRef.current?.measureInWindow((left, _top, width) => {
      if (generation !== seekBarMeasureGenerationRef.current) return;
      if (Number.isFinite(left) && Number.isFinite(width) && width > 1) {
        seekBarBoundsRef.current = { left, width };
      } else {
        seekBarBoundsRef.current = null;
      }
    });
  }, []);

  useEffect(() => {
    const subscription = Dimensions.addEventListener("change", () => {
      seekBarMeasureGenerationRef.current += 1;
      seekBarBoundsRef.current = null;
      requestAnimationFrame(measureSeekBar);
    });
    return () => subscription.remove();
  }, [measureSeekBar]);

  useEffect(() => {
    const keepPos = switchPosRef.current > 0.5
      ? switchPosRef.current
      : (!resumedRef.current && initialPosition && initialPosition > 3 ? initialPosition : 0);
    durationRef.current = 0;
    positionRef.current = keepPos;
    pendingSeekRef.current = null;
    pendingRestoreRef.current = null;
    isDraggingRef.current = false;
    setPosition(keepPos);
    setDuration(0);
    setBufferedPct(0);
    setIsDragging(false);
    setPostSeekPct(null);
    if (postSeekTimer.current) {
      clearTimeout(postSeekTimer.current);
      postSeekTimer.current = null;
    }
    if (manualSeekErrorTimeoutRef.current) {
      clearTimeout(manualSeekErrorTimeoutRef.current);
      manualSeekErrorTimeoutRef.current = null;
    }
    if (seekRecoveryTimerRef.current) {
      clearTimeout(seekRecoveryTimerRef.current);
      seekRecoveryTimerRef.current = null;
    }
    if (replayTimeoutRef.current) {
      clearTimeout(replayTimeoutRef.current);
      replayTimeoutRef.current = null;
    }
    seekRecoveryRef.current = null;
  }, [srcIdx, currentSrc?.url]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      switchGenerationRef.current += 1;
      replaceInFlightRef.current = false;
      pendingSwitchIdxRef.current = null;
      if (waitForSrcTimerRef.current) { clearTimeout(waitForSrcTimerRef.current); waitForSrcTimerRef.current = null; }
      if (replaceCallTimerRef.current) { clearTimeout(replaceCallTimerRef.current); replaceCallTimerRef.current = null; }
      subtitleAbortRef.current?.abort();
      subtitleAbortRef.current = null;
      whisperAbortRef.current?.abort();
      whisperAbortRef.current = null;
    };
  }, []);

  /* ─── تهيئة السطوع والصوت من قيم النظام الحقيقية عند فتح المشغّل ─── */
  /* لا نمس السطوع عند الدخول: نقرأ سطوع النظام فقط كنقطة بداية للإيماءة،
     ولا نضبط أي تجاوز للنشاط إلا إذا حرّك المستخدم إيماءة السطوع فعلاً.
     عند الخروج نزيل التجاوز كلياً (restoreSystemBrightnessAsync) بدل تثبيت
     قيمة رقمية ملتقطة عند الدخول، لأن التثبيت يبقي التطبيق على سطوع قديم
     أعلى من سطوع النظام الحالي (خاصة مع السطوع التلقائي) بعد الخروج. */
  const brightnessReadyRef = useRef(false);
  useEffect(() => {
    if (tvMode) return;
    Brightness.getSystemBrightnessAsync()
      .then(b => {
        if (!aliveRef.current || tvModeRef.current) return;
        const clamped = Math.max(0.05, Math.min(1, b));
        setBrightness(clamped);
        brightnessRef.current = clamped;
        brightnessReadyRef.current = true;
      })
      .catch(() => {});

    /* اقرأ مستوى الصوت الحالي للوسائط من النظام */
    VolumeManager.getVolume("music")
      .then((res: any) => {
        if (!aliveRef.current || tvModeRef.current) return;
        const v = typeof res === "number" ? res : (res?.volume ?? 1);
        setVolume(v);
        volumeRef.current = v;
        try { player.volume = 1; } catch {} // player يعمل دائماً بـ 100% من صوت النظام
      })
      .catch(() => {});

  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tvMode]);

  /* استمع لأزرار الصوت الفيزيائية على الهاتف فقط — يُحدّث الـ UI عند الضغط.
     على التلفاز لا نشترك أصلاً: صوت الريموت للنظام ومؤشره، وعبور كل ضغطة
     عبر الجسر إلى JS (حتى مع تجاهلها فوراً) كان يجمّد الصورة قليلاً على
     أجهزة التلفاز الضعيفة. الاعتماد على tvMode يجعل React يلغي الاشتراك
     فوراً إن تحوّل الوضع إلى تلفاز، ويعيد الاشتراك على الهاتف فقط. */
  useEffect(() => {
    if (!shouldSyncVolumeChangeInPlayer({ tvMode })) return;
    const volSub = VolumeManager.addVolumeListener((result: any) => {
      if (!aliveRef.current || tvModeRef.current) return;
      const v = typeof result === "number" ? result : (result?.volume ?? result?.value ?? 1);
      setVolume(v);
      volumeRef.current = v;
      setFeedback({ type: "volume", value: v });
      if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
      feedbackTimer.current = setTimeout(() => setFeedback(null), 900);
    });

    return () => {
      try { volSub?.remove?.(); } catch {}
    };
  }, [tvMode]);

  // Backing player instance is supplied cleanly by NovaMedia3RiftPlayer or ExpoVideoRiftPlayer.

  /* ─── Master cleanup on unmount — تحرير جميع الموارد النشطة ─── */
  useEffect(() => {
    return () => {
      /* أزل listeners قبل إيقاف المشغل حتى لا تصل callbacks native أثناء
         تفكيك VideoView في route transition. */
      for (const subscription of playerSubscriptionsRef.current) {
        try { subscription.remove(); } catch {}
      }
      playerSubscriptionsRef.current = [];

      /* 1. أوقف المشغّل وحرِّر موارده الأصلية (Native ExoPlayer / AVPlayer) */
      try { player.pause(); } catch {}
      /* useVideoPlayer owns the native player's lifecycle and releases it
         automatically. Calling release() here as well can double-release the
         native object during a fast route transition and crash the app. */

      if (unexpectedPauseTimerRef.current) { clearTimeout(unexpectedPauseTimerRef.current); unexpectedPauseTimerRef.current = null; }
      /* 2. ألغِ timeout التحميل */
      if (loadTimeoutRef.current) { clearTimeout(loadTimeoutRef.current); loadTimeoutRef.current = null; }

      /* 3. ألغِ polling interval */
      if (progressTimer.current) { clearInterval(progressTimer.current); progressTimer.current = null; }

      /* 4. ألغِ subtitle rAF loop */
      if (subRafRef.current) { cancelAnimationFrame(subRafRef.current); subRafRef.current = null; }

      /* 5. ألغِ hide timer */
      if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null; }
      if (revealHintTimer.current) { clearTimeout(revealHintTimer.current); revealHintTimer.current = null; }

      /* 5b. ألغِ كل الـ timers الصغيرة التي لم تكن في cleanup — مسببات الكراش الرئيسية:
             replayTimeout: يستدعي player.play() بعد 120ms من unmount → native crash
             feedbackTimer/tapTimer/longPressTimer/unlockTimer/postSeekTimer: setState بعد unmount */
      if (replayTimeoutRef.current) { clearTimeout(replayTimeoutRef.current); replayTimeoutRef.current = null; }
      if (screenshotSavedTimerRef.current) { clearTimeout(screenshotSavedTimerRef.current); screenshotSavedTimerRef.current = null; }
      if (downloadToastTimerRef.current) { clearTimeout(downloadToastTimerRef.current); downloadToastTimerRef.current = null; }
      if (feedbackTimer.current) { clearTimeout(feedbackTimer.current); feedbackTimer.current = null; }
      if (tapTimer.current) { clearTimeout(tapTimer.current); tapTimer.current = null; }
      if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; }
      if (unlockTimer.current) { clearTimeout(unlockTimer.current); unlockTimer.current = null; }
      if (postSeekTimer.current) { clearTimeout(postSeekTimer.current); postSeekTimer.current = null; }
      /* waitForSrcTimerRef: يُلغى عند unmount لمنع onError من الاستدعاء بعد تفكيك المشغّل
         كان يُسبّب setState بعد unmount → crash عند التبديل السريع بين المصادر */
      if (waitForSrcTimerRef.current) { clearTimeout(waitForSrcTimerRef.current); waitForSrcTimerRef.current = null; }
      if (replaceSafetyTimerRef.current) { clearTimeout(replaceSafetyTimerRef.current); replaceSafetyTimerRef.current = null; }
      if (replaceCallTimerRef.current) { clearTimeout(replaceCallTimerRef.current); replaceCallTimerRef.current = null; }
      if (seekRecoveryTimerRef.current) { clearTimeout(seekRecoveryTimerRef.current); seekRecoveryTimerRef.current = null; }
      if (manualSeekErrorTimeoutRef.current) { clearTimeout(manualSeekErrorTimeoutRef.current); manualSeekErrorTimeoutRef.current = null; }
      seekRecoveryRef.current = null;
      pendingRestoreRef.current = null;
      pendingSeekRef.current = null;
      if (subtitleTimeoutRef.current) { clearTimeout(subtitleTimeoutRef.current); subtitleTimeoutRef.current = null; }
      subtitleAbortRef.current?.abort();
      subtitleAbortRef.current = null;
      whisperAbortRef.current?.abort();
      whisperAbortRef.current = null;

      /* 6. فرِّغ subtitle cache + cues لتحرير الذاكرة
         loadedCues قد تكون مئات/آلاف من الـ cues المترجمة — تحريرها فوراً يُقلل ضغط GC */
      urlCueCacheRef.current.clear();

      /* 7. أزِل تجاوز سطوع النشاط عند مغادرة المشغّل فيعود سطوع النظام كما
         كان تماماً (تلقائياً أو يدوياً)، دون تثبيت قيمة رقمية ودون تراكم.
         يُستدعى دائماً حتى لو فشلت قراءة الدخول أو حدثت إيماءة قبلها. */
      Brightness.restoreSystemBrightnessAsync().catch(() => {});
      void markPlayerLaunchOutcome("clean");

      console.log("[RiftPlayer] 🧹 unmounted — all resources released");
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ─── Load SubSettings + subOffset + autoPlay pref from storage ─── */
  useEffect(() => {
    const task = InteractionManager.runAfterInteractions(() => {
    AsyncStorage.getItem("sub-settings-v1").then(raw => {
      if (!aliveRef.current) return; // لا setState بعد unmount
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          setSubSettings(prev => ({ ...DEFAULT_SUB_SETTINGS, ...prev, ...parsed }));
        } catch {}
      }
    }).catch(() => {});
    void getAutoNextSameServer().then(enabled => {
      if (!aliveRef.current || tvMode) return;
      setAutoPlayEnabled(enabled);
    }).catch(() => {});
    /* sub-offset intentionally NOT restored from storage — resets to 0 on each session
       so X-TIMESTAMP-MAP auto-sync is always fresh without manual intervention */
    });
    return () => task.cancel();
  }, []);

  useEffect(() => {
    if (tvMode) return;
    return subscribeAutoNextSameServer((enabled) => {
      if (aliveRef.current) setAutoPlayEnabled(enabled);
    });
  }, [tvMode]);

  const toggleAutoPlay = useCallback(() => {
    setAutoPlayEnabled(v => {
      const next = !v;
      AsyncStorage.setItem("pref-autoplay", String(next)).catch(() => {});
      void setAutoNextSameServer(next);
      return next;
    });
  }, []);

  /* Keep ref in sync with state so the rAF closure always sees latest offset */
  useEffect(() => { subOffsetRef.current = subOffset; }, [subOffset]);

  const updateSubSettings = useCallback((patch: Partial<SubSettings>) => {
    setSubSettings(prev => {
      const next = { ...prev, ...patch };
      AsyncStorage.setItem("sub-settings-v1", JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  const updateSubOffset = useCallback((delta: number) => {
    setSubOffset(prev => {
      const next = delta === 0 ? 0 : Math.max(-10, Math.min(10, parseFloat((prev + delta).toFixed(1))));
      subOffsetRef.current = next;
      AsyncStorage.setItem("sub-offset-v1", String(next)).catch(() => {});
      return next;
    });
  }, []);

  const stepFontSize = useCallback((delta: number) => {
    updateSubSettings({
      fontSize: Math.max(12, Math.min(38, subSettings.fontSize + delta)),
    });
  }, [subSettings.fontSize, updateSubSettings]);

  const stepVerticalOffset = useCallback((delta: number) => {
    updateSubSettings({
      verticalOffset: delta === 0 ? 0 : Math.max(-140, Math.min(140, (subSettings.verticalOffset || 0) + delta)),
    });
  }, [subSettings.verticalOffset, updateSubSettings]);

  const resetSubSettings = useCallback(() => {
    setSubSettings({ ...DEFAULT_SUB_SETTINGS });
    setSubOffset(0);
    subOffsetRef.current = 0;
    AsyncStorage.setItem("sub-settings-v1", JSON.stringify(DEFAULT_SUB_SETTINGS)).catch(() => {});
    AsyncStorage.setItem("sub-offset-v1", "0").catch(() => {});
  }, []);

  /* Android may deliver several orientation requests while the activity is
     still relaying the previous configuration change. Serialize them and keep
     only the newest pending lock so rotation never races the video surface. */
  const requestOrientation = useCallback((lock: ScreenOrientation.OrientationLock) => {
    orientationPendingRef.current = lock;
    if (orientationRunningRef.current) return;
    orientationRunningRef.current = true;
    void (async () => {
      while (orientationPendingRef.current !== null) {
        const next = orientationPendingRef.current;
        orientationPendingRef.current = null;
        try {
          await ScreenOrientation.lockAsync(next);
        } catch {}
      }
      orientationRunningRef.current = false;
    })();
  }, []);

  const cancelSeekRecovery = useCallback(() => {
    if (seekRecoveryTimerRef.current) {
      clearTimeout(seekRecoveryTimerRef.current);
      seekRecoveryTimerRef.current = null;
    }
    if (replayTimeoutRef.current) {
      clearTimeout(replayTimeoutRef.current);
      replayTimeoutRef.current = null;
    }
    seekRecoveryRef.current = null;
  }, []);

  const beginSeekRecovery = useCallback((target: number) => {
    if (seekRecoveryTimerRef.current) clearTimeout(seekRecoveryTimerRef.current);
    if (replayTimeoutRef.current) {
      clearTimeout(replayTimeoutRef.current);
      replayTimeoutRef.current = null;
    }
    seekRecoveryRef.current = {
      target,
      retries: 0,
      restorePending: false,
    };
    /* لا نترك timeout التحميل الخاص ببدء المصدر يفسّر seek بطيئاً كفشل. */
    if (loadTimeoutRef.current) {
      clearTimeout(loadTimeoutRef.current);
      loadTimeoutRef.current = null;
    }
    setError(false);
    setIsAutoCycling(false);
    setIsWaitingForSources(false);
    terminalErrorRef.current = false;
    /* إذا لم تصل readyToPlay، يظل stall detector هو الحارس النهائي بدلاً من
       تبديل المصدر بعد 18 ثانية بشكل كاذب. */
    seekRecoveryTimerRef.current = setTimeout(() => {
      seekRecoveryTimerRef.current = null;
      seekRecoveryRef.current = null;
    }, 30_000);
  }, []);

  /* ─── Player events ───
     myGen: يُلتقط جيل التبديل الحالي لحظة تسجيل هذا الـ effect (بعد أي switchSource
     سابق زاد switchGenerationRef). أي حدث يصل من native player بعد أن بدأ تبديل
     جديد (switchSource زاد الجيل) لكن قبل أن يُعاد تسجيل هذا الـ listener (فجوة
     async بين setSrcIdx وإعادة تشغيل الـ effect) يُتجاهل بدل أن يُشغِّل setError()
     فوق مصدر جديد قيد التحضير — هذا كان يُسبِّب تسابق replace() مزدوج وكراش native
     فوري (أقل من ثانية). ── */
  useEffect(() => {
    const myGen = switchGenerationRef.current;
    const isStale = () => switchGenerationRef.current !== myGen;
    const sub1 = player.addListener("playingChange", (e: any) => {
      if (!aliveRef.current || isStale()) return;
      const reported = Boolean(e.isPlaying);
      if (Date.now() - lastPlayToggleAtRef.current < 420 && reported !== playIntentRef.current) {
        return;
      }
      if (reported) {
        if (unexpectedPauseTimerRef.current) {
          clearTimeout(unexpectedPauseTimerRef.current);
          unexpectedPauseTimerRef.current = null;
        }
      } else if (
        !userPausedRef.current &&
        !isEndedRef.current &&
        !terminalErrorRef.current &&
        !replaceInFlightRef.current &&
        AppState.currentState === "active" &&
        playbackTraceStateRef.current.playingLogged
      ) {
        const nowMs = Date.now();
        unexpectedPauseTimesRef.current = unexpectedPauseTimesRef.current.filter((t) => nowMs - t <= 30_000);
        if (unexpectedPauseTimesRef.current.length < 6) {
          unexpectedPauseTimesRef.current.push(nowMs);
          if (unexpectedPauseTimerRef.current) clearTimeout(unexpectedPauseTimerRef.current);
          unexpectedPauseTimerRef.current = setTimeout(() => {
            unexpectedPauseTimerRef.current = null;
            if (!aliveRef.current || isStale() || userPausedRef.current || isEndedRef.current || terminalErrorRef.current || AppState.currentState !== "active") return;
            try {
              playIntentRef.current = true;
              if (animePlayback) animePlaybackIntentRef.current = true;
              player.play();
            } catch {}
          }, 280);
          return;
        }
      }
      isPlayingRef.current = reported;
      playIntentRef.current = reported;
      setIsPlaying(reported);
      setBuffering(false);
      if (e.isPlaying && !playbackTraceStateRef.current.playingLogged) {
        playbackTraceStateRef.current.playingLogged = true;
        logPlaybackStage(
          playbackTraceStateRef.current.url,
          "playing",
          `elapsed_ms=${Date.now() - playbackTraceStateRef.current.assignedAt}`,
        );
      }
      if (e.isPlaying && manualSeekErrorTimeoutRef.current) {
        clearTimeout(manualSeekErrorTimeoutRef.current);
        manualSeekErrorTimeoutRef.current = null;
      }
    });
    const sub2 = player.addListener("statusChange", (e: any) => {
      if (!aliveRef.current || isStale()) return;
      if (e.status === "loading") {
        setBuffering(true);
        const traceState = playbackTraceStateRef.current;
        const isSeekLoading = !!seekRecoveryRef.current || !!pendingSeekRef.current;
        if (traceState.playingLogged && !isSeekLoading && !traceState.rebufferStartedAt) {
          const nowMs = Date.now();
          traceState.rebufferStartedAt = nowMs;
          traceState.rebufferCount += 1;
          traceState.rebufferTimestamps = [
            ...traceState.rebufferTimestamps.filter((t) => nowMs - t <= 60_000),
            nowMs,
          ];
          logPlaybackStage(
            traceState.url,
            "rebuffer_start",
            `count=${traceState.rebufferCount}`,
          );
          /* Repeated stutter on this source: move to the next source at the
             same position instead of leaving the viewer buffering. The error
             effect owns the actual switch and its cycle cap. */
          if (
            !isLocalPlayback &&
            shouldPromoteOnRebufferBurst({
              hasAlternative: srcIdxRef.current + 1 < playableSourcesRef.current.length,
              rebufferTimestamps: traceState.rebufferTimestamps,
              nowMs,
            })
          ) {
            traceState.rebufferTimestamps = [];
            logPlaybackStage(traceState.url, "rebuffer_burst_switch", `count=${traceState.rebufferCount}`);
            setError(true);
            setBuffering(false);
            return;
          }
        }
        /* loading الناتج عن تغيير الموضع ليس بداية تحميل مصدر جديد. */
        if (seekRecoveryRef.current) return;
        if (!playbackTraceStateRef.current.loadingAt) {
          playbackTraceStateRef.current.loadingAt = Date.now();
          logPlaybackStage(
            playbackTraceStateRef.current.url,
            "loading",
            `elapsed_ms=${Date.now() - playbackTraceStateRef.current.assignedAt}`,
          );
        }
        /* Anime CDNs can deliver a first segment slowly. Allow 25s for startup,
           and 40s for a rebuffer; the 25s + 12s stall recovery remains the
           earlier guard for a player that claims to be playing but makes no progress. */
        const loadTimeoutMs = resolveHybridLoadTimeoutMs({
          hasStartedPlayback: traceState.playingLogged,
          animePlayback,
        });
        /* Repeated native loading notifications must not keep extending the
           deadline indefinitely in either Anime or Dubbed playback modes. */
        if (!loadTimeoutRef.current) {
          if (loadTimeoutRef.current) clearTimeout(loadTimeoutRef.current);
          loadTimeoutRef.current = setTimeout(() => {
            loadTimeoutRef.current = null;
            if (!aliveRef.current || isStale()) return;
            logPlaybackStage(
              playbackTraceStateRef.current.url,
              "load_timeout",
              `timeout_ms=${loadTimeoutMs}`,
            );
            console.warn(
              `[RiftPlayer] ⏱ timeout (${Math.round(loadTimeoutMs / 1000)}s) — ${playableSourcesRef.current[srcIdxRef.current]?.label || "?"}`,
            );
            setError(true);
            setBuffering(false);
          }, loadTimeoutMs);
        }
      } else {
        /* أي حالة غير loading → ألغِ الـ timeout */
        if (loadTimeoutRef.current) { clearTimeout(loadTimeoutRef.current); loadTimeoutRef.current = null; }
        /* انتهت عملية replace() الجارية (نجاحاً أو فشلاً) — حرِّر القفل ونفِّذ أي
           تبديل مصدر تراكم أثناء الانتظار (انظر replaceInFlightRef أعلاه). */
        if (e.status === "readyToPlay" || e.status === "error") {
          const traceState = playbackTraceStateRef.current;
          if (traceState.rebufferStartedAt) {
            const rebufferDuration = Date.now() - traceState.rebufferStartedAt;
            traceState.rebufferStartedAt = 0;
            logPlaybackStage(
              traceState.url,
              e.status === "readyToPlay" ? "rebuffer_end" : "rebuffer_error",
              `duration_ms=${rebufferDuration} count=${traceState.rebufferCount}`,
            );
          }
          if (replaceSafetyTimerRef.current) { clearTimeout(replaceSafetyTimerRef.current); replaceSafetyTimerRef.current = null; }
          replaceInFlightRef.current = false;
          const pending = pendingSwitchIdxRef.current;
          pendingSwitchIdxRef.current = null;
          if (pending !== null && !isStale() && aliveRef.current) {
            switchSourceRef.current?.(pending);
            /* This status belongs to the source that just finished replacing.
               Do not let its ready/error branch alter the newly selected source. */
            return;
          }
        }
        if (e.status === "readyToPlay") {
          void markPlayerLaunchReady();
          setBuffering(false);
          setError(false);
          if (engine === "nova-media3" && preferredPlaybackSpeed !== 1) {
            try { player.playbackRate = preferredPlaybackSpeed; } catch {}
          }
          if (manualSeekErrorTimeoutRef.current) {
            clearTimeout(manualSeekErrorTimeoutRef.current);
            manualSeekErrorTimeoutRef.current = null;
          }
          terminalErrorRef.current = false;
          if (!playbackTraceStateRef.current.readyLogged) {
            playbackTraceStateRef.current.readyLogged = true;
            logPlaybackStage(
              playbackTraceStateRef.current.url,
              "ready_to_play",
              `elapsed_ms=${Date.now() - playbackTraceStateRef.current.assignedAt}`,
            );
          }
          console.log(`[RiftPlayer] ✅ readyToPlay: ${playableSources[srcIdx]?.label || "?"}`);
          const pendingSeek = seekRecoveryRef.current;
          if (pendingSeek) {
            if (pendingSeek.restorePending) {
              /* إعادة تحميل نفس المصدر تعيد الموضع إلى الصفر؛ أعد target بعد
                 جاهزية الـ pipeline، لا أثناء loading. */
              pendingSeek.restorePending = false;
              try { player.currentTime = pendingSeek.target; } catch {}
              if (seekRecoveryTimerRef.current) clearTimeout(seekRecoveryTimerRef.current);
              seekRecoveryTimerRef.current = setTimeout(() => {
                seekRecoveryTimerRef.current = null;
                seekRecoveryRef.current = null;
              }, 8_000);
            } else {
              if (seekRecoveryTimerRef.current) {
                clearTimeout(seekRecoveryTimerRef.current);
                seekRecoveryTimerRef.current = null;
              }
              seekRecoveryRef.current = null;
            }
          }
          /* ── Restore position on readyToPlay (server-switch or initial resume) ──
             Doing this here (not in the polling timer) ensures we only seek AFTER
             the new stream is actually buffered, preventing conflicts with loading. */
          const swPos = switchPosRef.current;
          const initPos = initialPosition && initialPosition > 3 ? initialPosition : 0;
          const restorePos = swPos > 0.5 ? swPos : initPos;
          if (!resumedRef.current && restorePos > 0.5) {
            resumedRef.current = true;
            switchPosRef.current = 0;
            const rawDur = Number((player as any).duration);
            const safeTarget = Number.isFinite(rawDur) && rawDur > 5
              ? Math.min(restorePos, Math.max(0, rawDur - 2))
              : restorePos;
            const expiresAt = Date.now() + 9_000;
            pendingRestoreRef.current = { target: safeTarget, retries: 0, expiresAt };
            pendingSeekRef.current = { target: safeTarget, expiresAt };
            positionRef.current = safeTarget;
            setPosition(safeTarget);
            const curNative = Number((player as any).currentTime) || 0;
            if (Math.abs(curNative - safeTarget) > 2.5) {
              try { player.currentTime = safeTarget; } catch {}
            }
          }
          try {
            if (!animePlayback || animePlaybackIntentRef.current) player.play();
            else player.pause();
          } catch {}
        }
        else if (e.status === "error") {
          void markPlayerLaunchOutcome("error");
          const manualSeek = pendingSeekRef.current;
          if (
            manualSeek &&
            Date.now() < manualSeek.expiresAt &&
            !(animePlayback && seekRecoveryRef.current)
          ) {
            setBuffering(true);
            if (!manualSeekErrorTimeoutRef.current) {
              manualSeekErrorTimeoutRef.current = setTimeout(() => {
                manualSeekErrorTimeoutRef.current = null;
                if (!aliveRef.current || isStale() || pendingSeekRef.current !== manualSeek) return;
                if ((player as any).status === "error") {
                  if (animePlayback && !seekRecoveryRef.current) {
                    beginSeekRecovery(manualSeek.target);
                    const recovery = seekRecoveryRef.current as SeekRecoveryState | null;
                    if (recovery) {
                      recovery.retries = 1;
                      recovery.restorePending = true;
                    }
                    setSourceReloadNonce(value => value + 1);
                    return;
                  }
                  pendingSeekRef.current = null;
                  setPostSeekPct(null);
                  setError(true);
                  setBuffering(false);
                }
              }, 6_000);
            }
            return;
          }
          const pendingSeek = seekRecoveryRef.current;
          if (pendingSeek && pendingSeek.retries < 1) {
            /* بعض إصدارات Media3 تبلغ error عند seek قبل أن تعيد بناء
               HLS pipeline. أعد نفس المصدر مرة واحدة، من دون إظهار شاشة
               "مصادر بديلة" أو تدوير القائمة. */
            pendingSeek.retries += 1;
            pendingSeek.restorePending = true;
            setError(false);
            setBuffering(true);
            if (replayTimeoutRef.current) clearTimeout(replayTimeoutRef.current);
            replayTimeoutRef.current = setTimeout(() => {
              replayTimeoutRef.current = null;
              if (!aliveRef.current || !seekRecoveryRef.current) return;
              setSourceReloadNonce(value => value + 1);
            }, 250);
            return;
          }
          if (pendingSeek) {
            if (seekRecoveryTimerRef.current) {
              clearTimeout(seekRecoveryTimerRef.current);
              seekRecoveryTimerRef.current = null;
            }
            if (replayTimeoutRef.current) {
              clearTimeout(replayTimeoutRef.current);
              replayTimeoutRef.current = null;
            }
            seekRecoveryRef.current = null;
          }
          const curSrc = playableSourcesRef.current[srcIdxRef.current];
          const retryKey = String(srcIdxRef.current) + ":" + (curSrc?.url || "");
          if (curSrc && shouldRetryWithFreshToken(curSrc.url, getBaseUrl(), authRetryKeyRef.current === retryKey)) {
            authRetryKeyRef.current = retryKey;
            setError(false);
            setBuffering(true);
            const pos = Number(player.currentTime);
            if (Number.isFinite(pos) && pos > 0.5) { switchPosRef.current = pos; resumedRef.current = false; }
            refreshAuthToken().then(t => { if (t) { mediaTokenRef.current = t; setMediaToken(t); } }).catch(() => {}).finally(() => {
              if (aliveRef.current) setSourceReloadNonce(value => value + 1);
            });
            return;
          }
          setError(true);
          setBuffering(false);
          /* تفاصيل الخطأ — ضرورية لتشخيص مشاكل ExoPlayer/AVPlayer مع المصادر */
          logPlaybackStage(playbackTraceStateRef.current.url, "player_error");
          logPlayerErrorOnce(
            String((e as any)?.error?.message || "player status error"),
            curSrc,
          );
          console.error("[RiftPlayer] ❌ خطأ في التشغيل");
        }
      }
    });
    const sub3 = engine === "nova-media3"
      ? (player as any).addListener("playToEnd", () => {
          if (!aliveRef.current || isStale()) return;
          setIsEnded(true);
          setIsPlaying(false);
        })
      : null;
    playerSubscriptionsRef.current = sub3 ? [sub1, sub2, sub3] : [sub1, sub2];
    return () => {
      try { sub1.remove(); } catch {}
      try { sub2.remove(); } catch {}
      try { sub3?.remove(); } catch {}
      playerSubscriptionsRef.current = playerSubscriptionsRef.current.filter(
        subscription => subscription !== sub1 && subscription !== sub2 && subscription !== sub3,
      );
      /* ⚠️ لا نُلغي loadTimeoutRef هنا — هذا الـ effect يُعاد تشغيله عند تغيير
         playableSources (وصول مصادر جديدة من الخلفية). إلغاء الـ timeout هنا
         كان يُزيل الحماية من الـ black-screen بينما المشغّل لا يزال في loading.
         الـ timeout يُلغى فقط في: Master cleanup (unmount) أو statusChange نفسه. */
    };
  }, [player, initialPosition, srcIdx, sourceReloadNonce, beginSeekRecovery, animePlayback]); // eslint-disable-line
  /* ✅ أُزيل playableSources من deps — كان يُعيد تسجيل الـ listeners عند كل وصول
     مصدر جديد مما يُلغي loadTimeoutRef الجاري ويُعطّل حماية الـ black-screen. */

  /* ─── Auto-advance on error ─── */
  const consecutiveErrorsRef = useRef(0);
  /* Rescue budget across brief readyToPlay cycles: timestamps of automatic
     source switches. Never reset by a short successful play. */
  const autoSwitchTimestampsRef = useRef<number[]>([]);
  /* MAX_SOURCE_CYCLES: حد أقصى لعدد المصادر المُجرَّبة تلقائياً قبل الاستسلام.
     بدون هذا الحد، إذا أضافت الـ background fetches مصادر جديدة لـ frozenSources
     أثناء الدوران، يستمر RiftPlayer في المحاولة للأبد → كل مصدر يفتح buffer جديد
     → OOM بعد عدة حلقات → كراش التطبيق. */
  const MAX_SOURCE_CYCLES = 8;
  /* نحفظ onError في ref حتى لا يُعيد useEffect التنفيذ عند كل re-render للـ parent
     (الدالة الـ inline في watch.tsx تتغير مرجعاً عند كل render وهذا يلغي timeout التبديل) */
  const onErrorRef = useRef(onError);
  useEffect(() => { onErrorRef.current = onError; }, [onError]);
  /* ref دائم لـ playableSources.length — يتحدث دائماً بدون إعادة تشغيل أي effect */
  const playableCountRef = useRef(playableSources.length);
  useEffect(() => { playableCountRef.current = playableSources.length; }, [playableSources.length]);

  useEffect(() => {
    if (!error) {
      consecutiveErrorsRef.current = 0;
      setIsAutoCycling(false);
      setIsWaitingForSources(false);
      if (waitForSrcTimerRef.current) { clearTimeout(waitForSrcTimerRef.current); waitForSrcTimerRef.current = null; }
      return;
    }
    if (!aliveRef.current) return;
    /* نقرأ الطول من ref — يعكس القيمة الأحدث دون إعادة تشغيل هذا الـ effect */
    const curLen = playableCountRef.current;
    if (isLocalPlayback) {
      setIsAutoCycling(false);
      setIsWaitingForSources(false);
      return;
    }
    if (curLen <= 1) {
      /* ── انتظر حتى 8 ثوانٍ لوصول مصادر من الخلفية قبل الاستسلام ──
         هذا يمنع الخروج الفوري عندما يفشل المصدر الأول بينما المصادر الأخرى
         لا تزال تُحمَّل (kawaii يُشغَّل تلقائياً وقد يفشل في ثانية واحدة،
         بينما anifox/sanime/anslayer قد تصل خلال 5-15 ثانية) */
      setIsAutoCycling(true);
      setIsWaitingForSources(true);
      if (waitForSrcTimerRef.current) clearTimeout(waitForSrcTimerRef.current);
      waitForSrcTimerRef.current = setTimeout(() => {
        waitForSrcTimerRef.current = null;
        if (!aliveRef.current) return;
        setIsWaitingForSources(false);
        setIsAutoCycling(false);
        /* تحقق مجدداً — قد وصلت مصادر خلال فترة الانتظار */
        if (playableCountRef.current > 1) {
          /* وصلت مصادر جديدة → سيُعالجها الـ effect الآخر (playableSources.length) */
          return;
        }
        if (!terminalErrorRef.current) {
          terminalErrorRef.current = true;
          onErrorRef.current?.();
        }
      }, 8_000);
      return;
    }
    consecutiveErrorsRef.current += 1;
    /* لا تدور في حلقة — جرّب المصادر التالية بحد أقصى MAX_SOURCE_CYCLES */
    const nextIdx = srcIdx + 1;
    if (
      nextIdx >= curLen
      || consecutiveErrorsRef.current >= MAX_SOURCE_CYCLES
      || !shouldAllowAutoSourceSwitch({
        switchTimestamps: autoSwitchTimestampsRef.current,
        nowMs: Date.now(),
      })
    ) {
      setIsAutoCycling(false); // كل المصادر جُرِّبت أو وصلنا للحد الأقصى
      if (!terminalErrorRef.current) {
        terminalErrorRef.current = true;
        onErrorRef.current?.();
      }
      return;
    }
    setIsAutoCycling(true); // suppress full error UI — show silent loading instead
    autoSwitchTimestampsRef.current = [
      ...autoSwitchTimestampsRef.current.filter((ts) => Date.now() - ts <= 180_000),
      Date.now(),
    ];
    const t = setTimeout(() => switchSource(nextIdx), 600);
    return () => clearTimeout(t);
  }, [error, isLocalPlayback, srcIdx]); // eslint-disable-line

  /* ── عندما تصل مصادر جديدة أثناء انتظار البديل → جرّب الأول الجديد فوراً ── */
  useEffect(() => {
    if (!isWaitingForSources) return;
    if (playableSources.length <= 1) return;
    /* وصل مصدر إضافي → الغِ timer الانتظار وانتقل إليه */
    if (waitForSrcTimerRef.current) { clearTimeout(waitForSrcTimerRef.current); waitForSrcTimerRef.current = null; }
    if (seekRecoveryTimerRef.current) { clearTimeout(seekRecoveryTimerRef.current); seekRecoveryTimerRef.current = null; }
    if (replayTimeoutRef.current) { clearTimeout(replayTimeoutRef.current); replayTimeoutRef.current = null; }
    seekRecoveryRef.current = null;
    setIsWaitingForSources(false);
    setIsAutoCycling(false);
    consecutiveErrorsRef.current = 0;
    terminalErrorRef.current = false;
    /* تبديل للمصدر التالي (index 1) */
    switchSource(1);
  }, [playableSources.length, isWaitingForSources]); // eslint-disable-line
  /* ✅ أُزيل playableSources.length من deps — كان يُعيد تشغيل هذا الـ effect عند كل
     وصول مصدر جديد من الخلفية بينما error=true، مما يرفع consecutiveErrorsRef
     بسرعة لـ MAX_SOURCE_CYCLES ويستدعي onError() قبل محاولة أي مصدر. */

  /* ─── تبديل المصدر عندما يُغيِّر الـ parent قيمة initialSourceIndex (المستخدم اختار مصدراً مختلفاً) ─── */
  const prevInitSourceIdxRef = useRef(initialSourceIndex ?? 0);
  useEffect(() => {
    const newIdx = initialSourceIndex ?? 0;
    if (newIdx !== prevInitSourceIdxRef.current) {
      prevInitSourceIdxRef.current = newIdx;
      switchSource(newIdx);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSourceIndex]);

  /* ─── مزامنة refs الحالة مع polling ─── */
  useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
  useEffect(() => { isErrorRef.current = error; }, [error]);
  useEffect(() => { isEndedRef.current = isEnded; }, [isEnded]);

  /* ─── Pause background activity to prevent Background ANRs ─── */
  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") {
        stallRef.current = { lastPos: positionRef.current, lastAt: 0 };
        stallNudgeTriedRef.current = false;
        void markPlayerLaunchOutcome("backgrounded");
      } else if (isPlayingRef.current) {
        stallRef.current = { lastPos: positionRef.current, lastAt: Date.now() };
      }
    });
    return () => sub.remove();
  }, []);

  /* ─── Progress polling ─── */
  useEffect(() => {
    // Some signed CDN segments take 17+ seconds to arrive. Do not switch away
    // from a healthy source while that request is still within its normal range.
    const id = setInterval(() => {
      const { stallTimeoutMs: STALL_TIMEOUT_MS, stallRecoveryMs: STALL_RECOVERY_TIMEOUT_MS } =
        resolveHybridStallTimings();
      if (AppState.currentState && AppState.currentState !== "active") {
        stallRef.current = { lastPos: positionRef.current, lastAt: 0 };
        return;
      }
      try {
        const rawPos = player.currentTime;
        const rawDur = player.duration;
        const pos = (typeof rawPos === "number" && isFinite(rawPos) && rawPos >= 0) ? rawPos : 0;
        const reportedDuration = (typeof rawDur === "number" && isFinite(rawDur) && rawDur > 0)
          ? rawDur
          : 0;
        if (reportedDuration > 0) {
          durationRef.current = reportedDuration;
          setDuration(reportedDuration);
        }
        const dur = reportedDuration || durationRef.current;
        const pendingRestore = pendingRestoreRef.current;
        if (pendingRestore) {
          const restoreTarget = dur > 5
            ? Math.min(pendingRestore.target, Math.max(0, dur - 2))
            : pendingRestore.target;
          const tolerance = Math.max(2.5, dur * 0.008);
          const reachedRestore = Math.abs(pos - restoreTarget) <= tolerance ||
            (pos > restoreTarget && pos - restoreTarget <= Math.max(6, dur * 0.015));
          if (reachedRestore) {
            pendingRestoreRef.current = null;
          } else if (Date.now() < pendingRestore.expiresAt) {
            if (dur > 0 && pos < Math.max(3, restoreTarget - 4) && pendingRestore.retries < 3) {
              pendingRestore.retries += 1;
              pendingRestore.target = restoreTarget;
              if (pendingSeekRef.current) pendingSeekRef.current.target = restoreTarget;
              try { player.currentTime = restoreTarget; } catch {}
            }
          } else {
            pendingRestoreRef.current = null;
          }
        }
        let awaitingInitialRestore = !resumedRef.current &&
          ((initialPosition && initialPosition > 3) || switchPosRef.current > 0.5);
        if (awaitingInitialRestore) {
          if (!restoreAwaitSinceRef.current) restoreAwaitSinceRef.current = Date.now();
          const restoreTarget = switchPosRef.current > 0.5
            ? switchPosRef.current
            : (initialPosition || 0);
          // A missed readyToPlay must not freeze the bar at the resume
          // position while playback/subtitles advance past it.
          if ((player.playing && pos > restoreTarget + 2)
            || Date.now() - restoreAwaitSinceRef.current > 9_000) {
            resumedRef.current = true;
            restoreAwaitSinceRef.current = 0;
            awaitingInitialRestore = false;
          }
        } else {
          restoreAwaitSinceRef.current = 0;
        }
        // A lost seekbar release (SurfaceView overlay) must not leave the
        // bar frozen in drag mode while playback advances.
        if (isDraggingRef.current && dragLastMoveAtRef.current
          && Date.now() - dragLastMoveAtRef.current > 15_000) {
          isDraggingRef.current = false;
          setIsDragging(false);
        }
        const pendingSeek = pendingSeekRef.current;
        let awaitingNativeSeek = awaitingInitialRestore || Boolean(pendingRestoreRef.current);
        if (pendingSeek) {
          const tolerance = Math.max(1.5, dur * 0.004);
          const reachedTarget = Math.abs(pos - pendingSeek.target) <= tolerance;
          // Playback overtaking the target also confirms the seek. The old
          // upper bound left the bar frozen at the target forever when a
          // delayed seek was overtaken by more than a few seconds while
          // scenes/subtitles kept advancing (black-screen special build).
          const resumedPastTarget = shouldReleasePendingSeek({
            pos, target: pendingSeek.target, playing: !!player.playing, tolerance,
          }) && !reachedTarget;
          const activeSkipNow = activeSkipRef.current;
          const skipKeyframeSettled = Boolean(
            activeSkipNow &&
            activeSkipNow.key === skipScopeKeyRef.current &&
            Math.abs(activeSkipNow.end - pendingSeek.target) <= 0.6 &&
            isSkipKeyframeLanded({
              rawPosition: pos,
              startPosition: activeSkipNow.startPos,
              end: activeSkipNow.end,
              duration: dur,
            }),
          );
          if (reachedTarget || resumedPastTarget || skipKeyframeSettled) {
            logPlaybackStage(
              playbackTraceStateRef.current.url,
              "seek_settled",
              `target_s=${pendingSeek.target.toFixed(1)} actual_s=${pos.toFixed(1)}`,
            );
            pendingSeekRef.current = null;
            setPostSeekPct(null);
            const activeSkip = activeSkipRef.current;
            const skipConfirmed = Boolean(
              activeSkip &&
              activeSkip.key === skipScopeKeyRef.current &&
              Math.abs(activeSkip.end - pendingSeek.target) <= 0.6 &&
              isSkipKeyframeLanded({
                rawPosition: pos,
                startPosition: activeSkip.startPos,
                end: activeSkip.end,
                duration: dur,
              })
            );
            if (skipConfirmed && activeSkip) {
              activeSkipRef.current = null;
              if (skipConfirmTimerRef.current) {
                clearTimeout(skipConfirmTimerRef.current);
                skipConfirmTimerRef.current = null;
              }
              const settledSegment = activeSkip.segment;
              const settledScope = activeSkip.key;
              setDismissedSkipRanges(current => ({
                key: settledScope,
                intro: settledSegment === "intro" ? true : (current.key === settledScope ? current.intro : false),
                outro: settledSegment === "outro" ? true : (current.key === settledScope ? current.outro : false),
              }));
            }
            if (seekRecoveryRef.current?.target === pendingSeek.target) {
              if (seekRecoveryTimerRef.current) clearTimeout(seekRecoveryTimerRef.current);
              seekRecoveryTimerRef.current = null;
              seekRecoveryRef.current = null;
            }
            if (postSeekTimer.current) {
              clearTimeout(postSeekTimer.current);
              postSeekTimer.current = null;
            }
            if (manualSeekErrorTimeoutRef.current) {
              clearTimeout(manualSeekErrorTimeoutRef.current);
              manualSeekErrorTimeoutRef.current = null;
            }
          } else if (Date.now() < pendingSeek.expiresAt) {
            awaitingNativeSeek = true;
            setPosition(pendingSeek.target);
            positionRef.current = pendingSeek.target;
          } else {
            logPlaybackStage(
              playbackTraceStateRef.current.url,
              "seek_timeout",
              `target_s=${pendingSeek.target.toFixed(1)}`,
            );
            pendingSeekRef.current = null;
            setPostSeekPct(null);
          }
        }
        if (!awaitingNativeSeek) {
          positionRef.current = pos;
          if (!isDraggingRef.current) setPosition(pos);
          if (dur > 0 && onProgressRef.current && !isDraggingRef.current) onProgressRef.current(pos, dur);
          if (pos > 0 && !playbackTraceStateRef.current.progressLogged) {
            playbackTraceStateRef.current.progressLogged = true;
            logPlaybackStage(
              playbackTraceStateRef.current.url,
              "first_progress",
              `elapsed_ms=${Date.now() - playbackTraceStateRef.current.assignedAt}`,
            );
          }
        }
        if (dur > 0 && pos >= dur - 0.5) {
          setIsEnded(true);
          setIsPlaying(false);
        }
        /* ── Buffer bar tracking ── */
        try {
          const rawBuffered = Number((player as any).bufferedPosition);
          const buf = Number.isFinite(rawBuffered) && rawBuffered > 0 ? rawBuffered : 0;
          setBufferedPct(dur > 0 ? Math.min(Math.max(buf / dur, 0), 1) : 0);
        } catch {}
        /* ── Stall detection: شاشة سوداء صامتة بدون error event ──
           ننتظر استجابة CDN بطيئة قبل اعتبار المصدر معطلاً، ثم نعطي محاولة
           إنعاش واحدة بمهلة أقصر قبل الانتقال للمصدر التالي.
           نتجاهل حالة الإيقاف المؤقت أو نهاية الحلقة أو حالة الخطأ الموجودة. */
        const stallNow = Date.now();
        const monitorStall = shouldMonitorPlaybackStall({
          isPlaying: isPlayingRef.current,
          userPaused: userPausedRef.current,
          hasStartedPlayback: playbackTraceStateRef.current.playingLogged,
          isError: isErrorRef.current,
          isEnded: isEndedRef.current,
          isLocalPlayback,
          duration: dur,
          isDragging: isDraggingRef.current,
          pendingSeek: pendingSeekRef.current,
          nowMs: stallNow,
        });
        if (monitorStall) {
          const evalRes = evaluateStallAction({
            pos,
            lastPos: stallRef.current.lastPos,
            lastAt: stallRef.current.lastAt,
            nowMs: stallNow,
            nudgeTried: stallNudgeTriedRef.current,
            stallTimeoutMs: STALL_TIMEOUT_MS,
            stallRecoveryMs: STALL_RECOVERY_TIMEOUT_MS,
          });
          stallRef.current = { lastPos: evalRes.nextLastPos, lastAt: evalRes.nextLastAt };
          stallNudgeTriedRef.current = evalRes.nextNudgeTried;
          if (evalRes.action === "nudge") {
            /* محاولة إنعاش أولى بدون إزعاج المستخدم: نفس ما يفعله يدوياً بالتقديم
               قليلاً — كثيراً ما يكفي لتحرير اختناق مؤقت في البث أو إعادة فتح TCP. */
            console.warn("[RiftPlayer] 🟡 stall detected — trying silent nudge before giving up");
            try {
              const nudgeTarget = pos + 0.4;
              beginSeekRecovery(nudgeTarget);
              player.currentTime = nudgeTarget;
              if (!animePlayback || animePlaybackIntentRef.current) player.play();
            } catch {}
          } else if (evalRes.action === "failover") {
            console.warn(`[RiftPlayer] 🔴 stall persists after nudge — switching source`);
            setError(true);
            setBuffering(false);
          }
        } else {
          // ليس في حالة تشغيل نشط (أو سحب/إيقاف مؤقت) — أعد ضبط العداد لتجنّب false positive
          stallRef.current = { lastPos: pos, lastAt: isDraggingRef.current ? stallNow : 0 };
        }
      } catch {}
    }, 1000);
    progressTimer.current = id;
    return () => {
      clearInterval(id);
      if (progressTimer.current === id) progressTimer.current = null;
    };
  }, [animePlayback, beginSeekRecovery, isLocalPlayback, player]); // eslint-disable-line

  /* ─── Pad 6 black-screen watchdog ───
     NovaMedia3 TextureView on large tablets can play audio/subtitles with a
     black picture and no reported duration (0:51 / 0:00). Recreate the
     surface once via same-source force reload; if the signature persists,
     open the isolated player (default SurfaceView) at the same position. */
  const blackScreenRef = useRef<{
    key: string; checks: number; attempts: number; lastActionAt: number;
    remountAt: number; remountPos: number; advancedSinceRemount: boolean;
  }>({ key: "", checks: 0, attempts: 0, lastActionAt: 0, remountAt: 0, remountPos: 0, advancedSinceRemount: false });
  useEffect(() => {
    if (engine !== "nova-media3" || !isTablet || tvMode) return;
    const id = setInterval(() => {
      if (AppState.currentState && AppState.currentState !== "active") return;
      const srcKey = `${srcIdxRef.current}:${playableSourcesRef.current[srcIdxRef.current]?.url || ""}`;
      const st = blackScreenRef.current;
      if (st.key !== srcKey) {
        st.key = srcKey; st.checks = 0; st.attempts = 0; st.lastActionAt = 0;
        st.remountAt = 0; st.remountPos = 0; st.advancedSinceRemount = false;
      }
      if (isErrorRef.current || isEndedRef.current || isDraggingRef.current || pendingSeekRef.current) return;
      const pos = Number((player as any)?.currentTime) || positionRef.current || 0;
      const dur = Number((player as any)?.duration) || durationRef.current || 0;
      const playing = Boolean((player as any)?.playing) || isPlayingRef.current;
      // The frozen Pad 6 frame showed a play icon (player paused itself),
      // so phase B keys off the user's play intent, not the playing flag.
      const intentToPlay = playing || (animePlayback ? animePlaybackIntentRef.current : isPlayingRef.current);
      if (st.remountAt > 0 && pos > st.remountPos + 2) st.advancedSinceRemount = true;
      if (playing && pos >= 8 && dur <= 0) {
        st.checks += 1;
      } else {
        st.checks = 0;
        // Do NOT reset attempts when a duration appears: on Pad 6 the
        // remount produced a duration (24:02) with a still-black, frozen
        // picture, and resetting here is why escalation never happened.
        if (st.attempts === 0) return;
      }
      const now = Date.now();
      if (now - st.lastActionAt < 8_000) return;
      const action = resolveTabletBlackScreenAction({
        platformOS: Platform.OS, engine, isTablet, tvMode, playing,
        position: pos, duration: dur, sustainedChecks: st.checks,
        attempts: st.attempts, isolatedAvailable: Boolean(onOpenIsolated),
        intentToPlay,
        postRemountStalledMs: st.remountAt > 0 ? now - st.remountAt : 0,
        positionAdvancedSinceRemount: st.advancedSinceRemount,
      });
      if (action === "none") return;
      st.attempts += 1; st.checks = 0; st.lastActionAt = now;
      const src = playableSourcesRef.current[srcIdxRef.current];
      console.warn(`[RiftPlayer] tablet black-screen watchdog: ${action} at ${pos.toFixed(1)}s dur=${dur.toFixed(0)} isolated=${Boolean(onOpenIsolated)}`);
      logPlayerError({
        message: `tablet_black_screen_${action}_iso${onOpenIsolated ? 1 : 0}_pos${Math.round(pos)}_dur${Math.round(dur)}`,
        url: src?.url, site: src?.site,
      });
      if (action === "remount-surface") {
        st.remountAt = now; st.remountPos = pos; st.advancedSinceRemount = false;
        switchPosRef.current = pos; resumedRef.current = false;
        setBuffering(true);
        setSourceReloadNonce(value => value + 1);
      } else if (action === "open-isolated") {
        onOpenIsolated?.(pos, src?.url);
      } else {
        // No isolated native module in this APK: hand over to the existing
        // error auto-cycle, which tries the next server at this position.
        switchPosRef.current = pos; resumedRef.current = false;
        setBuffering(false);
        setError(true);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [engine, isTablet, tvMode, player, onOpenIsolated, animePlayback]);

  /* ─── Subtitle cue lookup (lightweight interval + overlap-safe search + TV zero-glitch guard) ─── */
  const effectiveCues = useMemo(
    () => (subtitlesDisabled
      ? []
      : capSubtitleCues(subCues?.length ? subCues : loadedCues)),
    [subtitlesDisabled, subCues, loadedCues],
  );
  useEffect(() => {
    if (subRafRef.current) { cancelAnimationFrame(subRafRef.current); subRafRef.current = null; }
    if (!effectiveCues.length || !subOn) { setActiveCue(null); return; }
    const sorted = [...effectiveCues].sort((a, b) => a.start - b.start);
    let lastKey = "";
    let lastValidCt = positionRef.current || 0;
    const poll = () => {
      try {
        if (!AppState.currentState || AppState.currentState === "active") {
          const stableCt = resolveStableSubtitleTime(
            player.currentTime,
            lastValidCt > 0 ? lastValidCt : positionRef.current,
            isPlayingRef.current,
          );
          if (stableCt === null) return;
          lastValidCt = stableCt;
          /* Apply user offset: positive offset → look earlier in subtitle timeline (fixes late subs) */
          const cue = findActiveSubtitleCue(sorted, stableCt - subOffsetRef.current);
          const key = cue ? `${cue.start}|${cue.end}|${cue.text}` : "";
          if (key !== lastKey) { lastKey = key; setActiveCue(cue); }
        }
      } catch {}
    };
    poll();
    // Lightweight cadence: avoids 60fps native bridge saturation on Android TV while keeping <120ms sync precision
    const intervalId = setInterval(poll, tvMode ? 120 : 80);
    return () => { clearInterval(intervalId); };
  }, [effectiveCues, subOn, player, subtitlesDisabled, tvMode]);

  /* ─── VTT loading when source changes ─── */
  /* Cache priority:
     0. urlCueCacheRef (in-memory per URL) — instant, no stutter when switching servers
     1. AsyncStorage (translated subs only, keyed by episode)
     2. Network fetch
  */
  useEffect(() => {
    if (subtitlesDisabled) {
      setLoadedCues([]);
      setSubOn(false);
      setAutoSubSource(null);
      subtitleAbortRef.current?.abort();
      subtitleAbortRef.current = null;
      if (subtitleTimeoutRef.current) {
        clearTimeout(subtitleTimeoutRef.current);
        subtitleTimeoutRef.current = null;
      }
      return;
    }

    const rawUrl = currentSrc?.subtitleUrl;
    if (!rawUrl) {
      setLoadedCues([]);
      /* إيقاف الترجمة تلقائياً عند التبديل لمصدر بلا subtitle —
         يمنع ظهور نص فارغ أو ترجمة قديمة من المصدر السابق */
      setSubOn(false);
      return;
    }

    /* ── ملف ترجمة محلي (file://) للتشغيل بلا إنترنت 100% ── */
    if (rawUrl.startsWith("file://")) {
      let localCancelled = false;
      setSubOffset(0);
      subOffsetRef.current = 0;
      setSubLoading(true);
      FileSystem.readAsStringAsync(rawUrl)
        .then((text) => {
          if (localCancelled) return;
          const cues = parseVTT(text);
          setLoadedCues(cues);
          if (cues.length > 0) setSubOn(true);
        })
        .catch(() => {
          if (!localCancelled) setLoadedCues([]);
        })
        .finally(() => {
          if (!localCancelled && aliveRef.current) setSubLoading(false);
        });
      return () => {
        localCancelled = true;
      };
    }

    /* ── حساب الـ URL الخام واختيار مسار الجلب ──
       proxy-text only fixes CORS/referer; it does not translate. Treating it
       as translated caused KW/MP English tracks to bypass Arabic translation.
       Conversely, a dl.opensubtitles.org track is human Arabic even when the
       source (e.g. KW) is not flagged isArabic: fetch it directly, never
       machine-translate it (Pad6 crash mitigation). */
    const base = getBaseUrl();
    const { url, innerUrl, isDirectArabic } = resolveSubtitleFetchUrl({
      rawUrl,
      isArabic: currentSrc?.isArabic,
      subLang,
      baseUrl: base,
    });

    rawSubUrlRef.current = innerUrl; // حفظ الـ URL الخام

    /* ── 0. In-memory URL cache — instant when same URL (server switch) ── */
    const urlHit = urlCueCacheRef.current.get(url);
    if (urlHit?.length) {
      setLoadedCues(urlHit);
      setSubOn(true);
      return;
    }

    setSubOffset(0);
    subOffsetRef.current = 0;
    let cancelled = false;
    const streamAbort = new AbortController(); // هوست هنا حتى نتمكن من إلغائه في cleanup
    subtitleAbortRef.current?.abort();
    subtitleAbortRef.current = streamAbort;
    if (subtitleTimeoutRef.current) {
      clearTimeout(subtitleTimeoutRef.current);
      subtitleTimeoutRef.current = null;
    }

    /* مفتاح الكاش خاص بكل لغة لتجنب إرجاع cues الإنجليزية حين يطلب المستخدم العربية */
    const cacheKey = (anilistId && episode && subLang === "ar") ? `sub-ar-v3-${anilistId}-${episode}` : null;
    const isTranslated = !isDirectArabic
      && (url.includes("translate-vtt") || url.includes("proxy-text"));

    (async () => {
      /* ── 1. Check AsyncStorage cache first (translated subs only) ── */
      if (cacheKey && isTranslated) {
        try {
          const cached = await AsyncStorage.getItem(cacheKey);
          if (cached && !cancelled) {
            const cues: SubCue[] = capSubtitleCues(JSON.parse(cached));
            if (cues.length > 0 && _hasCompleteArabicCoverage(cues)) {
              setCueCacheEntry(url, cues); // populate URL cache (size-limited)
              setLoadedCues(cues);
              setSubOn(true);
              return;
            }
          }
        } catch {}
      }

      if (cancelled) return;

      if (cancelled) return;

      if (url.includes("translate-vtt")) {
        // 🌊 متدفق: ترجمة عربية chunk by chunk عبر SSE
        setSubLoading(true);
        setLoadedCues([]);
        const streamTimeout = setTimeout(() => {
          subtitleTimeoutRef.current = null;
          streamAbort.abort();
        }, 90_000);
        subtitleTimeoutRef.current = streamTimeout;

        let allCues: SubCue[] = [];
        _fetchStreamedSubtitles(url, (incoming) => {
          if (cancelled) return;
          allCues = _mergeCues(allCues, incoming);
          setLoadedCues(allCues);
          setSubOn(true);
          if (allCues.length > 0) setSubLoading(false);
        }, streamAbort.signal).then(() => {
          if (subtitleTimeoutRef.current === streamTimeout) {
            clearTimeout(streamTimeout);
            subtitleTimeoutRef.current = null;
          }
          if (cancelled) return;
          setSubLoading(false);
          if (allCues.length > 0 && _hasCompleteArabicCoverage(allCues)) {
            setCueCacheEntry(url, allCues);
            if (cacheKey && isTranslated) {
              AsyncStorage.setItem(cacheKey, JSON.stringify(allCues)).catch(() => {});
              /* نظّف مفاتيح الترجمة القديمة (sub-ar-*) — ابقَ على آخر 10 فقط */
              AsyncStorage.getAllKeys().then(keys => {
                const subKeys = keys.filter(k => k.startsWith("sub-ar-") && k !== cacheKey);
                if (subKeys.length > 10) {
                  AsyncStorage.multiRemove(subKeys.slice(0, subKeys.length - 10)).catch(() => {});
                }
              }).catch(() => {});
            }
          }
        }).catch(() => {
          if (subtitleTimeoutRef.current === streamTimeout) {
            clearTimeout(streamTimeout);
            subtitleTimeoutRef.current = null;
          }
          if (!cancelled) setSubLoading(false);
        });
      } else {
        // VTT/SRT نص مباشر
        setSubLoading(true);
        setLoadedCues([]);
        const directTimeout = setTimeout(() => {
          subtitleTimeoutRef.current = null;
          streamAbort.abort();
        }, 30_000);
        subtitleTimeoutRef.current = directTimeout;
        fetch(withMediaToken(url, mediaTokenRef.current, getBaseUrl()), {
          headers: { "Accept": "text/vtt,text/plain,*/*" },
          signal: streamAbort.signal,
        }).then(async r => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          if (cancelled) return;
          const text = await r.text();
          if (cancelled) return;
          const cues = parseVTT(text);
          if (cues.length > 0) {
            setLoadedCues(cues);
            setSubOn(true);
          }
          const isRemoteSub = /^https?:\/\//i.test(url);
          if (subLang === "ar" && isRemoteSub && cues.length >= 10 && !_hasCompleteArabicCoverage(cues)) {
            const repairUrl = withMediaToken(
              `${getBaseUrl()}/api/anime/translate-vtt-stream?url=${encodeURIComponent(url)}&from=ar&to=ar`,
              mediaTokenRef.current,
              getBaseUrl(),
            );
            let repaired: SubCue[] = [];
            await _fetchStreamedSubtitles(repairUrl, (incoming) => {
              if (cancelled) return;
              repaired = _mergeCues(repaired, incoming);
              if (repaired.length > 0) {
                setLoadedCues(repaired);
                setSubOn(true);
              }
            }, streamAbort.signal).catch(() => {});
            if (!cancelled && repaired.length > 0 && _hasCompleteArabicCoverage(repaired)) {
              setCueCacheEntry(url, repaired);
            }
          } else if (cues.length > 0) {
            setCueCacheEntry(url, cues);
          }
        }).catch(() => {
          if (!cancelled) setLoadedCues([]);
        }).finally(() => {
          if (subtitleTimeoutRef.current === directTimeout) {
            clearTimeout(directTimeout);
            subtitleTimeoutRef.current = null;
          }
          if (!cancelled) setSubLoading(false);
        });
      }
    })();

    return () => {
      cancelled = true;
      streamAbort.abort();
      if (subtitleAbortRef.current === streamAbort) subtitleAbortRef.current = null;
      if (subtitleTimeoutRef.current) {
        clearTimeout(subtitleTimeoutRef.current);
        subtitleTimeoutRef.current = null;
      }
      if (aliveRef.current) setSubLoading(false);
    };
  }, [currentSrc?.subtitleUrl, currentSrc?.site, srcIdx, anilistId, episode, subLang, subtitlesDisabled]); // eslint-disable-line

  /* ─── Auto-enable subtitles when source provides a subtitle URL ─── */
  useEffect(() => {
    if (subtitlesDisabled) {
      setSubOn(false);
      setLoadedCues([]);
      setAutoSubSource(null);
    } else if (currentSrc?.subtitleUrl) {
      setSubOn(true);
    }
  }, [currentSrc?.subtitleUrl, subtitlesDisabled]);

  /* ─── Flip screen — rotate 180° using CSS transform (no surface recreation = no black flash) ─── */
  const flipScreen = useCallback(() => {
    setIsFlipped(f => !f);
  }, []);

  /* ─── Portrait / Landscape toggle — تبديل فوري وسلس بدون تعتيم الأزرار أو تجميد السطح ─── */
  const togglePortrait = useCallback(() => {
    setShowFitMenu(false);
    setShowSpeedMenu(false);
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
    if (rotationAnimTimerRef.current) {
      clearTimeout(rotationAnimTimerRef.current);
      rotationAnimTimerRef.current = null;
    }
    isRotatingRef.current = false;
    const nextPortrait = !requestedPortrait;
    setRequestedPortrait(nextPortrait);

    // Ensure controls remain crisp at full opacity across the orientation transition.
    isHidingControlsRef.current = false;
    controlsVisibleRef.current = true;
    controlsAtFullOpacityRef.current = true;
    setShowControls(true);
    controlsOpacity.stopAnimation();
    controlsOpacity.setValue(1);

    if (onToggleOrientation) {
      onToggleOrientation(nextPortrait);
    } else {
      requestOrientation(
        nextPortrait
          ? ScreenOrientation.OrientationLock.PORTRAIT_UP
          : ScreenOrientation.OrientationLock.LANDSCAPE,
      );
    }
    schedHideRef.current?.();
  }, [requestedPortrait, onToggleOrientation, requestOrientation, controlsOpacity]);

  /* ─── Screenshot ─── */
  const rootViewRef = useRef<View>(null);
  const takeScreenshot = useCallback(async () => {
    if (Platform.OS === "web") {
      Alert.alert("لقطة الشاشة", "هذه الميزة متاحة على الهاتف فقط.");
      return;
    }
    const wasShowingControls = showControls;
    try {
      const VS = await import("react-native-view-shot" as any);
      /* Hide the player chrome before capturing the root so the saved image
         contains the video frame and subtitles, not the control buttons. */
      if (wasShowingControls) {
        setShowControls(false);
        if (hideTimer.current) clearTimeout(hideTimer.current);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      let uri: string;
      uri = await VS.captureRef(rootViewRef, { format: "jpg", quality: 0.95, result: "tmpfile" });
      const ML = await import("expo-media-library" as any);
      const perm = await ML.requestPermissionsAsync(true);
      if (perm.status !== "granted") {
        if (perm.canAskAgain === false) {
          Alert.alert(
            "الإذن مطلوب",
            "اسمح للتطبيق بالوصول إلى الصور من إعدادات الهاتف لحفظ لقطة الشاشة.",
            [
              { text: "إلغاء", style: "cancel" },
              { text: "فتح الإعدادات", onPress: () => Linking.openSettings().catch(() => {}) },
            ],
          );
        } else {
          Alert.alert("لم تُحفظ اللقطة", "يلزم السماح بحفظ الصور أولاً.");
        }
        return;
      }
      await ML.saveToLibraryAsync(uri);
      if (screenshotSavedTimerRef.current) clearTimeout(screenshotSavedTimerRef.current);
      if (aliveRef.current) {
        setScreenshotSaved(true);
        screenshotSavedTimerRef.current = setTimeout(() => {
          screenshotSavedTimerRef.current = null;
          if (aliveRef.current) setScreenshotSaved(false);
        }, 1400);
      }
    } catch (error) {
      console.warn("[RiftPlayer] screenshot failed", error);
      Alert.alert("تعذّر حفظ اللقطة", "حاول مرة أخرى بعد منح إذن الصور.");
    } finally {
      if (wasShowingControls && aliveRef.current) {
        setShowControls(true);
        fadeInRef.current?.();
      }
    }
  }, [showControls]);

  /* ─── Orientation change listener + live geometry sync ─── */
  useLayoutEffect(() => {
    if (tvMode || !winWidth || !winHeight) return;
    if (controlsVisibleRef.current && !isHidingControlsRef.current && !controlsAtFullOpacityRef.current) {
      controlsAtFullOpacityRef.current = true;
      controlsOpacity.stopAnimation();
      controlsOpacity.setValue(1);
    }
    const raf = requestAnimationFrame(() => {
      if (aliveRef.current) measureSeekBar();
    });
    const remeasureTimer = setTimeout(() => {
      if (aliveRef.current) measureSeekBar();
    }, 90);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(remeasureTimer);
    };
  }, [winWidth, winHeight, tvMode, controlsOpacity, measureSeekBar]);

  useEffect(() => {
    const detect = async () => {
      try {
        const o = await ScreenOrientation.getOrientationAsync();
        setRequestedPortrait(
          o === ScreenOrientation.Orientation.PORTRAIT_UP ||
          o === ScreenOrientation.Orientation.PORTRAIT_DOWN
        );
      } catch {}
    };
    if (!onToggleOrientation) detect();
    const sub = ScreenOrientation.addOrientationChangeListener((e) => {
      const o = e.orientationInfo.orientation;
      const nextP =
        o === ScreenOrientation.Orientation.PORTRAIT_UP ||
        o === ScreenOrientation.Orientation.PORTRAIT_DOWN;
      setRequestedPortrait(prev => (prev === nextP ? prev : nextP));
      // Re-sync seekbar & gesture bounds after 180° landscape flips (notch side swap)
      seekBarMeasureGenerationRef.current += 1;
      seekBarBoundsRef.current = null;
      setTimeout(() => { if (aliveRef.current) measureSeekBar(); }, 120);
    });
    return () => {
      sub.remove();
      if (rotationAnimTimerRef.current) {
        clearTimeout(rotationAnimTimerRef.current);
        rotationAnimTimerRef.current = null;
      }
    };
  }, [onToggleOrientation]);

  /* ─── Mute sync + initial maximum real volume ─── */
  useEffect(() => {
    try {
      if (isMuted) { prevVolRef.current = volumeRef.current; player.volume = 0; }
      else {
        /* expo-video يقبل 1 كأقصى مستوى حقيقي للصوت */
        player.volume = 1;
      }
    } catch {}
  }, [isMuted, player]);

  /* ─── Server-resolved skip timings: only request independently missing parts ─── */
  useEffect(() => {
    const previous = fetchedSkipTimes?.key === skipScopeKey
      ? fetchedSkipTimes
      : null;
    const needsIntro = !resolvedSkipTimes.intro;
    const needsOutro = !resolvedSkipTimes.outro;
    const pendingIntro = needsIntro && !previous?.checkedIntro;
    const pendingOutro = needsOutro && !previous?.checkedOutro;
    const retryDelay = Math.max(0, (previous?.retryAt ?? 0) - Date.now());
    if (!pendingIntro && !pendingOutro) return;
    if (retryDelay > 0) {
      const timer = setTimeout(() => setSkipFetchRetryTick(value => value + 1), retryDelay);
      return () => clearTimeout(timer);
    }
    const requestIntro = pendingIntro;
    const requestOutro = pendingOutro;
    if (!currentSrc?.url || !anilistId || !episode) return;
    const base = getBaseUrl();
    if (!base) return;

    const ctrl = new AbortController();
    (async () => {
      try {
        const params = new URLSearchParams({
          anilistId: String(anilistId),
          ep: String(episode),
          intro: requestIntro ? "1" : "0",
          outro: requestOutro ? "1" : "0",
        });
        const response = await secureFetch(
          `${base}/api/anime/skip-times?${params.toString()}`,
          { signal: ctrl.signal },
        );
        const payload = await response.json().catch(() => null);
        if (!payload || ctrl.signal.aborted) return;
        const nextIntro = validateSkipInterval(payload?.intro);
        const nextOutro = validateSkipInterval(payload?.outro);
        const current = fetchedSkipTimes?.key === skipScopeKey
          ? fetchedSkipTimes
          : {
              key: skipScopeKey,
              intro: null,
              outro: null,
              checkedIntro: false,
              checkedOutro: false,
              retryAt: 0,
            };
        const retryAfterMs = Number(payload?.retryAfterMs);
        const retryAt = Number.isFinite(retryAfterMs) && retryAfterMs > 0
          ? Date.now() + retryAfterMs
          : response.ok ? 0 : Date.now() + 60_000;
        setFetchedSkipTimes({
          key: skipScopeKey,
          intro: nextIntro ?? current.intro,
          outro: nextOutro ?? current.outro,
          checkedIntro: current.checkedIntro
            || (typeof payload?.checkedIntro === "boolean"
              ? payload.checkedIntro
              : response.ok && requestIntro),
          checkedOutro: current.checkedOutro
            || (typeof payload?.checkedOutro === "boolean"
              ? payload.checkedOutro
              : response.ok && requestOutro),
          retryAt,
        });
      } catch {}
    })();
    return () => ctrl.abort();
  }, [
    anilistId,
    episode,
    currentSrc?.url,
    skipScopeKey,
    duration,
    fetchedSkipTimes,
    skipFetchRetryTick,
    resolvedSkipTimes.intro?.start,
    resolvedSkipTimes.intro?.end,
    resolvedSkipTimes.outro?.start,
    resolvedSkipTimes.outro?.end,
  ]);

  /* ─── Auto-fetch subtitles via subtitle-tracks API (wyzie.ru + SubDL + HiAnime) ─── */
  useEffect(() => {
    if (subtitlesDisabled) {
      setLoadedCues([]);
      setAutoSubSource(null);
      setSubOn(false);
      return;
    }
    /* Fallback only: never race a source subtitleUrl with a second track,
       and never fetch smart subs for a source that opted out. */
    if (!shouldFetchSubtitleTracks({
      subtitleUrl: currentSrc?.subtitleUrl,
      wantsSmartSub: currentSrc?.wantsSmartSub,
      subtitlesDisabled,
      hasPropCues: !!subCues?.length,
      anilistId,
      episode,
    })) return;
    const ctrl = new AbortController(); // يُلغى عند unmount أو تغيير الحلقة
    setAutoSubSource(null);
    (async () => {
      try {
        const base = getBaseUrl();
        if (!base) return;
        const params = new URLSearchParams({
          anilistId: String(anilistId),
          ep: String(episode),
        });
        const res = await fetch(
          `${base}/api/anime/subtitle-tracks?${params}`,
          { signal: ctrl.signal },
        );
        if (!res.ok || ctrl.signal.aborted) return;
        const data = await res.json();
        const tracks: any[] = data.tracks || [];
        if (ctrl.signal.aborted || tracks.length === 0) return;

        /* Store raw English URL for language switching */
        const enTrack = tracks.find((t: any) => t.lang === "en");
        const arTrack = tracks.find((t: any) => t.lang === "ar");
        if (enTrack?.url) {
          autoRawSubUrlRef.current = enTrack.url.startsWith("/")
            ? `${base}${enTrack.url}` : enTrack.url;
        }

        /* Pick track based on current language preference */
        // Keep Arabic as the default on every source/episode. Only honor
        // English after the user explicitly selected it; a previous source's
        // fallback must never silently switch the next source to English.
        const track = userSelectedSubLangRef.current && subLang === "en"
          ? (enTrack || arTrack || tracks[0])
          : (arTrack || enTrack || tracks[0]);
        if (!track?.url) return;

        const rawTrackUrl = track.url.startsWith("/") ? `${base}${track.url}` : track.url;

        /* إذا طلب المستخدم عربي لكن المسار إنجليزي → ترجمة تلقائية —
           باستثناء OpenSubtitles: ترجمة بشرية عربية حتى لو صُنّفت إنجليزية */
        const trackIsDirectArabic = isOpenSubtitlesDirectUrl(rawTrackUrl);
        const trackUrl = (subLang === "ar" && track.lang !== "ar" && !trackIsDirectArabic)
          ? `${base}/api/anime/translate-vtt?url=${encodeURIComponent(rawTrackUrl)}&from=en&to=ar`
          : rawTrackUrl;

        setSubLoading(true);

        /* ── fetch + parse: translate-vtt → JSON, others → VTT text ── */
        const vttRes = await fetch(withMediaToken(trackUrl, mediaTokenRef.current, getBaseUrl()), {
          headers: { Accept: "application/json,text/vtt,text/plain,*/*" },
          signal: ctrl.signal,
        });
        if (!vttRes.ok || ctrl.signal.aborted) return;

        let cues: SubCue[] = [];
        if (trackUrl.includes("translate-vtt")) {
          const d = await vttRes.json() as { cues?: Array<{timing: string; text: string}> };
          cues = (d.cues || [])
            .map((c: any) => {
              const [s, e] = (c.timing || "").split("-->").map((x: string) => x.trim());
              return { start: parseVTTTime(s), end: parseVTTTime(e), text: (c.text || "").trim() };
            })
            .filter((c: SubCue) => c.start < c.end && c.text.length > 0);
        } else {
          const text = await vttRes.text();
          if (ctrl.signal.aborted) return;
          cues = parseVTT(text);
        }

        cues = capSubtitleCues(cues);
        if (cues.length > 0 && !ctrl.signal.aborted) {
          setLoadedCues(cues);
          setSubOn(true);
          setAutoSubSource(track.lang === "ar" || trackIsDirectArabic ? "wyzie-ar" : "wyzie-en-translated");
        }
      } catch {}
      finally { if (!ctrl.signal.aborted) setSubLoading(false); }
    })();
    return () => { ctrl.abort(); setSubLoading(false); };
  }, [anilistId, episode, subLang, srcIdx, subtitlesDisabled, currentSrc?.subtitleUrl, currentSrc?.wantsSmartSub]); // eslint-disable-line

  /* ─── Subtitle panel slide animation ─── */
  useEffect(() => {
    Animated.timing(subPanelX, {
      toValue: showSubPanel ? 0 : 400,
      duration: 300,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [showSubPanel]);

  /* ─── Load seek duration preference (Anime Rift: manageTheInternalPlayerSeekDuration) ─── */
  useEffect(() => {
    AsyncStorage.getItem("nova-seek-duration").then(v => {
      if (!aliveRef.current) return;
      if (v) { const n = Number(v); setSeekDuration(n); seekDurationRef.current = n; }
    });
  }, []);

  /* ─── Sleep timer countdown ─── */
  useEffect(() => {
    if (sleepTimer === 0) { setSleepRemaining(0); return; }
    setSleepRemaining(sleepTimer * 60);
    const tick = setInterval(() => {
      setSleepRemaining(r => {
        if (r <= 1) {
          clearInterval(tick);
          if (aliveRef.current) {
            if (animePlayback) animePlaybackIntentRef.current = false;
            try { player.pause(); } catch {}
          }
          setSleepTimer(0);
          setSleepTriggeredCard(true);
          return 0;
        }
        return r - 1;
      });
    }, 1000);
    return () => clearInterval(tick);
  }, [sleepTimer, animePlayback]); // eslint-disable-line

  /* ─── Smart Episode Sleep Timer & Auto-Play ─── */
  useEffect(() => {
    if (!isEnded) {
      sleepEndHandledRef.current = false;
      setSleepNextCountdown(0);
      setAutoCountdown(0);
      return;
    }
    if (sleepEndHandledRef.current) return;
    const activeEps = getSmartSleepEpisodes(sleepSeriesKey);
    if (activeEps > 0) {
      sleepEndHandledRef.current = true;
      const transition = consumeEpisodeSleepTimer(activeEps);
      setSmartSleepEpisodes(transition.nextRemaining, sleepSeriesKey);
      setSleepEpisodesLeft(transition.nextRemaining);
      if (transition.shouldSleepNow) {
        if (animePlayback) animePlaybackIntentRef.current = false;
        try { player.pause(); } catch {}
        setSleepTriggeredCard(true);
        return;
      }
      if (transition.shouldAdvanceToNext && canAdvanceToNextEpisode({ onNextEpisode, episode, totalEps })) {
        setSleepNextCountdown(3);
        return;
      }
    }
    // Standard auto-play next episode when enabled (even without sleep timer)
    if (autoPlayEnabled && canAdvanceToNextEpisode({ onNextEpisode, episode, totalEps })) {
      sleepEndHandledRef.current = true;
      setAutoCountdown(5);
    }
  }, [isEnded, sleepSeriesKey, animePlayback, onNextEpisode, episode, totalEps, autoPlayEnabled]);

  useEffect(() => {
    if (autoCountdown <= 0) return;
    const t = setTimeout(() => {
      if (autoCountdown <= 1) {
        setAutoCountdown(0);
        if (aliveRef.current && autoPlayEnabled && onNextEpisode) {
          aliveRef.current = false;
          onNextEpisode();
        }
      } else {
        setAutoCountdown((c) => c - 1);
      }
    }, 1000);
    return () => clearTimeout(t);
  }, [autoCountdown, autoPlayEnabled, onNextEpisode]);

  useEffect(() => {
    if (sleepNextCountdown <= 0) return;
    const t = setTimeout(() => {
      if (sleepNextCountdown <= 1) {
        setSleepNextCountdown(0);
        if (aliveRef.current && onNextEpisode) {
          aliveRef.current = false;
          onNextEpisode();
        }
      } else {
        setSleepNextCountdown((c) => c - 1);
      }
    }, 1000);
    return () => clearTimeout(t);
  }, [sleepNextCountdown, onNextEpisode]);

  /* ─── Watch Party Hook (Ultra-Light In-Memory Room) ─── */
  const partyEpisodeSwitchRef = useRef<number | null>(null);
  const party = usePartyRoom({
    mode: "anime",
    mediaId: String(partyNavParams?.awSeries || anilistId || partyNavParams?.anime || title || "anime"),
    title: title || "أنمي",
    cover: partyNavParams?.cover,
    navParams: partyNavParams,
    onNavigateToRoom: onPartyNavigateRoom,
    getCurrentState: () => ({
      playing: isPlayingRef.current,
      positionSec: Math.floor(Number((player as any)?.currentTime || 0)),
      episodeNumber: episode ?? null,
    }),
    onRemoteState: (remote) => {
      if (!aliveRef.current) return;
      try {
        if (
          remote.episodeNumber != null &&
          episode != null &&
          remote.episodeNumber !== episode &&
          partyEpisodeSwitchRef.current !== remote.episodeNumber
        ) {
          partyEpisodeSwitchRef.current = remote.episodeNumber;
          if (onPartyEpisodeChange) {
            onPartyEpisodeChange(remote.episodeNumber);
          } else if (onEpisodeSelect) {
            onEpisodeSelect(remote.episodeNumber);
          }
          return;
        }
        const localTime = Number((player as any)?.currentTime || 0);
        if (Number.isFinite(remote.positionSec) && Math.abs(localTime - remote.positionSec) > 2.5) {
          (player as any).currentTime = remote.positionSec;
        }
        if (remote.playing && !isPlayingRef.current) {
          if (animePlayback) animePlaybackIntentRef.current = true;
          player.play();
        } else if (!remote.playing && isPlayingRef.current) {
          if (animePlayback) animePlaybackIntentRef.current = false;
          player.pause();
        }
      } catch {
        /* ignore */
      }
    },
  });

  /* ─── Controls show/hide ─── */
  const showTvRevealHintBriefly = useCallback(() => {
    if (revealHintTimer.current) {
      clearTimeout(revealHintTimer.current);
      revealHintTimer.current = null;
    }
    tvHintOpacity.stopAnimation();
    tvHintOpacity.setValue(0);
    setShowTvRevealHint(true);
    Animated.timing(tvHintOpacity, {
      toValue: 1,
      duration: 140,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
    revealHintTimer.current = setTimeout(() => {
      revealHintTimer.current = null;
      Animated.timing(tvHintOpacity, {
        toValue: 0,
        duration: 220,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) setShowTvRevealHint(false);
      });
    }, 1150);
  }, [tvHintOpacity]);

  const fadeOut = useCallback((durationMs = 175) => {
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
    isHidingControlsRef.current = true;
    controlsAtFullOpacityRef.current = false;
    controlsOpacity.stopAnimation();
    Animated.timing(controlsOpacity, {
      toValue: 0,
      duration: durationMs,
      easing: Easing.inOut(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished || !isHidingControlsRef.current) return;
      isHidingControlsRef.current = false;
      controlsVisibleRef.current = false;
      setShowControls(false);
      setShowFitMenu(false);
      setShowSpeedMenu(false);
      if (tvMode) showTvRevealHintBriefly();
    });
  }, [controlsOpacity, showTvRevealHintBriefly, tvMode]);
  fadeOutRef.current = fadeOut;

  const schedHide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (menuOpenRef.current) return;
    hideTimer.current = setTimeout(() => {
      if (menuOpenRef.current) return;
      fadeOut(280);
    }, tvMode ? 6500 : 5000);
  }, [fadeOut, tvMode]);
  const schedHideRef = useRef<(() => void) | null>(null);
  schedHideRef.current = schedHide;

  const fadeIn = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (revealHintTimer.current) {
      clearTimeout(revealHintTimer.current);
      revealHintTimer.current = null;
    }
    tvHintOpacity.stopAnimation();
    tvHintOpacity.setValue(0);
    if (showTvRevealHint) setShowTvRevealHint(false);
    // إذا كانت الأدوات ظاهرة بالفعل وبكامل سطوعها وليست قيد الإخفاء، نعيد ضبط المؤقت فقط
    if (controlsVisibleRef.current && !isHidingControlsRef.current && controlsAtFullOpacityRef.current) {
      schedHide();
      return;
    }
    isHidingControlsRef.current = false;
    controlsVisibleRef.current = true;
    controlsAtFullOpacityRef.current = true;
    setShowControls(true);
    controlsOpacity.stopAnimation();
    Animated.timing(controlsOpacity, {
      toValue: 1,
      duration: 150,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
    schedHide();
  }, [controlsOpacity, schedHide, showTvRevealHint]);
  fadeInRef.current = fadeIn;

  /* أي حركة D-pad تعني أن المستخدم ما زال يتنقل بين أدوات المشغل.
     أعد تشغيل مؤقت الإخفاء عند كل حركة، حتى يبدأ العد بعد توقفه فعلياً
     بدلاً من اختفاء الأزرار أثناء الوصول إلى الخيار المطلوب. */
  const keepTvControlsVisible = useCallback(() => {
    if (!tvMode) return;
    if (!showControls) {
      fadeIn();
      return;
    }
    schedHide();
  }, [fadeIn, schedHide, showControls, tvMode]);
  const keepTvControlsVisibleRef = useRef(keepTvControlsVisible);
  keepTvControlsVisibleRef.current = keepTvControlsVisible;

  const skipBtnRef = useRef<View | null>(null);
  const skipOutroBtnRef = useRef<View | null>(null);
  const skipBtnFocusedRef = useRef(false);
  const skipFocusedSegmentRef = useRef<"intro" | "outro" | null>(null);
  /* True while either skip pill is in range (mirrored each render below, for
     handlers defined before the range is computed). */
  const inSkipRangeRef = useRef(false);
  /* An arrow press since entering the skip range is a deliberate navigation
     choice: auto-focus must stop stealing focus and OK belongs to the
     control the viewer chose. Reset whenever the range is left. */
  const skipUserNavRef = useRef(false);
  /* Remote OK with hidden chrome must reach the skip pill even when native
     focus was lost to the reveal target; the action is refreshed each render
     once the skip handlers exist below. */
  const skipRemoteActionRef = useRef<((segment?: "intro" | "outro") => void) | null>(null);
  const skipPressGuardRef = useRef<{ key: string; segment: string; end: number; at: number } | null>(null);
  const skipConfirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeSkipRef = useRef<{
    key: string;
    segment: "intro" | "outro";
    end: number;
    startPos: number;
  } | null>(null);
  useEffect(() => () => {
    if (skipConfirmTimerRef.current) clearTimeout(skipConfirmTimerRef.current);
    activeSkipRef.current = null;
  }, []);

  /* لا نركّب مستمع D-pad عام هنا: بعض إصدارات Android TV/Expo تبني
     الشاشة بنجاح لكن تفشل أثناء تركيب هذا المستمع native. أحداث التركيز
     التي تمر عبر TvPressable تكفي لإعادة ضبط المؤقت بدون كسر شاشة المشغل. */
  const Pressable = useMemo(
    () =>
      React.forwardRef<View, React.ComponentProps<typeof TvPressable> & { skipControlsWake?: boolean }>(
        function PlayerPressable({ onFocus, skipControlsWake, ...pressableProps }, ref) {
          return (
            <TvPressable
              ref={ref}
              {...pressableProps}
              onFocus={(event: any) => {
                if (!skipControlsWake) {
                  keepTvControlsVisibleRef.current();
                }
                onFocus?.(event);
              }}
            />
          );
        },
      ),
    [],
  );

  useEffect(() => {
    fadeIn();
    return () => { if (hideTimer.current) clearTimeout(hideTimer.current); };
  }, []);

  /* ─── Back: the watch route switches back to portrait when the player closes ─── */
  const handleBack = useCallback(() => {
    onBack();
  }, [onBack]);

  /* ─── Actions ─── */
  const togglePlay = useCallback(() => {
    if (controlsVisibleRef.current && !isHidingControlsRef.current) {
      schedHide();
    } else {
      fadeIn();
    }
    const currentShouldPlay =
      Date.now() - lastPlayToggleAtRef.current < 420
        ? playIntentRef.current
        : (animePlayback ? animePlaybackIntentRef.current : isPlayingRef.current);
    const nextShouldPlay = !currentShouldPlay;
    lastPlayToggleAtRef.current = Date.now();
    userPausedRef.current = !nextShouldPlay;
    if (unexpectedPauseTimerRef.current) {
      clearTimeout(unexpectedPauseTimerRef.current);
      unexpectedPauseTimerRef.current = null;
    }
    playIntentRef.current = nextShouldPlay;
    isPlayingRef.current = nextShouldPlay;
    if (animePlayback) animePlaybackIntentRef.current = nextShouldPlay;
    setIsPlaying(nextShouldPlay);
    try {
      if (nextShouldPlay) player.play();
      else player.pause();
    } catch {}
  }, [player, fadeIn, schedHide, animePlayback]);

  const applySeek = useCallback((secs: number, forceDirect = false) => {
    const maxDuration = durationRef.current || Number((player as any)?.duration) || 0;
    if (maxDuration > 0 && durationRef.current <= 0) durationRef.current = maxDuration;
    if (!Number.isFinite(secs) || secs < 0) return;
    if (!Number.isFinite(maxDuration) || maxDuration <= 0) {
      /* Duration not registered yet (common in the first seconds, exactly
         when the intro pill is pressed): do not swallow the seek. Set the
         player position directly and let the skip confirmation loop retry
         once duration lands. */
      cancelSeekRecovery();
      pendingRestoreRef.current = null;
      resumedRef.current = true;
      switchPosRef.current = 0;
      tvSeekPendingTargetRef.current = null;
      activeTvProgressSlotRef.current = null;
      if (tvHoldCommitTimerRef.current) { clearTimeout(tvHoldCommitTimerRef.current); tvHoldCommitTimerRef.current = null; }
      if (btnSeekCommitTimerRef.current) { clearTimeout(btnSeekCommitTimerRef.current); btnSeekCommitTimerRef.current = null; }
      pendingSeekRef.current = { target: secs, expiresAt: Date.now() + 15_000 };
      setPosition(secs);
      positionRef.current = secs;
      setIsEnded(false);
      isEndedRef.current = false;
      try {
        const seekPlayer = player as typeof player & {
          seekTo?: (seconds: number, toleranceBefore?: number, toleranceAfter?: number) => void;
        };
        if (!forceDirect && animePlayback && typeof seekPlayer.seekTo === "function") {
          try { seekPlayer.seekTo(secs, 0.5, 0.5); } catch { player.currentTime = secs; }
        } else {
          player.currentTime = secs;
        }
      } catch {
        pendingSeekRef.current = null;
      }
      stallRef.current = { lastPos: secs, lastAt: Date.now() + 2500 };
      return;
    }
    const target = Math.min(Math.max(secs, 0), maxDuration);
    if (!Number.isFinite(target)) return;
    cancelSeekRecovery();
    pendingRestoreRef.current = null;
    resumedRef.current = true;
    switchPosRef.current = 0;
    tvSeekPendingTargetRef.current = null;
    activeTvProgressSlotRef.current = null;
    if (tvHoldCommitTimerRef.current) { clearTimeout(tvHoldCommitTimerRef.current); tvHoldCommitTimerRef.current = null; }
    if (btnSeekCommitTimerRef.current) { clearTimeout(btnSeekCommitTimerRef.current); btnSeekCommitTimerRef.current = null; }
    if (manualSeekErrorTimeoutRef.current) {
      clearTimeout(manualSeekErrorTimeoutRef.current);
      manualSeekErrorTimeoutRef.current = null;
    }
    if (postSeekTimer.current) {
      clearTimeout(postSeekTimer.current);
      postSeekTimer.current = null;
    }
    if (activeSkipRef.current && Math.abs(activeSkipRef.current.end - target) > 0.6) {
      activeSkipRef.current = null;
      if (skipConfirmTimerRef.current) {
        clearTimeout(skipConfirmTimerRef.current);
        skipConfirmTimerRef.current = null;
      }
    }
    pendingSeekRef.current = { target, expiresAt: Date.now() + (animePlayback ? 15_000 : 8_000) };
    logPlaybackStage(playbackTraceStateRef.current.url, "seek_requested", `target_s=${target.toFixed(1)}`);
    setPostSeekPct(target / maxDuration);
    setPosition(target);
    positionRef.current = target;
    setIsEnded(false);
    isEndedRef.current = false;
    if (animePlayback) beginSeekRecovery(target);
    try {
      const seekPlayer = player as typeof player & {
        seekTo?: (seconds: number, toleranceBefore?: number, toleranceAfter?: number) => void;
      };
      if (!forceDirect && animePlayback && typeof seekPlayer.seekTo === "function") {
        try {
          seekPlayer.seekTo(target, 0.5, 0.5);
        } catch {
          player.currentTime = target;
        }
      } else {
        player.currentTime = target;
      }
    } catch {
      pendingSeekRef.current = null;
      setPostSeekPct(null);
      return;
    }
    /* أعِد ضبط كاشف الـ stall مع فترة سماح 2.5 ثانية لمنع تجمد البث أو التدوير الخاطئ بعد التقديم */
    stallRef.current = { lastPos: target, lastAt: Date.now() + 2500 };
  }, [animePlayback, beginSeekRecovery, cancelSeekRecovery, player]);
  const seek = useCallback((secs: number) => {
    if (controlsVisibleRef.current && !isHidingControlsRef.current) {
      schedHide();
    } else {
      fadeIn();
    }
    applySeek(secs);
  }, [applySeek, fadeIn, schedHide]);
  seekRef.current = seek;

  /* تقديم/ترجيع مجمّع للأزرار (±10ث) — التكرار السريع يجمع الخطوات بسلاسة 60fps ويرسل seek واحد نظيف لـ ExoPlayer */
  const stepSeekSmooth = useCallback((deltaSec: number) => {
    const rawDur = durationRef.current || Number((player as any)?.duration) || 0;
    if (!Number.isFinite(rawDur) || rawDur <= 0) return;
    if (durationRef.current <= 0) durationRef.current = rawDur;
    const now = Date.now();
    const base = pendingSeekRef.current?.target ?? positionRef.current;
    if (btnSeekBurstStartRef.current === null) {
      btnSeekBurstStartRef.current = base;
    }
    const target = Math.min(Math.max(base + deltaSec, 0), rawDur);
    const totalDelta = target - btnSeekBurstStartRef.current;

    if (controlsVisibleRef.current && !isHidingControlsRef.current) {
      schedHide();
    } else {
      fadeIn();
    }
    pendingSeekRef.current = { target, expiresAt: now + 8000 };
    positionRef.current = target;
    setPosition(target);
    setPostSeekPct(target / rawDur);
    setFeedback({ type: "seek", value: target, delta: totalDelta });
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    feedbackTimer.current = setTimeout(() => {
      setFeedback(null);
      btnSeekBurstStartRef.current = null;
    }, 800);

    if (btnSeekCommitTimerRef.current) clearTimeout(btnSeekCommitTimerRef.current);
    btnSeekCommitTimerRef.current = setTimeout(() => {
      btnSeekCommitTimerRef.current = null;
      applySeek(target);
    }, 165);
  }, [applySeek, fadeIn, player, schedHide]);

  const tvHoldCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tvSeekKeyHeldRef = useRef(false);
  const tvSeekStreakRef = useRef(0);
  const tvSeekLastDirRef = useRef<1 | -1 | 0>(0);
  const tvSeekLastSourceRef = useRef<string>("");
  const tvSeekPendingTargetRef = useRef<number | null>(null);
  const syncTvProgressHandles = useCallback(() => {
    if (!tvMode) return;
    try {
      const h0 = findNodeHandle(tvProgressRingRefs.current[0]) ?? undefined;
      const h1 = findNodeHandle(tvProgressRingRefs.current[1]) ?? findNodeHandle(tvProgressRef.current) ?? undefined;
      const h2 = findNodeHandle(tvProgressRingRefs.current[2]) ?? undefined;
      const center = useNativeKeyBridge ? (findNodeHandle(tvProgressRef.current) ?? undefined) : h1;
      const nextLeft = useNativeKeyBridge ? center : (h0 ?? center);
      const nextRight = useNativeKeyBridge ? center : (h2 ?? center);
      const back = findNodeHandle(tvBackBtnRef.current) ?? undefined;
      const cc = findNodeHandle(tvCcBtnRef.current) ?? undefined;
      const seekBack = findNodeHandle(tvSeekBackBtnRef.current) ?? undefined;
      const play = findNodeHandle(tvPlayBtnRef.current) ?? undefined;
      const seekFwd = findNodeHandle(tvSeekFwdBtnRef.current) ?? undefined;
      const lock = findNodeHandle(tvLockBtnRef.current) ?? undefined;
      const mute = findNodeHandle(tvMuteBtnRef.current) ?? undefined;
      const episodes = findNodeHandle(tvEpisodesBtnRef.current) ?? undefined;
      const fit = findNodeHandle(tvFitBtnRef.current) ?? undefined;
      const speed = findNodeHandle(tvSpeedBtnRef.current) ?? undefined;
      const skipIntroHandle = findNodeHandle(skipBtnRef.current) ?? undefined;
      const skipOutroHandle = findNodeHandle(skipOutroBtnRef.current) ?? undefined;
      setTvSkipHandles(prev =>
        prev.intro === skipIntroHandle && prev.outro === skipOutroHandle
          ? prev
          : { intro: skipIntroHandle, outro: skipOutroHandle }
      );
      /* While a skip pill is in range it sits above the progress bar, so
         Up from the bar must reach it; outside the range the map returns
         to play exactly as before. */
      const skipUpHandle = inSkipRangeRef.current
        ? (skipIntroHandle ?? skipOutroHandle)
        : undefined;
      setTvProgressHandles(prev =>
        prev.center === center && prev.left === nextLeft && prev.right === nextRight
          ? prev
          : { left: nextLeft, center, right: nextRight }
      );
      setTvNavHandles(prev => (
        prev.back === back &&
        prev.cc === cc &&
        prev.seekBack === seekBack &&
        prev.play === play &&
        prev.seekFwd === seekFwd &&
        prev.lock === lock &&
        prev.mute === mute &&
        prev.episodes === episodes &&
        prev.fit === fit &&
        prev.speed === speed
      ) ? prev : { back, cc, seekBack, play, seekFwd, lock, mute, episodes, fit, speed });
      if (useNativeKeyBridge) {
        if (center) {
          (tvProgressRef.current as any)?.setNativeProps?.({
            nextFocusLeft: center,
            nextFocusRight: center,
            ...((skipUpHandle ?? play) ? { nextFocusUp: skipUpHandle ?? play } : {}),
            ...(lock ? { nextFocusDown: lock } : {}),
          });
        }
      } else {
        const ringIds = [h0, h1, h2];
        ringIds.forEach((id, idx) => {
          const node = tvProgressRingRefs.current[idx] as any;
          if (!id || !node) return;
          const prevId = ringIds[(idx + 2) % 3] ?? id;
          const nextId = ringIds[(idx + 1) % 3] ?? id;
          node.setNativeProps?.({
            nextFocusLeft: prevId,
            nextFocusRight: nextId,
            ...((skipUpHandle ?? play) ? { nextFocusUp: skipUpHandle ?? play } : {}),
            ...(lock ? { nextFocusDown: lock } : {}),
          });
        });
      }
    } catch {}
  }, [tvMode, useNativeKeyBridge]);

  const markTvProgressFocused = useCallback(() => {
    if (tvProgressBlurTimerRef.current) {
      clearTimeout(tvProgressBlurTimerRef.current);
      tvProgressBlurTimerRef.current = null;
    }
    progressFocusedRef.current = true;
    setIsTvProgressFocused(true);
  }, []);

  const markTvProgressBlurred = useCallback(() => {
    if (tvProgressBlurTimerRef.current) clearTimeout(tvProgressBlurTimerRef.current);
    tvProgressBlurTimerRef.current = setTimeout(() => {
      tvProgressBlurTimerRef.current = null;
      activeTvProgressSlotRef.current = null;
      tvRingRepeatCountRef.current = 0;
      progressFocusedRef.current = false;
      setIsTvProgressFocused(false);
    }, 80);
  }, []);

  const markOtherTvControlFocused = useCallback(() => {
    if (tvProgressBlurTimerRef.current) {
      clearTimeout(tvProgressBlurTimerRef.current);
      tvProgressBlurTimerRef.current = null;
    }
    lastFocusedOtherAtRef.current = Date.now();
    activeTvProgressSlotRef.current = null;
    tvRingRepeatCountRef.current = 0;
    progressFocusedRef.current = false;
    setIsTvProgressFocused(false);
  }, []);

  useEffect(() => {
    if (!showControls) {
      if (tvProgressBlurTimerRef.current) {
        clearTimeout(tvProgressBlurTimerRef.current);
        tvProgressBlurTimerRef.current = null;
      }
      activeTvProgressSlotRef.current = null;
      tvRingRepeatCountRef.current = 0;
      progressFocusedRef.current = false;
      setIsTvProgressFocused(false);
    } else {
      controlsShownAtRef.current = Date.now();
      if (!skipBtnFocusedRef.current) {
        lastNativeFocusTagRef.current = null;
      }
    }
  }, [showControls]);

  const syncTvMenuHandles = useCallback(() => {
    if (!tvMode) return;
    try {
      const nextFit = [0, 1, 2].map(i => findNodeHandle(tvFitOptionRefs.current[i]) ?? undefined);
      nextFit.forEach((h, i) => {
        if (!h) return;
        const up = i > 0 ? (nextFit[i - 1] ?? h) : h;
        const down = i < nextFit.length - 1 ? (nextFit[i + 1] ?? h) : h;
        (tvFitOptionRefs.current[i] as any)?.setNativeProps?.({
          nextFocusUp: up,
          nextFocusDown: down,
          nextFocusLeft: h,
          nextFocusRight: h,
        });
      });
      setTvFitHandles(prev => (
        prev.length === nextFit.length && prev.every((v, i) => v === nextFit[i]) ? prev : nextFit
      ));
      const nextSpeed = SPEEDS.map((_, i) => findNodeHandle(tvSpeedOptionRefs.current[i]) ?? undefined);
      nextSpeed.forEach((h, i) => {
        if (!h) return;
        const up = i > 0 ? (nextSpeed[i - 1] ?? h) : h;
        const down = i < nextSpeed.length - 1 ? (nextSpeed[i + 1] ?? h) : h;
        (tvSpeedOptionRefs.current[i] as any)?.setNativeProps?.({
          nextFocusUp: up,
          nextFocusDown: down,
          nextFocusLeft: h,
          nextFocusRight: h,
        });
      });
      setTvSpeedHandles(prev => (
        prev.length === nextSpeed.length && prev.every((v, i) => v === nextSpeed[i]) ? prev : nextSpeed
      ));
    } catch {}
  }, [tvMode]);

  useEffect(() => {
    if (!tvMode || (!showFitMenu && !showSpeedMenu)) return;
    const t1 = setTimeout(syncTvMenuHandles, 25);
    const t2 = setTimeout(syncTvMenuHandles, 110);
    const tFocus = setTimeout(() => {
      try {
        if (showFitMenu) {
          const fitIdx = contentFit === "contain" ? 0 : contentFit === "cover" ? 1 : 2;
          (tvFitOptionRefs.current[fitIdx] as any)?.focus?.();
        } else if (showSpeedMenu) {
          const spIdx = Math.max(0, SPEEDS.indexOf(speed));
          (tvSpeedOptionRefs.current[spIdx] as any)?.focus?.();
        }
      } catch {}
    }, 55);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(tFocus);
    };
  }, [tvMode, showFitMenu, showSpeedMenu, syncTvMenuHandles]);

  useEffect(() => {
    if (!tvMode || !showControls || showFitMenu || showSpeedMenu || showSubPanel) return;
    const t1 = setTimeout(syncTvProgressHandles, 45);
    const t2 = setTimeout(syncTvProgressHandles, 180);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [tvMode, showControls, showFitMenu, showSpeedMenu, showSubPanel, syncTvProgressHandles]);

  const commitPendingTvSeek = useCallback((fromKeyUp = false) => {
    tvSeekKeyHeldRef.current = false;
    if (tvHoldCommitTimerRef.current) {
      clearTimeout(tvHoldCommitTimerRef.current);
      tvHoldCommitTimerRef.current = null;
    }
    const target = tvSeekPendingTargetRef.current;
    if (target === null) return;
    const executeCommit = () => {
      tvHoldCommitTimerRef.current = null;
      const finalTarget = tvSeekPendingTargetRef.current;
      tvSeekPendingTargetRef.current = null;
      tvSeekStreakRef.current = 0;
      if (finalTarget !== null) {
        applySeek(finalTarget);
      }
    };
    if (fromKeyUp) {
      const delayMs = getTvSeekCommitDelayMs({ hasKeyUpEvent: true, isKeyHeld: false, isRapid: false });
      tvHoldCommitTimerRef.current = setTimeout(executeCommit, delayMs);
    } else {
      executeCommit();
    }
  }, [applySeek]);

  const performTvStepSeek = useCallback((
    direction: 1 | -1,
    repeatCount = 0,
    source: "native" | "keydown" | "tv_handler" | "ring" = "native",
  ) => {
    const maxDuration = durationRef.current || duration || Number((player as any)?.duration) || 0;
    if (!Number.isFinite(maxDuration) || maxDuration <= 0) return;
    if (durationRef.current <= 0) durationRef.current = maxDuration;
    const now = Date.now();
    if (
      !shouldAcceptTvSeekEvent({
        now,
        lastEventAt: lastTvSeekAtRef.current,
        lastEventSource: tvSeekLastSourceRef.current,
        source,
        direction,
        lastDirection: tvSeekLastDirRef.current,
        repeatCount,
      })
    ) {
      return;
    }
    lastTvSeekAtRef.current = now;
    tvSeekLastSourceRef.current = source;

    const sameDirRapid =
      tvSeekLastDirRef.current === direction &&
      (repeatCount > 0 || (now - lastTvSeekExecAtRef.current < 560));
    if (sameDirRapid) {
      tvSeekStreakRef.current = Math.min(tvSeekStreakRef.current + 1, 20);
    } else {
      tvSeekStreakRef.current = 0;
      tvSeekBurstStartRef.current = null;
    }
    tvSeekLastDirRef.current = direction;
    lastTvSeekExecAtRef.current = now;

    const currentBase = tvSeekPendingTargetRef.current ?? pendingSeekRef.current?.target ?? positionRef.current;
    if (tvSeekBurstStartRef.current === null) {
      tvSeekBurstStartRef.current = currentBase;
    }

    const baseStep = Math.max(5, Number(seekDurationRef.current) || 10);
    const step = computeTvSeekStep({ baseStep, streakSteps: tvSeekStreakRef.current });
    const target = Math.min(Math.max(currentBase + direction * step, 0), maxDuration);
    const totalDelta = target - (tvSeekBurstStartRef.current ?? currentBase);

    if (controlsVisibleRef.current && !isHidingControlsRef.current) {
      schedHide();
    } else {
      fadeIn();
    }
    tvSeekPendingTargetRef.current = target;
    pendingSeekRef.current = { target, expiresAt: now + 8000 };
    positionRef.current = target;
    setPosition(target);
    setPostSeekPct(target / maxDuration);
    setFeedback({ type: "seek", value: target, delta: totalDelta });
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    feedbackTimer.current = setTimeout(() => {
      setFeedback(null);
      tvSeekBurstStartRef.current = null;
    }, 950);

    if (tvHoldCommitTimerRef.current) clearTimeout(tvHoldCommitTimerRef.current);
    const commitDelayMs = getTvSeekCommitDelayMs({
      hasKeyUpEvent: false,
      isKeyHeld: tvSeekKeyHeldRef.current,
      isRapid: sameDirRapid || repeatCount > 0,
    });
    tvHoldCommitTimerRef.current = setTimeout(() => {
      tvHoldCommitTimerRef.current = null;
      tvSeekKeyHeldRef.current = false;
      const finalTarget = tvSeekPendingTargetRef.current;
      tvSeekPendingTargetRef.current = null;
      tvSeekStreakRef.current = 0;
      if (finalTarget !== null) {
        applySeek(finalTarget);
      }
    }, commitDelayMs);
  }, [applySeek, duration, fadeIn, player, schedHide]);

  useEffect(() => {
    return () => {
      tvSeekKeyHeldRef.current = false;
      tvSeekPendingTargetRef.current = null;
      if (tvHoldCommitTimerRef.current) clearTimeout(tvHoldCommitTimerRef.current);
      if (tvProgressBlurTimerRef.current) clearTimeout(tvProgressBlurTimerRef.current);
      if (btnSeekCommitTimerRef.current) clearTimeout(btnSeekCommitTimerRef.current);
    };
  }, []);

  const handleTvRingSlotFocus = useCallback((slotIndex: 0 | 1 | 2) => {
    markTvProgressFocused();
    const prevSlot = activeTvProgressSlotRef.current;
    activeTvProgressSlotRef.current = slotIndex;
    if (prevSlot === null || prevSlot === slotIndex) {
      syncTvProgressHandles();
      schedHide();
      return;
    }
    const direction = resolveTvRingSeekDirection(prevSlot, slotIndex, 3);
    if (!direction) {
      syncTvProgressHandles();
      schedHide();
      return;
    }
    const now = Date.now();
    if (now - tvRingLastStepAtRef.current < 420) {
      tvRingRepeatCountRef.current = Math.min(tvRingRepeatCountRef.current + 1, 12);
    } else {
      tvRingRepeatCountRef.current = 0;
    }
    tvRingLastStepAtRef.current = now;
    performTvStepSeek(direction, tvRingRepeatCountRef.current, "ring");
  }, [markTvProgressFocused, performTvStepSeek, schedHide, syncTvProgressHandles]);

  /* مزامنة التركيز الفعلي من نظام Android TV مباشرةً (يدعم شريط التقدم الأحادي وحلقة الـ 3 طبقات لنسخة v1.0.10) */
  useEffect(() => {
    if (Platform.OS !== "android" || !tvMode) return;
    const syncTag = (nextTag: number | null) => {
      lastNativeFocusTagRef.current = nextTag;
      if (!useNativeKeyBridge) {
        const introTag = findNodeHandle(skipBtnRef.current);
        const outroTag = findNodeHandle(skipOutroBtnRef.current);
        if (nextTag != null && (nextTag === introTag || nextTag === outroTag)) {
          skipBtnFocusedRef.current = true;
          skipFocusedSegmentRef.current = nextTag === introTag ? "intro" : "outro";
          skipUserNavRef.current = false;
          progressFocusedRef.current = false;
          activeTvProgressSlotRef.current = null;
        } else {
          skipBtnFocusedRef.current = false;
          skipFocusedSegmentRef.current = null;
        }
        const h0 = findNodeHandle(tvProgressRingRefs.current[0]);
        const h1 = findNodeHandle(tvProgressRingRefs.current[1]);
        const h2 = findNodeHandle(tvProgressRingRefs.current[2]);
        if (nextTag != null && (nextTag === h0 || nextTag === h1 || nextTag === h2)) {
          const slotIdx: 0 | 1 | 2 = nextTag === h0 ? 0 : nextTag === h1 ? 1 : 2;
          handleTvRingSlotFocus(slotIdx);
          return;
        }
        if (nextTag != null && (h0 || h1 || h2)) {
          lastFocusedOtherAtRef.current = Date.now();
          activeTvProgressSlotRef.current = null;
          tvRingRepeatCountRef.current = 0;
          if (progressFocusedRef.current) {
            markTvProgressBlurred();
          }
        }
        return;
      }
      const progressTag = findNodeHandle(tvProgressRef.current);
      if (nextTag == null) {
        /* Focus left every known view: never keep a stale skip-focus claim. */
        skipBtnFocusedRef.current = false;
        skipFocusedSegmentRef.current = null;
        return;
      }
      if (progressTag && nextTag === progressTag) {
        skipBtnFocusedRef.current = false;
        skipFocusedSegmentRef.current = null;
        markTvProgressFocused();
      } else {
        const introTag = findNodeHandle(skipBtnRef.current);
        const outroTag = findNodeHandle(skipOutroBtnRef.current);
        const skipTags = [introTag, outroTag];
        if (skipTags.includes(nextTag)) {
          /* Native focus is the truth: JS onFocus can be lost when the
             focus engine moves focus by requestFocus, which left OK
             doing nothing on the pill. Record WHICH pill holds it. */
          skipBtnFocusedRef.current = true;
          skipFocusedSegmentRef.current = nextTag === introTag ? "intro" : "outro";
          skipUserNavRef.current = false;
          progressFocusedRef.current = false;
          activeTvProgressSlotRef.current = null;
        } else {
          skipBtnFocusedRef.current = false;
          skipFocusedSegmentRef.current = null;
        }
        const otherTags = [
          findNodeHandle(tvBackBtnRef.current),
          findNodeHandle(tvCcBtnRef.current),
          findNodeHandle(tvSeekBackBtnRef.current),
          findNodeHandle(tvPlayBtnRef.current),
          findNodeHandle(tvSeekFwdBtnRef.current),
          findNodeHandle(tvLockBtnRef.current),
          findNodeHandle(tvMuteBtnRef.current),
          findNodeHandle(tvFitBtnRef.current),
          findNodeHandle(tvSpeedBtnRef.current),
          findNodeHandle(tvEpisodesBtnRef.current),
          ...skipTags,
        ];
        if (otherTags.includes(nextTag)) {
          lastFocusedOtherAtRef.current = Date.now();
          if (progressFocusedRef.current) {
            markTvProgressBlurred();
          }
        }
      }
    };
    const sub = DeviceEventEmitter.addListener("novaTvFocusChanged", (evt: any) => {
      const nextTag = typeof evt?.viewTag === "number" && evt.viewTag > 0 ? evt.viewTag : null;
      syncTag(nextTag);
    });
    return () => sub.remove();
  }, [tvMode, useNativeKeyBridge, handleTvRingSlotFocus, markTvProgressFocused, markTvProgressBlurred]);

  const checkIsOnTvProgressBar = useCallback(() => {
    const progressTag = findNodeHandle(tvProgressRef.current);
    const h0 = findNodeHandle(tvProgressRingRefs.current[0]);
    const h1 = findNodeHandle(tvProgressRingRefs.current[1]);
    const h2 = findNodeHandle(tvProgressRingRefs.current[2]);
    const curTag = lastNativeFocusTagRef.current ?? getLastNativeTvFocusTag();
    if (curTag != null && (curTag === h0 || curTag === h1 || curTag === h2)) {
      return true;
    }
    const otherTags = [
      findNodeHandle(tvBackBtnRef.current),
      findNodeHandle(tvCcBtnRef.current),
      findNodeHandle(tvSeekBackBtnRef.current),
      findNodeHandle(tvPlayBtnRef.current),
      findNodeHandle(tvSeekFwdBtnRef.current),
      findNodeHandle(tvLockBtnRef.current),
      findNodeHandle(tvMuteBtnRef.current),
      findNodeHandle(tvFitBtnRef.current),
      findNodeHandle(tvSpeedBtnRef.current),
      findNodeHandle(tvEpisodesBtnRef.current),
      findNodeHandle(skipBtnRef.current),
      findNodeHandle(skipOutroBtnRef.current),
    ];
    return isTvProgressBarFocused({
      progressFocused: progressFocusedRef.current,
      progressTag,
      lastNativeFocusTag: curTag,
      otherControlTags: otherTags,
      allowProgressPreferred: allowProgressPreferredRef.current,
      lastFocusedOtherAt: lastFocusedOtherAtRef.current,
      controlsShownAt: controlsShownAtRef.current,
    });
  }, []);

  const handleTvProgressKeyDown = useCallback((event: any) => {
    if (!tvMode || !showControls || !checkIsOnTvProgressBar()) return;
    const nativeEvent = event?.nativeEvent || {};
    const rawAction = nativeEvent.action ?? nativeEvent.eventKeyAction;
    const actionNum = rawAction !== undefined && rawAction !== null ? Number(rawAction) : 0;
    const keyCode = Number(nativeEvent.keyCode ?? nativeEvent.keycode);
    const repeatCount = Number(nativeEvent.repeatCount ?? 0);
    const eventName = String(
      nativeEvent.eventType ?? nativeEvent.key ?? nativeEvent.action ?? "",
    ).toLowerCase();
    const direction: 1 | -1 | 0 =
      keyCode === 21 || eventName.includes("left") ? -1 :
      keyCode === 22 || eventName.includes("right") ? 1 : 0;
    if (!direction) return;
    if (actionNum === 1) {
      commitPendingTvSeek(true);
      event?.preventDefault?.();
      return;
    }
    if (actionNum !== 0) return;
    markTvProgressFocused();
    performTvStepSeek(direction, repeatCount, "keydown");
    event?.preventDefault?.();
  }, [checkIsOnTvProgressBar, commitPendingTvSeek, markTvProgressFocused, performTvStepSeek, showControls, tvMode]);

  useEffect(() => {
    if (Platform.OS !== "android" || isLocked) return;
    const handleRemoteKey = (evt: any, source: "native" | "tv_handler" = "native") => {
      const rawAction = evt?.action ?? evt?.eventKeyAction;
      const actionNum = rawAction !== undefined && rawAction !== null ? Number(rawAction) : 0;
      const keyCode = Number(evt?.keyCode ?? evt?.keycode ?? 0);
      const repeatCount = Number(evt?.repeatCount ?? 0);
      const eventType = String(evt?.eventType ?? evt?.key ?? "").toLowerCase();
      /* Remote volume keys are the system's alone: never a navigation,
         seek or play/pause command, even if a bridge ever delivers them. */
      if (isRemoteVolumeKeyCode(keyCode)) return;
      /* Any arrow while a skip pill is in range is deliberate navigation:
         stop auto-focus stealing and let OK belong to the chosen control. */
      if (
        actionNum === 0
        && showControls
        && !menuOpenRef.current
        && inSkipRangeRef.current
        && (keyCode === 19 || keyCode === 20 || keyCode === 21 || keyCode === 22
          || eventType === "up" || eventType === "down" || eventType === "left" || eventType === "right")
      ) {
        skipUserNavRef.current = true;
      }
      const isRight = keyCode === 22 || keyCode === 90 || eventType === "right" || eventType === "fastforward";
      const isLeft = keyCode === 21 || keyCode === 89 || eventType === "left" || eventType === "rewind";
      if (isRight || isLeft) {
        if (actionNum === 1) {
          if (tvSeekPendingTargetRef.current !== null || tvSeekKeyHeldRef.current) {
            commitPendingTvSeek(true);
          }
          return;
        }
        if (actionNum !== 0) return;
        // Seek ONLY when controls are visible, no menu is open, and cursor is on the progress bar (شريط التقدم).
        const onProgressBar = checkIsOnTvProgressBar();
        if (showControls && !menuOpenRef.current && onProgressBar) {
          if (source === "native") {
            tvSeekKeyHeldRef.current = true;
          }
          markTvProgressFocused();
          performTvStepSeek(isRight ? 1 : -1, repeatCount, source);
        } else if (showControls && !menuOpenRef.current) {
          schedHide();
        }
        return;
      }
      if (actionNum !== 0) return;
      if (keyCode === 85 || keyCode === 126 || keyCode === 127 || eventType === "playpause") {
        togglePlay();
        return;
      }
      const isSelectKey = keyCode === 23 || keyCode === 66 || keyCode === 160
        || keyCode === 96 || eventType === "select";
      const skipHandles = [
        findNodeHandle(skipBtnRef.current),
        findNodeHandle(skipOutroBtnRef.current),
      ];
      /* Only the tag synced since controls were shown: the global fallback
         can be a pre-show stale tag and must not veto the skip. */
      const nativeFocusTag = lastNativeFocusTagRef.current;
      const skipFocused = skipBtnFocusedRef.current
        || (nativeFocusTag != null && skipHandles.includes(nativeFocusTag));
      const progressTag = findNodeHandle(tvProgressRef.current);
      const progressFocused = progressFocusedRef.current
        || (nativeFocusTag != null && progressTag != null && nativeFocusTag === progressTag);
      const otherControlTags = [
        findNodeHandle(tvProgressRef.current),
        findNodeHandle(tvBackBtnRef.current),
        findNodeHandle(tvCcBtnRef.current),
        findNodeHandle(tvSeekBackBtnRef.current),
        findNodeHandle(tvPlayBtnRef.current),
        findNodeHandle(tvSeekFwdBtnRef.current),
        findNodeHandle(tvLockBtnRef.current),
        findNodeHandle(tvMuteBtnRef.current),
        findNodeHandle(tvFitBtnRef.current),
        findNodeHandle(tvSpeedBtnRef.current),
        findNodeHandle(tvEpisodesBtnRef.current),
      ];
      const otherControlFocused = !skipFocused
        && nativeFocusTag != null
        && otherControlTags.includes(nativeFocusTag);
      if (shouldRemoteOkSkip({
        showControls,
        inSkipRange: Boolean(skipRemoteActionRef.current),
        isSelect: isSelectKey,
        skipFocused,
        otherControlFocused,
        progressFocused,
        userNavigated: skipUserNavRef.current,
        menuOpen: menuOpenRef.current,
      })) {
        /* Hidden chrome: the pill is the only visible action, so do not
           rely on Pressable focus surviving the reveal target becoming
           non-focusable. Visible chrome: only when the pill itself holds
           focus, because the native key bridge can deliver OK to JS
           while the Pressable onPress never arrives on TV. Either way a
           duplicate onPress is deduped in performSkip. */
        skipRemoteActionRef.current?.(skipFocusedSegmentRef.current ?? undefined);
        return;
      }
      if (!showControls && (keyCode === 19 || keyCode === 20 || isSelectKey || eventType === "up" || eventType === "down")) {
        fadeIn();
      }
    };
    const sub1 = DeviceEventEmitter.addListener("novaTvKeyEvent", (evt: any) => handleRemoteKey(evt, "native"));
    // Fallback for Android TV boxes/remotes whose native D-pad events arrive via RN TVEventHandler
    let tvHandler: any = null;
    if (tvMode) {
      try {
        const RN = require("react-native");
        const HandlerCtor = RN?.TVEventHandler;
        if (typeof HandlerCtor === "function") {
          tvHandler = new HandlerCtor();
          tvHandler.enable(null, (_cmp: any, evt: any) => {
            if (!evt || !evt.eventType) return;
            const t = String(evt.eventType).toLowerCase();
            if (t === "left" || t === "right" || t === "playpause" || t === "up" || t === "down" || t === "select") {
              handleRemoteKey({
                eventType: t,
                action: evt.eventKeyAction ?? 0,
                repeatCount: 0,
              }, "tv_handler");
            }
          });
        }
      } catch {}
    }
    return () => {
      sub1.remove();
      try { tvHandler?.disable?.(); } catch {}
    };
  }, [checkIsOnTvProgressBar, commitPendingTvSeek, fadeIn, isLocked, markTvProgressFocused, performTvStepSeek, schedHide, showControls, togglePlay, tvMode]);

  /* seekSilent: نفس seek لكن بدون إظهار controls (للـ double-tap والـ gestures) */
  const seekSilentRef = useRef<(s: number) => void>(() => {});
  const seekSilent = useCallback((secs: number) => {
    applySeek(secs);
  }, [applySeek]);
  seekSilentRef.current = seekSilent;

  const changeSpeed = useCallback((s: number) => {
    preferredPlaybackSpeed = s;
    setSpeed(s);
    try { player.playbackRate = s; } catch {}
    setShowSpeedSheet(false);
    fadeIn();
  }, [player, fadeIn]);

  const switchSource = useCallback((idx: number) => {
    if (!aliveRef.current) return;
    /* إذا كانت هناك عملية replace() جارية فعلياً في native player، لا نستدعي
       pause()/replace() فوق بعضهما — فقط نُخزِّن آخر idx مطلوب وننفّذه لاحقاً
       (انظر تعريف replaceInFlightRef أعلاه لسبب هذا الحارس). */
    if (replaceInFlightRef.current) {
      pendingSwitchIdxRef.current = idx;
      return;
    }
    /* زِد جيل التبديل فوراً — يُبطل أي حدث statusChange/playingChange متأخر من
       المصدر القديم (سباق native async) قبل أن يصل ويُشغِّل setError() فوق مصدر
       جديد قيد التحضير. هذا يمنع تسابق player.replace() المزدوج الذي كان يُسبِّب
       كراش native فوري (أقل من ثانية). */
    switchGenerationRef.current += 1;
    const safeIdx = Math.min(Math.max(idx, 0), Math.max(playableSources.length - 1, 0));
    const newSrc = playableSources[safeIdx];
    if (!newSrc) {
      setError(true);
      setBuffering(false);
      return;
    }
    /* ألغِ timeout التحميل القديم عند التبديل */
    if (loadTimeoutRef.current) { clearTimeout(loadTimeoutRef.current); loadTimeoutRef.current = null; }
    /* ألغِ waitForSrcTimer — يجب ألا يستدعي onError() بعد تبديل يدوي أو تلقائي جديد */
    if (waitForSrcTimerRef.current) { clearTimeout(waitForSrcTimerRef.current); waitForSrcTimerRef.current = null; }
    /* صفّر consecutiveErrorsRef مباشرةً هنا (بدون الاعتماد على async state update)
       حتى لا يُحسب الخطأ القادم ضمن دورة الأخطاء السابقة */
    consecutiveErrorsRef.current = 0;
    setIsWaitingForSources(false);
    /* ── Save current position before replacing source ── */
    const nativePos = Number(player.currentTime);
    const pendingTarget = pendingRestoreRef.current?.target || 0;
    const savedPos = pendingTarget > 0.5
      ? pendingTarget
      : (Number.isFinite(nativePos) && nativePos > 0.5
        ? nativePos
        : (positionRef.current > 0.5 ? positionRef.current : (initialPosition && initialPosition > 3 ? initialPosition : 0)));
    /* لا نهمل المواضع القصيرة، واستخدم polling أو الموضع المنتظر كاحتياط إذا أعاد native
       صفرًا لحظة ضغط زر تبديل السيرفر. */
    pendingRestoreRef.current = null;
    pendingSeekRef.current = null;
    activeSkipRef.current = null;
    if (skipConfirmTimerRef.current) {
      clearTimeout(skipConfirmTimerRef.current);
      skipConfirmTimerRef.current = null;
    }
    switchPosRef.current = Number.isFinite(savedPos) ? Math.max(0, savedPos) : 0;
    logPlaybackStage(newSrc.url, "source_switch", `index=${safeIdx + 1} total=${playableSources.length}`);
    console.log(`[Nova Mobile] تبديل المصدر → ${newSrc.label || "مجهول"} (${safeIdx + 1}/${playableSources.length})`);
    setSrcIdx(safeIdx);
    /* Same-index switch (alternative candidate or re-tapping the current
       server): srcIdx does not change, so bump the reload nonce or the
       replace effect would see an unchanged identity and never reload. */
    if (safeIdx === srcIdxRef.current) {
      setSourceReloadNonce(value => value + 1);
    }
    terminalErrorRef.current = false;
    setIsAutoCycling(false);
    setIsEnded(false);
    resumedRef.current = false;
    /* إعادة ضبط كاشف الـ stall عند كل تبديل مصدر */
    stallRef.current = { lastPos: -1, lastAt: 0 };
    stallNudgeTriedRef.current = false;
    /* مسح الترجمات القديمة فوراً حتى لا تظهر مع المصدر الجديد */
    setLoadedCues([]);
    subtitleAbortRef.current?.abort();
    subtitleAbortRef.current = null;
    if (subtitleTimeoutRef.current) {
      clearTimeout(subtitleTimeoutRef.current);
      subtitleTimeoutRef.current = null;
    }
    whisperAbortRef.current?.abort();
    whisperAbortRef.current = null;
    /* Reset whisper status when source changes */
    setWhisperStatus("idle");
    setWhisperLang("");

    /* ⚠️ التحقق من صلاحية الـ URL قبل تمريره لـ ExoPlayer/AVPlayer —
       URL فارغ أو بدون بروتوكول يُسبِّب native crash بدل statusChange→error */
    const srcUrl = newSrc?.url;
    if (!isValidPlayerSourceUrl(srcUrl)) {
      console.warn(`[RiftPlayer] ⛔ URL غير صالح للمصدر ${safeIdx + 1}: "${String(srcUrl ?? "").slice(0, 60) || "فارغ"}"`);
      setError(true);
      setBuffering(false);
      return;
    }

    setError(false);
    setBuffering(true);
    /* لا نستدعي pause()/replace() هنا. استدعاؤهما داخل نفس دورة الحالة التي
       غيّرت srcIdx كان يسمح لحدث native قديم بالتداخل مع المصدر الجديد.
       effect مستقل ينفّذ replace بعد إعادة تسجيل listeners الجديدة. */
  }, [player, playableSources]);
  const switchSourceRef = useRef(switchSource);
  useEffect(() => { switchSourceRef.current = switchSource; }, [switchSource]);

  /* ─── Serialized native source replacement ───
     يُنفّذ بعد effect الـlisteners أعلاه، وبعملية replace واحدة فقط. */
  useEffect(() => {
    if (!nativeSurfaceReady) return;
    const nextSrc = playableSources[srcIdx];
    if (!shouldReplaceNativeSource({
      nativeIndex: nativeSrcIdxRef.current,
      sourceIndex: srcIdx,
      nativeNonce: nativeLoadNonceRef.current,
      sourceNonce: sourceReloadNonce,
      nativeUrl: nativeSrcUrlRef.current,
      sourceUrl: nextSrc?.url,
    })) return;
    /* A replace is already in flight: queue this index instead of stacking
       a second native replace. The pending switch bumps the reload nonce,
       so this effect re-runs once the in-flight replace settles. */
    if (replaceInFlightRef.current) {
      pendingSwitchIdxRef.current = srcIdx;
      return;
    }
    const prevNativeUrl = nativeSrcUrlRef.current;
    nativeSrcIdxRef.current = srcIdx;
    nativeLoadNonceRef.current = sourceReloadNonce;
    nativeSrcUrlRef.current = nextSrc?.url || "";
    if (!nextSrc || !isValidPlayerSourceUrl(nextSrc.url)) return;

    if (replaceCallTimerRef.current) clearTimeout(replaceCallTimerRef.current);
    replaceCallTimerRef.current = setTimeout(() => {
      replaceCallTimerRef.current = null;
      if (!aliveRef.current) return;

      replaceInFlightRef.current = true;
      if (replaceSafetyTimerRef.current) clearTimeout(replaceSafetyTimerRef.current);
      /* Keep the Anime replacement lock beyond its maximum loading deadline;
         releasing it sooner can start a second native replace while the first
         source is still loading. */
      const replaceSafetyTimeoutMs = animePlayback
        ? (playbackTraceStateRef.current.playingLogged ? 45_000 : 30_000)
        : 10_000;
      replaceSafetyTimerRef.current = setTimeout(() => {
        replaceSafetyTimerRef.current = null;
        replaceInFlightRef.current = false;
        const pending = pendingSwitchIdxRef.current;
        pendingSwitchIdxRef.current = null;
        if (pending !== null && aliveRef.current) switchSourceRef.current?.(pending);
      }, replaceSafetyTimeoutMs);

      try {
        if (engine === "nova-media3") {
          const tokenizedUrl = withMediaToken(nextSrc.url, mediaTokenRef.current, getBaseUrl());
          const isHls = isHlsSourceUrl(nextSrc.url, nextSrc.contentType);
          const media3Url = toNovaMedia3Url(tokenizedUrl, isHls);
          const swPos = switchPosRef.current;
          const initPos = initialPosition && initialPosition > 3 && !resumedRef.current ? initialPosition : 0;
          const restoreTarget = swPos > 0.5 ? swPos : initPos;
          const isSameUrlReload = prevNativeUrl === nextSrc.url && sourceReloadNonce > 0;
          nativeBufferAppliedRef.current = true;
          (player as any).replace(
            { uri: media3Url, headers: nextSrc.headers },
            { initialPosition: restoreTarget, forceReload: isSameUrlReload },
          );
        } else {
          /* replace() يدير إيقاف الـpipeline السابق داخلياً؛ لا نضيف pause()
             قبله لأن استدعاءين native متتاليين كانا سبباً لسباق الكراش. */
          if (
            !isLocalPlayback &&
            shouldApplyBufferOptionsBeforeReplace({
              platformOS: Platform.OS,
              hasLoadedOnce: nativeBufferAppliedRef.current,
            })
          ) {
            try {
              (player as any).bufferOptions = getPlaybackBufferOptions(animePlayback, isTablet, tvMode);
            } catch {}
          }
          nativeBufferAppliedRef.current = true;
          (player as any).replace(toExpoVideoSource(nextSrc, mediaTokenRef.current) as any);
        }
      } catch (e) {
        logPlayerErrorOnce(
          `player.replace failed: ${String((e as any)?.message || e)}`,
          nextSrc,
        );
        console.warn("[RiftPlayer] player.replace() رمى استثناء:", e);
        setError(true);
        setBuffering(false);
        if (replaceSafetyTimerRef.current) {
          clearTimeout(replaceSafetyTimerRef.current);
          replaceSafetyTimerRef.current = null;
        }
        replaceInFlightRef.current = false;
        const pending = pendingSwitchIdxRef.current;
        pendingSwitchIdxRef.current = null;
        if (pending !== null && aliveRef.current) switchSourceRef.current?.(pending);
      }
    }, 0);

    return () => {
      if (replaceCallTimerRef.current) {
        clearTimeout(replaceCallTimerRef.current);
        replaceCallTimerRef.current = null;
      }
    };
  }, [engine, player, playableSources, sourceReloadNonce, srcIdx, animePlayback, isTablet, tvMode, nativeSurfaceReady, initialPosition, logPlayerErrorOnce]);

  /* ─── Whisper audio transcription ─── */
  const triggerWhisper = useCallback(async () => {
    if (whisperStatus === "loading") return;
    const url = currentSrc?.url;
    if (!url) return;
    setWhisperStatus("loading");
    setWhisperLang("");
    whisperAbortRef.current?.abort();
    const ctrl = new AbortController();
    whisperAbortRef.current = ctrl;
    const base = getBaseUrl();
    try {
      const r = await fetch(`${base}/api/anime/whisper-transcribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-App-Token": (await getAuthToken().catch(() => null)) || "" },
        body: JSON.stringify({ url, duration: 120 }),
        signal: ctrl.signal,
      });
      if (!r.ok) throw new Error(`${r.status}`);
      const d = await r.json() as {
        language?: string; language_ar?: string;
        cues?: Array<{ start: number; end: number; text: string }>;
      };
      if (!d.cues?.length) throw new Error("no cues");
      if (!aliveRef.current || ctrl.signal.aborted || currentSrc?.url !== url) return;
      setLoadedCues(capSubtitleCues(d.cues as SubCue[]));
      setSubOn(true);
      setWhisperStatus("ready");
      setWhisperLang(d.language_ar || d.language || "");
      /* Cache transcription so server-switches don't re-fetch */
      if (anilistId && episode) {
        AsyncStorage.setItem(`sub-ar-v2-${anilistId}-${episode}`, JSON.stringify(d.cues)).catch(() => {});
      }
    } catch {
      if (aliveRef.current && !ctrl.signal.aborted) setWhisperStatus("error");
    } finally {
      if (whisperAbortRef.current === ctrl) whisperAbortRef.current = null;
    }
  }, [whisperStatus, currentSrc?.url, anilistId, episode]);

  /* ─── Double tap ripple ─── */
  const triggerDblTap = useCallback((side: "L" | "R", chainCount = 1) => {
    const anim = side === "L" ? dblTapLeft : dblTapRight;
    const tapId = Date.now() + chainCount;
    const step = seekDurationRef.current || 10;
    const totalSecs = step * Math.max(1, chainCount);
    setDblTap({ side, secs: totalSecs, id: tapId });
    anim.stopAnimation();
    anim.setValue(0);
    Animated.timing(anim, { toValue: 1, duration: 560, useNativeDriver: true }).start(({ finished }) => {
      if (finished) {
        setDblTap((curr) => (curr?.id === tapId ? null : curr));
      }
    });
    /* seekSilent: لا نُظهر controls عند الـ double-tap مع تراكم فوري عند التتابع السريع */
    const currentBase = pendingSeekRef.current?.target ?? positionRef.current;
    seekSilent(side === "R" ? currentBase + step : currentBase - step);
  }, [seekSilent, dblTapLeft, dblTapRight]);

  /* ─── Show feedback overlay ─── */
  const showFeedback = useCallback((fb: typeof feedback) => {
    setFeedback(fb);
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    feedbackTimer.current = setTimeout(() => setFeedback(null), 900);
  }, []);

  /* ─── Unified PanResponder (tap, double-tap, long-press 2×, swipe) — zero RTL/Pressable conflict ─── */
  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gs) => {
        if (isLockedRef.current) return false;
        const adx = Math.abs(gs.dx), ady = Math.abs(gs.dy);
        return (ady > 12 && ady > adx * 1.35) || (adx > 14 && adx > ady * 1.35);
      },
      onPanResponderGrant: (evt, gs) => {
        const curW = playerLayoutWidthRef.current || winSizeRef.current.width || Dimensions.get("window").width || W;
        const rawPageX = Number(evt.nativeEvent.pageX);
        const rawLocX = Number(evt.nativeEvent.locationX);
        const physX = Number.isFinite(rawPageX) ? (rawPageX - playerLayoutLeftRef.current) : rawLocX;
        gestureTapXRef.current = Number.isFinite(physX) ? physX : curW / 2;
        touchActiveRef.current = true;
        didLongPressRef.current = false;
        if (longPressTimer.current) {
          clearTimeout(longPressTimer.current);
          longPressTimer.current = null;
        }
        if (isLockedRef.current) {
          gestureSide.current = null;
          gestureTypeRef.current = null;
          return;
        }
        const side: "L" | "R" = resolveDoubleTapSide(undefined, gestureTapXRef.current, curW);
        gestureSide.current = side;
        gestureTypeRef.current = null;
        gestureStartY.current = gs.y0;
        gestureStartXRef.current = gs.x0;
        gestureStartVal.current = side === "R" ? volumeRef.current : brightnessRef.current;
        gestureStartPosRef.current = positionRef.current;
        longPressTimer.current = setTimeout(() => {
          longPressTimer.current = null;
          if (!touchActiveRef.current || gestureTypeRef.current || isLockedRef.current) return;
          didLongPressRef.current = true;
          handleLongPressRef.current();
        }, 440);
      },
      onPanResponderMove: (_, gs) => {
        if (isLockedRef.current) return;
        const adx = Math.abs(gs.dx), ady = Math.abs(gs.dy);
        if ((adx > 10 || ady > 10) && longPressTimer.current) {
          clearTimeout(longPressTimer.current);
          longPressTimer.current = null;
        }
        if (didLongPressRef.current) return;
        const side = gestureSide.current;
        if (!side) return;
        const curW = playerLayoutWidthRef.current || winSizeRef.current.width || Dimensions.get("window").width || W;
        const curH = winSizeRef.current.height || Dimensions.get("window").height || H;
        if (!gestureTypeRef.current) {
          if (adx < 14 && ady < 14) return;
          gestureTypeRef.current = adx > ady * 1.3 ? "seek"
            : side === "R" ? "vol" : "bri";
        }
        if (gestureTypeRef.current === "seek") {
          const seekDelta = (gs.dx / curW) * 120;
          const newPos = Math.max(0, Math.min(durationRef.current, gestureStartPosRef.current + seekDelta));
          setFeedback({ type: "seek", value: newPos, delta: seekDelta });
        } else if (gestureTypeRef.current === "vol") {
          /* السحب للأعلى يرفع الصوت — dy سالب عند الرفع → delta موجب */
          const delta = -gs.dy / (curH * 0.40);
          const newVol = Math.max(0, Math.min(1, gestureStartVal.current + delta));
          volumeRef.current = newVol;
          setVolume(newVol);
          setFeedback({ type: "volume", value: newVol });
          /* ضبط صوت الوسائط الحقيقي بدون طلب إظهار لوحة صوت النظام */
          VolumeManager.setVolume(newVol, { showUI: false }).catch(() => {});
          /* player يعمل دائماً بـ 100% — النظام هو من يتحكم بالصوت الفعلي */
          try { player.volume = 1; } catch {}
        } else {
          if (!brightnessReadyRef.current) return;
          /* السحب للأعلى يرفع السطوع — dy سالب عند الرفع → delta موجب */
          const delta = -gs.dy / (curH * 0.40);
          const newBri = Math.max(0.05, Math.min(1, gestureStartVal.current + delta));
          brightnessRef.current = newBri;
          setBrightness(newBri);
          setFeedback({ type: "brightness", value: newBri });
          /* ضبط سطوع الشاشة الحقيقي عبر expo-brightness */
          Brightness.setBrightnessAsync(newBri).catch(() => {});
        }
      },
      onPanResponderRelease: (evt, gs) => {
        touchActiveRef.current = false;
        if (longPressTimer.current) {
          clearTimeout(longPressTimer.current);
          longPressTimer.current = null;
        }
        if (didLongPressRef.current) {
          didLongPressRef.current = false;
          gestureTypeRef.current = null;
          gestureSide.current = null;
          handleLongPressReleaseRef.current();
          return;
        }
        const curW = playerLayoutWidthRef.current || winSizeRef.current.width || Dimensions.get("window").width || W;
        if (!isLockedRef.current && gestureTypeRef.current === "seek") {
          const seekDelta = (gs.dx / curW) * 120;
          const newPos = Math.max(0, Math.min(durationRef.current, gestureStartPosRef.current + seekDelta));
          /* seekSilent: لا نُظهر controls عند إنهاء سحب الـ seek */
          seekSilentRef.current(newPos);
        } else if (!gestureTypeRef.current) {
          const rawPageX = Number(evt.nativeEvent.pageX);
          const rawLocX = Number(evt.nativeEvent.locationX);
          const physX = Number.isFinite(rawPageX)
            ? (rawPageX - playerLayoutLeftRef.current)
            : (Number.isFinite(rawLocX) ? rawLocX : gestureTapXRef.current);
          handleTapRef.current(Number.isFinite(physX) ? physX : gestureTapXRef.current);
        }
        const hadFeedbackGesture = gestureTypeRef.current !== null;
        gestureTypeRef.current = null;
        gestureSide.current = null;
        if (hadFeedbackGesture) {
          if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
          feedbackTimer.current = setTimeout(() => setFeedback(null), 900);
        }
      },
      onPanResponderTerminate: () => {
        touchActiveRef.current = false;
        if (longPressTimer.current) {
          clearTimeout(longPressTimer.current);
          longPressTimer.current = null;
        }
        if (didLongPressRef.current) {
          didLongPressRef.current = false;
          handleLongPressReleaseRef.current();
        }
        gestureTypeRef.current = null;
        gestureSide.current = null;
      },
    })
  ).current;

  /* ─── Seekbar drag PanResponder ─── */
  const progressPctFromAbsolute = useCallback((absoluteX: number): number | null => {
    const bounds = seekBarBoundsRef.current;
    if (!Number.isFinite(absoluteX) || !bounds || bounds.width <= 1) return null;
    return Math.min(1, Math.max(0, (absoluteX - bounds.left) / bounds.width));
  }, []);
  const seekBarPan = useRef<ReturnType<typeof PanResponder.create> | null>(null);
  if (!seekBarPan.current) {
    seekBarPan.current = PanResponder.create({
      onStartShouldSetPanResponder: () => durationRef.current > 0 && seekBarBoundsRef.current !== null,
      onMoveShouldSetPanResponder: () => durationRef.current > 0 && seekBarBoundsRef.current !== null,
      onPanResponderGrant: (event) => {
        const x = Number(event.nativeEvent.pageX);
        const pct = progressPctFromAbsolute(x);
        if (pct === null) {
          measureSeekBar();
          return;
        }
        lastMoveX.current = x;
        if (postSeekTimer.current) {
          clearTimeout(postSeekTimer.current);
          postSeekTimer.current = null;
        }
        setPostSeekPct(null);
        isDraggingRef.current = true;
        dragLastMoveAtRef.current = Date.now();
        setIsDragging(true);
        setDragPct(pct);
        stallRef.current = { lastPos: positionRef.current, lastAt: Date.now() };
      },
      onPanResponderMove: (_event, gesture) => {
        dragLastMoveAtRef.current = Date.now();
        const x = Number(gesture.moveX);
        if (Number.isFinite(x)) lastMoveX.current = x;
        const pct = progressPctFromAbsolute(x);
        if (pct !== null) setDragPct(pct);
      },
      onPanResponderRelease: (event, gesture) => {
        const releaseX = Number(event.nativeEvent.pageX);
        const gestureX = Number(gesture.moveX);
        const absoluteX = Number.isFinite(releaseX)
          ? releaseX
          : Number.isFinite(gestureX)
            ? gestureX
            : lastMoveX.current;
        const pct = absoluteX === null ? null : progressPctFromAbsolute(absoluteX);
        isDraggingRef.current = false;
        setIsDragging(false);
        if (pct !== null && durationRef.current > 0) {
          seekRef.current(pct * durationRef.current);
        }
        lastMoveX.current = null;
      },
      onPanResponderTerminate: () => {
        isDraggingRef.current = false;
        setIsDragging(false);
        lastMoveX.current = null;
      },
      onPanResponderTerminationRequest: () => false,
    });
  }

  const commitProgressPercent = useCallback((value: number) => {
    const dur = durationRef.current;
    if (!Number.isFinite(value) || !Number.isFinite(dur) || dur <= 0) return;
    const safePct = Math.max(0, Math.min(1, value));
    isDraggingRef.current = false;
    setIsDragging(false);
    seek(safePct * dur);
  }, [seek]);

  const handleTvProgressPress = useCallback((event: any) => {
    const native = event?.nativeEvent || {};
    const bounds = seekBarBoundsRef.current;
    const pageX = Number(native.pageX);
    const localX = Number(native.locationX);
    const absoluteX = Number.isFinite(pageX)
      ? pageX
      : bounds && Number.isFinite(localX)
        ? bounds.left + localX
        : NaN;
    if (!Number.isFinite(absoluteX) || absoluteX <= 0) {
      togglePlay();
      return;
    }
    const pct = progressPctFromAbsolute(absoluteX);
    if (pct !== null) commitProgressPercent(pct);
  }, [commitProgressPercent, progressPctFromAbsolute, togglePlay]);

  /* ─── Skip intro/outro logic ─── */
  const SKIP_BTN_LEAD = 3; // ثوانٍ قبل بداية النطاق لإظهار الزر
  /* يظهر الزر عند اقتراب المشغّل من بداية المقدمة (LEAD ثوانٍ قبلها) وحتى نهايتها */
  const inIntroRange = isSkipInRange(
    skipIntro, position, duration, skipIntroDismissed, SKIP_BTN_LEAD,
  );
  // المقدمة والنهاية مستقلتان؛ حتى البيانات المتداخلة لا تُخفي أحد الزرين.
  const inOutroRange = isSkipInRange(
    skipOutro, position, duration, skipOutroDismissed, SKIP_BTN_LEAD,
  );

  /* A skip press is only "done" once the REAL position reaches the segment
     end. Dismissing immediately hid the pill even when the player ignored
     the seek (duration not ready, HLS pipeline rebuilding), so the viewer
     saw it vanish without advancing and could not press it again. Now an
     ignored seek is retried, and if it still fails the optimistic position
     is rolled back so the pill reappears in range. */
  const performSkip = useCallback((segment: "intro" | "outro", interval: { start: number; end: number } | undefined) => {
    const effectiveEnd = computeEffectiveSkipTarget(interval, durationRef.current);
    if (!interval || !Number.isFinite(effectiveEnd) || effectiveEnd <= 0) return;
    const press = { key: skipScopeKey, segment, end: effectiveEnd, at: Date.now() };
    if (isDuplicateSkipPress(skipPressGuardRef.current, press)) return;
    skipPressGuardRef.current = press;
    if (skipConfirmTimerRef.current) clearTimeout(skipConfirmTimerRef.current);

    const startRaw = Number((player as any)?.currentTime);
    const startPos = Number.isFinite(startRaw) && startRaw >= 0 ? startRaw : positionRef.current;
    activeSkipRef.current = { key: skipScopeKey, segment, end: effectiveEnd, startPos };

    const dismiss = () => {
      activeSkipRef.current = null;
      setDismissedSkipRanges(current => ({
        key: skipScopeKey,
        intro: segment === "intro" ? true : (current.key === skipScopeKey ? current.intro : false),
        outro: segment === "outro" ? true : (current.key === skipScopeKey ? current.outro : false),
      }));
      activeTvProgressSlotRef.current = null;
      tvSeekPendingTargetRef.current = null;
      if (tvMode && controlsVisibleRef.current && !menuOpenRef.current) {
        schedHide();
        setTimeout(() => {
          activeTvProgressSlotRef.current = null;
          try { (tvProgressRef.current as any)?.focus?.(); } catch {}
        }, 60);
      }
    };
    const confirm = (attempt: number) => {
      skipConfirmTimerRef.current = setTimeout(() => {
        skipConfirmTimerRef.current = null;
        if (!aliveRef.current) return;
        const activeSkip = activeSkipRef.current;
        if (
          !activeSkip ||
          activeSkip.key !== skipScopeKeyRef.current ||
          Math.abs(activeSkip.end - effectiveEnd) > 0.6
        ) return;
        const pending = pendingSeekRef.current;
        if (pending && Math.abs(pending.target - effectiveEnd) > 0.6) {
          activeSkipRef.current = null;
          return;
        }
        const raw = Number((player as any)?.currentTime);
        const playerStatus = String((player as any)?.status ?? "");
        const hasPendingSeek = Boolean(
          pending &&
          Math.abs(pending.target - effectiveEnd) <= 0.6 &&
          Date.now() < pending.expiresAt,
        );
        const stuckNearStart =
          Number.isFinite(raw) && Math.abs(raw - startPos) < 1.5;
        // On Android TV boxes, ExoPlayer often keeps reporting startPos with status="readyToPlay"
        // for 1.5-4s while fetching the post-intro HLS segment. Waiting on attempt 1 (and after
        // the single retry on attempt 3) prevents aborting & restarting our own seek in a loop
        // which used to snap playback back to the beginning of the intro!
        const isSeekingInFlight =
          playerStatus === "loading" ||
          Boolean(seekRecoveryRef.current?.restorePending) ||
          (attempt === 1 && hasPendingSeek) ||
          (attempt === 3 && hasPendingSeek);
        const decision = decideSkipConfirmation({
          rawPosition: raw,
          end: effectiveEnd,
          duration: durationRef.current,
          attempt,
          maxAttempts: 4,
          isSeeking: isSeekingInFlight,
          startPosition: startPos,
        });
        if (decision === "confirmed") {
          dismiss();
          return;
        }
        if (decision === "wait") {
          confirm(attempt + 1);
          return;
        }
        if (decision === "retry") {
          // Always use direct currentTime assignment on retry so tolerant seekTo never overwrites it
          applySeek(effectiveEnd, true);
          try { if (isPlayingRef.current) (player as any)?.play?.(); } catch {}
          confirm(attempt + 1);
          return;
        }
        activeSkipRef.current = null;
        if (pending && Math.abs(pending.target - effectiveEnd) <= 0.6) {
          pendingSeekRef.current = null;
          setPostSeekPct(null);
        }
        if (Number.isFinite(raw) && raw >= 0) {
          positionRef.current = raw;
          setPosition(raw);
        }
        if (tvMode && !menuOpenRef.current) {
          const failedPill = segment === "outro" ? skipOutroBtnRef.current : skipBtnRef.current;
          try { (failedPill as any)?.focus?.(); } catch {}
        }
      }, attempt === 1 ? 1400 : attempt === 2 ? 1800 : 2100);
    };

    // On TV boxes, direct currentTime assignment is far more reliable than strict 0.5s seekTo tolerances
    applySeek(effectiveEnd, tvMode);
    confirm(1);
  }, [applySeek, player, schedHide, skipScopeKey, tvMode]);

  const doSkipIntro = useCallback(() => {
    performSkip("intro", skipIntro);
  }, [performSkip, skipIntro]);

  const doSkipOutro = useCallback(() => {
    // تخطي النهاية = القفز لنهاية نطاق الـ outro فقط (لا الانتقال للحلقة التالية)
    performSkip("outro", skipOutro);
  }, [performSkip, skipOutro]);

  inSkipRangeRef.current = Boolean(inIntroRange || inOutroRange);
  if (!inSkipRangeRef.current) skipUserNavRef.current = false;
  skipRemoteActionRef.current = (inIntroRange || inOutroRange)
    ? (segment?: "intro" | "outro") => {
        if (segment === "outro" && inOutroRange) doSkipOutro();
        else if (segment === "intro" && inIntroRange) doSkipIntro();
        else if (inIntroRange) doSkipIntro();
        else doSkipOutro();
      }
    : null;

  useEffect(() => {
    if (!tvMode || isLocked || error || isEnded) return;
    if (!inIntroRange && !inOutroRange) {
      skipBtnFocusedRef.current = false;
      skipFocusedSegmentRef.current = null;
      return;
    }
    if (showEpisodePanel || showSubPanel || showSpeedMenu || showFitMenu) return;
    /* Retry until native focus is CONFIRMED on the pill: the old 0/60/220ms
       attempts could all land before the pill mounted or lose to the
       progress bar's preferred focus, leaving OK vetoed for the whole
       range. Stop the moment the viewer arrows anywhere (deliberate nav)
       so focus is never stolen from a chosen control. */
    const timers: ReturnType<typeof setTimeout>[] = [];
    const focusSkipBtn = () => {
      try { syncTvProgressHandles(); } catch {}
      if (skipUserNavRef.current) return;
      try {
        const target = (inIntroRange ? skipBtnRef.current : skipOutroBtnRef.current)
          ?? skipBtnRef.current ?? skipOutroBtnRef.current;
        if (!target) return;
        const tag = findNodeHandle(target);
        const confirmed = skipBtnFocusedRef.current
          || (tag != null && lastNativeFocusTagRef.current === tag);
        if (confirmed) return;
        (target as any)?.focus?.();
        (target as any)?.setNativeProps?.({ hasTVPreferredFocus: true });
      } catch {}
    };
    focusSkipBtn();
    for (const delay of [60, 220, 500, 900, 1500, 2500]) {
      timers.push(setTimeout(focusSkipBtn, delay));
    }
    return () => {
      timers.forEach(clearTimeout);
    };
  }, [tvMode, inIntroRange, inOutroRange, isLocked, error, isEnded, showControls, showEpisodePanel, showSubPanel, showSpeedMenu, showFitMenu, syncTvProgressHandles]);

  useEffect(() => {
    if (showControls && !showSpeedMenu && !showFitMenu && !showSubPanel && !showEpisodePanel && !isLocked && !error && !isEnded) {
      schedHide();
    } else if (showSpeedMenu || showFitMenu || showSubPanel || showEpisodePanel) {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    }
  }, [showControls, showSpeedMenu, showFitMenu, showSubPanel, showEpisodePanel, isLocked, error, isEnded, schedHide]);

  useEffect(() => {
    if (!tvMode || !showControls || isLocked || error || isEnded || inIntroRange || inOutroRange) return;
    if (showSubPanel || showSpeedMenu || showFitMenu || showEpisodePanel || showSubSheet || showSpeedSheet || showViewSheet) return;
    const focusProgress = () => {
      try {
        syncTvProgressHandles();
        if (
          activeTvProgressSlotRef.current === null &&
          !progressFocusedRef.current &&
          lastFocusedOtherAtRef.current < controlsShownAtRef.current
        ) {
          (tvProgressRef.current as any)?.focus?.();
        }
      } catch {}
    };
    const t1 = setTimeout(focusProgress, 35);
    const t2 = setTimeout(focusProgress, 140);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [tvMode, showControls, isLocked, error, isEnded, inIntroRange, inOutroRange, showSubPanel, showSpeedMenu, showFitMenu, showEpisodePanel, showSubSheet, showSpeedSheet, showViewSheet, syncTvProgressHandles]);

  const hideUnlockBarSmooth = useCallback(() => {
    if (unlockTimer.current) {
      clearTimeout(unlockTimer.current);
      unlockTimer.current = null;
    }
    Animated.timing(unlockRevealAnim, {
      toValue: 0,
      duration: 180,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished && !isSlidingUnlockRef.current) {
        setShowUnlock(false);
        unlockSlideX.setValue(0);
      }
    });
  }, [unlockRevealAnim, unlockSlideX]);

  const scheduleUnlockAutoHide = useCallback(() => {
    if (unlockTimer.current) clearTimeout(unlockTimer.current);
    unlockTimer.current = setTimeout(() => {
      if (!isSlidingUnlockRef.current) hideUnlockBarSmooth();
    }, 4500);
  }, [hideUnlockBarSmooth]);

  const scheduleUnlockAutoHideRef = useRef(scheduleUnlockAutoHide);
  scheduleUnlockAutoHideRef.current = scheduleUnlockAutoHide;

  const completeUnlockRef = useRef<() => void>(() => {});
  completeUnlockRef.current = () => {
    if (unlockTimer.current) {
      clearTimeout(unlockTimer.current);
      unlockTimer.current = null;
    }
    isSlidingUnlockRef.current = false;
    lockLastTapRef.current = 0;
    setIsLocked(false);
    setShowUnlock(false);
    unlockSlideX.setValue(0);
    unlockRevealAnim.setValue(0);
    fadeInRef.current?.();
  };

  const unlockSlidePan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        isSlidingUnlockRef.current = true;
        if (unlockTimer.current) {
          clearTimeout(unlockTimer.current);
          unlockTimer.current = null;
        }
        unlockSlideX.stopAnimation();
      },
      onPanResponderMove: (_, gs) => {
        const clamped = Math.max(0, Math.min(MAX_UNLOCK_SLIDE, gs.dx));
        unlockSlideX.setValue(clamped);
      },
      onPanResponderRelease: (_, gs) => {
        const clamped = Math.max(0, Math.min(MAX_UNLOCK_SLIDE, gs.dx));
        if (clamped >= MAX_UNLOCK_SLIDE * 0.68 || (gs.vx > 0.85 && clamped >= MAX_UNLOCK_SLIDE * 0.40)) {
          Animated.timing(unlockSlideX, {
            toValue: MAX_UNLOCK_SLIDE,
            duration: 105,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }).start(() => {
            completeUnlockRef.current();
          });
        } else {
          isSlidingUnlockRef.current = false;
          Animated.spring(unlockSlideX, {
            toValue: 0,
            tension: 120,
            friction: 13,
            useNativeDriver: true,
          }).start();
          scheduleUnlockAutoHideRef.current();
        }
      },
      onPanResponderTerminate: () => {
        isSlidingUnlockRef.current = false;
        Animated.spring(unlockSlideX, {
          toValue: 0,
          tension: 120,
          friction: 13,
          useNativeDriver: true,
        }).start();
        scheduleUnlockAutoHideRef.current();
      },
    }),
  ).current;

  /* ─── Tap handler with deterministic double-tap & multi-tap detection ─── */
  const syncGestureLayout = useCallback(() => {
    try {
      const target = gestureLayerRef.current ?? rootViewRef.current;
      target?.measureInWindow?.((wx, _wy, ww) => {
        if (Number.isFinite(wx)) playerLayoutLeftRef.current = wx;
        if (Number.isFinite(ww) && ww > 0) playerLayoutWidthRef.current = ww;
      });
    } catch {}
  }, []);

  const handleTap = useCallback((physX: number) => {
    const now = Date.now();
    if (isLocked) {
      if (showUnlock) {
        hideUnlockBarSmooth();
        lockLastTapRef.current = 0;
        return;
      }
      // إظهار شريط السحب لفتح القفل عند لمس الشاشة مرتين فقط
      if (lockLastTapRef.current > 0 && now - lockLastTapRef.current < 420) {
        lockLastTapRef.current = 0;
        unlockSlideX.setValue(0);
        unlockRevealAnim.setValue(0);
        setShowUnlock(true);
        Animated.timing(unlockRevealAnim, {
          toValue: 1,
          duration: 210,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }).start();
        scheduleUnlockAutoHide();
      } else {
        lockLastTapRef.current = now;
      }
      return;
    }

    if (showFitMenu || showSpeedMenu) {
      setShowFitMenu(false);
      setShowSpeedMenu(false);
      schedHide();
      return;
    }

    const curW = playerLayoutWidthRef.current || winSizeRef.current.width || Dimensions.get("window").width || W;
    const side: "L" | "R" = resolveDoubleTapSide(undefined, physX, curW);
    const tapDecision = evaluatePlayerTap({
      now,
      side,
      lastTap: lastTap.current,
      lastDoubleTap: lastDoubleTapRef.current,
      doubleTapWindowMs: 340,
      chainWindowMs: 680,
    });
    lastTap.current = tapDecision.nextLastTap;
    lastDoubleTapRef.current = tapDecision.nextLastDoubleTap;

    if (tapDecision.action === "double_tap") {
      if (tapTimer.current) {
        clearTimeout(tapTimer.current);
        tapTimer.current = null;
      }
      triggerDblTap(side, tapDecision.chainCount);
      return;
    }

    if (tapTimer.current) clearTimeout(tapTimer.current);
    tapTimer.current = setTimeout(() => {
      tapTimer.current = null;
      /* لا نمسح lastTap.current هنا حتى تستجيب الضغطة الثانية ضمن نافذة 340ms فوراً */
      if (controlsVisibleRef.current && !isHidingControlsRef.current) {
        fadeOut(160);
      } else {
        fadeIn();
      }
    }, 265);
  }, [isLocked, showUnlock, showFitMenu, showSpeedMenu, hideUnlockBarSmooth, scheduleUnlockAutoHide, unlockSlideX, unlockRevealAnim, triggerDblTap, fadeIn, fadeOut, schedHide]);
  handleTapRef.current = handleTap;

  /* ─── Long press: 2× speed ─── */
  const handleLongPress = useCallback(() => {
    if (isLocked) return;
    prevSpeedRef.current = speed;
    setLongPressSpeed(true);
    try { player.playbackRate = 2; } catch {}
  }, [isLocked, speed, player]);
  handleLongPressRef.current = handleLongPress;

  const handleLongPressRelease = useCallback(() => {
    if (!longPressSpeed) return;
    setLongPressSpeed(false);
    try { player.playbackRate = prevSpeedRef.current; } catch {}
  }, [longPressSpeed, player]);
  handleLongPressReleaseRef.current = handleLongPressRelease;

  /* ─── Progress ─── */
  const progress = (duration > 0 && isFinite(position) && isFinite(duration))
    ? Math.min(Math.max(position / duration, 0), 1)
    : 0;
  const displayProgress = isDragging
    ? dragPct
    : postSeekPct !== null
      ? postSeekPct
      : progress;
  const displayPosition = duration > 0 && isFinite(duration)
    ? displayProgress * duration
    : position;

  /* ─── Volume sync: player يعمل دائماً بـ 100% — النظام يتحكم بالصوت الفعلي ─── */
  useEffect(() => {
    if (!shouldSyncVolumeChangeInPlayer({ tvMode })) return;
    volumeRef.current = volume;
    /* player.volume=1 دائماً: VolumeManager.setVolume يضبط صوت الوسائط في النظام
       فلا نحتاج ضرب المشغّل بعامل إضافي */
    try { player.volume = 1; } catch {}
  }, [volume, player, tvMode]);

  const markerPctIntro = duration > 0 && skipIntro && position < skipIntro.end
    ? { start: (skipIntro.start / duration) * 100, end: (skipIntro.end / duration) * 100 }
    : null;
  const markerPctOutro = duration > 0 && skipOutro && position < skipOutro.end
    ? { start: (skipOutro.start / duration) * 100, end: (skipOutro.end / duration) * 100 }
    : null;

  /* ─── Subtitle overlay position ─── */
  function subPositionStyle() {
    const pos = subSettings.position;
    const translateY = subSettings.verticalOffset || 0;
    if (pos === "top")    return { top: showControls ? (tvMode ? 114 : 92) : 20, bottom: undefined, transform: [{ translateY }] };
    if (pos === "center") return { top: "45%" as any, bottom: undefined, transform: [{ translateY }] };
    const extraClearance = hardsubOverlap ? (showControls ? 12 : 14) : 0;
    return {
      bottom: (showControls
        ? (tvMode ? 132 : isPortrait ? 104 : 92)
        : (tvMode ? 36 : isPortrait ? 28 : 20)) + extraClearance,
      top: undefined,
      transform: [{ translateY }],
    };
  }

  /* لا نرجع null عند غياب currentSrc — يظهر شاشة رمادية بيضاء.
     نعرض loading spinner بدلاً حتى تصل المصادر من الخلفية. */
  if (!currentSrc) return (
    <View style={{ flex: 1, backgroundColor: "#000", alignItems: "center", justifyContent: "center" }}>
      <ActivityIndicator size="large" color={colors.accent} />
      <Text style={{ color: colors.playerSecondaryText, marginTop: 12, fontSize: 13, fontFamily: "System" }}>
        جاري تحميل المشغّل…
      </Text>
    </View>
  );

  return (
    <View
      ref={rootViewRef}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (w > 0) playerLayoutWidthRef.current = w;
        syncGestureLayout();
      }}
      style={[s.root, isFlipped && { transform: [{ rotate: "180deg" }] }]}
    >
      <StatusBar hidden />
      <View style={StyleSheet.absoluteFill}>
      {/* ── Video ── */}
      {nativeSurfaceReady && (
        engine === "nova-media3" && novaViewProps ? (
          <NovaMedia3View
            key={novaSurfaceKey ?? 0}
            {...novaViewProps}
            style={tvMode ? s.tvVideo : s.video}
            contentFit={contentFit}
            surfaceType={novaSurfaceType}
          />
        ) : (
          <VideoView
            player={player}
            style={tvMode ? s.tvVideo : s.video}
            nativeControls={false}
            contentFit={contentFit}
            /* Android tablets use SurfaceView (HWC direct plane, same as working
               modals) instead of allocating huge HWUI TextureView layers. */
            surfaceType={resolvePlayerSurfaceType({
              platformOS: Platform.OS,
              isTablet,
              tvMode,
            })}
          />
        )
      )}
      {!entryFadeDone && (
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: "#000",
              opacity: entryFadeAnim.interpolate({
                inputRange: [0, 1],
                outputRange: [1, 0],
              }),
            },
          ]}
        />
      )}

      {/* Smooth first-frame handoff instead of a sudden black jump. */}
      {buffering && position <= 0.25 && !error && !isAutoCycling && showControls && (
        <View style={s.entryLoadingOverlay} pointerEvents="none">
          <SpinRing size={tvMode ? 54 : 42} />
          <Text style={s.entryLoadingText}>جارٍ فتح الحلقة…</Text>
        </View>
      )}

      {/* ── Brightness: يُضبط عبر expo-brightness (سطوع الشاشة الحقيقي) — لا حاجة لـ overlay ── */}

      {screenshotSaved && (
        <View style={s.screenshotSavedBadge} pointerEvents="none">
          <Ionicons name="checkmark-circle" size={19} color="#86efac" />
          <Text style={s.screenshotSavedText}>تم الحفظ</Text>
        </View>
      )}

      {downloadToast && (
        <View style={s.downloadToastWrap} pointerEvents="none">
          <View style={[s.downloadToastBadge, isCrimsonPlayer && sC.downloadToastBadge, downloadToast.tone === "done" && s.downloadToastBadgeDone]}>
            <Ionicons
              name={downloadToast.tone === "done" ? "checkmark-circle" : "cloud-download-outline"}
              size={17}
              color={downloadToast.tone === "done" ? "#86efac" : "#ddd6fe"}
            />
            <Text style={[s.downloadToastText, downloadToast.tone === "done" && s.downloadToastTextDone]}>
              {downloadToast.text}
            </Text>
          </View>
        </View>
      )}

      {/* ── Subtitle overlay ── */}
      {subOn && activeCue && (
        <View
          style={[s.subtitleWrap, subPositionStyle()]}
          pointerEvents="none"
        >
          {/* Vidstack technique: split multi-line VTT cues → each line as separate Text */}
          {activeCue.text.split(/\r?\n/).map((line, i) => {
            const isSys = subSettings.fontFamily === "System";
            const fontName = isSys ? "System" : subSettings.extraBold ? "Cairo_900Black" : subSettings.bold ? "Cairo_700Bold" : "Cairo_400Regular";
            const shadowRadius = subSettings.shadowLevel === "none" ? 0 : subSettings.shadowLevel === "light" ? 3 : 7;
            const shadowColor = subSettings.shadowLevel === "none" ? "transparent" : "rgba(0,0,0,0.95)";
            return (
              <Text key={i} style={[
                s.subtitleText,
                i > 0 && { marginTop: 3 },
                {
                  fontSize: subSettings.fontSize,
                  lineHeight: Math.round(subSettings.fontSize * 1.38),
                  color: subSettings.color,
                  fontFamily: fontName,
                  fontWeight: isSys ? (subSettings.extraBold ? "900" : subSettings.bold ? "700" : "400") : undefined,
                  backgroundColor: (() => {
                    const effectiveBg = hardsubOverlap
                      ? Math.max(subSettings.bgOpacity, 0.90)
                      : (!subtitleShadowOnly ? subSettings.bgOpacity : 0);
                    return effectiveBg > 0 ? `rgba(0,0,0,${effectiveBg})` : "transparent";
                  })(),
                  ...(hardsubOverlap ? { paddingHorizontal: 12, paddingVertical: 3, borderRadius: 6, overflow: "hidden" as const } : {}),
                  textShadowColor: shadowColor,
                  textShadowRadius: shadowRadius,
                  textShadowOffset: { width: 0, height: 1.5 },
                },
              ]}>
                {line || " "}
              </Text>
            );
          })}
        </View>
      )}

      {/* ── Subtitle loading indicator — hide once cues are available or subs embedded ── */}
      {subLoading && !effectiveCues.length && (
        <View style={s.subLoadingPill} pointerEvents="none">
          <Ionicons name="logo-closed-captioning" size={12} color="rgba(253,164,175,0.70)" />
          <Text style={s.subLoadingText}>جاري تحميل الترجمة…</Text>
        </View>
      )}


      {/* ── Auto-cycling: silent "trying next source" indicator ── */}
      {isAutoCycling && (
        <View style={s.errorWrap} pointerEvents="box-none">
          <Pressable
            onPress={onBack}
            style={[s.autoCycleClose, { top: insets.top + 14 }]}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="العودة إلى السيرفرات"
          >
            <Ionicons name="close" size={20} color="rgba(255,255,255,0.82)" />
          </Pressable>
          {!tvMode && <SpinRing size={44} />}
          <Text style={[s.errorTitle, { color: "rgba(253,164,175,0.9)", marginTop: 12 }]}>
            {isWaitingForSources
              ? "جاري البحث عن مصادر بديلة…"
              : `جاري تجربة مصدر آخر… (${consecutiveErrorsRef.current}/${sources.length})`
            }
          </Text>
        </View>
      )}

      {/* ── Error state (only shown when all sources exhausted or single source) ── */}
      {error && !isAutoCycling && (
        <View style={s.errorWrap}>
          <View style={s.errorIconBox}>
            <Ionicons name="alert-circle" size={36} color="rgba(239,68,68,0.9)" />
          </View>
          <Text style={s.errorTitle}>تعذّر تحميل المصدر</Text>
          {sources.length > 1 && (
            <Pressable onPress={() => switchSource((srcIdx + 1) % sources.length)} style={s.errorBtn}>
              <Ionicons name="refresh" size={14} color="#ef4444" />
              <Text style={s.errorBtnText}>جرّب المصدر التالي</Text>
            </Pressable>
          )}
          {onOpenIsolated && Platform.OS === "android" && !isLocalPlayback && (
            <Pressable onPress={() => onOpenIsolated?.(positionRef.current)} style={s.errorBtnBack}>
              <Ionicons name="shield-checkmark-outline" size={14} color="#c4b5fd" />
              <Text style={[s.errorBtnBackText, { color: "#ddd6fe" }]}>المشغّل المعزول</Text>
            </Pressable>
          )}
          <Pressable onPress={onBack} style={s.errorBtnBack}>
            <Ionicons name="arrow-back" size={14} color="rgba(255,255,255,0.6)" style={{ transform: [{ scaleX: -1 }] }} />
            <Text style={s.errorBtnBackText}>العودة</Text>
          </Pressable>
        </View>
      )}

      {/* ── Double tap ripple — physical left (-secs) ── */}
      {dblTap?.side === "L" && (
        <Animated.View
          pointerEvents="none"
          style={[s.rippleLeft, {
            [timelineStartEdge]: 0,
            [timelineEndEdge]: undefined,
            opacity: dblTapLeft.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0, 0.9, 0] }),
            transform: [{ scale: dblTapLeft.interpolate({ inputRange: [0, 1], outputRange: [0.5, 2.2] }) }],
          }]}
        >
          <View style={s.rippleCircleL} />
          <View style={s.rippleLabel}>
            <Ionicons name="play-back" size={26} color="rgba(253,186,116,0.95)" />
            <Text style={[s.rippleSecs, { color: "rgba(253,186,116,0.95)" }]}>-{dblTap.secs}ث</Text>
          </View>
        </Animated.View>
      )}

      {/* ── Double tap ripple — physical right (+secs) ── */}
      {dblTap?.side === "R" && (
        <Animated.View
          pointerEvents="none"
          style={[s.rippleRight, {
            [timelineEndEdge]: 0,
            [timelineStartEdge]: undefined,
            opacity: dblTapRight.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0, 0.9, 0] }),
            transform: [{ scale: dblTapRight.interpolate({ inputRange: [0, 1], outputRange: [0.5, 2.2] }) }],
          }]}
        >
          <View style={s.rippleCircleR} />
          <View style={s.rippleLabel}>
            <Ionicons name="play-forward" size={26} color="rgba(196,181,253,0.95)" />
            <Text style={[s.rippleSecs, { color: "rgba(196,181,253,0.95)" }]}>+{dblTap.secs}ث</Text>
          </View>
        </Animated.View>
      )}

      {/* ── Volume feedback (physical right) ── */}
      {!tvMode && feedback?.type === "volume" && (
        <View style={[s.feedbackRight, { [timelineEndEdge]: 18, [timelineStartEdge]: undefined }]} pointerEvents="none">
          <View style={s.feedbackBarWrap}>
            <View style={[
              s.feedbackBarFill,
              { height: `${Math.min(Math.round(feedback.value * 100), 100)}%` as any },
            ]} />
          </View>
          <View style={s.feedbackPill}>
            <Ionicons
              name={feedback.value === 0 ? "volume-mute" : feedback.value >= 0.6 ? "volume-high" : "volume-medium"}
              size={12}
              color="rgba(255,255,255,0.75)"
            />
            <Text style={s.feedbackPillText}>
              {Math.round(feedback.value * 100)}%
            </Text>
          </View>
        </View>
      )}

      {/* ── Brightness feedback (physical left) — النسبة تعكس سطوع الشاشة الحقيقي 0..100% ── */}
      {feedback?.type === "brightness" && (
        <View style={[s.feedbackLeft, { [timelineStartEdge]: 18, [timelineEndEdge]: undefined }]} pointerEvents="none">
          <View style={s.feedbackBarWrap}>
            <View style={[s.feedbackBarFillY, { height: `${Math.round(feedback.value * 100)}%` as any }]} />
          </View>
          <View style={s.feedbackPill}>
            <Ionicons name="sunny" size={12} color="rgba(253,224,71,0.85)" />
            <Text style={s.feedbackPillText}>{Math.round(feedback.value * 100)}%</Text>
          </View>
        </View>
      )}

      {/* ── Seek feedback ── */}
      {feedback?.type === "seek" && (
        <View style={s.feedbackCenter} pointerEvents="none">
          <View style={s.seekFeedbackBox}>
            <Ionicons
              name={(feedback.delta ?? 0) >= 0 ? "play-forward" : "play-back"}
              size={20} color="rgba(255,255,255,0.65)"
            />
            <Text style={s.seekFeedbackTime}>{fmtTime(feedback.value)}</Text>
            <Text style={s.seekFeedbackDelta}>
              {(feedback.delta ?? 0) >= 0 ? "+" : ""}{Math.round(feedback.delta ?? 0)}ث
            </Text>
          </View>
        </View>
      )}

      {/* ── Long press 2× badge (compact & tucked at top edge) ── */}
      {longPressSpeed && (
        <View
          style={[s.longPressBadge, { top: Math.max(insets.top + 6, 14) }]}
          pointerEvents="none"
        >
          <Ionicons name="flash" size={11} color="#fde68a" />
          <Text style={s.longPressBadgeText}>تشغيل سريع ×2</Text>
        </View>
      )}


      {/* ── قفل الشاشة: بدون أي أيقونة قفل ظاهرة — عند اللمس مرتين يظهر شريط السحب السلس لفتح القفل ── */}
      {isLocked && tvMode && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إلغاء قفل المشغل"
          hasTVPreferredFocus
          onPress={() => {
            if (unlockTimer.current) clearTimeout(unlockTimer.current);
            setIsLocked(false);
            setShowUnlock(false);
            fadeIn();
          }}
          style={s.tvUnlockTarget}
        >
          <View style={s.unlockIconCircle}>
            <Ionicons name="lock-open-outline" size={26} color="#fda4af" />
          </View>
          <Text style={s.tvUnlockText}>الشاشة مقفلة • اضغط OK لفتح القفل</Text>
        </Pressable>
      )}

      {isLocked && showUnlock && !tvMode && (() => {
        const nativeRTL = Platform.OS !== "web" && I18nManager.isRTL;
        const slideTrackDir: "row" | "row-reverse" = nativeRTL ? "row-reverse" : "row";
        const slideStartEdge: "left" | "right" = nativeRTL ? "right" : "left";
        const slideEndEdge: "left" | "right" = nativeRTL ? "left" : "right";
        const hintOpacity = unlockSlideX.interpolate({
          inputRange: [0, MAX_UNLOCK_SLIDE * 0.55],
          outputRange: [1, 0],
          extrapolate: "clamp",
        });
        const fillOpacity = unlockSlideX.interpolate({
          inputRange: [0, MAX_UNLOCK_SLIDE],
          outputRange: [0.06, 0.34],
          extrapolate: "clamp",
        });
        const cardTranslateY = unlockRevealAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [18, 0],
        });
        return (
          <Animated.View
            style={[
              s.unlockFloatWrap,
              {
                bottom: Math.max(insets.bottom + (isPortrait ? 38 : 24), 28),
                opacity: unlockRevealAnim,
                transform: [{ translateY: cardTranslateY }],
              },
            ]}
            pointerEvents="box-none"
          >
            <View
              onStartShouldSetResponder={() => true}
              style={[s.unlockSliderTrack, isCrimsonPlayer && sC.unlockSliderTrack, { width: UNLOCK_TRACK_W, height: 56 }]}
            >
              <Animated.View
                pointerEvents="none"
                style={[
                  StyleSheet.absoluteFill,
                  { backgroundColor: "#f43f5e", opacity: fillOpacity, borderRadius: 28 },
                ]}
              />
              <Animated.View
                style={[
                  s.unlockSliderHintWrap,
                  {
                    [slideStartEdge]: UNLOCK_THUMB_SIZE + UNLOCK_PAD + 8,
                    [slideEndEdge]: 14,
                    flexDirection: slideTrackDir,
                    opacity: hintOpacity,
                  },
                ]}
                pointerEvents="none"
              >
                <Text style={s.unlockSliderHintText}>اسحب لفتح القفل</Text>
                <Ionicons name="chevron-forward" size={14} color="rgba(221,214,254,0.82)" />
                <Ionicons name="chevron-forward" size={14} color="rgba(221,214,254,0.45)" style={{ marginHorizontal: -6 }} />
              </Animated.View>
              <Animated.View
                {...unlockSlidePan.panHandlers}
                style={[
                  s.unlockSliderThumb,
                  {
                    position: "absolute",
                    top: UNLOCK_PAD,
                    [slideStartEdge]: UNLOCK_PAD,
                    width: UNLOCK_THUMB_SIZE,
                    height: UNLOCK_THUMB_SIZE,
                    borderRadius: UNLOCK_THUMB_SIZE / 2,
                    transform: [{ translateX: unlockSlideX }],
                  },
                ]}
              >
                <Ionicons name="lock-open-outline" size={21} color="#fff" />
              </Animated.View>
            </View>
          </Animated.View>
        );
      })()}

      {/* ── End of episode card ── */}
      {isEnded && !error && (
        <View style={s.endCard}>
          <View style={s.endIconCircle}>
            <Ionicons name="checkmark" size={32} color="#a78bfa" />
          </View>
          <Text style={s.endSubLabel}>انتهت الحلقة</Text>
          {title && <Text style={s.endTitle}>{title}</Text>}
          {episode != null && <Text style={s.endEpText}>الحلقة {episode}</Text>}

          {/* شريط عداد التشغيل التلقائي */}
          {autoCountdown > 0 && onNextEpisode && autoPlayEnabled && (
            <View style={s.autoPlayBar}>
              <View style={[s.autoPlayBarFill, { width: `${(autoCountdown / 5) * 100}%` as any }]} />
              <Text style={s.autoPlayBarText}>التشغيل التلقائي خلال {autoCountdown}s</Text>
            </View>
          )}

          <View style={s.endBtnRow}>
            <Pressable onPress={() => { setIsEnded(false); onBack(); }} style={s.endBackBtn}>
              <Ionicons name="arrow-back" size={16} color="rgba(255,255,255,0.65)" style={{ transform: [{ scaleX: -1 }] }} />
              <Text style={[s.endBtnLabel, { color: "rgba(255,255,255,0.65)" }]}>رجوع</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setIsEnded(false);
                if (animePlayback) animePlaybackIntentRef.current = true;
                const genAtPress = switchGenerationRef.current;
                try { player.currentTime = 0; } catch {}
                if (replayTimeoutRef.current) clearTimeout(replayTimeoutRef.current);
                replayTimeoutRef.current = setTimeout(() => {
                  replayTimeoutRef.current = null;
                  /* لا تلمس native player بعد unmount أو بعد أن بدأ تبديل مصدر آخر
                     خلال هذه الـ 120ms (كان يُشغِّل مصدراً مختلفاً/مُستبدَلاً بالخطأ) */
                  if (!aliveRef.current || switchGenerationRef.current !== genAtPress) return;
                  try { player.play(); } catch {}
                }, 120);
              }}
              style={s.endReplayBtn}
            >
              <Ionicons name="refresh" size={16} color="#fff" />
              <Text style={s.endBtnLabel}>إعادة</Text>
            </Pressable>
            {canAdvanceToNextEpisode({ onNextEpisode, episode, totalEps }) && (
              <Pressable onPress={() => { setAutoCountdown(0); aliveRef.current = false; onNextEpisode!(); }} style={s.endNextBtn}>
                <Ionicons name="play-skip-forward" size={16} color="#fff" />
                <Text style={s.endBtnLabel}>
                  الحلقة التالية{autoCountdown > 0 ? ` (${autoCountdown})` : " ⏭"}
                </Text>
              </Pressable>
            )}
          </View>

          {/* زر الانتقال الذكي إلى المانجا / المانهوا */}
          {mangaBridge && (
            <Pressable
              onPress={() => {
                setAutoCountdown(0);
                setIsEnded(false);
                aliveRef.current = false;
                mangaBridge.onOpen();
              }}
              style={{
                marginTop: 12,
                flexDirection: "row-reverse",
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
                paddingHorizontal: 18,
                paddingVertical: 11,
                borderRadius: 12,
                backgroundColor: "rgba(18, 184, 230, 0.18)",
                borderWidth: 1,
                borderColor: "rgba(18, 184, 230, 0.55)",
              }}
            >
              <Ionicons name="book-outline" size={17} color="#38BDF8" />
              <Text style={{ color: "#E0F2FE", fontSize: 13.5, fontFamily: "Cairo_700Bold" }}>
                {mangaBridge.chapter
                  ? `أكمل في ${mangaBridge.mediaKind === "manhwa" ? "المانهوا" : "المانجا"} (فصل ${mangaBridge.chapter})`
                  : `أكمل القصة في ${mangaBridge.mediaKind === "manhwa" ? "المانهوا" : "المانجا"}`}
              </Text>
            </Pressable>
          )}

          {/* إلغاء / تبديل التشغيل التلقائي */}
          <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: 10, marginTop: 8 }}>
            {autoCountdown > 0 && (
              <Pressable onPress={() => setAutoCountdown(0)} style={s.autoPlayCancelBtn}>
                <Text style={s.autoPlayCancelText}>إلغاء العدّ التنازلي</Text>
              </Pressable>
            )}
            {canAdvanceToNextEpisode({ onNextEpisode, episode, totalEps }) && (
              <Pressable
                onPress={() => {
                  const willDisable = autoPlayEnabled;
                  if (willDisable) setAutoCountdown(0);
                  toggleAutoPlay();
                }}
                style={{
                  flexDirection: "row-reverse",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 14,
                  paddingVertical: 7,
                  borderRadius: 999,
                  backgroundColor: autoPlayEnabled ? "rgba(34,197,94,0.2)" : "rgba(255,255,255,0.10)",
                  borderWidth: 1,
                  borderColor: autoPlayEnabled ? "rgba(34,197,94,0.55)" : "rgba(255,255,255,0.2)",
                }}
              >
                <Ionicons
                  name={autoPlayEnabled ? "repeat" : "close-circle-outline"}
                  size={15}
                  color={autoPlayEnabled ? "#4ADE80" : "rgba(255,255,255,0.75)"}
                />
                <Text style={{ color: autoPlayEnabled ? "#86EFAC" : "rgba(255,255,255,0.8)", fontSize: 12, fontFamily: "Cairo_700Bold" }}>
                  {autoPlayEnabled ? "التشغيل التلقائي: مفعّل" : "التشغيل التلقائي: متوقف"}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      )}

      {/* ════════════════════════════════════════
          GESTURE LAYER
      ════════════════════════════════════════ */}
      {!tvMode && (
        <View
          ref={gestureLayerRef}
          collapsable={false}
          onLayout={syncGestureLayout}
          style={[StyleSheet.absoluteFill, { zIndex: isLocked ? 15 : 5 }]}
          {...panResponder.panHandlers}
        />
      )}

      {/* ════════════════════════════════════════
          CONTROLS OVERLAY
      ════════════════════════════════════════ */}


      {showControls && !error && !isEnded && !isLocked && (
        <Animated.View
          style={[StyleSheet.absoluteFill, { opacity: controlsOpacity, zIndex: 10, flexDirection: "column" }]}
          pointerEvents="box-none"
        >
          {/* ════ TOP BAR (Physical Left: Back + Title + Episode & EpisodeTitle; Physical Right: Screenshot + CC + Rotate) ════ */}
          {(() => {
            const nativeRTL = Platform.OS !== "web" && I18nManager.isRTL;
            const physicalRowDir: "row" | "row-reverse" = nativeRTL ? "row-reverse" : "row";
            const fitIconName: "expand-outline" | "scan-outline" | "resize-outline" =
              contentFit === "cover"
                ? "scan-outline"
                : contentFit === "fill"
                  ? "resize-outline"
                  : "expand-outline";
            const epLineText =
              episode != null
                ? `الحلقة : ${episode}${episodeTitle ? `  ·  ${episodeTitle}` : ""}`
                : (episodeTitle || "");

            const tvBgFocusable = tvMode ? !(showFitMenu || showSpeedMenu || showSubPanel || showEpisodePanel) : undefined;
            const allowProgressPreferred =
              tvMode &&
              !inIntroRange &&
              !inOutroRange &&
              !showSubPanel &&
              !showSpeedMenu &&
              !showFitMenu &&
              !showEpisodePanel &&
              Date.now() > suppressProgressAutoFocusUntilRef.current;
            allowProgressPreferredRef.current = Boolean(allowProgressPreferred);
            const ccBtn = subtitlesDisabled ? null : (
              <Pressable
                ref={tvCcBtnRef}
                focusable={tvBgFocusable}
                onFocus={tvMode ? markOtherTvControlFocused : undefined}
                onLayout={tvMode ? syncTvProgressHandles : undefined}
                onPress={() => {
                  setShowFitMenu(false);
                  setShowSpeedMenu(false);
                  setShowSubPanel(true);
                }}
                nextFocusLeft={tvMode ? tvNavHandles.back : undefined}
                nextFocusDown={tvMode ? (tvNavHandles.seekFwd ?? tvNavHandles.play) : undefined}
                style={[s.topIconBtn, isCrimsonPlayer && !tvMode && sC.topDockIconBtn, tvMode && s.tvCCBtn, subOn && (isCrimsonPlayer ? sC.topIconBtnActive : s.topCCBtnActive)]}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="إعدادات الترجمة"
              >
                <MaterialCommunityIcons
                  name={subOn ? "closed-caption" : "closed-caption-outline"}
                  size={tvMode ? 28 : 26}
                  color={subOn ? PLAYER_ACTIVE_ICON : "rgba(255,255,255,0.94)"}
                />
              </Pressable>
            );

            return (
              <>
                <LinearGradient
                  pointerEvents="box-none"
                  colors={colors.playerTopGradient}
                  style={[
                    s.topBar,
                    tvMode && s.tvTopBar,
                    {
                      flexDirection: physicalRowDir,
                      alignItems: "flex-start",
                      justifyContent: "space-between",
                      paddingTop: Platform.OS === "web"
                        ? 12
                        : Math.max(insets.top + (isPortrait ? 10 : 6), tvMode ? 22 : 12),
                    },
                  ]}
                >
                  {/* أعلى أقصى اليسار الفعلي: زر الرجوع وتحته اسم الأنمي + رقم الحلقة وعنوانها */}
                  <View
                    style={[
                      s.topLeftCol,
                      isPortrait && s.topLeftColPortrait,
                      tvMode && s.tvTopLeftCol,
                      { alignItems: nativeRTL ? "flex-end" : "flex-start" },
                    ]}
                  >
                    <Pressable
                      ref={tvBackBtnRef}
                      focusable={tvBgFocusable}
                      onFocus={tvMode ? markOtherTvControlFocused : undefined}
                      onLayout={tvMode ? syncTvProgressHandles : undefined}
                      onPress={handleBack}
                      nextFocusRight={tvMode ? tvNavHandles.cc : undefined}
                      nextFocusDown={tvMode ? (tvNavHandles.seekBack ?? tvNavHandles.play) : undefined}
                      style={[s.topBackBtn, isCrimsonPlayer && sC.topBackBtn, tvMode && s.tvTopCloseBtn]}
                      hitSlop={12}
                      accessibilityRole="button"
                      accessibilityLabel="رجوع"
                    >
                      <Ionicons name="arrow-back" size={tvMode ? 26 : 24} color="#fff" />
                    </Pressable>
                    {(title || epLineText) && (
                      <View
                        style={[
                          s.topLeftMetaWrap,
                          tvMode && s.tvTopLeftMetaWrap,
                          { alignItems: nativeRTL ? "flex-end" : "flex-start" },
                        ]}
                      >
                        {title ? (
                          <Text
                            style={[s.topInfoTitle, tvMode && s.tvTopInfoTitle, { color: "#fff", textAlign: "left" }]}
                            numberOfLines={1}
                          >
                            {title}
                          </Text>
                        ) : null}
                        {epLineText ? (
                          <Text
                            style={[s.topEpisodeSub, tvMode && s.tvTopEpisodeSub, { textAlign: "left" }]}
                            numberOfLines={isPortrait ? 2 : 1}
                          >
                            {epLineText}
                          </Text>
                        ) : null}
                      </View>
                    )}
                  </View>

                  {/* أعلى أقصى اليمين الفعلي: لقطة الشاشة + إعدادات الترجمة + قلب الشاشة */}
                  <View
                    style={[
                      s.topRightRow,
                      isCrimsonPlayer && !tvMode && sC.topRightDock,
                      tvMode && s.tvTopRightActions,
                      { flexDirection: physicalRowDir },
                    ]}
                  >
                    {!tvMode && (
                      <Pressable
                        onPress={takeScreenshot}
                        style={[s.topIconBtn, isCrimsonPlayer && sC.topDockIconBtn]}
                        hitSlop={10}
                        accessibilityRole="button"
                        accessibilityLabel="لقطة شاشة"
                      >
                        <Ionicons name="camera-outline" size={22} color="rgba(255,255,255,0.95)" />
                      </Pressable>
                    )}
                    {ccBtn}
                    {!tvMode && (
                      <Pressable
                        onPress={togglePortrait}
                        style={[s.topIconBtn, isCrimsonPlayer && sC.topDockIconBtn, isPortrait && (isCrimsonPlayer ? sC.topIconBtnActive : s.topIconBtnActive)]}
                        hitSlop={10}
                        accessibilityRole="button"
                        accessibilityLabel="تدوير الشاشة"
                      >
                        <Ionicons
                          name={isPortrait ? "phone-landscape-outline" : "phone-portrait-outline"}
                          size={22}
                          color={isPortrait ? (isCrimsonPlayer ? "#FFFFFF" : PLAYER_ACTIVE_ICON) : "rgba(255,255,255,0.94)"}
                        />
                      </Pressable>
                    )}
                  </View>
                </LinearGradient>

                {/* ════ CENTER (مرفوع قليلاً للأعلى وموحّد في العمودي والأفقي + التلفاز) ════ */}
                <View
                  style={[
                    s.centerOverlay,
                    isPortrait && s.centerOverlayPortrait,
                    tvMode && s.tvCenterOverlay,
                  ]}
                  pointerEvents="box-none"
                >
                  <View
                    pointerEvents="box-none"
                    style={[
                      s.centerRowUnified,
                      isPortrait && s.centerRowPortrait,
                      tvMode && s.tvCenterRowUnified,
                      { flexDirection: physicalRowDir },
                    ]}
                  >
                    <Pressable
                      ref={tvSeekBackBtnRef}
                      focusable={tvBgFocusable}
                      onFocus={tvMode ? markOtherTvControlFocused : undefined}
                      onLayout={tvMode ? syncTvProgressHandles : undefined}
                      onPress={() => stepSeekSmooth(-10)}
                      nextFocusUp={tvMode ? tvNavHandles.back : undefined}
                      nextFocusRight={tvMode ? tvNavHandles.play : undefined}
                      nextFocusDown={tvMode ? tvProgressHandles.center : undefined}
                      style={[s.centerSeekBtn, isCrimsonPlayer && sC.centerSeekBtn, tvMode && s.tvCenterSeekBtn]}
                      hitSlop={14}
                      accessibilityRole="button"
                      accessibilityLabel="ترجيع 10 ثوانٍ"
                    >
                      <MaterialIcons name="replay-10" size={tvMode ? 38 : 28} color="#fff" />
                    </Pressable>

                    <Pressable
                      ref={tvPlayBtnRef}
                      focusable={tvBgFocusable}
                      onFocus={tvMode ? markOtherTvControlFocused : undefined}
                      onLayout={tvMode ? syncTvProgressHandles : undefined}
                      onPress={togglePlay}
                      nextFocusUp={tvMode ? (tvNavHandles.back ?? tvNavHandles.cc) : undefined}
                      nextFocusLeft={tvMode ? tvNavHandles.seekBack : undefined}
                      nextFocusRight={tvMode ? tvNavHandles.seekFwd : undefined}
                      nextFocusDown={tvMode ? tvProgressHandles.center : undefined}
                      style={[s.centerPlayBtn, isCrimsonPlayer && sC.centerPlayBtn, tvMode && s.tvCenterPlayBtn, tvMode && isCrimsonPlayer && sC.tvCenterPlayBtn]}
                      hitSlop={16}
                      accessibilityRole="button"
                      accessibilityLabel={isPlaying ? "إيقاف مؤقت" : "تشغيل"}
                    >
                      {buffering && !error ? (
                        <ActivityIndicator size={tvMode ? 38 : 30} color="#fff" />
                      ) : (
                        <Ionicons
                          name={isPlaying ? "pause" : "play"}
                          size={tvMode ? 42 : 34}
                          color="#fff"
                          style={isPlaying ? undefined : { transform: [{ translateX: 2 }] }}
                        />
                      )}
                    </Pressable>

                    <Pressable
                      ref={tvSeekFwdBtnRef}
                      focusable={tvBgFocusable}
                      onFocus={tvMode ? markOtherTvControlFocused : undefined}
                      onLayout={tvMode ? syncTvProgressHandles : undefined}
                      onPress={() => stepSeekSmooth(10)}
                      nextFocusUp={tvMode ? (tvNavHandles.cc ?? tvNavHandles.back) : undefined}
                      nextFocusLeft={tvMode ? tvNavHandles.play : undefined}
                      nextFocusDown={tvMode ? tvProgressHandles.center : undefined}
                      style={[s.centerSeekBtn, isCrimsonPlayer && sC.centerSeekBtn, tvMode && s.tvCenterSeekBtn]}
                      hitSlop={14}
                      accessibilityRole="button"
                      accessibilityLabel="تقديم 10 ثوانٍ"
                    >
                      <MaterialIcons name="forward-10" size={tvMode ? 38 : 28} color="#fff" />
                    </Pressable>
                  </View>
                </View>

                {/* ════ BOTTOM SECTION (شريط التقدم + أزرار أيقونات فقط: يسار قفل + كتم | يمين تمدد + سرعة) ════ */}
                <LinearGradient
                  colors={colors.playerBottomGradient}
                  style={[
                    s.bottomSection,
                    isPortrait && s.bottomSectionPortrait,
                    tvMode && s.tvBottomSection,
                    {
                      paddingBottom: Platform.OS === "web"
                        ? 12
                        : Math.max(insets.bottom + (isPortrait ? 10 : 6), tvMode ? 22 : 10),
                    },
                  ]}
                >
                  {/* سطر شريط التقدم المدمج: الوقت الحالي [يسار] — الشريط — المدة الكلية [يمين] */}
                  {(() => {
                    const rawFill = displayProgress * 100;
                    const fillPct = Math.min(Math.max(isFinite(rawFill) ? rawFill : 0, 0), 100);
                    const thumbPct = Math.max(1.2, Math.min(98.8, fillPct));
                    const tooltipPct = Math.max(4, Math.min(88, fillPct - 6));
                    return (
                      <View style={[s.seekRowCompact, tvMode && s.tvSeekRowCompact, { flexDirection: physicalRowDir }]}>
                        <Text style={[s.timeText, tvMode && s.tvTimeText, { color: "#fff" }]}>
                          {fmtTime(displayPosition)}
                        </Text>

                        <View
                          ref={barRef}
                          collapsable={false}
                          style={[s.progressWrap, s.progressWrapInline, tvMode && s.tvProgressWrap, isDragging && s.progressWrapDragging]}
                          onLayout={() => {
                            measureSeekBar();
                            if (tvMode) syncTvProgressHandles();
                          }}
                          {...(tvMode ? {} : (seekBarPan.current?.panHandlers ?? {}))}
                        >
                          <View style={[s.progressBg, tvMode && s.tvProgressBg, { backgroundColor: isCrimsonPlayer ? "rgba(255,255,255,0.22)" : colors.playerTrack }]} pointerEvents="none" />
                          {bufferedPct > 0 && (
                            <View style={[s.bufferBar, { [timelineStartEdge]: 0, width: `${bufferedPct * 100}%` as any, backgroundColor: isCrimsonPlayer ? "rgba(255,255,255,0.46)" : colors.playerBuffer }]} pointerEvents="none" />
                          )}
                          {markerPctIntro && (
                            <View style={[s.skipMarker, {
                              [timelineStartEdge]: `${markerPctIntro.start}%` as any,
                              width: `${Math.max(1.2, markerPctIntro.end - markerPctIntro.start)}%` as any,
                            }]} pointerEvents="none" />
                          )}
                          {markerPctOutro && (
                            <View style={[s.skipMarker, {
                              [timelineStartEdge]: `${markerPctOutro.start}%` as any,
                              width: `${Math.max(1.2, markerPctOutro.end - markerPctOutro.start)}%` as any,
                            }]} pointerEvents="none" />
                          )}
                          <LinearGradient
                            colors={isCrimsonPlayer ? ["#E11D48", "#F43F5E", "#FB7185"] : [colors.violetDark, colors.violet, colors.accent]}
                            start={{ x: 0, y: 0 }}
                            end={{ x: 1, y: 0 }}
                            style={[s.progressFill, isCrimsonPlayer && sC.progressFill, tvMode && s.tvProgressFill, { [timelineStartEdge]: 0, width: `${fillPct}%` as any }]}
                            pointerEvents="none"
                          />
                          <View
                            style={[
                              s.thumb, isCrimsonPlayer && sC.thumb, tvMode && s.tvThumb,
                              (isDragging || (tvMode && isTvProgressFocused)) && s.thumbDragging,
                              { [timelineStartEdge]: `${thumbPct}%` as any, backgroundColor: isCrimsonPlayer ? "#FFFFFF" : colors.accent },
                            ]}
                            pointerEvents="none"
                          />
                          {(isDragging || (tvMode && isTvProgressFocused)) && (
                            <View style={[s.dragTooltip, isCrimsonPlayer && sC.dragTooltip, { [timelineStartEdge]: `${tooltipPct}%` as any, backgroundColor: colors.surfaceElevated, borderColor: colors.border }]} pointerEvents="none">
                              <Text style={[s.dragTooltipText, { color: colors.textPrimary }]}>
                                {tvMode ? `◀  ${fmtTime(displayPosition)}  ▶` : fmtTime(displayPosition)}
                              </Text>
                            </View>
                          )}
                          {tvMode && isTvProgressFocused && (
                            <View
                              pointerEvents="none"
                              style={[
                                { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, zIndex: 18 },
                                s.tvProgressFocus,
                                {
                                  borderColor: colors.accent,
                                  backgroundColor: "rgba(244,63,94,0.16)",
                                  shadowColor: "transparent",
                                  shadowOpacity: 0,
                                  shadowRadius: 0,
                                  elevation: 0,
                                },
                              ]}
                            />
                          )}
                          {tvMode && !useNativeKeyBridge && ([0, 1, 2] as const).map((slotIdx) => {
                            const ringHandles = [tvProgressHandles.left, tvProgressHandles.center, tvProgressHandles.right];
                            const leftHandle = ringHandles[(slotIdx + 2) % 3];
                            const rightHandle = ringHandles[(slotIdx + 1) % 3];
                            const isPreferredSlot = slotIdx === 1 && allowProgressPreferred;
                            return (
                              <Pressable
                                key={`tv-progress-ring-${slotIdx}`}
                                ref={tvProgressRingRefCallbacks[slotIdx]}
                                nativeFocusOnly
                                testID={isPreferredSlot ? "nova-tv-preferred-focus" : undefined}
                                accessibilityRole="adjustable"
                                accessibilityLabel="شريط التحكم بالوقت"
                                hasTVPreferredFocus={isPreferredSlot}
                                focusable={tvBgFocusable}
                                nextFocusLeft={leftHandle}
                                nextFocusRight={rightHandle}
                                nextFocusUp={(inIntroRange || inOutroRange)
                                  ? (tvSkipHandles.intro ?? tvSkipHandles.outro ?? tvNavHandles.play)
                                  : tvNavHandles.play}
                                nextFocusDown={tvNavHandles.lock}
                                onLayout={syncTvProgressHandles}
                                onPress={handleTvProgressPress}
                                onFocus={() => handleTvRingSlotFocus(slotIdx)}
                                onBlur={markTvProgressBlurred}
                                // @ts-ignore react-native-tvos exposes key events on Pressable
                                onKeyDown={handleTvProgressKeyDown}
                                style={{
                                  position: "absolute",
                                  [timelineStartEdge]: slotIdx,
                                  [timelineEndEdge]: 2 - slotIdx,
                                  top: 0,
                                  bottom: 0,
                                  borderRadius: 10,
                                  backgroundColor: "transparent",
                                  zIndex: slotIdx === 1 ? 25 : 22,
                                  elevation: slotIdx === 1 ? 25 : 22,
                                }}
                              />
                            );
                          })}
                          {tvMode && useNativeKeyBridge && (
                            <Pressable
                              ref={tvProgressRef}
                              nativeFocusOnly
                              testID={allowProgressPreferred ? "nova-tv-preferred-focus" : undefined}
                              accessibilityRole="adjustable"
                              accessibilityLabel="شريط التقدم"
                              hasTVPreferredFocus={allowProgressPreferred}
                              focusable={tvBgFocusable}
                              nextFocusLeft={tvProgressHandles.center}
                              nextFocusRight={tvProgressHandles.center}
                              nextFocusUp={(inIntroRange || inOutroRange)
                                ? (tvSkipHandles.intro ?? tvSkipHandles.outro ?? tvNavHandles.play)
                                : tvNavHandles.play}
                              nextFocusDown={tvNavHandles.lock}
                              onLayout={() => {
                                syncTvProgressHandles();
                                const tag = findNodeHandle(tvProgressRef.current);
                                const curTag = lastNativeFocusTagRef.current ?? getLastNativeTvFocusTag();
                                if (tag != null && curTag === tag) {
                                  markTvProgressFocused();
                                }
                              }}
                              onPress={handleTvProgressPress}
                              onFocus={() => {
                                markTvProgressFocused();
                                syncTvProgressHandles();
                                schedHide();
                              }}
                              onBlur={markTvProgressBlurred}
                              // @ts-ignore react-native-tvos exposes key events on Pressable
                              onKeyDown={handleTvProgressKeyDown}
                              style={{
                                position: "absolute",
                                left: 0,
                                right: 0,
                                top: 0,
                                bottom: 0,
                                borderRadius: 10,
                                backgroundColor: "transparent",
                                zIndex: 25,
                                elevation: 25,
                              }}
                            />
                          )}
                        </View>

                        <Text style={[s.timeText, tvMode && s.tvTimeText, { opacity: 0.78, color: colors.playerSecondaryText }]}>
                          {fmtTime(duration)}
                        </Text>
                      </View>
                    );
                  })()}

                  {/* ── صف الأزرار السفلي (أيقونات فقط بدون نصوص): أقصى اليسار قفل + كتم | أقصى اليمين تمدد + سرعة ── */}
                  <View style={[s.bottomCtrlRow, tvMode && s.tvBottomCtrlRow, { flexDirection: physicalRowDir }]}>
                    {/* أقصى اليسار السفلي الفعلي: قفل الشاشة + كتم الصوت */}
                    <View style={[s.bottomSideGroup, { flexDirection: physicalRowDir }]}>
                      <Pressable
                        ref={tvLockBtnRef}
                        focusable={tvBgFocusable}
                        onFocus={tvMode ? markOtherTvControlFocused : undefined}
                        onLayout={tvMode ? syncTvProgressHandles : undefined}
                        onPress={() => {
                          setShowFitMenu(false);
                          setShowSpeedMenu(false);
                          if (unlockTimer.current) clearTimeout(unlockTimer.current);
                          if (hideTimer.current) clearTimeout(hideTimer.current);
                          lockLastTapRef.current = 0;
                          unlockSlideX.setValue(0);
                          unlockRevealAnim.setValue(0);
                          setShowUnlock(false);
                          setIsLocked(true);
                        }}
                        nextFocusUp={tvMode ? tvProgressHandles.center : undefined}
                        nextFocusRight={tvMode ? tvNavHandles.mute : undefined}
                        style={[s.bottomIconCircle, isCrimsonPlayer && sC.bottomIconCircle, tvMode && s.tvBottomIconCircle]}
                        hitSlop={10}
                        accessibilityRole="button"
                        accessibilityLabel="قفل الشاشة"
                      >
                        <Ionicons name="lock-closed-outline" size={tvMode ? 23 : 19} color="rgba(255,255,255,0.92)" />
                      </Pressable>

                      <Pressable
                        ref={tvMuteBtnRef}
                        focusable={tvBgFocusable}
                        onFocus={tvMode ? markOtherTvControlFocused : undefined}
                        onLayout={tvMode ? syncTvProgressHandles : undefined}
                        onPress={() => {
                          setIsMuted(v => !v);
                          fadeIn();
                        }}
                        nextFocusUp={tvMode ? tvProgressHandles.center : undefined}
                        nextFocusLeft={tvMode ? tvNavHandles.lock : undefined}
                        nextFocusRight={tvMode ? (tvNavHandles.episodes ?? tvNavHandles.fit) : undefined}
                        style={[s.bottomIconCircle, isCrimsonPlayer && sC.bottomIconCircle, tvMode && s.tvBottomIconCircle, isMuted && s.ctrlIconBtnMuted]}
                        hitSlop={10}
                        accessibilityRole="button"
                        accessibilityLabel={isMuted ? "إلغاء كتم الصوت" : "كتم الصوت"}
                      >
                        <Ionicons
                          name={isMuted ? "volume-mute-outline" : "volume-high-outline"}
                          size={tvMode ? 23 : 19}
                          color={isMuted ? PLAYER_MUTED_ICON : "rgba(255,255,255,0.92)"}
                        />
                      </Pressable>

                      {!tvMode && Boolean(onDownloadCurrent) && (() => {
                        const rawProg = Number(downloadProgress || 0);
                        const normPct = Math.max(0, Math.min(100, Math.round(rawProg > 0 && rawProg <= 1 ? rawProg * 100 : rawProg)));
                        return (
                          <Pressable
                            onPress={() => {
                              if (controlsVisibleRef.current && !isHidingControlsRef.current) {
                                schedHide();
                              } else {
                                fadeIn();
                              }
                              const showToast = (text: string, tone: "info" | "done" = "info") => {
                                if (downloadToastTimerRef.current) clearTimeout(downloadToastTimerRef.current);
                                setDownloadToast({ text, tone });
                                downloadToastTimerRef.current = setTimeout(() => {
                                  downloadToastTimerRef.current = null;
                                  if (aliveRef.current) setDownloadToast(null);
                                }, 2200);
                              };
                              if (downloadState === "done") {
                                showToast("تم تنزيل هذه الحلقة مسبقاً", "done");
                                return;
                              }
                              if (downloadState === "downloading") {
                                showToast(normPct > 0 ? `جاري التنزيل في الخلفية (${normPct}%)` : "جاري التنزيل في الخلفية...", "info");
                                return;
                              }
                              const qLabel = downloadQualityLabel ? ` • ${downloadQualityLabel}` : "";
                              showToast(`بدأ التنزيل في التطبيق${qLabel}`, "info");
                              onDownloadCurrent?.();
                            }}
                            style={[
                              s.bottomIconCircle,
                              downloadState === "downloading" && s.bottomDownloadActive,
                              downloadState === "done" && s.bottomDownloadDone,
                              downloadState === "error" && s.bottomDownloadError,
                            ]}
                            hitSlop={10}
                            accessibilityRole="button"
                            accessibilityLabel={
                              downloadState === "done"
                                ? "تم تنزيل الحلقة"
                                : downloadState === "downloading"
                                  ? "جاري تنزيل الحلقة"
                                  : "تنزيل الحلقة"
                            }
                          >
                            {downloadState === "downloading" ? (
                              normPct > 0 ? (
                                <Text style={s.downloadPctText}>
                                  {Math.min(99, normPct)}%
                                </Text>
                              ) : (
                                <ActivityIndicator size="small" color="#ddd6fe" />
                              )
                            ) : downloadState === "done" ? (
                              <Ionicons name="checkmark" size={20} color="#6ee7b7" />
                            ) : downloadState === "error" ? (
                              <Ionicons name="refresh-outline" size={19} color="#fca5a5" />
                            ) : (
                              <Ionicons name="download-outline" size={19} color="rgba(255,255,255,0.92)" />
                            )}
                          </Pressable>
                        );
                      })()}
                    </View>

                    {/* أقصى اليمين السفلي الفعلي: الحلقات + تمدد الشاشة + السرعة */}
                    <View style={[s.bottomSideGroup, { flexDirection: physicalRowDir }]}>
                      {canShowEpisodePanel({
                        items: episodeItems,
                        totalEpisodes: totalEps,
                        hasSelectHandler: Boolean(onEpisodeSelect || onEpisodeItemSelect),
                      }) && (
                        <Pressable
                          ref={tvEpisodesBtnRef}
                          focusable={tvBgFocusable}
                          onFocus={tvMode ? markOtherTvControlFocused : undefined}
                          onLayout={tvMode ? syncTvProgressHandles : undefined}
                          onPress={() => {
                            if (hideTimer.current) clearTimeout(hideTimer.current);
                            setShowFitMenu(false);
                            setShowSpeedMenu(false);
                            setShowSubPanel(false);
                            setShowEpisodePanel(true);
                          }}
                          nextFocusUp={tvMode ? tvProgressHandles.center : undefined}
                          nextFocusLeft={tvMode ? tvNavHandles.mute : undefined}
                          nextFocusRight={tvMode ? tvNavHandles.fit : undefined}
                          style={[
                            s.episodesBtn,
                            isCrimsonPlayer && sC.episodesBtn,
                            tvMode && s.tvEpisodesBtn,
                            showEpisodePanel && (isCrimsonPlayer ? sC.episodesBtnActive : s.episodesBtnActive),
                          ]}
                          hitSlop={10}
                          accessibilityRole="button"
                          accessibilityLabel="قائمة الحلقات"
                        >
                          <Ionicons name="list" size={tvMode ? 24 : 19} color="#f5c542" />
                          {(tvMode || winWidth >= 560) && (
                            <Text style={[s.episodesBtnText, tvMode && s.tvEpisodesBtnText]}>الحلقات</Text>
                          )}
                        </Pressable>
                      )}
                      <View style={s.bottomDropAnchor}>
                        {showFitMenu && !tvMode && (
                          <View
                            style={[s.fitDropdown, isCrimsonPlayer && sC.dropdownCard, { [timelineEndEdge]: 0 }]}
                          >
                            {([
                              { fit: "contain", label: "مع الحواف", icon: "expand-outline" },
                              { fit: "cover",   label: "ملء الشاشة", icon: "scan-outline" },
                              { fit: "fill",    label: "تمديد كامل", icon: "resize-outline" },
                            ] as const).map(({ fit, label, icon }) => (
                              <Pressable
                                key={fit}
                                onPress={() => { setContentFit(fit); setShowFitMenu(false); schedHide(); }}
                                style={[s.dropItem, contentFit === fit && s.dropItemActive]}
                              >
                                <Ionicons name={icon} size={14} color={contentFit === fit ? "#fda4af" : "rgba(255,255,255,0.72)"} />
                                <Text style={[s.dropItemText, contentFit === fit && s.dropItemTextActive]}>{label}</Text>
                                {contentFit === fit && <Ionicons name="checkmark" size={13} color="#fda4af" />}
                              </Pressable>
                            ))}
                          </View>
                        )}
                        <Pressable
                          ref={tvFitBtnRef}
                          focusable={tvBgFocusable}
                          onFocus={tvMode ? markOtherTvControlFocused : undefined}
                          onLayout={tvMode ? syncTvProgressHandles : undefined}
                          onPress={() => { setShowFitMenu(v => !v); setShowSpeedMenu(false); fadeIn(); }}
                          nextFocusUp={tvMode ? tvProgressHandles.center : undefined}
                          nextFocusLeft={tvMode ? (tvNavHandles.episodes ?? tvNavHandles.mute) : undefined}
                          nextFocusRight={tvMode ? tvNavHandles.speed : undefined}
                          style={[s.bottomIconCircle, isCrimsonPlayer && sC.bottomIconCircle, tvMode && s.tvBottomIconCircle, (showFitMenu || contentFit !== "contain") && (isCrimsonPlayer ? sC.bottomPillBtnActive : s.bottomPillBtnActive)]}
                          hitSlop={10}
                          accessibilityRole="button"
                          accessibilityLabel="تمدد الشاشة"
                        >
                          <Ionicons
                            name={fitIconName}
                            size={tvMode ? 23 : 19}
                            color={showFitMenu || contentFit !== "contain" ? PLAYER_ACTIVE_ICON : "rgba(255,255,255,0.92)"}
                          />
                        </Pressable>
                      </View>

                      <View style={s.bottomDropAnchor}>
                        {showSpeedMenu && !tvMode && (
                          <View
                            style={[s.speedDropdown, isCrimsonPlayer && sC.dropdownCard, { [timelineEndEdge]: 0 }]}
                          >
                            {SPEEDS.map(sp => (
                              <Pressable
                                key={sp}
                                onPress={() => { changeSpeed(sp); setShowSpeedMenu(false); }}
                                style={[s.dropItem, speed === sp && s.dropItemActive]}
                              >
                                <Text style={[s.dropSpeedNum, speed === sp && s.dropItemTextActive]}>{sp}x</Text>
                                {speed === sp && <Ionicons name="checkmark" size={13} color="#fda4af" style={{ marginLeft: "auto" as any }} />}
                              </Pressable>
                            ))}
                          </View>
                        )}
                        <Pressable
                          ref={tvSpeedBtnRef}
                          focusable={tvBgFocusable}
                          onFocus={tvMode ? markOtherTvControlFocused : undefined}
                          onLayout={tvMode ? syncTvProgressHandles : undefined}
                          onPress={() => { setShowSpeedMenu(v => !v); setShowFitMenu(false); fadeIn(); }}
                          nextFocusUp={tvMode ? tvProgressHandles.center : undefined}
                          nextFocusLeft={tvMode ? tvNavHandles.fit : undefined}
                          style={[s.bottomIconCircle, isCrimsonPlayer && sC.bottomIconCircle, tvMode && s.tvBottomIconCircle, (showSpeedMenu || speed !== 1) && (isCrimsonPlayer ? sC.bottomSpeedBtnActive : s.bottomPillBtnActive)]}
                          hitSlop={10}
                          accessibilityRole="button"
                          accessibilityLabel="سرعة التشغيل"
                        >
                          <MaterialIcons
                            name="speed"
                            size={tvMode ? 24 : 20}
                            color={showSpeedMenu || speed !== 1 ? PLAYER_ACTIVE_ICON : "rgba(255,255,255,0.92)"}
                          />
                          {speed !== 1 && (
                            <View style={[s.speedMicroBadge, isCrimsonPlayer && sC.speedMicroBadge]}>
                              <Text style={[s.speedMicroBadgeText, isCrimsonPlayer && sC.speedMicroBadgeText]}>{speed}x</Text>
                            </View>
                          )}
                        </Pressable>
                      </View>
                    </View>
                  </View>
                </LinearGradient>
              </>
            );
          })()}
        </Animated.View>
      )}
      {tvMode && !showControls && !error && !isEnded && !isLocked && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إظهار التحكم"
          hasTVPreferredFocus={!inIntroRange && !inOutroRange}
          focusable={!inIntroRange && !inOutroRange}
          onPress={() => {
            if (skipRemoteActionRef.current) {
              skipRemoteActionRef.current();
              return;
            }
            fadeIn();
          }}
          style={s.tvRevealTarget}
        >
          {showTvRevealHint && (
            <Animated.View style={[s.tvRevealHint, { opacity: tvHintOpacity }]} pointerEvents="none">
              <View style={s.tvRevealKeycap}>
                <Text style={s.tvRevealKeycapText}>OK</Text>
              </View>
              <Text style={s.tvRevealText}>لإظهار الأدوات</Text>
            </Animated.View>
          )}
        </Pressable>
      )}


      <EpisodePanel
        visible={showEpisodePanel && !isLocked && !error}
        items={episodeItems}
        totalEpisodes={totalEps}
        currentEpisode={episode}
        currentItemId={currentEpisodeItemId}
        title={title}
        posterUrl={posterUrl}
        currentEpisodeTitle={episodeTitle}
        currentDurationSeconds={duration}
        tvMode={tvMode}
        onClose={() => {
          setShowEpisodePanel(false);
          if (tvMode) {
            suppressProgressAutoFocusUntilRef.current = Date.now() + 450;
            setTimeout(() => { try { (tvEpisodesBtnRef.current as any)?.focus?.(); } catch {} }, 90);
          } else {
            schedHide();
          }
        }}
        onSelect={(item) => {
          setShowEpisodePanel(false);
          aliveRef.current = false;
          if (onEpisodeItemSelect) onEpisodeItemSelect(item);
          else onEpisodeSelect?.(item.episode);
        }}
      />

      {/* ════════════════════════════════════════
          ANDROID TV MODALS: أبعاد الشاشة + سرعة التشغيل (تركيز D-pad مضمون بدون رجوع للمكان نفسه)
      ════════════════════════════════════════ */}
      {tvMode && showFitMenu && (
        <View style={s.tvModalBackdrop} pointerEvents="auto">
          <View
            testID="nova-tv-modal-root"
            collapsable={false}
            style={[s.tvModalCard, isCrimsonPlayer && sC.obsidianModalCard]}
          >
            <View style={s.tvModalHeader}>
              <Ionicons name="expand-outline" size={22} color="#fda4af" />
              <Text style={s.tvModalTitle}>أبعاد الشاشة</Text>
            </View>
            {([
              { fit: "contain", label: "مع الحواف", icon: "expand-outline" },
              { fit: "cover",   label: "ملء الشاشة", icon: "scan-outline" },
              { fit: "fill",    label: "تمديد كامل", icon: "resize-outline" },
            ] as const).map(({ fit, label, icon }, idx, arr) => {
              const selfHandle = tvFitHandles[idx];
              const upHandle = idx > 0 ? tvFitHandles[idx - 1] : selfHandle;
              const downHandle = idx < arr.length - 1 ? tvFitHandles[idx + 1] : selfHandle;
              return (
                <Pressable
                  key={fit}
                  ref={(el) => { tvFitOptionRefs.current[idx] = el; }}
                  onLayout={syncTvMenuHandles}
                  hasTVPreferredFocus={contentFit === fit}
                  focusable={true}
                  nextFocusUp={upHandle}
                  nextFocusDown={downHandle}
                  nextFocusLeft={selfHandle}
                  nextFocusRight={selfHandle}
                  testID={contentFit === fit ? "nova-tv-preferred-focus" : undefined}
                  onPress={() => {
                    suppressProgressAutoFocusUntilRef.current = Date.now() + 450;
                    setContentFit(fit);
                    setShowFitMenu(false);
                    setTimeout(() => { try { (tvFitBtnRef.current as any)?.focus?.(); } catch {} }, 90);
                  }}
                  style={({ focused }) => [
                    s.tvModalOption,
                    contentFit === fit && s.tvModalOptionActive,
                    focused && s.tvModalOptionFocused,
                  ]}
                >
                  <Ionicons name={icon} size={20} color={contentFit === fit ? "#ddd6fe" : "rgba(255,255,255,0.82)"} />
                  <Text style={[s.tvModalOptionText, contentFit === fit && s.tvModalOptionTextActive]}>{label}</Text>
                  {contentFit === fit && <Ionicons name="checkmark-circle" size={20} color="#a78bfa" />}
                </Pressable>
              );
            })}
          </View>
        </View>
      )}

      {tvMode && showSpeedMenu && (
        <View style={s.tvModalBackdrop} pointerEvents="auto">
          <View
            testID="nova-tv-modal-root"
            collapsable={false}
            style={[s.tvModalCard, isCrimsonPlayer && sC.obsidianModalCard]}
          >
            <View style={s.tvModalHeader}>
              <MaterialIcons name="speed" size={24} color="#fda4af" />
              <Text style={s.tvModalTitle}>سرعة التشغيل</Text>
            </View>
            {SPEEDS.map((sp, idx) => {
              const selfHandle = tvSpeedHandles[idx];
              const upHandle = idx > 0 ? tvSpeedHandles[idx - 1] : selfHandle;
              const downHandle = idx < SPEEDS.length - 1 ? tvSpeedHandles[idx + 1] : selfHandle;
              return (
                <Pressable
                  key={sp}
                  ref={(el) => { tvSpeedOptionRefs.current[idx] = el; }}
                  onLayout={syncTvMenuHandles}
                  hasTVPreferredFocus={speed === sp}
                  focusable={true}
                  nextFocusUp={upHandle}
                  nextFocusDown={downHandle}
                  nextFocusLeft={selfHandle}
                  nextFocusRight={selfHandle}
                  testID={speed === sp ? "nova-tv-preferred-focus" : undefined}
                  onPress={() => {
                    suppressProgressAutoFocusUntilRef.current = Date.now() + 450;
                    changeSpeed(sp);
                    setShowSpeedMenu(false);
                    setTimeout(() => { try { (tvSpeedBtnRef.current as any)?.focus?.(); } catch {} }, 90);
                  }}
                  style={({ focused }) => [
                    s.tvModalOption,
                    speed === sp && s.tvModalOptionActive,
                    focused && s.tvModalOptionFocused,
                  ]}
                >
                  <Text style={[s.tvModalOptionText, speed === sp && s.tvModalOptionTextActive]}>
                    {sp === 1 ? "1x (عادي)" : `${sp}x`}
                  </Text>
                  {speed === sp && <Ionicons name="checkmark-circle" size={20} color="#a78bfa" />}
                </Pressable>
              );
            })}
          </View>
        </View>
      )}

      {/* ════════════════════════════════════════
          SUBTITLE SETTINGS PANEL (Smooth controls & working buttons)
      ════════════════════════════════════════ */}
      {showSubPanel && !subtitlesDisabled && (
        <View style={[StyleSheet.absoluteFill, { zIndex: 70 }]} pointerEvents="box-none">
          <Pressable
            focusable={!tvMode}
            style={[StyleSheet.absoluteFill, s.subPanelBackdrop]}
            onPress={() => setShowSubPanel(false)}
            accessibilityLabel="إغلاق إعدادات الترجمة"
          />
          <Animated.View
            testID={tvMode ? "nova-tv-modal-root" : undefined}
            style={[
              s.subPanel,
              isCrimsonPlayer && sC.obsidianPanel,
              isPortrait ? s.subPanelPortrait : s.subPanelLandscape,
              { transform: [{ translateX: subPanelX }], zIndex: 75 },
            ]}
          >
            <View style={{ flex: 1 }}>
              {/* Header */}
              <View style={s.subPanelHeader}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <View style={s.subHeaderIconBadge}>
                    <Ionicons name="color-wand-outline" size={17} color="#fda4af" />
                  </View>
                  <Text style={s.subPanelTitle}>إعدادات الترجمة</Text>
                </View>
                <Pressable
                  hasTVPreferredFocus={tvMode}
                  style={s.subPanelClose}
                  onPress={() => setShowSubPanel(false)}
                  hitSlop={12}
                  accessibilityLabel="إغلاق"
                >
                  <Ionicons name="close" size={18} color="rgba(255,255,255,0.85)" />
                </Pressable>
              </View>
              <View style={s.subPanelDivider} />

              <ScrollView
        focusable={false}
                style={{ flex: 1 }}
                nestedScrollEnabled={true}
                showsVerticalScrollIndicator={true}
                bounces={true}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={[s.subPanelBody, { paddingBottom: 50 }]}
              >
                {/* ── المعاينة الحية الفورية ── */}
                <View style={s.subPreviewCard}>
                  <View style={s.subPreviewHeader}>
                    <Ionicons name="eye-outline" size={14} color="#a78bfa" />
                    <Text style={s.subPreviewHeaderTitle}>معاينة حية فورية للترجمة</Text>
                  </View>
                  <View style={s.subPreviewDisplay}>
                    <Text
                      style={[
                        s.subtitleText,
                        {
                          fontSize: Math.min(22, Math.max(13, subSettings.fontSize)),
                          lineHeight: Math.round(Math.min(22, Math.max(13, subSettings.fontSize)) * 1.38),
                          color: subSettings.color,
                          fontFamily: subSettings.fontFamily === "System"
                            ? "System"
                            : subSettings.extraBold ? "Cairo_900Black" : subSettings.bold ? "Cairo_700Bold" : "Cairo_400Regular",
                          fontWeight: subSettings.fontFamily === "System" ? (subSettings.extraBold ? "900" : subSettings.bold ? "700" : "400") : undefined,
                          backgroundColor: subSettings.bgOpacity > 0
                            ? `rgba(0,0,0,${subSettings.bgOpacity})`
                            : "transparent",
                          textShadowColor: subSettings.shadowLevel === "none" ? "transparent" : "rgba(0,0,0,0.95)",
                          textShadowRadius: subSettings.shadowLevel === "none" ? 0 : subSettings.shadowLevel === "light" ? 3 : 7,
                          textShadowOffset: { width: 0, height: 1.5 },
                        },
                      ]}
                    >
                      هذا نص تجريبي لمعاينة الترجمة
                    </Text>
                  </View>
                </View>

                {/* ── تشغيل / إيقاف الترجمة ── */}
                <View style={s.subRow}>
                  <View style={s.subRowLeft}>
                    <Ionicons name="logo-closed-captioning" size={18} color="#fda4af" />
                    <Text style={s.subRowLabel}>تفعيل الترجمة</Text>
                  </View>
                  <Pressable
                    style={[s.subToggle, subOn && s.subToggleOn]}
                    onPress={() => setSubOn(v => !v)}
                    hitSlop={8}
                    accessibilityRole="switch"
                    accessibilityState={{ checked: subOn }}
                  >
                    <View style={[s.subToggleThumb, subOn && s.subToggleThumbOn]} />
                  </Pressable>
                </View>

                {/* ── لغة الترجمة ── */}
                <Text style={s.subSectionLabel}>لغة الترجمة</Text>
                <View style={s.subChipRow}>
                  {(["ar", "en"] as const).map(lng => (
                    <Pressable
                      key={lng}
                      style={[s.subChip, subLang === lng && subOn && s.subChipActive]}
                      onPress={() => {
                        userSelectedSubLangRef.current = true;
                        setSubLang(lng);
                        setSubOn(true);
                      }}
                      hitSlop={6}
                    >
                      <Ionicons
                        name={lng === "ar" ? "language" : "globe-outline"}
                        size={14}
                        color={subLang === lng && subOn ? "#fda4af" : "rgba(255,255,255,0.5)"}
                      />
                      <Text style={[s.subChipText, subLang === lng && subOn && s.subChipTextActive]}>
                        {lng === "ar" ? "عربي (مترجم)" : "الإنجليزية (Original)"}
                      </Text>
                    </Pressable>
                  ))}
                </View>

                {/* ── تحميل ملف الترجمة وحده (SRT) ── */}
                {subtitleFileCandidatesFor(currentSrc).length > 0 && (
                  <Pressable
                    style={[s.subChip, { marginTop: 12, alignSelf: "flex-start" }]}
                    disabled={subFileDownloading}
                    onPress={async () => {
                      if (subFileDownloading) return;
                      setSubFileDownloading(true);
                      try {
                        await downloadSubtitleFilesWithFeedback({ source: currentSrc, title, episode });
                      } finally {
                        setSubFileDownloading(false);
                      }
                    }}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="تحميل ملف الترجمة"
                  >
                    {subFileDownloading ? (
                      <ActivityIndicator size="small" color="#fda4af" />
                    ) : (
                      <Ionicons name="download-outline" size={15} color="#fda4af" />
                    )}
                    <Text style={[s.subChipText, s.subChipTextActive]}>
                      {subFileDownloading ? "جارٍ تجهيز ملف الترجمة…" : "تحميل ملف الترجمة (SRT)"}
                    </Text>
                  </Pressable>
                )}
                {/* ── حجم الخط (مع أزرار دقيقة + / -) ── */}
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 14 }}>
                  <Text style={[s.subSectionLabel, { marginTop: 0 }]}>حجم الخط</Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Pressable
                      style={s.subStepBtn}
                      onPress={() => stepFontSize(-1)}
                      hitSlop={6}
                      accessibilityLabel="تصغير الخط"
                    >
                      <Ionicons name="remove" size={16} color="#fda4af" />
                    </Pressable>
                    <View style={s.subSizeNumBadge}>
                      <Text style={s.subSizeNumText}>{subSettings.fontSize}px</Text>
                    </View>
                    <Pressable
                      style={s.subStepBtn}
                      onPress={() => stepFontSize(1)}
                      hitSlop={6}
                      accessibilityLabel="تكبير الخط"
                    >
                      <Ionicons name="add" size={16} color="#fda4af" />
                    </Pressable>
                  </View>
                </View>

                <View style={s.subChipRow}>
                  {FONT_SIZES.map(({ sz, label, name }) => (
                    <Pressable
                      key={sz}
                      style={[s.subSizeChip, subSettings.fontSize === sz && s.subChipActive]}
                      onPress={() => updateSubSettings({ fontSize: sz })}
                      hitSlop={6}
                    >
                      <Text style={[s.subSizeLabel, { fontSize: Math.max(11, sz * 0.7) }, subSettings.fontSize === sz && s.subChipTextActive]}>
                        {label}
                      </Text>
                      <Text style={s.subSizeNameText}>{name}</Text>
                    </Pressable>
                  ))}
                </View>

                {/* ── نوع الخط ── */}
                <Text style={s.subSectionLabel}>نوع الخط</Text>
                <View style={s.subChipRow}>
                  {([
                    { id: "Cairo" as const, label: "خط كايرو الأصيل" },
                    { id: "System" as const, label: "خط النظام" },
                  ]).map(({ id, label }) => (
                    <Pressable
                      key={id}
                      style={[s.subChip, (subSettings.fontFamily || "Cairo") === id && s.subChipActive]}
                      onPress={() => updateSubSettings({ fontFamily: id })}
                      hitSlop={6}
                    >
                      <Text style={[s.subChipText, (subSettings.fontFamily || "Cairo") === id && s.subChipTextActive]}>
                        {label}
                      </Text>
                    </Pressable>
                  ))}
                </View>

                {/* ── لون الترجمة ── */}
                <Text style={s.subSectionLabel}>لون النص</Text>
                <View style={s.subColorRow}>
                  {SUB_COLORS.map(({ v, label }) => (
                    <Pressable
                      key={v}
                      style={[s.subColorDot, { backgroundColor: v }, subSettings.color === v && s.subColorDotActive]}
                      onPress={() => updateSubSettings({ color: v })}
                      hitSlop={8}
                      accessibilityLabel={label}
                    >
                      {subSettings.color === v && (
                        <Ionicons name="checkmark" size={15} color={v === "#ffffff" ? "#000" : "#000"} />
                      )}
                    </Pressable>
                  ))}
                </View>

                {/* ── خلفية النص ── */}
                <Text style={s.subSectionLabel}>خلفية النص (التباين)</Text>
                <View style={s.subChipRow}>
                  {([
                    { v: 0, l: "بدون (0%)" },
                    { v: 0.35, l: "خفيفة (35%)" },
                    { v: 0.65, l: "متوازنة (65%)" },
                    { v: 0.85, l: "داكنة (85%)" },
                    { v: 1.0, l: "سوداء (100%)" },
                  ]).map(({ v, l }) => (
                    <Pressable
                      key={v}
                      style={[s.subChip, Math.abs(subSettings.bgOpacity - v) < 0.05 && s.subChipActive]}
                      onPress={() => updateSubSettings({ bgOpacity: v })}
                      hitSlop={6}
                    >
                      <Text style={[s.subChipText, Math.abs(subSettings.bgOpacity - v) < 0.05 && s.subChipTextActive]}>
                        {l}
                      </Text>
                    </Pressable>
                  ))}
                </View>

                {/* ── سماكة الخط ── */}
                <Text style={s.subSectionLabel}>سماكة الخط</Text>
                <View style={s.subChipRow}>
                  {([
                    { bold: false, extraBold: false, label: "عادي" },
                    { bold: true, extraBold: false, label: "عريض (موصى به)" },
                    { bold: false, extraBold: true, label: "عريض جدًا (Bold+)" },
                  ]).map((item, idx) => {
                    const active = (item.extraBold && subSettings.extraBold) ||
                      (!item.extraBold && item.bold && subSettings.bold && !subSettings.extraBold) ||
                      (!item.bold && !item.extraBold && !subSettings.bold && !subSettings.extraBold);
                    return (
                      <Pressable
                        key={idx}
                        style={[s.subChip, active && s.subChipActive]}
                        onPress={() => updateSubSettings({ bold: item.bold, extraBold: item.extraBold })}
                        hitSlop={6}
                      >
                        <Text style={[s.subChipText, active && s.subChipTextActive]}>
                          {item.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {/* ── ظل النص والتحديد ── */}
                <Text style={s.subSectionLabel}>تحديد وظل النص</Text>
                <View style={s.subChipRow}>
                  {([
                    { id: "none" as const, l: "بدون ظل" },
                    { id: "light" as const, l: "ظل خفيف" },
                    { id: "heavy" as const, l: "بارز ومحدد" },
                  ]).map(({ id, l }) => (
                    <Pressable
                      key={id}
                      style={[s.subChip, (subSettings.shadowLevel || "heavy") === id && s.subChipActive]}
                      onPress={() => updateSubSettings({ shadowLevel: id })}
                      hitSlop={6}
                    >
                      <Text style={[s.subChipText, (subSettings.shadowLevel || "heavy") === id && s.subChipTextActive]}>
                        {l}
                      </Text>
                    </Pressable>
                  ))}
                </View>

                {/* ── الموضع والتحريك الرأسي ── */}
                <Text style={s.subSectionLabel}>موضع الترجمة</Text>
                <View style={s.subChipRow}>
                  {SUB_POSITIONS.map(({ v, label, icon }) => (
                    <Pressable
                      key={v}
                      style={[s.subChip, subSettings.position === v && s.subChipActive]}
                      onPress={() => updateSubSettings({ position: v })}
                      hitSlop={6}
                    >
                      <Text style={s.subPosIcon}>{icon}</Text>
                      <Text style={[s.subChipText, subSettings.position === v && s.subChipTextActive]}>{label}</Text>
                    </Pressable>
                  ))}
                </View>

                {/* ── الضبط الدقيق لارتفاع الترجمة ── */}
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 12 }}>
                  <Text style={[s.subSectionLabel, { marginTop: 0 }]}>التحريك لأعلى وأسفل</Text>
                  <View style={s.subOffsetValuePill}>
                    <Text style={s.subOffsetValueText}>
                      {subSettings.verticalOffset === 0
                        ? "الافتراضي (0px)"
                        : `${subSettings.verticalOffset > 0 ? `+${subSettings.verticalOffset}` : subSettings.verticalOffset}px`}
                    </Text>
                  </View>
                </View>
                <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                  {([
                    { d: -20, l: "▲ رفع +20" },
                    { d: -5,  l: "▲ +5" },
                    { d: 0,   l: "إعادة ضبط" },
                    { d: 5,   l: "▼ خفض +5" },
                    { d: 20,  l: "▼ +20" },
                  ]).map(({ d, l }) => (
                    <Pressable
                      key={l}
                      style={[s.subStepPillBtn, d === 0 && s.subStepPillBtnReset]}
                      onPress={() => stepVerticalOffset(d)}
                      hitSlop={6}
                    >
                      <Text style={[s.subStepPillText, d === 0 && { color: "#fca5a5" }]}>{l}</Text>
                    </Pressable>
                  ))}
                </View>

                {/* ── مزامنة التوقيت ── */}
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 14 }}>
                  <Text style={[s.subSectionLabel, { marginTop: 0 }]}>مزامنة توقيت الترجمة</Text>
                  <View style={[s.subOffsetValuePill, subOffset !== 0 && { backgroundColor: "rgba(251,191,36,0.18)", borderColor: "rgba(251,191,36,0.40)" }]}>
                    <Text style={[s.subOffsetValueText, subOffset !== 0 && { color: "#fde047" }]}>
                      {subOffset > 0 ? `+${subOffset.toFixed(1)}s` : `${subOffset.toFixed(1)}s`}
                    </Text>
                  </View>
                </View>
                <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                  {([
                    { d: -1.0, l: "−1.0s" },
                    { d: -0.5, l: "−0.5s" },
                    { d: -0.1, l: "−0.1s" },
                    { d: 0,    l: "تصفير (0.0s)" },
                    { d: 0.1,  l: "+0.1s" },
                    { d: 0.5,  l: "+0.5s" },
                    { d: 1.0,  l: "+1.0s" },
                  ]).map(({ d, l }) => (
                    <Pressable
                      key={l}
                      style={[
                        s.subStepPillBtn,
                        d === 0 && s.subStepPillBtnReset,
                      ]}
                      onPress={() => updateSubOffset(d)}
                      hitSlop={6}
                    >
                      <Text style={[s.subStepPillText, d === 0 && { color: "#fca5a5" }]}>{l}</Text>
                    </Pressable>
                  ))}
                </View>

                {/* ── إعادة ضبط كل شيء ── */}
                <Pressable
                  style={s.subResetAllBtn}
                  onPress={resetSubSettings}
                  hitSlop={8}
                >
                  <Ionicons name="refresh" size={16} color="#fca5a5" />
                  <Text style={s.subResetAllText}>إعادة ضبط كافة إعدادات الترجمة للافتراضي</Text>
                </Pressable>
              </ScrollView>
            </View>
          </Animated.View>
        </View>
      )}
      {/* ── أزرار تخطي المقدمة/النهاية بتصميم زجاجي حديث — فوق شريط التقدم بدون تداخل مع الترجمة ── */}
      {!error && !isEnded && !isLocked && (inIntroRange || inOutroRange) && (() => {
        const skipOverlayOpen = showEpisodePanel || showSubPanel || showSpeedMenu || showFitMenu;
        const skipTvFocusable = tvMode && !skipOverlayOpen;
        return (
        <View
          style={[
            s.skipBtnRowFloat,
            {
              bottom: showControls
                ? (tvMode ? 136 : isPortrait ? 108 : 96)
                : (tvMode ? 36 : isPortrait ? 30 : 22),
              [timelineEndEdge]: tvMode ? 36 : 16,
              flexDirection: (Platform.OS !== "web" && I18nManager.isRTL) ? "row-reverse" : "row",
            },
          ]}
          pointerEvents="box-none"
        >
          {inIntroRange && (
            <Pressable
              ref={skipBtnRef}
              testID={skipTvFocusable ? "nova-tv-preferred-focus" : undefined}
              hasTVPreferredFocus={skipTvFocusable}
              focusable={skipTvFocusable}
              skipControlsWake={true}
              nextFocusDown={tvMode ? tvProgressHandles.center : undefined}
              nextFocusUp={tvMode ? tvNavHandles.play : undefined}
              nextFocusLeft={tvMode ? (tvSkipHandles.outro ?? tvSkipHandles.intro) : undefined}
              nextFocusRight={tvMode ? (tvSkipHandles.outro ?? tvSkipHandles.intro) : undefined}
              onLayout={tvMode ? syncTvProgressHandles : undefined}
              onFocus={() => {
                skipBtnFocusedRef.current = true;
                skipFocusedSegmentRef.current = "intro";
                skipUserNavRef.current = false;
                progressFocusedRef.current = false;
                activeTvProgressSlotRef.current = null;
                const tag = findNodeHandle(skipBtnRef.current);
                if (tag != null) lastNativeFocusTagRef.current = tag;
              }}
              onBlur={() => {
                if (skipFocusedSegmentRef.current === "intro") {
                  skipBtnFocusedRef.current = false;
                  skipFocusedSegmentRef.current = null;
                }
              }}
              onPress={doSkipIntro}
              style={({ focused }) => [
                s.skipPillIntro,
                isCrimsonPlayer && sC.skipPillIntro,
                tvMode && s.tvSkipPill,
                tvMode &&
                  focused && {
                    ...(isNativeTvRingActive() ? null : { borderColor: "#fbbf24", borderWidth: 2.5 }),
                    backgroundColor: "rgba(38, 28, 12, 0.94)",
                    transform: [{ scale: 1.05 }],
                  },
              ]}
              hitSlop={10}
              pointerEvents="auto"
              accessibilityRole="button"
              accessibilityLabel="تخطي المقدمة"
            >
              <View style={[s.skipPillIconBadge, s.skipPillIntroBadge]}>
                <Ionicons name="play-forward" size={tvMode ? 17 : 12} color="#fde68a" />
              </View>
              <Text style={[s.skipPillIntroText, tvMode && s.tvSkipPillText]}>تخطي المقدمة</Text>
              <Ionicons name="chevron-forward" size={tvMode ? 17 : 13} color="rgba(253,230,138,0.82)" />
            </Pressable>
          )}
          {inOutroRange && (
            <Pressable
              ref={skipOutroBtnRef}
              testID={skipTvFocusable && !inIntroRange ? "nova-tv-preferred-focus" : undefined}
              hasTVPreferredFocus={skipTvFocusable && !inIntroRange}
              focusable={skipTvFocusable}
              skipControlsWake={true}
              nextFocusDown={tvMode ? tvProgressHandles.center : undefined}
              nextFocusUp={tvMode ? tvNavHandles.play : undefined}
              nextFocusLeft={tvMode ? (tvSkipHandles.intro ?? tvSkipHandles.outro) : undefined}
              nextFocusRight={tvMode ? (tvSkipHandles.intro ?? tvSkipHandles.outro) : undefined}
              onLayout={tvMode ? syncTvProgressHandles : undefined}
              onFocus={() => {
                skipBtnFocusedRef.current = true;
                skipFocusedSegmentRef.current = "outro";
                skipUserNavRef.current = false;
                progressFocusedRef.current = false;
                activeTvProgressSlotRef.current = null;
                const tag = findNodeHandle(skipOutroBtnRef.current);
                if (tag != null) lastNativeFocusTagRef.current = tag;
              }}
              onBlur={() => {
                if (skipFocusedSegmentRef.current === "outro") {
                  skipBtnFocusedRef.current = false;
                  skipFocusedSegmentRef.current = null;
                }
              }}
              onPress={doSkipOutro}
              style={({ focused }) => [
                s.skipPillOutro,
                isCrimsonPlayer && sC.skipPillOutro,
                tvMode && s.tvSkipPill,
                tvMode &&
                  focused && {
                    ...(isNativeTvRingActive() ? null : { borderColor: "#fda4af", borderWidth: 2.5 }),
                    backgroundColor: "rgba(36, 20, 68, 0.94)",
                    transform: [{ scale: 1.05 }],
                  },
              ]}
              hitSlop={10}
              pointerEvents="auto"
              accessibilityRole="button"
              accessibilityLabel="تخطي النهاية"
            >
              <View style={[s.skipPillIconBadge, s.skipPillOutroBadge]}>
                <Ionicons name="play-forward" size={tvMode ? 17 : 12} color="#ddd6fe" />
              </View>
              <Text style={[s.skipPillOutroText, tvMode && s.tvSkipPillText]}>تخطي النهاية</Text>
              <Ionicons name="chevron-forward" size={tvMode ? 17 : 13} color="rgba(221,214,254,0.82)" />
            </Pressable>
          )}
        </View>
        );
      })()}
      {/* Active Smart Sleep / Party Status Pill */}
      {!tvMode && (sleepEpisodesLeft > 0 || sleepRemaining > 0) && !sleepTriggeredCard && (
        <Pressable
          onPress={() => setShowSleepSheet(true)}
          style={s.smartSleepFloatingPill}
        >
          <Ionicons name="moon" size={12} color="#fda4af" />
          <Text style={s.sleepBadgeText}>
            {sleepEpisodesLeft > 0
              ? (sleepNextCountdown > 0
                ? `الحلقة التالية خلال ${sleepNextCountdown}ث · متبقي ${sleepEpisodesLeft}ح`
                : `نوم بعد ${sleepEpisodesLeft === 1 ? "نهاية الحلقة" : `${sleepEpisodesLeft} حلقات`}`)
              : `نوم خلال ${formatSleepMinutesLabel(sleepRemaining)}`}
          </Text>
        </Pressable>
      )}

      {/* Goodnight Sleep Triggered Overlay */}
      {!tvMode && sleepTriggeredCard && (
        <View style={s.sleepGoodnightOverlay}>
          <View style={s.sleepGoodnightCard}>
            <View style={s.sleepMoonCircle}>
              <Ionicons name="moon" size={32} color="#fda4af" />
            </View>
            <Text style={s.sleepGoodnightTitle}>انتهى مؤقت النوم الذكي</Text>
            <Text style={s.sleepGoodnightSub}>تم إيقاف التشغيل تلقائياً لراحتك — تصبح على خير!</Text>
            <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
              <Pressable
                onPress={() => {
                  setSleepTriggeredCard(false);
                  clearSmartSleepEpisodes();
                  setSleepEpisodesLeft(0);
                  onBack();
                }}
                style={s.endBackBtn}
              >
                <Text style={[s.endBtnLabel, { color: "rgba(255,255,255,0.8)" }]}>خروج</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setSleepTriggeredCard(false);
                  setIsEnded(false);
                  try { player.play(); } catch {}
                }}
                style={s.endNextBtn}
              >
                <Text style={s.endBtnLabel}>متابعة المشاهدة</Text>
              </Pressable>
            </View>
          </View>
        </View>
      )}

      {/* Smart Sleep Timer Sheet (Compact Landscape-Safe) */}
      {!tvMode && showSleepSheet && (
        <View style={s.sleepSheetBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setShowSleepSheet(false)} />
          <View style={s.sleepSheetCard}>
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 2 }}>
              <View style={{ flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: 6 }}>
                  <Ionicons name="moon" size={16} color="#fda4af" />
                  <Text style={s.sleepSheetTitle}>مؤقت النوم الذكي</Text>
                </View>
                <Pressable onPress={() => setShowSleepSheet(false)} style={{ padding: 4 }}>
                  <Ionicons name="close" size={17} color="rgba(255,255,255,0.75)" />
                </Pressable>
              </View>

              <Text style={s.sleepGroupLabel}>بعد عدد الحلقات</Text>
              <View style={s.sleepChipRow}>
                {([
                  { count: 1, label: "نهاية الحلقة" },
                  { count: 2, label: "حلقتين" },
                  { count: 3, label: "3 حلقات" },
                ]).map((opt) => {
                  const active = sleepEpisodesLeft === opt.count;
                  return (
                    <Pressable
                      key={opt.count}
                      onPress={() => {
                        setSleepTimer(0);
                        setSleepRemaining(0);
                        setSmartSleepEpisodes(opt.count, sleepSeriesKey);
                        setSleepEpisodesLeft(opt.count);
                        setShowSleepSheet(false);
                      }}
                      style={[s.sleepChip, active && s.sleepChipActive]}
                    >
                      <Text style={[s.sleepChipText, active && s.sleepChipTextActive]}>{opt.label}</Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={[s.sleepGroupLabel, { marginTop: 8 }]}>أو بعد مدة زمنية</Text>
              <View style={s.sleepChipRow}>
                {[15, 30, 45, 60].map((mins) => {
                  const active = sleepTimer === mins;
                  return (
                    <Pressable
                      key={mins}
                      onPress={() => {
                        clearSmartSleepEpisodes();
                        setSleepEpisodesLeft(0);
                        setSleepTimer(mins);
                        setShowSleepSheet(false);
                      }}
                      style={[s.sleepChip, active && s.sleepChipActive]}
                    >
                      <Text style={[s.sleepChipText, active && s.sleepChipTextActive]}>{mins} د</Text>
                    </Pressable>
                  );
                })}
              </View>

              {(sleepTimer > 0 || sleepEpisodesLeft > 0) && (
                <Pressable
                  onPress={() => {
                    clearSmartSleepEpisodes();
                    setSleepEpisodesLeft(0);
                    setSleepTimer(0);
                    setSleepRemaining(0);
                    setShowSleepSheet(false);
                  }}
                  style={s.sleepClearBtn}
                >
                  <Text style={s.sleepClearText}>إيقاف مؤقت النوم</Text>
                </Pressable>
              )}
            </ScrollView>
          </View>
        </View>
      )}

      {/* Floating Watch Party Reaction / Event Toast (Phone only, non-blocking) */}
      {!tvMode && !showPartyModal && party.session && party.floatingToast ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 58,
            left: 16,
            maxWidth: "68%",
            backgroundColor: "rgba(15, 23, 42, 0.86)",
            borderWidth: 1,
            borderColor: "rgba(244,63,94, 0.45)",
            borderRadius: 14,
            paddingHorizontal: 12,
            paddingVertical: 6,
            flexDirection: "row-reverse",
            alignItems: "center",
            gap: 6,
            zIndex: 40,
          }}
        >
          <Ionicons name="people" size={13} color="#C084FC" />
          <Text
            numberOfLines={1}
            style={{
              fontFamily: "Cairo_700Bold",
              fontSize: 12,
              color: "#FFFFFF",
              textAlign: "right",
              flexShrink: 1,
            }}
          >
            {party.floatingToast.sender
              ? `${party.floatingToast.sender}: ${party.floatingToast.text}`
              : party.floatingToast.text}
          </Text>
        </View>
      ) : null}

      {/* Watch Party Modal */}
      <PartyOverlayModal
        visible={!tvMode && showPartyModal}
        mode="anime"
        title={title || "أنمي"}
        session={party.session}
        busy={party.busy}
        error={party.error}
        onClose={() => setShowPartyModal(false)}
        onCreate={party.createRoom}
        onJoin={party.joinRoom}
        onSendChat={party.sendChat}
        onSyncNow={() => void party.pullGuestSyncNow()}
        onLeave={party.leaveRoom}
      />
      </View>
    </View>
  );
}

/* ─── Accordion Section Component ─── */
function AccordionSection({
  id, openId, setOpenId, icon, iconBg, iconBorder, title, badge, children,
}: {
  id: string;
  openId: string | null;
  setOpenId: (id: string | null) => void;
  icon: string;
  iconBg: string;
  iconBorder: string;
  title: string;
  badge?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const isOpen = openId === id;
  const rot = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.timing(rot, {
      toValue: isOpen ? 1 : 0,
      duration: 220,
      useNativeDriver: true,
    }).start();
  }, [isOpen]);

  const rotate = rot.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "180deg"] });

  return (
    <View style={s.accordSection}>
      <Pressable
        onPress={() => setOpenId(isOpen ? null : id)}
        style={s.accordHeader}
      >
        <View style={s.accordLeft}>
          <View style={[s.accordIcon, { backgroundColor: iconBg, borderColor: iconBorder }]}>
            <Text style={s.accordIconText}>{icon}</Text>
          </View>
          <Text style={s.accordTitle}>{title}</Text>
          {badge}
        </View>
        <Animated.View style={{ transform: [{ rotate }] }}>
          <Ionicons name="chevron-down" size={16} color="rgba(255,255,255,0.30)" />
        </Animated.View>
      </Pressable>
      {isOpen && (
        <View style={s.accordBody}>
          {children}
        </View>
      )}
    </View>
  );
}

/* ─── Styles ─── */
const s = StyleSheet.create({
  root:  { flex: 1, backgroundColor: "#000", position: "relative" },
  entryLoadingOverlay: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(3,3,8,0.44)" },
  entryLoadingText: { marginTop: 12, color: "rgba(255,255,255,0.78)", fontSize: 13, fontFamily: "System" },
  /* TextureView must be explicitly pinned to the viewport on every device
     class (phone, tablet, TV) after orientation changes; a percentage size
     can retain a pre-rotation box and expose a differently composited
     side region — worst on large tablet surfaces. */
  video: { ...StyleSheet.absoluteFillObject },
  tvVideo: { ...StyleSheet.absoluteFillObject },
  screenshotSavedBadge: {
    position: "absolute",
    top: 24,
    left: "50%",
    transform: [{ translateX: -58 }],
    minWidth: 116,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: "rgba(16, 40, 28, 0.94)",
    borderWidth: 1,
    borderColor: "rgba(134, 239, 172, 0.55)",
    zIndex: 60,
  },
  screenshotSavedText: {
    color: "#bbf7d0",
    fontSize: 13,
    fontFamily: "Cairo_700Bold",
  },

  downloadToastWrap: {
    position: "absolute",
    top: 24,
    left: 16,
    right: 16,
    alignItems: "center",
    zIndex: 62,
  },
  downloadToastBadge: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: "rgba(22, 16, 46, 0.94)",
    borderWidth: 1,
    borderColor: "rgba(253,164,175, 0.55)",
    shadowColor: "#000",
    shadowOpacity: 0.45,
    shadowRadius: 10,
    elevation: 10,
  },
  downloadToastBadgeDone: {
    backgroundColor: "rgba(16, 40, 28, 0.94)",
    borderColor: "rgba(134, 239, 172, 0.55)",
  },
  downloadToastText: {
    color: "#ede9fe",
    fontSize: 12.5,
    fontFamily: "Cairo_700Bold",
  },
  downloadToastTextDone: {
    color: "#bbf7d0",
  },

  /* Spinner — top area of screen */
  errorWrap:   { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", gap: 14, zIndex: 20, backgroundColor: "rgba(0,0,0,0.92)" },
  autoCycleClose: { position: "absolute", right: 16, width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.08)", borderWidth: 1, borderColor: "rgba(255,255,255,0.16)", zIndex: 30 },
  errorIconBox: { width: 68, height: 68, borderRadius: 18, backgroundColor: "rgba(239,68,68,0.10)", borderWidth: 1, borderColor: "rgba(239,68,68,0.25)", alignItems: "center", justifyContent: "center" },
  errorTitle:  { color: "rgba(255,255,255,0.85)", fontSize: 15, fontFamily: "Cairo_700Bold" },
  errorBtn:    { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "rgba(239,68,68,0.15)", borderRadius: 20, paddingHorizontal: 22, paddingVertical: 11, borderWidth: 1, borderColor: "rgba(239,68,68,0.35)" },
  errorBtnText: { color: "#ef4444", fontFamily: "Cairo_600SemiBold", fontSize: 14 },
  errorBtnBack: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "rgba(255,255,255,0.08)", borderRadius: 20, paddingHorizontal: 22, paddingVertical: 11, borderWidth: 1, borderColor: "rgba(255,255,255,0.14)" },
  errorBtnBackText: { color: "rgba(255,255,255,0.6)", fontFamily: "Cairo_600SemiBold", fontSize: 13 },

  /* Subtitle */
  subtitleWrap: { position: "absolute", left: 16, right: 16, alignItems: "stretch", zIndex: 14, elevation: 14 },
  subMoveRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8 },
  subMoveButton: { minWidth: 58, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, backgroundColor: "rgba(244,63,94,0.14)", borderWidth: 1, borderColor: "rgba(244,63,94,0.28)", alignItems: "center", justifyContent: "center" },
  subMoveLabel: { fontSize: 11, color: "#fda4af", fontFamily: "Cairo_700Bold" },
  subMoveValue: { flex: 1, alignItems: "center" },
  subMoveValueText: { fontSize: 12, color: "#fff", fontFamily: "Cairo_700Bold" },
  subMoveHint: { fontSize: 9, color: "rgba(255,255,255,0.42)", fontFamily: "Cairo_400Regular", marginTop: 2, textAlign: "center" },
  subtitleText: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 10,
    textAlign: "center",
    lineHeight: 26,
    alignSelf: "center",
    maxWidth: "100%",
    textShadowColor: "rgba(0,0,0,0.92)",
    textShadowRadius: 4,
    textShadowOffset: { width: 1, height: 1 },
  },

  /* Ripples */
  rippleLeft:   { position: "absolute", left: 0, top: "10%", width: "45%", height: "80%", alignItems: "center", justifyContent: "center", zIndex: 25 },
  rippleRight:  { position: "absolute", right: 0, top: "10%", width: "45%", height: "80%", alignItems: "center", justifyContent: "center", zIndex: 25 },
  rippleCircleL: { position: "absolute", width: 140, height: 140, borderRadius: 70, backgroundColor: "rgba(251,146,60,0.28)" },
  rippleCircleR: { position: "absolute", width: 140, height: 140, borderRadius: 70, backgroundColor: "rgba(244,63,94,0.28)" },
  rippleLabel:  { alignItems: "center", gap: 4, zIndex: 2 },
  rippleSecs:   { fontSize: 14, fontWeight: "900", fontFamily: "Cairo_700Bold" },

  /* Gesture feedback — centered vertically */
  feedbackRight: { position: "absolute", right: 18, top: "45%", alignItems: "center", gap: 10, zIndex: 30, transform: [{ translateY: -60 }] },
  feedbackLeft:  { position: "absolute", left: 18,  top: "45%", alignItems: "center", gap: 10, zIndex: 30, transform: [{ translateY: -60 }] },
  feedbackCenter:{ position: "absolute", left: "20%", right: "20%", top: "40%", alignItems: "center", zIndex: 30 },
  feedbackBarWrap: { width: 4, height: 110, backgroundColor: "rgba(255,255,255,0.15)", borderRadius: 2, overflow: "hidden", justifyContent: "flex-end" },
  feedbackBarFill: { width: "100%", backgroundColor: "rgba(255,255,255,0.85)", borderRadius: 2 },
  feedbackBarFillY: { width: "100%", backgroundColor: "rgba(253,224,71,0.90)", borderRadius: 2 },
  feedbackPill: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: "rgba(0,0,0,0.65)", borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1, borderColor: "rgba(255,255,255,0.12)" },
  feedbackPillText: { color: "rgba(255,255,255,0.85)", fontSize: 11, fontFamily: "Cairo_700Bold" },
  seekFeedbackBox: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "rgba(0,0,0,0.70)", borderRadius: 18, paddingHorizontal: 18, paddingVertical: 12, borderWidth: 1, borderColor: "rgba(255,255,255,0.10)" },
  seekFeedbackTime: { color: "#fff", fontSize: 20, fontWeight: "900", fontFamily: "Cairo_700Bold" },
  seekFeedbackDelta: { color: "rgba(255,255,255,0.40)", fontSize: 12, fontFamily: "Cairo_400Regular" },

  /* Long press badge */
  longPressBadge: { position: "absolute", top: 14, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: "rgba(0,0,0,0.68)", borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1, borderColor: "rgba(251,191,36,0.30)", zIndex: 30 },
  longPressBadgeText: { color: "rgba(253,224,71,0.92)", fontSize: 10.5, fontFamily: "Cairo_700Bold", lineHeight: 15 },

  /* Skip buttons */
  skipBtn: { position: "absolute", right: 14, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 14, borderWidth: 1.5, zIndex: 20 },
  skipOutroBtn: { position: "absolute", right: 14, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 14, borderWidth: 1.5, zIndex: 20 },
  skipBtnText: { fontSize: 13, fontFamily: "Cairo_700Bold" },

  /* Skip notification */

  /* Lock — smooth frosted Slide-to-Unlock capsule */
  unlockFloatWrap: {
    position: "absolute", left: 0, right: 0, alignItems: "center", justifyContent: "center",
    zIndex: 42,
  },
  unlockSliderTrack: {
    borderRadius: 28,
    backgroundColor: "rgba(10, 9, 24, 0.88)",
    borderWidth: 1.5, borderColor: "rgba(253,164,175,0.45)",
    position: "relative",
    overflow: "hidden",
    shadowColor: "#000", shadowOpacity: 0.68, shadowRadius: 18, elevation: 16,
  },
  unlockSliderHintWrap: {
    position: "absolute", top: 0, bottom: 0,
    alignItems: "center", justifyContent: "center", gap: 4,
  },
  unlockSliderHintText: {
    color: "rgba(237,233,254,0.88)", fontSize: 13, fontFamily: "Cairo_700Bold",
  },
  unlockSliderThumb: {
    backgroundColor: "#f43f5e",
    borderWidth: 1.5, borderColor: "rgba(233,213,255,0.65)",
    alignItems: "center", justifyContent: "center",
    shadowColor: "#f43f5e", shadowOpacity: 0.75, shadowRadius: 12, elevation: 10,
  },
  /* Android TV top-level modal for Fit & Speed menus */
  tvModalBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(4, 3, 12, 0.68)",
    alignItems: "center", justifyContent: "center",
    zIndex: 72,
  },
  tvModalCard: {
    width: 340,
    backgroundColor: "rgba(14, 10, 32, 0.97)",
    borderRadius: 22,
    borderWidth: 1.5, borderColor: "rgba(253,164,175,0.42)",
    paddingVertical: 16, paddingHorizontal: 16, gap: 8,
    shadowColor: "#000", shadowOpacity: 0.8, shadowRadius: 24, elevation: 28,
  },
  tvModalHeader: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10,
    paddingBottom: 10, marginBottom: 4,
    borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.10)",
  },
  tvModalTitle: { color: "#fff", fontSize: 19, fontFamily: "Cairo_700Bold" },
  tvModalOption: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12,
    paddingVertical: 13, paddingHorizontal: 16, borderRadius: 14,
    backgroundColor: "rgba(255,255,255,0.05)",
    borderWidth: 2, borderColor: "transparent",
  },
  tvModalOptionActive: {
    backgroundColor: "rgba(244,63,94,0.22)",
    borderColor: "rgba(253,164,175,0.45)",
  },
  tvModalOptionFocused: {
    backgroundColor: "rgba(244,63,94,0.36)",
    borderColor: "#fda4af",
    transform: [{ scale: 1.02 }],
  },
  tvModalOptionText: { color: "rgba(255,255,255,0.86)", fontSize: 17, fontFamily: "Cairo_700Bold", flex: 1 },
  tvModalOptionTextActive: { color: "#fff" },
  tvUnlockTarget: {
    position: "absolute", left: "30%", right: "30%", top: "40%",
    paddingVertical: 20, paddingHorizontal: 24,
    alignItems: "center", justifyContent: "center", gap: 10,
    backgroundColor: "rgba(10, 9, 24, 0.90)", borderRadius: 22,
    borderWidth: 2, borderColor: "rgba(253,164,175,0.58)", zIndex: 42,
    shadowColor: "#f43f5e", shadowOpacity: 0.45, shadowRadius: 20, elevation: 16,
  },
  unlockIconCircle: {
    width: 52, height: 52, borderRadius: 26,
    backgroundColor: "rgba(244,63,94,0.24)", borderWidth: 1.5, borderColor: "rgba(196,181,253,0.45)",
    alignItems: "center", justifyContent: "center",
  },
  tvUnlockText: { color: "#f5f3ff", fontSize: 17, fontFamily: "Cairo_700Bold", textAlign: "center" },

  /* End card */
  endCard: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0,0,0,0.88)", alignItems: "center", justifyContent: "center", gap: 14, zIndex: 35 },
  endIconCircle: { width: 72, height: 72, borderRadius: 36, backgroundColor: "rgba(244,63,94,0.16)", borderWidth: 1, borderColor: "rgba(253,164,175,0.35)", alignItems: "center", justifyContent: "center" },
  endSubLabel: { color: "rgba(255,255,255,0.45)", fontSize: 12, fontFamily: "Cairo_400Regular" },
  endTitle: { color: "#fff", fontSize: 18, fontFamily: "Cairo_700Bold", textAlign: "center", paddingHorizontal: 24 },
  endEpText: { color: "rgba(255,255,255,0.55)", fontSize: 13, fontFamily: "Cairo_400Regular" },
  endBtnRow: { flexDirection: "row", gap: 12, marginTop: 6, flexWrap: "wrap", justifyContent: "center" },
  endBackBtn:   { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 18, backgroundColor: "rgba(255,255,255,0.07)", borderWidth: 1, borderColor: "rgba(255,255,255,0.14)" },
  endReplayBtn: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 18, backgroundColor: "rgba(255,255,255,0.12)", borderWidth: 1, borderColor: "rgba(255,255,255,0.22)" },
  endNextBtn:   { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 18, backgroundColor: "rgba(244,63,94,0.90)", borderWidth: 1, borderColor: "rgba(253,164,175,0.55)" },
  endBtnLabel: { color: "#fff", fontSize: 13, fontFamily: "Cairo_700Bold" },
  autoPlayBar: { width: 220, height: 28, borderRadius: 14, backgroundColor: "rgba(255,255,255,0.10)", overflow: "hidden", justifyContent: "center", borderWidth: 1, borderColor: "rgba(253,164,175,0.30)" },
  autoPlayBarFill: { position: "absolute", left: 0, top: 0, bottom: 0, backgroundColor: "rgba(244,63,94,0.60)", borderRadius: 14 },
  autoPlayBarText: { color: "#fda4af", fontSize: 11, fontFamily: "Cairo_700Bold", textAlign: "center", zIndex: 1 },
  autoPlayCancelBtn: { paddingHorizontal: 16, paddingVertical: 6, borderRadius: 12, backgroundColor: "rgba(255,255,255,0.08)" },
  autoPlayCancelText: { color: "rgba(255,255,255,0.50)", fontSize: 12, fontFamily: "Cairo_400Regular" },

  /* Gesture halves */
  halfLeft:  { position: "absolute", left: 0, top: 0, width: "50%", height: "100%" },
  halfRight: { position: "absolute", right: 0, top: 0, width: "50%", height: "100%" },

  /* ── Skip intro/outro pill buttons ── */
  /* skipBtnRowFloat: overlay مستقل يظهر دائماً بغض النظر عن رؤية الـ controls
     bottom: 135 — يضمن ظهور الزر فوق قسم التحكم السفلي (~130px) بأمان */
  skipBtnRowFloat: {
    position: "absolute", bottom: 112,
    flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 8,
    zIndex: 22,
  },
  skipBtnRow: { flexDirection: "row", justifyContent: "flex-start", gap: 8, marginBottom: 4, paddingStart: 2 },
  skipPillIntro: {
    flexDirection: "row", alignItems: "center", gap: 7,
    backgroundColor: "rgba(12, 11, 22, 0.88)",
    borderRadius: 999,
    borderWidth: 1.5, borderColor: "rgba(251,191,36,0.58)",
    paddingHorizontal: 12, paddingVertical: 6,
    shadowColor: "#000", shadowOpacity: 0.55, shadowRadius: 12, elevation: 10,
  },
  skipPillIntroText: { color: "#fef3c7", fontSize: 12.5, fontFamily: "Cairo_700Bold" },
  skipPillOutro: {
    flexDirection: "row", alignItems: "center", gap: 7,
    backgroundColor: "rgba(14, 11, 28, 0.88)",
    borderRadius: 999,
    borderWidth: 1.5, borderColor: "rgba(253,164,175,0.65)",
    paddingHorizontal: 12, paddingVertical: 6,
    shadowColor: "#f43f5e", shadowOpacity: 0.45, shadowRadius: 12, elevation: 10,
  },
  skipPillOutroText: { color: "#f5f3ff", fontSize: 12.5, fontFamily: "Cairo_700Bold" },
  skipPillIconBadge: {
    width: 22, height: 22, borderRadius: 11,
    alignItems: "center", justifyContent: "center",
  },
  skipPillIntroBadge: { backgroundColor: "rgba(251,191,36,0.20)" },
  skipPillOutroBadge: { backgroundColor: "rgba(244,63,94,0.28)" },
  tvSkipPill: {
    minHeight: 58,
    paddingHorizontal: 22,
    paddingVertical: 14,
    borderRadius: 16,
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.75)",
  },
  tvSkipPillText: { fontSize: 18, lineHeight: 27 },

  /* ── CC button in top bar ── */
  topCCBtn: { minWidth: 38 },
  /* Keep CC in the same square action rail as screenshot, rotate and close.
     The old TV-only label made this one button much wider than its neighbours. */
  tvCCBtn: {
    width: 64, height: 64, minWidth: 64, minHeight: 64,
    paddingHorizontal: 0, paddingVertical: 0, borderRadius: 20, gap: 0,
  },
  topCCBtnActive: { backgroundColor: "rgba(244,63,94,0.28)", borderColor: "rgba(253,164,175,0.55)" },
  topCCText: { color: "rgba(255,255,255,0.80)", fontSize: 11, fontFamily: "Cairo_700Bold", letterSpacing: 0.5 },
  topCCTextActive: { color: "#fda4af" },

  /* ── Subtitle side panel (slides in from right like main options menu) ── */
  subPanelBackdrop: {
    backgroundColor: "rgba(0,0,0,0.45)",
    zIndex: 50,
    justifyContent: "flex-end",
    alignItems: "flex-end",
  },
  subPanel: {
    position: "absolute", top: 0, bottom: 0, right: 0,
    backgroundColor: "rgba(8,6,22,0.98)",
    borderLeftWidth: 1, borderLeftColor: "rgba(244,63,94,0.30)",
    shadowColor: "#000", shadowOpacity: 0.85, shadowRadius: 28, elevation: 35,
    zIndex: 75,
  },
  subHeaderIconBadge: {
    width: 32, height: 32, borderRadius: 10,
    backgroundColor: "rgba(244,63,94,0.20)",
    borderWidth: 1, borderColor: "rgba(244,63,94,0.40)",
    alignItems: "center", justifyContent: "center",
  },
  subPreviewCard: {
    backgroundColor: "rgba(255,255,255,0.035)",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(244,63,94,0.28)",
    padding: 10,
    marginBottom: 10,
  },
  subPreviewHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 6,
  },
  subPreviewHeaderTitle: {
    color: "#fda4af",
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
  },
  subPreviewDisplay: {
    width: "100%",
    minHeight: 48,
    borderRadius: 8,
    backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  subStepBtn: {
    width: 32, height: 32, borderRadius: 10,
    backgroundColor: "rgba(255,255,255,0.08)",
    borderWidth: 1, borderColor: "rgba(255,255,255,0.15)",
    alignItems: "center", justifyContent: "center",
  },
  subSizeNumBadge: {
    paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8,
    backgroundColor: "rgba(244,63,94,0.18)",
    borderWidth: 1, borderColor: "rgba(244,63,94,0.35)",
    minWidth: 46, alignItems: "center",
  },
  subSizeNumText: {
    color: "#fff", fontSize: 12, fontFamily: "Cairo_700Bold",
  },
  subOffsetValuePill: {
    paddingHorizontal: 10, paddingVertical: 3, borderRadius: 8,
    backgroundColor: "rgba(244,63,94,0.16)",
    borderWidth: 1, borderColor: "rgba(244,63,94,0.30)",
  },
  subOffsetValueText: {
    color: "#fda4af", fontSize: 11, fontFamily: "Cairo_700Bold",
  },
  subStepPillBtn: {
    paddingHorizontal: 10, paddingVertical: 7, borderRadius: 9,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderWidth: 1, borderColor: "rgba(255,255,255,0.12)",
    alignItems: "center", justifyContent: "center",
  },
  subStepPillBtnReset: {
    backgroundColor: "rgba(239,68,68,0.12)",
    borderColor: "rgba(239,68,68,0.28)",
  },
  subStepPillText: {
    color: "rgba(255,255,255,0.78)", fontSize: 11, fontFamily: "Cairo_700Bold",
  },
  subResetAllBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: "rgba(239,68,68,0.10)",
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.25)",
    marginTop: 18,
  },
  subResetAllText: {
    color: "#fca5a5", fontSize: 12, fontFamily: "Cairo_700Bold",
  },
  subPanelPortrait:  { width: "82%" },
  subPanelLandscape: { width: "40%" },

  subPanelHeader: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: 20, paddingTop: 22, paddingBottom: 14,
  },
  subPanelTitle: { color: "#fff", fontSize: 18, fontFamily: "Cairo_700Bold" },
  subPanelClose: {
    width: 34, height: 34, borderRadius: 17,
    backgroundColor: "rgba(255,255,255,0.08)", borderWidth: 1, borderColor: "rgba(255,255,255,0.12)",
    alignItems: "center", justifyContent: "center",
  },
  subPanelDivider: { height: 1, backgroundColor: "rgba(255,255,255,0.08)", marginHorizontal: 16, marginBottom: 10 },

  subEmptyWrap: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14 },
  subEmptyIcon: {
    width: 80, height: 80, borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.06)", borderWidth: 1.5, borderColor: "rgba(255,255,255,0.12)",
    alignItems: "center", justifyContent: "center",
  },
  subEmptyCCText: { color: "rgba(255,255,255,0.35)", fontSize: 22, fontFamily: "Cairo_700Bold", letterSpacing: 2 },
  subEmptyText: { color: "rgba(255,255,255,0.35)", fontSize: 14, fontFamily: "Cairo_400Regular" },

  whisperBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7,
    backgroundColor: "rgba(244,63,94,0.18)", borderRadius: 12,
    borderWidth: 1, borderColor: "rgba(244,63,94,0.35)",
    paddingHorizontal: 16, paddingVertical: 9, marginTop: 10,
  },
  whisperBtnLoading: { borderColor: "rgba(244,63,94,0.20)", backgroundColor: "rgba(244,63,94,0.10)" },
  whisperBtnText: { color: "#fda4af", fontSize: 13, fontFamily: "Cairo_700Bold" },

  subPanelBody: { paddingHorizontal: 16, paddingTop: 6, gap: 4 },

  subSectionLabel: { color: "rgba(255,255,255,0.40)", fontSize: 11, fontFamily: "Cairo_700Bold", letterSpacing: 0.8, marginTop: 12, marginBottom: 4, textTransform: "uppercase" },
  tvSubSectionLabel: { fontSize: 19, marginTop: 20, marginBottom: 10 },

  /* Toggle row */
  subRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 6 },
  subRowLeft: { flexDirection: "row", alignItems: "center", gap: 10 },
  subRowLabel: { color: "rgba(255,255,255,0.75)", fontSize: 14, fontFamily: "Cairo_600SemiBold" },
  subToggle: {
    width: 46, height: 26, borderRadius: 13,
    backgroundColor: "rgba(255,255,255,0.12)", borderWidth: 1, borderColor: "rgba(255,255,255,0.15)",
    justifyContent: "center", paddingHorizontal: 2,
  },
  subToggleOn: { backgroundColor: "rgba(244,63,94,0.80)", borderColor: "rgba(253,164,175,0.60)" },
  subToggleThumb: { width: 20, height: 20, borderRadius: 10, backgroundColor: "rgba(255,255,255,0.50)" },
  subToggleThumbOn: { backgroundColor: "#fff", alignSelf: "flex-end" },

  /* Chip rows */
  subChipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  subChip: {
    flexDirection: "row", alignItems: "center", gap: 6,
    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.06)", borderWidth: 1, borderColor: "rgba(255,255,255,0.12)",
  },
  subChipActive: { backgroundColor: "rgba(244,63,94,0.22)", borderColor: "rgba(253,164,175,0.50)" },
  subChipText: { color: "rgba(255,255,255,0.65)", fontSize: 12, fontFamily: "Cairo_600SemiBold" },
  tvSubChip: { minWidth: 150, minHeight: 64, paddingHorizontal: 24, paddingVertical: 16, borderRadius: 14 },
  tvSubChipText: { fontSize: 22, fontFamily: "Cairo_800ExtraBold" },
  subChipTextActive: { color: "#fda4af" },
  subChipEmoji: { fontSize: 14 },
  subPosIcon: { fontSize: 12, color: "rgba(255,255,255,0.70)" },

  /* Font size chips */
  subSizeChip: {
    alignItems: "center", gap: 3,
    paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16,
    backgroundColor: "rgba(255,255,255,0.06)", borderWidth: 1, borderColor: "rgba(255,255,255,0.12)",
    minWidth: 52,
  },
  subSizeLabel: { fontFamily: "Cairo_700Bold", color: "rgba(255,255,255,0.80)" },
  subSizeNameText: { color: "rgba(255,255,255,0.45)", fontSize: 9, fontFamily: "Cairo_400Regular" },

  /* Color dots */
  subColorRow: { flexDirection: "row", gap: 10, flexWrap: "wrap" },
  subColorDot: {
    width: 32, height: 32, borderRadius: 16,
    borderWidth: 2, borderColor: "rgba(255,255,255,0.20)",
    alignItems: "center", justifyContent: "center",
    shadowColor: "#000", shadowOpacity: 0.3, shadowRadius: 4, elevation: 3,
  },
  subColorDotActive: { borderColor: "#fff", borderWidth: 2.5 },

  /* ── Top bar ── */
  topBar: {
    paddingHorizontal: 14, paddingBottom: 14,
    flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between",
  },
  tvTopBar: {
    minHeight: 110,
    paddingHorizontal: 38,
    paddingBottom: 18,
  },
  topLeftCol: {
    flexShrink: 1, maxWidth: "68%", alignItems: "flex-start", gap: 6,
  },
  topLeftColPortrait: {
    maxWidth: "64%",
  },
  tvTopLeftCol: {
    maxWidth: "68%", gap: 8,
  },
  topBackBtn: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: "rgba(10,10,22,0.56)", borderWidth: 1, borderColor: "rgba(255,255,255,0.24)",
    alignItems: "center", justifyContent: "center",
  },
  topLeftMetaWrap: {
    alignItems: "flex-start", gap: 1, paddingHorizontal: 2,
  },
  tvTopLeftMetaWrap: {
    gap: 3,
  },
  topEpisodeSub: {
    color: "rgba(255,255,255,0.82)", fontSize: 12.5, fontFamily: "Cairo_600SemiBold",
    textShadowColor: "rgba(0,0,0,0.85)", textShadowRadius: 4, textShadowOffset: { width: 0, height: 1 },
  },
  tvTopEpisodeSub: { fontSize: 16 },
  tvTopRightActions: { gap: 12 },
  /* معلومات الأنمي — واضحة ومقروءة بالعربية ومنسدلة لأسفل قليلاً */
  topInfoWrap: {
    flexShrink: 1, maxWidth: "68%", flexDirection: "column", gap: 4, marginRight: 4,
    alignItems: "flex-start",
    backgroundColor: "transparent",
    marginTop: 4,
    paddingHorizontal: 2, paddingVertical: 0,
    borderWidth: 0, borderColor: "transparent",
  },
  tvTopInfoWrap: {
    position: "absolute",
    /* RN mirrors left/right in RTL: right becomes the physical left side. */
    right: 20,
    top: 22,
    width: "36%",
    marginRight: 0,
    gap: 6,
    zIndex: 2,
  },
  topInfoTitle: {
    color: "#fff", fontSize: 16, fontFamily: "Cairo_700Bold", lineHeight: 22,
    textShadowColor: "rgba(0,0,0,0.85)", textShadowRadius: 5, textShadowOffset: { width: 0, height: 1 },
  },
  tvTopInfoTitle: { fontSize: 22 },
  topInfoRow: {
    flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "nowrap", marginTop: 2,
  },
  topEpBadge: {
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6,
    backgroundColor: "rgba(244,63,94,0.35)", borderWidth: 1, borderColor: "rgba(253,164,175,0.55)",
  },
  topEpText: {
    color: "rgba(221,214,254,0.95)", fontSize: 12, fontFamily: "Cairo_700Bold", letterSpacing: 0.1,
  },
  topQualityBadge: {
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6,
    backgroundColor: "rgba(251,191,36,0.22)", borderWidth: 1, borderColor: "rgba(251,191,36,0.45)",
  },
  topQualityText: {
    color: "rgba(253,224,71,0.95)", fontSize: 12, fontFamily: "Cairo_700Bold", letterSpacing: 0.1,
  },
  topEpTitle: {
    color: "rgba(255,255,255,0.85)", fontSize: 13, fontFamily: "Cairo_600SemiBold",
    maxWidth: 260, lineHeight: 18, marginTop: 2,
    textShadowColor: "rgba(0,0,0,0.80)", textShadowRadius: 4, textShadowOffset: { width: 0, height: 1 },
  },
  tvTopEpBadge: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10 },
  tvTopEpText: { fontSize: 16 },
  tvTopQualityBadge: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10 },
  tvTopQualityText: { fontSize: 15 },
  tvTopEpTitle: { maxWidth: 460, fontSize: 16 },
  autoSubBadge: {
    marginTop: 3, alignSelf: "flex-start",
    paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6,
    backgroundColor: "rgba(244,63,94,0.18)", borderWidth: 1, borderColor: "rgba(253,164,175,0.30)",
  },
  autoSubBadgeText: {
    color: "rgba(196,181,253,0.85)", fontSize: 9, fontFamily: "Cairo_600SemiBold",
  },
  topRightRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  tvTopRightRow: {
    position: "absolute",
    /* Use left in RTL so RN places the controls at the physical right,
       matching the phone player instead of mirroring them to the left. */
    left: 40,
    top: 22,
    gap: 10,
    zIndex: 4,
  },
  topIconBtn: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: "rgba(10,10,22,0.52)", borderWidth: 1, borderColor: "rgba(255,255,255,0.20)",
    alignItems: "center", justifyContent: "center",
  },
  topIconBtnActive: { backgroundColor: "rgba(244,63,94,0.30)", borderColor: "rgba(253,164,175,0.55)" },
  /* زر تدوير الشاشة — pill يجمع أيقونة */
  topRotateBtn: {
    flexDirection: "row", alignItems: "center", gap: 4,
    paddingHorizontal: 8, paddingVertical: 5, borderRadius: 15,
    backgroundColor: "rgba(255,255,255,0.10)", borderWidth: 1, borderColor: "rgba(255,255,255,0.18)",
  },
  topRotateBtnActive: {
    backgroundColor: "rgba(244,63,94,0.28)", borderColor: "rgba(253,164,175,0.55)",
  },
  topRotateLabel: {
    color: "rgba(255,255,255,0.80)", fontSize: 9, fontFamily: "Cairo_700Bold",
  },
  topRotateLabelActive: { color: "#fda4af" },
  topCloseBtn: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: "rgba(239,68,68,0.14)", borderWidth: 1.5, borderColor: "rgba(239,68,68,0.40)",
    alignItems: "center", justifyContent: "center",
  },
  tvTopActionBtn: {
    width: 60, height: 60, borderRadius: 18,
    paddingHorizontal: 0, paddingVertical: 0,
  },
  tvTopCloseBtn: {
    width: 64, height: 64, borderRadius: 20,
  },

  /* A focusable remote target remains after the chrome hides so OK can bring
     the same controls back without requiring a touch gesture. */
  tvRevealTarget: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBottom: 34,
    zIndex: 12,
  },
  tvRevealHint: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: "rgba(10,10,18,0.72)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
  },
  tvRevealKeycap: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: "rgba(244,63,94,0.28)",
    borderWidth: 1,
    borderColor: "rgba(196,181,253,0.48)",
  },
  tvRevealKeycapText: {
    color: "#ede9fe",
    fontSize: 11,
    fontFamily: "Cairo_700Bold",
    letterSpacing: 0.5,
  },
  tvRevealText: {
    color: "rgba(255,255,255,0.82)",
    fontSize: 13,
    fontFamily: "Cairo_600SemiBold",
  },

  /* ── Center overlay (مرفوع قليلاً للأعلى) ── */
  centerOverlay: { flex: 1, alignItems: "center", justifyContent: "center", paddingBottom: 44 },
  centerOverlayPortrait: { paddingBottom: 68 },
  tvCenterOverlay: { paddingTop: 0, paddingBottom: 64 },
  centerRowUnified: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 36 },
  centerRowPortrait: { gap: 24 },
  tvCenterRowUnified: { gap: 48 },
  centerLandscapeWrap: { alignItems: "center" },
  centerPortraitRow: { flexDirection: "row", alignItems: "center", gap: 28 },
  controlButtonSlot: { height: 72, justifyContent: "center", alignItems: "center" },
  controlButtonLabel: { position: "absolute", bottom: -2, color: "rgba(255,255,255,0.80)", fontSize: 11, fontFamily: "Cairo_700Bold", lineHeight: 13 },
  centerSeekBtn: {
    width: 56, height: 56, borderRadius: 28,
    backgroundColor: "rgba(8,10,22,0.62)", borderWidth: 1.5, borderColor: "rgba(255,255,255,0.28)",
    alignItems: "center", justifyContent: "center",
    shadowColor: "#000", shadowOpacity: 0.55, shadowRadius: 12, elevation: 10,
  },
  tvCenterSeekBtn: { width: 78, height: 78, borderRadius: 39 },
  centerSeekLabel: { color: "rgba(255,255,255,0.80)", fontSize: 11, fontFamily: "Cairo_700Bold", lineHeight: 13 },
  centerPlayBtn: {
    width: 72, height: 72, borderRadius: 36,
    backgroundColor: "rgba(12,10,28,0.68)",
    borderWidth: 2, borderColor: "rgba(196,181,253,0.72)",
    alignItems: "center", justifyContent: "center",
    shadowColor: "#f43f5e", shadowOpacity: 0.65, shadowRadius: 20, elevation: 14,
  },
  tvCenterPlayBtn: { width: 96, height: 96, borderRadius: 48 },

  /* ── Bottom section ── */
  bottomSection: { paddingHorizontal: 16, paddingTop: 14, gap: 6 },
  bottomSectionPortrait: { paddingHorizontal: 12, paddingTop: 10, gap: 6 },
  tvBottomSection: { paddingHorizontal: 38, paddingTop: 20, gap: 8 },
  seekRowCompact: { flexDirection: "row", alignItems: "center", gap: 10, width: "100%", paddingHorizontal: 2 },
  tvSeekRowCompact: { gap: 14 },
  progressWrapInline: { flex: 1, minWidth: 80, height: 34, marginHorizontal: 2 },

  /* ── Bottom controls row (icon-only circular buttons) ── */
  bottomCtrlRow: {
    width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    marginTop: 2, marginBottom: 2,
  },
  tvBottomCtrlRow: { marginTop: 6, marginBottom: 4 },
  bottomSideGroup: { flexDirection: "row", alignItems: "center", gap: 10 },
  bottomRightGroup: { flexDirection: "row", alignItems: "center", gap: 10 },
  bottomDropAnchor: { position: "relative" },
  bottomIconCircle: {
    width: 42, height: 42, borderRadius: 21,
    backgroundColor: "rgba(12,12,24,0.62)", borderWidth: 1, borderColor: "rgba(255,255,255,0.20)",
    alignItems: "center", justifyContent: "center",
    position: "relative",
  },
  bottomDownloadActive: {
    backgroundColor: "rgba(244,63,94,0.30)",
    borderColor: "rgba(196,181,253,0.65)",
  },
  bottomDownloadDone: {
    backgroundColor: "rgba(16,185,129,0.24)",
    borderColor: "rgba(110,231,183,0.62)",
  },
  bottomDownloadError: {
    backgroundColor: "rgba(239,68,68,0.24)",
    borderColor: "rgba(252,165,165,0.58)",
  },
  downloadPctText: {
    color: "#ede9fe",
    fontSize: 10.5,
    fontFamily: "Cairo_700Bold",
    includeFontPadding: false,
  },
  tvBottomIconCircle: {
    width: 54, height: 54, borderRadius: 18,
  },
  episodesBtn: {
    height: 42, minWidth: 42, borderRadius: 21,
    paddingHorizontal: 11,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    backgroundColor: "rgba(20,16,4,0.72)",
    borderWidth: 1, borderColor: "rgba(212,175,55,0.55)",
  },
  tvEpisodesBtn: { height: 54, minWidth: 54, borderRadius: 18, paddingHorizontal: 16 },
  episodesBtnActive: { backgroundColor: "rgba(212,175,55,0.24)", borderColor: "#f5c542" },
  episodesBtnText: { color: "#f5c542", fontSize: 12, fontFamily: "Cairo_800ExtraBold" },
  tvEpisodesBtnText: { fontSize: 16 },
  speedMicroBadge: {
    position: "absolute", top: -4, right: -4,
    backgroundColor: "#f43f5e", borderRadius: 8,
    paddingHorizontal: 4, paddingVertical: 1,
    borderWidth: 1, borderColor: "rgba(255,255,255,0.35)",
  },
  speedMicroBadgeText: { color: "#fff", fontSize: 8.5, fontFamily: "Cairo_700Bold", lineHeight: 11 },
  bottomPillBtn: {
    flexDirection: "row", alignItems: "center", gap: 6,
    paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999,
    backgroundColor: "rgba(12,12,24,0.58)", borderWidth: 1, borderColor: "rgba(255,255,255,0.18)",
  },
  tvBottomPillBtn: {
    paddingHorizontal: 18, paddingVertical: 11, borderRadius: 16, gap: 8,
  },
  bottomPillBtnActive: {
    backgroundColor: "rgba(244,63,94,0.28)", borderColor: "rgba(253,164,175,0.58)",
  },
  bottomPillText: {
    color: "rgba(255,255,255,0.92)", fontSize: 12, fontFamily: "Cairo_700Bold",
  },
  tvBottomPillText: { fontSize: 16 },
  bottomPillTextActive: { color: "#ddd6fe" },
  tvDropdown: { bottom: 60, minWidth: 170, paddingVertical: 8, borderRadius: 16 },
  tvDropItem: { paddingVertical: 12, paddingHorizontal: 16 },
  tvDropItemText: { fontSize: 16 },
  tvDropSpeedNum: { fontSize: 18 },
  bottomSide: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  bottomCenter: { flexDirection: "row", alignItems: "center", gap: 14 },
  tvBottomCenter: { gap: 24 },

  /* ── Seek buttons (in bottom row, landscape) ── */
  seekCtrlBtn: {
    width: 46, height: 46, borderRadius: 23,
    backgroundColor: "rgba(255,255,255,0.09)", borderWidth: 1, borderColor: "rgba(255,255,255,0.18)",
    alignItems: "center", justifyContent: "center", gap: 2,
  },
  tvSeekCtrlBtn: { width: 64, height: 64, borderRadius: 32 },
  seekCtrlLabel: { color: "rgba(255,255,255,0.70)", fontSize: 9, fontFamily: "Cairo_700Bold", lineHeight: 11 },

  /* ── Bottom play button ── */
  bottomPlayBtn: {
    width: 46, height: 46, borderRadius: 23,
    backgroundColor: "rgba(244,63,94,0.88)",
    borderWidth: 2, borderColor: "rgba(196,181,253,0.75)",
    alignItems: "center", justifyContent: "center",
    shadowColor: "#f43f5e", shadowOpacity: 0.65, shadowRadius: 18, elevation: 12,
  },
  tvBottomPlayBtn: { width: 64, height: 64, borderRadius: 32 },

  /* ── Icon control buttons ── */
  ctrlIconBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: "rgba(255,255,255,0.09)", borderWidth: 1, borderColor: "rgba(255,255,255,0.15)",
    alignItems: "center", justifyContent: "center",
  },
  tvCtrlIconBtn: { width: 52, height: 52, borderRadius: 16 },
  ctrlIconBtnActive: { backgroundColor: "rgba(244,63,94,0.28)", borderColor: "rgba(253,164,175,0.50)" },
  ctrlIconBtnMuted:  { backgroundColor: "rgba(239,68,68,0.14)", borderColor: "rgba(239,68,68,0.30)" },
  ctrlSpeedBtn: { paddingHorizontal: 4, minWidth: 42 },
  speedLabel: { color: "rgba(255,255,255,0.75)", fontSize: 12, fontFamily: "Cairo_700Bold" },
  tvSpeedLabel: { fontSize: 17 },
  speedLabelActive: { color: "#fda4af" },

  /* ── Dropdown menus ── */
  fitDropdown: {
    position: "absolute", bottom: 50,
    backgroundColor: "rgba(12,8,28,0.97)",
    borderRadius: 14, borderWidth: 1, borderColor: "rgba(244,63,94,0.32)",
    paddingVertical: 6, paddingHorizontal: 4, minWidth: 144, zIndex: 60,
    shadowColor: "#000", shadowOpacity: 0.65, shadowRadius: 14, elevation: 24,
  },
  speedDropdown: {
    position: "absolute", bottom: 50,
    backgroundColor: "rgba(12,8,28,0.97)",
    borderRadius: 14, borderWidth: 1, borderColor: "rgba(244,63,94,0.32)",
    paddingVertical: 6, paddingHorizontal: 4, minWidth: 106, zIndex: 60,
    shadowColor: "#000", shadowOpacity: 0.65, shadowRadius: 14, elevation: 24,
  },
  dropItem: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingVertical: 9, paddingHorizontal: 12, borderRadius: 10,
  },
  dropItemActive: { backgroundColor: "rgba(244,63,94,0.20)" },
  dropItemText: { color: "rgba(255,255,255,0.65)", fontSize: 12, fontFamily: "Cairo_600SemiBold", flex: 1 },
  dropItemTextActive: { color: "#fda4af" },
  dropSpeedNum: { color: "rgba(255,255,255,0.75)", fontSize: 15, fontFamily: "Cairo_700Bold", flex: 1 },
  titleWrap: { flex: 1, gap: 4 },
  titleText: { color: "#fff", fontSize: 15, fontFamily: "Cairo_700Bold" },
  epBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, backgroundColor: "rgba(244,63,94,0.22)", borderWidth: 1, borderColor: "rgba(253,164,175,0.30)" },
  epBadgeText: { color: "rgba(221,214,254,0.95)", fontSize: 11, fontFamily: "Cairo_700Bold" },
  qualityPill: { borderRadius: 8, borderWidth: 1, paddingHorizontal: 7, paddingVertical: 2 },
  qualityText: { fontSize: 11, fontFamily: "Cairo_700Bold" },
  serverCountText: { color: "rgba(255,255,255,0.50)", fontSize: 11, fontFamily: "Cairo_400Regular" },
  topRight: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 2 },
  topBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(255,255,255,0.11)", borderWidth: 1, borderColor: "rgba(255,255,255,0.17)", alignItems: "center", justifyContent: "center" },
  topBtnActive: { backgroundColor: "rgba(244,63,94,0.30)", borderColor: "rgba(244,63,94,0.55)" },
  topBtnClose: { width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(239,68,68,0.14)", borderWidth: 1, borderColor: "rgba(239,68,68,0.28)", alignItems: "center", justifyContent: "center" },

  /* Center */
  centerRow: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 22 },
  epNavBtn: { width: 50, height: 50, borderRadius: 25, backgroundColor: "rgba(255,255,255,0.09)", borderWidth: 1, borderColor: "rgba(255,255,255,0.20)", alignItems: "center", justifyContent: "center" },
  seekStepBtn: { width: 58, height: 58, alignItems: "center", justifyContent: "center", borderRadius: 29, backgroundColor: "rgba(255,255,255,0.11)", borderWidth: 1, borderColor: "rgba(255,255,255,0.20)", gap: 2 },
  seekStepLabel: { color: "#fff", fontSize: 13, fontFamily: "Cairo_800ExtraBold", lineHeight: 15 },
  playBtn: { width: 90, height: 90, borderRadius: 45, backgroundColor: "rgba(244,63,94,0.22)", borderWidth: 2, borderColor: "rgba(253,164,175,0.70)", alignItems: "center", justifyContent: "center", shadowColor: "#f43f5e", shadowOpacity: 0.65, shadowRadius: 20, elevation: 12 },

  /* Bottom bar */
  bottomBar: { paddingHorizontal: 16, paddingTop: 28, gap: 8 },
  timeRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 2 },
  timeText: {
    color: "rgba(255,255,255,0.86)", fontSize: 12, fontFamily: "Cairo_600SemiBold",
    fontVariant: ["tabular-nums"], includeFontPadding: false, lineHeight: 16,
    minWidth: 42, textAlign: "center",
  },
  tvTimeText: { fontSize: 15, lineHeight: 20, minWidth: 56 },

  /* Progress bar */
  progressWrap: { height: 34, justifyContent: "center", position: "relative", marginHorizontal: 2 },
  tvProgressWrap: { height: 42, marginHorizontal: 0 },
  tvProgressFocus: {
    borderWidth: 3,
    borderColor: "#FFFFFF",
    borderRadius: 10,
    backgroundColor: "rgba(244,63,94,0.10)",
    shadowColor: "#A78BFA",
    shadowOpacity: 1,
    shadowRadius: 12,
    elevation: 12,
    zIndex: 20,
  },
  progressWrapDragging: { height: 48 },
  progressBg: { position: "absolute", left: 0, right: 0, height: 5, top: "50%", marginTop: -2.5, backgroundColor: "rgba(255,255,255,0.18)", borderRadius: 2.5 },
  tvProgressBg: { height: 8, marginTop: -4, borderRadius: 4 },
  skipMarker: { position: "absolute", height: 5, backgroundColor: "rgba(250,204,21,0.82)", borderRadius: 2.5, top: "50%", marginTop: -2.5, zIndex: 2 },
  progressFill: { position: "absolute", height: 5, backgroundColor: "#f43f5e", borderRadius: 2.5, top: "50%", marginTop: -2.5, zIndex: 3 },
  tvProgressFill: { height: 8, marginTop: -4, borderRadius: 4 },
  thumb: {
    position: "absolute", top: "50%", width: 15, height: 15, borderRadius: 7.5,
    backgroundColor: "#fff", marginTop: -7.5, transform: [{ translateX: -7.5 }],
    shadowColor: "#f43f5e", shadowOpacity: 0.55, shadowRadius: 6, elevation: 5, zIndex: 4,
  },
  tvThumb: { width: 22, height: 22, borderRadius: 11, marginTop: -11, transform: [{ translateX: -11 }] },
  thumbDragging: {
    width: 22, height: 22, borderRadius: 11, marginTop: -11, transform: [{ translateX: -11 }],
    backgroundColor: "#fda4af", shadowColor: "#f43f5e", shadowOpacity: 1, shadowRadius: 14, elevation: 8,
  },
  dragTooltip: { position: "absolute", bottom: "100%", marginBottom: 6, backgroundColor: "rgba(10,6,30,0.95)", borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1, borderColor: "rgba(244,63,94,0.40)", zIndex: 10 },
  dragTooltipText: { color: "#fff", fontSize: 13, fontFamily: "Cairo_700Bold" },

  /* Controls row */
  ctrlRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  ctrlLeft: { flex: 1, flexDirection: "row", alignItems: "center" },
  ctrlCenter: { flex: 2, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  ctrlRight: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 },
  speedBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, backgroundColor: "rgba(255,255,255,0.07)", borderWidth: 1, borderColor: "rgba(255,255,255,0.10)" },
  speedBtnActive: { backgroundColor: "rgba(251,191,36,0.18)", borderColor: "rgba(251,191,36,0.35)" },
  speedBtnText: { color: "rgba(255,255,255,0.45)", fontSize: 11, fontFamily: "Cairo_700Bold" },
  speedBtnTextActive: { color: "#fde68a" },
  srcBtn: { flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: "rgba(0,0,0,0.40)", borderRadius: 20, paddingHorizontal: 12, paddingVertical: 6, borderWidth: 1, borderColor: "rgba(255,255,255,0.10)", maxWidth: 160 },
  srcBtnText: { color: "rgba(255,255,255,0.65)", fontSize: 11, fontFamily: "Cairo_600SemiBold", flex: 1 },
  iconBtn: { width: 34, height: 34, alignItems: "center", justifyContent: "center", borderRadius: 10, backgroundColor: "rgba(20,20,40,0.65)", borderWidth: 1, borderColor: "rgba(255,255,255,0.14)" },
  lockBtnStyle: { backgroundColor: "rgba(251,191,36,0.11)", borderColor: "rgba(251,191,36,0.26)" },

  /* Subtitle loading pill */
  subLoadingPill: { position: "absolute", bottom: 96, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "rgba(10,6,30,0.88)", borderRadius: 20, paddingHorizontal: 14, paddingVertical: 7, borderWidth: 1, borderColor: "rgba(244,63,94,0.30)", zIndex: 25 },
  subLoadingText: { color: "rgba(196,181,253,0.80)", fontSize: 12, fontFamily: "Cairo_600SemiBold" },

  /* Sheets */
  sheetBg: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0,0,0,0.65)", justifyContent: "flex-end", zIndex: 50 },
  sheet: { backgroundColor: "#111116", borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingTop: 12, paddingHorizontal: 16, gap: 2 },
  sheetHandle: { width: 38, height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.20)", alignSelf: "center", marginBottom: 10 },
  sheetHeader: { paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.07)", marginBottom: 4 },
  sheetTitle: { color: "#fff", fontSize: 16, fontFamily: "Cairo_700Bold" },
  sheetItem: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 13, paddingHorizontal: 12, borderRadius: 14, borderWidth: 1, borderColor: "transparent" },
  sheetItemActive: { backgroundColor: "rgba(244,63,94,0.12)", borderColor: "rgba(244,63,94,0.30)" },
  sheetDot: { width: 8, height: 8, borderRadius: 4 },
  sheetItemText: { flex: 1, color: "rgba(255,255,255,0.65)", fontSize: 14, fontFamily: "Cairo_600SemiBold" },
  sheetItemTextActive: { color: "#fff" },
  sheetItemDesc: { color: "rgba(255,255,255,0.30)", fontSize: 11, fontFamily: "Cairo_400Regular", marginTop: 1 },
  sheetQBadge: { borderRadius: 6, borderWidth: 1, paddingHorizontal: 7, paddingVertical: 2 },
  sheetQText: { fontSize: 10, fontFamily: "Cairo_700Bold" },
  sheetIconWrap: { width: 34, height: 34, borderRadius: 12, backgroundColor: "rgba(255,255,255,0.06)", borderWidth: 1, borderColor: "rgba(255,255,255,0.10)", alignItems: "center", justifyContent: "center" },
  sheetIconWrapActive: { backgroundColor: "rgba(244,63,94,0.24)", borderColor: "rgba(244,63,94,0.50)" },
  speedItemText: { flex: 1, color: "rgba(255,255,255,0.65)", fontSize: 20, fontFamily: "Cairo_700Bold" },
  speedItemTextActive: { color: "#fff" },
  speedItemDesc: { color: "rgba(255,255,255,0.35)", fontSize: 12, fontFamily: "Cairo_400Regular" },

  /* Source count badge */
  srcCountBadge: { backgroundColor: "rgba(244,63,94,0.18)", borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, borderWidth: 1, borderColor: "rgba(244,63,94,0.35)" },
  srcCountText: { color: "rgba(196,181,253,0.80)", fontSize: 11, fontFamily: "Cairo_700Bold" },

  /* Subtitle sheet */
  subSheet: { backgroundColor: "#0d0d14", borderTopLeftRadius: 22, borderTopRightRadius: 22 },
  subSheetHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.07)" },
  subSheetHeaderLeft: { flexDirection: "row", alignItems: "center", gap: 10 },
  subSheetIcon: { width: 30, height: 30, borderRadius: 10, backgroundColor: "rgba(244,63,94,0.28)", borderWidth: 1, borderColor: "rgba(244,63,94,0.40)", alignItems: "center", justifyContent: "center" },
  subSheetClose: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },

  /* Live preview */
  subPreviewBox: { marginHorizontal: 16, marginTop: 12, marginBottom: 0, borderRadius: 16, borderWidth: 1, borderColor: "rgba(255,255,255,0.07)", backgroundColor: "rgba(255,255,255,0.03)", overflow: "hidden" },
  subPreviewLabel: { color: "rgba(255,255,255,0.18)", fontSize: 8, fontFamily: "Cairo_700Bold", paddingHorizontal: 12, paddingTop: 8, letterSpacing: 2 },
  subPreviewArea: { alignItems: "center", justifyContent: "center", paddingHorizontal: 16, paddingBottom: 12, paddingTop: 4, minHeight: 52 },
  subPreviewText: { textAlign: "center", borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6 },

  /* Accordion */
  accordSection: { borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.05)" },
  accordHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 14 },
  accordLeft: { flexDirection: "row", alignItems: "center", gap: 10, flex: 1 },
  accordIcon: { width: 28, height: 28, borderRadius: 10, alignItems: "center", justifyContent: "center", borderWidth: 1 },
  accordIconText: { fontSize: 13 },
  accordTitle: { color: "rgba(255,255,255,0.75)", fontSize: 13, fontFamily: "Cairo_700Bold" },
  accordBody: { paddingHorizontal: 16, paddingBottom: 16, paddingTop: 4 },
  sectionDot: { width: 8, height: 8, borderRadius: 4 },

  /* Section content */
  sectionRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 10, paddingHorizontal: 12, borderRadius: 16, backgroundColor: "rgba(255,255,255,0.04)", borderWidth: 1, borderColor: "rgba(255,255,255,0.07)" },
  sectionRowLeft: { flexDirection: "row", alignItems: "center", gap: 10 },
  sectionRowTitle: { fontSize: 13, fontFamily: "Cairo_700Bold" },
  sectionRowDesc: { fontSize: 9, fontFamily: "Cairo_400Regular" },
  subToggleBtn: { backgroundColor: "rgba(244,63,94,0.28)", borderRadius: 12, paddingHorizontal: 16, paddingVertical: 6, borderWidth: 1, borderColor: "rgba(244,63,94,0.45)" },
  subToggleBtnText: { color: "#fda4af", fontSize: 12, fontFamily: "Cairo_700Bold" },
  subOffBtn: { backgroundColor: "rgba(239,68,68,0.18)", borderRadius: 12, paddingHorizontal: 16, paddingVertical: 6, borderWidth: 1, borderColor: "rgba(239,68,68,0.32)" },
  subOffBtnText: { color: "#fca5a5", fontSize: 12, fontFamily: "Cairo_700Bold" },
  subNoAvailText: { color: "rgba(255,255,255,0.22)", fontSize: 11, fontFamily: "Cairo_400Regular", textAlign: "center", paddingVertical: 8 },

  /* Options grid */
  optionRow: { flexDirection: "row", gap: 8 },
  optionBtn: { flex: 1, paddingVertical: 10, borderRadius: 16, alignItems: "center", gap: 5, backgroundColor: "rgba(255,255,255,0.04)", borderWidth: 1, borderColor: "rgba(255,255,255,0.07)" },
  optionBtnActive: { backgroundColor: "rgba(225,29,72,0.28)", borderColor: "rgba(244,63,94,0.55)" },
  optionBtnMain: { fontFamily: "Cairo_700Bold" },
  optionBtnSub: { fontSize: 8.5, fontFamily: "Cairo_400Regular" },
  colorSwatch: { width: 18, height: 18, borderRadius: 9 },
  positionBtn: { flex: 1, paddingVertical: 12, borderRadius: 16, alignItems: "center", justifyContent: "center", gap: 6, backgroundColor: "rgba(255,255,255,0.04)", borderWidth: 1, borderColor: "rgba(255,255,255,0.07)", flexDirection: "row" },

  /* Appearance badge */
  appearanceBadge: { backgroundColor: "rgba(251,191,36,0.12)", borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, borderWidth: 1, borderColor: "rgba(251,191,36,0.22)" },
  appearanceBadgeText: { color: "rgba(253,224,71,0.65)", fontSize: 8.5, fontFamily: "Cairo_700Bold" },
  positionBadge: { backgroundColor: "rgba(52,211,153,0.10)", borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, borderWidth: 1, borderColor: "rgba(52,211,153,0.22)" },
  positionBadgeText: { color: "rgba(110,231,183,0.65)", fontSize: 8.5, fontFamily: "Cairo_700Bold" },

  /* Offset badge (shown in accordion header when offset != 0) */
  offsetBadge: { backgroundColor: "rgba(244,63,94,0.18)", borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, borderWidth: 1, borderColor: "rgba(244,63,94,0.35)" },
  offsetBadgeText: { color: "rgba(196,181,253,0.85)", fontSize: 8.5, fontFamily: "Cairo_700Bold" },

  /* Offset display row */
  offsetDisplayRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12, backgroundColor: "rgba(255,255,255,0.04)", borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12, borderWidth: 1, borderColor: "rgba(255,255,255,0.07)" },
  offsetDisplayBox: { alignItems: "center", gap: 2 },
  offsetValueText: { fontSize: 28, fontFamily: "Cairo_700Bold", color: "rgba(255,255,255,0.85)", lineHeight: 32 },
  offsetHintText: { fontSize: 9, fontFamily: "Cairo_400Regular", color: "rgba(255,255,255,0.30)" },
  offsetResetBtn: { backgroundColor: "rgba(239,68,68,0.15)", borderRadius: 12, paddingHorizontal: 14, paddingVertical: 7, borderWidth: 1, borderColor: "rgba(239,68,68,0.28)" },
  offsetResetText: { color: "rgba(252,165,165,0.90)", fontSize: 12, fontFamily: "Cairo_700Bold" },

  /* Offset ± buttons row */
  offsetBtnsRow: { flexDirection: "row", gap: 8, marginBottom: 4 },
  offsetBtn: { flex: 1, paddingVertical: 11, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.05)", borderWidth: 1, borderColor: "rgba(239,68,68,0.25)" },
  offsetBtnPos: { backgroundColor: "rgba(244,63,94,0.08)", borderColor: "rgba(244,63,94,0.30)" },
  offsetBtnText: { fontSize: 13, fontFamily: "Cairo_700Bold", color: "rgba(252,165,165,0.90)" },

  /* Reset all button */
  resetAllBtn: { paddingVertical: 11, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(239,68,68,0.10)", borderWidth: 1, borderColor: "rgba(239,68,68,0.22)" },
  resetAllBtnText: { fontSize: 13, fontFamily: "Cairo_700Bold", color: "rgba(252,165,165,0.82)" },

  /* ══════ Buffer bar (web player port) ══════ */
  bufferBar: {
    position: "absolute", height: 5, top: "50%", marginTop: -2.5,
    backgroundColor: "rgba(255,255,255,0.24)",
    borderRadius: 2.5, zIndex: 2,
  },

  /* ══════ OP/ED Tick marks (web player port) ══════ */
  skipTick: {
    position: "absolute",
    width: 2.5, height: 14,
    backgroundColor: "#facc15",
    borderRadius: 1.5,
    top: "50%" as any, marginTop: -7,
    zIndex: 6,
    shadowColor: "#facc15",
    shadowOpacity: 0.90,
    shadowRadius: 4,
    elevation: 6,
  },

  /* ══════ Episode List Panel ══════ */
  epListPanel: {
    position: "absolute",
    top: 0, bottom: 0, left: 0,
    width: "72%",
    backgroundColor: "rgba(5,5,18,0.97)",
    borderRightWidth: 1.5, borderRightColor: "rgba(244,63,94,0.22)",
    flexDirection: "column",
    zIndex: 56,
  },
  epListHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255,255,255,0.07)",
  },
  epListTitleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  epListTitle: { color: "#fff", fontSize: 15, fontFamily: "Cairo_700Bold" },
  epListBadge: {
    backgroundColor: "rgba(244,63,94,0.20)",
    borderRadius: 8, borderWidth: 1, borderColor: "rgba(244,63,94,0.30)",
    paddingHorizontal: 7, paddingVertical: 2,
  },
  epListBadgeText: { color: "#fda4af", fontSize: 11, fontFamily: "Cairo_700Bold" },
  epListPageNav: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255,255,255,0.05)",
  },
  epListPageBtn: {
    backgroundColor: "rgba(244,63,94,0.18)",
    borderRadius: 10, borderWidth: 1, borderColor: "rgba(244,63,94,0.35)",
    paddingHorizontal: 10, paddingVertical: 5,
  },
  epListPageBtnDisabled: {
    backgroundColor: "rgba(255,255,255,0.04)",
    borderColor: "rgba(255,255,255,0.07)",
    opacity: 0.35,
  },
  epListPageBtnText: { color: "#fda4af", fontSize: 12, fontFamily: "Cairo_700Bold" },
  epListPageBtnTextDisabled: { color: "rgba(255,255,255,0.25)" },
  epListPageRange: { color: "rgba(255,255,255,0.40)", fontSize: 11, fontFamily: "Cairo_400Regular" },
  epListGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    padding: 10,
    gap: 6,
  },
  epListItem: {
    width: "22%",
    aspectRatio: 1,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderRadius: 12, borderWidth: 1, borderColor: "rgba(255,255,255,0.08)",
    alignItems: "center", justifyContent: "center",
  },
  epListItemActive: {
    backgroundColor: "rgba(244,63,94,0.88)",
    borderColor: "rgba(253,164,175,0.70)",
  },
  epListItemText: { color: "rgba(255,255,255,0.72)", fontSize: 13, fontFamily: "Cairo_700Bold" },
  epListItemTextActive: { color: "#fff" },

  /* ══════ Sleep timer sheet (web player port) ══════ */
  sleepBadge: {
    backgroundColor: "rgba(244,63,94,0.18)",
    borderRadius: 12, paddingHorizontal: 10, paddingVertical: 3,
    borderWidth: 1, borderColor: "rgba(244,63,94,0.38)",
  },
  sleepBadgeText: {
    color: "#fda4af", fontSize: 10, fontFamily: "Cairo_700Bold",
  },
  partyCountDot: {
    position: "absolute",
    top: 2,
    right: 2,
    minWidth: 15,
    height: 15,
    borderRadius: 8,
    backgroundColor: "#f43f5e",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 3,
  },
  partyCountDotText: { color: "#fff", fontSize: 9, fontFamily: "Cairo_800ExtraBold" },
  smartSleepFloatingPill: {
    position: "absolute",
    top: 12,
    alignSelf: "center",
    zIndex: 24,
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 5,
    backgroundColor: "rgba(18,14,34,0.88)",
    borderWidth: 1,
    borderColor: "rgba(244,63,94,0.48)",
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 4,
  },
  sleepGoodnightOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 40,
    backgroundColor: "rgba(4,4,10,0.92)",
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  sleepGoodnightCard: {
    width: "100%",
    maxWidth: 340,
    borderRadius: 20,
    backgroundColor: "#0e0c18",
    borderWidth: 1,
    borderColor: "rgba(244,63,94,0.45)",
    padding: 22,
    alignItems: "center",
  },
  sleepMoonCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "rgba(244,63,94,0.18)",
    borderWidth: 1,
    borderColor: "rgba(253,164,175,0.45)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  sleepGoodnightTitle: { color: "#fff", fontSize: 17, fontFamily: "Cairo_800ExtraBold", textAlign: "center" },
  sleepGoodnightSub: { color: "rgba(255,255,255,0.68)", fontSize: 12.5, fontFamily: "Cairo_500Medium", textAlign: "center", marginTop: 6 },
  sleepSheetBackdrop: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 38,
    backgroundColor: "rgba(0,0,0,0.68)",
    justifyContent: "center",
    alignItems: "center",
    padding: 18,
  },
  sleepSheetCard: {
    width: "92%",
    maxWidth: 440,
    maxHeight: "86%",
    borderRadius: 16,
    backgroundColor: "#11101c",
    borderWidth: 1,
    borderColor: "rgba(244,63,94,0.38)",
    padding: 12,
  },
  sleepSheetTitle: { color: "#fff", fontSize: 13.5, fontFamily: "Cairo_800ExtraBold" },
  sleepGroupLabel: { color: "rgba(255,255,255,0.62)", fontSize: 10.5, fontFamily: "Cairo_700Bold", textAlign: "right", marginBottom: 5 },
  sleepChipRow: { flexDirection: "row-reverse", flexWrap: "wrap", gap: 6 },
  sleepChip: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 9,
    backgroundColor: "rgba(255,255,255,0.07)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
  },
  sleepChipActive: {
    backgroundColor: "rgba(244,63,94,0.28)",
    borderColor: "#a78bfa",
  },
  sleepChipText: { color: "rgba(255,255,255,0.85)", fontSize: 11, fontFamily: "Cairo_700Bold" },
  sleepChipTextActive: { color: "#fff" },
  sleepClearBtn: {
    marginTop: 10,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: "rgba(239,68,68,0.16)",
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.42)",
    alignItems: "center",
  },
  sleepClearText: { color: "#fca5a5", fontSize: 11.5, fontFamily: "Cairo_700Bold" },
});


/* ── Crimson Cinema / Frosted Glass Player HUD (active by default; Classic preserved in Settings) ── */
const sC = StyleSheet.create({
  topBackBtn: {
    backgroundColor: "rgba(15,18,26,0.42)",
    borderColor: "rgba(255,255,255,0.22)",
  },
  topRightDock: {
    backgroundColor: "rgba(15,18,26,0.44)",
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.20)",
    paddingHorizontal: 6,
    paddingVertical: 4,
    gap: 4,
  },
  topDockIconBtn: {
    backgroundColor: "transparent",
    borderColor: "transparent",
  },
  topIconBtnActive: {
    backgroundColor: "rgba(255,255,255,0.18)",
    borderColor: "rgba(255,255,255,0.42)",
  },
  centerPlayBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: "rgba(15,18,26,0.46)",
    borderWidth: 1.5,
    borderColor: "rgba(255,255,255,0.34)",
    shadowColor: "#000000",
    shadowOpacity: 0.45,
    shadowRadius: 16,
    elevation: 10,
  },
  tvCenterPlayBtn: {
    width: 90,
    height: 90,
    borderRadius: 45,
  },
  centerSeekBtn: {
    backgroundColor: "rgba(15,18,26,0.38)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.22)",
  },
  bottomIconCircle: {
    backgroundColor: "rgba(15,18,26,0.44)",
    borderColor: "rgba(255,255,255,0.18)",
  },
  bottomPillBtnActive: {
    backgroundColor: "rgba(255,255,255,0.18)",
    borderColor: "rgba(255,255,255,0.48)",
  },
  bottomSpeedBtnActive: {
    backgroundColor: "rgba(255,255,255,0.18)",
    borderColor: "rgba(245,158,11,0.72)",
  },
  speedMicroBadge: {
    backgroundColor: "#F59E0B",
    borderColor: "rgba(11,13,18,0.80)",
  },
  speedMicroBadgeText: {
    color: "#0B0D12",
  },
  episodesBtn: {
    backgroundColor: "rgba(15,18,26,0.46)",
    borderColor: "rgba(255,255,255,0.24)",
  },
  episodesBtnActive: {
    backgroundColor: "rgba(255,255,255,0.18)",
    borderColor: "rgba(255,255,255,0.52)",
  },
  dropdownCard: {
    backgroundColor: "rgba(11,13,18,0.92)",
    borderColor: "rgba(255,255,255,0.18)",
  },
  progressFill: {
    backgroundColor: "#F43F5E",
  },
  thumb: {
    width: 16,
    height: 16,
    borderRadius: 8,
    marginTop: -8,
    transform: [{ translateX: -8 }],
    backgroundColor: "#FFFFFF",
    borderWidth: 2.5,
    borderColor: "#F43F5E",
    shadowColor: "#000000",
    shadowOpacity: 0.65,
    shadowRadius: 6,
    elevation: 6,
  },
  dragTooltip: {
    backgroundColor: "rgba(11,13,18,0.94)",
    borderColor: "rgba(255,255,255,0.26)",
  },
  obsidianPanel: {
    backgroundColor: "rgba(11,13,18,0.95)",
    borderLeftColor: "rgba(255,255,255,0.16)",
  },
  obsidianModalCard: {
    backgroundColor: "rgba(11,13,18,0.95)",
    borderColor: "rgba(255,255,255,0.20)",
  },
  unlockSliderTrack: {
    backgroundColor: "rgba(15,18,26,0.78)",
    borderColor: "rgba(255,255,255,0.26)",
  },
  downloadToastBadge: {
    backgroundColor: "rgba(15,18,26,0.88)",
    borderColor: "rgba(255,255,255,0.26)",
  },
  skipPillIntro: {
    backgroundColor: "rgba(15,18,26,0.76)",
    borderColor: "rgba(255,255,255,0.34)",
  },
  skipPillOutro: {
    backgroundColor: "rgba(15,18,26,0.76)",
    borderColor: "rgba(244,63,94,0.68)",
  },
});
