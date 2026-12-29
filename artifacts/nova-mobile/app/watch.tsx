import { SafePosterImage } from "@/components/SafePosterImage";
import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  View, Text, Image, ScrollView, ActivityIndicator,
  StyleSheet, Platform, Animated, AppState, Easing, Alert, I18nManager, BackHandler, InteractionManager,
} from "react-native";

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";
import { Ionicons } from "@expo/vector-icons";
import { WebView } from "react-native-webview";
import { useVideoPlayer, VideoView } from "expo-video";
import { useLocalSearchParams, useRouter } from "expo-router";
import { RiftPlayer, PlayerSource } from "@/components/RiftPlayer";
import { buildPartyNavigationTarget, formatPartyCode, leaveActivePartyRoom, useActivePartySession } from "@/utils/partySessionStore";
import { HiddenResolverWebView, ResolvedStream } from "@/components/HiddenResolverWebView";
import {
  extractDirectStreamOnPhone,
  getDeliveryBadge,
  getDirectRequestHeaders,
  isDirectStreamActive,
  MOBILE_DIRECT_UA,
  probeAd1AvailabilityOnPhone,
  resolveAd1OnPhone,
  resolveAd2OnPhone,
  resolveMediaFireDirectOnPhone,
  withDirectStreamParams,
  type Ad1PhoneResolvedSource,
  type Ad2PhoneResolvedSource,
  type ClientExtractDescriptor,
} from "@/utils/directClientExtractor";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getWatchContentId, useApp } from "@/context/AppContext";
import { isTvDevice, tvFocusStyle, TvFocusGuideView, TvPressable, useTvMetrics } from "@/utils/tv";
const Pressable = TvPressable;
import { useTvFocusMemory } from "@/utils/tvFocus";
import { getBaseUrl } from "@/utils/api";
import { markAnimeEpisodeWatched, markAwDubbedEpisodeWatched } from "@/utils/watchedStorage";
import { fetchHumanArabicSubtitleFromOpenSubtitles } from "@/utils/openSubtitlesClient";
import { probeDonghuaAvailabilityOnPhone, resolveDonghuaSiteOnPhone, type DonghuaPhoneResolvedSource, type DonghuaSiteKey } from "@/utils/donghuaClient";
import { probeAnimeRiftAvailabilityOnPhone, resolveAnimeRiftOnPhone, isAnimeRiftSite, type AnimeRiftSiteKey } from "@/utils/animeRiftClient";
import { isAllowedSlotForDonghua } from "@/utils/donghuaLogic.mjs";
import { anilistQuery, EPISODE_COUNT_QUERY } from "@/utils/anilist";
import { normalizeExternalIdSource } from "@/utils/animeCanonicalIdLogic.mjs";
import { secureFetch, secureStreamFetch, warmAuthToken, getAuthToken, getDownloadToken } from "@/utils/secureApi";
import {
  isPhoneOnlySite,
  shouldAutoRetryServerAvailability,
  shouldCacheAvailabilityHints,
  shouldUseCachedHintsAsComplete,
} from "@/utils/availabilityStreamLogic.mjs";
import {
  startGlobalDownload,
  subscribeActiveDownloads,
  getActiveDownloadsSnapshot,
  getDownloads,
  cancelActiveDownload,
} from "@/utils/downloadManager";
import { formatDownloadErrorAr, isTransientStreamResetError } from "@/utils/downloadProbeLogic.mjs";
import { reconcileDownloadButtonStates } from "@/utils/downloadIntegrityLogic.mjs";
import { openIsolatedPlayer } from "@/lib/isolatedPlayer";
import { DownloadMethodModal } from "@/components/DownloadMethodModal";
import { PosterZoomModal } from "@/components/PosterZoomModal";
import { copyTextToClipboard } from "@/utils/clipboard";
import { getAutoNextSameServer, subscribeAutoNextSameServer } from "@/utils/autoNextSetting";
import { currentQualityCapHeight } from "@/utils/qualityPolicy";
import { reportPlaybackTelemetry } from "@/utils/playbackTelemetry";
import {
  downgradeHeight,
  orderFallbacksDowngradeFirst,
  parseQualityHeight,
} from "@/utils/qualityPolicyLogic.mjs";
import {
  cancelNextEpisodePrefetch,
  currentConnection,
  isMeteredConnection,
  nextEpisodePrefetcher,
  probeManifestOnly,
  shouldPrefetchNextEpisode,
} from "@/utils/nextEpisodePrefetchLogic.mjs";
import {
  getDownloadMethodPref,
  isAdmAvailableOnDevice,
  isSiteStaticallyEligibleForAdm,
  launchAdmDownload,
  launchOneDmDownload,
  pickCrossServerAdmCandidates,
  resolveStrictAdmUrlForClient,
  resolveUniversalAdmUrlForClient,
  resolveUniversalOneDmUrlForClient,
  scoreAdmCandidateHost,
  useDownloadMethodPref,
  type DownloadMethodPref,
  showAdmIneligibleAlert,
  showOneDmErrorAlert,
} from "@/utils/admDownloader";
import { ensureDownloadAllowed, ensureWatchAccess, getAdState } from "@/utils/adPolicy";
import { RewardedAdPrompt } from "@/components/RewardedAdPrompt";
import { SilentErrorBoundary } from "@/components/ErrorBoundary";
import { startMobileWatchAnalytics } from "@/utils/analytics";
import { createPlaybackTraceId, withPlaybackTrace } from "@/utils/playbackTrace";
import { useColors } from "@/hooks/useColors";
import { ServerSkeletonList, SmoothServerGroup, SmoothServerRow, useSmoothServerListLayout } from "@/components/SmoothServerReveal";
import type { ThemePalette } from "@/constants/colors";
import { useWatchPlayerOrientation } from "@/utils/watchOrientation";
import {
  getAdjacentAwEpisode,
  hasAwEpisode,
  normalizeAwWatchSources,
} from "@/utils/awWatchExperience.mjs";
import {
  VPS_ONLY_SITES,
  buildDeterministicPlayerSource,
  isFixedVpsPlaybackSource,
  isOwnVpsProxyUrl,
  resolveDirectInternalMp4Download,
} from "@/utils/hybridStreamLogic.mjs";

/* ── Types ── */
type Quality    = "1080p FHD" | "720p HD" | "480p SD" | "360p SD";
type Screen     = "picker" | "native" | "embed";
type AvailabilityQuality = "1080p" | "720p" | "480p" | "360p";

/**
 * Expo Router may already decode route params, while older links can still
 * contain percent-encoded values. A malformed/partial percent sequence must
 * never crash the whole watch route during render.
 */
function safeDecodeURIComponent(value: string | undefined): string {
  if (!value) return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/* ── مواقع محمية بـ Cloudflare/Turnstile يفشل الخادم (VPS) بجلب فيديوها المباشر —
   نحاول أولاً حلّها عبر WebView مخفي (IP سكني حقيقي للجهاز) قبل عرض بطاقة "يحتاج تطبيق أصلي" ── */
// animephoenix أُزيل من WEBVIEW_RESOLVE_SITES — الآن يُرجع روابط مباشرة (phoenixpr CDN) لا iframes
const WEBVIEW_RESOLVE_SITES = new Set(["animelek", "animedar", "ristoanime", "faselhd_db", "mycima"]);
function needsHiddenResolve(s: Src): boolean {
  if (isDirectStreamActive() && Boolean(s.clientExtract?.embedUrl)) return true;
  return !!s.isEmbed && !!s.site && WEBVIEW_RESOLVE_SITES.has(s.site);
}

interface Src {
  url?: string;
  directUrl?: string;
  /** The signed provider URL, kept separately from the mobile playback proxy. */
  rawUrl?: string;
  qualityRank?: number;
  label?: string;
  quality?: string;
  site?: string;
  isEmbed?: boolean;
  subtitleUrl?: string;
  corsOk?: boolean;
  name?: string;
  directType?: string;
  candidateKey?: string;
  awPickerKey?: string;
  awQualityKey?: QualityKey;
  skipIntro?: { start: number; end: number };
  skipOutro?: { start: number; end: number };
  /** Referer/Origin headers مطلوبة للـ CDN — مُعادة من الخادم لتجنب الاعتماد على تحليل رابط الـ proxy */
  headers?: Record<string, string>;
  deliveryMode?: string;
  clientExtract?: ClientExtractDescriptor;
  /** مسار الخادم الاحتياطي الصامت للمصدر نفسه عند فشل البث المباشر */
  proxyFallbackUrl?: string;
}

const SUBTITLE_DISABLED_SITES = new Set([
  "animeify", "af",
  "animewitcher", "aw",
  "sanime", "sa",
  "anifox", "fx",
  "anime4up2_hard", "ad 1", "ad1",
  "anslayer", "as",
  "animerift_cr2", "cr2", "ax",
  "animerift_bbz", "bbz", "nv",
  "animerift_cr2_dub", "cr2 dub",
]);
const HARDSUB_ARABIC_SITES = new Set([
  "animerift_cr2",
  "animerift_bbz",
  "animewitcher",
  "animeify",
  "sanime",
  "anifox",
  "anime4up2_hard",
]);
const ARABIC_PLAYBACK_SITES = new Set([
  "nova_tg", "nova_vip", "animerift_cr2", "animerift_bbz", "animerift_cr2_dub",
  "shahiid", "animelek", "animedar", "okanime", "arabseed", "animeify",
  "animeday", "mycima", "topcinemaa", "anime4up2_hard", "animewitcher",
  "ristoanime", "faselhd_db", "animetime", "sanime", "anifox",
]);

/* External-subtitle HLS download servers: video downloads directly on phone,
   and Arabic subtitles are saved locally as a separate .vtt sidecar for offline playback inside Nova. */
const EXTERNAL_SUB_DOWNLOAD_SITES = new Set([
  "anime4up2", // AD 2
  "kawaii",    // KW
  "megaplay",  // MP
  "reflix",    // RE
  "donghua_ax", // DX 1
  "donghua_ak", // DX 2
  "donghua_ds", // DX 3
]);

/* Playback and download providers are separate product surfaces. */
const DOWNLOAD_SOURCE_SITES = new Set([
  "nova_tg",        // NOVA VIP (Arabic / Sub)
  "nova_tg_dub",    // NOVA VIP (English Dub)
  "nova_vip",       // NOVA VIP
  "animedar",       // AnimeDar
  "anime4up2_hard", // AD 1 — أنمي فور أب (مدمج)
  "animerift_cr2",     // CR2 — ترجمة عربية مدمجة (MP4 مباشر)
  "animerift_cr2_dub", // CR2 DUB — دبلجة عربية (MP4 مباشر)
  "animerift_bbz",     // NV — HLS مباشر من الهاتف
  "animewitcher",   // AW
  "sanime",         // SA
  "animeify",       // AF — direct MediaFire/FileMoon sources
  "anifox",         // FX
  "anime4up2",      // AD 2 — HLS + ترجمة خارجية منفصلة
  "kawaii",         // KW — HLS/MP4 + ترجمة خارجية منفصلة
  "megaplay",       // MP — HLS + ترجمة خارجية منفصلة
  "reflix",         // RE — HLS + ترجمة خارجية منفصلة
  "donghua_ax",     // DX 1 — دونغهوا + ترجمة عربية خارجية
  "donghua_ak",     // DX 2 — دونغهوا + ترجمة عربية خارجية
  "donghua_ds",     // DX 3 — دونغهوا + ترجمة عربية خارجية
]);

function subtitlesDisabledForSite(site?: string): boolean {
  return SUBTITLE_DISABLED_SITES.has(String(site || "").trim().toLowerCase());
}

/* ── Site → 2-letter tag (mirrors web SCRAPER_DEFS tags exactly) ── */
const SITE_TAG: Record<string, string> = {
  shahiid: "SH", animelek: "EK", animedar: "AD", okanime: "OK",
  ristoanime: "RS", animeify: "AF", animeday: "DY", arabseed: "AR",
  mycima: "MC", topcinemaa: "TC",
  nova_tg: "VIP", nova_tg_dub: "VIP EN", nova_vip: "VIP", animewitcher: "AW", anime4up2_hard: "AD 1", anime4up2: "AD 2", kawaii: "KW", megaplay: "MP", megaplay_dub: "MP DUB", reflix: "RE", reflix_dub: "RE DUB", reanime: "RE", anineko: "AN",
  animekai: "AK",
  vidlink_anim: "VL", vidfast: "VF",
  animetime: "AT", animepahe: "AP", dulo_anim: "DL",
  faselhd_db: "FH",
  notorrent: "NO", sanime: "SA", anipm: "PM", anslayer: "AS",
  akwam: "AQ",
  anivexa_animegg: "GG", anivexa_anidbapp: "DB", anivexa_2dhive: "2D",
  anivexa_anibd: "BD", anivexa_senshi: "SE", anivexa_kaa: "KA",
  animerift_cr2: "AX", animerift_bbz: "NV", animerift_cr2_dub: "AX",
  donghua_ax: "DX 1", donghua_ak: "DX 2", donghua_ds: "DX 3",
};

/* ── اسم عرض لكل موقع في منتقي المصادر ── */
const SITE_LABEL: Record<string, string> = {
  nova_tg: "NOVA VIP", nova_tg_dub: "NOVA VIP (إنجليزي)", nova_vip: "NOVA VIP", kawaii: "Kawaii", megaplay: "MegaPlay", megaplay_dub: "MegaPlay (إنجليزي)", reflix: "ReAnime", reflix_dub: "ReAnime (إنجليزي)", reanime: "ReAnime", animekai: "AnimeKai",
  animerift_cr2: "AX", animerift_bbz: "NV", animerift_cr2_dub: "AX (مدبلج عربي)",
  animewitcher: "AnimeWitcher",
  anineko: "AniNeko",
  dulo_anim: "Dulo",
  anikototv: "AniKotoTV", mitanime: "MITanime", vidfast: "VidFast",
  animepahe: "AnimePahe", shahiid: "Shahiid", animelek: "Animelek",
  animedar: "أنمي فور أب", okanime: "OkAnime", ristoanime: "RistoAnime",
  animeify: "AnimeIfy", animeday: "AnimeDay", arabseed: "ArabSeed",
  anime4up2_hard: "أنمي فور أب (مدمج)", anime4up2: "أنمي فور أب (خارجي)", mycima: "MyCima", topcinemaa: "TopCinema",
  faselhd_db: "FaselHD", animetime: "AnimeTime",
  notorrent: "Notorrent", sanime: "SAnime", anipm: "AniPm", anslayer: "AnimeSlayer",
  akwam: "Akwam",
  anivexa_anikoto: "AniKoto", anivexa_animegg: "AnimeGG",
  anivexa_anidbapp: "AniDB App", anivexa_2dhive: "2dhive",
  anivexa_anibd: "AniBD", anivexa_senshi: "Senshi",
  anivexa_kaa: "Kickassanime",
};
function getSiteTag(site: string): string {
  return SITE_TAG[site] || site.slice(0, 2).toUpperCase();
}

/* ── وصف قصير لكل مصدر في شبكة الاختيار (يطابق نظام الويب) ── */
const SITE_DESC: Record<string, string> = {
  nova_tg: "سيرفر NOVA الخاص · بث وتحميل مباشر", nova_tg_dub: "دبلجة إنجليزية · سيرفر NOVA الخاص", nova_vip: "سيرفر NOVA الخاص · بث وتحميل مباشر", kawaii: "1080p · مباشر", megaplay: "HLS · صوت خام · ترجمة Kawaii", megaplay_dub: "دبلجة إنجليزية · ترجمة عربية", reflix: "HLS · صوت خام · ترجمة Kawaii", reflix_dub: "دبلجة إنجليزية · ترجمة عربية", reanime: "HLS · صوت خام · ترجمة Kawaii",
  anineko: "HLS · متعدد الجودات", animekai: "HLS · ياباني + ترجمة",
  animerift_cr2: "ترجمة عربية مدمجة · MP4 مباشر",
  animerift_bbz: "ترجمة عربية مدمجة · HLS مباشر",
  animerift_cr2_dub: "دبلجة عربية · MP4 مباشر",
  animewitcher: "PD/ST · مباشر",
  dulo_anim: "ياباني/إنجليزي · HLS مباشر",
  vidlink_anim: "ياباني مترجم · مباشر",
  mitanime: "ياباني مترجم · مباشر", vidfast: "TMDB · HLS · متعدد الخوادم",
  animepahe: "ياباني مترجم · HLS نظيف", anipm: "ياباني مترجم · 37 سيرفر/حلقة",
  shahiid: "عربي مدبلج / مترجم", animelek: "عربي مدبلج / مترجم",
  animedar: "عربي مترجم", okanime: "عربي مترجم",
  ristoanime: "عربي مترجم · MP4 مباشر", animeify: "عربي · ميغا",
  animeday: "عربي مدبلج · HLS مباشر", arabseed: "عربي مدبلج/مترجم · MP4",
  anime4up2_hard: "ترجمة عربية مدمجة", anime4up2: "ترجمة آلية خارجية", mycima: "عربي مترجم · HLS/فيديو",
  topcinemaa: "عربي مترجم · HLS/فيديو",
  faselhd_db: "عربي مترجم · GitHub DB", animetime: "عربي مترجم · مباشر",
  notorrent: "IMDB · مصادر متعددة", sanime: "عربي مدبلج/مترجم · MP4",
  anslayer: "مشغلات خارجية · MixDrop/MediaFire",
  akwam: "عربي مترجم · MP4 مباشر",
  anivexa_mkissa: "HLS · صوت خام",
  anivexa_anikoto: "HLS · صوت خام", anivexa_animegg: "HLS · صوت خام",
  anivexa_anidbapp: "HLS · صوت خام", anivexa_2dhive: "HLS · صوت خام",
  anivexa_anibd: "HLS · صوت خام", anivexa_senshi: "HLS · صوت خام",
  anivexa_kaa: "HLS · صوت خام",
};
function getSiteDesc(site: string): string {
  return SITE_DESC[site] || "";
}

/* Sources disabled by product policy. AniNeko is supported through the
   full VPS HLS proxy, so it must remain available on mobile. */
const BLOCKED_SOURCE_SITES = new Set([
  "hianime", "hi",
  "consumet_reanime",
  "consumet_gogo", "gg",
  "animedar", "ad",
  "animekai", "ak",
  "anineko", "an",
  "anslayer", "as",
  "anifox", "fx",
  "anime4up2", "ad 2",
  "anime4up2_hard", "ad 1",
  "sanime", "sa",
  "animeify", "af",
]);
function isBlockedSource(src: Pick<Src, "site">): boolean {
  return BLOCKED_SOURCE_SITES.has(String(src.site || "").trim().toLowerCase());
}

/* ── Quality helpers ── */
const QUALITY_STYLE: Record<Quality, { dot: string; badge: string; border: string; text: string }> = {
  "1080p FHD": { dot: "#D4AF37", badge: "rgba(212,175,55,0.10)", border: "rgba(212,175,55,0.26)", text: "#E6C76B" },
  "720p HD":   { dot: "#E4E6EB", badge: "rgba(255,255,255,0.07)", border: "rgba(255,255,255,0.16)", text: "#E4E6EB" },
  "480p SD":   { dot: "#60a5fa", badge: "rgba(96,165,250,0.09)", border: "rgba(96,165,250,0.22)", text: "rgba(147,197,253,0.92)" },
  "360p SD":   { dot: "#94a3b8", badge: "rgba(148,163,184,0.07)", border: "rgba(148,163,184,0.16)", text: "rgba(148,163,184,0.70)" },
};
const Q_SHORT: Record<Quality, string> = { "1080p FHD": "FHD", "720p HD": "HD", "480p SD": "480", "360p SD": "360" };
const Q_LABEL: Record<Quality, string> = {
  "1080p FHD": "جودة عالية جداً · FHD 1080",
  "720p HD":   "جودة عالية · HD 720",
  "480p SD":   "جودة متوسطة · SD 480",
  "360p SD":   "جودة منخفضة · SD 360",
};

function getSrcQuality(s: Src): Quality {
  const rank = s.qualityRank ?? 0;
  /* The API's explicit quality is authoritative.  Looking at the proxy URL
     first can misread a quality token inside an encoded upstream URL and make
     the player run a different tier than the row the user selected. */
  const explicit = String(s.quality || "").toLowerCase();
  if (/(?:2160|1440|1080)\s*p?/.test(explicit) || /\bfhd\b|full[ ._-]*hd/.test(explicit)) return "1080p FHD";
  if (/(?:720)\s*p?/.test(explicit)) return "720p HD";
  if (/(?:480)\s*p?/.test(explicit)) return "480p SD";
  if (/(?:360)\s*p?/.test(explicit)) return "360p SD";
  if (/(?<!f)\bhd\b/.test(explicit)) return "720p HD";
  if (/\bsd\b/.test(explicit)) return "360p SD";

  const text = `${s.label || ""} ${s.name || ""} ${s.url || ""} ${s.directUrl || ""}`.toLowerCase();
  const pixels = text.match(/(?:^|[^0-9])(2160|1440|1080|720|480|360)(?:p)?(?:[^0-9]|$)/)?.[1];
  const height = pixels ? Number(pixels) : 0;
  if (height >= 1080 || /\bfhd\b|\bfull[ ._-]*hd\b/.test(text)) return "1080p FHD";
  if (height >= 720) return "720p HD";
  if (height >= 480) return "480p SD";
  if (height >= 360) return "360p SD";
  if (/\bhd\b/.test(text)) return "720p HD";
  if (/\bsd\b/.test(text)) return "360p SD";
  if (rank >= 13) return "1080p FHD";
  if (rank >= 9)  return "720p HD";
  if (rank >= 7)  return "480p SD";
  return "360p SD";
}
function isDirectPlayable(s: Src): boolean {
  if (s.isEmbed) return false;
  /* fetch-source may encrypt directUrl while retaining the readable internal
     proxy in url. Validate the URL the player can actually consume. */
  const playableUrl = getPlayUrl(s);
  const url = playableUrl.toLowerCase();
  if (!isValidSourceUrl(playableUrl)) return false;
  if (url.includes("mega.nz") || url.includes("mega.co.nz")) return false;
  // mp4upload: HEVC codec — يُشغَّل بدون صوت/صورة على أغلب الأجهزة
  if (url.includes("mp4upload")) return false;
  return true;
}
function isEmbedSrc(s: Src): boolean {
  if (!s.isEmbed) return false;
  const url = (s.directUrl || s.url || "").toLowerCase();
  // vidmoly و mega → عرض داخل WebView
  return url.includes("mega.nz") || url.includes("mega.co.nz") || url.includes("vidmoly");
}
function isMobilePlayable(s: Src): boolean {
  if (Platform.OS !== "web") {
    if (isDirectStreamActive() && s.clientExtract?.embedUrl && isValidSourceUrl(s.clientExtract.embedUrl)) return true;
    return isDirectPlayable(s) || (needsHiddenResolve(s) && isValidSourceUrl(getPlayUrl(s)));
  }
  return isDirectPlayable(s) || (Boolean(s.isEmbed) && isValidSourceUrl(getPlayUrl(s)));
}
function getPlayUrl(s: Src): string {
  const siteKey = String(s.site || "").trim().toLowerCase();
  const isVpsSite = VPS_ONLY_SITES.has(siteKey) || siteKey.startsWith("nova_tg") || siteKey.startsWith("nova_vip");
  /* In fixed direct mode, prefer an unencrypted direct external CDN URL on direct-eligible sites
     so KW/MP/RE/AD2/MediaFire/Pixeldrain play directly from the phone with 0% VPS load. */
  if (isDirectStreamActive() && !isVpsSite) {
    const directCandidate = [s.directUrl, s.url].find(
      (value): value is string =>
        typeof value === "string" && /^https?:\/\//i.test(value.trim()) && !isOwnVpsProxyUrl(value),
    );
    if (directCandidate) return directCandidate;
  }
  /* Mobile responses may contain an encrypted directUrl plus an unencrypted
     /api/... URL in `url`. Prefer the readable proxy URL or the player receives
     the ciphertext and silently fails. */
  const candidates = [s.url, s.directUrl].filter((value): value is string => !!value);
  const readableProxy = candidates.find((value) =>
    /\/api\/(?:anime|animation)\/(?:hls|video)-proxy/i.test(value)
    && /[?&]url=(?:https?%3A|https?:\/\/)/i.test(value),
  );
  if (readableProxy) return readableProxy;
  if (s.url?.startsWith("/api/")) return s.url;
  if (s.directUrl?.startsWith("/api/")) return s.directUrl;
  return s.directUrl || s.url || "";
}

function isValidSourceUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.startsWith("/") ? `https://nova.local${url}` : url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * استخراج Referer/Origin من رابط proxy (hls-proxy أو video-proxy).
 * يُمرَّران لـ ExoPlayer/AVPlayer كـ HTTP headers مع كل طلب.
 * بدون هذه الـ headers يعيد CDN 403 لأن الطلب يبدو من مصدر مجهول.
 */
function extractProxyHeaders(url: string): Record<string, string> | undefined {
  if (!url) return undefined;
  /* روابط VPS proxy — ref الخاص بها hex مشفَّر وليس URL حقيقي؛ تخطَّها */
  if (url.includes("/api/anime/") || url.includes("/api/animation/")) return undefined;
  try {
    const fullUrl = url.startsWith("/") ? `http://x.com${url}` : url;
    const u = new URL(fullUrl);
    const ref = u.searchParams.get("ref");
    if (!ref) return undefined;
    let origin = "";
    try { origin = new URL(ref).origin; } catch {}
    return origin ? { Referer: ref, Origin: origin } : { Referer: ref };
  } catch {
    return undefined;
  }
}

function resolveUrl(url: string | undefined, base: string): string {
  if (!url) return "";
  return url.startsWith("/") ? base + url : url;
}

/**
 * يضمن أن رابط الفيديو يمرّ عبر VPS proxy لضمان التوافق مع ExoPlayer/AVPlayer.
 * إذا كان الرابط بالفعل عبر /api/ → يتركه كما هو.
 * إذا كان رابطاً مباشراً للـ CDN → يلفّه في hls-proxy أو video-proxy.
 */
function ensureVpsProxy(
  url: string,
  headers: Record<string, string> | undefined,
  base: string,
  hlsHint = false,
): string {
  if (!url) return url;
  try {
    const parsed = new URL(url, base);
    const baseOrigin = new URL(base).origin;
    const isOwnStreamingRoute =
      parsed.origin === baseOrigin &&
      /^\/api\/(?:anime|animation)\//i.test(parsed.pathname);
    if (isOwnStreamingRoute) {
      parsed.searchParams.delete("directSegs");
      parsed.searchParams.delete("directsegs");
      return parsed.toString();
    }
  } catch {}
  const ref = headers?.Referer || headers?.referer || "";
  const isHls = hlsHint || /\.(m3u8)(\?|$)|\/hls\/|\/playlist\//i.test(url);
  if (isHls) {
    return ref
      ? `${base}/api/anime/hls-proxy?url=${encodeURIComponent(url)}&ref=${encodeURIComponent(ref)}`
      : `${base}/api/anime/hls-proxy?url=${encodeURIComponent(url)}`;
  }
  if (ref) {
    return `${base}/api/anime/video-proxy?url=${encodeURIComponent(url)}&ref=${encodeURIComponent(ref)}`;
  }
  return `${base}/api/anime/video-proxy?url=${encodeURIComponent(url)}`;
}

/* Kawaii signed media must be fetched by the VPS with the provider Referer.
   Older API/cache rows can still contain the raw CDN URL, so normalize those
   rows on mobile before they reach ExoPlayer. */
const KAWAII_MOBILE_CDN_HOSTS = new Set([
  "cdn.momentoai.dev",
  "video.kawaii-anime.com",
  "cdn.mewstream.buzz",
  "hls.krussdomi.com",
  "bl.krussdomi.com",
  "cdn.watching.onl",
  "cdn.imgnex.top",
  "cdn.kryntal.top",
  "fetch.nexabloom.top",
  "fetch1.nexabloom.top",
]);

function isKawaiiMobileCdnUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase();
    const trusted = KAWAII_MOBILE_CDN_HOSTS.has(host) ||
      host.endsWith(".kawaii-anime.com") ||
      host.endsWith(".momentoai.dev") ||
      host === "mewstream.buzz" ||
      host.endsWith(".mewstream.buzz") ||
      host === "nexabloom.top" ||
      host.endsWith(".nexabloom.top") ||
      host === "krussdomi.com" ||
      host.endsWith(".krussdomi.com") ||
      host.endsWith(".imgnex.top") ||
      host.endsWith(".watching.onl") ||
      host.endsWith(".kryntal.top");
    const signed = parsed.searchParams.has("md5") && (
      parsed.searchParams.has("expires") ||
      parsed.searchParams.has("expire") ||
      parsed.searchParams.has("exp") ||
      parsed.searchParams.has("validto")
    );
    return trusted || (signed && /^(cdn|video)([.-][a-z0-9-]+)*\./i.test(host));
  } catch {
    return false;
  }
}

function normalizeKawaiiMobileSource(source: Src, base: string): Src {
  if (isDirectStreamActive()) return source;
  if (String(source.site || "").toLowerCase() !== "kawaii") return source;

  const candidates = [source.rawUrl, source.url, source.directUrl]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .map(value => {
      try {
        const parsed = new URL(value, base);
        if (/^\/api\/(?:anime|animation)\/(?:video|hls|seg)-proxy$/i.test(parsed.pathname)) {
          return parsed.searchParams.get("url") || value;
        }
      } catch {}
      return value;
    });
  const rawUrl = candidates.find((value) => {
    try {
      return isKawaiiMobileCdnUrl(value);
    } catch {
      return false;
    }
  });
  if (!rawUrl) return source;

  let host = "";
  try { host = new URL(rawUrl).hostname.toLowerCase(); } catch {}
  /* Kawaii has historically mislabeled some signed MP4 responses as HLS.
     The media URL is authoritative, matching the web player and API. */
  const sourceType = String(
    (source as Src & { directType?: string; type?: string }).directType ||
    (source as Src & { type?: string }).type ||
    "",
  ).toLowerCase();
  const explicitMp4 = /\.mp4(?:[?#]|$)/i.test(rawUrl);
  const isHls = !explicitMp4 && (
    sourceType === "hls" ||
    sourceType === "m3u8" ||
    /\.m3u8(?:[?#]|$)/i.test(rawUrl) ||
    /\/(?:hls|playlist)(?:\/|[?#]|$)/i.test(rawUrl)
  );
  const referer =
    host === "krussdomi.com" || host.endsWith(".krussdomi.com")
      ? "https://krussdomi.com/"
      : host === "mewstream.buzz" || host.endsWith(".mewstream.buzz") || host === "nexabloom.top" || host.endsWith(".nexabloom.top")
        ? "https://megaplay.buzz/"
        : source.headers?.Referer || "https://kawaiianime.cc/";
  const proxyPath = isHls ? "/api/anime/hls-proxy" : "/api/anime/video-proxy";
  const proxyUrl = `${base}${proxyPath}?url=${encodeURIComponent(rawUrl)}&ref=${encodeURIComponent(referer)}`;

  return {
    ...source,
    url: proxyUrl,
    directUrl: proxyUrl,
    rawUrl,
    directType: isHls ? "hls" : "mp4",
    corsOk: false,
    headers: {
      ...(source.headers || {}),
      Referer: referer,
      Origin: new URL(referer).origin,
    },
  };
}

function isHlsMediaUrl(url: string): boolean {
  return /\.m3u8(?:[?#]|$)|\/api\/anime\/hls-proxy|\/(?:hls|playlist)(?:\/|$)/i.test(url);
}

/* HLS is a playlist, not an MP4. Route only HLS through the VPS converter;
   direct MP4/proxy streams remain resumable downloads. Subtitles stay sidecars. */
function buildEmbeddedDownloadUrl(
  site: string,
  mediaUrl: string,
  subtitleUrl: string | undefined,
  base: string,
  isHlsHint = false,
): string {
  // Extensionless HLS (e.g. tg-stream) must still route to conversion,
  // otherwise the manager downloads playlist text as if it were MP4.
  const needsConversion = isHlsHint || isHlsMediaUrl(mediaUrl);
  if (!needsConversion) return mediaUrl;
  const query = new URLSearchParams({
    site,
    url: mediaUrl,
  });
  if (subtitleUrl) {
    query.set("subtitleUrl", subtitleUrl);
  }
  return `${base}/api/anime/download-mp4?${query.toString()}`;
}

/* Web's canonical Arabic subtitle policy: KW supplies the track for the
   Japanese raw-audio providers AN/AK/MP as well as for KW itself. */
const KAWAII_SUBTITLE_SITES = new Set(["kawaii", "anineko", "animekai", "megaplay", "megaplay_dub", "reflix", "reflix_dub", "reanime"]);
const ENGLISH_DUB_SITES = new Set(["reflix_dub", "megaplay_dub", "nova_tg_dub"]);
const ARABIC_DUB_SITES = new Set(["animerift_cr2_dub"]);
const DOWNLOAD_SUBTITLE_SITES = KAWAII_SUBTITLE_SITES;

/**
 * Alternate already-resolved servers for the same episode, handed to the
 * download manager so a dead/slow source automatically falls through to
 * the next server (keeping partial progress) instead of failing outright.
 * Order and identity of the server list itself are untouched.
 */
function buildDownloadFallbackSources(
  allSources: Src[],
  currentSite: string,
  quality: Quality,
  base: string,
  subtitleUrl: string | undefined,
): Array<{ url: string; hlsManifestUrl?: string; headers?: Record<string, string>; site?: string }> {
  const seenSites = new Set<string>([String(currentSite || "").toLowerCase()]);
  const ordered = [...allSources].sort((a, b) => {
    const aq = getSrcQuality(a) === quality ? 0 : 1;
    const bq = getSrcQuality(b) === quality ? 0 : 1;
    return aq - bq;
  });
  const fallbacks: Array<{ url: string; hlsManifestUrl?: string; headers?: Record<string, string>; site?: string }> = [];
  const currentKey = String(currentSite || "").toLowerCase();
  const currentIsDub = ENGLISH_DUB_SITES.has(currentKey) || ARABIC_DUB_SITES.has(currentKey);
  const currentIsVip = currentKey.startsWith("nova_");
  for (const candidate of ordered) {
    const site = String(candidate.site || "").trim();
    const siteKey = site.toLowerCase();
    if (!site || seenSites.has(siteKey)) continue;
    // Fallbacks must be approved download servers, same quality (partial
    // progress is kept across the switch), same audio/subtitle family,
    // and never silently spend VPS bandwidth on VIP for a phone source.
    if (!DOWNLOAD_SOURCE_SITES.has(siteKey)) continue;
    if (getSrcQuality(candidate) !== quality) continue;
    if (!currentIsDub && (ENGLISH_DUB_SITES.has(siteKey) || ARABIC_DUB_SITES.has(siteKey))) continue;
    if (!currentIsVip && siteKey.startsWith("nova_")) continue;
    if (!isDirectPlayable(candidate)) continue;
    seenSites.add(siteKey);
    const rawUrl = getPlayUrl(candidate);
    if (!rawUrl) continue;
    const headers = candidate.headers || extractProxyHeaders(rawUrl);
    const directMp4 = resolveDirectInternalMp4Download({
      url: rawUrl,
      rawUrl: candidate.rawUrl,
      directUrl: candidate.directUrl,
      directType: candidate.directType,
      site,
      deliveryMode: candidate.deliveryMode,
      headers,
      baseUrl: base,
    });
    if (directMp4.isDirect && directMp4.url) {
      fallbacks.push({ url: directMp4.url, headers: directMp4.headers, site });
    } else {
      const cleanResolved = resolveUrl(rawUrl, base);
      const proxyUrl = ensureVpsProxy(cleanResolved, headers, base, candidate.directType === "hls");
      const isHlsDownload = candidate.directType === "hls" || isHlsMediaUrl(proxyUrl) || isHlsMediaUrl(cleanResolved);
      fallbacks.push({
        url: (DOWNLOAD_SUBTITLE_SITES.has(site) || isHlsDownload)
          ? buildEmbeddedDownloadUrl(site, proxyUrl, subtitleUrl, base, isHlsDownload)
          : proxyUrl,
        hlsManifestUrl: isHlsDownload ? (cleanResolved || proxyUrl) : undefined,
        headers,
        site,
      });
    }
    if (fallbacks.length >= 4) break;
  }
  return fallbacks;
}


function normalizeProviderSubtitleUrl(
  site: string,
  url: string | undefined,
  base: string,
): string | undefined {
  if (!url) return undefined;
  const resolved = resolveUrl(url, base);
  if (!KAWAII_SUBTITLE_SITES.has(site)) return resolved;
  if (
    resolved.includes("/api/anime/translate-vtt") ||
    resolved.includes("/api/anime/proxy-text") ||
    resolved.includes("dl.opensubtitles.org") ||
    resolved.includes("dmcdn.net")
  ) {
    return resolved;
  }
  return `${base}/api/anime/proxy-text?url=${encodeURIComponent(resolved)}&ref=${encodeURIComponent("https://kawaiianime.cc/")}`;
}

function normalizeKawaiiSubtitleUrl(url: string | undefined, base: string): string | undefined {
  return normalizeProviderSubtitleUrl("kawaii", url, base);
}

/**
 * Reusable subtitle lookup for both the background metadata load and the
 * download button. The button can be pressed before the effect completes.
 */
async function fetchArabicSubtitleUrl(
  animeId: string,
  ep: number,
  base: string,
  title: string,
  english: string,
  signal?: AbortSignal,
  externalSource?: string,
): Promise<string | undefined> {
  // 1. Priority: Human-translated Arabic subtitle directly from OpenSubtitles on phone (0% VPS load)
  try {
    const osMatch = await fetchHumanArabicSubtitleFromOpenSubtitles({
      title,
      englishTitle: english,
      episode: ep,
      signal,
    });
    if (osMatch?.url && osMatch.isHuman) {
      return osMatch.url;
    }
  } catch {
    /* Fall through to provider/machine translation */
  }
  try {
    const response = await secureFetch(
      `${base}/api/anime/kawaii-meta?anilistId=${encodeURIComponent(animeId)}&ep=${ep}` +
      (externalSource ? `&src=${encodeURIComponent(externalSource)}` : "") +
      `&title=${encodeURIComponent(title)}&english=${encodeURIComponent(english)}`,
      { signal, headers: { Accept: "application/json" } },
    );
    if (!response.ok) return undefined;
    const data = await response.json() as {
      arabicSubUrl?: unknown;
      englishSubUrl?: unknown;
      subtitleRef?: unknown;
    };
    const rawArabic = typeof data.arabicSubUrl === "string" ? data.arabicSubUrl : "";
    const rawEnglish = typeof data.englishSubUrl === "string" ? data.englishSubUrl : "";
    const raw = rawArabic || rawEnglish;
    if (!raw) return undefined;
    const subtitleRef = typeof data.subtitleRef === "string" && data.subtitleRef
      ? data.subtitleRef
      : "https://kawaiianime.cc/";
    const proxied = raw.includes("/api/anime/translate-vtt") || raw.includes("/api/anime/proxy-text")
      ? resolveUrl(raw, base)
      : `${base}/api/anime/proxy-text?url=${encodeURIComponent(raw)}&ref=${encodeURIComponent(subtitleRef)}`;
    if (!proxied) return undefined;
    return rawArabic
      ? proxied
      : `${base}/api/anime/translate-vtt?url=${encodeURIComponent(proxied)}&from=en&to=ar`;
  } catch {
    return undefined;
  }
}

/* ── مصادر تُشغَّل native مباشرةً عبر RiftPlayer (seg-proxy يُعيد روابط مطلقة الآن) ── */

/* ── قائمة المصادر المعتمدة — الصفوف لا تظهر إلا بعد نتيجة mode=check ── */
type QualityKey = "1080p" | "720p" | "480p" | "360p";

const STATIC_PICKER: Record<QualityKey, { site: string; name: string; tag: string }[]> = {
  "1080p": [
    { site: "animerift_cr2",     name: "AX",                 tag: "AX" },
    { site: "animerift_bbz",     name: "NV",                 tag: "NV" },
    { site: "animerift_cr2_dub", name: "AX (مدبلج عربي)",   tag: "AX" },
    { site: "animewitcher",   name: "AnimeWitcher",       tag: "AW" },
    { site: "animeify",       name: "أنمي فاي",          tag: "AF" },
    { site: "sanime",         name: "سـAnime",            tag: "SA" },
    { site: "anifox",         name: "ANIFOX",             tag: "FX" },
    { site: "anime4up2_hard", name: "أنمي فور أب (مدمج)", tag: "AD 1" },
    { site: "anime4up2",      name: "أنمي فور أب (خارجي)", tag: "AD 2" },
    { site: "kawaii",         name: "كواي أنمي",          tag: "KW" },
    { site: "megaplay",       name: "MegaPlay",           tag: "MP" },
    { site: "reflix",         name: "ReAnime",            tag: "RE" },
    { site: "reflix_dub",     name: "ReAnime (إنجليزي)",  tag: "RE DUB" },
    { site: "megaplay_dub",   name: "MegaPlay (إنجليزي)", tag: "MP DUB" },
    { site: "donghua_ax",     name: "DX 1",               tag: "DX 1" },
    { site: "donghua_ak",     name: "DX 2",               tag: "DX 2" },
    { site: "donghua_ds",     name: "DX 3",               tag: "DX 3" },
  ],
  "720p": [
    { site: "animerift_cr2",     name: "AX",                 tag: "AX" },
    { site: "animerift_bbz",     name: "NV",                 tag: "NV" },
    { site: "animerift_cr2_dub", name: "AX (مدبلج عربي)",   tag: "AX" },
    { site: "animewitcher",   name: "AnimeWitcher",       tag: "AW" },
    { site: "animeify",       name: "أنمي فاي",          tag: "AF" },
    { site: "sanime",         name: "سـAnime",            tag: "SA" },
    { site: "anifox",         name: "ANIFOX",             tag: "FX" },
    { site: "anime4up2_hard", name: "أنمي فور أب (مدمج)", tag: "AD 1" },
    { site: "anime4up2",      name: "أنمي فور أب (خارجي)", tag: "AD 2" },
    { site: "megaplay",       name: "MegaPlay",           tag: "MP" },
    { site: "reflix",         name: "ReAnime",            tag: "RE" },
    { site: "reflix_dub",     name: "ReAnime (إنجليزي)",  tag: "RE DUB" },
    { site: "megaplay_dub",   name: "MegaPlay (إنجليزي)", tag: "MP DUB" },
    { site: "donghua_ax",     name: "DX 1",               tag: "DX 1" },
    { site: "donghua_ak",     name: "DX 2",               tag: "DX 2" },
    { site: "donghua_ds",     name: "DX 3",               tag: "DX 3" },
  ],
  "480p": [
    { site: "animerift_cr2",     name: "AX",                 tag: "AX" },
    { site: "animerift_bbz",     name: "NV",                 tag: "NV" },
    { site: "animerift_cr2_dub", name: "AX (مدبلج عربي)",   tag: "AX" },
    { site: "animewitcher",   name: "AnimeWitcher",       tag: "AW" },
    { site: "animeify",       name: "أنمي فاي",          tag: "AF" },
    { site: "sanime",         name: "سـAnime",            tag: "SA" },
    { site: "anifox",         name: "ANIFOX",             tag: "FX" },
    { site: "anime4up2_hard", name: "أنمي فور أب (مدمج)", tag: "AD 1" },
    { site: "anime4up2",      name: "أنمي فور أب (خارجي)", tag: "AD 2" },
    { site: "megaplay",       name: "MegaPlay",           tag: "MP" },
    { site: "reflix",         name: "ReAnime",            tag: "RE" },
    { site: "reflix_dub",     name: "ReAnime (إنجليزي)",  tag: "RE DUB" },
    { site: "megaplay_dub",   name: "MegaPlay (إنجليزي)", tag: "MP DUB" },
    { site: "donghua_ax",     name: "DX 1",               tag: "DX 1" },
    { site: "donghua_ak",     name: "DX 2",               tag: "DX 2" },
    { site: "donghua_ds",     name: "DX 3",               tag: "DX 3" },
  ],
  "360p": [
    { site: "animerift_cr2",     name: "AX",                 tag: "AX" },
    { site: "animerift_bbz",     name: "NV",                 tag: "NV" },
    { site: "animerift_cr2_dub", name: "AX (مدبلج عربي)",   tag: "AX" },
    { site: "animewitcher",   name: "AnimeWitcher",       tag: "AW" },
    { site: "animeify",       name: "أنمي فاي",          tag: "AF" },
    { site: "sanime",         name: "سـAnime",            tag: "SA" },
    { site: "anifox",         name: "ANIFOX",             tag: "FX" },
    { site: "anime4up2_hard", name: "أنمي فور أب (مدمج)", tag: "AD 1" },
    { site: "anime4up2",      name: "أنمي فور أب (خارجي)", tag: "AD 2" },
    { site: "megaplay",       name: "MegaPlay",           tag: "MP" },
    { site: "reflix",         name: "ReAnime",            tag: "RE" },
    { site: "reflix_dub",     name: "ReAnime (إنجليزي)",  tag: "RE DUB" },
    { site: "megaplay_dub",   name: "MegaPlay (إنجليزي)", tag: "MP DUB" },
  ],
};
/* 720p first: it is the default starting quality; 1080p stays one tap
   away. Server order inside each quality group is untouched. */
const Q_KEYS: QualityKey[] = ["1080p", "720p", "480p", "360p"];

type AvailabilityHintSlot = {
  serverCount: number;
  name?: string;
  tag?: string;
  qualityRank?: number;
};
type AvailabilityHintRows = Record<string, Partial<Record<QualityKey, AvailabilityHintSlot>>>;
const availabilityHintCache = new Map<string, { expiresAt: number; rows: AvailabilityHintRows }>();
const AVAILABILITY_HINT_TTL_MS = 2 * 60_000;
const AVAILABILITY_HINT_MAX_ENTRIES = 80;

function makeAvailabilityHintKey(
  identity: string | number | undefined,
  title: string,
  english: string,
  format: string,
  year: string | number | undefined,
): string {
  const stableId = String(identity || "").trim();
  const titleKey = `${title}|${english}`.toLowerCase().replace(/\s+/g, " ").trim();
  return `${stableId ? `id:${stableId}` : `title:${titleKey}`}|${format.toUpperCase()}|${year || ""}`;
}

function cloneAvailabilityHintRows(rows: AvailabilityHintRows): AvailabilityHintRows {
  return Object.fromEntries(
    Object.entries(rows).map(([site, qualities]) => [site, { ...qualities }]),
  ) as AvailabilityHintRows;
}

function readAvailabilityHintRows(key: string): AvailabilityHintRows | null {
  const cached = availabilityHintCache.get(key);
  if (!cached) return null;
  if (Date.now() >= cached.expiresAt) {
    availabilityHintCache.delete(key);
    return null;
  }
  availabilityHintCache.delete(key);
  availabilityHintCache.set(key, cached);
  return cloneAvailabilityHintRows(cached.rows);
}

function storeAvailabilityHintRows(key: string, rows: AvailabilityHintRows): void {
  if (!Object.keys(rows).length) return;
  availabilityHintCache.delete(key);
  availabilityHintCache.set(key, {
    expiresAt: Date.now() + AVAILABILITY_HINT_TTL_MS,
    rows: cloneAvailabilityHintRows(rows),
  });
  for (const [entryKey, entry] of availabilityHintCache) {
    if (Date.now() >= entry.expiresAt) availabilityHintCache.delete(entryKey);
  }
  while (availabilityHintCache.size > AVAILABILITY_HINT_MAX_ENTRIES) {
    const oldest = availabilityHintCache.keys().next().value;
    if (!oldest) break;
    availabilityHintCache.delete(oldest);
  }
}

function downloadQualityKey(quality: string): QualityKey {
  if (quality.includes("1080")) return "1080p";
  if (quality.includes("720")) return "720p";
  if (quality.includes("480")) return "480p";
  return "360p";
}

/* أحدث الحلقات تبدأ من كتالوج AnimeSlayer، لكن صفحة المشاهدة تستخدم فحص
   المصادر العام حتى تظهر AW وباقي المصادر المتاحة للحلقة مثل الويب. */
const ANSLAYER_PICKER: Record<QualityKey, { site: string; name: string; tag: string }[]> = {
  "1080p": [{ site: "anslayer", name: "AnimeSlayer", tag: "AS" }],
  "720p":  [{ site: "anslayer", name: "AnimeSlayer", tag: "AS" }],
  "480p": [],
  "360p": [],
};
const PICKER_QUALITY: Record<QualityKey, Quality> = {
  "1080p": "1080p FHD",
  "720p": "720p HD",
  "480p": "480p SD",
  "360p": "360p SD",
};
const Q_KEY_LABEL: Record<QualityKey, string> = {
  "1080p": "1080p",
  "720p":  "720p",
  "480p":  "480p",
  "360p":  "360p",
};
const Q_KEY_SUB: Record<QualityKey, string> = {
  "1080p": "دقة كاملة",
  "720p":  "دقة عالية",
  "480p":  "دقة متوسطة",
  "360p":  "دقة منخفضة",
};

function pickerSlotKey(site: string, quality: QualityKey): string {
  return `${site}::${quality}`;
}

function getAvailabilityQualityKey(row: any): QualityKey | null {
  /* Keep the mobile availability parser aligned with the web parser. The API
     may send "1080p FHD", "FHD 1080", or a provider-specific label instead of
     the compact picker key. */
  const text = `${row?.quality || ""} ${row?.name || ""} ${row?.label || ""}`.toLowerCase();
  if (/(?:2160|1440)\s*p?|\b(?:2k|4k|uhd)\b/.test(text)) return null;
  if (/(?:1080)\s*p?/.test(text) || /\bfhd\b|full[ ._-]*hd/.test(text)) return "1080p";
  if (/(?:720)\s*p?/.test(text)) return "720p";
  if (/(?:480)\s*p?/.test(text)) return "480p";
  if (/(?:360)\s*p?/.test(text)) return "360p";
  if (/(?<!f)\bhd\b/.test(text)) return "720p";
  if (/\bsd\b/.test(text)) return "360p";
  const rank = Number(row?.qualityRank) || 0;
  if (rank >= 13) return "1080p";
  if (rank >= 8) return "720p";
  if (rank >= 7) return "480p";
  return rank > 0 ? "360p" : null;
}

function useWatchStyles() {
  const colors = useColors();
  const d = useMemo(() => createWatchStyles(colors), [colors]);
  return { colors, d };
}

function ServerScanAnimation() {
  const { colors, d } = useWatchStyles();
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [pulse]);

  const scale = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.88, 1.12] });
  const opacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] });

  return (
    <Animated.View style={[d.serverScanAnimation, { transform: [{ scale }], opacity }]}>
      <Ionicons name="radio-outline" size={42} color={colors.accent} />
      <View style={d.serverScanDots}>
        <View style={[d.serverScanDot, { backgroundColor: "#F4F5F8" }]} />
        <View style={[d.serverScanDot, { backgroundColor: colors.success }]} />
        <View style={[d.serverScanDot, { backgroundColor: colors.accent }]} />
      </View>
    </Animated.View>
  );
}

/* Native MP4 replaces animated GIF/WebP rendering. Split into an inner video
   player component so that if Android Media3/ExoPlayer stalls or errors, we
   unmount the native video player immediately (freeing the hardware decoder)
   and render the lightweight Animated fallback with zero memory leak. */
function ServerScanVideoPlayer({ onFallback }: { onFallback: () => void }) {
  const { d } = useWatchStyles();
  const fallbackCalledRef = useRef(false);
  const triggerFallback = useCallback(() => {
    if (fallbackCalledRef.current) return;
    fallbackCalledRef.current = true;
    onFallback();
  }, [onFallback]);

  const player = useVideoPlayer(require("../assets/nova-loading.mp4"), (instance) => {
    instance.loop = true;
    instance.muted = true;
  });

  useEffect(() => {
    let alive = true;
    let lastTime = -1;
    let lastMovedAt = Date.now();
    let nudged = false;

    const safePlay = () => {
      if (!alive) return;
      try { player.play(); } catch {}
    };

    safePlay();

    const statusSub = player.addListener("statusChange", (event: any) => {
      if (!alive) return;
      if (event?.status === "readyToPlay") {
        safePlay();
      } else if (event?.status === "error") {
        triggerFallback();
      }
    });

    const endSub = player.addListener("playToEnd", () => {
      if (!alive) return;
      try {
        player.currentTime = 0;
        player.play();
      } catch {
        triggerFallback();
      }
    });

    const appSub = AppState.addEventListener("change", (nextState) => {
      if (!alive) return;
      if (nextState === "active") {
        lastMovedAt = Date.now();
        safePlay();
      } else {
        try { player.pause(); } catch {}
      }
    });

    /* Watchdog: إذا تجمّد ديكودر الفيديو على أندرويد (إطار ثابت بلا حركة)،
       نحاول إنعاشه مرة واحدة ثم ننتقل للأنيميشن الخفيف ونفكّك المشغّل فوراً. */
    const watchdog = setInterval(() => {
      if (!alive) return;
      if (AppState.currentState && AppState.currentState !== "active") {
        lastMovedAt = Date.now();
        return;
      }
      let ct = 0;
      try {
        const raw = Number(player.currentTime);
        ct = Number.isFinite(raw) ? raw : 0;
      } catch {
        triggerFallback();
        return;
      }
      if (Math.abs(ct - lastTime) > 0.02) {
        lastTime = ct;
        lastMovedAt = Date.now();
        nudged = false;
        return;
      }
      const stalledMs = Date.now() - lastMovedAt;
      if (stalledMs >= 2_500 && !nudged) {
        nudged = true;
        try {
          if (ct > 0 && Number.isFinite(player.duration) && player.duration > 0 && ct >= player.duration - 0.2) {
            player.currentTime = 0;
          }
          player.play();
        } catch {}
      } else if (stalledMs >= 4_500) {
        triggerFallback();
      }
    }, 1_000);

    return () => {
      alive = false;
      clearInterval(watchdog);
      try { statusSub.remove(); } catch {}
      try { endSub.remove(); } catch {}
      try { appSub.remove(); } catch {}
      try { player.pause(); } catch {}
    };
  }, [player, triggerFallback]);

  return (
    <VideoView
      player={player}
      style={d.availabilityGif}
      nativeControls={false}
      contentFit="contain"
      surfaceType={Platform.OS === "android" ? "textureView" : undefined}
      pointerEvents="none"
      accessible={false}
    />
  );
}

function ServerScanGif() {
  const [useFallback, setUseFallback] = useState(false);
  const handleFallback = useCallback(() => setUseFallback(true), []);
  if (useFallback) return <ServerScanAnimation />;
  return (
    <SilentErrorBoundary
      label="ServerScanVideoPlayer"
      fallback={<ServerScanAnimation />}
      onError={handleFallback}
    >
      <ServerScanVideoPlayer onFallback={handleFallback} />
    </SilentErrorBoundary>
  );
}

/* timeout موحّد افتراضي */
// Leave room for the API's slowest provider deadline plus scraper-queue wait.
// Per-provider values below must never force-cancel a request before that.
const SITE_TIMEOUT_MS = 60_000;
const AVAILABILITY_TIMEOUT_MS = 50_000;
const AVAILABILITY_CONNECT_TIMEOUT_MS = 12_000;
const AVAILABILITY_FIRST_CHUNK_TIMEOUT_MS = 12_000;
const AVAILABILITY_IDLE_CHUNK_TIMEOUT_MS = 11_000;
const AVAILABILITY_NO_DATA_STALL_MS = 13_000;
const SITE_TIMEOUT_MAP: Record<string, number> = {
  animerift_cr2:     24_000,
  animerift_bbz:     24_000,
  animerift_cr2_dub: 24_000,
  anifox:       35_000,
  animewitcher: 38_000,
  animeify:     22_000,
  /* Keep this above the backend's 20s SAnime extraction budget. The web
     client uses 28s; mobile must not abort the same repaired source early. */
  sanime:       28_000,
  kawaii:       15_000,
  anineko:      45_000,
  anivexa_anikoto: 32_000, anivexa_animegg: 32_000,
  anivexa_anidbapp: 32_000, anivexa_2dhive: 32_000,
  anivexa_anibd: 32_000, anivexa_senshi: 32_000, anivexa_kaa: 32_000,
};
/* ── Spinning loader ── */
function SpinRing({ size = 36 }: { size?: number }) {
  const { colors } = useWatchStyles();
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
      <View style={[StyleSheet.absoluteFill, { borderRadius: r, borderWidth: 2, borderColor: colors.accentSurface }]} />
      <Animated.View style={[StyleSheet.absoluteFill, { borderRadius: r, borderWidth: 2, borderColor: "transparent", borderTopColor: colors.accent, borderRightColor: colors.accentBorder, transform: [{ rotate }] }]} />
    </View>
  );
}

/* ── Source row: "السيرفر KW" ── */
function SrcRow({ src, idx, onPlay }: { src: Src; idx: number; onPlay: (s: Src) => void }) {
  const { colors, d } = useWatchStyles();
  const q = getSrcQuality(src);
  const qs = QUALITY_STYLE[q];
  const tag = getSiteTag(src.site || "");
  const { tv: tvMode } = useTvMetrics();
  return (
    <Pressable onPress={() => onPlay(src)} focusable={tvMode} nativeFocusOnly
      style={({ focused }) => [d.srcRow, tvMode && tvFocusStyle(focused)]}>
      <View style={[d.srcIcon, { backgroundColor: qs.badge, borderColor: qs.border }]}>
        <Ionicons name="play-circle" size={11} color={qs.text} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={d.srcNum}>
          السيرفر <Text style={d.srcTagInline}>{tag}</Text>
        </Text>
      </View>
      <View style={d.srcRight}>
        <View style={[d.srcQBadge, { backgroundColor: qs.badge, borderColor: qs.border }]}>
          <Text style={[d.srcQText, { color: qs.text }]}>{Q_SHORT[q]}</Text>
        </View>
        <View style={d.srcPlayBtn}>
          <Ionicons name="play" size={10} color={colors.primaryForeground} />
          <Text style={d.srcPlayText}>تشغيل</Text>
        </View>
      </View>
    </Pressable>
  );
}

/* ═══════════════════════════════════════ MAIN SCREEN ═══ */
export default function WatchScreen() {
  const {
    anime, ep, title, english, format, etitle,
    totalEps: totalEpsParam, year, episodes, native, titleAr,
    titles: titlesParam, anslayerId, anilistId, src: srcParam,
    awAnimeId,
    fromLatest, latestSource: latestSourceParam,
    mode, awSeries: awSeriesParam, awSeasonLabel: awSeasonLabelParam,
    awSeasonIndex: awSeasonIndexParam, awSeasons: awSeasonsParam, awKey: awKeyParam,
    autoPlayNext: autoPlayNextParam, autoSite: autoSiteParam, autoQuality: autoQualityParam, isDonghua: isDonghuaParam,
  } = useLocalSearchParams<{
    anime: string; ep: string; title: string; english: string;
    format?: string; etitle?: string; totalEps?: string;
    year?: string; episodes?: string; native?: string; titleAr?: string;
    titles?: string;
    anslayerId?: string; anilistId?: string; src?: string;
    awAnimeId?: string;
    fromLatest?: string; latestSource?: string;
    mode?: string; awSeries?: string; awSeasonLabel?: string;
    awSeasonIndex?: string; awSeasons?: string; awKey?: string;
    autoPlayNext?: string; autoSite?: string; autoQuality?: string; isDonghua?: string;
  }>();
  const insets   = useSafeAreaInsets();
  const router   = useRouter();
  const activePartySession = useActivePartySession();
  const { addToHistory, watchHistory } = useApp();
  const { colors, d } = useWatchStyles();
  const { tv: tvMode } = useTvMetrics();
  const topPad   = insets.top > 0 ? insets.top : (Platform.OS === "ios" ? 44 : 24);

  const titleStr    = safeDecodeURIComponent(title);
  const englishStr  = safeDecodeURIComponent(english);
  const titleArStr  = safeDecodeURIComponent(titleAr);
  const isAwDubbed = mode === "aw-dubbed";
  const isFromLatest = fromLatest === "1";
  const latestSource = String(latestSourceParam || "").trim().toLowerCase();
  const awSeries = safeDecodeURIComponent(awSeriesParam);
  const awSeasonLabelParamValue = safeDecodeURIComponent(awSeasonLabelParam) || "الحلقات";
  const awKey = safeDecodeURIComponent(awKeyParam);
  const awSeasons = useMemo(() => {
    if (!isAwDubbed) return [];
    try {
      const parsed = JSON.parse(safeDecodeURIComponent(awSeasonsParam));
      const valid = Array.isArray(parsed)
        ? parsed
          .filter((season: any) => season && typeof season === "object" && String(season.animeId ?? "").trim())
          .map((season: any) => ({
            label: String(season.label ?? "الحلقات"),
            animeId: String(season.animeId),
          }))
        : [];
      if (valid.length) return valid;
    } catch {}
    return awSeries ? [{ label: awSeasonLabelParamValue, animeId: awSeries }] : [];
  }, [isAwDubbed, awSeasonsParam, awSeries, awSeasonLabelParamValue]);
  const requestedAwSeasonIndex = Math.max(0, Number.parseInt(awSeasonIndexParam || "0", 10) || 0);
  const matchingAwSeasonIndex = awSeasons.findIndex((season) => season.animeId === awSeries);
  const awSeasonIndex = matchingAwSeasonIndex >= 0
    ? matchingAwSeasonIndex
    : Math.min(requestedAwSeasonIndex, Math.max(0, awSeasons.length - 1));
  const awCurrentSeason = awSeasons[awSeasonIndex]
    || { label: awSeasonLabelParamValue, animeId: awSeries };
  const titleVariants = useMemo(() => {
    const values = [titleStr, englishStr, safeDecodeURIComponent(native), titleArStr];
    try {
      const parsed = titlesParam ? JSON.parse(safeDecodeURIComponent(titlesParam)) : [];
      if (Array.isArray(parsed)) values.push(...parsed);
    } catch {}
    return Array.from(new Set(values
      .filter((value): value is string => typeof value === "string" && value.trim().length > 1)
      .map(value => value.trim())));
  }, [titleStr, englishStr, native, titleArStr, titlesParam]);
  const epNum      = parseInt(ep || "1", 10) || 1;
  const playbackTraceId = useMemo(() => createPlaybackTraceId(), [anime, epNum]);
  /* Latest-episode cards carry AniList and AnimeSlayer ids separately.
     Use the explicit AniList id for every MP/KW request. */
  const sourceAnimeId =
    (anilistId && anilistId !== "0" ? anilistId : "") ||
    (anime && anime !== "0" ? anime : "");
  /* Unlinked MAL/Kitsu entry: `anime` is an external id, not AniList.
     Forward src with every server request that carries the id so the
     server guard prevents collisions, and never use it as an AniList id
     in client-side AniList-only lookups. */
  const externalIdSource = normalizeExternalIdSource(srcParam);
  const canonicalAnilistId = externalIdSource ? "" : sourceAnimeId;
  const cover      = useLocalSearchParams<{ cover?: string }>().cover;
  const rawCoverUrl = safeDecodeURIComponent(cover);
  const coverFallbackUri = canonicalAnilistId ? `https://img.anili.st/media/${canonicalAnilistId}` : undefined;
  const coverUrl   = rawCoverUrl || coverFallbackUri || "";
  const historyTotalEps = watchHistory.find(
    (item) => item.animeId === Number(anime) && item.ep === epNum,
  )?.totalEps;
  const [catalogTotalEps, setCatalogTotalEps] = useState<number | undefined>();
  const [isDonghuaOrigin, setIsDonghuaOrigin] = useState(() => isDonghuaParam === "1" || isDonghuaParam === "true");
  const isDonghuaOriginRef = useRef(false);
  isDonghuaOriginRef.current = isDonghuaOrigin;
  const [donghuaSynonyms, setDonghuaSynonyms] = useState<string[]>([]);
  const donghuaSynonymsRef = useRef<string[]>([]);
  donghuaSynonymsRef.current = donghuaSynonyms;
  const [awEpisodeNumbersBySeason, setAwEpisodeNumbersBySeason] =
    useState<Record<string, number[]>>({});
  const [awEpisodesReady, setAwEpisodesReady] = useState(false);

  /* بطاقات «متابعة المشاهدة» القديمة لا تحتوي دائماً على totalEps. جلب
     العدد من AniList عند الحاجة يعيد تفعيل التالي بدون اختراع حد للحلقات. */
  useEffect(() => {
    const id = Number(canonicalAnilistId);
    if (!Number.isInteger(id) || id <= 0) return;
    let cancelled = false;
    const explicit = parseInt(totalEpsParam || "", 10);
    const legacy = parseInt(episodes || "", 10);
    const alreadyHasTotal =
      (Number.isFinite(explicit) && explicit > 0) ||
      (Number.isFinite(legacy) && legacy > 0) ||
      (historyTotalEps !== undefined && Number.isFinite(historyTotalEps) && historyTotalEps > 0);
    anilistQuery<{
      Media?: {
        episodes?: number | null;
        countryOfOrigin?: string | null;
        synonyms?: string[] | null;
        nextAiringEpisode?: { episode?: number | null } | null;
      };
    }>(
      EPISODE_COUNT_QUERY,
      { id },
    )
      .then((data) => {
        if (cancelled) return;
        if (Array.isArray(data?.Media?.synonyms)) {
          const syns = data.Media.synonyms.filter((x): x is string => typeof x === "string");
          donghuaSynonymsRef.current = syns;
          setDonghuaSynonyms(syns);
        }
        setIsDonghuaOrigin(data?.Media?.countryOfOrigin === "CN");
        if (!alreadyHasTotal) {
          const listed = Number(data?.Media?.episodes || 0);
          const airing = Number(data?.Media?.nextAiringEpisode?.episode || 0) - 1;
          const total = Math.max(listed, airing);
          if (total > 0) setCatalogTotalEps(total);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [anime, canonicalAnilistId, episodes, historyTotalEps, totalEpsParam]);


  /* لا نسمح بالتالية عندما لا نملك حداً مؤكداً. شاشة الحلقات تمرر العدد
     الكامل، وسجل المشاهدة يستخدم القيمة المحفوظة أو جلب AniList الاحتياطي. */
  const totalEpsCount = (() => {
    const explicit = parseInt(totalEpsParam || "", 10);
    if (Number.isFinite(explicit) && explicit > 0) return explicit;
    const legacy = parseInt(episodes || "", 10);
    if (Number.isFinite(legacy) && legacy > 0) return legacy;
    if (historyTotalEps !== undefined && Number.isFinite(historyTotalEps) && historyTotalEps > 0) return historyTotalEps;
    return catalogTotalEps;
  })();
  const currentAwEpisodeNumbers = awEpisodeNumbersBySeason[awSeries] || [];
  const awPreviousTarget = useMemo(
    () => isAwDubbed && awEpisodesReady
      ? getAdjacentAwEpisode(awSeasons, awEpisodeNumbersBySeason, awSeasonIndex, epNum, -1)
      : null,
    [isAwDubbed, awEpisodesReady, awSeasons, awEpisodeNumbersBySeason, awSeasonIndex, epNum],
  );
  const awNextTarget = useMemo(
    () => isAwDubbed && awEpisodesReady
      ? getAdjacentAwEpisode(awSeasons, awEpisodeNumbersBySeason, awSeasonIndex, epNum, 1)
      : null,
    [isAwDubbed, awEpisodesReady, awSeasons, awEpisodeNumbersBySeason, awSeasonIndex, epNum],
  );
  const canGoNextEpisode = isAwDubbed
    ? Boolean(awNextTarget)
    : totalEpsCount !== undefined && epNum < totalEpsCount;
  const canGoPrevEpisode = isAwDubbed ? Boolean(awPreviousTarget) : epNum > 1;
  const playerTotalEps = isAwDubbed
    ? Math.max(
      currentAwEpisodeNumbers[currentAwEpisodeNumbers.length - 1] || epNum,
      canGoNextEpisode ? epNum + 1 : epNum,
    )
    : totalEpsCount;
  const displayTitle = englishStr || titleStr || titleArStr;
  const [posterZoomVisible, setPosterZoomVisible] = useState(false);
  const [copyToastText, setCopyToastText] = useState<string | null>(null);
  const copyToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoNextEnabledRef = useRef(true);
  const lastPlayedSlotRef = useRef<{ site: string; quality: QualityKey } | null>(null);
  const playStartedAtRef = useRef(0);
  const prefetchPrevPosRef = useRef(0);
  const autoNextTriggeredKeyRef = useRef<string>("");
  const [autoNextState, setAutoNextState] = useState<"idle" | "attempting" | "fallback" | "cancelled">("idle");
  const [autoNextNotice, setAutoNextNotice] = useState<string | null>(null);

  useEffect(() => {
    void getAutoNextSameServer().then((enabled) => {
      autoNextEnabledRef.current = enabled;
    });
    return subscribeAutoNextSameServer((enabled) => {
      autoNextEnabledRef.current = enabled;
    });
  }, []);

  const handleCopyAnimeTitle = useCallback(() => {
    const target = (displayTitle || titleArStr || titleStr || "").trim();
    if (!target) return;
    void copyTextToClipboard(target).then((ok) => {
      if (!ok) return;
      setCopyToastText("تم نسخ اسم الأنمي إلى الحافظة");
      if (copyToastTimerRef.current) clearTimeout(copyToastTimerRef.current);
      copyToastTimerRef.current = setTimeout(() => setCopyToastText(null), 2200);
    });
  }, [displayTitle, titleArStr, titleStr]);

  const canOpenAnimeDetails = Boolean((!isAwDubbed && (sourceAnimeId || anime)) || (isAwDubbed && awKey));
  const handleOpenAnimeDetails = useCallback(() => {
    if (isAwDubbed) {
      if (awKey) {
        router.push({ pathname: "/aw-dubbed/[key]", params: { key: awKey } } as any);
      }
      return;
    }
    const targetId = String(sourceAnimeId || anime || "").trim();
    if (!targetId) return;
    router.push({
      pathname: "/anime/[id]",
      params: { id: targetId, ...(externalIdSource ? { src: externalIdSource } : {}) },
    } as any);
  }, [isAwDubbed, awKey, sourceAnimeId, anime, externalIdSource, router]);

  const analyticsRef = useRef<ReturnType<typeof startMobileWatchAnalytics> | null>(null);
  const analyticsAnimeKey = anime || awSeries || displayTitle;
  useEffect(() => {
    if (!analyticsAnimeKey) return;
    const tracker = startMobileWatchAnalytics({
      animeId: analyticsAnimeKey,
      episode: epNum,
      title: displayTitle,
      source: isAwDubbed ? "animewitcher-dubbed" : "",
    });
    analyticsRef.current = tracker;
    return () => {
      analyticsRef.current = null;
      tracker.stop();
    };
  }, [analyticsAnimeKey, isAwDubbed, epNum, displayTitle]);

  /* ── State ── */
  const [screen,      setScreen]      = useState<Screen>("picker"); // يبدأ مباشرةً بالـ picker — بدون تشغيل تلقائي
  const [serverSectionTab, setServerSectionTab] = useState<"watch" | "download">("watch");
  useEffect(() => {
    setServerSectionTab("watch");
  }, [anime, epNum]);
  useEffect(() => {
    if (screen !== "embed") return;
    let syntheticPos = 0;
    analyticsRef.current?.markProgress(0);
    const id = setInterval(() => {
      syntheticPos += 5;
      analyticsRef.current?.markProgress(syntheticPos);
    }, 5_000);
    return () => clearInterval(id);
  }, [screen, analyticsAnimeKey, epNum]);
  const onToggleOrientation = useWatchPlayerOrientation(screen === "native" || screen === "embed", tvMode);
  const [sources,     setSources]     = useState<Src[]>([]);
  const [playingSrc,  setPlayingSrc]  = useState<Src | null>(null);
  const [resolvingSrc, setResolvingSrc] = useState<Src | null>(null);
  const activeSlotKeyRef = useRef<string | null>(null);
  const [resumeTime,  setResumeTime]  = useState(0);
  const [resolveFailed, setResolveFailed] = useState(false);
  const [globalSubUrl, setGlobalSubUrl] = useState<string | undefined>();
  const [arEpTitle,   setArEpTitle]   = useState<string | undefined>();
  const [episodeSkipTimes, setEpisodeSkipTimes] = useState<{
    intro?: { start: number; end: number };
    outro?: { start: number; end: number };
  }>({});
  /* بيانات لوحة الحلقات للمترجم/الدونغهوا: عناوين + فلر/فلر جزئي من نفس
     مسار episode-titles الذي تستعمله قائمة الحلقات. تُجلب خلفياً مرة
     واحدة وتُسلَّم دفعة واحدة حتى لا تتبدل القائمة أثناء فتح اللوحة. */
  const [panelEpisodeMeta, setPanelEpisodeMeta] = useState<Record<number, {
    title?: string; filler?: boolean; mixedFiller?: boolean; posterUrl?: string;
  }> | null>(null);
  const panelMetaFetchedForRef = useRef<string>("");
  /* slotStatus: حالة كل مصدر في المنتقي (idle → fetching → ready/failed) */
  const [slotStatus,  setSlotStatus]  = useState<Record<string, "idle" | "fetching" | "ready" | "failed">>({});
  const [pendingAdmSlot, setPendingAdmSlot] = useState<{ site: string; quality: QualityKey; tag: string } | null>(null);
  const [downloadMethodPref, updateDownloadMethodPref] = useDownloadMethodPref();
  /* حالات التنزيل لكل موقع وجودة (site:quality) */
  const [downloadStates,   setDownloadStates]   = useState<Record<string, "idle" | "downloading" | "done" | "error">>({});
  const startingDlKeysRef = useRef<Set<string>>(new Set());
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({});
  const [downloadQueuedKeys, setDownloadQueuedKeys] = useState<Set<string>>(new Set());
  const lastDlSyncSigRef = useRef<string>("");
  const lastDlProgressSigRef = useRef<string>("");
  const lastDlProgressRenderAtRef = useRef<number>(0);
  const dlFetchQueueRef = useRef<Promise<void>>(Promise.resolve());
  /* صفوف يجري جلبها خصيصاً للتنزيل (بدون فتح المشغّل) */
  const [dlFetchingSites,  setDlFetchingSites]  = useState<Set<string>>(new Set());
  const dlFetchingRef = useRef<Set<string>>(new Set());
  /* نتائج الاستعلام المسبق: نفس صفوف المصادر التي يرسلها الخادم للويب */
  type AvailableSlot = {
    serverCount: number;
    name?: string;
    tag?: string;
    qualityRank?: number;
  };
  const [availableSlots, setAvailableSlots] = useState<Record<string, Partial<Record<QualityKey, AvailableSlot>>>>({});
  const availableSlotsRef = useRef(availableSlots);
  useEffect(() => { availableSlotsRef.current = availableSlots; }, [availableSlots]);
  const hasReturnedFromPlayerRef = useRef(false);
  useEffect(() => {
    hasReturnedFromPlayerRef.current = false;
  }, [anime, epNum]);
  const smoothAvailableCount = Object.values(availableSlots).reduce((sum, tiers) => sum + Object.keys(tiers || {}).length, 0);
  useSmoothServerListLayout(smoothAvailableCount, screen === "picker" && !tvMode && !hasReturnedFromPlayerRef.current);
  const [audioModeTab, setAudioModeTab] = useState<"sub" | "ar_dub" | "dub">("sub");
  useEffect(() => {
    setAudioModeTab("sub");
  }, [anime, epNum]);
  const [availabilityDone, setAvailabilityDone] = useState(false);
  const [availabilityError, setAvailabilityError] = useState(false);
  const [availabilityAttempt, setAvailabilityAttempt] = useState(0);

  useEffect(() => {
    if (!isDonghuaOrigin) return;
    setAvailableSlots((curr) => {
      let changed = false;
      const next: typeof curr = {};
      for (const [site, tiers] of Object.entries(curr)) {
        if (isAllowedSlotForDonghua(site)) {
          next[site] = tiers;
        } else {
          changed = true;
        }
      }
      return changed ? next : curr;
    });
    setSources((curr) => {
      const filtered = curr.filter((src) => isAllowedSlotForDonghua(src.site || ""));
      return filtered.length === curr.length ? curr : filtered;
    });
  }, [isDonghuaOrigin]);

  // Check-only Donghua availability probe (same check-first, extract-on-tap lifecycle as Anime!)
  // Streams each found Donghua server (DX 1, DX 2, DX 3) into the picker immediately as it responds.
  useEffect(() => {
    if (Platform.OS === "web" || isAwDubbed || !isDonghuaOrigin) return;
    const ctrl = new AbortController();
    let cancelled = false;
    const publishDonghuaSite = (site: DonghuaSiteKey) => {
      if (cancelled || !isMountedRef.current) return;
      const tag = site === "donghua_ax" ? "DX 1" : site === "donghua_ak" ? "DX 2" : "DX 3";
      setAvailableSlots((curr) => ({
        ...curr,
        // Donghua mirrors prove no quality tier: publish only the 720p
        // default entry instead of inventing 1080p/480p slots.
        [site]: {
          "720p": { serverCount: 1, name: tag, tag, qualityRank: 720 },
        },
      }));
      setSlotStatus((curr) => {
        const next = { ...curr };
        for (const q of ["720p"] as const) {
          const k = pickerSlotKey(site, q);
          next[k] = next[k] || "ready";
        }
        return next;
      });
      setAvailabilityError(false);
      setAvailabilityDone(true);
    };
    void probeDonghuaAvailabilityOnPhone({
      title: titleStr,
      englishTitle: englishStr,
      synonyms: donghuaSynonyms,
      episode: epNum,
      signal: ctrl.signal,
      onSourceReady: publishDonghuaSite,
    }).catch(() => {});
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [isAwDubbed, isDonghuaOrigin, titleStr, englishStr, donghuaSynonyms, epNum, availabilityAttempt]);
  const [showingAvailabilityHints, setShowingAvailabilityHints] = useState(false);
  const availabilityHintKey = `${makeAvailabilityHintKey(
    sourceAnimeId || anime,
    titleStr,
    englishStr,
    format || "",
    year,
  )}|latest:${isFromLatest ? latestSource || "unknown" : "no"}${
    isFromLatest && latestSource === "animewitcher" ? `|aw:${awAnimeId || "unknown"}` : ""
  }`;
  const [watchUnlocked, setWatchUnlocked] = useState(true);
  /* Only the pressed server row is waiting for the ad decision. A single
     boolean here made every server button show a spinner at once. */
  const [watchAdSite, setWatchAdSite] = useState<string | null>(null);
  const { preferredKey, ready: focusMemoryReady, rememberFocus } =
    useTvFocusMemory(`watch-picker:${isAwDubbed ? awSeries : anime || titleStr}:${epNum}`);

  const visiblePickerKeys = useMemo(
    () => Q_KEYS.flatMap((quality) =>
      Object.entries(availableSlots)
        .filter(([site, tiers]) => Boolean(tiers[quality]) && (!isDonghuaOrigin || isAllowedSlotForDonghua(site)))
        .map(([site]) => pickerSlotKey(site, quality)),
    ),
    [availableSlots, isDonghuaOrigin],
  );
  const pickerFocusKey = preferredKey && visiblePickerKeys.includes(preferredKey)
    ? preferredKey
    : null;
  const pickerOpenedAtRef = useRef(Date.now());
  useEffect(() => {
    if (screen === "picker") {
      pickerOpenedAtRef.current = Date.now();
    }
  }, [screen, anime, awSeries, epNum]);

  const abortRef          = useRef<AbortController | null>(null);
  const availabilityAbortRef = useRef<AbortController | null>(null);
  const forceAvailabilityRefreshRef = useRef(false);
  /* siteCtrls: نتتبع AbortController لكل موقع جارٍ جلبه — لضمان إلغاء كل الطلبات عند الخروج */
  const siteCtrls         = useRef<Map<string, AbortController>>(new Map());
  const seenKeys          = useRef(new Set<string>());
  const lastTimeRef       = useRef(0);
  const lastDurationRef   = useRef(0);
  const lastLocalSaveAtRef = useRef(0);
  const lastServerSaveRef = useRef<{ key: string; sec: number; at: number }>({ key: "", sec: -1, at: 0 });
  const screenRef         = useRef<Screen>(screen);
  screenRef.current = screen;
  const saveProgressRef   = useRef<((forceStart?: boolean) => Promise<void>) | null>(null);
  const startedHistoryKeyRef = useRef<string>("");
  const autoMarkedWatchedKeyRef = useRef<string>("");
  const lastHistorySaveAtRef = useRef(0);
  const autoRetriedAvailabilityRef = useRef(false);
  const [scanSlow, setScanSlow] = useState(false);
  const [mangaBridgeInfo, setMangaBridgeInfo] = useState<{
    found: boolean;
    mediaKind?: string;
    manga: { id: string; title: string; cover: string; type: string } | null;
    targetChapter: number | null;
    chapterNote?: string;
  } | null>(null);

  useEffect(() => {
    if (isAwDubbed || !canonicalAnilistId || !Number.isFinite(Number(canonicalAnilistId))) {
      setMangaBridgeInfo(null);
      return;
    }
    let cancelled = false;
    secureFetch(`${getBaseUrl()}/api/anime/${encodeURIComponent(canonicalAnilistId)}/manga-bridge?episode=${epNum}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.found && d?.manga?.id) {
          setMangaBridgeInfo(d);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isAwDubbed, canonicalAnilistId, epNum]);
  const isMountedRef      = useRef(true);
  const fetchEpochRef     = useRef(0);
  const inFlightSitesRef  = useRef<Set<string>>(new Set());
  const fetchedSitesRef   = useRef<Set<string>>(new Set());
  type ProgressivePlayback = {
    fetchKey: string;
    site: string;
    quality?: QualityKey;
    fallbackSources: Src[];
    attemptedKeys: string[];
    retryPending: boolean;
    streamOpen: boolean;
    hasStartedPlayback: boolean;
  };
  const progressivePlaybackRef = useRef<ProgressivePlayback | null>(null);
  /* Rescue budget: timestamps of automatic fallback candidates started
     after playback actually progressed. A stall -> fallback -> brief
     play -> stall cycle recreates native decoding each time and can
     kill low-RAM phones silently; stop at the picker instead. */
  const autoFallbackTimestampsRef = useRef<number[]>([]);
  const awFailedKeysRef = useRef<Set<string>>(new Set());
  const handlePickSiteRef = useRef<(site: string, quality?: QualityKey, excludeKeys?: string[], skipQualityParam?: boolean) => Promise<void>>(async () => {});

  /* ── تعقّب الـ mount ── */
  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  /* The server, not AsyncStorage, decides whether this picker is unlocked.
     Premium/admin users arrive unlocked; free users see the locked rows. */
  useEffect(() => {
    getAdState().then((state) => {
      if (state && isMountedRef.current) setWatchUnlocked(state.privileged || !state.watchNeedsReward);
    }).catch(() => {});
  }, []);

  /* AW episode lists remain in their own catalogue. Fetch every listed season
     so next/previous and season transitions are based on real episode numbers. */
  useEffect(() => {
    if (!isAwDubbed || !awSeasons.length) {
      setAwEpisodeNumbersBySeason({});
      setAwEpisodesReady(false);
      return;
    }
    const controller = new AbortController();
    let active = true;
    setAwEpisodeNumbersBySeason({});
    setAwEpisodesReady(false);
    void Promise.all(awSeasons.map(async (season) => {
      try {
        const response = await fetch(
          `${getBaseUrl()}/api/aw-dubbed/episodes?series=${encodeURIComponent(season.animeId)}`,
          { signal: controller.signal },
        );
        if (!response.ok) return [season.animeId, []] as const;
        const data = await response.json();
        const numbers = Array.isArray(data?.episodes)
          ? data.episodes.map((item: any) => Number(item?.number ?? item))
            .filter((number: number) => Number.isFinite(number) && number > 0)
          : [];
        return [season.animeId, [...new Set<number>(numbers)].sort((a, b) => a - b)] as const;
      } catch {
        return [season.animeId, []] as const;
      }
    })).then((entries) => {
      if (!active || controller.signal.aborted) return;
      setAwEpisodeNumbersBySeason(Object.fromEntries(entries));
      setAwEpisodesReady(true);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [isAwDubbed, awSeasons]);

  /* ── جلب وترجمة عنوان الحلقة للعربية (من المعامل أو من الخادم مباشرةً) ── */
  useEffect(() => {
    if (isAwDubbed) {
      setArEpTitle(undefined);
      return;
    }
    const raw = etitle ? safeDecodeURIComponent(etitle).trim() : "";
    if (raw && /[\u0600-\u06FF]/.test(raw)) {
      setArEpTitle(raw);
      return;
    }
    setArEpTitle(undefined);
    const ctrl = new AbortController();
    const base = getBaseUrl();
    const qs = new URLSearchParams({ ep: String(epNum) });
    if (sourceAnimeId) qs.set("anilistId", String(sourceAnimeId));
    if (externalIdSource) qs.set("src", externalIdSource);
    if (raw && !/^(?:Episode|Ep\.?)\s*\d+$/i.test(raw)) qs.set("title", raw);

    fetch(`${base}/api/anime/episode-title?${qs.toString()}`, { signal: ctrl.signal })
      .then(r => (r.ok ? r.json() : null))
      .then((d: any) => {
        if (ctrl.signal.aborted || !isMountedRef.current) return;
        const ar = String(d?.titleAr || "").trim();
        const orig = String(d?.title || raw || "").trim();
        if (ar) {
          setArEpTitle(ar);
        } else if (orig && !/^(?:Episode|Ep\.?)\s*\d+$/i.test(orig)) {
          return secureFetch(`${base}/api/anime/translate?text=${encodeURIComponent(orig)}&from=auto&to=ar&kind=title`, { signal: ctrl.signal })
            .then(r2 => (r2.ok ? r2.json() : null))
            .then((d2: any) => {
              if (!ctrl.signal.aborted && isMountedRef.current && d2?.translated) {
                setArEpTitle(String(d2.translated).trim());
              }
            });
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [isAwDubbed, sourceAnimeId, epNum, etitle]); // eslint-disable-line

  /* ── جلب أوقات تخطي البداية والنهاية للحلقة من الخادم لتعميمها على كافة السيرفرات (بما فيها RE) ── */
  useEffect(() => {
    if (isAwDubbed || !sourceAnimeId) {
      setEpisodeSkipTimes({});
      return;
    }
    const ctrl = new AbortController();
    const base = getBaseUrl();
    const qs = new URLSearchParams({
      anilistId: String(sourceAnimeId),
      ep: String(epNum),
      title: titleStr || "",
      english: englishStr || "",
    });
    if (externalIdSource) qs.set("src", externalIdSource);
    fetch(`${base}/api/anime/skip-times?${qs.toString()}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: any) => {
        if (ctrl.signal.aborted || !isMountedRef.current || !d) return;
        const next: { intro?: { start: number; end: number }; outro?: { start: number; end: number } } = {};
        if (d.skipIntro && typeof d.skipIntro.start === "number" && typeof d.skipIntro.end === "number") {
          next.intro = d.skipIntro;
        }
        if (d.skipOutro && typeof d.skipOutro.start === "number" && typeof d.skipOutro.end === "number") {
          next.outro = d.skipOutro;
        }
        if (next.intro || next.outro) {
          setEpisodeSkipTimes((prev) => ({
            intro: prev.intro || next.intro,
            outro: prev.outro || next.outro,
          }));
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [isAwDubbed, sourceAnimeId, epNum, titleStr, englishStr]);

  /* ── بيانات فلر/عناوين لوحة الحلقات (خلفي، لا يعيق التشغيل) ── */
  useEffect(() => {
    const anilistNum = Number(sourceAnimeId);
    if (isAwDubbed || !Number.isInteger(anilistNum) || anilistNum <= 0 || anilistNum >= 1000000000) return;
    const fetchKey = String(anilistNum);
    if (panelMetaFetchedForRef.current === fetchKey) return;
    panelMetaFetchedForRef.current = fetchKey;
    const ctrl = new AbortController();
    const base = getBaseUrl();
    const titleQs = (englishStr || titleStr)
      ? `&title=${encodeURIComponent(englishStr || titleStr)}`
      : "";
    const fetchPage = async (page: number) => {
      const r = await fetch(
        `${base}/api/anime/episode-titles?malId=${externalIdSource === "mal" ? anilistNum : 0}&anilistId=${externalIdSource ? 0 : anilistNum}&page=${page}${externalIdSource ? `&src=${externalIdSource}` : ""}${titleQs}`,
        { signal: ctrl.signal },
      ).catch(() => null);
      if (!r?.ok) return null;
      return r.json().catch(() => null);
    };
    void (async () => {
      const first = await fetchPage(1);
      if (ctrl.signal.aborted || !first || !Array.isArray(first.episodes)) return;
      const pages: any[] = [first];
      const totalKnown = Math.max(
        Number(first.total || 0),
        Number(playerTotalEps || 0),
        first.episodes.length,
      );
      const pageCount = Math.min(20, Math.max(1, Math.ceil(totalKnown / 100)));
      for (let start = 2; start <= pageCount; start += 3) {
        const batch = await Promise.all(
          [start, start + 1, start + 2]
            .filter((page) => page <= pageCount)
            .map((page) => fetchPage(page)),
        );
        if (ctrl.signal.aborted) return;
        for (const item of batch) if (item) pages.push(item);
      }
      const meta: Record<number, { title?: string; filler?: boolean; mixedFiller?: boolean; posterUrl?: string }> = {};
      for (const payload of pages) {
        for (const item of Array.isArray(payload?.episodes) ? payload.episodes : []) {
          const n = Number(item?.episode || item?.mal_id || item?.episode_id || 0);
          if (!Number.isInteger(n) || n <= 0) continue;
          const rawTitle = String(item?.title_ar || item?.title_en || item?.title || "").trim();
          meta[n] = {
            title: rawTitle && !/^(?:Episode|Ep\.?)\s*\d+$/i.test(rawTitle) ? rawTitle : undefined,
            filler: item?.filler === true,
            mixedFiller: item?.filler !== true && item?.mixedFiller === true,
            posterUrl: typeof item?.images?.jpg?.image_url === "string"
              ? item.images.jpg.image_url
              : undefined,
          };
        }
      }
      if (!ctrl.signal.aborted && isMountedRef.current && Object.keys(meta).length > 0) {
        setPanelEpisodeMeta(meta);
      }
    })();
    return () => ctrl.abort();
  }, [isAwDubbed, sourceAnimeId, englishStr, titleStr]); // playerTotalEps مقصود خارج التبعيات: تغيّره كان سيجهض الجلب ولا يعيده

  /* ── Kawaii Arabic subtitle for every raw-audio source ──
     Anivexa streams are deliberately returned without provider subtitles so
     that the user gets one consistent Arabic track across all raw sources.
     Kawaii may return Arabic directly or English only; translate the latter
     through Nova after proxying the signed subtitle file server-side. */
  useEffect(() => {
    if (isAwDubbed || !sourceAnimeId) {
      setGlobalSubUrl(undefined);
      return;
    }
    setGlobalSubUrl(undefined);
    const ctrl = new AbortController();
    const base = getBaseUrl();
    fetchArabicSubtitleUrl(sourceAnimeId, epNum, base, titleStr, englishStr, ctrl.signal, externalIdSource || undefined)
      .then(subtitleUrl => {
        if (!ctrl.signal.aborted && subtitleUrl) {
          setGlobalSubUrl(subtitleUrl);
          setPlayingSrc(current => {
            if (!current) return current;
            const curSite = String(current.site || "").toLowerCase();
            if (KAWAII_SUBTITLE_SITES.has(curSite) && !current.subtitleUrl) {
              return { ...current, subtitleUrl };
            }
            return current;
          });
        }
      });
    return () => ctrl.abort();
  }, [isAwDubbed, sourceAnimeId, epNum]);

  const progressKey    = isAwDubbed
    ? `progress-aw-dubbed-${awSeries}-${epNum}`
    : `progress-${anime}-${epNum}`;
  const srcCacheKey    = !isAwDubbed && anime ? `anime-srcs-${anime}-e${epNum}` : null;
  const SRC_CACHE_TTL  = 5 * 60 * 1000; // 5 minutes

  /* ── Load resume time (من التخزين المحلي أولاً + سجل المشاهدة كاحتياط) ── */
  useEffect(() => {
    let active = true;
    autoRetriedAvailabilityRef.current = false;
    lastTimeRef.current = 0;
    lastDurationRef.current = 0;
    lastLocalSaveAtRef.current = 0;
    setResumeTime(0);
    const numericAnimeId = !isAwDubbed && anime ? parseInt(anime, 10) : 0;
    const historyPosition = isAwDubbed
      ? (watchHistory.find((item) =>
        item.contentKind === "aw-dubbed"
        && item.contentKey === awSeries
        && item.ep === epNum,
      )?.position || 0)
      : (numericAnimeId > 0
        ? (watchHistory.find((item) =>
          (!item.contentKind || item.contentKind === "anime")
          && item.animeId === numericAnimeId
          && item.ep === epNum,
        )?.position || 0)
        : 0);
    AsyncStorage.getItem(progressKey).then(v => {
      if (!active || !isMountedRef.current) return;
      const storedPosition = Number.parseFloat(v || "") || 0;
      const bestPos = Math.max(storedPosition, historyPosition);
      if (bestPos > 0) {
        if (lastTimeRef.current <= 0) lastTimeRef.current = bestPos;
        setResumeTime(Math.floor(bestPos));
      }
    }).catch(() => {
      if (active && isMountedRef.current && historyPosition > 0) {
        if (lastTimeRef.current <= 0) lastTimeRef.current = historyPosition;
        setResumeTime(Math.floor(historyPosition));
      }
    });
    return () => { active = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progressKey, isAwDubbed, awSeries, anime, epNum]);

  /* ── Availability SSE: صفوفها تلميحات وليست إثباتاً لقابلية التشغيل ── */
  /* ── Cleanup: إلغاء كل طلبات الجلب الجارية عند تغيير الحلقة أو إلغاء mount ── */
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      availabilityAbortRef.current?.abort();
      /* إلغاء جميع controllers للمواقع الجارية — يمنع تسرب الذاكرة عند التنقل السريع */
      siteCtrls.current.forEach(c => c.abort());
      siteCtrls.current.clear();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anime, epNum]);

  /* AW uses the same picker, but its rows come only from the AW catalogue.
     This path never enters the anime availability or fetch-source endpoints. */
  useEffect(() => {
    if (!isAwDubbed) return;
    const controller = new AbortController();
    let active = true;
    setScreen("picker");
    setPlayingSrc(null);
    setSources([]);
    setAvailableSlots({});
    setSlotStatus({});
    setAvailabilityDone(false);
    setAvailabilityError(false);
    setShowingAvailabilityHints(false);

    const run = async () => {
      try {
        if (!awSeries) throw new Error("missing_aw_series");
        const [allowed, response] = await Promise.all([
          ensureWatchAccess(),
          fetch(
            withDirectStreamParams(`${getBaseUrl()}/api/aw-dubbed/watch-src?series=${encodeURIComponent(awSeries)}&ep=${epNum}`),
            { signal: controller.signal, headers: getDirectRequestHeaders() },
          ),
        ]);
        if (!active || controller.signal.aborted) return;
        if (!allowed) {
          setAvailabilityError(true);
          setAvailabilityDone(true);
          return;
        }
        setWatchUnlocked(true);
        if (!response.ok) throw new Error(`aw_sources_${response.status}`);
        const data = await response.json();
        if (!active || controller.signal.aborted) return;

        const entries = normalizeAwWatchSources(data?.allSources, getBaseUrl());
        const nextSources: Src[] = entries.map((entry) => ({
          site: "animewitcher",
          name: `السيرفر ${entry.serverNumber}`,
          label: `السيرفر ${entry.serverNumber}`,
          quality: entry.quality,
          url: entry.url,
          rawUrl: entry.url,
          directUrl: entry.url,
          isEmbed: false,
          awPickerKey: entry.pickerKey,
          awQualityKey: entry.qualityKey,
          deliveryMode: entry.deliveryMode,
          clientExtract: entry.clientExtract,
          headers: entry.headers,
        }));
        const nextSlots: Record<string, Partial<Record<QualityKey, AvailableSlot>>> = {};
        const nextStatus: Record<string, "ready"> = {};
        for (const entry of entries) {
          nextSlots[entry.pickerKey] = {
            [entry.qualityKey]: {
              serverCount: 1,
              name: `السيرفر ${entry.serverNumber}`,
              tag: String(entry.serverNumber),
            },
          };
          nextStatus[pickerSlotKey(entry.pickerKey, entry.qualityKey)] = "ready";
        }
        setSources(nextSources);
        setAvailableSlots(nextSlots);
        setSlotStatus(nextStatus);
        setAvailabilityError(false);
        setAvailabilityDone(true);
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        console.warn("[AW Watch] فشل تحميل مصادر الحلقة:", error);
        setSources([]);
        setAvailableSlots({});
        setSlotStatus({});
        setAvailabilityError(true);
        setAvailabilityDone(true);
      }
    };
    void run();
    return () => {
      active = false;
      controller.abort();
    };
  }, [isAwDubbed, awSeries, epNum, availabilityAttempt, playbackTraceId]);

  /* ── Availability-only scan: بلا روابط تشغيل؛ الجلب الفعلي يبقى عند الضغط ── */
  useEffect(() => {
    if (isAwDubbed) return;
    if (!titleStr) {
      setAvailabilityDone(true);
      setAvailabilityError(true);
      return;
    }
    availabilityAbortRef.current?.abort();
    availabilityAbortRef.current = null;
    const forceFresh = forceAvailabilityRefreshRef.current;
    forceAvailabilityRefreshRef.current = false;
    const cachedHints = forceFresh || (
      isFromLatest && (latestSource === "anslayer" || latestSource === "animewitcher")
    )
      ? null
      : readAvailabilityHintRows(availabilityHintKey);
    if (cachedHints && shouldUseCachedHintsAsComplete(cachedHints)) {
      const filteredCachedHints: Record<string, Partial<Record<QualityKey, AvailableSlot>>> = {};
      const cachedStatus: Record<string, "ready"> = {};
      for (const [site, tiers] of Object.entries(cachedHints)) {
        if (BLOCKED_SOURCE_SITES.has(site.toLowerCase())) continue;
        if (isDonghuaOriginRef.current && !isAllowedSlotForDonghua(site)) continue;
        filteredCachedHints[site] = tiers;
        for (const quality of Object.keys(tiers) as QualityKey[]) {
          cachedStatus[pickerSlotKey(site, quality)] = "ready";
        }
      }
      setAvailableSlots((curr) => ({
        ...filteredCachedHints,
        ...(curr.donghua_ax ? { donghua_ax: curr.donghua_ax } : {}),
        ...(curr.donghua_ak ? { donghua_ak: curr.donghua_ak } : {}),
        ...(curr.donghua_ds ? { donghua_ds: curr.donghua_ds } : {}),
      }));
      setSlotStatus((curr) => {
        const next: Record<string, "ready"> = { ...cachedStatus };
        for (const [k, v] of Object.entries(curr)) {
          if ((k.startsWith("donghua_ax:") || k.startsWith("donghua_ak:") || k.startsWith("donghua_ds:") || k.startsWith("animerift_cr2:") || k.startsWith("animerift_bbz:") || k.startsWith("animerift_cr2_dub:")) && v === "ready") {
            next[k] = "ready";
          }
        }
        return next;
      });
      setAvailabilityDone(true);
      setAvailabilityError(false);
      setShowingAvailabilityHints(true);
      const hintRows = Object.values(filteredCachedHints).reduce(
        (sum, tiers) => sum + Object.keys(tiers).length,
        0,
      );
      console.info(
        `[playback-trace] id=${playbackTraceId} component=availability stage=hint_cache_hit rows=${hintRows}`,
      );
      if (Platform.OS !== "web" && !isDonghuaOriginRef.current) {
        const needAd1 = !BLOCKED_SOURCE_SITES.has("anime4up2_hard") && !filteredCachedHints.anime4up2_hard;
        const needRift = !filteredCachedHints.animerift_cr2 && !filteredCachedHints.animerift_bbz && !filteredCachedHints.animerift_cr2_dub;
        if (needAd1 || needRift) {
          const hintCtrl = new AbortController();
          let hintCancelled = false;
          const mergedHints: AvailabilityHintRows = { ...filteredCachedHints };
          if (needAd1) {
            void probeAd1AvailabilityOnPhone({
              title: titleStr,
              english: englishStr,
              epNum,
              signal: hintCtrl.signal,
            }).then((probe) => {
              if (hintCancelled || !probe || !isMountedRef.current) return;
              const ad1Tiers: Partial<Record<QualityKey, AvailableSlot>> = {
                "1080p": { serverCount: probe.serverCount, name: "أنمي فور أب (مدمج)", tag: "AD 1", qualityRank: 1080 },
                "720p": { serverCount: probe.serverCount, name: "أنمي فور أب (مدمج)", tag: "AD 1", qualityRank: 720 },
                "480p": { serverCount: probe.serverCount, name: "أنمي فور أب (مدمج)", tag: "AD 1", qualityRank: 480 },
              };
              mergedHints.anime4up2_hard = ad1Tiers;
              setAvailableSlots((curr) => (curr.anime4up2_hard ? curr : { ...curr, anime4up2_hard: ad1Tiers }));
              setSlotStatus((curr) => ({
                ...curr,
                [pickerSlotKey("anime4up2_hard", "1080p")]: curr[pickerSlotKey("anime4up2_hard", "1080p")] || "ready",
                [pickerSlotKey("anime4up2_hard", "720p")]: curr[pickerSlotKey("anime4up2_hard", "720p")] || "ready",
                [pickerSlotKey("anime4up2_hard", "480p")]: curr[pickerSlotKey("anime4up2_hard", "480p")] || "ready",
              }));
              storeAvailabilityHintRows(availabilityHintKey, mergedHints);
            }).catch(() => {});
          }
          if (needRift) {
            void probeAnimeRiftAvailabilityOnPhone({
              title: titleStr,
              english: englishStr,
              titles: titleVariants,
              format: format || "",
              year: year || "",
              epNum,
              signal: hintCtrl.signal,
            }).then((probe) => {
              if (hintCancelled || !probe || !isMountedRef.current) return;
              const riftUpdates: AvailabilityHintRows = {};
              const statusUpdates: Record<string, "ready"> = {};
              for (const [riftSite, qs] of Object.entries(probe.availableQualities) as Array<[AnimeRiftSiteKey, QualityKey[] | undefined]>) {
                if (!qs?.length) continue;
                const tiers: Partial<Record<QualityKey, AvailableSlot>> = {};
                const tag = SITE_TAG[riftSite] || "AX";
                const name = SITE_LABEL[riftSite] || tag;
                for (const q of qs) {
                  tiers[q] = {
                    serverCount: 1,
                    name,
                    tag,
                    qualityRank: q === "1080p" ? 1080 : q === "720p" ? 720 : q === "480p" ? 480 : 360,
                  };
                  statusUpdates[pickerSlotKey(riftSite, q)] = "ready";
                }
                riftUpdates[riftSite] = tiers;
                mergedHints[riftSite] = tiers;
              }
              if (Object.keys(riftUpdates).length === 0) return;
              setAvailableSlots((curr) => ({ ...curr, ...riftUpdates }));
              setSlotStatus((curr) => ({ ...statusUpdates, ...curr }));
              storeAvailabilityHintRows(availabilityHintKey, mergedHints);
            }).catch(() => {});
          }
          return () => {
            hintCancelled = true;
            hintCtrl.abort();
          };
        }
      }
      return;
    }
    const controller = new AbortController();
    const riftCtrl = new AbortController();
    availabilityAbortRef.current = controller;
    setAvailabilityDone(false);
    setAvailabilityError(false);
    setShowingAvailabilityHints(false);
    setAvailableSlots((curr) => {
      const preserved: typeof curr = {};
      if (curr.donghua_ax) preserved.donghua_ax = curr.donghua_ax;
      if (curr.donghua_ak) preserved.donghua_ak = curr.donghua_ak;
      if (curr.donghua_ds) preserved.donghua_ds = curr.donghua_ds;
      if (autoRetriedAvailabilityRef.current) {
        if (curr.animerift_cr2) preserved.animerift_cr2 = curr.animerift_cr2;
        if (curr.animerift_bbz) preserved.animerift_bbz = curr.animerift_bbz;
        if (curr.animerift_cr2_dub) preserved.animerift_cr2_dub = curr.animerift_cr2_dub;
      }
      return preserved;
    });
    setSlotStatus((curr) => {
      const preserved: typeof curr = {};
      for (const [k, v] of Object.entries(curr)) {
        const keepPhone = autoRetriedAvailabilityRef.current && (
          k.startsWith("animerift_cr2:") || k.startsWith("animerift_bbz:") || k.startsWith("animerift_cr2_dub:")
        );
        if ((k.startsWith("donghua_ax:") || k.startsWith("donghua_ak:") || k.startsWith("donghua_ds:") || keepPhone) && v === "ready") {
          preserved[k] = "ready";
        }
      }
      return preserved;
    });

    const params = new URLSearchParams();
    params.set("title", titleStr);
    if (englishStr) params.set("english", englishStr);
    if (sourceAnimeId) {
      params.set("anime", sourceAnimeId);
      params.set("anilistId", sourceAnimeId);
    }
    if (externalIdSource) params.set("src", externalIdSource);
    if (epNum) params.set("ep", String(epNum));
    if (format) params.set("format", format);
    if (year) params.set("year", year);
    if (episodes) params.set("episodes", episodes);
    if (native) params.set("native", native);
    if (titleArStr) params.set("titleAr", titleArStr);
    if (anslayerId) params.set("anslayerId", anslayerId);
    if (awAnimeId) params.set("awAnimeId", awAnimeId);
    if (isFromLatest && latestSource) {
      params.set("fromLatest", "1");
      params.set("latestSource", latestSource);
    }
    if (titleVariants.length) params.set("titles", JSON.stringify(titleVariants));
    params.set("trace", playbackTraceId);
    params.set("mode", "check");

    let cancelled = false;
    let timedOut = false;
    let firstAvailabilityRowLogged = false;
    const availabilityRequestStartedAt = Date.now();

    /* Keep a local aggregate for the final commit, but publish every row
       immediately. Waiting for [DONE] makes a slow provider hold the picker
       open for 20–35 seconds. */
    const stagedSlots: Record<string, Partial<Record<QualityKey, AvailableSlot>>> = {};
    let receivedServerRow = false;
    let sawDone = false;
    let requestFailed = false;

    const applyRow = (row: any, origin: "server" | "phone" = "server") => {
      /* Availability may be emitted from a versioned cache namespace while
         fetch-source still accepts the canonical provider id. Normalize both
         forms so repaired AN/SA rows are not silently discarded on mobile. */
      const rawSite = String(row?.site || "").trim().toLowerCase();
      const site = rawSite === "anineko-v2" || rawSite === "an" ? "anineko"
        : rawSite === "sanime-v2" || rawSite === "sa" ? "sanime"
        : rawSite;
      const qk = getAvailabilityQualityKey(row);
      /* Availability identifies a provider/quality candidate only. The
         click-time fetch-source request still resolves this episode's link. */
      if (!site || BLOCKED_SOURCE_SITES.has(site) || !qk) return;
      if (isDonghuaOriginRef.current && !isAllowedSlotForDonghua(site)) return;
      if (origin === "server" && !isPhoneOnlySite(site)) {
        receivedServerRow = true;
      }
      const previous = stagedSlots[site]?.[qk];
      stagedSlots[site] = {
        ...stagedSlots[site],
        [qk]: {
          serverCount: Math.max(
            Number(previous?.serverCount) || 1,
            Number(row.serverCount) || 1,
          ),
          name: typeof row?.name === "string" ? row.name : previous?.name,
          tag: typeof row?.tag === "string" ? row.tag : previous?.tag,
          qualityRank: Number(row?.qualityRank) || previous?.qualityRank,
        },
      };
      setAvailableSlots((current) => ({
        ...current,
        [site]: stagedSlots[site],
      }));
      setSlotStatus((current) => ({
        ...current,
        [pickerSlotKey(site, qk)]: "ready",
      }));
      if (!firstAvailabilityRowLogged) {
        firstAvailabilityRowLogged = true;
        console.info(
          `[playback-trace] id=${playbackTraceId} component=availability stage=first_row site=${site.replace(/[^a-z0-9_-]/gi, "").slice(0, 20)} quality=${qk} elapsed_ms=${Date.now() - availabilityRequestStartedAt}`,
        );
      }
    };

    const commitRows = () => {
      if (!isMountedRef.current) return;
      const filteredStaged: Record<string, Partial<Record<QualityKey, AvailableSlot>>> = {};
      for (const [site, tiers] of Object.entries(stagedSlots)) {
        if (BLOCKED_SOURCE_SITES.has(site.toLowerCase())) continue;
        if (isDonghuaOriginRef.current && !isAllowedSlotForDonghua(site)) continue;
        filteredStaged[site] = tiers;
      }
      setAvailableSlots((curr) => {
        const merged: Record<string, Partial<Record<QualityKey, AvailableSlot>>> = { ...filteredStaged };
        for (const phoneSite of ["donghua_ax", "donghua_ak", "donghua_ds", "animerift_cr2", "animerift_bbz", "animerift_cr2_dub"] as const) {
          if (curr[phoneSite] && !merged[phoneSite]) {
            merged[phoneSite] = curr[phoneSite];
          }
        }
        if (
          shouldCacheAvailabilityHints({
            sawDone,
            requestFailed,
            timedOut,
            receivedServerRow,
            slots: merged,
          })
        ) {
          storeAvailabilityHintRows(availabilityHintKey, merged);
        }
        return merged;
      });
      setSlotStatus((curr) => {
        const nextStatus: Record<string, "ready"> = {};
        for (const [site, tiers] of Object.entries(filteredStaged)) {
          for (const qk of Object.keys(tiers) as QualityKey[]) {
            nextStatus[pickerSlotKey(site, qk)] = "ready";
          }
        }
        for (const [k, v] of Object.entries(curr)) {
          if ((k.startsWith("donghua_ax:") || k.startsWith("donghua_ak:") || k.startsWith("donghua_ds:") || k.startsWith("animerift_cr2:") || k.startsWith("animerift_bbz:") || k.startsWith("animerift_cr2_dub:")) && v === "ready") {
            nextStatus[k] = "ready";
          }
        }
        return nextStatus;
      });
    };

    let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let readTimer: ReturnType<typeof setTimeout> | null = null;
    const closeReaderSafely = () => {
      if (readTimer) {
        clearTimeout(readTimer);
        readTimer = null;
      }
      const r = activeReader;
      activeReader = null;
      if (r) {
        try { r.cancel().catch(() => {}); } catch {}
        try { r.releaseLock(); } catch {}
      }
    };

    const readChunkWithTimeout = (
      reader: ReadableStreamDefaultReader<Uint8Array>,
      timeoutMs: number,
    ): Promise<ReadableStreamReadResult<Uint8Array>> => {
      return new Promise((resolve, reject) => {
        if (readTimer) clearTimeout(readTimer);
        readTimer = setTimeout(() => {
          readTimer = null;
          timedOut = true;
          try { reader.cancel().catch(() => {}); } catch {}
          controller.abort();
          reject(new Error("availability_idle_timeout"));
        }, timeoutMs);
        reader.read().then(
          (res) => {
            if (readTimer) { clearTimeout(readTimer); readTimer = null; }
            resolve(res);
          },
          (err) => {
            if (readTimer) { clearTimeout(readTimer); readTimer = null; }
            reject(err);
          },
        );
      });
    };

    const run = async () => {
      let connectTimer: ReturnType<typeof setTimeout> | null = null;
      try {
        connectTimer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, AVAILABILITY_CONNECT_TIMEOUT_MS);
        const response = await secureStreamFetch(
          `${getBaseUrl()}/api/anime/sources-stream?${params.toString()}`,
          { signal: controller.signal },
        );
        if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
        if (!response.ok || !response.body) throw new Error(`availability_${response.status}`);
        const reader = response.body.getReader();
        activeReader = reader;
        const decoder = new TextDecoder();
        let buffer = "";
        let scanIncomplete = false;
        let receivedAnyData = false;
        let lastMeaningfulEventAt = Date.now();
        const consume = (text: string) => {
          buffer += text;
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() || "";
          for (const block of blocks) {
            /* SSE permits event/data fields in either order and allows more
               than one data line in a block. Keep only data fields; comments
               are the server keepalive and must not affect parsing. */
            const eventName = block
              .split(/\r?\n/)
              .find(line => line.startsWith("event:"))
              ?.slice(6)
              .trim()
              .toLowerCase();
            const payload = block
              .split(/\r?\n/)
              .filter(line => line.startsWith("data:"))
              .map(line => line.slice(5).trim())
              .join("\n");
            if (!payload) continue;
            if (payload === "[INCOMPLETE]") {
              scanIncomplete = true;
              lastMeaningfulEventAt = Date.now();
              continue;
            }
            if (payload === "[DONE]" || eventName === "done") {
              sawDone = true;
              lastMeaningfulEventAt = Date.now();
              console.info(
                `[playback-trace] id=${playbackTraceId} component=availability stage=stream_done elapsed_ms=${Date.now() - availabilityRequestStartedAt}`,
              );
              continue;
            }
            try {
              /* Match the web picker: a valid availability row is enough.
                 Some backend versions use a different SSE event name and
                 still send the same {site, quality} metadata. */
              applyRow(JSON.parse(payload), "server");
              receivedAnyData = true;
              lastMeaningfulEventAt = Date.now();
            } catch {
              /* تجاهل حدث SSE غير صالح */
            }
          }
        };
        while (!cancelled && !sawDone) {
          const remainingStallMs = AVAILABILITY_NO_DATA_STALL_MS - (Date.now() - lastMeaningfulEventAt);
          if (remainingStallMs <= 0) {
            if (!receivedServerRow) timedOut = true;
            break;
          }
          const chunkTimeout = Math.min(
            receivedAnyData ? AVAILABILITY_IDLE_CHUNK_TIMEOUT_MS : AVAILABILITY_FIRST_CHUNK_TIMEOUT_MS,
            Math.max(1_500, remainingStallMs),
          );
          const { value, done } = await readChunkWithTimeout(reader, chunkTimeout);
          if (done) break;
          if (value) {
            consume(decoder.decode(value, { stream: true }));
            if (sawDone) break;
          }
        }
        /* Flush TextDecoder and then parse a final SSE block even if the
           server/proxy closes without appending the usual blank line. */
        consume(decoder.decode());
        if (buffer.trim()) {
          const eventName = buffer
            .split(/\r?\n/)
            .find(line => line.startsWith("event:"))
            ?.slice(6)
            .trim()
            .toLowerCase();
          const payload = buffer
            .split(/\r?\n/)
            .filter(line => line.startsWith("data:"))
            .map(line => line.slice(5).trim())
            .join("\n");
          if (payload === "[INCOMPLETE]") {
            scanIncomplete = true;
          } else if (payload === "[DONE]" || eventName === "done") {
            sawDone = true;
            console.info(
              `[playback-trace] id=${playbackTraceId} component=availability stage=stream_done elapsed_ms=${Date.now() - availabilityRequestStartedAt}`,
            );
          } else if (payload) {
            try { applyRow(JSON.parse(payload)); } catch { /* ignore */ }
          }
          buffer = "";
        }
        if (!cancelled && (!sawDone || scanIncomplete) && isMountedRef.current) {
          requestFailed = true;
          setAvailabilityError(true);
          console.warn(
            `[playback-trace] id=${playbackTraceId} component=availability stage=incomplete elapsed_ms=${Date.now() - availabilityRequestStartedAt} reason=${scanIncomplete ? "server_incomplete" : "missing_done"}`,
          );
        }
      } catch {
        if ((timedOut || !controller.signal.aborted) && isMountedRef.current) {
          requestFailed = true;
          setAvailabilityError(true);
          console.warn(
            `[playback-trace] id=${playbackTraceId} component=availability stage=request_error elapsed_ms=${Date.now() - availabilityRequestStartedAt} reason=${timedOut ? "timeout" : "request"}`,
          );
        }
      } finally {
        if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
        clearTimeout(timeoutId);
        closeReaderSafely();
        if (!cancelled && isMountedRef.current) {
          const rowCount = Object.values(stagedSlots).reduce((sum, tiers) => sum + Object.keys(tiers).length, 0);
          if (
            shouldAutoRetryServerAvailability({
              receivedServerRow,
              timedOut,
              requestFailed,
              alreadyRetried: autoRetriedAvailabilityRef.current,
            })
          ) {
            autoRetriedAvailabilityRef.current = true;
            console.info(
              `[playback-trace] id=${playbackTraceId} component=availability stage=auto_retry elapsed_ms=${Date.now() - availabilityRequestStartedAt}`,
            );
            setAvailabilityError(false);
            setTimeout(() => {
              if (!cancelled && isMountedRef.current) {
                setAvailabilityAttempt(v => v + 1);
              }
            }, 600);
            return;
          }
          commitRows();
          setAvailabilityDone(true);
          setShowingAvailabilityHints(false);
          console.info(
            `[playback-trace] id=${playbackTraceId} component=availability stage=complete elapsed_ms=${Date.now() - availabilityRequestStartedAt} rows=${rowCount}`,
          );
        }
      }
    };
    const availabilityTimeoutMs = AVAILABILITY_TIMEOUT_MS;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      closeReaderSafely();
      controller.abort();
    }, availabilityTimeoutMs);
    if (Platform.OS !== "web" && !isDonghuaOriginRef.current) {
      if (!BLOCKED_SOURCE_SITES.has("anime4up2_hard")) void probeAd1AvailabilityOnPhone({
        title: titleStr,
        english: englishStr,
        epNum,
        signal: controller.signal,
      }).then((probe) => {
        if (cancelled || !probe || !isMountedRef.current) return;
        if (stagedSlots.anime4up2_hard && Object.keys(stagedSlots.anime4up2_hard).length > 0) return;
        for (const q of ["1080p", "720p", "480p"] as const) {
          applyRow({
            site: "anime4up2_hard",
            quality: q,
            serverCount: probe.serverCount,
            name: "أنمي فور أب (مدمج)",
            tag: "AD 1",
            qualityRank: q === "1080p" ? 1080 : q === "720p" ? 720 : 480,
          }, "phone");
        }
      }).catch(() => {});

      void probeAnimeRiftAvailabilityOnPhone({
        title: titleStr,
        english: englishStr,
        titles: titleVariants,
        format: format || "",
        year: year || "",
        epNum,
        signal: riftCtrl.signal,
      }).then((probe) => {
        if (cancelled || !probe || !isMountedRef.current) return;
        let added = false;
        for (const [riftSite, qs] of Object.entries(probe.availableQualities) as Array<[AnimeRiftSiteKey, QualityKey[] | undefined]>) {
          if (!qs?.length) continue;
          const tag = SITE_TAG[riftSite] || "AX";
          const name = SITE_LABEL[riftSite] || tag;
          for (const q of qs) {
            applyRow({
              site: riftSite,
              quality: q,
              serverCount: 1,
              name,
              tag,
              qualityRank: q === "1080p" ? 1080 : q === "720p" ? 720 : q === "480p" ? 480 : 360,
            }, "phone");
            added = true;
          }
        }
        if (added && sawDone && !requestFailed && !timedOut && receivedServerRow) {
          storeAvailabilityHintRows(availabilityHintKey, stagedSlots);
        }
      }).catch(() => {});
    }
    void run();
    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
      closeReaderSafely();
      controller.abort();
      riftCtrl.abort();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAwDubbed, anime, anilistId, sourceAnimeId, epNum, titleStr, englishStr, titleArStr, format, year, episodes, native, anslayerId, awAnimeId, isFromLatest, latestSource, availabilityAttempt, availabilityHintKey, playbackTraceId]);

  /* ── Progress save (الخادم يُحدَّث هنا فقط عند الخروج/التبديل/الخلفية — صفر ضغط إضافي) ── */
  const saveProgress = useCallback(async (forceStart = false) => {
    const rawTime = lastTimeRef.current;
    const t = forceStart ? Math.max(1, rawTime) : rawTime;
    if (!Number.isFinite(t) || (!forceStart && t <= 3)) return;
    const floored = Math.floor(t);
    if (isMountedRef.current) setResumeTime(floored);
    await AsyncStorage.setItem(progressKey, String(floored)).catch(() => {});
    const prevSaved = lastServerSaveRef.current;
    const now = Date.now();
    if (prevSaved.key === progressKey && Math.abs(prevSaved.sec - floored) <= 1 && now - prevSaved.at < 3_000) {
      return;
    }
    lastServerSaveRef.current = { key: progressKey, sec: floored, at: now };
    if (isAwDubbed && awSeries) {
      await addToHistory({
        animeId: getWatchContentId("aw-dubbed", awSeries),
        ep: epNum,
        season: Math.max(1, awSeasonIndex + 1),
        totalEps: currentAwEpisodeNumbers[currentAwEpisodeNumbers.length - 1],
        contentKind: "aw-dubbed",
        contentKey: awSeries,
        seasonLabel: awCurrentSeason.label,
        title: titleStr,
        english: englishStr || titleStr,
        titleAr: titleArStr || undefined,
        thumbnail: coverUrl,
        position: t,
        duration: lastDurationRef.current || undefined,
        updatedAt: Date.now(),
      });
      return;
    }
    if (anime) {
      await addToHistory({
        animeId: parseInt(anime, 10),
        ep: epNum,
        totalEps: totalEpsCount,
        title: titleStr,
        english: englishStr,
        thumbnail: coverUrl || `https://img.anili.st/media/${anime}`,
        position: t,
        duration: lastDurationRef.current || undefined,
        updatedAt: Date.now(),
      });
    }
  }, [
    progressKey, isAwDubbed, awSeries, epNum, currentAwEpisodeNumbers, awCurrentSeason,
    titleStr, englishStr, titleArStr, coverUrl, anime, totalEpsCount, addToHistory,
  ]);
  saveProgressRef.current = saveProgress;

  /* حفظ تلقائي مرة واحدة فقط عند انتقال التطبيق للخلفية أو تفكيك الشاشة */
  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") cancelNextEpisodePrefetch();
      if (nextState !== "active" && (screenRef.current === "native" || screenRef.current === "embed")) {
        void saveProgressRef.current?.();
      }
    });
    return () => {
      sub.remove();
      void saveProgressRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (screen !== "native" && screen !== "embed") return;
    if (isAwDubbed) {
      void markAwDubbedEpisodeWatched(awKey || awSeries, awSeasonIndex, epNum);
      return;
    }
    void markAnimeEpisodeWatched([sourceAnimeId, anime], epNum);
  }, [screen, isAwDubbed, awKey, awSeries, awSeasonIndex, sourceAnimeId, anime, epNum]);

  /* ── Navigate episode ── */
  const goToAwEpisode = useCallback((seasonIndex: number, episodeNumber: number, auto = false) => {
    const season = awSeasons[seasonIndex];
    if (
      !isAwDubbed
      || !season
      || !hasAwEpisode(awSeasons, awEpisodeNumbersBySeason, seasonIndex, episodeNumber)
      || (seasonIndex === awSeasonIndex && episodeNumber === epNum)
    ) return;

    void markAwDubbedEpisodeWatched(awKey || awSeries, awSeasonIndex, epNum);
    void markAwDubbedEpisodeWatched(awKey || awSeries, seasonIndex, episodeNumber);
    void saveProgress(true);
    abortRef.current?.abort();
    availabilityAbortRef.current?.abort();
    siteCtrls.current.forEach(controller => controller.abort());
    siteCtrls.current.clear();
    ++fetchEpochRef.current;
    setSources([]);
    setPlayingSrc(null);
    setAvailableSlots({});
    setSlotStatus({});
    setAvailabilityDone(false);
    setAvailabilityError(false);
    seenKeys.current.clear();
    inFlightSitesRef.current.clear();
    fetchedSitesRef.current.clear();
    progressivePlaybackRef.current = null;
    awFailedKeysRef.current.clear();
    lastTimeRef.current = 0;
    lastDurationRef.current = 0;
    setResumeTime(0);
    setScreen("picker");

    router.replace({
      pathname: "/watch",
      params: {
        mode: "aw-dubbed",
        awSeries: season.animeId,
        ep: String(episodeNumber),
        title: titleStr,
        english: englishStr || titleStr,
        titleAr: titleArStr || undefined,
        cover: coverUrl || undefined,
        awSeasonLabel: season.label,
        awSeasonIndex: String(seasonIndex),
        awSeasons: JSON.stringify(awSeasons),
        awKey: awKey || undefined,
        ...(auto && autoNextEnabledRef.current && lastPlayedSlotRef.current?.site
          ? {
              autoPlayNext: "1",
              autoSite: lastPlayedSlotRef.current.site,
              autoQuality: lastPlayedSlotRef.current.quality,
            }
          : {}),
      },
    } as any);
  }, [
    isAwDubbed, awSeasons, awEpisodeNumbersBySeason, awSeasonIndex, epNum,
    saveProgress, router, titleStr, englishStr, titleArStr, coverUrl, awKey,
  ]);

  const goEp = useCallback((n: number, auto = false) => {
    if (isAwDubbed) {
      goToAwEpisode(awSeasonIndex, n, auto);
      return;
    }
    /* An unknown upper bound is fail-closed: the next button must never
       invent a future episode. Previous/explicit episode selection remains
       available when it is inside a known catalog bound. */
    if (n < 1 || (n > epNum && (totalEpsCount === undefined || n > totalEpsCount))) return;
    void markAnimeEpisodeWatched([sourceAnimeId, anime], epNum);
    void markAnimeEpisodeWatched([sourceAnimeId, anime], n);
    void saveProgress(true);
    abortRef.current?.abort();
    availabilityAbortRef.current?.abort();
    /* إلغاء جميع طلبات المواقع الجارية قبل الانتقال للحلقة التالية */
    siteCtrls.current.forEach(c => c.abort());
    siteCtrls.current.clear();
    setSources([]);
    seenKeys.current.clear();
    inFlightSitesRef.current.clear();
    fetchedSitesRef.current.clear();
    progressivePlaybackRef.current = null;
    lastTimeRef.current = 0;
    lastDurationRef.current = 0;
    setResumeTime(0);
    setSlotStatus({});
    setScreen("picker");
    const coverParam = coverUrl ? `&cover=${encodeURIComponent(coverUrl)}` : "";
    const arParam    = titleArStr ? `&titleAr=${encodeURIComponent(titleArStr)}` : "";
    const anslayerParam = anslayerId ? `&anslayerId=${encodeURIComponent(anslayerId)}` : "";
    const awAnimeParam = awAnimeId ? `&awAnimeId=${encodeURIComponent(awAnimeId)}` : "";
    const latestParams = isFromLatest && latestSource
      ? `&fromLatest=1&latestSource=${encodeURIComponent(latestSource)}`
      : "";
    const totalParam = totalEpsCount ? `&totalEps=${totalEpsCount}` : "";
    const nativeParam = native ? `&native=${encodeURIComponent(native)}` : "";
    const yearParam = year ? `&year=${encodeURIComponent(year)}` : "";
    const episodesParam = episodes ? `&episodes=${encodeURIComponent(episodes)}` : "";
    const titlesParam = titleVariants.length
      ? `&titles=${encodeURIComponent(JSON.stringify(titleVariants))}`
      : "";
    const anilistParam = canonicalAnilistId
      ? `&anilistId=${encodeURIComponent(canonicalAnilistId)}`
      : "";
    const srcParamQs = externalIdSource ? `&src=${externalIdSource}` : "";
    const autoSlot = auto && autoNextEnabledRef.current ? lastPlayedSlotRef.current : null;
    const autoParams = autoSlot?.site
      ? `&autoPlayNext=1&autoSite=${encodeURIComponent(autoSlot.site)}&autoQuality=${encodeURIComponent(autoSlot.quality || "720p")}`
      : "";
    router.replace(`/watch?anime=${sourceAnimeId || anime}&ep=${n}&title=${encodeURIComponent(titleStr)}&english=${encodeURIComponent(englishStr)}&format=${encodeURIComponent(format || "")}${totalParam}${coverParam}${arParam}${anslayerParam}${awAnimeParam}${latestParams}${nativeParam}${yearParam}${episodesParam}${titlesParam}${anilistParam}${srcParamQs}${autoParams}`);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isAwDubbed, goToAwEpisode, awSeasonIndex, saveProgress, coverUrl, titleArStr,
    router, anime, sourceAnimeId, titleStr, englishStr, format, anslayerId, awAnimeId,
    isFromLatest, latestSource,
    epNum, totalEpsCount, native, year, episodes, titleVariants,
  ]);

  /* ── إعادة تعيين حالة المصادر (زر تحديث) — مسح الأخطاء للسماح بالمحاولة مجدداً ── */
  function refreshAllSources() {
    abortRef.current?.abort();
    availabilityAbortRef.current?.abort();
    autoRetriedAvailabilityRef.current = false;
    setScanSlow(false);
    if (!isAwDubbed) forceAvailabilityRefreshRef.current = true;
    /* إلغاء كل طلبات المواقع الجارية — كانت تتراكم بدون إلغاء عند الضغط على تحديث */
    siteCtrls.current.forEach(c => c.abort());
    siteCtrls.current.clear();
    ++fetchEpochRef.current;
    setSources([]);
    seenKeys.current.clear();
    inFlightSitesRef.current.clear();
    fetchedSitesRef.current.clear();
    progressivePlaybackRef.current = null;
    setSlotStatus({});
    setAvailableSlots({});
    setAvailabilityDone(false);
    setAvailabilityError(false);
    setAvailabilityAttempt(v => v + 1);
  }

  /* ── Play a source ── */
  const markActiveSlotStatus = useCallback((status: "idle" | "fetching" | "ready" | "failed") => {
    const key = activeSlotKeyRef.current;
    if (!key) return;
    setSlotStatus(prev => (prev[key] === status ? prev : { ...prev, [key]: status }));
  }, []);

  const playSrc = useCallback((src: Src) => {
    const trackedSite = isAwDubbed ? (src.awPickerKey || src.site) : src.site;
    const trackedQuality = ((isAwDubbed ? src.awQualityKey : getSrcQuality(src)) || "720p") as QualityKey;
    if (trackedSite) {
      lastPlayedSlotRef.current = { site: trackedSite, quality: trackedQuality };
    }
    playStartedAtRef.current = Date.now();
    const subtitleUrl = subtitlesDisabledForSite(src.site)
      ? undefined
      : normalizeProviderSubtitleUrl(src.site || "", (src.subtitleUrl || globalSubUrl), getBaseUrl());
    if (src.skipIntro || src.skipOutro) {
      setEpisodeSkipTimes((prev) => ({
        intro: src.skipIntro || prev.intro,
        outro: src.skipOutro || prev.outro,
      }));
    }
    setPlayingSrc({ ...src, subtitleUrl });
    setResolveFailed(false);
    /* على web: HLS → embed WebView مع hls-proxy URL مباشرة */
    if (Platform.OS === "web") {
      setScreen(isEmbedSrc(src) ? "embed" : "native");
      return;
    }
    if (isDirectStreamActive() && src.clientExtract?.embedUrl) {
      const descriptor: ClientExtractDescriptor = {
        ...src.clientExtract,
        referer: src.clientExtract.referer || src.headers?.Referer || "",
      };
      markActiveSlotStatus("fetching");
      void (async () => {
        const extracted = await extractDirectStreamOnPhone(descriptor);
        if (!isMountedRef.current) return;
        if (extracted?.url) {
          setResolvingSrc(null);
          markActiveSlotStatus("ready");
          setPlayingSrc({
            ...src,
            directUrl: extracted.url,
            url: extracted.url,
            directType: extracted.type,
            headers: extracted.headers,
            isEmbed: false,
            deliveryMode: "client-extract",
            clientExtract: undefined,
            proxyFallbackUrl: undefined,
            subtitleUrl,
          });
          setScreen("native");
        } else {
          const hiddenTarget = { ...src, clientExtract: descriptor, subtitleUrl };
          setPlayingSrc(hiddenTarget);
          setResolvingSrc(hiddenTarget);
        }
      })();
      return;
    }
    const initialPlayUrl = getPlayUrl(src);
    const isMediaFirePlayUrl =
      initialPlayUrl.includes("/api/aw-dubbed/mf-stream") ||
      /https?:\/\/download\d*\.mediafire\.com\//i.test(initialPlayUrl);
    if (isDirectStreamActive() && isMediaFirePlayUrl) {
      markActiveSlotStatus("fetching");
      void (async () => {
        const mfDirect = await resolveMediaFireDirectOnPhone(initialPlayUrl, getBaseUrl());
        if (!isMountedRef.current) return;
        if (mfDirect?.url) {
          setResolvingSrc(null);
          markActiveSlotStatus("ready");
          setPlayingSrc({
            ...src,
            directUrl: mfDirect.url,
            url: mfDirect.url,
            directType: "mp4",
            headers: mfDirect.headers,
            isEmbed: false,
            deliveryMode: "client-extract",
            proxyFallbackUrl: undefined,
            subtitleUrl,
          });
          setScreen("native");
        } else if (/https?:\/\/download\d*\.mediafire\.com\//i.test(initialPlayUrl)) {
          const proxied = `${getBaseUrl()}/api/anime/video-proxy?url=${encodeURIComponent(initialPlayUrl)}&ref=${encodeURIComponent("https://www.mediafire.com/")}`;
          setResolvingSrc(null);
          markActiveSlotStatus("ready");
          setPlayingSrc({
            ...src,
            directUrl: proxied,
            url: proxied,
            directType: "mp4",
            isEmbed: false,
            deliveryMode: "vps-proxy",
            subtitleUrl,
          });
          setScreen("native");
        } else {
          setResolvingSrc(null);
          markActiveSlotStatus("ready");
          setScreen("native");
        }
      })();
      return;
    }
    if (isDirectPlayable(src)) {
      setResolvingSrc(null);
      markActiveSlotStatus("ready");
      setScreen("native");
      return;
    }
    /* مواقع محمية — استخراج صامت عبر WebView مخفي داخل المنتقي دون شاشات تحميل منبثقة */
    if (needsHiddenResolve(src)) {
      markActiveSlotStatus("fetching");
      const hiddenTarget = { ...src, subtitleUrl };
      setPlayingSrc(hiddenTarget);
      setResolvingSrc(hiddenTarget);
      return;
    }
    setResolvingSrc(null);
    markActiveSlotStatus("failed");
    setPlayingSrc(null);
    setScreen("picker");
  }, [globalSubUrl, markActiveSlotStatus]); // eslint-disable-line

  /* ── نتيجة استخراج WebView المخفي ── */
  const handleHiddenResolved = useCallback((stream: ResolvedStream) => {
    const baseSrc = resolvingSrc || playingSrc;
    setResolvingSrc(null);
    if (!baseSrc) return;
    const resolved: Src = {
      ...baseSrc,
      directUrl: stream.url,
      url: stream.url,
      isEmbed: false,
      headers: stream.headers || baseSrc.headers,
      directType: stream.type,
      deliveryMode: "client-extract",
      clientExtract: undefined,
      proxyFallbackUrl: undefined,
    };
    markActiveSlotStatus("ready");
    setPlayingSrc(resolved);
    setScreen("native");
  }, [playingSrc, resolvingSrc, markActiveSlotStatus]);

  const handleHiddenFailed = useCallback(() => {
    setResolvingSrc(null);
    setResolveFailed(true);
    if (Platform.OS !== "web") {
      markActiveSlotStatus("failed");
      setPlayingSrc(null);
      setScreen("picker");
      return;
    }
    setScreen("embed");
  }, [markActiveSlotStatus]);

  /* ── جلب مصدر واحد عند ضغط المستخدم على زر المصدر ── */
  const handlePickSite = useCallback(async (site: string, preferredQuality?: QualityKey, excludeKeys: string[] = [], skipQualityParam = false) => {
    if (tvMode && excludeKeys.length === 0 && Date.now() - pickerOpenedAtRef.current < 180) {
      return;
    }
    setResolvingSrc(null);
    if (isAwDubbed) {
      if (!preferredQuality) return;
      const slotKey = pickerSlotKey(site, preferredQuality);
      activeSlotKeyRef.current = slotKey;
      setSlotStatus(prev => ({ ...prev, [slotKey]: "fetching" }));
      try {
        let selected = sources.find(source =>
          source.awPickerKey === site && source.awQualityKey === preferredQuality,
        );
        if (!selected && excludeKeys.length === 0) {
          const entry = await nextEpisodePrefetcher.take<Src>(
            `aw:${awSeries}:e${epNum}:${site}:${preferredQuality}`, { waitMs: 8_000 });
          if (entry) {
            const check = await probeManifestOnly(getPlayUrl(entry.value), {
              headers: entry.value.headers, timeoutMs: 2_500,
              kindHint: entry.value.directType === "hls" ? "hls" : undefined,
            });
            if (check.ok) selected = entry.value;
          }
        }
        if (!selected && awSeries) {
          const response = await fetch(
            withDirectStreamParams(`${getBaseUrl()}/api/aw-dubbed/watch-src?series=${encodeURIComponent(awSeries)}&ep=${epNum}`),
            { headers: getDirectRequestHeaders() },
          );
          if (response.ok) {
            const data = await response.json();
            const entries = normalizeAwWatchSources(data?.allSources, getBaseUrl());
            const nextSources: Src[] = entries.map((entry) => ({
              site: "animewitcher",
              name: `السيرفر ${entry.serverNumber}`,
              label: `السيرفر ${entry.serverNumber}`,
              quality: entry.quality,
              url: entry.url,
              rawUrl: entry.url,
              directUrl: entry.url,
              isEmbed: false,
              awPickerKey: entry.pickerKey,
              awQualityKey: entry.qualityKey,
              deliveryMode: entry.deliveryMode,
              clientExtract: entry.clientExtract,
              headers: entry.headers,
            }));
            setSources(nextSources);
            selected = nextSources.find(source =>
              source.awPickerKey === site && source.awQualityKey === preferredQuality,
            ) || nextSources[0];
          }
        }
        if (!selected) {
          setSlotStatus(prev => ({ ...prev, [slotKey]: "failed" }));
          return;
        }
        awFailedKeysRef.current.clear();
        if (selected.awPickerKey) awFailedKeysRef.current.add(selected.awPickerKey);
        playSrc(selected);
      } catch {
        setSlotStatus(prev => ({ ...prev, [slotKey]: "failed" }));
      }
      return;
    }
    if (BLOCKED_SOURCE_SITES.has(site.toLowerCase())) return;
    /* أوقف فحص التوفر بالخلفية فور ضغط المستخدم على سيرفر لمنع التزاحم في طابور السكرابر على الخادم */
    if (availabilityAbortRef.current) {
      availabilityAbortRef.current.abort();
      availabilityAbortRef.current = null;
      setAvailabilityDone(true);
    }
    /* أظهر استجابة اللمس فوراً. فحص صلاحية المشاهدة/الإعلان قد يستغرق
       ثواني، ولا ينبغي أن يبدو الزر ميتاً أثناء انتظاره. */
    const fetchKey = preferredQuality ? `${site}::${preferredQuality}` : site;
    activeSlotKeyRef.current = preferredQuality ? pickerSlotKey(site, preferredQuality) : null;
    if (preferredQuality) {
      setSlotStatus(prev => ({ ...prev, [pickerSlotKey(site, preferredQuality)]: "fetching" }));
    }
    const priorPlayback = progressivePlaybackRef.current;
    if (priorPlayback && priorPlayback.fetchKey !== fetchKey) {
      priorPlayback.retryPending = false;
      priorPlayback.fallbackSources.length = 0;
      siteCtrls.current.get(priorPlayback.fetchKey)?.abort();
      progressivePlaybackRef.current = null;
    }
    /* منع الضغط المزدوج أثناء الجلب — يسمح بإعادة المحاولة بعد الفشل */
    if (inFlightSitesRef.current.has(fetchKey)) return;
    /* تحضير الحلقة التالية: مصدر نفس السيرفر/الجودة جُلب في آخر 90 ثانية.
       يُعاد التحقق من صلاحية الرابط الموقّع قبل التشغيل؛ أي فشل = المسار العادي. */
    if (excludeKeys.length === 0 && preferredQuality) {
      const entry = await nextEpisodePrefetcher.take<Src>(
        `anime:${sourceAnimeId || anime}:e${epNum}:${site}:${preferredQuality}`, { waitMs: 8_000 });
      if (entry && isMobilePlayable(entry.value)) {
        const check = await probeManifestOnly(getPlayUrl(entry.value), {
          headers: entry.value.headers, timeoutMs: 2_500,
          kindHint: entry.value.directType === "hls" ? "hls" : undefined,
        });
        if (check.ok) {
          fetchedSitesRef.current.add(fetchKey);
          setSlotStatus(prev => ({ ...prev, [pickerSlotKey(site, preferredQuality)]: "ready" }));
          setSources(prev => prev.some(item => item.candidateKey && item.candidateKey === entry.value.candidateKey)
            ? prev : [...prev, entry.value]);
          progressivePlaybackRef.current = {
            fetchKey, site, quality: preferredQuality, fallbackSources: [],
            attemptedKeys: entry.value.candidateKey ? [entry.value.candidateKey] : [],
            retryPending: false, streamOpen: false, hasStartedPlayback: true,
          };
          playSrc(entry.value);
          return;
        }
      }
    }
    /* إذا نجح سابقاً → شغّل أفضل مصدر من نفس الجودة فقط */
    if (fetchedSitesRef.current.has(fetchKey) && excludeKeys.length === 0 && site !== "anslayer") {
      const cached = sources.filter(s => s.site === site);
      const preferred = preferredQuality
        ? cached.find(s => getSrcQuality(s) === PICKER_QUALITY[preferredQuality] && isMobilePlayable(s))
        : undefined;
      const best = preferredQuality ? preferred : (cached.find(isMobilePlayable) ?? cached[0]);
      if (best) {
        const matchingFallbacks = cached.filter(source =>
          source !== best
          && (!best.candidateKey || source.candidateKey !== best.candidateKey)
          && isMobilePlayable(source)
          && (!preferredQuality || getSrcQuality(source) === PICKER_QUALITY[preferredQuality]),
        );
        progressivePlaybackRef.current = {
          fetchKey,
          site,
          quality: preferredQuality,
          fallbackSources: matchingFallbacks,
          attemptedKeys: best.candidateKey ? [best.candidateKey] : [],
          retryPending: false,
          streamOpen: false,
          hasStartedPlayback: true,
        };
        playSrc(best);
        return;
      }
      if (preferredQuality) {
        fetchedSitesRef.current.delete(fetchKey);
        setSlotStatus(prev => ({ ...prev, [pickerSlotKey(site, preferredQuality)]: "failed" }));
      }
      return;
    }

    inFlightSitesRef.current.add(fetchKey);
    const previousPlayback = progressivePlaybackRef.current;
    const requestExcludeKeys = [...new Set([
      ...excludeKeys,
      ...(previousPlayback?.fetchKey === fetchKey ? previousPlayback.attemptedKeys : []),
    ])].slice(0, 12);
    const playback: ProgressivePlayback = previousPlayback?.fetchKey === fetchKey
      ? previousPlayback
      : {
          fetchKey,
          site,
          quality: preferredQuality,
          fallbackSources: [],
          attemptedKeys: [],
          retryPending: false,
          streamOpen: false,
          hasStartedPlayback: false,
        };
    playback.site = site;
    playback.quality = preferredQuality;
    if (excludeKeys.length > 0) playback.hasStartedPlayback = false;
    requestExcludeKeys.forEach(key => {
      if (!playback.attemptedKeys.includes(key)) playback.attemptedKeys.push(key);
    });
    playback.streamOpen = true;
    progressivePlaybackRef.current = playback;
    const attemptedBeforeRequest = playback.attemptedKeys.length;

    const base = getBaseUrl();
    const qs = new URLSearchParams({
      anime: sourceAnimeId || "0", ep: String(epNum), title: titleStr,
      english: englishStr, format: format || "",
      year: year || "", episodes: episodes || "", native: native || "",
    });
    const lookupSiteTag = site.replace(/[^a-z0-9_-]/gi, "").slice(0, 12) || "source";
    const lookupTraceId = `${playbackTraceId}-s-${lookupSiteTag}`;
    qs.set("trace", lookupTraceId);
    qs.set("site", site);
    withDirectStreamParams(qs);
    qs.set("anilistId", sourceAnimeId || "0");
    if (externalIdSource) qs.set("src", externalIdSource);
    qs.set("titles", JSON.stringify(titleVariants));
    if (preferredQuality && !skipQualityParam) qs.set("quality", preferredQuality);
    qs.set("progressive", "1");
    if (requestExcludeKeys.length) qs.set("exclude", JSON.stringify(requestExcludeKeys));
    if (titleArStr) qs.set("titleAr", titleArStr);
    if (site === "anslayer" && anslayerId) qs.set("anslayerId", anslayerId);
    if (site === "animewitcher" && awAnimeId) qs.set("awAnimeId", awAnimeId);

    let tid: ReturnType<typeof setTimeout> | null = null;
    let siteCtrl: AbortController | null = null;
    let receivedCandidate = false;
    let receivedCandidateCount = 0;
    let rejectedCandidateCount = 0;
    let streamDoneSeen = false;
    let lookupStartedAt = Date.now();
    let bestAlternateCandidate: Src | null = null;
    let retryWithoutQuality = false;
    const markQualityFailed = () => {
      if (!preferredQuality) return;
      setSlotStatus(prev => ({ ...prev, [pickerSlotKey(site, preferredQuality)]: "failed" }));
    };
    try {
      lookupStartedAt = Date.now();
      if (!isMountedRef.current || progressivePlaybackRef.current !== playback) return;
      const currentSiteCtrl = new AbortController();
      siteCtrl = currentSiteCtrl;
      /* تسجيل الـ controller لضمان إلغائه عند الخروج من الشاشة */
      siteCtrls.current.set(fetchKey, currentSiteCtrl);
      const timeout = Math.max(SITE_TIMEOUT_MS, SITE_TIMEOUT_MAP[site] ?? 0);
      tid = setTimeout(() => currentSiteCtrl.abort(), timeout);

      const acceptPlayableCandidate = (mapped: Src, candidateKey: string, kind?: string) => {
        receivedCandidate = true;
        receivedCandidateCount++;
        if (kind === "primary") {
          console.info(
            `[playback-trace] id=${lookupTraceId} component=source stage=first_candidate site=${lookupSiteTag} elapsed_ms=${Date.now() - lookupStartedAt} quality=${getSrcQuality(mapped)}`,
          );
        } else {
          console.info(
            `[playback-trace] id=${lookupTraceId} component=source stage=backup_candidate site=${lookupSiteTag} elapsed_ms=${Date.now() - lookupStartedAt} quality=${getSrcQuality(mapped)}`,
          );
        }
        fetchedSitesRef.current.add(fetchKey);
        if (preferredQuality) {
          setSlotStatus(prev => ({ ...prev, [pickerSlotKey(site, preferredQuality)]: "ready" }));
        }
        setSources(prev => prev.some(item => item.candidateKey === candidateKey && candidateKey !== "")
          ? prev
          : [...prev, mapped]);

        if (!playback.hasStartedPlayback || playback.retryPending) {
          playback.retryPending = false;
          playback.hasStartedPlayback = true;
          if (candidateKey && !playback.attemptedKeys.includes(candidateKey)) playback.attemptedKeys.push(candidateKey);
          playSrc(mapped);
        } else if (!playback.fallbackSources.some(item => item.candidateKey === candidateKey && candidateKey !== "")) {
          playback.fallbackSources.push(mapped);
        }
      };

      // On-demand direct resolution for Donghua servers (DX 1 / DX 2 / DX 3) — extracted ONLY on tap
      if (Platform.OS !== "web" && (site === "donghua_ax" || site === "donghua_ak" || site === "donghua_ds") && !currentSiteCtrl.signal.aborted && isMountedRef.current) {
        const resolvedList = await resolveDonghuaSiteOnPhone({
          site,
          title: titleStr,
          englishTitle: englishStr,
          synonyms: donghuaSynonymsRef.current,
          episode: epNum,
          preferredQuality,
          signal: currentSiteCtrl.signal,
        });
        if (resolvedList.length > 0 && isMountedRef.current && progressivePlaybackRef.current === playback) {
          const siteTag = site === "donghua_ax" ? "DX 1" : site === "donghua_ak" ? "DX 2" : "DX 3";
          const toDonghuaSrc = (item: DonghuaPhoneResolvedSource, idx: number): Src => ({
            site,
            name: siteTag,
            label: `${siteTag} · ${item.quality || "تلقائي"}`,
            quality: idx === 0 ? (preferredQuality || item.quality) : item.quality,
            url: item.url,
            directUrl: item.url,
            rawUrl: item.url,
            directType: item.isHls ? "hls" : "mp4",
            isEmbed: false,
            deliveryMode: "direct",
            headers: item.headers,
            subtitleUrl: item.subtitleUrl,
            candidateKey: `${site}-phone-${idx}-${item.quality}`,
          });
          const primarySrc = toDonghuaSrc(resolvedList[0], 0);
          if (primarySrc.subtitleUrl) setGlobalSubUrl(primarySrc.subtitleUrl);
          resolvedList.slice(1).forEach((fb, i) => {
            const fbSrc = toDonghuaSrc(fb, i + 1);
            playback.fallbackSources.push(fbSrc);
            setSources(prev => prev.some(item => item.candidateKey === fbSrc.candidateKey) ? prev : [...prev, fbSrc]);
          });
          streamDoneSeen = true;
          playback.streamOpen = false;
          acceptPlayableCandidate(primarySrc, primarySrc.candidateKey!, "primary");
          return;
        }
        throw new Error("donghua source unavailable");
      }

      // On-demand direct resolution for AnimeRift servers (CR2 / BBZ / CR2 DUB) — 0% VPS load
      if (Platform.OS !== "web" && isAnimeRiftSite(site) && !currentSiteCtrl.signal.aborted && isMountedRef.current) {
        const riftResolved = await resolveAnimeRiftOnPhone({
          site,
          title: titleStr,
          english: englishStr,
          titles: titleVariants,
          format: format || "",
          year: year || "",
          epNum,
          preferredQuality,
          isDownload: false,
          signal: currentSiteCtrl.signal,
        });
        if (riftResolved?.url && isMountedRef.current && progressivePlaybackRef.current === playback) {
          const candidateKey = `${site}-phone-${riftResolved.quality}`;
          if (!requestExcludeKeys.includes(candidateKey)) {
            const mappedRift: Src = {
              site,
              name: riftResolved.name,
              label: riftResolved.label,
              quality: preferredQuality || riftResolved.quality,
              url: riftResolved.url,
              directUrl: riftResolved.url,
              rawUrl: riftResolved.url,
              directType: riftResolved.directType,
              isEmbed: false,
              deliveryMode: "direct",
              headers: riftResolved.headers,
              candidateKey,
            };
            streamDoneSeen = true;
            playback.streamOpen = false;
            acceptPlayableCandidate(mappedRift, candidateKey, "primary");
            return;
          }
        }
        throw new Error("animerift source unavailable");
      }

            // Phone-first direct resolution for AD 1 (Anime4Up A4SL 1.2 + MegaMax Inertia, 0% VPS load)
      if (Platform.OS !== "web" && site === "anime4up2_hard" && !excludeKeys.length && !currentSiteCtrl.signal.aborted && isMountedRef.current) {
        const ad1Fast = await resolveAd1OnPhone({
          title: titleStr,
          english: englishStr,
          epNum,
          preferredQuality,
          forDownload: false,
          signal: currentSiteCtrl.signal,
        });
        if (ad1Fast?.primary?.url && isMountedRef.current && progressivePlaybackRef.current === playback) {
          const toAd1Src = (item: Ad1PhoneResolvedSource, idx: number): Src => ({
            site: "anime4up2_hard",
            name: item.name,
            label: item.label,
            quality: preferredQuality || item.quality,
            url: item.url,
            directUrl: item.url,
            rawUrl: item.url,
            directType: item.directType,
            isEmbed: false,
            deliveryMode: item.clientExtract ? "client-extract" : "direct",
            headers: item.headers,
            clientExtract: item.clientExtract,
            candidateKey: `ad1-phone-${idx}-${item.quality}`,
          });
          const primarySrc = toAd1Src(ad1Fast.primary, 0);
          ad1Fast.fallbacks.forEach((fb, i) => {
            const fbSrc = toAd1Src(fb, i + 1);
            playback.fallbackSources.push(fbSrc);
            setSources(prev => prev.some(item => item.candidateKey === fbSrc.candidateKey) ? prev : [...prev, fbSrc]);
          });
          streamDoneSeen = true;
          playback.streamOpen = false;
          acceptPlayableCandidate(primarySrc, primarySrc.candidateKey!, "primary");
          return;
        }
      }

      console.info(`[playback-trace] id=${lookupTraceId} component=source stage=request site=${lookupSiteTag}`);
      const res = await secureStreamFetch(`${base}/api/anime/fetch-source?${qs.toString()}`, { signal: currentSiteCtrl.signal });
      console.info(
        `[playback-trace] id=${lookupTraceId} component=source stage=response site=${lookupSiteTag} status=${res.status} elapsed_ms=${Date.now() - lookupStartedAt}`,
      );

      if (!res.ok || !isMountedRef.current || !res.body) throw new Error("progressive fetch failed");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let eventBuffer = "";
      const requestedTier = preferredQuality ? PICKER_QUALITY[preferredQuality] : undefined;

      const handleSseBlock = (block: string) => {
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (!dataLines.length) return;
        let payload: any;
        try { payload = JSON.parse(dataLines.join("\n")); } catch { return; }
        if (eventName === "done" || eventName === "error") {
          streamDoneSeen = true;
          playback.streamOpen = false;
          return;
        }
        if (progressivePlaybackRef.current !== playback) return;
        if (eventName === "rejected") {
          rejectedCandidateCount++;
          const rejectedKey = String(payload?.candidateKey || "");
          if (
            /^[a-f0-9]{20}$/i.test(rejectedKey)
            && !playback.attemptedKeys.includes(rejectedKey)
          ) playback.attemptedKeys.push(rejectedKey);
          return;
        }
        if (eventName !== "source" || !payload?.source) return;
        const sourceEventCount = receivedCandidateCount + rejectedCandidateCount + 1;
        const raw = payload.source as Src;
        const sourceSite = raw.site || site;
        const candidateKey = String(payload.candidateKey || raw.candidateKey || "");
        const mapped = normalizeKawaiiMobileSource({
          ...raw,
          candidateKey,
          site: sourceSite,
          quality: raw.quality || preferredQuality || undefined,
          directUrl: resolveUrl(raw.directUrl, base),
          url: resolveUrl(raw.url, base),
          subtitleUrl: normalizeProviderSubtitleUrl(sourceSite, raw.subtitleUrl, base),
        }, base);
        const checkEmbedUrl = (mapped.directUrl || mapped.url || "").toLowerCase();
        const hasDirectClientExtract = isDirectStreamActive() && Boolean(mapped.clientExtract?.embedUrl && isValidSourceUrl(mapped.clientExtract.embedUrl));
        const hardRejectReason = isBlockedSource(mapped) ? "blocked"
          : (checkEmbedUrl.includes("mega.nz") || checkEmbedUrl.includes("mega.co.nz")) ? "unsupported_embed"
          : (Platform.OS !== "web" && mapped.isEmbed && !needsHiddenResolve(mapped)) ? "unsupported_embed"
          : (!hasDirectClientExtract && !isValidSourceUrl(getPlayUrl(mapped))) ? "invalid_url"
          : !isMobilePlayable(mapped) ? "not_playable"
          : "";
        if (hardRejectReason) {
          rejectedCandidateCount++;
          if (candidateKey && !playback.attemptedKeys.includes(candidateKey)) playback.attemptedKeys.push(candidateKey);
          console.info(
            `[playback-trace] id=${lookupTraceId} component=source stage=candidate_rejected site=${lookupSiteTag} reason=${hardRejectReason} quality=${getSrcQuality(mapped)} event=${sourceEventCount} elapsed_ms=${Date.now() - lookupStartedAt}`,
          );
          return;
        }
        if (requestedTier && getSrcQuality(mapped) !== requestedTier) {
          /* احتفظ بأول مرشح صالح كبديل فوري إذا أعاد المزود (مثل AD أو AF أو SA)
             تسمية جودة مختلفة عن المطلوبة، حتى لا يفشل السيرفر أو يتأخر. */
          if (!bestAlternateCandidate) {
            bestAlternateCandidate = { ...mapped, quality: preferredQuality || mapped.quality };
          }
          return;
        }
        acceptPlayableCandidate(mapped, candidateKey, payload.kind);
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        eventBuffer += decoder.decode(value, { stream: true });
        const blocks = eventBuffer.split(/\r?\n\r?\n/);
        eventBuffer = blocks.pop() || "";
        blocks.forEach(handleSseBlock);
      }
      eventBuffer += decoder.decode();
      if (eventBuffer.trim()) handleSseBlock(eventBuffer);
      if (!receivedCandidate && bestAlternateCandidate) {
        acceptPlayableCandidate(
          bestAlternateCandidate,
          (bestAlternateCandidate as Src).candidateKey || "",
          "primary",
        );
      }
      if (!receivedCandidate && Platform.OS !== "web" && site === "anime4up2_hard" && !currentSiteCtrl.signal.aborted && isMountedRef.current) {
        const ad1Phone = await resolveAd1OnPhone({
          title: titleStr,
          english: englishStr,
          epNum,
          preferredQuality,
          forDownload: false,
          signal: currentSiteCtrl.signal,
        });
        if (ad1Phone?.primary?.url && isMountedRef.current && progressivePlaybackRef.current === playback) {
          const toAd1Src = (item: Ad1PhoneResolvedSource, idx: number): Src => ({
            site: "anime4up2_hard",
            name: item.name,
            label: item.label,
            quality: preferredQuality || item.quality,
            url: item.url,
            directUrl: item.url,
            rawUrl: item.url,
            directType: item.directType,
            isEmbed: false,
            deliveryMode: item.clientExtract ? "client-extract" : "direct",
            headers: item.headers,
            clientExtract: item.clientExtract,
            candidateKey: `ad1-phone-${idx}-${item.quality}`,
          });
          const primarySrc = toAd1Src(ad1Phone.primary, 0);
          ad1Phone.fallbacks.forEach((fb, i) => {
            const fbSrc = toAd1Src(fb, i + 1);
            playback.fallbackSources.push(fbSrc);
            setSources(prev => prev.some(item => item.candidateKey === fbSrc.candidateKey) ? prev : [...prev, fbSrc]);
          });
          acceptPlayableCandidate(primarySrc, primarySrc.candidateKey!, "primary");
        }
      }
      if (!receivedCandidate && isDirectStreamActive() && site === "anime4up2" && !currentSiteCtrl.signal.aborted && isMountedRef.current) {
        const ad2Phone = await resolveAd2OnPhone(externalIdSource ? 0 : Number(sourceAnimeId || anime || 0), epNum, currentSiteCtrl.signal);
        if (ad2Phone?.primary?.url && isMountedRef.current && progressivePlaybackRef.current === playback) {
          const toAd2Src = (item: Ad2PhoneResolvedSource, idx: number): Src => ({
            site: "anime4up2",
            name: item.name,
            label: item.label,
            quality: preferredQuality || item.quality,
            url: item.url,
            directUrl: item.url,
            rawUrl: item.url,
            directType: "hls",
            isEmbed: false,
            deliveryMode: "direct",
            headers: item.headers,
            subtitleUrl: item.subtitleUrl,
            skipIntro: item.skipIntro,
            skipOutro: item.skipOutro,
            candidateKey: `ad2-phone-${idx}-${item.label}`,
          });
          const primarySrc = toAd2Src(ad2Phone.primary, 0);
          ad2Phone.fallbacks.forEach((fb, i) => {
            const fbSrc = toAd2Src(fb, i + 1);
            playback.fallbackSources.push(fbSrc);
            setSources(prev => prev.some(item => item.candidateKey === fbSrc.candidateKey) ? prev : [...prev, fbSrc]);
          });
          acceptPlayableCandidate(primarySrc, primarySrc.candidateKey!, "primary");
        }
      }
      playback.streamOpen = false;
      console.info(
        `[playback-trace] id=${lookupTraceId} component=source stage=stream_end site=${lookupSiteTag} elapsed_ms=${Date.now() - lookupStartedAt} candidates=${receivedCandidateCount} rejected=${rejectedCandidateCount} done=${streamDoneSeen}`,
      );
      if (!isMountedRef.current) return;
      if (!receivedCandidate && !playback.retryPending) {
        if (site === "animeify" && preferredQuality && !skipQualityParam) {
          playback.retryPending = true;
          retryWithoutQuality = true;
        } else if (
          playback.attemptedKeys.length > attemptedBeforeRequest
          && playback.attemptedKeys.length < 12
        ) {
          playback.retryPending = true;
        } else {
          throw new Error("no playable candidate in requested quality");
        }
      }
      if (receivedCandidate) fetchedSitesRef.current.add(fetchKey);
    } catch (error) {
      playback.streamOpen = false;
      console.warn(
        `[playback-trace] id=${lookupTraceId} component=source stage=stream_error site=${lookupSiteTag} elapsed_ms=${Date.now() - lookupStartedAt} reason=${siteCtrl?.signal.aborted ? "aborted" : error instanceof Error ? error.name : "unknown"}`,
      );
      if (siteCtrl?.signal.aborted) {
        if (isMountedRef.current) {
          fetchedSitesRef.current.delete(fetchKey);
          markQualityFailed();
        }
        return;
      }
      if (!receivedCandidate && !playback.retryPending && isMountedRef.current) {
        markQualityFailed();
        fetchedSitesRef.current.delete(fetchKey);
      }
    } finally {
      /* نضمن مسح الـ timeout دائماً — حتى عند abort أو خطأ */
      if (tid !== null) clearTimeout(tid);
      inFlightSitesRef.current.delete(fetchKey);
      siteCtrls.current.delete(fetchKey); // تنظيف الـ controller بعد انتهاء الطلب
      playback.streamOpen = false;
      if (playback.retryPending && progressivePlaybackRef.current === playback && isMountedRef.current) {
        playback.retryPending = false;
        const fallback = playback.fallbackSources.shift();
        if (fallback) {
          if (fallback.candidateKey && !playback.attemptedKeys.includes(fallback.candidateKey)) {
            playback.attemptedKeys.push(fallback.candidateKey);
          }
          playSrc(fallback);
        } else if (retryWithoutQuality) {
          const excluded = [...playback.attemptedKeys];
          setTimeout(() => {
            void handlePickSiteRef.current(site, preferredQuality, excluded, true);
          }, 0);
        } else if (playback.attemptedKeys.length < 12) {
          const excluded = [...playback.attemptedKeys];
          setTimeout(() => {
            void handlePickSiteRef.current(site, preferredQuality, excluded, skipQualityParam);
          }, 0);
        } else {
          markQualityFailed();
        }
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anime, sourceAnimeId, epNum, titleStr, englishStr, titleArStr, format, year, episodes, native, playSrc, anslayerId, sources, playbackTraceId]);
  handlePickSiteRef.current = handlePickSite;

  /* ── مزامنة حالة التنزيل من Global Singleton ── */
  useEffect(() => {
    const animeIdNum = isAwDubbed
      ? Math.abs(Array.from(awSeries || titleStr).reduce((acc, ch) => ((acc << 5) - acc) + ch.charCodeAt(0), 0)) || 900001
      : (parseInt(anime || "0", 10) || 0);
    let cancelled = false;
    const sync = () => {
      const snapshot = getActiveDownloadsSnapshot();
      /* خريطة: site:quality → ActiveDownload للحلقة الحالية فقط */
      const activeForEp = new Map(
        snapshot
          .filter(d => d.animeId === animeIdNum && d.ep === epNum)
          .map(d => [`${d.site}:${downloadQualityKey(d.quality)}`, d])
      );
      const activeStatusByKey: Record<string, string> = {};
      for (const [stateKey, d] of activeForEp) {
        activeStatusByKey[stateKey] = d.status;
      }
      for (const pendingKey of startingDlKeysRef.current) {
        if (!activeStatusByKey[pendingKey]) activeStatusByKey[pendingKey] = "downloading";
      }
      const queuedKeys = new Set<string>();
      for (const [stateKey, d] of activeForEp) {
        if ((d as any).queued) queuedKeys.add(stateKey);
      }
      const queuedSig = Array.from(queuedKeys).sort().join(",");
      const progressSig = Array.from(activeForEp.entries())
        .map(([k, d]) => `${k}:${Math.floor(((d.progress || 0) * 100) / 2) * 2}:${(d as any).queued ? "q" : ""}`)
        .sort().join("|");
      const nowTick = Date.now();
      const queuedChanged = !lastDlProgressSigRef.current.endsWith(`#q=${queuedSig}`);
      const fullProgSig = `${progressSig}#q=${queuedSig}`;
      if (fullProgSig !== lastDlProgressSigRef.current && (queuedChanged || nowTick - lastDlProgressRenderAtRef.current >= 1_500)) {
        lastDlProgressSigRef.current = fullProgSig;
        lastDlProgressRenderAtRef.current = nowTick;
        setDownloadQueuedKeys(queuedKeys);
        setDownloadProgress(prev => {
          const next = { ...prev };
          for (const [stateKey, d] of activeForEp) {
            next[stateKey] = d.progress;
          }
          return next;
        });
      }
      // Reading + parsing the whole downloads store on every progress tick
      // (and re-rendering this 6k-line screen) froze the UI when several
      // tasks ran. Only reconcile button states when statuses change.
      const statusSig = Object.entries(activeStatusByKey).sort().map(([k, v]) => `${k}:${v}`).join("|");
      if (statusSig === lastDlSyncSigRef.current) return;
      lastDlSyncSigRef.current = statusSig;
      getDownloads().then((list) => {
        if (cancelled) return;
        const completedKeys = new Set<string>();
        for (const item of list) {
          if (item.animeId === animeIdNum && item.ep === epNum) {
            completedKeys.add(`${item.site}:${downloadQualityKey(item.quality)}`);
          }
        }
        setDownloadStates(prev =>
          reconcileDownloadButtonStates({
            prevStates: prev,
            activeStatusByKey,
            completedKeys,
          }) as Record<string, "idle" | "downloading" | "done" | "error">,
        );
      }).catch(() => {});
    };
    sync(); // قراءة فورية عند mount
    const unsub = subscribeActiveDownloads(sync);
    return () => {
      cancelled = true;
      unsub();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anime, epNum]);

  const tryAdmAcrossCandidates = useCallback(async (params: {
    site: string;
    candidates: Src[];
    preferredQuality?: QualityKey;
    wantedQuality?: string;
    base: string;
    isAwDubbedFlag: boolean;
    alreadyFreshRift?: boolean;
  }): Promise<{ ok: true; directUrl: string; src: Src; headers?: Record<string, string> } | { ok: false; messageAr: string }> => {
    const { site, candidates, preferredQuality, wantedQuality, base, isAwDubbedFlag, alreadyFreshRift } = params;
    const isDirectMp4 = (s: Src) =>
      isDirectPlayable(s) && s.directType !== "hls" && !isHlsMediaUrl(getPlayUrl(s));

    const seenKeys = new Set<string>();
    const ordered = [...candidates]
      .filter((s) => {
        if (!s || !isDirectPlayable(s)) return false;
        const k = getPlayUrl(s);
        if (!k || seenKeys.has(k)) return false;
        seenKeys.add(k);
        return true;
      })
      .sort((a, b) => {
        const aExact = wantedQuality && getSrcQuality(a) === wantedQuality ? 100 : 0;
        const bExact = wantedQuality && getSrcQuality(b) === wantedQuality ? 100 : 0;
        const aMp4 = isDirectMp4(a) ? 50 : 0;
        const bMp4 = isDirectMp4(b) ? 50 : 0;
        const aHost = scoreAdmCandidateHost({
          url: getPlayUrl(a),
          rawUrl: a.rawUrl,
          directUrl: a.directUrl,
          directType: a.directType,
        });
        const bHost = scoreAdmCandidateHost({
          url: getPlayUrl(b),
          rawUrl: b.rawUrl,
          directUrl: b.directUrl,
          directType: b.directType,
        });
        return (bExact + bMp4 + bHost) - (aExact + aMp4 + aHost);
      });

    let lastMsg = "هذا السيرفر لا يوفر رابط MP4 خارجي مباشر صالح لـ ADM.";
    let sawProbeFailure = false;

    const testOne = async (cand: Src) => {
      const candRawUrl = getPlayUrl(cand);
      const candHeaders = cand.headers || extractProxyHeaders(candRawUrl);
      const check = await resolveStrictAdmUrlForClient({
        url: candRawUrl,
        rawUrl: cand.rawUrl,
        directUrl: cand.directUrl,
        directType: cand.directType,
        site: isAwDubbedFlag ? "animewitcher" : site,
        isEmbed: cand.isEmbed,
        headers: candHeaders,
        apiBase: base,
      });
      if (check.eligible && check.directUrl) {
        return { ok: true as const, directUrl: check.directUrl, src: cand, headers: candHeaders };
      }
      if (check.reason === "device_probe_rejected") {
        sawProbeFailure = true;
        lastMsg = check.messageAr || lastMsg;
      } else if (!sawProbeFailure && check.messageAr) {
        lastMsg = check.messageAr;
      }
      return null;
    };

    for (const cand of ordered) {
      const hit = await testOne(cand);
      if (hit) return hit;
    }

    // For AnimeRift (AX / AX dub), retry with a fresh signed link and then playback link
    // if the initial cached/download URL expired or hit a CDN protection page.
    if (Platform.OS !== "web" && isAnimeRiftSite(site)) {
      const attempts = alreadyFreshRift ? [false] : [true, false];
      for (const isDlFlag of attempts) {
        const freshRift = await resolveAnimeRiftOnPhone({
          site,
          title: titleStr,
          english: englishStr,
          titles: titleVariants,
          format: format || "",
          year: year || "",
          epNum,
          preferredQuality,
          isDownload: isDlFlag,
          forceFresh: true,
        });
        if (!freshRift?.url) continue;
        const freshUrl = freshRift.url;
        if (seenKeys.has(freshUrl)) continue;
        seenKeys.add(freshUrl);
        const freshSrc: Src = {
          site,
          name: freshRift.name,
          label: freshRift.label,
          quality: freshRift.quality,
          url: freshUrl,
          directUrl: freshUrl,
          rawUrl: freshUrl,
          directType: freshRift.directType,
          isEmbed: false,
          deliveryMode: "direct",
          headers: freshRift.headers,
        };
        const hit = await testOne(freshSrc);
        if (hit) return hit;
      }
    }

    // Universal ADM Pass 2 (Selected server via signed VPS relay / HLS-to-MP4 remux):
    // Enables ADM for NV (Telegram VIP), AW/SA/AS/AF protected MP4s, and HLS-only
    // servers (KW, MP, RE, AD, HD, BBZ, DX) when no direct external MP4 succeeded above.
    const serverAssistPool = ordered.filter((c) => !c.isEmbed).slice(0, 2);
    for (const cand of serverAssistPool) {
      let candUrl = getPlayUrl(cand);
      let candDirect = cand.directUrl;
      let candRaw = cand.rawUrl;
      let candType = cand.directType;
      let candHeaders = cand.headers || extractProxyHeaders(candUrl);
      if (cand.clientExtract?.embedUrl) {
        try {
          const extracted = await extractDirectStreamOnPhone({
            ...cand.clientExtract,
            referer: cand.clientExtract.referer || candHeaders?.Referer || "",
          });
          if (extracted?.url) {
            candUrl = extracted.url;
            candDirect = extracted.url;
            candRaw = extracted.url;
            candType = extracted.type;
            candHeaders = extracted.headers;
          }
        } catch {}
      }
      const universalCheck = await resolveUniversalAdmUrlForClient({
        url: candUrl,
        rawUrl: candRaw,
        directUrl: candDirect,
        directType: candType,
        site: isAwDubbedFlag ? "animewitcher" : site,
        isEmbed: cand.isEmbed,
        headers: candHeaders,
        apiBase: base,
        title: displayTitle,
        ep: epNum,
        quality: getSrcQuality(cand),
        skipDirectTier: true,
      });
      if (universalCheck.eligible && universalCheck.directUrl) {
        return { ok: true as const, directUrl: universalCheck.directUrl, src: cand, headers: candHeaders };
      }
      if (universalCheck.messageAr) {
        lastMsg = universalCheck.messageAr;
      }
      if (universalCheck.serverBusy) break;
    }

        // Smart Cross-Server ADM Auto-Finder (0% VPS bandwidth):
    // 1) Try already-loaded direct MP4 candidates from OTHER servers of this episode
    const crossLoaded = pickCrossServerAdmCandidates(sources, {
      excludeSite: site,
      wantedQuality,
    });
    for (const alt of crossLoaded) {
      const altUrl = getPlayUrl(alt);
      if (!altUrl || seenKeys.has(altUrl)) continue;
      seenKeys.add(altUrl);
      const altHeaders = alt.headers || extractProxyHeaders(altUrl);
      const altCheck = await resolveStrictAdmUrlForClient({
        url: altUrl,
        rawUrl: alt.rawUrl,
        directUrl: alt.directUrl,
        directType: alt.directType,
        site: isAwDubbedFlag ? "animewitcher" : alt.site,
        isEmbed: alt.isEmbed,
        headers: altHeaders,
        apiBase: base,
      });
      if (altCheck.eligible && altCheck.directUrl) {
        return { ok: true as const, directUrl: altCheck.directUrl, src: alt, headers: altHeaders };
      }
    }

    // 2) On phone (non-aw-dubbed), try fast on-phone MP4 resolvers (AD1 & AnimeRift CR2)
    //    if they were not the failing site — 0% VPS load, high ADM success rate.
    if (Platform.OS !== "web" && !isAwDubbedFlag) {
      const altSites: Array<"anime4up2_hard" | "animerift_cr2"> = [];
      if (site !== "anime4up2_hard" && DOWNLOAD_SOURCE_SITES.has("anime4up2_hard")) {
        altSites.push("anime4up2_hard");
      }
      if (!isAnimeRiftSite(site) && DOWNLOAD_SOURCE_SITES.has("animerift_cr2")) {
        altSites.push("animerift_cr2");
      }
      for (const altSite of altSites) {
        try {
          if (altSite === "anime4up2_hard") {
            const ad1Res = await resolveAd1OnPhone({
              title: titleStr,
              english: englishStr,
              epNum,
              preferredQuality,
              forDownload: true,
            });
            const ad1List = ad1Res?.primary?.url ? [ad1Res.primary, ...(ad1Res.fallbacks || [])] : [];
            for (const item of ad1List) {
              if (!item?.url || seenKeys.has(item.url) || item.directType === "hls") continue;
              seenKeys.add(item.url);
              const altSrc: Src = {
                site: "anime4up2_hard",
                name: item.name,
                label: item.label,
                quality: item.quality,
                url: item.url,
                directUrl: item.url,
                rawUrl: item.url,
                directType: item.directType,
                isEmbed: false,
                deliveryMode: "direct",
                headers: item.headers,
              };
              const altCheck = await resolveStrictAdmUrlForClient({
                url: altSrc.url,
                rawUrl: altSrc.rawUrl,
                directUrl: altSrc.directUrl,
                directType: altSrc.directType,
                site: "anime4up2_hard",
                isEmbed: false,
                headers: altSrc.headers,
                apiBase: base,
              });
              if (altCheck.eligible && altCheck.directUrl) {
                return { ok: true as const, directUrl: altCheck.directUrl, src: altSrc, headers: altSrc.headers };
              }
            }
          } else if (altSite === "animerift_cr2") {
            const riftRes = await resolveAnimeRiftOnPhone({
              site: "animerift_cr2",
              title: titleStr,
              english: englishStr,
              titles: titleVariants,
              format: format || "",
              year: year || "",
              epNum,
              preferredQuality,
              isDownload: true,
              forceFresh: false,
            });
            if (riftRes?.url && !seenKeys.has(riftRes.url) && riftRes.directType !== "hls") {
              seenKeys.add(riftRes.url);
              const altSrc: Src = {
                site: "animerift_cr2",
                name: riftRes.name,
                label: riftRes.label,
                quality: riftRes.quality,
                url: riftRes.url,
                directUrl: riftRes.url,
                rawUrl: riftRes.url,
                directType: riftRes.directType,
                isEmbed: false,
                deliveryMode: "direct",
                headers: riftRes.headers,
              };
              const altCheck = await resolveStrictAdmUrlForClient({
                url: altSrc.url,
                rawUrl: altSrc.rawUrl,
                directUrl: altSrc.directUrl,
                directType: altSrc.directType,
                site: "animerift_cr2",
                isEmbed: false,
                headers: altSrc.headers,
                apiBase: base,
              });
              if (altCheck.eligible && altCheck.directUrl) {
                return { ok: true as const, directUrl: altCheck.directUrl, src: altSrc, headers: altSrc.headers };
              }
            }
          }
        } catch {
          /* best-effort cross-server ADM probe */
        }
      }
    }

    return { ok: false, messageAr: lastMsg };
  }, [sources, displayTitle, titleStr, englishStr, titleVariants, format, year, epNum]);

  /* ── تنزيل حلقة من موقع معين (Global — يستمر عند التنقل) ── */
  const handleDownloadSite = useCallback(async (site: string, preferredQuality?: QualityKey, downloadMode: "internal" | "adm" | "1dm" = "internal", forceFresh = false): Promise<boolean> => {
    if (!isAwDubbed && !DOWNLOAD_SOURCE_SITES.has(site)) return false;
    const stateKey = preferredQuality ? `${site}:${preferredQuality}` : site;
    const wantedQuality = preferredQuality ? PICKER_QUALITY[preferredQuality] : undefined;
    const dlState = downloadStates[stateKey] || "idle";
    if (dlState === "downloading" || dlState === "done") return true;

    const siteSrcs = isAwDubbed
      ? sources.filter(s => s.awPickerKey === site || s.site === site)
      : sources.filter(s => s.site === site);
    const isDirectMp4Src = (s: Src) =>
      isDirectPlayable(s) && s.directType !== "hls" && !isHlsMediaUrl(getPlayUrl(s));
    const best = downloadMode === "adm"
      ? (wantedQuality
          ? siteSrcs.find(s => getSrcQuality(s) === wantedQuality && isDirectMp4Src(s))
          : undefined)
        ?? siteSrcs.find(isDirectMp4Src)
        ?? (wantedQuality
          ? siteSrcs.find(s => getSrcQuality(s) === wantedQuality && isDirectPlayable(s))
          : undefined)
        ?? siteSrcs.find(isDirectPlayable)
        ?? siteSrcs[0]
      : (wantedQuality
          ? siteSrcs.find(s => getSrcQuality(s) === wantedQuality && isDirectPlayable(s))
          : undefined) ?? siteSrcs.find(isDirectPlayable) ?? siteSrcs[0];
    if (!best || !isDirectPlayable(best)) return false;

    try {
      const rawUrl   = getPlayUrl(best);
      const headers  = best.headers || extractProxyHeaders(rawUrl);
      const base     = getBaseUrl();

      /* الترجمة الجانبية اختيارية: لا نمنع تنزيل الفيديو إذا لم تتوفر. */
      const subRaw     = (isAwDubbed || subtitlesDisabledForSite(site))
        ? undefined
        : (best.subtitleUrl || globalSubUrl);
      const subtitleCandidate = subRaw;
      const subtitleUrl = normalizeProviderSubtitleUrl(site, subtitleCandidate, base);

      if (downloadMode === "adm") {
        const admCheck = await tryAdmAcrossCandidates({
          site,
          candidates: siteSrcs,
          preferredQuality,
          wantedQuality,
          base,
          isAwDubbedFlag: isAwDubbed,
          alreadyFreshRift: false,
        });
        if (admCheck.ok) {
          await launchAdmDownload({
            directUrl: admCheck.directUrl,
            title: displayTitle,
            ep: epNum,
            quality: getSrcQuality(admCheck.src),
            headers: admCheck.headers,
            alreadyProbed: true,
            onFallbackInternal: () => {
              void handleDownloadSite(site, preferredQuality, "internal", isAnimeRiftSite(site));
            },
          });
          return true;
        }
        showAdmIneligibleAlert(admCheck.messageAr, () => {
          void handleDownloadSite(site, preferredQuality, "internal", isAnimeRiftSite(site));
        });
        return true;
      }
      if (downloadMode === "1dm") {
        const oneDmCands = [best, ...siteSrcs.filter(s => s !== best && isDirectPlayable(s))].slice(0, 3);
        let lastMsg = "تعذّر تجهيز رابط 1DM لهذا السيرفر.";
        for (const cand of oneDmCands) {
          const candBaseUrl = getPlayUrl(cand);
          let candUrl = candBaseUrl;
          let candDirect = cand.directUrl;
          let candRaw = cand.rawUrl;
          let candType = cand.directType;
          let candHeaders = cand.headers || extractProxyHeaders(candBaseUrl);
          if (cand.clientExtract?.embedUrl) {
            const extracted = await extractDirectStreamOnPhone({
              ...cand.clientExtract,
              referer: cand.clientExtract.referer || candHeaders?.Referer || "",
            }).catch(() => null);
            if (extracted?.url) {
              candUrl = extracted.url;
              candDirect = extracted.url;
              candRaw = extracted.url;
              candType = extracted.type;
              candHeaders = extracted.headers;
            }
          }
          const oneDmCheck = await resolveUniversalOneDmUrlForClient({
            url: candUrl,
            rawUrl: candRaw,
            directUrl: candDirect,
            directType: candType,
            site: isAwDubbed ? "animewitcher" : site,
            isEmbed: cand.isEmbed,
            headers: candHeaders,
            apiBase: base,
            title: displayTitle,
            ep: epNum,
            quality: getSrcQuality(cand),
          });
          if (oneDmCheck.eligible && oneDmCheck.directUrl) {
            await launchOneDmDownload({
              targetUrl: oneDmCheck.directUrl,
              title: displayTitle,
              ep: epNum,
              quality: getSrcQuality(cand),
              kind: oneDmCheck.oneDmKind === "hls" ? "hls" : "mp4",
              onFallbackInternal: () => {
                void handleDownloadSite(site, preferredQuality, "internal", isAnimeRiftSite(site));
              },
            });
            return true;
          }
          if (oneDmCheck.messageAr) lastMsg = oneDmCheck.messageAr;
        }
        showOneDmErrorAlert(lastMsg, () => {
          void handleDownloadSite(site, preferredQuality, "internal", isAnimeRiftSite(site));
        });
        return true;
      }

      let resolvedUrl = rawUrl;
      let resolvedDirectUrl = best.directUrl;
      let resolvedRawUrl = best.rawUrl;
      let resolvedType = best.directType;
      let resolvedHeaders = headers;
      let resolvedDelivery = best.deliveryMode;

      if (forceFresh && Platform.OS !== "web" && isAnimeRiftSite(site)) {
        const freshRift = await resolveAnimeRiftOnPhone({
          site,
          title: titleStr,
          english: englishStr,
          titles: titleVariants,
          format: format || "",
          year: year || "",
          epNum,
          preferredQuality,
          isDownload: true,
          forceFresh: true,
        });
        if (freshRift?.url) {
          resolvedUrl = freshRift.url;
          resolvedDirectUrl = freshRift.url;
          resolvedRawUrl = freshRift.url;
          resolvedType = freshRift.directType;
          resolvedHeaders = freshRift.headers;
          resolvedDelivery = "direct";
        }
      }

      if (best.clientExtract?.embedUrl) {
        const extracted = await extractDirectStreamOnPhone({
          ...best.clientExtract,
          referer: best.clientExtract.referer || resolvedHeaders?.Referer || "",
        });
        if (extracted?.url) {
          resolvedUrl = extracted.url;
          resolvedDirectUrl = extracted.url;
          resolvedRawUrl = extracted.url;
          resolvedType = extracted.type;
          resolvedHeaders = extracted.headers;
          resolvedDelivery = "client-extract";
        }
      }

      const mfCandidate = [resolvedUrl, resolvedDirectUrl, resolvedRawUrl].find(
        (u): u is string =>
          typeof u === "string" &&
          (u.includes("/api/aw-dubbed/mf-stream") || /https?:\/\/(?:www\.)?mediafire\.com\/(?:file|view|download)\//i.test(u)),
      );
      if (mfCandidate) {
        const mfDirect = await resolveMediaFireDirectOnPhone(mfCandidate, base);
        if (mfDirect?.url) {
          resolvedUrl = mfDirect.url;
          resolvedDirectUrl = mfDirect.url;
          resolvedRawUrl = mfDirect.url;
          resolvedType = "mp4";
          resolvedHeaders = mfDirect.headers;
          resolvedDelivery = "client-extract";
        }
      }

      const directMp4 = resolveDirectInternalMp4Download({
        url: resolvedUrl,
        rawUrl: resolvedRawUrl,
        directUrl: resolvedDirectUrl,
        directType: resolvedType,
        site: isAwDubbed ? "animewitcher" : site,
        deliveryMode: resolvedDelivery,
        headers: resolvedHeaders,
        baseUrl: base,
      });

      const [token, downloadToken] = await Promise.all([getAuthToken(), getDownloadToken()]);
      let finalDownloadUrl: string;
      let finalHeaders: Record<string, string> | undefined = resolvedHeaders;
      let finalHlsManifestUrl: string | undefined;

      if (directMp4.isDirect && directMp4.url) {
        finalDownloadUrl = directMp4.url;
        finalHeaders = directMp4.headers;
        finalHlsManifestUrl = undefined;
      } else {
        const cleanResolved = resolveUrl(resolvedUrl, base);
        // AW picker keys (aw-1-1080p) are not server site ids and a raw
        // external HLS URL is rejected by download-mp4: always wrap the
        // VPS fallback in hls-proxy; the phone still tries the raw
        // manifest first via hlsManifestUrl below.
        const fallbackProxyUrl = ensureVpsProxy(cleanResolved, resolvedHeaders, base, resolvedType === "hls");
        const isHlsDownload = resolvedType === "hls" || isHlsMediaUrl(fallbackProxyUrl) || isHlsMediaUrl(cleanResolved);
        finalDownloadUrl = (DOWNLOAD_SUBTITLE_SITES.has(site) || isHlsDownload)
          ? buildEmbeddedDownloadUrl(isAwDubbed ? "animewitcher" : site, fallbackProxyUrl, subtitleUrl, base, isHlsDownload)
          : fallbackProxyUrl;
        finalHlsManifestUrl = isHlsDownload ? (cleanResolved || fallbackProxyUrl) : undefined;
      }

      const numericId = isAwDubbed
        ? Math.abs(Array.from(awSeries || titleStr).reduce((acc, ch) => ((acc << 5) - acc) + ch.charCodeAt(0), 0)) || 900001
        : (parseInt(anime || "0", 10) || 0);
      startingDlKeysRef.current.add(stateKey);
      if (isMountedRef.current) {
        setDownloadStates(prev => ({ ...prev, [stateKey]: "downloading" }));
        setDownloadProgress(prev => ({ ...prev, [stateKey]: 0 }));
      }
      try {
        const outcome = await startGlobalDownload({
          animeId:  numericId,
          ep:       epNum,
          title:    displayTitle,
          cover:    coverUrl,
          site,
          quality:  getSrcQuality(best),
          url:      finalDownloadUrl,
          authToken: token,
          downloadToken,
          headers:  finalHeaders,
          subtitleUrl,
          hlsManifestUrl: finalHlsManifestUrl,
          fallbackSources: buildDownloadFallbackSources(sources, site, getSrcQuality(best), base, subtitleUrl),
        resolveContext: {
            sourceAnimeId: sourceAnimeId || String(anime || ""),
            title: titleStr, english: englishStr, titles: titleVariants,
            format: format || "", year: year || "", episodes: episodes || "",
            native: native || "", titleAr: titleArStr,
            anslayerId: anslayerId || undefined, awAnimeId: awAnimeId || undefined,
          },
        });
        if (outcome === "already_active" && isMountedRef.current) {
          setDownloadStates(prev => ({ ...prev, [stateKey]: "idle" }));
          Alert.alert(
            "قيد التنزيل بالفعل",
            "هذه الحلقة بنفس الجودة قيد التنزيل حالياً. يمكنك متابعتها من شاشة تنزيلاتي.",
            [
              { text: "عرض تنزيلاتي", onPress: () => router.push("/(tabs)/downloads" as any) },
              { text: "حسناً", style: "cancel" },
            ],
          );
        } else if (outcome === "already_completed" && isMountedRef.current) {
          setDownloadStates(prev => ({ ...prev, [stateKey]: "done" }));
          Alert.alert(
            "تم تنزيلها مسبقاً",
            "هذه الحلقة موجودة بالفعل في تنزيلاتي.",
            [
              { text: "عرض تنزيلاتي", onPress: () => router.push("/(tabs)/downloads" as any) },
              { text: "حسناً", style: "cancel" },
            ],
          );
        }
      } finally {
        startingDlKeysRef.current.delete(stateKey);
      }
      return true;
    } catch {
      if (isMountedRef.current) {
        setDownloadStates(prev => ({ ...prev, [stateKey]: "error" }));
      }
      return false;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAwDubbed, awSeries, titleStr, downloadStates, sources, anime, epNum, displayTitle, coverUrl, globalSubUrl, watchUnlocked]);

  /**
   * handleFetchAndDownload — يُنزَّل مباشرةً بدون الحاجة لفتح المشغّل أولاً.
   * - إذا كان المصدر مجلوباً مسبقاً وفيه رابط مباشر صالح → يُنزَّل فوراً.
   * - إذا لم يُجلب بعد → يجلبه بالوضع السريع (progressive=1&forDownload=1) ثم يبدأ التنزيل.
   */
  const handleFetchAndDownload = useCallback(async (site: string, preferredQuality: QualityKey, downloadMode: "internal" | "adm" | "1dm" = "internal") => {
    if (!isAwDubbed && !DOWNLOAD_SOURCE_SITES.has(site)) return;
    const stateKey = `${site}:${preferredQuality}`;
    const wantedQuality = PICKER_QUALITY[preferredQuality];
    const dlState = downloadStates[stateKey] || "idle";
    if (dlState === "downloading" || dlState === "done") return;
    if (dlFetchingRef.current.has(stateKey) || dlFetchingSites.has(stateKey)) return;

    /* أظهر استجابة اللمس/التحميل فوراً قبل فحص الصلاحية أو الشبكة حتى لا يبدو الزر غير مستجيب. */
    dlFetchingRef.current.add(stateKey);
    setDlFetchingSites(prev => { const s = new Set(prev); s.add(stateKey); return s; });
    if (dlState === "error") {
      setDownloadStates(prev => ({ ...prev, [stateKey]: "idle" }));
    }

    // Serialize rapid multi-server download presses 1-by-1 with a frame yield so
    // tapping multiple servers never launches parallel SSE/render storms or freezes the UI.
    const prevChain = dlFetchQueueRef.current;
    let releaseQueue!: () => void;
    dlFetchQueueRef.current = new Promise<void>((resolve) => { releaseQueue = resolve; });
    await prevChain.catch(() => {});
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (!isMountedRef.current) {
      dlFetchingRef.current.delete(stateKey);
      releaseQueue();
      return;
    }
    let tid: ReturnType<typeof setTimeout> | null = null;
    try {
      const allowed = await ensureDownloadAllowed();
      if (!allowed || !isMountedRef.current) return;

      if (isAwDubbed) {
        const ok = await handleDownloadSite(site, preferredQuality, downloadMode);
        if (!ok && isMountedRef.current) {
          setDownloadStates(prev => ({ ...prev, [stateKey]: "error" }));
        }
        return;
      }
      /* لا تعتمد على fetchedSitesRef وحده — تحقق فعلياً من وجود مصدر مباشر صالح داخل sources */
      const cachedSiteSrcs = sources.filter(s => s.site === site);
      const isDirectMp4Src = (s: Src) =>
        isDirectPlayable(s) && s.directType !== "hls" && !isHlsMediaUrl(getPlayUrl(s));
      const cachedBest = (wantedQuality
        ? cachedSiteSrcs.find(s =>
            getSrcQuality(s) === wantedQuality &&
            (downloadMode === "adm" ? isDirectMp4Src(s) : isDirectPlayable(s)),
          )
        : undefined) ?? (downloadMode === "adm"
        ? cachedSiteSrcs.find(isDirectMp4Src)
        : cachedSiteSrcs.find(isDirectMp4Src) ?? cachedSiteSrcs.find(isDirectPlayable));
      if (cachedBest && isDirectPlayable(cachedBest)) {
        const ok = await handleDownloadSite(site, preferredQuality, downloadMode);
        if (ok) return;
      }

      const base = getBaseUrl();
      const qs = new URLSearchParams({
        anime: sourceAnimeId || "0", ep: String(epNum), title: titleStr,
        english: englishStr, format: format || "",
        year: year || "", episodes: episodes || "", native: native || "",
      });
      qs.set("anilistId", sourceAnimeId || "0");
      if (externalIdSource) qs.set("src", externalIdSource);
      qs.set("titles", JSON.stringify(titleVariants));
      if (preferredQuality) qs.set("quality", preferredQuality);
      qs.set("progressive", "1");
      qs.set("forDownload", "1");
      withDirectStreamParams(qs);
      if (titleArStr) qs.set("titleAr", titleArStr);
      if (site === "anslayer" && anslayerId) qs.set("anslayerId", anslayerId);
      if (site === "animewitcher" && awAnimeId) qs.set("awAnimeId", awAnimeId);

      const siteCtrl = new AbortController();
      /* تسجيل الـ controller — يُلغى عند navigation/refresh/goEp تماماً كـ handlePickSite */
      siteCtrls.current.set(site, siteCtrl);
      const timeout = Math.max(SITE_TIMEOUT_MS, SITE_TIMEOUT_MAP[site] ?? 0);
      tid = setTimeout(() => siteCtrl.abort(), timeout);

      const fetchSeen = new Set<string>();
      const newSrcs: Src[] = [];
      let chosenExact: Src | null = null;
      let chosenFallback: Src | null = null;

      // On-demand direct download resolution for Donghua servers (DX 1 / DX 2 / DX 3)
      if (Platform.OS !== "web" && (site === "donghua_ax" || site === "donghua_ak" || site === "donghua_ds") && !siteCtrl.signal.aborted) {
        const resolvedList = await resolveDonghuaSiteOnPhone({
          site,
          title: titleStr,
          englishTitle: englishStr,
          synonyms: donghuaSynonymsRef.current,
          episode: epNum,
          preferredQuality,
          signal: siteCtrl.signal,
        });
        const siteTag = site === "donghua_ax" ? "DX 1" : site === "donghua_ak" ? "DX 2" : "DX 3";
        for (const item of resolvedList) {
          newSrcs.push({
            site,
            name: siteTag,
            label: `${siteTag} · ${item.quality || "تلقائي"}`,
            quality: item.quality,
            url: item.url,
            directUrl: item.url,
            rawUrl: item.url,
            directType: item.isHls ? "hls" : "mp4",
            isEmbed: false,
            deliveryMode: "direct",
            headers: item.headers,
            subtitleUrl: item.subtitleUrl,
          });
        }
        if (newSrcs.length === 0) throw new Error("donghua download unavailable");
      }

      // On-demand direct download resolution for AnimeRift MP4 servers (CR2 / CR2 DUB) — 0% VPS load
      if (Platform.OS !== "web" && isAnimeRiftSite(site) && !siteCtrl.signal.aborted) {
        const riftDl = await resolveAnimeRiftOnPhone({
          site,
          title: titleStr,
          english: englishStr,
          titles: titleVariants,
          format: format || "",
          year: year || "",
          epNum,
          preferredQuality,
          isDownload: true,
          signal: siteCtrl.signal,
        });
        if (riftDl?.url) {
          newSrcs.push({
            site,
            name: riftDl.name,
            label: riftDl.label,
            quality: riftDl.quality,
            url: riftDl.url,
            directUrl: riftDl.url,
            rawUrl: riftDl.url,
            directType: riftDl.directType,
            isEmbed: false,
            deliveryMode: "direct",
            headers: riftDl.headers,
          });
        }
        if (newSrcs.length === 0) throw new Error("animerift download unavailable");
      }

            // Phone-first AD 1 download resolution (0% VPS load, skips broken server AD 1 scraper)
      if (Platform.OS !== "web" && site === "anime4up2_hard" && !siteCtrl.signal.aborted) {
        const ad1PhoneFirst = await resolveAd1OnPhone({
          title: titleStr,
          english: englishStr,
          epNum,
          preferredQuality,
          forDownload: true,
          signal: siteCtrl.signal,
        });
        if (ad1PhoneFirst?.primary?.url) {
          for (const item of [ad1PhoneFirst.primary, ...ad1PhoneFirst.fallbacks]) {
            newSrcs.push({
              site: "anime4up2_hard",
              name: item.name,
              label: item.label,
              quality: item.quality,
              url: item.url,
              directUrl: item.url,
              rawUrl: item.url,
              directType: item.directType,
              isEmbed: false,
              deliveryMode: item.clientExtract ? "client-extract" : "direct",
              headers: item.headers,
              ...(item.clientExtract ? { clientExtract: item.clientExtract } : {}),
            });
          }
        }
      }

      const fetchSourceOnce = () =>
        secureStreamFetch(`${base}/api/anime/fetch-source?site=${site}&${qs}`, { signal: siteCtrl.signal });
      let res: Response | null = null;
      if (newSrcs.length === 0) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            res = await fetchSourceOnce();
            break;
          } catch (fetchErr) {
            if (attempt === 0 && !siteCtrl.signal.aborted && isTransientStreamResetError(fetchErr)) {
              await new Promise(r => setTimeout(r, 350));
              continue;
            }
            throw fetchErr;
          }
        }
      }

      if (res && (!res.ok || !isMountedRef.current)) throw new Error("fetch failed");

      const mapAndFilterOne = (s: Src): Src | null => {
        const sourceSite = s.site || site;
        const mapped = normalizeKawaiiMobileSource({
          ...s,
          site: sourceSite,
          quality: s.quality || preferredQuality || undefined,
          directUrl: resolveUrl(s.directUrl, base),
          url: resolveUrl(s.url, base),
          subtitleUrl: normalizeProviderSubtitleUrl(sourceSite, s.subtitleUrl, base),
        }, base);
        if (isBlockedSource(mapped)) return null;
        if (mapped.isEmbed && mapped.url && (mapped.url.includes("mega.nz") || mapped.url.includes("mega.co.nz"))) return null;
        return getPlayUrl(mapped) ? mapped : null;
      };

      const contentType = res ? (res.headers.get("content-type") || "").toLowerCase() : "";

      if (!res) {
        // Already resolved directly on phone (e.g. AD 1)
      } else if (contentType.includes("text/event-stream") && res.body?.getReader) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let eventBuffer = "";
        let finishedEarly = false;

        const handleDlSseBlock = (block: string) => {
          let eventName = "message";
          const dataLines: string[] = [];
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          }
          if (!dataLines.length) return;
          let payload: any;
          try { payload = JSON.parse(dataLines.join("\n")); } catch { return; }
          if (eventName !== "source" || !payload?.source) return;
          const mapped = mapAndFilterOne(payload.source as Src);
          if (!mapped) return;
          const key = getPlayUrl(mapped);
          if (!key || fetchSeen.has(key)) return;
          fetchSeen.add(key);
          newSrcs.push(mapped);
          if (!isDirectPlayable(mapped)) return;
          if (!wantedQuality || getSrcQuality(mapped) === wantedQuality) {
            if (downloadMode === "adm") {
              if (isDirectMp4Src(mapped)) {
                chosenExact = mapped;
              } else if (!chosenFallback) {
                chosenFallback = mapped;
              }
            } else if (!chosenExact) {
              chosenExact = mapped;
            }
          } else if (!chosenFallback) {
            chosenFallback = mapped;
          }
        };

        while (true) {
          let readResult: ReadableStreamReadResult<Uint8Array>;
          try {
            readResult = await reader.read();
          } catch (readErr) {
            if (chosenExact || chosenFallback) {
              finishedEarly = true;
              break;
            }
            if (isTransientStreamResetError(readErr) && newSrcs.length > 0) {
              finishedEarly = true;
              break;
            }
            throw readErr;
          }
          const { value, done } = readResult;
          if (done) break;
          eventBuffer += decoder.decode(value, { stream: true });
          const blocks = eventBuffer.split(/\r?\n\r?\n/);
          eventBuffer = blocks.pop() || "";
          blocks.forEach(handleDlSseBlock);
          if (chosenExact) {
            finishedEarly = true;
            try { siteCtrl.abort(); } catch {}
            try { void reader.cancel().catch(() => {}); } catch {}
            break;
          }
        }
        if (!finishedEarly) {
          eventBuffer += decoder.decode();
          if (eventBuffer.trim()) handleDlSseBlock(eventBuffer);
        }
      } else {
        const data = await res.json();
        const rawSrcs: Src[] = data.sources || [];
        for (const raw of rawSrcs) {
          const mapped = mapAndFilterOne(raw);
          if (!mapped) continue;
          const key = getPlayUrl(mapped);
          if (!key || fetchSeen.has(key)) continue;
          fetchSeen.add(key);
          newSrcs.push(mapped);
        }
      }

      if (!newSrcs.length && Platform.OS !== "web" && site === "anime4up2_hard" && !siteCtrl.signal.aborted) {
        const ad1Phone = await resolveAd1OnPhone({
          title: titleStr,
          english: englishStr,
          epNum,
          preferredQuality,
          forDownload: true,
          signal: siteCtrl.signal,
        });
        if (ad1Phone?.primary?.url) {
          const allItems = [ad1Phone.primary, ...ad1Phone.fallbacks];
          for (const item of allItems) {
            newSrcs.push({
              site: "anime4up2_hard",
              name: item.name,
              label: item.label,
              quality: item.quality,
              url: item.url,
              directUrl: item.url,
              rawUrl: item.url,
              directType: item.directType,
              isEmbed: false,
              deliveryMode: item.clientExtract ? "client-extract" : "direct",
              headers: item.headers,
              ...(item.clientExtract ? { clientExtract: item.clientExtract } : {}),
            });
          }
        }
      }
      if (!newSrcs.length && Platform.OS !== "web" && site === "anime4up2" && !siteCtrl.signal.aborted) {
        const ad2Phone = await resolveAd2OnPhone(externalIdSource ? 0 : Number(sourceAnimeId || anime || 0), epNum, siteCtrl.signal);
        if (ad2Phone?.primary?.url) {
          for (const item of [ad2Phone.primary, ...ad2Phone.fallbacks]) {
            newSrcs.push({
              site: "anime4up2",
              name: item.name,
              label: item.label,
              quality: item.quality,
              url: item.url,
              directUrl: item.url,
              rawUrl: item.url,
              directType: "hls",
              isEmbed: false,
              deliveryMode: "direct",
              headers: item.headers,
              subtitleUrl: item.subtitleUrl,
            });
          }
        }
      }
      if (!newSrcs.length) throw new Error("no direct sources");

      fetchedSitesRef.current.add(site);
      setSlotStatus(prev => ({ ...prev, [pickerSlotKey(site, preferredQuality)]: "ready" }));
      setSources(prev => [...prev.filter(s => s.site !== site), ...newSrcs]);

      const best = downloadMode === "adm"
        ? (newSrcs.find(s => getSrcQuality(s) === wantedQuality && isDirectMp4Src(s))
          ?? newSrcs.find(isDirectMp4Src)
          ?? chosenExact
          ?? newSrcs.find(s => getSrcQuality(s) === wantedQuality && isDirectPlayable(s))
          ?? chosenFallback
          ?? newSrcs.find(isDirectPlayable)
          ?? newSrcs[0])
        : (chosenExact
          ?? newSrcs.find(s => getSrcQuality(s) === wantedQuality && isDirectMp4Src(s))
          ?? newSrcs.find(s => getSrcQuality(s) === wantedQuality && isDirectPlayable(s))
          ?? chosenFallback
          ?? newSrcs.find(isDirectPlayable)
          ?? newSrcs[0]);
      if (!best || !isDirectPlayable(best)) throw new Error("no playable source");

      const rawUrl    = getPlayUrl(best);
      const hdrs      = best.headers || extractProxyHeaders(rawUrl);
      const subRaw    = subtitlesDisabledForSite(site) ? undefined : (best.subtitleUrl || globalSubUrl);
      const subtitleCandidate = subRaw;
      const subtitleUrl = normalizeProviderSubtitleUrl(site, subtitleCandidate, base);
      if (downloadMode === "adm") {
        const admCheck = await tryAdmAcrossCandidates({
          site,
          candidates: newSrcs,
          preferredQuality,
          wantedQuality,
          base,
          isAwDubbedFlag: false,
          alreadyFreshRift: isAnimeRiftSite(site),
        });
        if (admCheck.ok) {
          await launchAdmDownload({
            directUrl: admCheck.directUrl,
            title: displayTitle,
            ep: epNum,
            quality: getSrcQuality(admCheck.src),
            headers: admCheck.headers,
            alreadyProbed: true,
            onFallbackInternal: () => {
              void handleDownloadSite(site, preferredQuality, "internal", isAnimeRiftSite(site));
            },
          });
          return;
        }
        showAdmIneligibleAlert(admCheck.messageAr, () => {
          void handleDownloadSite(site, preferredQuality, "internal", isAnimeRiftSite(site));
        });
        return;
      }
      if (downloadMode === "1dm") {
        const oneDmCands = [best, ...newSrcs.filter(s => s !== best && isDirectPlayable(s))].slice(0, 3);
        let lastMsg = "تعذّر تجهيز رابط 1DM لهذا السيرفر.";
        for (const cand of oneDmCands) {
          const candBaseUrl = getPlayUrl(cand);
          let candUrl = candBaseUrl;
          let candDirect = cand.directUrl;
          let candRaw = cand.rawUrl;
          let candType = cand.directType;
          let candHeaders = cand.headers || extractProxyHeaders(candBaseUrl);
          if (cand.clientExtract?.embedUrl) {
            const extracted = await extractDirectStreamOnPhone({
              ...cand.clientExtract,
              referer: cand.clientExtract.referer || candHeaders?.Referer || "",
            }).catch(() => null);
            if (extracted?.url) {
              candUrl = extracted.url;
              candDirect = extracted.url;
              candRaw = extracted.url;
              candType = extracted.type;
              candHeaders = extracted.headers;
            }
          }
          const oneDmCheck = await resolveUniversalOneDmUrlForClient({
            url: candUrl,
            rawUrl: candRaw,
            directUrl: candDirect,
            directType: candType,
            site: isAwDubbed ? "animewitcher" : site,
            isEmbed: cand.isEmbed,
            headers: candHeaders,
            apiBase: base,
            title: displayTitle,
            ep: epNum,
            quality: getSrcQuality(cand),
          });
          if (oneDmCheck.eligible && oneDmCheck.directUrl) {
            await launchOneDmDownload({
              targetUrl: oneDmCheck.directUrl,
              title: displayTitle,
              ep: epNum,
              quality: getSrcQuality(cand),
              kind: oneDmCheck.oneDmKind === "hls" ? "hls" : "mp4",
              onFallbackInternal: () => {
                void handleDownloadSite(site, preferredQuality, "internal", isAnimeRiftSite(site));
              },
            });
            return;
          }
          if (oneDmCheck.messageAr) lastMsg = oneDmCheck.messageAr;
        }
        showOneDmErrorAlert(lastMsg, () => {
          void handleDownloadSite(site, preferredQuality, "internal", isAnimeRiftSite(site));
        });
        return;
      }

      let resolvedUrl = rawUrl;
      let resolvedDirectUrl = best.directUrl;
      let resolvedRawUrl = best.rawUrl;
      let resolvedType = best.directType;
      let resolvedHeaders = hdrs;
      let resolvedDelivery = best.deliveryMode;

      if (best.clientExtract?.embedUrl) {
        const extracted = await extractDirectStreamOnPhone({
          ...best.clientExtract,
          referer: best.clientExtract.referer || resolvedHeaders?.Referer || "",
        });
        if (extracted?.url) {
          resolvedUrl = extracted.url;
          resolvedDirectUrl = extracted.url;
          resolvedRawUrl = extracted.url;
          resolvedType = extracted.type;
          resolvedHeaders = extracted.headers;
          resolvedDelivery = "client-extract";
        }
      }

      const mfCandidate = [resolvedUrl, resolvedDirectUrl, resolvedRawUrl].find(
        (u): u is string =>
          typeof u === "string" &&
          (u.includes("/api/aw-dubbed/mf-stream") || /https?:\/\/(?:www\.)?mediafire\.com\/(?:file|view|download)\//i.test(u)),
      );
      if (mfCandidate) {
        const mfDirect = await resolveMediaFireDirectOnPhone(mfCandidate, base);
        if (mfDirect?.url) {
          resolvedUrl = mfDirect.url;
          resolvedDirectUrl = mfDirect.url;
          resolvedRawUrl = mfDirect.url;
          resolvedType = "mp4";
          resolvedHeaders = mfDirect.headers;
          resolvedDelivery = "client-extract";
        }
      }

      const directMp4 = resolveDirectInternalMp4Download({
        url: resolvedUrl,
        rawUrl: resolvedRawUrl,
        directUrl: resolvedDirectUrl,
        directType: resolvedType,
        site,
        deliveryMode: resolvedDelivery,
        headers: resolvedHeaders,
        baseUrl: base,
      });

      const [token, downloadToken] = await Promise.all([getAuthToken(), getDownloadToken()]);
      let finalDownloadUrl: string;
      let finalHeaders: Record<string, string> | undefined = resolvedHeaders;
      let finalHlsManifestUrl: string | undefined;

      if (directMp4.isDirect && directMp4.url) {
        finalDownloadUrl = directMp4.url;
        finalHeaders = directMp4.headers;
        finalHlsManifestUrl = undefined;
      } else {
        const cleanResolved = resolveUrl(resolvedUrl, base);
        const fallbackProxyUrl = ensureVpsProxy(cleanResolved, resolvedHeaders, base, resolvedType === "hls");
        const isHlsDownload = resolvedType === "hls" || isHlsMediaUrl(fallbackProxyUrl) || isHlsMediaUrl(cleanResolved);
        finalDownloadUrl = (DOWNLOAD_SUBTITLE_SITES.has(site) || isHlsDownload)
          ? buildEmbeddedDownloadUrl(isAwDubbed ? "animewitcher" : site, fallbackProxyUrl, subtitleUrl, base, isHlsDownload)
          : fallbackProxyUrl;
        finalHlsManifestUrl = isHlsDownload ? (cleanResolved || fallbackProxyUrl) : undefined;
      }

      startingDlKeysRef.current.add(stateKey);
      setDownloadStates(prev => ({ ...prev, [stateKey]: "downloading" }));
      setDownloadProgress(prev => ({ ...prev, [stateKey]: 0 }));
      try {
        const outcome = await startGlobalDownload({
          animeId:    parseInt(anime || "0"),
          ep:         epNum,
          title:      displayTitle,
          cover:      coverUrl,
          site,
          quality:    getSrcQuality(best),
          url:        finalDownloadUrl,
          authToken:  token,
          downloadToken,
          headers:    finalHeaders,
          subtitleUrl,
          hlsManifestUrl: finalHlsManifestUrl,
          fallbackSources: buildDownloadFallbackSources([...sources, ...newSrcs], site, getSrcQuality(best), base, subtitleUrl),
        resolveContext: {
            sourceAnimeId: sourceAnimeId || String(anime || ""),
            title: titleStr, english: englishStr, titles: titleVariants,
            format: format || "", year: year || "", episodes: episodes || "",
            native: native || "", titleAr: titleArStr,
            anslayerId: anslayerId || undefined, awAnimeId: awAnimeId || undefined,
          },
        });
        if (outcome === "already_active" && isMountedRef.current) {
          setDownloadStates(prev => ({ ...prev, [stateKey]: "idle" }));
          Alert.alert(
            "قيد التنزيل بالفعل",
            "هذه الحلقة بنفس الجودة قيد التنزيل حالياً. يمكنك متابعتها من شاشة تنزيلاتي.",
            [
              { text: "عرض تنزيلاتي", onPress: () => router.push("/(tabs)/downloads" as any) },
              { text: "حسناً", style: "cancel" },
            ],
          );
        } else if (outcome === "already_completed" && isMountedRef.current) {
          setDownloadStates(prev => ({ ...prev, [stateKey]: "done" }));
          Alert.alert(
            "تم تنزيلها مسبقاً",
            "هذه الحلقة موجودة بالفعل في تنزيلاتي.",
            [
              { text: "عرض تنزيلاتي", onPress: () => router.push("/(tabs)/downloads" as any) },
              { text: "حسناً", style: "cancel" },
            ],
          );
        }
      } finally {
        startingDlKeysRef.current.delete(stateKey);
      }

    } catch (err) {
      if (isMountedRef.current) {
        setDownloadStates(prev => ({ ...prev, [stateKey]: "error" }));
        Alert.alert("تعذر التنزيل", formatDownloadErrorAr(err, "لم يتم العثور على رابط تنزيل صالح من هذا السيرفر. جرّب سيرفراً آخر."));
      }
    } finally {
      if (tid !== null) clearTimeout(tid);
      siteCtrls.current.delete(site); // تنظيف الـ controller بعد انتهاء الطلب
      dlFetchingRef.current.delete(stateKey);
      if (isMountedRef.current)
        setDlFetchingSites(prev => { const s = new Set(prev); s.delete(stateKey); return s; });
      releaseQueue();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAwDubbed, sourceAnimeId, awAnimeId, titleVariants, sources, downloadStates, dlFetchingSites, anime, epNum, titleStr, englishStr, titleArStr, format, year, episodes, native, anslayerId, displayTitle, coverUrl, globalSubUrl, handleDownloadSite]);

  const handleDownloadSlotPress = useCallback(async (slot: { site: string; quality: QualityKey; tag: string }) => {
    const admDevice = isAdmAvailableOnDevice({ platformOs: Platform.OS, tvMode });
    const pref = admDevice ? await getDownloadMethodPref() : "internal";
    if (!admDevice || pref === "internal") {
      void handleFetchAndDownload(slot.site, slot.quality, "internal");
      return;
    }
    if (pref === "adm") {
      void handleFetchAndDownload(slot.site, slot.quality, "adm");
    } else if (pref === "1dm") {
      void handleFetchAndDownload(slot.site, slot.quality, "1dm");
    } else {
      setPendingAdmSlot(slot);
    }
  }, [handleFetchAndDownload, tvMode]);

  /* ── خروج آمن من شاشة المشاهدة ──
     مسار "أحدث الحلقات" لا يملك صفحة حلقات خلفه دائماً، كما أن router.back()
     قد يعيد استخدام شاشة مشاهدة قديمة وتبقى في حالة التحميل. لذلك نعود
     مباشرةً إلى الرئيسية لهذا المسار، ونبقي الرجوع التقليدي للحلقات العادية. */
  const leaveWatch = useCallback(() => {
    saveProgress();
    abortRef.current?.abort();
    availabilityAbortRef.current?.abort();
    siteCtrls.current.forEach(c => c.abort());
    siteCtrls.current.clear();
    inFlightSitesRef.current.clear();
    fetchedSitesRef.current.clear();
    progressivePlaybackRef.current = null;
    if (router.canGoBack()) router.back();
    else if (isAwDubbed && awKey) {
      router.replace({
        pathname: "/aw-dubbed/[key]",
        params: {
          key: awKey,
          title: titleStr,
          titleAr: titleArStr || undefined,
          poster: coverUrl || undefined,
          seasons: JSON.stringify(awSeasons),
        },
      } as any);
    }
    else if (isAwDubbed) router.replace("/aw-dubbed" as any);
    else router.replace(`/episodes/${anime}` as any);
  }, [saveProgress, router, anime, isAwDubbed, awKey, titleStr, titleArStr, coverUrl, awSeasons]);

  const deferSaveProgressAfterExit = useCallback(() => {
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
  }, [saveProgress]);

  /* ── Handle back ── */
  const handleBack = useCallback(() => {
    /* الخروج من المشغل يرجع أولاً إلى منتقي المصادر حتى لو دخل المستخدم
       من بطاقة أحدث الحلقات. */
    if (screen === "native" || screen === "embed") {
      hasReturnedFromPlayerRef.current = true;
      setScreen("picker");
      deferSaveProgressAfterExit();
      return;
    }
    leaveWatch();
  }, [screen, deferSaveProgressAfterExit, leaveWatch]);

  useEffect(() => {
    if (Platform.OS !== "android" || screen === "native") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      handleBack();
      return true;
    });
    return () => sub.remove();
  }, [screen, handleBack]);

  /* ── Memoized RiftPlayer callbacks — يمنع إعادة render المشغّل عند كل تغيير في الـ parent ── */
  const onRiftBack = useCallback(() => {
    hasReturnedFromPlayerRef.current = true;
    setScreen("picker");
    deferSaveProgressAfterExit();
  }, [deferSaveProgressAfterExit]);

  const onRiftError = useCallback(() => {
    if (isAwDubbed) {
      saveProgress();
      if (playingSrc?.awPickerKey) {
        awFailedKeysRef.current.add(playingSrc.awPickerKey);
      }
      const curUrl = playingSrc ? getPlayUrl(playingSrc) : "";
      const isDirectPixeldrain =
        isDirectStreamActive() &&
        curUrl.includes("pixeldrain.com/api/file/") &&
        !curUrl.includes("/api/anime/video-proxy");
      if (isDirectPixeldrain && playingSrc) {
        const proxied = `${getBaseUrl()}/api/anime/video-proxy?url=${encodeURIComponent(curUrl)}`;
        setPlayingSrc({
          ...playingSrc,
          url: proxied,
          directUrl: proxied,
          directType: "mp4",
          headers: undefined,
          deliveryMode: "vps-proxy",
        });
        return;
      }
      const nextAw = sources.find((s) => {
        if (!s.awPickerKey || awFailedKeysRef.current.has(s.awPickerKey)) return false;
        const u = getPlayUrl(s).toLowerCase();
        return Boolean(u) && !u.includes("mega.nz") && !u.includes("mega.co.nz");
      });
      if (nextAw) {
        awFailedKeysRef.current.add(nextAw.awPickerKey!);
        playSrc(nextAw);
        return;
      }
      if (playingSrc?.awPickerKey && playingSrc.awQualityKey) {
        setSlotStatus(prev => ({
          ...prev,
          [pickerSlotKey(playingSrc.awPickerKey!, playingSrc.awQualityKey!)]: "failed",
        }));
      }
      setPlayingSrc(null);
      setScreen("picker");
      return;
    }
    const failedSite = playingSrc?.site || "";
    reportPlaybackTelemetry({
      event: "switch",
      section: isDonghuaOrigin ? "donghua" : "anime",
      site: failedSite,
      quality: playingSrc ? getSrcQuality(playingSrc) : undefined,
      ms: playStartedAtRef.current ? Date.now() - playStartedAtRef.current : undefined,
      outcome: "source-fail",
    });
    const failedUrl = playingSrc?.rawUrl || (playingSrc ? getPlayUrl(playingSrc) : "");
    const progressive = progressivePlaybackRef.current;
    const traceSite = failedSite.replace(/[^a-z0-9_-]/gi, "").slice(0, 12) || "source";
    console.info(
      `[playback-trace] id=${playbackTraceId} component=player stage=playback_failure site=${traceSite} quality=${playingSrc ? getSrcQuality(playingSrc) : "unknown"} backup_count=${progressive?.fallbackSources.length || 0} stream_open=${Boolean(progressive?.streamOpen)}`,
    );
    console.warn(
      `[Anime Watch] فشل المصدر المحدد site=${failedSite || "unknown"} — العودة للـ picker`,
    );
    saveProgress();
    if (srcCacheKey) AsyncStorage.removeItem(srcCacheKey).catch(() => {});
    if (failedSite) {
      const fetchKeyPrefix = `${failedSite}::`;
      for (const key of [...fetchedSitesRef.current]) {
        if (key === failedSite || key.startsWith(fetchKeyPrefix)) fetchedSitesRef.current.delete(key);
      }
      if (failedUrl) {
        setSources(prev => prev.filter(source => {
          if (source.site !== failedSite) return true;
          const sourceUrls = [source.rawUrl, getPlayUrl(source), source.url, source.directUrl];
          return !sourceUrls.includes(failedUrl);
        }));
      }
    }
    setScreen("picker");

    if (progressive && progressive.site === failedSite) {
      const playedSeconds = Number(lastTimeRef.current || 0);
      const recentAutoFallbacks = autoFallbackTimestampsRef.current.filter(
        (ts) => Date.now() - ts <= 180_000,
      );
      autoFallbackTimestampsRef.current = recentAutoFallbacks;
      if (playedSeconds > 3 && recentAutoFallbacks.length >= 3) {
        console.warn(
          "[Anime Watch] auto-fallback budget exhausted after real playback — staying on picker",
        );
        return;
      }
      const failedKey = playingSrc?.candidateKey;
      if (failedKey && !progressive.attemptedKeys.includes(failedKey)) {
        progressive.attemptedKeys.push(failedKey);
      }
      // Downgrade before switching servers: a lower tier of the same
      // server (then any lower tier) is tried ahead of same-tier backups.
      progressive.fallbackSources = orderFallbacksDowngradeFirst(
        progressive.fallbackSources,
        {
          currentSite: failedSite,
          currentHeight: parseQualityHeight(playingSrc ? getSrcQuality(playingSrc) : ""),
          getSite: (item) => item.site,
          getHeight: (item) => parseQualityHeight(getSrcQuality(item)),
        },
      );
      const fallback = progressive.fallbackSources.shift();
      if (fallback) {
        if (fallback.candidateKey && !progressive.attemptedKeys.includes(fallback.candidateKey)) {
          progressive.attemptedKeys.push(fallback.candidateKey);
        }
        console.info(
          `[playback-trace] id=${playbackTraceId} component=player stage=backup_start site=${traceSite} quality=${getSrcQuality(fallback)} remaining=${progressive.fallbackSources.length}`,
        );
        if (playedSeconds > 3) autoFallbackTimestampsRef.current.push(Date.now());
        playSrc(fallback);
        return;
      }
      if (progressive.streamOpen) {
        console.info(
          `[playback-trace] id=${playbackTraceId} component=player stage=awaiting_backup site=${traceSite} attempted=${progressive.attemptedKeys.length}`,
        );
        progressive.retryPending = true;
        return;
      }
      if (progressive.attemptedKeys.length < 12) {
        // No backup in hand: retry the SAME server one tier lower before
        // giving up on it (1080 -> 720 -> 480 -> 360, then picker).
        const currentHeight = parseQualityHeight(progressive.quality || "");
        const lower = currentHeight ? downgradeHeight(currentHeight, [1080, 720, 480, 360]) : null;
        const quality = (lower ? (`${lower}p` as QualityKey) : progressive.quality);
        const excluded = [...progressive.attemptedKeys];
        console.info(
          `[playback-trace] id=${playbackTraceId} component=player stage=expanded_retry site=${traceSite} attempted=${excluded.length}`,
        );
        if (playedSeconds > 3) autoFallbackTimestampsRef.current.push(Date.now());
        setTimeout(() => {
          if (progressivePlaybackRef.current === progressive) {
            void handlePickSiteRef.current(progressive.site, quality, excluded);
          }
        }, 0);
      }
    }
  }, [isAwDubbed, playingSrc, sources, saveProgress, srcCacheKey, playSrc, playbackTraceId]);

  /* ── تحضير الحلقة التالية فقط: آخر 90 ثانية، نفس السيرفر والجودة،
     طلب حلّ واحد قابل للإلغاء + قائمة/مانيفست فقط بلا مقاطع.
     مواقع الاستخراج على الهاتف تُترك لمسارها العادي حتى لا تنافس التشغيل. ── */
  const maybePrefetchNextEpisode = useCallback((pos: number, dur: number) => {
    const prevPos = prefetchPrevPosRef.current;
    prefetchPrevPosRef.current = pos;
    const slot = lastPlayedSlotRef.current;
    if (!slot?.site || !canGoNextEpisode || screenRef.current !== "native") return;
    if (!shouldPrefetchNextEpisode({
      position: pos, duration: dur, previousPosition: prevPos,
      hasNextEpisode: true, enabled: autoNextEnabledRef.current,
      appActive: !AppState.currentState || AppState.currentState === "active",
      metered: isMeteredConnection(currentConnection()),
    })) return;

    if (isAwDubbed) {
      const target = awNextTarget;
      const season = target ? awSeasons[target.seasonIndex] : null;
      if (!target || !season?.animeId) return;
      const key = `aw:${season.animeId}:e${target.episode}:${slot.site}:${slot.quality}`;
      void nextEpisodePrefetcher.start(key, async (signal) => {
        const response = await fetch(
          withDirectStreamParams(`${getBaseUrl()}/api/aw-dubbed/watch-src?series=${encodeURIComponent(season.animeId)}&ep=${target.episode}`),
          { signal, headers: getDirectRequestHeaders() },
        );
        if (!response.ok) return null;
        const data = await response.json();
        const entry = normalizeAwWatchSources(data?.allSources, getBaseUrl())
          .find((e: any) => e.pickerKey === slot.site && e.qualityKey === slot.quality);
        if (!entry || entry.clientExtract?.embedUrl) return null;
        const src: Src = {
          site: "animewitcher", name: `السيرفر ${entry.serverNumber}`,
          label: `السيرفر ${entry.serverNumber}`, quality: entry.quality,
          url: entry.url, rawUrl: entry.url, directUrl: entry.url, isEmbed: false,
          awPickerKey: entry.pickerKey, awQualityKey: entry.qualityKey,
          deliveryMode: entry.deliveryMode, headers: entry.headers,
        };
        const probe = await probeManifestOnly(getPlayUrl(src), { signal, headers: src.headers });
        return probe.ok ? { value: src, url: getPlayUrl(src) } : null;
      });
      return;
    }

    if (isPhoneOnlySite(slot.site) || BLOCKED_SOURCE_SITES.has(slot.site.toLowerCase())) return;
    const nextEp = epNum + 1;
    const key = `anime:${sourceAnimeId || anime}:e${nextEp}:${slot.site}:${slot.quality}`;
    void nextEpisodePrefetcher.start(key, async (signal) => {
      const base = getBaseUrl();
      const qs = new URLSearchParams({
        anime: sourceAnimeId || "0", ep: String(nextEp), title: titleStr,
        english: englishStr, format: format || "", year: year || "",
        episodes: episodes || "", native: native || "",
      });
      qs.set("site", slot.site);
      withDirectStreamParams(qs);
      qs.set("anilistId", sourceAnimeId || "0");
      if (externalIdSource) qs.set("src", externalIdSource);
      qs.set("titles", JSON.stringify(titleVariants));
      qs.set("quality", slot.quality);
      qs.set("progressive", "1");
      if (titleArStr) qs.set("titleAr", titleArStr);
      if (slot.site === "anslayer" && anslayerId) qs.set("anslayerId", anslayerId);
      if (slot.site === "animewitcher" && awAnimeId) qs.set("awAnimeId", awAnimeId);
      const res = await secureStreamFetch(`${base}/api/anime/fetch-source?${qs.toString()}`, { signal });
      if (!res.ok || !res.body) return null;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() || "";
          for (const block of blocks) {
            const data = block.split(/\r?\n/).filter(l => l.startsWith("data:"))
              .map(l => l.slice(5).trim()).join("\n");
            if (!data) continue;
            let payload: any;
            try { payload = JSON.parse(data); } catch { continue; }
            if (!payload?.source) continue;
            const raw = payload.source as Src;
            const mapped = normalizeKawaiiMobileSource({
              ...raw,
              candidateKey: String(payload.candidateKey || raw.candidateKey || ""),
              site: raw.site || slot.site,
              quality: raw.quality || slot.quality,
              directUrl: resolveUrl(raw.directUrl, base),
              url: resolveUrl(raw.url, base),
              subtitleUrl: normalizeProviderSubtitleUrl(raw.site || slot.site, raw.subtitleUrl, base),
            }, base);
            if (mapped.clientExtract?.embedUrl || !isMobilePlayable(mapped)) continue;
            if (getSrcQuality(mapped) !== PICKER_QUALITY[slot.quality]) continue;
            const probe = await probeManifestOnly(getPlayUrl(mapped), {
              signal, headers: mapped.headers,
              kindHint: mapped.directType === "hls" ? "hls" : undefined,
            });
            return probe.ok ? { value: mapped, url: getPlayUrl(mapped) } : null;
          }
        }
      } finally {
        try { await reader.cancel(); } catch { /* stream already closed */ }
      }
      return null;
    });
  }, [canGoNextEpisode, isAwDubbed, awNextTarget, awSeasons, epNum, anime, sourceAnimeId,
      titleStr, englishStr, titleArStr, format, year, episodes, native, titleVariants,
      anslayerId, awAnimeId]);

  /* إيقاف مؤقت = الموضع لا يتقدم: ألغِ التحضير الجاري ولا تبدأ غيره. */
  useEffect(() => {
    let lastSeen = -1;
    const id = setInterval(() => {
      if (screenRef.current !== "native") return;
      const pos = lastTimeRef.current;
      const dur = lastDurationRef.current;
      if (pos === lastSeen && dur > 0 && dur - pos > 10) cancelNextEpisodePrefetch();
      lastSeen = pos;
    }, 2_500);
    return () => clearInterval(id);
  }, []);

  const onRiftProgress = useCallback((pos: number, dur: number) => {
    maybePrefetchNextEpisode(pos, dur);
    if (Number.isFinite(pos) && pos >= 0) {
      lastTimeRef.current = pos;
      if (pos > 0 && startedHistoryKeyRef.current !== progressKey) {
        // Record the episode as soon as playback actually starts. This is
        // what makes auto-next/server-page navigation show the last episode
        // even if the user leaves within the old 3-second save threshold.
        startedHistoryKeyRef.current = progressKey;
        lastHistorySaveAtRef.current = Date.now();
        void saveProgressRef.current?.(true);
      } else if (pos > 3 && Date.now() - lastHistorySaveAtRef.current >= 20_000) {
        lastHistorySaveAtRef.current = Date.now();
        void saveProgressRef.current?.();
      }
      if (pos > 3) {
        const now = Date.now();
        if (now - lastLocalSaveAtRef.current >= 12_000) {
          lastLocalSaveAtRef.current = now;
          /* حفظ محلي فقط على الجهاز (AsyncStorage) — لا يرسل أي طلب للخادم */
          AsyncStorage.setItem(progressKey, String(Math.floor(pos))).catch(() => {});
        }
      }
    }
    if (dur > 0) lastDurationRef.current = dur;
    if (dur > 60 && Number.isFinite(pos) && pos / dur >= 0.85 && autoMarkedWatchedKeyRef.current !== progressKey) {
      autoMarkedWatchedKeyRef.current = progressKey;
      if (isAwDubbed) {
        void markAwDubbedEpisodeWatched(awKey || awSeries, awSeasonIndex, epNum);
      } else {
        void markAnimeEpisodeWatched([sourceAnimeId, anime], epNum);
      }
    }
    analyticsRef.current?.markProgress?.(pos);
  }, [progressKey, maybePrefetchNextEpisode, isAwDubbed, awKey, awSeries, awSeasonIndex, sourceAnimeId, anime, epNum]);

  /* ── التشغيل التلقائي للحلقة التالية على نفس السيرفر مع العودة الذكية للقائمة ── */
  const autoSiteClean = safeDecodeURIComponent(autoSiteParam).trim();
  const autoQualityRaw = (safeDecodeURIComponent(autoQualityParam).trim() || "720p") as QualityKey;
  // A proven metered signal / data-saver setting caps auto-next quality;
  // a manual 1080p choice is otherwise respected across episodes.
  const qualityCap = currentQualityCapHeight();
  const autoQualityClean = (qualityCap && (parseQualityHeight(autoQualityRaw) || 0) > qualityCap
    ? (`${qualityCap}p` as QualityKey)
    : autoQualityRaw);

  useEffect(() => {
    const runKey = `${anime || awSeries || ""}:${epNum}:${autoSiteClean}:${autoQualityClean}`;
    if (autoPlayNextParam !== "1" || !autoSiteClean || !autoNextEnabledRef.current) {
      setAutoNextState("idle");
      setAutoNextNotice(null);
      return;
    }
    if (autoNextTriggeredKeyRef.current === runKey) return;
    autoNextTriggeredKeyRef.current = runKey;

    let cancelled = false;
    setAutoNextState("attempting");
    setAutoNextNotice(null);

    const launchTimer = setTimeout(() => {
      if (cancelled) return;
      void handlePickSite(autoSiteClean, autoQualityClean);
    }, 280);

    const timeoutTimer = setTimeout(() => {
      if (cancelled) return;
      // Stalled previous server: do not leave the user staring at a notice
      // when another candidate is already proven ready — switch to it.
      const ready = Object.entries(availableSlotsRef.current)
        .filter(([site, tiers]) => site !== autoSiteClean && tiers && Object.keys(tiers).length > 0);
      const sameQuality = ready.find(([, tiers]) => tiers[autoQualityClean]);
      const pick = sameQuality || ready[0];
      if (pick) {
        const quality = (pick[1][autoQualityClean] ? autoQualityClean : Object.keys(pick[1])[0]) as QualityKey;
        setAutoNextNotice("السيرفر السابق متعثر — تم التبديل لسيرفر آخر");
        void handlePickSite(pick[0], quality);
        return;
      }
      setAutoNextState((cur) => {
        if (cur !== "attempting") return cur;
        setAutoNextNotice("السيرفر السابق غير متوفر حالياً لهذه الحلقة — اختر سيرفراً آخر");
        return "fallback";
      });
    }, 10_000);

    return () => {
      cancelled = true;
      clearTimeout(launchTimer);
      clearTimeout(timeoutTimer);
    };
  }, [anime, awSeries, epNum, autoPlayNextParam, autoSiteClean, autoQualityClean, handlePickSite]);

  useEffect(() => {
    if (screen === "native" || screen === "embed") {
      if (autoNextState !== "idle") {
        setAutoNextState("idle");
        setAutoNextNotice(null);
      }
      return;
    }
    if (autoNextState === "attempting" && autoSiteClean) {
      const slotKey = pickerSlotKey(autoSiteClean, autoQualityClean);
      if (slotStatus[slotKey] === "failed") {
        setAutoNextState("fallback");
        setAutoNextNotice("السيرفر السابق غير متوفر لهذه الحلقة — اختر سيرفراً آخر");
      }
    }
  }, [screen, autoNextState, autoSiteClean, autoQualityClean, slotStatus]);

  const cancelAutoNext = useCallback(() => {
    setAutoNextState("cancelled");
    setAutoNextNotice(null);
    if (autoSiteClean) {
      const ctrl = siteCtrls.current.get(autoSiteClean);
      if (ctrl) {
        ctrl.abort();
        siteCtrls.current.delete(autoSiteClean);
      }
      inFlightSitesRef.current.delete(autoSiteClean);
    }
  }, [autoSiteClean]);

  const onRiftNextEpisode = useCallback(() => {
    if (isAwDubbed) {
      if (awNextTarget) goToAwEpisode(awNextTarget.seasonIndex, awNextTarget.episode, screen === "native" || screen === "embed");
      return;
    }
    if (canGoNextEpisode) goEp(epNum + 1, screen === "native" || screen === "embed");
  }, [isAwDubbed, awNextTarget, goToAwEpisode, canGoNextEpisode, goEp, epNum]);
  const onRiftPrevEpisode = useCallback(() => {
    if (isAwDubbed) {
      if (awPreviousTarget) goToAwEpisode(awPreviousTarget.seasonIndex, awPreviousTarget.episode);
      return;
    }
    goEp(epNum - 1);
  }, [isAwDubbed, awPreviousTarget, goToAwEpisode, goEp, epNum]);
  /* اختيار من لوحة الحلقات = انتقال مباشر بنفس السيرفر المفضل،
     لا رجوع لمنتقي السيرفرات (auto=true مثل الحلقة التالية). */
  const onRiftEpisodeSelect = useCallback((n: number) => goEp(n, true), [goEp]);

  const downloadSlots = useMemo(() => {
    return Q_KEYS.flatMap((quality) =>
      Object.entries(availableSlots)
        .filter(([site, tiers]) => !BLOCKED_SOURCE_SITES.has(site.toLowerCase()) && (isAwDubbed || DOWNLOAD_SOURCE_SITES.has(site)) && (!isDonghuaOrigin || isAllowedSlotForDonghua(site)) && Boolean(tiers[quality]))
        .map(([site, tiers]) => ({
          site,
          tag: tiers[quality]?.tag || SITE_TAG[site] || getSiteTag(site),
          name: tiers[quality]?.name || SITE_LABEL[site] || site,
          quality,
        }))
        .sort((a, b) => {
          const aExt = EXTERNAL_SUB_DOWNLOAD_SITES.has(a.site) ? 1 : 0;
          const bExt = EXTERNAL_SUB_DOWNLOAD_SITES.has(b.site) ? 1 : 0;
          if (aExt !== bExt) return aExt - bExt;
          const order = (STATIC_PICKER[quality] || []).map(item => item.site);
          return order.indexOf(a.site) - order.indexOf(b.site);
        }),
    );
  }, [availableSlots, isAwDubbed]);

  /* ── تنزيل المصدر النشط حالياً داخل المشغّل (نفس السيرفر ونفس الجودة — مباشر أو HLS على الهاتف) ── */
  const playingDownloadMeta = useMemo(() => {
    if (screen !== "native" || !playingSrc || !isDirectPlayable(playingSrc)) return null;
    const rawUrl = getPlayUrl(playingSrc);
    if (!rawUrl || rawUrl.startsWith("file://")) return null;
    const base = getBaseUrl();
    const site = isAwDubbed
      ? (playingSrc.awPickerKey || playingSrc.site || "animewitcher")
      : (playingSrc.site || "");
    const quality = getSrcQuality(playingSrc);
    const qualityKey = downloadQualityKey(quality);
    const stateKey = `${site}:${qualityKey}`;
    const headers = playingSrc.headers || extractProxyHeaders(rawUrl);
    const isHls = playingSrc.directType === "hls" || isHlsMediaUrl(rawUrl);
    const serverApproved = isAwDubbed || DOWNLOAD_SOURCE_SITES.has(site);
    if (!serverApproved && isHls) return null;
    const subRaw = (isAwDubbed || subtitlesDisabledForSite(site))
      ? undefined
      : (playingSrc.subtitleUrl || globalSubUrl);
    const subtitleUrl = normalizeProviderSubtitleUrl(site, subRaw, base);
    return {
      site,
      quality,
      qualityKey,
      stateKey,
      rawUrl,
      directUrl: playingSrc.directUrl,
      origRawUrl: playingSrc.rawUrl,
      directType: playingSrc.directType,
      deliveryMode: playingSrc.deliveryMode,
      clientExtract: playingSrc.clientExtract,
      headers,
      subtitleUrl,
      base,
    };
  }, [screen, playingSrc, isAwDubbed, globalSubUrl]);

  const handleDownloadCurrentPlaying = useCallback(async () => {
    if (!playingDownloadMeta) return;
    const {
      site,
      quality,
      stateKey,
      rawUrl,
      directUrl,
      origRawUrl,
      directType,
      deliveryMode,
      clientExtract,
      headers,
      subtitleUrl,
      base,
    } = playingDownloadMeta;
    const currentState = downloadStates[stateKey] || "idle";
    if (currentState === "downloading" || currentState === "done") return;
    try {
      let resolvedUrl = rawUrl;
      let resolvedDirectUrl = directUrl;
      let resolvedRawUrl = origRawUrl;
      let resolvedType = directType;
      let resolvedHeaders = headers;
      let resolvedDelivery = deliveryMode;

      if (clientExtract?.embedUrl) {
        const extracted = await extractDirectStreamOnPhone({
          ...clientExtract,
          referer: clientExtract.referer || resolvedHeaders?.Referer || "",
        });
        if (extracted?.url) {
          resolvedUrl = extracted.url;
          resolvedDirectUrl = extracted.url;
          resolvedRawUrl = extracted.url;
          resolvedType = extracted.type;
          resolvedHeaders = extracted.headers;
          resolvedDelivery = "client-extract";
        }
      }

      const mfCandidate = [resolvedUrl, resolvedDirectUrl, resolvedRawUrl].find(
        (u): u is string =>
          typeof u === "string" &&
          (u.includes("/api/aw-dubbed/mf-stream") || /https?:\/\/(?:www\.)?mediafire\.com\/(?:file|view|download)\//i.test(u)),
      );
      if (mfCandidate) {
        const mfDirect = await resolveMediaFireDirectOnPhone(mfCandidate, base);
        if (mfDirect?.url) {
          resolvedUrl = mfDirect.url;
          resolvedDirectUrl = mfDirect.url;
          resolvedRawUrl = mfDirect.url;
          resolvedType = "mp4";
          resolvedHeaders = mfDirect.headers;
          resolvedDelivery = "client-extract";
        }
      }

      const directMp4 = resolveDirectInternalMp4Download({
        url: resolvedUrl,
        rawUrl: resolvedRawUrl,
        directUrl: resolvedDirectUrl,
        directType: resolvedType,
        site,
        deliveryMode: resolvedDelivery,
        headers: resolvedHeaders,
        baseUrl: base,
      });

      const [token, downloadToken] = await Promise.all([getAuthToken(), getDownloadToken()]);
      let finalDownloadUrl: string;
      let finalHeaders: Record<string, string> | undefined = resolvedHeaders;
      let finalHlsManifestUrl: string | undefined;

      if (directMp4.isDirect && directMp4.url) {
        finalDownloadUrl = directMp4.url;
        finalHeaders = directMp4.headers;
        finalHlsManifestUrl = undefined;
      } else {
        const cleanResolved = resolveUrl(resolvedUrl, base);
        // AW picker keys (aw-1-1080p) are not server site ids and a raw
        // external HLS URL is rejected by download-mp4: always wrap the
        // VPS fallback in hls-proxy; the phone still tries the raw
        // manifest first via hlsManifestUrl below.
        const fallbackProxyUrl = ensureVpsProxy(cleanResolved, resolvedHeaders, base, resolvedType === "hls");
        const isHlsDownload = resolvedType === "hls" || isHlsMediaUrl(fallbackProxyUrl) || isHlsMediaUrl(cleanResolved);
        finalDownloadUrl = (DOWNLOAD_SUBTITLE_SITES.has(site) || isHlsDownload)
          ? buildEmbeddedDownloadUrl(isAwDubbed ? "animewitcher" : site, fallbackProxyUrl, subtitleUrl, base, isHlsDownload)
          : fallbackProxyUrl;
        finalHlsManifestUrl = isHlsDownload ? (cleanResolved || fallbackProxyUrl) : undefined;
      }

      const numericId = isAwDubbed
        ? Math.abs(Array.from(awSeries || titleStr).reduce((acc, ch) => ((acc << 5) - acc) + ch.charCodeAt(0), 0)) || 900001
        : (parseInt(anime || "0", 10) || 0);

      startingDlKeysRef.current.add(stateKey);
      if (isMountedRef.current) {
        setDownloadStates(prev => ({ ...prev, [stateKey]: "downloading" }));
        setDownloadProgress(prev => ({ ...prev, [stateKey]: 0 }));
      }
      try {
        await startGlobalDownload({
          animeId: numericId,
          ep: epNum,
          title: displayTitle,
          cover: coverUrl,
          site,
          quality,
          url: finalDownloadUrl,
          authToken: token,
          downloadToken,
          headers: finalHeaders,
          subtitleUrl,
          hlsManifestUrl: finalHlsManifestUrl,
          fallbackSources: buildDownloadFallbackSources(sources, site, quality, base, subtitleUrl),
        resolveContext: {
            sourceAnimeId: sourceAnimeId || String(anime || ""),
            title: titleStr, english: englishStr, titles: titleVariants,
            format: format || "", year: year || "", episodes: episodes || "",
            native: native || "", titleAr: titleArStr,
            anslayerId: anslayerId || undefined, awAnimeId: awAnimeId || undefined,
          },
        });
      } finally {
        startingDlKeysRef.current.delete(stateKey);
      }
    } catch {
      if (isMountedRef.current) {
        setDownloadStates(prev => ({ ...prev, [stateKey]: "error" }));
      }
    }
  }, [playingDownloadMeta, downloadStates, isAwDubbed, awSeries, titleStr, anime, epNum, displayTitle, coverUrl, sources]);

  /* ── التوجيه الثابت: المصادر المباشرة تذهب 100% من الهاتف، والمصادر المحمية
     (SA / NOVA VIP / روابط الخادم) تمر عبر الخادم مباشرة من البداية بدون أي فحص أو تبديل مؤقت. ── */
  const playerSources = useMemo((): PlayerSource[] => {
    if (screen !== "native" || !playingSrc) return [];
    const base = getBaseUrl();
    const rawUrl = getPlayUrl(playingSrc);
    if (!rawUrl) return [];
    const site = playingSrc.site || "";
    const headers = playingSrc.headers || extractProxyHeaders(rawUrl);
    const contentType: PlayerSource["contentType"] =
      playingSrc.directType === "hls" || /\.m3u8(?:[?#]|$)/i.test(rawUrl)
        ? "hls"
        : (playingSrc.directType === "mp4" || isAwDubbed || rawUrl.includes("pixeldrain.com/api/file/"))
          ? "progressive"
          : undefined;
    const mustUseVps = !isDirectStreamActive() || isFixedVpsPlaybackSource({
      url: rawUrl,
      site,
      deliveryMode: playingSrc.deliveryMode,
      contentType,
      headers,
    });
    const resolvedPrimary = mustUseVps
      ? withPlaybackTrace(
          isAwDubbed
            ? resolveUrl(rawUrl, base)
            : ensureVpsProxy(rawUrl, headers, base, contentType === "hls"),
          `${playbackTraceId}-0`,
          base,
        )
      : resolveUrl(rawUrl, base);
    if (!resolvedPrimary) return [];
    const isArabic = isAwDubbed || ARABIC_PLAYBACK_SITES.has(site);
    const deliveryTag = isDirectStreamActive()
      ? ` · ${getDeliveryBadge(resolvedPrimary, playingSrc.deliveryMode).badgeLabel}`
      : "";
    const effectiveHeaders = (mustUseVps || isOwnVpsProxyUrl(resolvedPrimary))
      ? undefined
      : (headers || (resolvedPrimary.includes("pixeldrain.com/api/file/") ? { "User-Agent": MOBILE_DIRECT_UA } : undefined));
    return [buildDeterministicPlayerSource({
      url: resolvedPrimary,
      contentType,
      headers: effectiveHeaders,
      referer: headers?.Referer || headers?.referer,
      baseUrl: base,
      deliveryMode: mustUseVps ? (playingSrc.deliveryMode || "vps-proxy") : playingSrc.deliveryMode,
      label: (isAwDubbed
        ? `سيرفر · ${playingSrc.name || "AW"}`
        : `سيرفر · ${getSiteTag(site)}`) + deliveryTag,
      quality: getSrcQuality(playingSrc),
      site,
      subtitleUrl: subtitlesDisabledForSite(site)
        ? undefined
        : (playingSrc.subtitleUrl
            ? resolveUrl(playingSrc.subtitleUrl, base)
            : (KAWAII_SUBTITLE_SITES.has(site) || !isArabic ? globalSubUrl : undefined)),
      isArabic,
      wantsSmartSub: !isArabic && !subtitlesDisabledForSite(site),
      skipIntro: playingSrc.skipIntro || episodeSkipTimes.intro,
      skipOutro: playingSrc.skipOutro || episodeSkipTimes.outro,
    })];
  }, [screen, playingSrc, globalSubUrl, playbackTraceId, isAwDubbed, episodeSkipTimes]);


  const hasAvailableSlot = Object.values(availableSlots).some(slots => Object.keys(slots).length > 0);
  useEffect(() => {
    if (availabilityDone || hasAvailableSlot) {
      setScanSlow(false);
      return;
    }
    const timer = setTimeout(() => {
      if (isMountedRef.current) setScanSlow(true);
    }, 12_000);
    return () => clearTimeout(timer);
  }, [availabilityDone, hasAvailableSlot, availabilityAttempt]);

  /* ── loading: صحيح عندما يكون أي موقع قيد الجلب (مرجع للمستقبل) ── */
  const _loading = Object.values(slotStatus).some(s => s === "fetching"); void _loading;



  /* ══════════════ RIFT PLAYER ══════════════ */
  if (screen === "native" && playerSources.length > 0 && playingSrc) {
    return (
      <RiftPlayer
        /* ⚠️ key فريد لكل حلقة — يجبر React على تفكيك المشغّل بالكامل (unmount حقيقي)
           بدل إعادة استخدام نفس native player عبر player.replace() فقط. بدون هذا الـ key
           فإن router.replace لنفس المسار (/watch) بمعاملات مختلفة لا يُعيد mount الشاشة،
           فتتراكم موارد ExoPlayer/AVPlayer الأصلية (buffers/codecs) عبر الحلقات المتتالية
           حتى يحدث OOM أصلي (native) يُغلق التطبيق بصمت دون أي سجل خطأ JS.
           هذا الـ key يحل المشكلة جذرياً: كل حلقة = مشغّل native جديد تماماً + Master
           cleanup الحالي يعمل فعلياً بين كل حلقة وأخرى. */
        key={`${isAwDubbed ? `aw-${awSeries}` : anime}-${epNum}`}
        sources={playerSources}
        initialSourceIndex={0}
        animePlayback
        hardsubOverlap={isDonghuaOrigin || playingSrc?.site === "donghua_ax" || playingSrc?.site === "donghua_ak" || playingSrc?.site === "donghua_ds"}
        title={displayTitle}
        episode={epNum}
        anilistId={!isAwDubbed && canonicalAnilistId ? parseInt(canonicalAnilistId) : undefined}
        episodeTitle={isAwDubbed
          ? `${awCurrentSeason.label} · الحلقة ${epNum}`
          : (arEpTitle ?? (() => {
              const dec = etitle ? safeDecodeURIComponent(etitle).trim() : "";
              if (!dec || /^(?:episode|ep\.?|الحلقة)\s*\d+$/i.test(dec)) return undefined;
              return dec;
            })())}
        initialPosition={resumeTime}
        totalEps={playerTotalEps}
        posterUrl={coverUrl || undefined}
        episodeItems={isAwDubbed && currentAwEpisodeNumbers.length > 1
          ? currentAwEpisodeNumbers.map((n, index) => ({
              id: `aw-${awSeasonIndex}-${n}`,
              episode: n,
              title: `الحلقة ${n}`,
              subtitle: awCurrentSeason.label,
              posterUrl: coverUrl || undefined,
              selectIndex: index,
            }))
          : (!isAwDubbed && panelEpisodeMeta && Number(playerTotalEps || 0) > 1
            ? Array.from({ length: Number(playerTotalEps) }, (_, index) => {
                const n = index + 1;
                const meta = panelEpisodeMeta[n];
                return {
                  id: `ep-${n}`,
                  episode: n,
                  title: meta?.title || `الحلقة ${n}`,
                  posterUrl: meta?.posterUrl || coverUrl || undefined,
                  filler: meta?.filler === true,
                  mixedFiller: meta?.mixedFiller === true,
                  selectIndex: index,
                };
              })
            : undefined)}
        currentEpisodeItemId={isAwDubbed ? `aw-${awSeasonIndex}-${epNum}` : `ep-${epNum}`}
        onBack={onRiftBack}
        onToggleOrientation={onToggleOrientation}
        onError={onRiftError}
        onProgress={onRiftProgress}
        onNextEpisode={canGoNextEpisode ? onRiftNextEpisode : undefined}
        onPrevEpisode={canGoPrevEpisode ? onRiftPrevEpisode : undefined}
        onEpisodeSelect={onRiftEpisodeSelect}
        partyNavParams={{
          anime: String(sourceAnimeId || anime || ""),
          anilistId: !isAwDubbed && canonicalAnilistId ? String(canonicalAnilistId) : undefined,
          src: externalIdSource || undefined,
          title: titleStr || displayTitle,
          english: englishStr || undefined,
          titleAr: titleArStr || undefined,
          cover: coverUrl || undefined,
          format: format || undefined,
          totalEps: playerTotalEps ? String(playerTotalEps) : undefined,
          year: year || undefined,
          native: native || undefined,
          anslayerId: anslayerId || undefined,
          awAnimeId: awAnimeId || undefined,
          awSeries: isAwDubbed && awSeries ? String(awSeries) : undefined,
        }}
        onPartyEpisodeChange={onRiftEpisodeSelect}
        onPartyNavigateRoom={(room) => {
          router.replace(buildPartyNavigationTarget(room) as any);
        }}
        onDownloadCurrent={playingDownloadMeta ? () => { void handleDownloadCurrentPlaying(); } : undefined}
        downloadState={playingDownloadMeta ? (downloadStates[playingDownloadMeta.stateKey] || "idle") : "idle"}
        downloadProgress={playingDownloadMeta ? (downloadProgress[playingDownloadMeta.stateKey] ?? 0) : 0}
        downloadQualityLabel={playingDownloadMeta?.quality}
        mangaBridge={
          mangaBridgeInfo?.found && mangaBridgeInfo.manga
            ? {
                title: mangaBridgeInfo.manga.title,
                chapter: mangaBridgeInfo.targetChapter,
                mediaKind: mangaBridgeInfo.mediaKind,
                chapterNote: mangaBridgeInfo.chapterNote,
                onOpen: () => {
                  const m = mangaBridgeInfo.manga!;
                  router.replace({
                    pathname: "/manga/[id]" as any,
                    params: {
                      id: m.id,
                      title: m.title,
                      cover: m.cover,
                      source: mangaBridgeInfo.mediaKind === "manhwa" ? "manhwa" : "manga",
                      ...(mangaBridgeInfo.targetChapter ? { jumpChapter: String(mangaBridgeInfo.targetChapter) } : {}),
                    },
                  });
                },
              }
            : null
        }
      />
    );
  }



  /* ══════════════ EMBED (WebView) ══════════════ */
  if (screen === "embed" && playingSrc) {
    const embedUrl = getPlayUrl(playingSrc);
    if (Platform.OS === "web") {
      return (
        <View style={{ flex: 1, backgroundColor: "#07070d", alignItems: "center", justifyContent: "center", gap: 16 }}>
          <Pressable onPress={handleBack} focusable={tvMode} nativeFocusOnly style={({ focused }) => [d.playerBackBtn, { position: "absolute", top: topPad + 4, right: 12 }, tvMode && tvFocusStyle(focused)]}>
            <Ionicons name="arrow-back" size={18} color="#fff" style={{ transform: [{ scaleX: -1 }] }} />
          </Pressable>
          <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: "rgba(139,92,246,0.15)", alignItems: "center", justifyContent: "center" }}>
            <Ionicons name="tv-outline" size={36} color="rgba(139,92,246,0.7)" />
          </View>
          <Text style={{ color: "#fff", fontFamily: "Cairo_700Bold", fontSize: 16, textAlign: "center" }}>هذا المصدر يحتاج التطبيق الأصلي</Text>
          <Pressable onPress={() => { hasReturnedFromPlayerRef.current = true; setScreen("picker"); }} focusable={tvMode} nativeFocusOnly
            style={({ focused }) => [tvMode && tvFocusStyle(focused)]}>
            <Text style={{ color: "rgba(255,255,255,0.35)", fontFamily: "Cairo_400Regular", fontSize: 13 }}>العودة للمصادر</Text>
          </Pressable>
        </View>
      );
    }
    // Native: never show broken "needs native app" card — fail cleanly back to picker
    return (
      <View style={{ flex: 1, backgroundColor: "#07070d", alignItems: "center", justifyContent: "center", gap: 16 }}>
        <Pressable onPress={handleBack} focusable={tvMode} nativeFocusOnly style={({ focused }) => [d.playerBackBtn, { position: "absolute", top: topPad + 4, right: 12 }, tvMode && tvFocusStyle(focused)]}>
          <Ionicons name="arrow-back" size={18} color="#fff" style={{ transform: [{ scaleX: -1 }] }} />
        </Pressable>
        <Text style={{ color: "#fff", fontFamily: "Cairo_700Bold", fontSize: 16, textAlign: "center" }}>تعذّر تشغيل هذا السيرفر، اختر سيرفراً آخر</Text>
        <Pressable onPress={() => { hasReturnedFromPlayerRef.current = true; setPlayingSrc(null); setScreen("picker"); deferSaveProgressAfterExit(); }} focusable={tvMode} nativeFocusOnly
          style={({ focused }) => [{ paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10, backgroundColor: "rgba(139,92,246,0.2)" }, tvMode && tvFocusStyle(focused)]}>
          <Text style={{ color: "#fff", fontFamily: "Cairo_600SemiBold", fontSize: 13 }}>العودة للمصادر</Text>
        </Pressable>
      </View>
    );
  }

  /* ══════════════ PICKER ══════════════ */



  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <RewardedAdPrompt />
      {coverUrl ? (
        <SafePosterImage
          uri={coverUrl}
          fallbackUris={[coverFallbackUri]}
          style={[StyleSheet.absoluteFill, { opacity: 0.08 }]}
          blurRadius={Platform.OS === "ios" ? 28 : 10}
          resizeMode="cover"
        />
      ) : null}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.background, opacity: 0.93 }]} />

      {/* ── Header ── */}
      <View style={[d.header, tvMode && d.tvHeader, { paddingTop: topPad + 4 }]}>
        <Pressable onPress={handleBack} focusable={tvMode} nativeFocusOnly
          testID="nova-tv-header-action"
          hasTVPreferredFocus={false}
          style={({ focused }) => [d.headerBack, tvMode && d.tvHeaderActionBtn, tvMode && tvFocusStyle(focused)]}>
          <Ionicons name="chevron-forward" size={tvMode ? 25 : 19} color={colors.textPrimary} />
        </Pressable>
        <Pressable
          style={d.headerCenter}
          onPress={canOpenAnimeDetails ? handleOpenAnimeDetails : undefined}
          onLongPress={handleCopyAnimeTitle}
          delayLongPress={380}
          focusable={false}
        >
          <Text style={[d.headerTitle, tvMode && d.tvHeaderTitle]} numberOfLines={1}>{displayTitle}</Text>
          <Text style={[d.headerSub, tvMode && d.tvHeaderSub]} numberOfLines={1}>
            الحلقة {epNum}{arEpTitle && arEpTitle !== `الحلقة ${epNum}` ? ` · ${arEpTitle}` : ""}
          </Text>
        </Pressable>
        <View style={d.headerLeft}>
          <Pressable disabled={!canGoPrevEpisode} onPress={onRiftPrevEpisode} focusable={tvMode && canGoPrevEpisode} nativeFocusOnly
            testID="nova-tv-header-action"
            hasTVPreferredFocus={false}
            style={({ focused }) => [d.epNavBtn, tvMode && d.tvEpNavBtn, !canGoPrevEpisode && { opacity: 0.22 }, tvMode && tvFocusStyle(focused)]}>
            <Ionicons name="chevron-forward" size={tvMode ? 22 : 12} color={colors.textSecondary} />
            <Text style={[d.epNavText, tvMode && d.tvEpNavText]}>السابقة</Text>
          </Pressable>
          <Pressable
            disabled={!canGoNextEpisode}
            onPress={onRiftNextEpisode}
            focusable={tvMode && canGoNextEpisode}
            nativeFocusOnly
            testID="nova-tv-header-action"
            hasTVPreferredFocus={false}
            style={({ focused }) => [d.epNavBtn, tvMode && d.tvEpNavBtn, { borderColor: colors.accentBorder, backgroundColor: colors.accentSurface },
              !canGoNextEpisode && { opacity: 0.22 }, tvMode && tvFocusStyle(focused)]}>
            <Text style={[d.epNavText, tvMode && d.tvEpNavText, { color: colors.accent }]}>التالية</Text>
            <Ionicons name="chevron-back" size={tvMode ? 22 : 12} color={colors.accent} />
          </Pressable>
          <Pressable onPress={refreshAllSources} focusable={tvMode} nativeFocusOnly
            testID="nova-tv-header-action"
            hasTVPreferredFocus={false}
            style={({ focused }) => [d.headerRefreshBtn, tvMode && d.tvHeaderActionBtn, tvMode && tvFocusStyle(focused)]}>
            <Ionicons name="refresh" size={tvMode ? 24 : 13} color={colors.accent} />
          </Pressable>
        </View>
      </View>

      <TvFocusGuideView autoFocus={false} style={d.tvFocusGuide}>
              {!tvMode && activePartySession?.room?.mode === "anime" ? (
        <View
          style={{
            marginHorizontal: 14,
            marginBottom: 8,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 13,
            backgroundColor: "rgba(168, 85, 247, 0.14)",
            borderWidth: 1,
            borderColor: "rgba(168, 85, 247, 0.42)",
            flexDirection: ROW_RTL,
            alignItems: "center",
            gap: 8,
          }}
        >
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: "#22C55E" }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontFamily: "Cairo_700Bold", fontSize: 12, color: colors.textPrimary, textAlign: "right" }} numberOfLines={1}>
              متصل بالغرفة #{formatPartyCode(activePartySession.code)} · الحلقة {activePartySession.room.state?.episodeNumber || epNum}
            </Text>
            <Text style={{ fontFamily: "Cairo_400Regular", fontSize: 11, color: colors.textMuted, textAlign: "right" }} numberOfLines={1}>
              اختر سيرفراً الآن لتبدأ المزامنة والدردشة تلقائياً
            </Text>
          </View>
          <Pressable
            onPress={() => void leaveActivePartyRoom()}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 5,
              borderRadius: 9,
              backgroundColor: "rgba(239,68,68,0.16)",
              borderWidth: 1,
              borderColor: "rgba(239,68,68,0.35)",
            }}
          >
            <Text style={{ fontFamily: "Cairo_700Bold", fontSize: 11, color: "#F87171" }}>مغادرة</Text>
          </Pressable>
        </View>
      ) : null}
<ScrollView
        focusable={false}
          showsVerticalScrollIndicator={false}
          removeClippedSubviews={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[d.scrollContent, tvMode && d.tvScrollContent]}
        >

        {/* ── Auto-next same server banner / fallback notice ── */}
        {autoNextState === "attempting" ? (
          <View
            style={{
              marginBottom: 10,
              paddingHorizontal: 12,
              paddingVertical: 10,
              borderRadius: 14,
              backgroundColor: "rgba(255, 255, 255, 0.14)",
              borderWidth: 1,
              borderColor: "rgba(255, 255, 255, 0.42)",
              flexDirection: ROW_RTL,
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 8, flex: 1 }}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text style={{ fontFamily: "Cairo_700Bold", fontSize: tvMode ? 15 : 12, color: "#E0F2FE", textAlign: "right", flexShrink: 1 }}>
                جارٍ تشغيل الحلقة التالية على نفس السيرفر...
              </Text>
            </View>
            <Pressable
              onPress={cancelAutoNext}
              focusable={tvMode}
              style={({ focused }) => [
                {
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 9,
                  backgroundColor: "rgba(15, 23, 42, 0.85)",
                  borderWidth: 1,
                  borderColor: "rgba(148, 163, 184, 0.35)",
                },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Text style={{ fontFamily: "Cairo_700Bold", fontSize: tvMode ? 13 : 11, color: "#CBD5E1" }}>
                اختيار سيرفر آخر
              </Text>
            </Pressable>
          </View>
        ) : autoNextNotice ? (
          <View
            style={{
              marginBottom: 10,
              paddingHorizontal: 12,
              paddingVertical: 9,
              borderRadius: 13,
              backgroundColor: "rgba(245, 158, 11, 0.13)",
              borderWidth: 1,
              borderColor: "rgba(245, 158, 11, 0.38)",
              flexDirection: ROW_RTL,
              alignItems: "center",
              gap: 8,
            }}
          >
            <Ionicons name="information-circle" size={17} color={colors.textSecondary} />
            <Text style={{ flex: 1, fontFamily: "Cairo_700Bold", fontSize: tvMode ? 14 : 11.5, color: "#FDE68A", textAlign: "right" }}>
              {autoNextNotice}
            </Text>
          </View>
        ) : null}

        {/* ── Info card ── */}
        <View style={[d.infoCard, tvMode && d.tvInfoCard]}>
          <Pressable
            onPress={() => setPosterZoomVisible(true)}
            focusable={tvMode}
            accessibilityRole="button"
            accessibilityLabel="تكبير البوستر"
            style={({ pressed, focused }) => [
              d.infoPosterWrap,
              tvMode && d.tvInfoPosterWrap,
              pressed && { opacity: 0.86, transform: [{ scale: 0.98 }] },
              tvMode && tvFocusStyle(focused),
            ]}
          >
            <View style={[d.infoPosterGlow, tvMode && d.tvInfoPosterGlow]} />
            <SafePosterImage
              uri={coverUrl}
              fallbackUris={[coverFallbackUri, anime ? `https://img.anili.st/media/${anime}` : undefined]}
              style={[d.infoPoster, tvMode && d.tvInfoPoster]}
              resizeMode="cover"
            />
            <View
              pointerEvents="none"
              style={{
                position: "absolute",
                bottom: 5,
                left: 5,
                width: 22,
                height: 22,
                borderRadius: 11,
                backgroundColor: "rgba(2, 6, 23, 0.78)",
                borderWidth: 1,
                borderColor: "rgba(255, 255, 255, 0.24)",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Ionicons name="expand-outline" size={12} color="#E2E8F0" />
            </View>
          </Pressable>
          <View style={d.infoMeta}>
            <Pressable
              onPress={canOpenAnimeDetails ? handleOpenAnimeDetails : undefined}
              onLongPress={handleCopyAnimeTitle}
              delayLongPress={380}
              focusable={tvMode && canOpenAnimeDetails}
              accessibilityRole="button"
              accessibilityLabel="فتح تفاصيل الأنمي أو الضغط المطول للنسخ"
              style={({ pressed, focused }) => [
                { borderRadius: 8, paddingHorizontal: 2 },
                pressed && { opacity: 0.78 },
                tvMode && tvFocusStyle(focused),
              ]}
            >
              <Text style={[d.infoTitle, tvMode && d.tvInfoTitle]} numberOfLines={2}>{displayTitle}</Text>
            </Pressable>
            {arEpTitle && arEpTitle !== `الحلقة ${epNum}` ? (
              <Text style={{ fontSize: tvMode ? 15 : 12, fontFamily: "Cairo_600SemiBold", color: colors.textSecondary, textAlign: "right", writingDirection: "rtl", marginTop: 2 }} numberOfLines={1}>
                {arEpTitle}
              </Text>
            ) : null}
            <View style={[d.infoEpRow, { flexWrap: "wrap", gap: 6 }]}>
              <View style={[d.infoEpBadge, tvMode && d.tvInfoEpBadge]}>
                <Ionicons name="play-circle" size={tvMode ? 22 : 10} color={colors.accent} />
                <Text style={[d.infoEpText, tvMode && d.tvInfoEpText]}>الحلقة {epNum}</Text>
              </View>
              {canOpenAnimeDetails ? (
                <Pressable
                  onPress={handleOpenAnimeDetails}
                  focusable={tvMode}
                  accessibilityRole="button"
                  accessibilityLabel="تفاصيل الأنمي"
                  style={({ pressed, focused }) => [
                    {
                      flexDirection: ROW_RTL,
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: tvMode ? 12 : 9,
                      paddingVertical: tvMode ? 5 : 3.5,
                      borderRadius: 10,
                      backgroundColor: "rgba(255, 255, 255, 0.14)",
                      borderWidth: 1,
                      borderColor: "rgba(255, 255, 255, 0.38)",
                    },
                    pressed && { opacity: 0.8 },
                    tvMode && tvFocusStyle(focused),
                  ]}
                >
                  <Ionicons name="information-circle-outline" size={tvMode ? 18 : 13} color={colors.textSecondary} />
                  <Text style={{ fontFamily: "Cairo_700Bold", fontSize: tvMode ? 14 : 11, color: colors.textSecondary }}>
                    تفاصيل الأنمي
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        </View>

          {showingAvailabilityHints && hasAvailableSlot && (
            <View style={{ marginBottom: 10, paddingHorizontal: 4 }}>
              <Text style={d.availabilityPartialText}>
                قائمة مصادر محفوظة حديثاً لهذه السلسلة؛ لا تؤكد وجود رابط للحلقة الحالية. يجلب التطبيق الرابط ويفحص جودته عند الاختيار.
              </Text>
              <Pressable
                onPress={refreshAllSources}
                focusable={tvMode}
                nativeFocusOnly
                accessibilityRole="button"
                accessibilityLabel="فحص مصادر الحلقة الحالية"
                style={({ focused }) => [
                  d.retryBigBtn,
                  tvMode && tvFocusStyle(focused),
                ]}
              >
                <Ionicons name="refresh" size={16} color={colors.accent} />
                <Text style={d.retryBigText}>فحص مصادر هذه الحلقة</Text>
              </Pressable>
            </View>
          )}

          {!availabilityDone && !hasAvailableSlot && (
            <View style={d.availabilityState}>
              <Pressable
                onPress={handleBack}
                hitSlop={10}
                testID={tvMode ? "nova-tv-scan-exit" : undefined}
                focusable={tvMode}
                nativeFocusOnly
                hasTVPreferredFocus={tvMode}
                style={({ focused }) => [d.scanExitBtn, tvMode && d.tvScanExitBtn, tvMode && tvFocusStyle(focused)]}
                accessibilityRole="button"
                accessibilityLabel="الخروج إلى السيرفرات"
              >
                <Ionicons name="close" size={tvMode ? 22 : 16} color={colors.textSecondary} />
                <Text style={[d.scanExitText, tvMode && d.tvScanExitText]}>خروج</Text>
              </Pressable>
              <View style={d.availabilityGifWrap}>
                <ServerScanGif />
                <View
                  style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay }]}
                  pointerEvents="none"
                />
              </View>
              <SpinRing size={24} />
              <Text style={[d.availabilityHeadline, tvMode && d.tvAvailabilityHeadline]}>سوكونا يقاتل غوجو بجهد من اجل السيرفرات</Text>
              <Text style={[d.availabilityText, tvMode && d.tvAvailabilityText]}>يتم فحص توفر المصادر… ستظهر النتائج تدريجياً</Text>
              {scanSlow && (
                <Pressable
                  onPress={refreshAllSources}
                  focusable={tvMode}
                  nativeFocusOnly
                  accessibilityRole="button"
                  accessibilityLabel="إعادة فحص السيرفرات"
                  style={({ focused }) => [d.retryBigBtn, { marginTop: 10 }, tvMode && tvFocusStyle(focused)]}
                >
                  <Ionicons name="refresh" size={16} color={colors.accent} />
                  <Text style={d.retryBigText}>إعادة فحص السيرفرات</Text>
                </Pressable>
              )}
            </View>
          )}

          {!availabilityDone && hasAvailableSlot && (
            <ServerSkeletonList rows={1} compact label="جارٍ كشف بقية السيرفرات السريعة…" />
          )}

         {availabilityDone && !hasAvailableSlot && (
           <View style={d.availabilityEmpty}>
             <Ionicons name={availabilityError ? "cloud-offline-outline" : "search"} size={34} color={colors.accent} />
             <Text style={d.availabilityEmptyTitle}>
               {availabilityError ? "تعذر التحقق من المصادر" : "لا توجد مصادر متاحة لهذه الحلقة"}
             </Text>
             <Text style={d.availabilityEmptyText}>
                {availabilityError ? "تحقق من الاتصال ثم أعد المحاولة." : "لا توجد نتائج توفر معروفة لهذه الحلقة حالياً."}
             </Text>
              <Pressable
                onPress={refreshAllSources}
                testID={tvMode ? "nova-tv-preferred-focus" : undefined}
                focusable={tvMode}
                hasTVPreferredFocus={tvMode}
                accessibilityRole="button"
                style={({ focused }) => [d.retryBigBtn, tvMode && tvFocusStyle(focused)]}
              >
               <Ionicons name="refresh" size={16} color={colors.accent} />
               <Text style={d.retryBigText}>إعادة المحاولة</Text>
             </Pressable>
           </View>
         )}

          {availabilityDone && availabilityError && hasAvailableSlot && (
            <View style={[d.availabilityPartialState, { marginBottom: 8 }]}>
              <Text style={d.availabilityPartialText}>
                لم يكتمل فحص بعض المصادر؛ النتائج الظاهرة متاحة، ويمكنك إعادة الفحص للمصادر المتأخرة.
              </Text>
              <Pressable
                onPress={refreshAllSources}
                focusable={tvMode}
                nativeFocusOnly
                accessibilityRole="button"
                style={({ focused }) => [d.retryBigBtn, tvMode && tvFocusStyle(focused)]}
              >
                <Ionicons name="refresh" size={16} color={colors.accent} />
                <Text style={d.retryBigText}>إعادة الفحص</Text>
              </Pressable>
            </View>
          )}

          {/* شريط تبديل الصوت (🇯🇵 ياباني مترجم / 🇸🇦 دبلجة عربية / 🇬🇧 دبلجة إنجليزية) — يظهر تلقائياً عند توفر أكثر من مسار صوتي */}
            {(() => {
              const hasArabicDubSlot = !isAwDubbed && Object.entries(availableSlots).some(
                ([site, tiers]) => ARABIC_DUB_SITES.has(site.toLowerCase()) && !BLOCKED_SOURCE_SITES.has(site.toLowerCase()) && Object.keys(tiers).length > 0,
              );
              const hasEnglishDubSlot = !isAwDubbed && Object.entries(availableSlots).some(
                ([site, tiers]) => ENGLISH_DUB_SITES.has(site.toLowerCase()) && !BLOCKED_SOURCE_SITES.has(site.toLowerCase()) && Object.keys(tiers).length > 0,
              );
              const hasSubSlot = Object.entries(availableSlots).some(
                ([site, tiers]) =>
                  !ENGLISH_DUB_SITES.has(site.toLowerCase())
                  && !ARABIC_DUB_SITES.has(site.toLowerCase())
                  && !BLOCKED_SOURCE_SITES.has(site.toLowerCase())
                  && Object.keys(tiers).length > 0,
              );
              const audioTabCount = (hasSubSlot ? 1 : 0) + (hasArabicDubSlot ? 1 : 0) + (hasEnglishDubSlot ? 1 : 0);
              const effectiveAudioTab: "sub" | "ar_dub" | "dub" =
                audioModeTab === "ar_dub" && hasArabicDubSlot
                  ? "ar_dub"
                  : audioModeTab === "dub" && hasEnglishDubSlot
                    ? "dub"
                    : hasSubSlot
                      ? "sub"
                      : hasArabicDubSlot
                        ? "ar_dub"
                        : hasEnglishDubSlot
                          ? "dub"
                          : "sub";
              const matchesAudioTab = (site: string) => {
                const lower = site.toLowerCase();
                if (effectiveAudioTab === "ar_dub") return ARABIC_DUB_SITES.has(lower);
                if (effectiveAudioTab === "dub") return ENGLISH_DUB_SITES.has(lower);
                return !ENGLISH_DUB_SITES.has(lower) && !ARABIC_DUB_SITES.has(lower);
              };

              let firstAvailableKey: string | null = null;
              for (const qk of Q_KEYS) {
                const pickerDefs = STATIC_PICKER[qk] || [];
                const matchingSites = Object.entries(availableSlots)
                  .filter(([site, tiers]) => !!tiers[qk] && !BLOCKED_SOURCE_SITES.has(site.toLowerCase()) && (!isDonghuaOrigin || isAllowedSlotForDonghua(site)) && matchesAudioTab(site))
                  .map(([site]) => site)
                  .sort((a, b) => {
                    const ai = pickerDefs.findIndex(def => def.site === a);
                    const bi = pickerDefs.findIndex(def => def.site === b);
                    return (ai < 0 ? Number.MAX_SAFE_INTEGER : ai) - (bi < 0 ? Number.MAX_SAFE_INTEGER : bi);
                  });
                if (matchingSites.length > 0) {
                  firstAvailableKey = pickerSlotKey(matchingSites[0], qk);
                  break;
                }
              }

              const compactTabs = !tvMode && audioTabCount >= 3;
              const watchTotalCount = Object.entries(availableSlots).reduce((sum, [site, tiers]) => {
                if (BLOCKED_SOURCE_SITES.has(site.toLowerCase())) return sum;
                if (isDonghuaOrigin && !isAllowedSlotForDonghua(site)) return sum;
                return sum + Object.keys(tiers).length;
              }, 0);
              const effectiveSectionTab: "watch" | "download" =
                serverSectionTab === "download" && downloadSlots.length > 0 ? "download" : "watch";
              const sectionToggleBar = (hasAvailableSlot && downloadSlots.length > 0) ? (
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
                    nativeFocusOnly
                    accessibilityRole="tab"
                    accessibilityState={{ selected: effectiveSectionTab === "watch" }}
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
                        backgroundColor: effectiveSectionTab === "watch" ? colors.accentSurface : "transparent",
                        borderColor: effectiveSectionTab === "watch" ? colors.accentBorder : "transparent",
                      },
                      tvMode && tvFocusStyle(focused),
                      pressed && { opacity: 0.82 },
                    ]}
                  >
                    <Ionicons
                      name="play-circle-outline"
                      size={tvMode ? 19 : 16}
                      color={effectiveSectionTab === "watch" ? colors.textPrimary : colors.textSecondary}
                    />
                    <Text
                      style={{
                        color: effectiveSectionTab === "watch" ? colors.textPrimary : colors.textSecondary,
                        fontSize: tvMode ? 15 : 13,
                        fontFamily: "Cairo_800ExtraBold",
                      }}
                      numberOfLines={1}
                    >
                      المشاهدة ({watchTotalCount})
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setServerSectionTab("download")}
                    focusable={tvMode}
                    nativeFocusOnly
                    accessibilityRole="tab"
                    accessibilityState={{ selected: effectiveSectionTab === "download" }}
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
                        backgroundColor: effectiveSectionTab === "download" ? "rgba(2, 132, 199, 0.20)" : "transparent",
                        borderColor: effectiveSectionTab === "download" ? "rgba(56, 189, 248, 0.48)" : "transparent",
                      },
                      tvMode && tvFocusStyle(focused),
                      pressed && { opacity: 0.82 },
                    ]}
                  >
                    <Ionicons
                      name="cloud-download-outline"
                      size={tvMode ? 19 : 16}
                      color={effectiveSectionTab === "download" ? "#38bdf8" : colors.textSecondary}
                    />
                    <Text
                      style={{
                        color: effectiveSectionTab === "download" ? colors.textPrimary : colors.textSecondary,
                        fontSize: tvMode ? 15 : 13,
                        fontFamily: "Cairo_800ExtraBold",
                      }}
                      numberOfLines={1}
                    >
                      التحميل ({downloadSlots.length})
                    </Text>
                  </Pressable>
                </View>
              ) : null;
              const audioToggleBar = hasAvailableSlot && audioTabCount >= 2 ? (
                <View
                  style={{
                    flexDirection: ROW_RTL,
                    alignItems: "center",
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    borderWidth: 1,
                    borderRadius: 12,
                    padding: tvMode ? 5 : 3,
                    gap: tvMode ? 8 : (compactTabs ? 4 : 5),
                    marginBottom: 2,
                  }}
                >
                  {hasSubSlot && (
                    <Pressable
                      onPress={() => setAudioModeTab("sub")}
                      focusable={tvMode}
                      nativeFocusOnly
                      accessibilityRole="button"
                      accessibilityState={{ selected: effectiveAudioTab === "sub" }}
                      style={({ focused, pressed }) => [
                        {
                          flex: 1,
                          minHeight: tvMode ? 46 : 36,
                          borderRadius: 10,
                          borderWidth: 1,
                          flexDirection: ROW_RTL,
                          alignItems: "center",
                          justifyContent: "center",
                          gap: compactTabs ? 4 : 6,
                          paddingHorizontal: compactTabs ? 5 : 10,
                          backgroundColor: effectiveAudioTab === "sub" ? "rgba(16,185,129,0.16)" : "transparent",
                          borderColor: effectiveAudioTab === "sub" ? "rgba(16,185,129,0.48)" : "transparent",
                        },
                        tvMode && tvFocusStyle(focused),
                        pressed && { opacity: 0.82 },
                      ]}
                    >
                      <Text style={{ fontSize: tvMode ? 18 : (compactTabs ? 13 : 15) }}>{isDonghuaOrigin ? "🇨🇳" : "🇯🇵"}</Text>
                      <Text
                        style={{
                          color: effectiveAudioTab === "sub" ? "#FFFFFF" : colors.textSecondary,
                          fontSize: tvMode ? 15 : (compactTabs ? 11.5 : 13),
                          fontFamily: "Cairo_700Bold",
                        }}
                        numberOfLines={1}
                      >
                        {compactTabs ? "مترجم" : (isDonghuaOrigin ? "صيني مترجم" : "ياباني مترجم")}
                      </Text>
                    </Pressable>
                  )}
                  {hasArabicDubSlot && (
                    <Pressable
                      onPress={() => setAudioModeTab("ar_dub")}
                      focusable={tvMode}
                      nativeFocusOnly
                      accessibilityRole="button"
                      accessibilityState={{ selected: effectiveAudioTab === "ar_dub" }}
                      style={({ focused, pressed }) => [
                        {
                          flex: 1,
                          minHeight: tvMode ? 46 : 36,
                          borderRadius: 10,
                          borderWidth: 1,
                          flexDirection: ROW_RTL,
                          alignItems: "center",
                          justifyContent: "center",
                          gap: compactTabs ? 4 : 6,
                          paddingHorizontal: compactTabs ? 5 : 10,
                          backgroundColor: effectiveAudioTab === "ar_dub" ? "rgba(255,255,255,0.14)" : "transparent",
                          borderColor: effectiveAudioTab === "ar_dub" ? "rgba(255,255,255,0.38)" : "transparent",
                        },
                        tvMode && tvFocusStyle(focused),
                        pressed && { opacity: 0.82 },
                      ]}
                    >
                      <Text style={{ fontSize: tvMode ? 18 : (compactTabs ? 13 : 15) }}>🇸🇦</Text>
                      <Text
                        style={{
                          color: effectiveAudioTab === "ar_dub" ? "#FFFFFF" : colors.textSecondary,
                          fontSize: tvMode ? 15 : (compactTabs ? 11.5 : 13),
                          fontFamily: "Cairo_700Bold",
                        }}
                        numberOfLines={1}
                      >
                        دبلجة عربية
                      </Text>
                    </Pressable>
                  )}
                  {hasEnglishDubSlot && (
                    <Pressable
                      onPress={() => setAudioModeTab("dub")}
                      focusable={tvMode}
                      nativeFocusOnly
                      accessibilityRole="button"
                      accessibilityState={{ selected: effectiveAudioTab === "dub" }}
                      style={({ focused, pressed }) => [
                        {
                          flex: 1,
                          minHeight: tvMode ? 46 : 36,
                          borderRadius: 10,
                          borderWidth: 1,
                          flexDirection: ROW_RTL,
                          alignItems: "center",
                          justifyContent: "center",
                          gap: compactTabs ? 4 : 6,
                          paddingHorizontal: compactTabs ? 5 : 10,
                          backgroundColor: effectiveAudioTab === "dub" ? "rgba(56,189,248,0.16)" : "transparent",
                          borderColor: effectiveAudioTab === "dub" ? "rgba(56,189,248,0.52)" : "transparent",
                        },
                        tvMode && tvFocusStyle(focused),
                        pressed && { opacity: 0.82 },
                      ]}
                    >
                      <Text style={{ fontSize: tvMode ? 18 : (compactTabs ? 13 : 15) }}>🇬🇧</Text>
                      <Text
                        style={{
                          color: effectiveAudioTab === "dub" ? "#FFFFFF" : colors.textSecondary,
                          fontSize: tvMode ? 15 : (compactTabs ? 11.5 : 13),
                          fontFamily: "Cairo_700Bold",
                        }}
                        numberOfLines={1}
                      >
                        {compactTabs ? "إنجليزي" : "دبلجة إنجليزية"}
                      </Text>
                    </Pressable>
                  )}
                </View>
              ) : null;

              return (
                <>
                  {sectionToggleBar}
                  {effectiveSectionTab === "watch" && (
                  <>
                  {audioToggleBar}
                  {hasAvailableSlot && !showingAvailabilityHints && !tvMode && (
                    <View style={[d.availabilityPartialState, { paddingVertical: 2, marginBottom: 2 }]}>
                      <Text style={[d.availabilityPartialText, { fontSize: 10.5, lineHeight: 16, textAlign: "center" }]}>
                        التوفر مؤشر أولي وليس تأكيداً للتشغيل. عند الاختيار يُجلب رابط الحلقة المطلوب، وتُجرّب الروابط الاحتياطية عند فشل التشغيل.
                      </Text>
                    </View>
                  )}
                  {hasAvailableSlot && Q_KEYS.map((qk, qIdx) => {
                const pickerDefs = STATIC_PICKER[qk] || [];
                const dynamicSlots = Object.entries(availableSlots)
                  .filter(([site, tiers]) => !!tiers[qk] && !BLOCKED_SOURCE_SITES.has(site.toLowerCase()) && (!isDonghuaOrigin || isAllowedSlotForDonghua(site)) && matchesAudioTab(site))
                  .map(([site, tiers]) => {
                    const pickerDef = pickerDefs.find(def => def.site === site);
                    return {
                      site,
                      name: pickerDef?.name || tiers[qk]?.name || SITE_LABEL[site] || site,
                      tag: pickerDef?.tag || tiers[qk]?.tag || getSiteTag(site),
                    };
                  })
                  .sort((a, b) => {
                    const ai = pickerDefs.findIndex(def => def.site === a.site);
                    const bi = pickerDefs.findIndex(def => def.site === b.site);
                    return (ai < 0 ? Number.MAX_SAFE_INTEGER : ai)
                      - (bi < 0 ? Number.MAX_SAFE_INTEGER : bi);
                  });
                const slots = dynamicSlots;
                if (!slots.length) return null;
                const dotColor = qk === "1080p" ? "#D4AF37" : qk === "720p" ? colors.textSecondary : colors.textMuted;
                return (
                  <SmoothServerGroup key={qk} index={qIdx} tvMode={tvMode} animate={!hasReturnedFromPlayerRef.current} style={{ gap: 6, marginBottom: 8 }}>
                    {/* رأس الجودة — محاذاة لليمين كما في الصورة */}
                    <View style={[d.qPill, tvMode && d.tvQPill, { justifyContent: "flex-end", flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 }]}>
                      <Text style={[d.qPillText, tvMode && d.tvQPillText, { color: dotColor, fontSize: 13, fontFamily: "Cairo_700Bold" }]}>
                        {qk.replace("p", "P")}
                      </Text>
                      <View style={[d.qPillDot, { width: 7, height: 7, borderRadius: 4, backgroundColor: dotColor }]} />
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
                      {slots.map((slot, idx) => {
                        const slotKey = pickerSlotKey(slot.site, qk);
                        const status   = slotStatus[slotKey] || "idle";
                        const isFetching = status === "fetching";
                        const isFailed   = status === "failed";
                        const shouldPreferTvFocus = Boolean(
                          tvMode &&
                          (pickerFocusKey
                            ? pickerFocusKey === slotKey
                            : firstAvailableKey === slotKey)
                        );
                        const canInlineDl = !tvMode && (isAwDubbed || DOWNLOAD_SOURCE_SITES.has(slot.site));
                        const inlineDlStateKey = `${slot.site}:${qk}`;
                        const inlineDlState = downloadStates[inlineDlStateKey] || "idle";
                        const inlineDlPct = Math.round((downloadProgress[inlineDlStateKey] || 0) * 100);
                        const inlineDlFetching = dlFetchingSites.has(inlineDlStateKey);
                        const canTriggerInlineDl = inlineDlState === "idle" || inlineDlState === "error";
                        return (
                          <SmoothServerRow key={slot.site} index={idx} tvMode={tvMode} animate={!hasReturnedFromPlayerRef.current}>
                          <View
                            style={[
                              {
                                flexDirection: "row",
                                alignItems: "center",
                              },
                              !tvMode && idx < slots.length - 1 && d.webRowBorder,
                            ]}
                          >
                            {canInlineDl && (
                              <Pressable
                                onPress={() => {
                                  if (canTriggerInlineDl && !inlineDlFetching) {
                                    void handleDownloadSlotPress({ site: slot.site, quality: qk, tag: slot.tag });
                                  }
                                }}
                                disabled={!canTriggerInlineDl || inlineDlFetching}
                                accessibilityRole="button"
                                accessibilityLabel={`تحميل سيرفر ${slot.tag} بجودة ${qk}`}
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
                                    opacity: pressed && canTriggerInlineDl ? 0.75 : 1,
                                    flexShrink: 0,
                                  },
                                ]}
                              >
                                {inlineDlFetching ? (
                                  <SpinRing size={15} />
                                ) : inlineDlState === "downloading" ? (
                                  <Text style={{ color: "#38bdf8", fontSize: 10, fontFamily: "Cairo_800ExtraBold" }}>
                                    {downloadQueuedKeys.has(inlineDlStateKey) ? "…" : `${inlineDlPct}%`}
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
                            testID={shouldPreferTvFocus ? "nova-tv-preferred-focus" : undefined}
                            onPress={() => handlePickSite(slot.site, qk)}
                            focusable={tvMode}
                            hasTVPreferredFocus={shouldPreferTvFocus}
                            onFocus={() => {
                              if (tvMode) rememberFocus(slotKey);
                            }}
                            accessibilityRole="button"
                            accessibilityLabel={`تشغيل سيرفر ${slot.tag} بجودة ${qk}`}
                            style={({ focused, pressed }) => [
                              d.webRow,
                              tvMode && d.tvWebRow,
                              {
                                flex: 1,
                                minHeight: tvMode ? 58 : 48,
                                paddingHorizontal: tvMode ? 16 : (canInlineDl ? 10 : 12),
                                paddingVertical: tvMode ? 10 : 8,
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
                              {isFetching ? (
                                <SpinRing size={tvMode ? 26 : 18} />
                              ) : (
                                <View style={[d.playBtnGreen, tvMode && d.tvPlayBtn, { backgroundColor: colors.textPrimary, borderRadius: 9, paddingHorizontal: tvMode ? 15 : 12, paddingVertical: tvMode ? 7 : 5, flexDirection: "row", alignItems: "center", gap: 4 }]}>
                                  <Ionicons name="play" size={tvMode ? 16 : 10.5} color={colors.background} />
                                  <Text style={[d.playBtnGreenText, tvMode && d.tvActionText, { color: colors.background, fontSize: tvMode ? 13.5 : 11.5, fontFamily: "Cairo_800ExtraBold" }]}>تشغيل</Text>
                                </View>
                              )}
                            </View>

                            {/* Right: السيرفر XX بالعرض الكامل في الأعلى وتحته شارة نوع الترجمة */}
                            <View style={{ flex: 1, flexDirection: "column", alignItems: "flex-end", justifyContent: "center", gap: 4 }}>
                              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 7 }}>
                                <Text
                                  style={[
                                    d.webRowTag,
                                    tvMode && d.tvWebRowTag,
                                    { textAlign: "right", color: colors.textPrimary, fontSize: tvMode ? 16 : 14, fontFamily: "Cairo_700Bold" },
                                    isFailed && { color: colors.destructive },
                                  ]}
                                  numberOfLines={1}
                                >
                                  السيرفر {slot.tag}
                                </Text>
                                <View style={[d.webRowDot, tvMode && d.tvWebRowDot, {
                                  width: 8,
                                  height: 8,
                                  borderRadius: 4,
                                  backgroundColor: isFailed ? colors.destructive : "#2E9E6B",
                                }]} />
                              </View>
                              {!isAwDubbed && (
                                (() => {
                                  const isEngDub = ENGLISH_DUB_SITES.has(slot.site.toLowerCase());
                                  const isArDub = ARABIC_DUB_SITES.has(slot.site.toLowerCase());
                                  const isHardsub = HARDSUB_ARABIC_SITES.has(slot.site.toLowerCase());
                                  const badgeBg = isEngDub
                                    ? "rgba(56,189,248,0.14)"
                                    : isArDub
                                      ? "rgba(167,139,250,0.14)"
                                      : isHardsub
                                        ? "rgba(16,185,129,0.13)"
                                        : "rgba(245,158,11,0.11)";
                                  const badgeBorder = isEngDub
                                    ? "rgba(56,189,248,0.40)"
                                    : isArDub
                                      ? "rgba(167,139,250,0.42)"
                                      : isHardsub
                                        ? "rgba(16,185,129,0.34)"
                                        : "rgba(245,158,11,0.30)";
                                  const badgeColor = colors.textSecondary;
                                  const isHumanSub = Boolean(globalSubUrl?.includes("dl.opensubtitles.org"));
                                  const isDonghuaSite = slot.site === "donghua_ax" || slot.site === "donghua_ak" || slot.site === "donghua_ds";
                                  const badgeText = isEngDub
                                    ? "دبلجة إنجليزية · ترجمة عربية"
                                    : isArDub
                                      ? "دبلجة عربية"
                                      : isHardsub
                                        ? "ترجمة عربية مدمجة"
                                      : isHumanSub
                                        ? "ترجمة عربية بشرية"
                                        : isDonghuaSite
                                          ? "ترجمة عربية خارجية"
                                          : "ترجمة آلية خارجية";
                                  return (
                                    <View
                                      style={{
                                        paddingHorizontal: tvMode ? 10 : 8,
                                        paddingVertical: tvMode ? 2.5 : 2,
                                        borderRadius: 6,
                                        borderWidth: 1,
                                        backgroundColor: badgeBg,
                                        borderColor: badgeBorder,
                                      }}
                                    >
                                      <Text
                                        style={{
                                          color: badgeColor,
                                          fontSize: tvMode ? 12 : 10,
                                          fontFamily: "Cairo_700Bold",
                                        }}
                                        numberOfLines={1}
                                      >
                                        {badgeText}
                                      </Text>
                                    </View>
                                  );
                                })()
                              )}
                            </View>
                          </Pressable>
                          </View>
                          </SmoothServerRow>
                        );
                      })}
                    </View>
                  </SmoothServerGroup>
                );
              })}
                  </>
                  )}
                  {effectiveSectionTab === "download" && downloadSlots.length > 0 && (
          <View style={[d.downloadSection, { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderRadius: 18, padding: 14, marginTop: 4 }]}>
            <View style={[d.downloadHeader, { flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", gap: 10 }]}>
              <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: 10, flex: 1 }}>
                <View style={[d.downloadHeaderIcon, { width: 38, height: 38, borderRadius: 12, backgroundColor: "rgba(255, 255, 255, 0.14)", borderColor: "rgba(255, 255, 255, 0.35)" }]}>
                  <Ionicons name="cloud-download-outline" size={20} color={colors.textPrimary} />
                </View>
                <View style={{ flex: 1, alignItems: "flex-end" }}>
                  <Text style={[d.downloadTitle, { color: "#f8fafc", fontSize: 14, fontFamily: "Cairo_800ExtraBold" }]}>سيرفرات التحميل المباشر</Text>
                  <Text style={[d.downloadSubtitle, { color: "#94a3b8", fontSize: 10, fontFamily: "Cairo_600SemiBold" }]}>
                    {isAwDubbed
                      ? "تحميل مباشر سريع للحلقة المدبلجة يعمل في الخلفية"
                      : "سيرفرات بترجمة مدمجة وسيرفرات HLS بترجمة خارجية منفصلة"}
                  </Text>
                </View>
              </View>
              <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: "rgba(255, 255, 255, 0.14)", borderWidth: 1, borderColor: "rgba(255, 255, 255, 0.3)" }}>
                <Text style={{ color: colors.textSecondary, fontSize: 10, fontFamily: "Cairo_700Bold" }}>{downloadSlots.length} سيرفر</Text>
              </View>
            </View>
            {!isAwDubbed && downloadSlots.some((slot) => EXTERNAL_SUB_DOWNLOAD_SITES.has(slot.site)) && (
              <View
                style={{
                  flexDirection: "row-reverse",
                  alignItems: "center",
                  gap: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 7,
                  borderRadius: 10,
                  marginTop: 8,
                  backgroundColor: "rgba(245, 158, 11, 0.10)",
                  borderWidth: 1,
                  borderColor: "rgba(245, 158, 11, 0.28)",
                }}
              >
                <Ionicons name="information-circle-outline" size={14} color={colors.textMuted} />
                <Text style={{ flex: 1, color: "#fde68a", fontSize: 10, fontFamily: "Cairo_600SemiBold", textAlign: "right", lineHeight: 15 }}>
                  سيرفرات «ترجمة خارجية منفصلة» تحفظ الترجمة بملف منفصل وتعمل بلا إنترنت داخل مشغّل التطبيق فقط.
                </Text>
              </View>
            )}
            {isAdmAvailableOnDevice({ platformOs: Platform.OS, tvMode }) && (
              <View style={{ flexDirection: ROW_RTL, alignItems: "center", gap: 6, marginTop: 6, marginBottom: 2 }}>
                {([
                  { label: "اسألني", value: "ask" as DownloadMethodPref },
                  { label: "داخلي", value: "internal" as DownloadMethodPref },
                  { label: "ADM", value: "adm" as DownloadMethodPref },
                  { label: "1DM", value: "1dm" as DownloadMethodPref },
                ]).map((opt) => {
                  const active = downloadMethodPref === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      onPress={() => { void updateDownloadMethodPref(opt.value); }}
                      style={{
                        flex: 1,
                        height: 32,
                        borderRadius: 9,
                        alignItems: "center",
                        justifyContent: "center",
                        borderWidth: 1,
                        borderColor: active ? colors.button : "rgba(255,255,255,0.12)",
                        backgroundColor: active ? colors.button : "rgba(255,255,255,0.04)",
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 10.5,
                          fontFamily: active ? "Cairo_800ExtraBold" : "Cairo_600SemiBold",
                          color: active ? colors.buttonText : colors.textSecondary,
                        }}
                        numberOfLines={1}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
            <View style={[d.downloadRows, { backgroundColor: "#070b12", borderRadius: 14, borderWidth: 1, borderColor: "rgba(255,255,255,0.07)", marginTop: 6 }]}>
              {downloadSlots.map((slot, idx) => {
                const stateKey = `${slot.site}:${slot.quality}`;
                const dlState = downloadStates[stateKey] || "idle";
                const dlPct = Math.round((downloadProgress[stateKey] || 0) * 100);
                const qColor = slot.quality === "1080p" ? "#D4AF37" : colors.textSecondary;
                const canTriggerDl = dlState === "idle" || dlState === "error";
                return (
                  <Pressable
                    key={stateKey}
                    onPress={() => { if (canTriggerDl) void handleDownloadSlotPress({ site: slot.site, quality: slot.quality, tag: slot.tag }); }}
                    disabled={!canTriggerDl}
                    focusable={tvMode}
                    nativeFocusOnly
                    accessibilityRole="button"
                    accessibilityLabel={`تحميل ${slot.quality} من سيرفر ${slot.tag}`}
                    style={({ pressed, focused }) => [
                      d.downloadRow,
                      {
                        minHeight: tvMode ? 60 : 54,
                        paddingHorizontal: 11,
                        paddingVertical: 9,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        borderBottomWidth: idx < downloadSlots.length - 1 ? StyleSheet.hairlineWidth : 0,
                        borderBottomColor: "rgba(255,255,255,0.08)",
                        opacity: pressed && canTriggerDl ? 0.78 : 1,
                      },
                      tvMode && tvFocusStyle(focused),
                    ]}
                  >
                    {/* Left: Action / Progress (flexShrink: 0 prevents any overlap with server info) */}
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                      {canTriggerDl && (
                        <View
                          style={[
                            d.downloadAction,
                            {
                              minWidth: tvMode ? 100 : 80,
                              height: tvMode ? 38 : 33,
                              paddingHorizontal: tvMode ? 14 : 11,
                              borderRadius: 9,
                              backgroundColor: dlState === "error" ? "rgba(239, 68, 68, 0.18)" : "#0284c7",
                              borderColor: dlState === "error" ? "rgba(239, 68, 68, 0.45)" : colors.border,
                            },
                          ]}
                        >
                          {dlFetchingSites.has(stateKey) ? <SpinRing size={15} /> : (
                            <>
                              <Ionicons
                                name={dlState === "error" ? "refresh" : "download-outline"}
                                size={14}
                                color="#ffffff"
                              />
                              <Text style={[d.downloadActionText, { color: "#ffffff", fontSize: tvMode ? 12.5 : 11 }]}>
                                {dlState === "error" ? "إعادة" : "تنزيل"}
                              </Text>
                            </>
                          )}
                        </View>
                      )}
                      {dlState === "downloading" && (
                        <View style={{ flexDirection: "row", alignItems: "center" }}>
                          <View style={{ minWidth: 84, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 9, backgroundColor: "rgba(2, 132, 199, 0.18)", borderWidth: 1, borderColor: "rgba(255, 255, 255, 0.35)", alignItems: "center" }}>
                            <Text style={{ color: colors.textPrimary, fontSize: 10.5, fontFamily: "Cairo_800ExtraBold" }} numberOfLines={1}>
                              {downloadQueuedKeys.has(stateKey) ? "بالانتظار" : `${dlPct}% · جاري`}
                            </Text>
                          </View>
                        </View>
                      )}
                      {dlState === "done" && (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 9, backgroundColor: "rgba(255, 255, 255, 0.10)", borderWidth: 1, borderColor: "rgba(52, 211, 153, 0.35)" }}>
                          <Ionicons name="checkmark-circle" size={14} color="#2E9E6B" />
                          <Text style={{ color: "#2E9E6B", fontSize: 10.5, fontFamily: "Cairo_700Bold" }} numberOfLines={1}>تم التنزيل</Text>
                        </View>
                      )}
                    </View>

                    {/* Right: Server info + Quality badge cleanly stacked (zero overlap on any screen width) */}
                    <View style={{ flex: 1, minWidth: 0, overflow: "hidden", flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
                      <View style={{ flex: 1, minWidth: 0, alignItems: "flex-end", gap: 3 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6, flexWrap: "nowrap" }}>
                          {isAdmAvailableOnDevice({ platformOs: Platform.OS, tvMode }) && (
                              <View
                                style={{
                                  paddingHorizontal: 5.5,
                                  paddingVertical: 1.5,
                                  borderRadius: 6,
                                  backgroundColor: "rgba(16,185,129,0.16)",
                                  borderWidth: 1,
                                  borderColor: "rgba(16,185,129,0.45)",
                                  flexShrink: 0,
                                }}
                              >
                                <Text
                                  style={{
                                    color: "#34D399",
                                    fontSize: 9,
                                    fontFamily: "Cairo_800ExtraBold",
                                  }}
                                  maxFontSizeMultiplier={1.1}
                                  numberOfLines={1}
                                >
                                  ADM · 1DM ✓
                                </Text>
                              </View>
                            )}
                          <View style={{ paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 6, backgroundColor: "rgba(255,255,255,0.06)", borderWidth: 1, borderColor: "rgba(255,255,255,0.14)", flexShrink: 0 }}>
                            <Text style={{ color: qColor, fontSize: 9.5, fontFamily: "Cairo_800ExtraBold" }} maxFontSizeMultiplier={1.15} numberOfLines={1}>
                              {slot.quality.replace("p", "P")}
                            </Text>
                          </View>
                          <Text style={{ color: "#f8fafc", fontSize: 12.5, fontFamily: "Cairo_700Bold", textAlign: "right", flexShrink: 1 }} numberOfLines={1}>
                            السيرفر {slot.tag}
                          </Text>
                        </View>
                        {!isAwDubbed && (() => {
                          const isExternalSub = EXTERNAL_SUB_DOWNLOAD_SITES.has(slot.site.toLowerCase());
                          const isEngDub = ENGLISH_DUB_SITES.has(slot.site.toLowerCase());
                          const isArDub = ARABIC_DUB_SITES.has(slot.site.toLowerCase());
                          const bBg = isExternalSub
                            ? "rgba(245,158,11,0.13)"
                            : isArDub
                              ? "rgba(167,139,250,0.14)"
                              : isEngDub
                                ? "rgba(56,189,248,0.14)"
                                : "rgba(16,185,129,0.13)";
                          const bBorder = isExternalSub
                            ? "rgba(245,158,11,0.34)"
                            : isArDub
                              ? "rgba(167,139,250,0.42)"
                              : isEngDub
                                ? "rgba(56,189,248,0.38)"
                                : "rgba(16,185,129,0.32)";
                          const bColor = colors.textSecondary;
                          const bText = isExternalSub
                            ? (globalSubUrl?.includes("dl.opensubtitles.org") ? "ترجمة عربية بشرية (خارجية)" : "ترجمة خارجية منفصلة")
                            : isArDub
                              ? "دبلجة عربية"
                              : isEngDub
                                ? "دبلجة إنجليزية · ترجمة منفصلة"
                                : "ترجمة عربية مدمجة";
                          return (
                            <View
                              style={{
                                paddingHorizontal: 6,
                                paddingVertical: 1.5,
                                borderRadius: 6,
                                borderWidth: 1,
                                backgroundColor: bBg,
                                borderColor: bBorder,
                                maxWidth: "100%",
                              }}
                            >
                              <Text style={{ color: bColor, fontSize: 9.5, fontFamily: "Cairo_700Bold" }} maxFontSizeMultiplier={1.15} numberOfLines={1}>
                                {bText}
                              </Text>
                            </View>
                          );
                        })()}
                      </View>
                      <View style={{ width: 30, height: 30, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255, 255, 255, 0.14)", borderWidth: 1, borderColor: "rgba(255, 255, 255, 0.32)", flexShrink: 0 }}>
                        <Text style={{ color: colors.textPrimary, fontSize: 9.5, fontFamily: "Cairo_800ExtraBold" }} numberOfLines={1}>{slot.tag}</Text>
                      </View>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
                  )}
                </>
              );
            })()}

        </ScrollView>
      </TvFocusGuideView>
      {!tvMode && (
        <DownloadMethodModal
          visible={Boolean(pendingAdmSlot)}
          serverLabel={pendingAdmSlot ? `السيرفر ${pendingAdmSlot.tag}` : undefined}
          qualityLabel={pendingAdmSlot ? pendingAdmSlot.quality.toUpperCase() : undefined}
          onClose={() => setPendingAdmSlot(null)}
          onChooseInternal={() => {
            const picked = pendingAdmSlot;
            setPendingAdmSlot(null);
            if (picked) void handleFetchAndDownload(picked.site, picked.quality, "internal");
          }}
          onChooseAdm={() => {
            const picked = pendingAdmSlot;
            setPendingAdmSlot(null);
            if (picked) void handleFetchAndDownload(picked.site, picked.quality, "adm");
          }}
          onChooseOneDm={() => {
            const picked = pendingAdmSlot;
            setPendingAdmSlot(null);
            if (picked) void handleFetchAndDownload(picked.site, picked.quality, "1dm");
          }}
        />
      )}
      {resolvingSrc && (resolvingSrc.clientExtract?.embedUrl || getPlayUrl(resolvingSrc)) ? (
        <View style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}>
          <HiddenResolverWebView
            pageUrl={resolvingSrc.clientExtract?.embedUrl || getPlayUrl(resolvingSrc)}
            refererOverride={resolvingSrc.clientExtract?.referer}
            onResolved={handleHiddenResolved}
            onFailed={handleHiddenFailed}
          />
        </View>
      ) : null}
      <PosterZoomModal
        visible={posterZoomVisible}
        uri={coverUrl || coverFallbackUri || (anime ? `https://img.anili.st/media/${anime}` : null)}
        title={displayTitle}
        subtitle={`الحلقة ${epNum}`}
        onClose={() => setPosterZoomVisible(false)}
      />
      {copyToastText ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            bottom: 32,
            alignSelf: "center",
            paddingHorizontal: 16,
            paddingVertical: 9,
            borderRadius: 14,
            backgroundColor: "rgba(15, 23, 42, 0.94)",
            borderWidth: 1,
            borderColor: "rgba(255, 255, 255, 0.55)",
            flexDirection: ROW_RTL,
            alignItems: "center",
            gap: 8,
            zIndex: 50,
          }}
        >
          <Ionicons name="checkmark-circle" size={16} color={colors.accent} />
          <Text style={{ fontFamily: "Cairo_700Bold", fontSize: 12.5, color: "#F8FAFC" }}>
            {copyToastText}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/* ═══════════════ STYLES ═══════════════ */
function createWatchStyles(colors: ThemePalette) {
  return StyleSheet.create({
  tvFocusGuide: { flex: 1 },
  /* Loading */
  ldBackBtn:    { position: "absolute", right: 16, width: 36, height: 36, borderRadius: 18, backgroundColor: colors.surfaceElevated, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.border, zIndex: 10 },
  ldContent:    { flex: 1, alignItems: "center", justifyContent: "center", gap: 20, paddingHorizontal: 24 },
  ldPrayer:     { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "center" },
  ldPosterWrap: { position: "relative", alignItems: "center", justifyContent: "center", width: 176, height: 264, overflow: "visible" },
  ldPoster:     { width: 176, height: 264, borderRadius: 20, borderWidth: 1, borderColor: colors.border },
  ldEpBadge:    { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 14, paddingVertical: 5, borderRadius: 20, backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder },
  ldEpText:     { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.accent },

  /* Player chrome */
  playerBackBtn: { width: 36, height: 36, borderRadius: 14, backgroundColor: "rgba(0,0,0,0.5)", alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(255,255,255,0.15)" },
  playerTitle:   { fontSize: 13, fontFamily: "Cairo_700Bold", color: "#fff" },
  embedTopRow:   { position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", alignItems: "center", paddingHorizontal: 14, paddingBottom: 10, backgroundColor: "rgba(0,0,0,0.7)", gap: 10, zIndex: 10 },

  /* Picker header */
  header:        { flexDirection: ROW_RTL, alignItems: "center", paddingHorizontal: 12, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 8 },
  tvHeader:     { paddingHorizontal: 28, paddingBottom: 10, gap: 8 },
  headerLeft:    { flexDirection: ROW_RTL, alignItems: "center", gap: 5 },
  headerCenter:  { flex: 1, alignItems: "flex-end" },
  headerBack:    { width: 36, height: 36, borderRadius: 12, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  headerTitle:   { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "center" },
  headerSub:     { fontSize: 10, color: colors.textMuted, fontFamily: "Cairo_400Regular", textAlign: "center" },
  tvHeaderTitle: { fontSize: 19, lineHeight: 27 },
  tvHeaderSub: { fontSize: 13, lineHeight: 20 },
  headerRefreshBtn: { width: 32, height: 32, borderRadius: 10, backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder, alignItems: "center", justifyContent: "center" },
  tvHeaderActionBtn: { width: 42, height: 42, borderRadius: 12 },
  epNavBtn:      { flexDirection: ROW_RTL, alignItems: "center", gap: 2, height: 32, borderRadius: 10, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 8, justifyContent: "center" },
  tvEpNavBtn:    { minWidth: 96, height: 44, borderRadius: 12, paddingHorizontal: 12, gap: 5 },
  epNavText:     { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
  tvEpNavText:   { fontSize: 13, lineHeight: 20 },

  /* Info card */
  infoCard:      { flexDirection: ROW_RTL, alignItems: "center", gap: 11, backgroundColor: colors.card, borderRadius: 15, borderWidth: 1, borderColor: colors.border, padding: 10 },
  tvInfoCard:    { padding: 10, paddingHorizontal: 16, gap: 12, borderRadius: 14 },
  infoPosterWrap:{ width: 56, height: 80, position: "relative", alignItems: "center", justifyContent: "center" },
  tvInfoPosterWrap: { width: 56, height: 80 },
  infoPosterGlow:{ position: "absolute", width: 62, height: 86, borderRadius: 14, backgroundColor: colors.accentSurface },
  tvInfoPosterGlow: { width: 54, height: 76, borderRadius: 10 },
  infoPoster:    { width: 56, height: 80, borderRadius: 10, borderWidth: 1, borderColor: colors.accentBorder },
  tvInfoPoster: { width: 56, height: 80, borderRadius: 10, borderWidth: 1 },
  infoMeta:      { flex: 1, gap: 4, paddingTop: 0 },
  infoTitle:     { fontSize: 14, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "right", lineHeight: 20 },
  tvInfoTitle: { fontSize: 16, lineHeight: 22 },
  infoEpRow:     { flexDirection: ROW_RTL, gap: 6, flexWrap: "wrap" },
  infoEpBadge:   { flexDirection: ROW_RTL, alignItems: "center", gap: 4, backgroundColor: colors.accentSurface, borderRadius: 8, borderWidth: 1, borderColor: colors.accentBorder, paddingHorizontal: 8, paddingVertical: 3 },
  tvInfoEpBadge: { gap: 6, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7 },
  infoEpText:    { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.accent },
  tvInfoEpText: { fontSize: 14, lineHeight: 21 },
  availabilityState: { alignItems: "center", justifyContent: "center", gap: 10, paddingVertical: 22 },
  availabilityGifWrap: { width: "100%", maxWidth: 330, height: 184, borderRadius: 22, overflow: "hidden", backgroundColor: colors.card, marginBottom: 2, alignItems: "center", justifyContent: "center" },
  availabilityGif: { width: "100%", height: "100%", backgroundColor: "transparent" },
  serverScanAnimation: { width: 110, height: 110, borderRadius: 55, alignItems: "center", justifyContent: "center", backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder },
  serverScanDots: { flexDirection: "row", gap: 7, marginTop: 8 },
  serverScanDot: { width: 7, height: 7, borderRadius: 4 },
  scanExitBtn: { alignSelf: "flex-end", flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 12, backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border, marginBottom: 12 },
  scanExitText: { color: colors.textSecondary, fontFamily: "Cairo_700Bold", fontSize: 11 },
  tvScanExitBtn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 11, gap: 6 },
  tvScanExitText: { fontSize: 13 },
  availabilityHeadline: { fontSize: 15, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "center", lineHeight: 24 },
  tvAvailabilityHeadline: { fontSize: 17, lineHeight: 26 },
  availabilityText: { fontSize: 12, fontFamily: "Cairo_400Regular", color: colors.textSecondary, textAlign: "center" },
  tvAvailabilityText: { fontSize: 14, lineHeight: 22 },
  availabilityPartialState: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 8 },
  availabilityPartialText: { fontSize: 11, fontFamily: "Cairo_400Regular", color: colors.textSecondary },
  availabilityEmpty: { alignItems: "center", justifyContent: "center", gap: 10, paddingVertical: 42, paddingHorizontal: 18 },
  availabilityEmptyTitle: { fontSize: 14, fontFamily: "Cairo_700Bold", color: colors.textPrimary, textAlign: "center" },
  availabilityEmptyText: { fontSize: 11, fontFamily: "Cairo_400Regular", color: colors.textMuted, textAlign: "center" },

  /* Scroll */
  scrollContent: { paddingHorizontal: 12, paddingTop: 10, paddingBottom: 90, gap: 8 },
  tvScrollContent: { paddingHorizontal: 22, paddingTop: 8, paddingBottom: 80, gap: 8 },

  /* Tier sections */
  tierSection:   { gap: 6 },
  tierHeader:    { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2 },
  tierDot:       { width: 6, height: 6, borderRadius: 3 },
  tierTitle:     { flex: 1, fontSize: 11, fontFamily: "Cairo_700Bold" },
  tierCount:     { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 7, borderWidth: 1 },
  tierCountText: { fontSize: 9, fontFamily: "Cairo_700Bold" },

  /* Source section */
  srcSection:    { borderRadius: 16, overflow: "hidden", backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },

  /* Source row: "Server N · KW" */
  srcRow:        { flexDirection: "row", alignItems: "center", paddingHorizontal: 14, paddingVertical: 8, gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  srcIcon:       { width: 28, height: 28, borderRadius: 8, alignItems: "center", justifyContent: "center", borderWidth: 1 },
  srcNum:        { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "right", direction: "rtl" } as any,
  srcTagInline:  { fontFamily: "Cairo_800ExtraBold", letterSpacing: 0.5 },
  srcSubBadge:   { backgroundColor: "rgba(34,197,94,0.12)", borderRadius: 5, paddingHorizontal: 5, paddingVertical: 1, borderWidth: 1, borderColor: "rgba(34,197,94,0.25)" },
  srcSubText:    { fontSize: 8, fontFamily: "Cairo_700Bold", color: "rgba(134,239,172,0.85)" },
  srcHlsBadge:   { backgroundColor: "rgba(99,102,241,0.12)", borderRadius: 5, paddingHorizontal: 5, paddingVertical: 1, borderWidth: 1, borderColor: "rgba(99,102,241,0.25)" },
  srcHlsText:    { fontSize: 8, fontFamily: "Cairo_700Bold", color: "rgba(165,180,252,0.85)" },
  srcRight:      { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
  srcQBadge:     { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 7, borderWidth: 1 },
  srcQText:      { fontSize: 8, fontFamily: "Cairo_800ExtraBold" },
  srcPlayBtn:    { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 10, backgroundColor: "rgba(16,185,129,0.88)", borderWidth: 1, borderColor: "rgba(52,211,153,0.35)" },
  srcPlayText:   { fontSize: 10, fontFamily: "Cairo_800ExtraBold", color: "#fff" },

  /* Site selector */
  siteSelectorCard:   { backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, overflow: "hidden" },
  siteSelectorHeader: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  siteSelectorTitle:  { fontSize: 12, fontFamily: "Cairo_700Bold", color: colors.accent },
  /* قائمة عمودية بدل شبكة */
  siteList:           { flexDirection: "column" },
  siteRow:            { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 13 },
  siteRowBorder:      { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  siteRowDot:         { width: 18, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  siteRowDotInner:    { width: 9, height: 9, borderRadius: 5 },
  siteRowName:        { flex: 1, fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "right", direction: "rtl" } as any,
  siteRowTag:         { fontFamily: "Cairo_800ExtraBold", letterSpacing: 0.5 },
  siteRowPlayBtn:     { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 10, backgroundColor: "rgba(16,185,129,0.88)", borderWidth: 1, borderColor: "rgba(52,211,153,0.35)", flexShrink: 0 },
  siteRowPlayText:    { fontSize: 11, fontFamily: "Cairo_800ExtraBold", color: "#fff" },
  siteRowSelectBtn:   { paddingHorizontal: 11, paddingVertical: 6, borderRadius: 10, backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder, flexShrink: 0 },
  siteRowRetryBtn:    { backgroundColor: colors.destructiveSurface, borderColor: colors.destructiveBorder },
  siteRowSelectText:  { fontSize: 11, fontFamily: "Cairo_800ExtraBold", color: colors.accent },
  loadAllBtn:         { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  loadAllText:        { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.accent },

  /* Empty state */
  empty:         { alignItems: "center", justifyContent: "center", gap: 14, paddingVertical: 50 },
  emptyIcon:     { width: 72, height: 72, borderRadius: 36, backgroundColor: colors.destructiveSurface, borderWidth: 1, borderColor: colors.destructiveBorder, alignItems: "center", justifyContent: "center" },
  emptyTitle:    { fontSize: 15, fontFamily: "Cairo_700Bold", color: colors.textSecondary },
  emptySub:      { fontSize: 12, color: colors.textMuted, fontFamily: "Cairo_400Regular", textAlign: "center", lineHeight: 20, paddingHorizontal: 24 },
  retryBtn:      { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.accentSurface, borderRadius: 14, borderWidth: 1, borderColor: colors.accentBorder, paddingHorizontal: 20, paddingVertical: 11 },
  retryBtnText:  { fontSize: 13, fontFamily: "Cairo_700Bold", color: colors.accent },
  retryBigBtn:   { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: colors.accentSurface, borderRadius: 14, borderWidth: 1, borderColor: colors.accentBorder, paddingHorizontal: 20, paddingVertical: 13 },
  retryBigText:  { fontSize: 13, fontFamily: "Cairo_700Bold", color: colors.accent },
  webAppBtn:     { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: colors.accentSurface, borderRadius: 16, borderWidth: 1, borderColor: colors.accentBorder, paddingHorizontal: 14, paddingVertical: 13, marginTop: 4 },
  webAppIcon:    { width: 40, height: 40, borderRadius: 12, backgroundColor: colors.accentSurface, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.accentBorder },
  webAppTitle:   { fontSize: 13, fontFamily: "Cairo_700Bold", color: colors.accent, textAlign: "right" },
  webAppSub:     { fontSize: 10, fontFamily: "Cairo_400Regular", color: colors.textSecondary, textAlign: "right" },

  /* ── Web-style quality pill header ── */
  qPill:         { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 },
  qPillText:     { fontSize: 12, fontFamily: "Cairo_800ExtraBold", letterSpacing: 0.5 },
  tvQPill:       { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 11 },
  tvQPillText:   { fontSize: 15, lineHeight: 22 },
  qPillDot:      { width: 6, height: 6, borderRadius: 3 },

  /* ── Web-style server row ── */
  webRow:         { flexDirection: "row", alignItems: "center", paddingHorizontal: 10, paddingVertical: 11, gap: 7 },
  tvWebRow:       { minHeight: 82, paddingHorizontal: 16, paddingVertical: 14, gap: 12, borderRadius: 14 },
  tvWebRowTag:    { fontSize: 16, lineHeight: 24 },
  tvWebRowDot:    { width: 12, height: 12, borderRadius: 6 },
  tvSiteRowPlayBtn: { minWidth: 116, minHeight: 46, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 12 },
  webRowBorder:   { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  webRowPlayIcon: { alignItems: "center", justifyContent: "center", flexShrink: 0 },
  webRowActions: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
  webRowName:     { flex: 1, minWidth: 0, fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.textPrimary, textAlign: "right" } as any,
  webRowTag:      { flex: 1, minWidth: 0, flexShrink: 1, fontFamily: "Cairo_800ExtraBold", letterSpacing: 0.2, fontSize: 10, lineHeight: 16, color: colors.textPrimary },
  webRowRight:    { flexDirection: "row", alignItems: "center", gap: 7, flexShrink: 0 },
  webRowDot:      { width: 8, height: 8, borderRadius: 4 },
  lockBtn:        { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 9, backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder },
  lockBtnText:    { fontSize: 10, fontFamily: "Cairo_700Bold", color: colors.accent },
  tvLockBtn:      { minWidth: 112, minHeight: 46, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 12, gap: 6 },
  tvPickBtn:      { minWidth: 112, minHeight: 46, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 12 },
  tvPlayBtn:      { minWidth: 132, minHeight: 46, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 12, gap: 6 },
  tvActionText:   { fontSize: 15, lineHeight: 23 },

  /* ── Separate download servers ── */
  downloadSection:    { marginTop: 18, gap: 9, padding: 12, borderRadius: 18, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  downloadHeader:     { flexDirection: "row", alignItems: "center", gap: 9 },
  downloadHeaderIcon: { width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder },
  downloadTitle:      { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: colors.accent, textAlign: "right" },
  downloadSubtitle:   { marginTop: 2, fontSize: 9, fontFamily: "Cairo_400Regular", color: colors.textMuted, textAlign: "right" },
  downloadHint:       { fontSize: 10, lineHeight: 17, fontFamily: "Cairo_400Regular", color: colors.textSecondary, textAlign: "right" },
  downloadRows:       { borderRadius: 13, overflow: "hidden", backgroundColor: colors.surface },
  downloadRow:        { minHeight: 52, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  downloadRowInfo:    { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 },
  downloadTag:        { width: 27, height: 27, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder },
  downloadTagText:    { fontSize: 9, fontFamily: "Cairo_800ExtraBold", color: colors.accent },
  downloadRowLabel:   { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.textPrimary },
  downloadQuality:    { fontSize: 9, fontFamily: "Cairo_400Regular", color: colors.textMuted },
  downloadAction:     { minWidth: 78, height: 36, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, borderRadius: 10, backgroundColor: colors.primary, borderWidth: 1, borderColor: colors.accentBorder },
  downloadActionText: { fontSize: 10, fontFamily: "Cairo_800ExtraBold", color: colors.primaryForeground },

  /* ── أزرار الاختيار/التشغيل ── */
  pickBtn:        { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 9, backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder },
  pickBtnText:    { fontSize: 11, fontFamily: "Cairo_700Bold", color: colors.accent },
  playBtnGreen:   { flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 9, backgroundColor: "rgba(16,185,129,0.88)", borderWidth: 1, borderColor: "rgba(52,211,153,0.35)" },
  playBtnGreenText: { fontSize: 11, fontFamily: "Cairo_800ExtraBold", color: "#fff" },

  /* ── Download button ── */
  dlIconBtn:     { width: 40, height: 40, borderRadius: 12, backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder, alignItems: "center", justifyContent: "center" },
  dlPctBadge:    { minWidth: 40, height: 40, paddingHorizontal: 8, borderRadius: 12, backgroundColor: colors.accentSurface, borderWidth: 1, borderColor: colors.accentBorder, alignItems: "center", justifyContent: "center" },
  dlPctText:     { fontSize: 11, fontFamily: "Cairo_800ExtraBold", color: colors.accent },
  });
}
