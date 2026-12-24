import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  View, Text, Image, ScrollView, StyleSheet,
  Platform, Dimensions, Animated, Easing, ActivityIndicator, Alert, I18nManager,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { HiddenResolverWebView, ResolvedStream } from "@/components/HiddenResolverWebView";
import { RiftPlayer, PlayerSource } from "@/components/RiftPlayer";
import AnimHlsPlayer, { AnimHlsSource } from "@/components/AnimHlsPlayer";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getBaseUrl } from "@/utils/api";
import { tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { secureFetch, secureStreamFetch } from "@/utils/secureApi";
import { startMobileWatchAnalytics } from "@/utils/analytics";
import { ensureWatchAccess } from "@/utils/adPolicy";
import { RewardedAdPrompt } from "@/components/RewardedAdPrompt";
import { useWatchPlayerOrientation } from "@/utils/watchOrientation";
import { ServerHealthGate, probeServerHealth } from "@/utils/serverHealth";
import { getActiveDownloadsSnapshot, getDownloads, startGlobalDownload, subscribeActiveDownloads } from "@/utils/downloadManager";
import { isNovaVipDownloadSource } from "@/utils/downloadRoutingLogic.mjs";
import { getAuthToken, getDownloadToken } from "@/utils/secureApi";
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

const { width: W, height: H } = Dimensions.get("window");

/* ── Types ── */
type Quality = "2160p 4K" | "1080p FHD" | "720p HD" | "360p SD";
type Screen = "loading" | "picker" | "native" | "external" | "embed" | "resolving" | "webplayer";

interface AnimSrc {
  url?: string;
  directUrl?: string;
  proxyUrl?: string;
  label?: string;
  subtitleUrl?: string;
  status?: string;
  tier?: string;
  quality?: string;
  isEmbed?: boolean;
  site?: string;
  directType?: string;  // "hls" | "mp4" — used to filter on web
  /** Referer/Origin headers مطلوبة للـ CDN — مُعادة من الخادم مباشرةً */
  headers?: Record<string, string>;
  verified?: boolean;
  verifiedMs?: number;
  healthScore?: number;
}

/* ── مواقع محمية بـ Cloudflare يفشل الخادم (VPS) باستخراج فيديوها ثابتاً —
   نحاول أولاً حلّها عبر WebView مخفي (JS ينفَّذ فعلياً + IP الجهاز) قبل عرض
   بطاقة "يحتاج تطبيق أصلي" ── */
const WEBVIEW_RESOLVE_SITES = new Set(["faselhd_db", "mycima", "anime3rb", "starcima_ar"]);
function needsHiddenResolve(s: AnimSrc): boolean {
  return !!s.isEmbed && !!s.site && WEBVIEW_RESOLVE_SITES.has(s.site) && Platform.OS !== "web";
}

const QUALITY_STYLE: Record<Quality, { dot: string; badge: string; border: string; text: string; label: string }> = {
  "2160p 4K":  { dot: "#f472b6", badge: "rgba(244,114,182,0.10)", border: "rgba(244,114,182,0.28)", text: "rgba(249,168,212,0.95)", label: "جودة فائقة · 4K 2160" },
  "1080p FHD": { dot: "#fbbf24", badge: "rgba(251,191,36,0.10)", border: "rgba(251,191,36,0.26)", text: "rgba(253,224,71,0.95)", label: "جودة عالية جداً · FHD 1080" },
  "720p HD":   { dot: "#34d399", badge: "rgba(52,211,153,0.09)", border: "rgba(52,211,153,0.24)", text: "rgba(110,231,183,0.92)", label: "جودة عالية · HD 720" },
  "360p SD":   { dot: "#94a3b8", badge: "rgba(148,163,184,0.07)", border: "rgba(148,163,184,0.16)", text: "rgba(148,163,184,0.70)", label: "جودة متوسطة · SD 360" },
};
const Q_SHORT: Record<Quality, string> = { "2160p 4K": "4K", "1080p FHD": "FHD", "720p HD": "HD", "360p SD": "SD" };
const TIER_RANK: Record<Quality, number> = { "2160p 4K": 4, "1080p FHD": 3, "720p HD": 2, "360p SD": 1 };

/** استخراج Referer/Origin من رابط proxy (ref= param) — fallback إذا لم تُرسَل headers من الخادم */
/**
 * يفكّ رابط VPS proxy ويعيد الرابط الخام + headers مباشرةً.
 * ExoPlayer (AndroidX Media3) يجلب بـ IP الجهاز (سكني) → CDN يسمح بدل حجب datacenter VPS.
 * الصيغة: /api/animation/hls-proxy?url=ENCODED_RAW&ref=ENCODED_REFERER
 */
function unwrapProxyUrl(
  url: string,
  base: string,
  existingHeaders?: Record<string, string>,
): { rawUrl: string; headers?: Record<string, string> } {
  if (!url) return { rawUrl: url };
  const full = url.startsWith("/") ? base + url : url;

  const isProxy =
    full.includes("/api/anime/hls-proxy") ||
    full.includes("/api/anime/video-proxy") ||
    full.includes("/api/animation/hls-proxy") ||
    full.includes("/api/animation/video-proxy");

  if (!isProxy) {
    if (existingHeaders) return { rawUrl: full, headers: existingHeaders };
    try {
      const u = new URL(full);
      const ref = u.searchParams.get("ref");
      if (ref) {
        let origin = "";
        try { origin = new URL(ref).origin; } catch {}
        return { rawUrl: full, headers: origin ? { Referer: ref, Origin: origin } : { Referer: ref } };
      }
    } catch {}
    return { rawUrl: full };
  }

  try {
    const u = new URL(full);
    const rawEncoded = u.searchParams.get("url");
    const refEncoded = u.searchParams.get("ref");
    if (!rawEncoded) return { rawUrl: full };
    const rawUrl = decodeURIComponent(rawEncoded);
    const headers: Record<string, string> = { ...(existingHeaders || {}) };
    if (refEncoded && !headers.Referer) {
      const ref = decodeURIComponent(refEncoded);
      headers.Referer = ref;
      try { const o = new URL(ref).origin; if (o) headers.Origin = o; } catch {}
    }
    return { rawUrl, headers: Object.keys(headers).length > 0 ? headers : undefined };
  } catch {
    return { rawUrl: full, headers: existingHeaders };
  }
}

/**
 * يضمن أن رابط الفيديو يمرّ عبر VPS proxy لضمان التوافق مع ExoPlayer/AVPlayer.
 * CDN كثيرة تحجب طلبات الأجهزة المحمولة الـ datacenter بدون Referer صحيح.
 */
function ensureVpsProxy(url: string, headers: Record<string, string> | undefined, base: string): string {
  if (!url) return url;
  // بالفعل proxy عبر VPS
  if (url.includes("/api/anime/") || url.includes("/api/animation/")) return url;
  // روابط embed (mega) — لا نلفّها
  if (url.includes("mega.nz") || url.includes("mega.co.nz")) return url;
  // LookMovie CDN — يعمل مباشرة من IP سكني مع Referer؛ يحجب VPS/datacenter
  if (url.includes("lookmovie.")) return url;
  const ref = headers?.Referer || "";
  const isHls = /\.(m3u8)(\?|$)|\/hls\/|\/playlist\//i.test(url);
  if (isHls) {
    return ref
      ? `${base}/api/anime/hls-proxy?url=${encodeURIComponent(url)}&ref=${encodeURIComponent(ref)}`
      : `${base}/api/anime/hls-proxy?url=${encodeURIComponent(url)}`;
  }
  if (ref) {
    return `${base}/api/anime/video-proxy?url=${encodeURIComponent(url)}&ref=${encodeURIComponent(ref)}`;
  }
  return url;
}

function resolveUrl(url: string | undefined, base: string): string {
  if (!url) return "";
  return url.startsWith("/") ? base + url : url;
}

function isValidAnimUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.startsWith("/") ? "https://nova.local" + url : url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function decodedSrcUrlText(src: AnimSrc): string {
  const raw = (src.directUrl || src.url || src.proxyUrl || "").toLowerCase();
  try { return decodeURIComponent(raw); } catch { return raw; }
}

/** MKV container (incl. Dahmer bulk URLs hiding .mkv in an encoded param).
 *  MKV must play in the native RiftPlayer/ExoPlayer — the WebView HLS player
 *  treats it as an HLS manifest and hangs. */
function isMkvSrc(src: AnimSrc): boolean {
  return (src.directType || "").toLowerCase() === "mkv"
    || /\.mkv(?:[?#&]|$)/.test(decodedSrcUrlText(src));
}

/** Stable identity of one server card: site + quality + label + url. A resolve
 *  result is applied only to the exact card it was requested for — never
 *  copied over every card of the same site/quality. */
function srcIdentity(src: AnimSrc): string {
  return [src.site || "", getSrcQuality(src), src.label || "",
    src.proxyUrl || src.directUrl || src.url || ""].join("|");
}

function getSrcQuality(src: AnimSrc): Quality {
  const tierStr = (src.tier || "").toLowerCase();
  const lbl = (src.label || "").toLowerCase();
  const url = (src.proxyUrl || src.directUrl || src.url || "").toLowerCase();
  const explicit = `${tierStr} ${(src.quality || "").toLowerCase()} ${lbl} ${decodedSrcUrlText(src)}`;

  // 2160/4K is its own tier, checked before 1080/720 ("uhd"/"fhd" contain "hd").
  if (/(?:^|[^0-9])2160(?:p|[^0-9]|$)|\b4k\b|\buhd\b/.test(explicit)) return "2160p 4K";
  if (tierStr.includes("1080") || tierStr.includes("fhd")) return "1080p FHD";
  if (tierStr.includes("720") || tierStr.includes("hd")) return "720p HD";
  if (tierStr.includes("360") || tierStr.includes("sd")) return "360p SD";

  if (lbl.includes("1080") || lbl.includes("fhd")) return "1080p FHD";
  if (lbl.startsWith("vyla") || lbl.startsWith("starcima") || lbl.startsWith("videasy") ||
      lbl.startsWith("vidlink") || lbl.startsWith("aflaam") || lbl.startsWith("arabseed") ||
      lbl.startsWith("seepanel") || lbl.startsWith("lordflix") || lbl.startsWith("topcinem") ||
      lbl.startsWith("stardima") || lbl.startsWith("nflixmovies") || lbl.startsWith("vidbolt")) return "1080p FHD";

  if (url.includes("hls-proxy")) return "720p HD";
  if (url.includes(".mp4") || url.includes(".mkv") || url.includes("video-proxy")) return "720p HD";
  return "360p SD";
}

function isDirectPlayable(src: AnimSrc): boolean {
  if (src.isEmbed) return false;
  const url = (src.proxyUrl || src.directUrl || src.url || "").toLowerCase();
  if (!isValidAnimUrl(src.proxyUrl || src.directUrl || src.url)) return false;
  if (url.includes("mega.nz") || url.includes("mega.co.nz")) return false;
  return true;
}

function isEmbedSrc(src: AnimSrc): boolean {
  if (!src.isEmbed) return false;
  const url = (src.proxyUrl || src.directUrl || src.url || "").toLowerCase();
  return !!url && isValidAnimUrl(src.proxyUrl || src.directUrl || src.url);
}

function getPlayUrl(src: AnimSrc): string {
  return src.proxyUrl || src.directUrl || src.url || "";
}

/** Direct phone-downloadable URL for an animation source, or "" when the
 *  only form is an opaque VPS proxy/embed (never route video via VPS). */
function getDirectDownloadUrl(src: AnimSrc, base: string): string {
  for (const candidate of [src.directUrl, src.url, src.proxyUrl]) {
    if (!candidate) continue;
    const resolved = resolveUrl(candidate, base);
    const { rawUrl } = unwrapProxyUrl(resolved, base, src.headers);
    if (!/^https?:\/\//i.test(rawUrl)) continue;
    if (rawUrl.includes("/api/")) continue;
    if (/mega\.(nz|co\.nz)/i.test(rawUrl)) continue;
    if (/\.(html?|php)(?:[?#]|$)/i.test(rawUrl)) continue;
    return rawUrl;
  }
  return "";
}

function getLabelShort(label: string): string {
  return label?.split(" ")[0] || "مصدر";
}

/* ── لا شيء هنا — EZV Player أصبح مشغّلاً داخلياً (WebVideoPlayer) ── */

/* ── Poster image with error fallback ── */
function AnimPosterImg({ uri, type }: { uri: string; type: string }) {
  const [err, setErr] = useState(false);
  if (err) {
    return (
      <View style={[w2.loadPosterImg, { backgroundColor: "rgba(18,10,40,0.95)", alignItems: "center", justifyContent: "center" }]}>
        <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: "rgba(139,92,246,0.18)", alignItems: "center", justifyContent: "center" }}>
          <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: "rgba(139,92,246,0.40)" }} />
        </View>
      </View>
    );
  }
  return (
    <Image source={{ uri }} style={w2.loadPosterImg} resizeMode="contain" onError={() => setErr(true)} />
  );
}
const w2 = StyleSheet.create({
  loadPosterImg: { width: 176, height: 264, borderRadius: 20, borderWidth: 1, borderColor: "rgba(255,255,255,0.09)", shadowColor: "#000", shadowOpacity: 0.90, shadowRadius: 36, shadowOffset: { width: 0, height: 16 }, elevation: 20 },
});

/* ── Spinning loader ── */
function SpinRing() {
  const rot = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    /* ⚠️ احفظ مرجع الـ loop لإيقافه عند unmount — منع memory leak */
    const anim = Animated.loop(
      Animated.timing(rot, { toValue: 1, duration: 900, easing: Easing.linear, useNativeDriver: true })
    );
    anim.start();
    return () => anim.stop();
  }, []);
  const rotate = rot.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return (
    <View style={{ width: 36, height: 36 }}>
      <View style={[StyleSheet.absoluteFill, { borderRadius: 18, borderWidth: 2, borderColor: "rgba(139,92,246,0.15)" }]} />
      <Animated.View style={[StyleSheet.absoluteFill, { borderRadius: 18, borderWidth: 2, borderColor: "transparent", borderTopColor: "#8B5CF6", borderRightColor: "rgba(139,92,246,0.4)", transform: [{ rotate }] }]} />
    </View>
  );
}

/* ── 2-letter tag from animation source label (mirrors web AnimationWatch) ── */
function getAnimTag(label: string): string {
  const l = label.toLowerCase();
  // ─── المصادر الرئيسية ───
  if (l.startsWith("vyla"))           return "VY";
  if (l.startsWith("videasy"))        return "VE";
  if (l.startsWith("vidlink"))        return "VL";
  if (l.startsWith("vidfast"))        return "VF";
  if (l.startsWith("vidcore"))        return "VC";
  if (l.startsWith("lordflix"))       return "LF";
  if (l.startsWith("starcima"))       return "SC";
  if (l.startsWith("stardima"))       return "SD";
  if (l.startsWith("dulo"))           return "DL";  // Dulo.tv
  // ─── مصادر عربية ───
  if (l.startsWith("mycima") || l.startsWith("ماي سيما") || l.startsWith("maycima")) return "MC";
  if (l.includes("أنمي فاي") || l.startsWith("animeif")) return "AF";
  if (l.includes("ميغا") || l.startsWith("mega"))        return "MG";
  if (l.startsWith("aflaam"))         return "AL";
  if (l.startsWith("arabseed"))       return "AS";
  if (l.startsWith("ezvidapi"))       return "EZ";
  if (l.startsWith("topcinema"))      return "TC";
  if (l.startsWith("moviz"))          return "MV";
  if (l.startsWith("faselhd"))        return "FH";  // FaselHD
  if (l.startsWith("seepan"))         return "SP";
  if (l.startsWith("animewitcher"))   return "AW";
  if (l.startsWith("toonstream"))     return "TS";
  if (l.startsWith("anikoto"))        return "AK";
  if (l.startsWith("anineko"))        return "AN";
  if (l.startsWith("kawaii"))         return "KW";
  if (l.startsWith("animephoenix") || l.startsWith("phoenix")) return "PH";
  if (l.startsWith("animehub"))       return "AH";
  if (l.startsWith("streamrip"))      return "SR";
  if (l.startsWith("cinepro"))        return "CP";
  // ─── مصادر إنجليزية / دولية ───
  if (l.startsWith("nflix"))          return "NF";
  if (l.startsWith("vidbolt"))        return "VB";
  if (l.startsWith("icefy"))          return "IF";
  if (l.startsWith("nebula"))         return "NB";
  if (l.startsWith("superembed"))     return "SE";
  if (l.startsWith("cinesrc"))        return "CS";
  if (l.startsWith("moviebox"))       return "MB";
  if (l.startsWith("vidsrc"))         return "VS";
  if (l.startsWith("vixsrc"))         return "VX";
  if (l.startsWith("hexa"))           return "HX";
  if (l.startsWith("mxplayer") || l.startsWith("mx player")) return "MX";
  if (l.startsWith("aether"))         return "AE";
  if (l.startsWith("egydeadnet") || l.startsWith("egydead")) return "EG";
  if (l.startsWith("animetime"))      return "AT";
  if (l.startsWith("vaplayer"))       return "VP";
  if (l.startsWith("multimovies"))    return "MM";
  if (l.startsWith("4khdh") || l.startsWith("fourkhd")) return "4K";
  if (l.startsWith("akwam"))          return "AK";
  if (l.startsWith("egybest"))        return "EB";
  // ─── fallback: أول حرفان من label ───
  const word = label.replace(/[^a-zA-Z\u0621-\u064a]/g, "").slice(0, 2).toUpperCase();
  return word || "??";
}

/* ── Source row ── */
function SrcRow({ src, idx, onPlay, onDownload, dlState, dlProgress }: {
  src: AnimSrc; idx: number; onPlay: (s: AnimSrc) => void;
  onDownload?: (s: AnimSrc, idx: number) => void;
  dlState?: "idle" | "downloading" | "done" | "error"; dlProgress?: number;
}) {
  const q = getSrcQuality(src);
  const qs = QUALITY_STYLE[q];
  const { tv: tvMode } = useTvMetrics();
  const { addToHistory } = useApp();
  const label = src.label || `مصدر ${idx + 1}`;
  const isEmbed = isEmbedSrc(src);
  const tag = getAnimTag(label);
  const hasSub = !!src.subtitleUrl;

  return (
    <Pressable onPress={() => onPlay(src)} focusable={tvMode}
      style={({ focused }) => [w.srcRow, tvMode && w.tvSrcRow, tvMode && tvFocusStyle(focused)]}
      accessibilityRole="button"
      accessibilityLabel={`تشغيل سيرفر ${idx + 1} بجودة ${Q_SHORT[q]}`}>
      <View style={[w.srcIcon, tvMode && w.tvSrcIcon, { backgroundColor: qs.badge, borderColor: qs.border }]}>
        <Ionicons name={isEmbed ? "tv" : "play-circle"} size={tvMode ? 24 : 14} color={qs.text} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Text style={[w.srcNum, tvMode && w.tvSrcNum]}>سيرفر {idx + 1}</Text>
          <View style={[w.srcTag, tvMode && w.tvSrcTag]}><Text style={[w.srcTagText, tvMode && w.tvSrcTagText]}>{tag}</Text></View>
          {hasSub && <View style={[w.srcSubBadge, tvMode && w.tvSrcSubBadge]}><Text style={[w.srcSubText, tvMode && w.tvSrcSubText]}>ترجمة</Text></View>}
        </View>
      </View>
      <View style={w.srcRight}>
        <View style={[w.srcQBadge, tvMode && w.tvSrcQBadge, { backgroundColor: qs.badge, borderColor: qs.border }]}>
          <Text style={[w.srcQText, tvMode && w.tvSrcQText, { color: qs.text }]}>{Q_SHORT[q]}</Text>
        </View>
        {onDownload && !isEmbed && !isNovaVipDownloadSource(src) ? (
          <Pressable
            onPress={() => onDownload(src, idx)}
            focusable={tvMode}
            accessibilityRole="button"
            accessibilityLabel={`تنزيل سيرفر ${idx + 1}`}
            style={[w.srcDlBtn, tvMode && w.tvSrcDlBtn]}>
            <Ionicons
              name={dlState === "done" ? "checkmark" : dlState === "error" ? "alert-circle-outline" : "download-outline"}
              size={tvMode ? 18 : 12} color="#22d3ee" />
            <Text style={[w.srcDlText, tvMode && w.tvSrcDlText]}>
              {dlState === "done" ? "تم" : dlState === "downloading" ? `${Math.round((dlProgress || 0) * 100)}%` : dlState === "error" ? "إعادة" : "تنزيل"}
            </Text>
          </Pressable>
        ) : null}
        <View style={[w.srcPlayBtn, tvMode && w.tvSrcPlayBtn]}>
          <Ionicons name="play" size={tvMode ? 18 : 10} color="#fff" />
          <Text style={[w.srcPlayText, tvMode && w.tvSrcPlayText]}>تشغيل</Text>
        </View>
      </View>
    </Pressable>
  );
}

/* ══════════════════════════════════════════════════════════════ */
export default function AnimationWatchScreen() {
  const params = useLocalSearchParams<{
    id: string; type: string; ep: string; season: string; title: string; poster: string; etitle?: string; autoplay?: string; autoSite?: string; autoQuality?: string; totalEps?: string;
  }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { tv: tvMode } = useTvMetrics();
  const { addToHistory } = useApp();
  const topPad = insets.top > 0 ? insets.top : (Platform.OS === "ios" ? 44 : 24);

  const tmdbId    = params.id     || "";
  const type      = params.type   || "movie";
  const ep        = parseInt(params.ep     || "1", 10) || 1;
  const season    = parseInt(params.season || "1", 10) || 1;
  const totalEpsParam = parseInt(params.totalEps || "", 10);
  const totalEps = Number.isFinite(totalEpsParam) && totalEpsParam > 0 ? totalEpsParam : 0;
  const canGoNextEpisode = type === "tv" && totalEps > 0 && ep < totalEps;
  const titleStr  = decodeURIComponent(params.title  || "");
  const posterUrl = params.poster ? decodeURIComponent(params.poster) : "";
  const epTitle   = params.etitle ? decodeURIComponent(params.etitle) : undefined;

  const analyticsRef = useRef<ReturnType<typeof startMobileWatchAnalytics> | null>(null);
  useEffect(() => {
    if (!tmdbId) return;
    const tracker = startMobileWatchAnalytics({
      animeId: tmdbId,
      episode: ep,
      title: titleStr,
      source: "animation",
    });
    analyticsRef.current = tracker;
    return () => {
      analyticsRef.current = null;
      tracker.stop();
    };
  }, [tmdbId, ep, titleStr]);

  const [screen, setScreen]       = useState<Screen>("picker");
  useEffect(() => {
    if (screen !== "embed") return;
    let syntheticPos = 0;
    analyticsRef.current?.markProgress(0);
    const id = setInterval(() => {
      syntheticPos += 5;
      analyticsRef.current?.markProgress(syntheticPos);
    }, 5_000);
    return () => clearInterval(id);
  }, [screen, tmdbId, ep]);
  const onToggleOrientation = useWatchPlayerOrientation(
    screen === "native" || screen === "webplayer" || screen === "embed",
    tvMode,
  );
  const [sources, setSources]     = useState<AnimSrc[]>([]);
  const [loading, setLoading]     = useState(true);
  const [playingSrc, setPlayingSrc] = useState<AnimSrc | null>(null);
  const [resumeTime, setResumeTime] = useState(0);
  const [globalArSubUrl, setGlobalArSubUrl] = useState<string | undefined>();
  const [globalEnSubUrl, setGlobalEnSubUrl] = useState<string | undefined>();
  const [subLang, setSubLang] = useState<"ar" | "en" | "off">("ar");
  /* مصادر مجمَّدة: تُجمَّد لحظة دخول التشغيل — تمنع SSE الجديدة من تغيير ترتيب المصادر أثناء التشغيل */
  const [frozenSources, setFrozenSources] = useState<PlayerSource[]>([]);
  /* تُقرأ من الإعدادات عند التهيئة */
  const subPrefLoadedRef = useRef(false);

  const abortRef         = useRef<AbortController | null>(null);
  const lastSaveTs       = useRef(0);
  const lastTimeRef      = useRef(0);
  const seenKeys         = useRef(new Set<string>());
  const autoPlayFiredRef  = useRef(false);
  const autoPlayTimerRef  = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef      = useRef(true);  // يمنع setState بعد unmount → يحمي من crash

  const progressKey   = `anim-wp-${tmdbId}-${type}-${season}-${ep}`;
  /* كاش المصادر المحلي لفتح فوري في المرة الثانية */
  const animSrcCacheKey = tmdbId ? `anim-srcs-${tmdbId}-${type}-s${season}-e${ep}` : null;
  const ANIM_SRC_CACHE_TTL = 60 * 60 * 1000; // ساعة واحدة

  /* ── تنظيف: منع setState بعد unmount ── */
  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  /* ── تحميل المصادر المحفوظة + وقت الاستئناف ── */
  useEffect(() => {
    AsyncStorage.getItem(progressKey).then(v => {
      if (!isMountedRef.current) return;
      if (v) setResumeTime(parseFloat(v) || 0);
    }).catch(() => {});
    /* احترام إعداد الترجمة من الإعدادات */
    AsyncStorage.getItem("pref-anim-sub").then(v => {
      if (v === "false") setSubLang("off");
    });

  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progressKey, animSrcCacheKey]);

  /* ── Subtitle tracks — fetch in background for sources without subtitleUrl ── */
  useEffect(() => {
    if (!tmdbId) return;
    const base = getBaseUrl();
    const controller = new AbortController();
    secureFetch(
      `${base}/api/animation/subtitle-tracks?tmdbId=${encodeURIComponent(tmdbId)}&type=${type}&ep=${ep}&season=${season}&title=${encodeURIComponent(titleStr)}`,
      { signal: controller.signal as any }
    )
      .then(r => r.json())
      .then((data: any) => {
        if (!isMountedRef.current) return;
        const tracks: any[] = data?.tracks || [];
        const arTrack = tracks.find((t: any) => t.lang === "ar" || t.lang === "ar-auto");
        const enTrack = tracks.find((t: any) => t.lang === "en" || t.label?.toLowerCase().includes("english"));
        const b = getBaseUrl();
        /* — مسار العربية — */
        if (arTrack?.url) {
          setGlobalArSubUrl(b
            ? `${b}/api/anime/proxy-text?url=${encodeURIComponent(arTrack.url)}&ref=https://cache.vdrk.site/`
            : arTrack.url);
        } else if (enTrack?.url) {
          /* إنجليزية → ترجمة تلقائية للعربية */
          const proxyUrl = b
            ? `${b}/api/anime/proxy-text?url=${encodeURIComponent(enTrack.url)}`
            : enTrack.url;
          setGlobalArSubUrl(b
            ? `${b}/api/anime/translate-vtt?url=${encodeURIComponent(proxyUrl)}&from=en&to=ar`
            : enTrack.url);
        }
        /* — مسار الإنجليزية المباشرة — */
        if (enTrack?.url) {
          setGlobalEnSubUrl(b
            ? `${b}/api/anime/proxy-text?url=${encodeURIComponent(enTrack.url)}`
            : enTrack.url);
        }
        /* إذا لم تتوفر ترجمة عربية مباشرة، اضبط اللغة على الإنجليزية افتراضياً */
        if (!arTrack?.url && enTrack?.url) setSubLang("en");
      })
      .catch(() => {});
    return () => controller.abort();
  }, [tmdbId, type, ep, season]); // eslint-disable-line

  /* ── Save progress ── */
  const handleTimeUpdate = useCallback((t: number) => {
    lastTimeRef.current = t;
    analyticsRef.current?.markProgress(t);
    const now = Date.now();
    if (now - lastSaveTs.current < 5000) return;
    lastSaveTs.current = now;
    if (t > 3) AsyncStorage.setItem(progressKey, String(Math.floor(t))).catch(() => {});
    /* Save to anim-watch-history */
    if (t > 30) {
      AsyncStorage.getItem("anim-watch-history").then(raw => {
        if (!isMountedRef.current) return;
        /* ⚠️ CRITICAL: try-catch مطلوب — raw قد يكون بيانات تالفة إذا أُغلق التطبيق قسراً أثناء الكتابة */
        let hist: any[] = [];
        try { hist = JSON.parse(raw || "[]"); if (!Array.isArray(hist)) hist = []; } catch { hist = []; }
        const item = { id: tmdbId, type, ep, season, title: titleStr, poster: posterUrl, date: new Date().toISOString() };
        const filtered = hist.filter((h: any) => !(h.id === tmdbId && h.type === type));
        AsyncStorage.setItem("anim-watch-history", JSON.stringify([item, ...filtered].slice(0, 50))).catch(() => {});
      }).catch(() => {});
      void addToHistory({
        animeId: getWatchContentId("animation", `${type}:${tmdbId}`),
        ep,
        totalEps: totalEps || undefined,
        season,
        contentKind: "animation",
        contentKey: `${type}:${tmdbId}`,
        catalogMediaType: type === "movie" ? "movie" : "series",
        episodeTitle: epTitle || (type === "movie" ? "الفيلم الكامل" : `الحلقة ${ep}`),
        seasonLabel: `الموسم ${season}`,
        title: titleStr || "أنيميشن",
        titleAr: titleStr || "أنيميشن",
        english: titleStr || "Animation",
        thumbnail: posterUrl,
        position: Math.floor(t),
        updatedAt: Date.now(),
      }).catch(() => {});
    }
  }, [progressKey, tmdbId, type, ep, season, titleStr, posterUrl, addToHistory, totalEps, epTitle]);

  /* ── SSE fetch ── */
  const fetchSources = useCallback(async () => {
    if (!tmdbId) return;
    autoPlayFiredRef.current = false;
    setLoading(true);
    setSources([]);
    seenKeys.current.clear();
    setScreen("loading");

    abortRef.current?.abort();
    abortRef.current = new AbortController();
    const myAbort = abortRef.current;
    /* شبكة صمّاء (انقطاع اتصال بدون خطأ/بدون "done") تُبقي الشاشة عالقة للأبد —
       مهلة أمان من طرف العميل مستقلة عن الـ 30s الخاصة بالسيرفر */
    const clientTimeout = setTimeout(() => myAbort.abort(), 40_000);

    const base = getBaseUrl();
    const url = `${base}/api/animation/sources-stream?title=${encodeURIComponent(titleStr)}&type=${type}&id=${tmdbId}&ep=${ep}&season=${season}`;
    const freshSrcs: AnimSrc[] = []; // all sources in original order (health probe annotates only)
    const healthGate = new ServerHealthGate<AnimSrc>((src) => {
      freshSrcs.push(src);
      setSources(prev => prev.length >= 20 ? prev : [...prev, src]);
    }, myAbort.signal, (src, result, score) => {
      const identity = srcIdentity(src);
      const annotate = (x: AnimSrc) =>
        srcIdentity(x) === identity
          ? { ...x, verified: result.ok, verifiedMs: result.ms, healthScore: score } : x;
      for (let i = 0; i < freshSrcs.length; i++) freshSrcs[i] = annotate(freshSrcs[i]);
      setSources(prev => prev.map(annotate));
    });
    let resolveRunning = 0;
    const resolveQueue: Array<() => void> = [];
    const submitAnimSource = (src: AnimSrc) => {
      const probeAndEmit = (candidate: AnimSrc) => {
        healthGate.submit(candidate, {
          url: candidate.directUrl || candidate.url || candidate.proxyUrl || "",
          headers: candidate.headers,
          kind: candidate.directType,
          isEmbed: candidate.isEmbed,
        });
      };
      if (!src.site || src.isEmbed) { probeAndEmit(src); return; }
      // Show immediately in original order; resolve+probe in background only.
      freshSrcs.push(src);
      setSources(prev => prev.length >= 20 ? prev : [...prev, src]);
      const run = async () => {
        resolveRunning += 1;
        try {
          const response = await secureFetch(base + "/api/animation/source-resolve", {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-nova-client": "mobile" },
            body: JSON.stringify({ sourceId: src.site, title: titleStr, type, tmdbId, season, ep, quality: getSrcQuality(src) }),
            signal: myAbort.signal as any,
          });
          if (!response.ok) return;
          const resolved = await response.json();
          const next: AnimSrc = {
            ...src, ...resolved,
            directUrl: resolveUrl(resolved.directUrl, base),
            url: resolveUrl(resolved.url, base),
            proxyUrl: resolveUrl(resolved.proxyUrl, base),
            status: "ok", site: src.site,
          };
          if (isValidAnimUrl(next.proxyUrl || next.directUrl || next.url)) {
            const r = await probeServerHealth({
              url: next.directUrl || next.url || next.proxyUrl || "",
              headers: next.headers, kind: next.directType, isEmbed: next.isEmbed,
            }, myAbort.signal);
            const annotated = { ...next, verified: r.ok, verifiedMs: r.ms };
            const identity = srcIdentity(src);
            for (let i = 0; i < freshSrcs.length; i++) {
              if (srcIdentity(freshSrcs[i]) === identity) freshSrcs[i] = annotated;
            }
            setSources(prev => prev.map(x =>
              srcIdentity(x) === identity ? annotated : x));
          }
        } catch {} finally {
          resolveRunning -= 1;
          const nxt = resolveQueue.shift();
          if (nxt) nxt();
        }
      };
      if (resolveRunning < 4) void run(); else resolveQueue.push(() => void run());
    };

    try {
      const response = await secureStreamFetch(url, {
        signal: abortRef.current.signal as any,
      });
      if (!response.ok) {
        setLoading(false);
        setScreen(s => s === "loading" ? "picker" : s);
        return;
      }
      if (!response.body) throw new Error("No body");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let currentEvent = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (line === "") { currentEvent = ""; continue; }
          if (line.startsWith(": ")) continue;
          if (line.startsWith("event: ")) { currentEvent = line.slice(7).trim(); continue; }
          if (!line.startsWith("data: ")) continue;
          try {
            const data = JSON.parse(line.slice(6));
            const evType = currentEvent || data.type || "";
            const isSource = evType === "source" || (!evType && (data.url || data.directUrl || data.proxyUrl));
            const isDone = evType === "done";

            if (isSource) {
              const src: AnimSrc = {
                ...data,
                directUrl: resolveUrl(data.directUrl, base),
                url: resolveUrl(data.url, base),
                proxyUrl: resolveUrl(data.proxyUrl, base),
              };
              const key = src.proxyUrl || src.directUrl || src.url || "";
              if (!isValidAnimUrl(key) || seenKeys.current.has(key)) continue;
              seenKeys.current.add(key);
              submitAnimSource(src);

              /* عرض المصدر فقط؛ التشغيل يبدأ بعد ضغط المستخدم على البطاقة */

            } else if (isDone) {
              void healthGate.waitIdle(2500).then(() => {
                setLoading(false);
                setScreen(s => s === "loading" ? "picker" : s);
                if (animSrcCacheKey && freshSrcs.length > 0) {
                  AsyncStorage.setItem(animSrcCacheKey, JSON.stringify({ sources: freshSrcs, ts: Date.now() })).catch(() => {});
                }
              });
            }
          } catch {}
        }
      }
    } catch (e: any) {
      if (e?.name !== "AbortError") {
        setLoading(false);
        setScreen(s => s === "loading" ? "picker" : s);
      } else {
        /* AbortError من مهلة الأمان (40s) — لا تترك الشاشة عالقة، انتقل لـ picker */
        setLoading(false);
        setScreen(s => s === "loading" ? "picker" : s);
      }
    } finally {
      clearTimeout(clientTimeout);
      setLoading(false);
      setSources(prev => {
        if (prev.length === 0) setTimeout(() => setScreen(s => s === "loading" ? "picker" : s), 0);
        return prev;
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tmdbId, type, ep, season, titleStr, animSrcCacheKey]);

  /* تشغيل تلقائي: كشط المصادر فور فتح الشاشة */
  useEffect(() => {
    fetchSources();
    return () => abortRef.current?.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tmdbId, type, ep, season]);

  /* ── 22-second timeout — انتقل للـ picker بدلاً من الانتظار إلى الأبد ── */
  useEffect(() => {
    const timeout = setTimeout(() => {
      setScreen(s => s === "loading" ? "picker" : s);
      setLoading(false);
    }, 22000);
    return () => clearTimeout(timeout);
  }, [tmdbId, ep, season]);

  const pickerOpenedAtRef = useRef(Date.now());
  useEffect(() => {
    if (screen === "picker") {
      pickerOpenedAtRef.current = Date.now();
    }
  }, [screen, tmdbId, ep, season]);

  /* ── Resolve and play only the selected source ── */
  const playSrc = useCallback(async (src: AnimSrc) => {
    if (tvMode && Date.now() - pickerOpenedAtRef.current < 750) return;
    if (!(await ensureWatchAccess())) return;
    let next = src;
    if (src.site && !src.isEmbed) {
      const resolveController = new AbortController();
      const resolveTimer = setTimeout(() => resolveController.abort(), 15_000);
      try {
        const response = await secureFetch(`${getBaseUrl()}/api/animation/source-resolve`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-nova-client": "mobile" },
          signal: resolveController.signal as any,
          body: JSON.stringify({
            sourceId: src.site,
            title: titleStr,
            type,
            tmdbId,
            season,
            ep,
            quality: getSrcQuality(src),
          }),
        });
        if (!response.ok) throw new Error(`resolve_${response.status}`);
        const resolved = await response.json();
        next = {
          ...src,
          ...resolved,
          directUrl: resolveUrl(resolved.directUrl, getBaseUrl()),
          url: resolveUrl(resolved.url, getBaseUrl()),
          proxyUrl: resolveUrl(resolved.proxyUrl, getBaseUrl()),
          status: "ok",
          site: src.site,
        };
        if (!isValidAnimUrl(getPlayUrl(next))) throw new Error("resolve_invalid_url");
        const identity = srcIdentity(src);
        setSources(prev => prev.map(item => srcIdentity(item) === identity ? { ...item, ...next } : item));
      } catch {
        const identity = srcIdentity(src);
        setSources(prev => prev.map(item => srcIdentity(item) === identity ? { ...item, status: "fail" } : item));
        setScreen("picker");
        return;
      } finally {
        clearTimeout(resolveTimer);
      }
    }

    setPlayingSrc(next);
    if (isDirectPlayable(next)) {
      /* MKV → المشغّل الأصلي RiftPlayer/ExoPlayer مباشرة؛ WebView+hls.js يعامله
         كقائمة HLS فيعلّق. بقية المصادر: WebView يجلب segments بـ IP سكني. */
      setScreen(isMkvSrc(next) ? "native" : "webplayer");
      return;
    }
    if (needsHiddenResolve(next)) { setScreen("resolving"); return; }
    setScreen("embed");
  }, [titleStr, type, tmdbId, season, ep]);


  const goNextEpisode = useCallback(async (autoplayOnTv = false) => {
    if (!canGoNextEpisode) return;
    const t = encodeURIComponent(titleStr);
    const p = encodeURIComponent(posterUrl);
    const base = `/animation/watch?id=${tmdbId}&type=${type}&ep=${ep + 1}&season=${season}&totalEps=${totalEps}&title=${t}&poster=${p}`;
    const enabled = await getAutoNextSameServer().catch(() => true);
    if (!enabled || (tvMode && !autoplayOnTv)) {
      router.replace(base as any);
      return;
    }
    const site = encodeURIComponent(playingSrc?.site || "");
    const quality = playingSrc ? getSrcQuality(playingSrc) : "";
    router.replace(
      `${base}&autoplay=1${site ? `&autoSite=${site}` : ""}${quality ? `&autoQuality=${encodeURIComponent(quality)}` : ""}` as any,
    );
  }, [canGoNextEpisode, titleStr, posterUrl, tmdbId, type, ep, season, totalEps, tvMode, playingSrc, router]);

  /* ── نتيجة استخراج WebView المخفي ── */
  const handleHiddenResolved = useCallback((stream: ResolvedStream) => {
    setPlayingSrc(prev => {
      if (!prev) return prev;
      return { ...prev, directUrl: stream.url, url: stream.url, isEmbed: false, headers: stream.headers || prev.headers, directType: stream.type };
    });
    setScreen("native");
  }, []);

  const handleHiddenFailed = useCallback(() => {
    setScreen("embed");
  }, []);

  /* ── Group sources by quality ── */
  const { directSrcs, embedSrcs } = useMemo(() => {
    const seen = new Set<string>();
    const direct: AnimSrc[] = [];
    const embeds: AnimSrc[] = [];
    for (const src of sources) {
      const key = src.proxyUrl || src.directUrl || src.url || "";
      if (seen.has(key)) continue;
      seen.add(key);
      if (isDirectPlayable(src)) direct.push(src);
      else if (isEmbedSrc(src)) embeds.push(src);
    }
    direct.sort((a, b) => TIER_RANK[getSrcQuality(b)] - TIER_RANK[getSrcQuality(a)]);
    return { directSrcs: direct, embedSrcs: embeds };
  }, [sources]);

  const grouped = useMemo<Record<Quality, AnimSrc[]>>(() => ({
    "2160p 4K":  directSrcs.filter(s => getSrcQuality(s) === "2160p 4K"),
    "1080p FHD": directSrcs.filter(s => getSrcQuality(s) === "1080p FHD"),
    "720p HD":   directSrcs.filter(s => getSrcQuality(s) === "720p HD"),
    "360p SD":   directSrcs.filter(s => getSrcQuality(s) === "360p SD"),
  }), [directSrcs]);


  /* ── Autoplay next episode on the same server (settings-gated via the
     autoplay param set by goNextEpisode). Visible list order is untouched. ── */
  useEffect(() => {
    if (params.autoplay !== "1" || autoPlayFiredRef.current) return;
    if (screen !== "picker" && screen !== "loading") return;
    if (!directSrcs.length) return;
    const autoSite = params.autoSite ? decodeURIComponent(params.autoSite) : "";
    const autoQuality = params.autoQuality ? decodeURIComponent(params.autoQuality) : "";
    const sameServer = autoSite
      ? (directSrcs.find((s) => s.site === autoSite && (!autoQuality || getSrcQuality(s) === autoQuality))
        || directSrcs.find((s) => s.site === autoSite))
      : undefined;
    if (sameServer) {
      autoPlayFiredRef.current = true;
      void playSrc(sameServer);
      return;
    }
    if (loading) return;
    autoPlayFiredRef.current = true;
    void getPlaybackQualityPref().then((pref) => {
      const qualities = directSrcs.map((s) => getSrcQuality(s));
      const idx = pickPreferredQualityIndex(qualities, pref);
      const target = idx >= 0 ? directSrcs[idx] : directSrcs[0];
      if (target) void playSrc(target);
    }).catch(() => {
      if (directSrcs[0]) void playSrc(directSrcs[0]);
    });
  }, [params.autoplay, params.autoSite, directSrcs, loading, screen, playSrc]);

  /* ── Downloads: direct phone-to-CDN per server, same-quality fallback ── */
  const [dlStates, setDlStates] = useState<Record<string, "idle" | "downloading" | "done" | "error">>({});
  const [dlProgress, setDlProgress] = useState<Record<string, number>>({});
  const animDownloadId = (Number.parseInt(tmdbId, 10) || 0) + 1_700_000_000;
  const dlKeyFor = useCallback((src: AnimSrc) => {
    const tag = getAnimTag(src.label || "").toLowerCase();
    const bucket = getSrcQuality(src) === "2160p 4K" ? "2160p" : getSrcQuality(src) === "1080p FHD" ? "1080p" : getSrcQuality(src) === "720p HD" ? "720p" : "360p";
    return { key: `anim_${tag}:${bucket}`, site: `anim_${tag}`, bucket };
  }, []);
  useEffect(() => {
    const sync = async () => {
      const nextState: Record<string, "idle" | "downloading" | "done" | "error"> = {};
      const nextProg: Record<string, number> = {};
      for (const item of await getDownloads().catch(() => [])) {
        if (item.animeId === animDownloadId && item.ep === ep) {
          nextState[`${item.site}:${item.quality}`] = "done";
          nextProg[`${item.site}:${item.quality}`] = 1;
        }
      }
      for (const act of getActiveDownloadsSnapshot()) {
        if (act.animeId === animDownloadId && act.ep === ep) {
          nextState[`${act.site}:${act.quality}`] = act.status === "error" ? "error" : "downloading";
          nextProg[`${act.site}:${act.quality}`] = act.progress || 0;
        }
      }
      setDlStates((prev) => ({ ...prev, ...nextState }));
      setDlProgress((prev) => ({ ...prev, ...nextProg }));
    };
    void sync();
    return subscribeActiveDownloads(() => { void sync(); });
  }, [animDownloadId, ep]);

  const handleInternalDownloadSrc = useCallback(async (src: AnimSrc) => {
    if (isNovaVipDownloadSource(src)) return;
    const base = getBaseUrl();
    const { key, site, bucket } = dlKeyFor(src);
    if (dlStates[key] === "downloading" || dlStates[key] === "done") return;
    const url = getDirectDownloadUrl(src, base);
    if (!url) {
      setDlStates((prev) => ({ ...prev, [key]: "error" }));
      Alert.alert("التنزيل غير متاح لهذا السيرفر", "هذا السيرفر لا يتيح تنزيلاً مباشراً من الهاتف. جرّب سيرفراً آخر.");
      return;
    }
    setDlStates((prev) => ({ ...prev, [key]: "downloading" }));
    try {
      const [authToken, downloadToken] = await Promise.all([getAuthToken(), getDownloadToken()]);
      const isHls = src.directType === "hls" || /\.m3u8(?:[?#]|$)|\/hls\d*\//i.test(url);
      const altCandidates = directSrcs
        .filter((other) => other !== src && !isNovaVipDownloadSource(other))
        .map((other) => ({ other, url: getDirectDownloadUrl(other, base), bucket: dlKeyFor(other).bucket }))
        .filter((x) => x.url && x.url !== url);
      const alternatives = [
        ...altCandidates.filter((x) => x.bucket === bucket),
        ...altCandidates.filter((x) => x.bucket !== bucket),
      ].slice(0, 6).map((x) => ({
        url: x.url,
        headers: x.other.headers,
        hlsManifestUrl: /\.m3u8(?:[?#]|$)/i.test(x.url) ? x.url : undefined,
        mediaType: (/\.m3u8(?:[?#]|$)|\/hls\d*\//i.test(x.url) ? "hls" : "mp4") as "hls" | "mp4",
        site: x.other.site,
        quality: x.bucket,
      }));
      await startGlobalDownload({
        animeId: animDownloadId,
        ep,
        title: titleStr || "أنيميشن",
        cover: posterUrl,
        site,
        quality: bucket,
        url,
        authToken,
        downloadToken,
        headers: src.headers,
        subtitleUrl: src.subtitleUrl ? resolveUrl(src.subtitleUrl, base) : globalArSubUrl,
        englishSubtitleUrl: globalEnSubUrl,
        hlsManifestUrl: isHls ? url : undefined,
        mediaType: isHls ? "hls" : "mp4",
        alternatives,
      });
    } catch {
      setDlStates((prev) => ({ ...prev, [key]: "error" }));
    }
  }, [animDownloadId, directSrcs, dlKeyFor, dlStates, ep, globalArSubUrl, globalEnSubUrl, posterUrl, titleStr]);


  const [downloadMethodChoice, setDownloadMethodChoice] = useState<AnimSrc | null>(null);
  const handleAdmDownloadSrc = useCallback(async (src: AnimSrc) => {
    if (isNovaVipDownloadSource(src)) return;
    const url = getDirectDownloadUrl(src, getBaseUrl());
    const resolved = await resolveStrictAdmUrlForClient({
      url,
      directUrl: src.directUrl || url,
      mediaType: src.directType,
      site: src.site,
      isEmbed: src.isEmbed,
      headers: src.headers,
    }).catch(() => null);
    if (!resolved?.eligible || !resolved.directUrl) {
      showAdmIneligibleAlert(
        resolved?.messageAr || "هذا السيرفر لا يقدّم ملف MP4 مباشراً صالحاً لـ ADM.",
        () => void handleInternalDownloadSrc(src),
      );
      return;
    }
    await launchAdmDownload({
      directUrl: resolved.directUrl,
      title: titleStr || "أنيميشن",
      ep: type !== "movie" ? ep : undefined,
      quality: dlKeyFor(src).bucket,
      headers: src.headers,
      onFallbackInternal: () => void handleInternalDownloadSrc(src),
    });
  }, [titleStr, type, ep, dlKeyFor, handleInternalDownloadSrc]);

  const handleDownloadSrc = useCallback(async (src: AnimSrc) => {
    if (isNovaVipDownloadSource(src)) return;
    if (!isAdmAvailableOnDevice({ platformOs: Platform.OS, tvMode })) {
      await handleInternalDownloadSrc(src);
      return;
    }
    const pref = await getDownloadMethodPref().catch(() => "ask" as const);
    if (pref === "internal") await handleInternalDownloadSrc(src);
    else if (pref === "adm") await handleAdmDownloadSrc(src);
    else setDownloadMethodChoice(src);
  }, [tvMode, handleInternalDownloadSrc, handleAdmDownloadSrc]);

  /* ── AnimHlsPlayer sources (WebView+hls.js) ──
     الجهاز يجلب الـ segments مباشرةً بـ IP سكني → CDN يسمح بدل حجب VPS datacenter.
     نُفضّل directUrl (CDN خام) على proxyUrl (VPS) — unwrapProxyUrl يستخرج الرابط الخام. ── */
  const animHlsSourcesForWebPlayer = useMemo((): AnimHlsSource[] => {
    const base = getBaseUrl();
    const activeSubUrl = subLang === "ar" ? globalArSubUrl : subLang === "en" ? globalEnSubUrl : undefined;
    return directSrcs.filter(s => !isMkvSrc(s)).map(s => {
      /* نفضّل directUrl (CDN خام) — proxyUrl مشفَّر ولا يمكن فك تشفيره على الموبايل.
         إذا لم يوجد directUrl نستخدم url الذي قد يكون proxyUrl — سيفشل من VPS IP
         لكن قد ينجح من IP الجهاز (residential). */
      const rawUrl = resolveUrl(s.directUrl || s.url || "", base);
      const resolvedSubUrl = s.subtitleUrl ? resolveUrl(s.subtitleUrl, base) : activeSubUrl;
      return {
        url: rawUrl,
        label: s.label || "مصدر",
        quality: getSrcQuality(s),
        /* headers (Referer/Origin) — AnimHlsPlayer يُضيفها لكل طلب HLS عبر makeFetchLoader */
        headers: s.headers && Object.keys(s.headers).length > 0 ? s.headers : undefined,
        subtitleUrl: resolvedSubUrl,
      } as AnimHlsSource;
    }).filter(s => !!s.url);
  }, [directSrcs, globalArSubUrl, globalEnSubUrl, subLang]);

  /* ── RiftPlayer sources (ExoPlayer — fallback) ──
     نُبقيه كـ fallback للـ MP4 المباشر وأي حالة لا تعمل فيها WebView. ── */
  const animHlsSources = useMemo((): PlayerSource[] => {
    const base = getBaseUrl();
    const activeSubUrl = subLang === "ar" ? globalArSubUrl : subLang === "en" ? globalEnSubUrl : undefined;
    const NO_SUB_PREFIXES = ["aflaam", "ArabSeed", "arabseed", "SeePanal", "seepanel", "seepan"];
    return directSrcs.map(s => {
      const lbl = s.label || "";
      const wantsNoSub = NO_SUB_PREFIXES.some(p => lbl.toLowerCase().startsWith(p.toLowerCase()));
      const resolvedSubUrl = wantsNoSub ? undefined : (s.subtitleUrl
        ? resolveUrl(s.subtitleUrl, base)
        : activeSubUrl);
      const proxyUrl = s.proxyUrl || s.directUrl || s.url || "";
      /* directFallback: رابط CDN خام (بدون /api/) يُرسَل من IP الجهاز مع headers */
      const rawDirect = s.directUrl && !s.directUrl.startsWith("/api/") ? s.directUrl : null;
      const proxyResolved = resolveUrl(proxyUrl, base);
      const directResolved = rawDirect ? resolveUrl(rawDirect, base) : null;
      const hasFallback = directResolved && directResolved !== proxyResolved;
      const cdnHeaders = s.headers && Object.keys(s.headers).length > 0 ? s.headers : undefined;
      const mkv = isMkvSrc(s);
      return {
        /* MKV: رابط مباشر خام + progressive حتى يتعرف ExoPlayer على الحاوية،
           مع headers لأن الطلب يذهب من الجهاز مباشرةً إلى CDN */
        url: mkv && directResolved ? directResolved : proxyResolved,
        label: lbl || "مصدر",
        quality: getSrcQuality(s) as PlayerSource["quality"],
        subtitleUrl: resolvedSubUrl,
        verified: s.verified,
        ...(mkv ? { contentType: "progressive" as const, ...(cdnHeaders ? { headers: cdnHeaders } : {}) } : {}),
        /* لا نمرّر headers للـ proxy — VPS يُضيفها server-side للـ CDN */
        /* directFallback يحمل headers لأن ExoPlayer يُرسلها مع كل طلب segment */
        ...(!mkv && hasFallback ? { directFallback: { url: directResolved!, ...(cdnHeaders ? { headers: cdnHeaders } : {}) } } : {}),
      };
    }).filter(s => !!s.url);
  }, [directSrcs, globalArSubUrl, globalEnSubUrl, subLang]);

  /* ── Frozen sources: تُجمَّد لحظة دخول التشغيل — تمنع SSE الجديدة من تغيير ترتيب المصادر ── */
  useEffect(() => {
    if (screen === "native") {
      setFrozenSources(prev => {
        if (prev.length === 0) return animHlsSources.length > 0 ? animHlsSources : prev;
        const existingUrls = new Set(prev.map(s => s.url));
        const newOnes = animHlsSources.filter(s => s.url && !existingUrls.has(s.url));
        return newOnes.length > 0 ? [...prev, ...newOnes] : prev;
      });
    } else {
      setFrozenSources([]);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, animHlsSources]);

  /* ── Handle back ── */
  const handleBack = useCallback(() => {
    if (screen === "native" || screen === "embed" || screen === "webplayer") {
      setScreen("picker");
      return;
    }
    if (lastTimeRef.current > 5) {
      AsyncStorage.setItem(progressKey, String(Math.floor(lastTimeRef.current))).catch(() => {});
    }
    if (router.canGoBack()) {
      router.back();
    } else if (tmdbId) {
      router.replace(`/animation/${type}/${tmdbId}` as any);
    } else {
      router.replace("/(tabs)/browse?type=animation" as any);
    }
  }, [screen, tmdbId, type, season, router, progressKey]);

  /* ═══════════════════ LOADING SCREEN ═══════════════════ */
  if (screen === "loading") {
    return (
      <View style={[w.container]}>
        {/* Blurred backdrop */}
        {posterUrl ? (
          <Image source={{ uri: posterUrl }} style={[StyleSheet.absoluteFill, { opacity: 0.13 }]}
            blurRadius={Platform.OS === "ios" ? 28 : 10} resizeMode="cover" />
        ) : null}
        <LinearGradient
          colors={["rgba(7,7,13,0.90)", "rgba(12,8,24,0.60)", "rgba(7,7,13,0.95)"]}
          style={StyleSheet.absoluteFill} />

        {/* Back button */}
        <Pressable onPress={handleBack} style={[w.loadBackBtn, { top: topPad + 4 }]}>
          <Ionicons name="chevron-back" size={20} color="rgba(255,255,255,0.65)" style={{ transform: [{ scaleX: -1 }] }} />
        </Pressable>

        {/* Center content */}
        <View style={w.loadCard}>
          <Text style={w.loadPrayerText}>اللهم صلِّ وسلِّم على نبينا محمد ﷺ</Text>

          {/* Poster */}
          <View style={w.loadPosterWrap}>
            {posterUrl ? (
              <AnimPosterImg uri={posterUrl} type={type} />
            ) : (
              <View style={[w.loadPosterImg, w.loadPosterPlaceholder]}>
                <Ionicons name="film" size={36} color="rgba(139,92,246,0.4)" />
              </View>
            )}
          </View>

          {/* Episode/movie badge only — no title text (poster already shows it) */}
          <View style={w.loadEpBadge}>
            <Ionicons name={type === "movie" ? "film" : "tv"} size={10} color="#a78bfa" />
            <Text style={w.loadEpBadgeText}>
              {type === "movie" ? "فيلم" : `الموسم ${season} • الحلقة ${ep}`}
            </Text>
          </View>

          {/* Spinner */}
          <View style={{ alignItems: "center", gap: 10 }}>
            <SpinRing />
            <Text style={w.loadHintNew}>⏳ جاري تجهيز الحلقة، قد يستغرق ذلك بضع ثوانٍ. شكراً لصبرك.</Text>
          </View>
        </View>
      </View>
    );
  }

  /* ═══════════════════ ANIM HLS PLAYER — WebView+hls.js (المشغّل الرئيسي) ═══════════════════
     الجهاز يجلب الـ segments مباشرةً بـ IP سكني → CDN يسمح (لا حجب datacenter VPS).
     إذا كانت المصادر فارغة → ننتقل لـ RiftPlayer كـ fallback. ══════════════════════════ */
  if (screen === "webplayer") {
    /* حسب directUrl الخام (بلا /api/) — أو الـ proxyUrl إذا لم يوجد directUrl */
    const webSrcs = animHlsSourcesForWebPlayer;
    if (webSrcs.length === 0) {
      /* لا مصادر بعد — ارجع للـ picker */
      setTimeout(() => setScreen("picker"), 0);
      return null;
    }
    const base = getBaseUrl();
    const _playRaw = playingSrc ? (playingSrc.directUrl || playingSrc.url || "") : "";
    const _playUrl = _playRaw.startsWith("/") ? base + _playRaw : _playRaw;
    /* ابحث عن المصدر المختار بين webSrcs */
    let startIdx = 0;
    if (_playUrl) {
      const exact = webSrcs.findIndex(s => s.url === _playUrl);
      if (exact >= 0) startIdx = exact;
      else {
        const partial = webSrcs.findIndex(s => _playUrl && s.url.split("?")[0] === _playUrl.split("?")[0]);
        if (partial >= 0) startIdx = partial;
      }
    }
    return (
      <AnimHlsPlayer
        sources={webSrcs}
        initialSourceIndex={Math.max(0, startIdx)}
        title={titleStr}
        episode={type !== "movie" ? ep : undefined}
        episodeTitle={epTitle}
        initialPosition={resumeTime}
        onBack={() => {
          const cur = lastTimeRef.current;
          if (cur > 3) {
            setResumeTime(Math.floor(cur));
            AsyncStorage.setItem(progressKey, String(Math.floor(cur))).catch(() => {});
          }
          handleTimeUpdate(cur);
          setScreen("picker");
        }}
        onProgress={handleTimeUpdate}
        onError={() => {
          const cur = lastTimeRef.current;
          if (cur > 3) {
            setResumeTime(Math.floor(cur));
            AsyncStorage.setItem(progressKey, String(Math.floor(cur))).catch(() => {});
          }
          handleTimeUpdate(cur);
          if (animSrcCacheKey) AsyncStorage.removeItem(animSrcCacheKey).catch(() => {});
          setSources([]);
          seenKeys.current.clear();
          setScreen("picker");
        }}
        onNextEpisode={canGoNextEpisode ? () => { void goNextEpisode(); } : undefined}
        onPrevEpisode={type === "tv" && ep > 1 ? () => {
          const t = encodeURIComponent(titleStr);
          const p = encodeURIComponent(posterUrl);
          router.replace(`/animation/watch?id=${tmdbId}&type=${type}&ep=${ep - 1}&season=${season}&title=${t}&poster=${p}` as any);
        } : undefined}
      />
    );
  }

  /* ═══════════════════ RIFT PLAYER (react-native-video — ExoPlayer/AVPlayer — fallback) ════════════
     يُستخدم كـ fallback إذا فشل AnimHlsPlayer أو للمصادر التي لا تعمل عبر WebView. ══════════ */
  const playerSources = frozenSources.length > 0 ? frozenSources : animHlsSources;
  if (screen === "native" && playerSources.length > 0) {
    const base = getBaseUrl();
    const _playUrlRaw = playingSrc
      ? (isMkvSrc(playingSrc)
        ? (playingSrc.directUrl || playingSrc.url || playingSrc.proxyUrl || "")
        : (playingSrc.proxyUrl || playingSrc.directUrl || playingSrc.url || ""))
      : "";
    const _playUrl = _playUrlRaw.startsWith("/") ? base + _playUrlRaw : _playUrlRaw;
    const startIdx = Math.max(0, playerSources.findIndex(
      s => s.url === _playUrl || (_playUrl && s.url.split("?")[0] === _playUrl.split("?")[0])
    ));
    return (
      <RiftPlayer
        /* key فريد لكل حلقة/فيلم — يمنع تراكم موارد native player عبر الحلقات (نفس
           إصلاح app/watch.tsx: router.replace لنفس /animation/watch لا يُعيد mount
           الشاشة بدون هذا الـ key). */
        key={`${tmdbId}-${type}-${season}-${ep}`}
        sources={playerSources}
        initialSourceIndex={startIdx}
        title={titleStr}
        episode={type !== "movie" ? ep : undefined}
         totalEps={totalEps || undefined}
        initialPosition={resumeTime}
        onToggleOrientation={onToggleOrientation}
        onBack={() => {
          const cur = lastTimeRef.current;
          if (cur > 3) {
            setResumeTime(Math.floor(cur));
            AsyncStorage.setItem(progressKey, String(Math.floor(cur))).catch(() => {});
          }
          handleTimeUpdate(cur);
          setScreen("picker");
        }}
        onProgress={(pos, _dur) => handleTimeUpdate(pos)}
        onError={() => {
          const cur = lastTimeRef.current;
          if (cur > 3) {
            setResumeTime(Math.floor(cur));
            AsyncStorage.setItem(progressKey, String(Math.floor(cur))).catch(() => {});
          }
          handleTimeUpdate(cur);
          /* ⚠️ احذف كاش المصادر التالفة — يمنع تكرار الكراش عند فتح نفس المحتوى مجدداً */
          if (animSrcCacheKey) AsyncStorage.removeItem(animSrcCacheKey).catch(() => {});
          setSources([]);
          seenKeys.current.clear();
          setScreen("picker");
        }}
        onNextEpisode={canGoNextEpisode ? () => { void goNextEpisode(true); } : undefined}
        onPrevEpisode={type === "tv" && ep > 1 ? () => {
          const t = encodeURIComponent(titleStr);
          const p = encodeURIComponent(posterUrl);
          router.replace(`/animation/watch?id=${tmdbId}&type=${type}&ep=${ep - 1}&season=${season}&title=${t}&poster=${p}`);
        } : undefined}
      />
    );
  }

  /* ══════════════ EXTERNAL PLAYER (NOVA Player) ══════════════ */
  if (screen === "external") {
    return (
      <View style={[w.container, { alignItems: "center", justifyContent: "center", gap: 16 }]}>
        <Pressable onPress={() => setScreen("picker")} style={[w.videoBackBtn, { position: "absolute", top: topPad + 4, right: 12 }]}>
          <Ionicons name="arrow-back" size={18} color="#fff" style={{ transform: [{ scaleX: -1 }] }} />
        </Pressable>
        <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: "rgba(139,92,246,0.15)", alignItems: "center", justifyContent: "center" }}>
          <Ionicons name="play-circle-outline" size={42} color="rgba(139,92,246,0.8)" />
        </View>
        <Text style={{ color: "#fff", fontFamily: "Cairo_700Bold", fontSize: 16, textAlign: "center" }}>
          تم فتح NOVA Player
        </Text>
        <Text style={{ color: "rgba(255,255,255,0.45)", fontFamily: "Cairo_400Regular", fontSize: 13, textAlign: "center", paddingHorizontal: 32 }}>
          يتم تشغيل الفيديو في NOVA Player خارجياً
        </Text>
        <Pressable onPress={() => setScreen("picker")} style={{ marginTop: 4 }}>
          <Text style={{ color: "rgba(255,255,255,0.35)", fontFamily: "Cairo_400Regular", fontSize: 13 }}>العودة للمصادر</Text>
        </Pressable>
      </View>
    );
  }

  /* ══════════════ RESOLVING (WebView مخفي — لا يُعرض للمستخدم) ══════════════ */
  if (screen === "resolving" && playingSrc) {
    const resolveUrl2 = getPlayUrl(playingSrc);
    return (
      <View style={{ flex: 1, backgroundColor: "#07070d", alignItems: "center", justifyContent: "center", gap: 14 }}>
        <Pressable onPress={() => setScreen("picker")} style={[w.videoBackBtn, { position: "absolute", top: topPad + 4, right: 12 }]}>
          <Ionicons name="arrow-back" size={18} color="#fff" style={{ transform: [{ scaleX: -1 }] }} />
        </Pressable>
        <SpinRing />
        <Text style={{ fontSize: 13, fontFamily: "Cairo_400Regular", color: "rgba(255,255,255,0.45)", textAlign: "center" }}>
          ⏳ جاري تجهيز المصدر…
        </Text>
        {resolveUrl2 ? (
          <HiddenResolverWebView
            pageUrl={resolveUrl2}
            onResolved={handleHiddenResolved}
            onFailed={handleHiddenFailed}
          />
        ) : null}
      </View>
    );
  }

  /* ═══════════════════ EMBED / WebView ═══════════════════ */
  if (screen === "embed" && playingSrc) {
    const embedUrl = getPlayUrl(playingSrc);
    if (Platform.OS === "web") {
      return (
        <View style={[w.container, { alignItems: "center", justifyContent: "center", gap: 16 }]}>
          <Pressable onPress={() => setScreen("picker")} style={[w.videoBackBtn, { position: "absolute", top: topPad + 4, right: 12 }]}>
            <Ionicons name="arrow-back" size={18} color="#fff" style={{ transform: [{ scaleX: -1 }] }} />
          </Pressable>
          <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: "rgba(139,92,246,0.15)", alignItems: "center", justifyContent: "center" }}>
            <Ionicons name="tv-outline" size={36} color="rgba(139,92,246,0.7)" />
          </View>
          <Text style={{ color: "#fff", fontFamily: "Cairo_700Bold", fontSize: 16, textAlign: "center" }}>
            {playingSrc?.directType === "hls" ? "بث HLS يحتاج التطبيق الأصلي" : "هذا المصدر يحتاج التطبيق الأصلي"}
          </Text>
          <Text style={{ color: "rgba(255,255,255,0.45)", fontFamily: "Cairo_400Regular", fontSize: 13, textAlign: "center", paddingHorizontal: 32 }}>
            {playingSrc?.directType === "hls"
              ? "بروتوكول HLS غير مدعوم في متصفح الويب — حمّل التطبيق للمشاهدة"
              : "مصدر الإطار لا يدعم تشغيل الويب مباشرةً"}
          </Text>
          <Pressable onPress={() => setScreen("picker")} style={{ marginTop: 4 }}>
            <Text style={{ color: "rgba(255,255,255,0.35)", fontFamily: "Cairo_400Regular", fontSize: 13 }}>العودة للمصادر</Text>
          </Pressable>
        </View>
      );
    }
    // Native: no WebView — show info card
    return (
      <View style={[w.container, { alignItems: "center", justifyContent: "center", gap: 16 }]}>
        <Pressable onPress={() => setScreen("picker")} style={[w.videoBackBtn, { position: "absolute", top: topPad + 4, right: 12 }]}>
          <Ionicons name="arrow-back" size={18} color="#fff" style={{ transform: [{ scaleX: -1 }] }} />
        </Pressable>
        <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: "rgba(139,92,246,0.15)", alignItems: "center", justifyContent: "center" }}>
          <Ionicons name="tv-outline" size={36} color="rgba(139,92,246,0.7)" />
        </View>
        <Text style={{ color: "#fff", fontFamily: "Cairo_700Bold", fontSize: 16, textAlign: "center" }}>
          هذا المصدر يحتاج التطبيق الأصلي
        </Text>
        <Pressable onPress={() => setScreen("picker")} style={{ marginTop: 4 }}>
          <Text style={{ color: "rgba(255,255,255,0.35)", fontFamily: "Cairo_400Regular", fontSize: 13 }}>العودة للمصادر</Text>
        </Pressable>
      </View>
    );
  }

  /* EZV Player removed — Rift Player is the only internal player */

  /* ═══════════════════ SOURCE PICKER ═══════════════════ */
  const totalDirect = directSrcs.length;
  const totalEmbed = embedSrcs.length;
  let globalIdx = 0;

  return (
    <View style={[w.container, { paddingTop: topPad }]}>
      <RewardedAdPrompt />
      {/* Blurred backdrop */}
      {posterUrl ? (
        <Image source={{ uri: posterUrl }} style={[StyleSheet.absoluteFill, { opacity: 0.07 }]} blurRadius={Platform.OS === "ios" ? 28 : 10} resizeMode="cover" />
      ) : null}
      <LinearGradient colors={["rgba(7,7,13,0.97)", "rgba(7,7,13,0.88)"]} style={StyleSheet.absoluteFill} />

      {/* ── Header: Unified 3-zone layout ── */}
      <View style={w.header}>
        {/* Right: back button */}
        <Pressable onPress={handleBack} style={w.headerBack}>
          <Ionicons name="chevron-forward" size={19} color="#fff" />
        </Pressable>
        {/* Center: title */}
        <View style={w.headerCenter}>
          <Text style={w.headerTitle} numberOfLines={1}>{titleStr || "مشاهدة"}</Text>
          <Text style={w.headerSub}>{type === "movie" ? "الفيلم" : `الحلقة ${ep}`}</Text>
        </View>
        {/* Left: Prev / Next / Refresh */}
        <View style={w.headerLeft}>
          {type !== "movie" && (
            <>
              <Pressable
                disabled={ep <= 1}
                onPress={() => {
                  if (ep <= 1) return;
                  const t = encodeURIComponent(titleStr);
                  const p = encodeURIComponent(posterUrl);
                  router.replace(`/animation/watch?id=${tmdbId}&type=${type}&ep=${ep - 1}&season=${season}&totalEps=${totalEps}&title=${t}&poster=${p}`);
                }}
                style={[w.epNavBtn, ep <= 1 && { opacity: 0.22 }]}
              >
                <Ionicons name="chevron-forward" size={12} color="rgba(255,255,255,0.65)" />
                <Text style={w.epNavText}>السابقة</Text>
              </Pressable>
              <Pressable
                disabled={!canGoNextEpisode}
                onPress={() => { void goNextEpisode(); }}
                style={[w.epNavBtn, w.epNavBtnNext, !canGoNextEpisode && { opacity: 0.22 }]}
              >
                <Text style={[w.epNavText, { color: "#c4b5fd" }]}>التالية</Text>
                <Ionicons name="chevron-back" size={12} color="#c4b5fd" />
              </Pressable>
            </>
          )}
          {loading
            ? <ActivityIndicator color="#8B5CF6" size="small" />
            : <Pressable onPress={fetchSources} style={w.retryBtn}>
                <Ionicons name="refresh" size={13} color="#8B5CF6" />
              </Pressable>
          }
        </View>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[w.pickerContent, tvMode && w.tvPickerContent]}
        showsVerticalScrollIndicator={false}
      >

        {/* ── Info card ── */}
        <View style={w.infoCard}>
          {posterUrl ? (
            <View style={w.infoPosterWrap}>
              <View style={w.infoPosterGlow} />
              <Image source={{ uri: posterUrl }} style={w.infoPoster} resizeMode="cover" />
            </View>
          ) : (
            <View style={[w.infoPoster, w.infoPosterPlaceholder]}>
              <Ionicons name="film" size={26} color="rgba(139,92,246,0.4)" />
            </View>
          )}
          <View style={w.infoMeta}>
            <Text style={w.infoTitle} numberOfLines={2}>{titleStr || "—"}</Text>
            <View style={w.infoEpRow}>
              <View style={w.infoEpBadge}>
                <Ionicons name={type === "movie" ? "film" : "tv"} size={10} color="#a78bfa" />
                <Text style={w.infoEpText}>{type === "movie" ? "فيلم" : `م${season} • ح${ep}`}</Text>
              </View>
              {totalDirect > 0 && (
                <View style={w.infoSrcBadge}>
                  <View style={[w.dot, { backgroundColor: "#22c55e" }]} />
                  <Text style={w.infoSrcText}>{totalDirect} مصدر</Text>
                </View>
              )}
            </View>
            {loading && (
              <View style={w.loadingBar}>
                <ActivityIndicator color="#8B5CF6" size="small" style={{ transform: [{ scale: 0.75 }] }} />
                <Text style={w.loadingBarText}>جاري جلب المصادر…</Text>
              </View>
            )}
          </View>
        </View>

        {/* Comments button */}
        <Pressable onPress={() => router.push(`/comments?tmdbId=${tmdbId}&ep=${type !== "movie" ? ep : undefined}&title=${encodeURIComponent(titleStr || "")}` as any)} style={w.commentsBtn}>
          <Ionicons name="chatbubble-ellipses" size={15} color="rgba(139,92,246,0.9)" />
          <Text style={w.commentsBtnText}>التعليقات</Text>
          <Ionicons name="chevron-forward" size={13} color="rgba(139,92,246,0.5)" />
        </Pressable>


        {/* Sources — grouped by quality */}
        {(["2160p 4K", "1080p FHD", "720p HD", "360p SD"] as Quality[]).map(tier => {
          const srcs = grouped[tier];
          if (!srcs.length) return null;
          const qs = QUALITY_STYLE[tier];
          return (
            <View key={tier} style={w.tierSection}>
              <View style={w.tierHeader}>
                <View style={[w.tierDot, { backgroundColor: qs.dot }]} />
                <Text style={[w.tierTitle, { color: qs.text }]}>{qs.label}</Text>
                <View style={[w.tierCount, { backgroundColor: qs.badge, borderColor: qs.border }]}>
                  <Text style={[w.tierCountText, { color: qs.text }]}>{srcs.length}</Text>
                </View>
              </View>
              <View style={w.srcSection}>
                {srcs.map((src, i) => {
                  const idx = globalIdx++;
                  const dl = dlKeyFor(src);
                  return <SrcRow key={idx} src={src} idx={idx} onPlay={playSrc} onDownload={handleDownloadSrc} dlState={dlStates[dl.key] || "idle"} dlProgress={dlProgress[dl.key] || 0} />;
                })}
              </View>
            </View>
          );
        })}

        {/* Embed sources */}
        {embedSrcs.length > 0 && (
          <View style={w.tierSection}>
            <View style={w.tierHeader}>
              <View style={[w.tierDot, { backgroundColor: "#64748b" }]} />
              <Text style={[w.tierTitle, { color: "rgba(148,163,184,0.7)" }]}>مصادر بإطار</Text>
            </View>
            <View style={w.srcSection}>
              {embedSrcs.map((src, i) => {
                const idx = globalIdx++;
                return <SrcRow key={idx} src={src} idx={idx} onPlay={playSrc} />;
              })}
            </View>
          </View>
        )}

        {/* EZV Player button removed */}

        {/* Empty state */}
        {!loading && totalDirect === 0 && totalEmbed === 0 && (
          <View style={w.empty}>
            <Ionicons name="search" size={48} color="rgba(139,92,246,0.3)" />
            <Text style={w.emptyTitle}>لا توجد مصادر متاحة</Text>
            <Text style={w.emptySub}>
              {type === "tv"
                ? "قد لا يتوفر هذا المسلسل في مصادرنا حالياً."
                : "قد لا يتوفر هذا الفيلم في مصادرنا حالياً."}
            </Text>
            <Pressable onPress={fetchSources} style={w.retryBigBtn}>
              <Ionicons name="refresh" size={16} color="#c4b5fd" />
              <Text style={w.retryBigText}>إعادة المحاولة</Text>
            </Pressable>
          </View>
        )}

        {/* "Still searching..." message while loading */}
        {loading && totalDirect === 0 && (
          <View style={w.searchingWrap}>
            <Ionicons name="hourglass" size={32} color="rgba(139,92,246,0.4)" />
            <Text style={w.searchingText}>لا تزال المصادر تُجمَع، انتظر قليلاً…</Text>
          </View>
        )}
      </ScrollView>

      <DownloadMethodModal
        visible={Boolean(downloadMethodChoice)}
        serverLabel={downloadMethodChoice?.label || undefined}
        qualityLabel={downloadMethodChoice ? getSrcQuality(downloadMethodChoice) : undefined}
        onClose={() => setDownloadMethodChoice(null)}
        onChooseInternal={() => {
          const choice = downloadMethodChoice;
          setDownloadMethodChoice(null);
          if (choice) void handleInternalDownloadSrc(choice);
        }}
        onChooseAdm={() => {
          const choice = downloadMethodChoice;
          setDownloadMethodChoice(null);
          if (choice) void handleAdmDownloadSrc(choice);
        }}
      />
    </View>
  );
}

const w = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#07070d" },
  video: { flex: 1 },

  /* Loading screen — redesigned */
  loadTopBar: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingBottom: 10, zIndex: 10 },
  loadBackBtn: { position: "absolute", right: 16, width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(0,0,0,0.45)", borderWidth: 1, borderColor: "rgba(255,255,255,0.12)", alignItems: "center", justifyContent: "center", zIndex: 10 },
  loadTopTitle: { fontSize: 13, fontFamily: "Cairo_700Bold", color: "rgba(255,255,255,0.88)" },
  loadTopSub: { fontSize: 10, color: "rgba(255,255,255,0.35)", fontFamily: "Cairo_400Regular" },
  loadCard: { flex: 1, alignItems: "center", justifyContent: "center", gap: 22, paddingHorizontal: 28, paddingBottom: 40 },
  loadPosterWrap: { position: "relative", alignItems: "center", justifyContent: "center", width: 176, height: 264, overflow: "visible" },
  loadPosterImg: { width: 176, height: 264, borderRadius: 20, borderWidth: 1, borderColor: "rgba(255,255,255,0.09)", shadowColor: "#000", shadowOpacity: 0.90, shadowRadius: 36, shadowOffset: { width: 0, height: 16 }, elevation: 20 },
  loadPosterPlaceholder: { backgroundColor: "rgba(18,10,40,0.95)", alignItems: "center", justifyContent: "center" },
  loadCardTitle: { fontSize: 17, fontFamily: "Cairo_800ExtraBold", color: "#fff", textAlign: "center", lineHeight: 24 },
  loadEpBadge: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "rgba(139,92,246,0.15)", borderRadius: 10, borderWidth: 1, borderColor: "rgba(139,92,246,0.28)", paddingHorizontal: 14, paddingVertical: 6 },
  loadEpBadgeText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: "#c4b5fd" },
  loadHintNew: { fontSize: 13, color: "rgba(255,255,255,0.75)", fontFamily: "Cairo_700Bold", textAlign: "center", lineHeight: 22, paddingHorizontal: 16 },
  loadPrayerText: { fontSize: 13, color: "rgba(255,255,255,0.85)", fontFamily: "Cairo_800ExtraBold", textAlign: "center" },
  topBackBtn: { position: "absolute", right: 16, zIndex: 10, width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(0,0,0,0.5)", borderWidth: 1, borderColor: "rgba(255,255,255,0.12)", alignItems: "center", justifyContent: "center" },
  /* Video top bar */
  videoTopBar: { position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingBottom: 20 },
  videoBackBtn: { width: 34, height: 34, borderRadius: 17, backgroundColor: "rgba(0,0,0,0.5)", alignItems: "center", justifyContent: "center" },
  videoTitle: { fontSize: 14, fontFamily: "Cairo_700Bold", color: "#fff" },
  videoEp: { fontSize: 10, color: "rgba(255,255,255,0.5)", fontFamily: "Cairo_400Regular" },
  srcSwitchBtn: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: "rgba(0,0,0,0.5)", borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 },
  srcSwitchText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: "rgba(255,255,255,0.8)" },

  /* ── Picker header: Unified 3-zone layout ── */
  header: { flexDirection: I18nManager.isRTL ? "row" : "row-reverse", alignItems: "center", paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.07)", gap: 8 },
  headerLeft: { flexDirection: I18nManager.isRTL ? "row" : "row-reverse", alignItems: "center", gap: 5 },
  headerCenter: { flex: 1, alignItems: "flex-end" },
  headerBack: { width: 36, height: 36, borderRadius: 12, backgroundColor: "rgba(255,255,255,0.07)", borderWidth: 1, borderColor: "rgba(255,255,255,0.11)", alignItems: "center", justifyContent: "center", flexShrink: 0 },
  headerTitle: { fontSize: 13, fontFamily: "Cairo_800ExtraBold", color: "#fff", textAlign: "center" },
  headerSub: { fontSize: 10, color: "rgba(255,255,255,0.35)", fontFamily: "Cairo_400Regular", textAlign: "center" },
  epNavBtn: { flexDirection: I18nManager.isRTL ? "row" : "row-reverse", alignItems: "center", gap: 2, height: 32, borderRadius: 10, backgroundColor: "rgba(255,255,255,0.06)", borderWidth: 1, borderColor: "rgba(255,255,255,0.10)", paddingHorizontal: 8, justifyContent: "center" },
  epNavBtnNext: { backgroundColor: "rgba(139,92,246,0.14)", borderColor: "rgba(139,92,246,0.32)" },
  epNavText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: "rgba(255,255,255,0.75)" },
  retryBtn: { width: 32, height: 32, borderRadius: 10, backgroundColor: "rgba(139,92,246,0.12)", borderWidth: 1, borderColor: "rgba(139,92,246,0.25)", alignItems: "center", justifyContent: "center" },
  commentsBtn: { alignSelf: "flex-end", flexDirection: I18nManager.isRTL ? "row" : "row-reverse", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: "rgba(139,92,246,0.10)", borderWidth: 1, borderColor: "rgba(139,92,246,0.22)" },
  commentsBtnText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: "rgba(196,181,253,0.92)" },

  pickerContent: { padding: 14, paddingBottom: 100, gap: 12 },
  tvPickerContent: { paddingHorizontal: 56, paddingTop: 24, gap: 20 },

  /* ── Info card ── */
  infoCard: { flexDirection: I18nManager.isRTL ? "row" : "row-reverse", alignItems: "flex-start", gap: 14, backgroundColor: "rgba(15,12,28,0.80)", borderRadius: 18, borderWidth: 1, borderColor: "rgba(139,92,246,0.14)", padding: 14 },
  infoPosterWrap: { width: 72, height: 102, position: "relative", alignItems: "center", justifyContent: "center" },
  infoPosterGlow: { position: "absolute", width: 80, height: 110, borderRadius: 20, backgroundColor: "rgba(109,40,217,0.28)" },
  infoPoster: { width: 72, height: 102, borderRadius: 12, borderWidth: 1, borderColor: "rgba(139,92,246,0.30)" },
  infoPosterPlaceholder: { backgroundColor: "rgba(139,92,246,0.08)", alignItems: "center", justifyContent: "center" },
  infoMeta: { flex: 1, gap: 8, paddingTop: 2 },
  infoTitle: { fontSize: 15, fontFamily: "Cairo_800ExtraBold", color: "#fff", textAlign: "right", lineHeight: 22 },
  infoEpRow: { flexDirection: I18nManager.isRTL ? "row" : "row-reverse", gap: 8, flexWrap: "wrap" },
  infoEpBadge: { flexDirection: I18nManager.isRTL ? "row" : "row-reverse", alignItems: "center", gap: 5, backgroundColor: "rgba(124,58,237,0.18)", borderRadius: 8, borderWidth: 1, borderColor: "rgba(139,92,246,0.28)", paddingHorizontal: 10, paddingVertical: 5 },
  infoEpText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: "#c4b5fd" },
  infoSrcBadge: { flexDirection: I18nManager.isRTL ? "row" : "row-reverse", alignItems: "center", gap: 5, backgroundColor: "rgba(34,197,94,0.10)", borderRadius: 8, borderWidth: 1, borderColor: "rgba(34,197,94,0.22)", paddingHorizontal: 10, paddingVertical: 5 },
  infoSrcText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: "rgba(134,239,172,0.85)" },

  dot: { width: 5, height: 5, borderRadius: 2.5 },
  loadingBar: { flexDirection: "row", alignItems: "center", gap: 8 },
  loadingBarText: { fontSize: 10, color: "rgba(255,255,255,0.3)", fontFamily: "Cairo_400Regular" },

  tierSection: { gap: 6 },
  tierHeader: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2 },
  srcSection: { borderRadius: 16, overflow: "hidden", backgroundColor: "rgba(14,12,24,0.92)", borderWidth: 1, borderColor: "rgba(255,255,255,0.07)" },
  tierDot: { width: 6, height: 6, borderRadius: 3 },
  tierTitle: { flex: 1, fontSize: 11, fontFamily: "Cairo_700Bold" },
  tierCount: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 7, borderWidth: 1 },
  tierCountText: { fontSize: 9, fontFamily: "Cairo_700Bold" },

  /* Source row — inside glass card */
  srcRow: { flexDirection: "row", alignItems: "center", gap: 11, paddingHorizontal: 14, paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "rgba(255,255,255,0.05)" },
  srcIcon: { width: 34, height: 34, borderRadius: 11, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  srcNum: { fontSize: 12, fontFamily: "Cairo_800ExtraBold", color: "rgba(255,255,255,0.92)" },
  srcTag: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, backgroundColor: "rgba(255,255,255,0.10)", borderWidth: 1, borderColor: "rgba(255,255,255,0.18)" },
  srcTagText: { fontSize: 10, fontFamily: "Cairo_800ExtraBold", color: "rgba(255,255,255,0.82)", fontVariant: ["tabular-nums"] },
  srcCdn: { fontSize: 10, fontFamily: "Cairo_400Regular", color: "rgba(255,255,255,0.32)", marginTop: 2 },
  srcSubBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, backgroundColor: "rgba(34,197,94,0.12)", borderWidth: 1, borderColor: "rgba(34,197,94,0.28)" },
  srcSubText: { fontSize: 9, fontFamily: "Cairo_700Bold", color: "rgba(134,239,172,0.9)" },
  srcRight: { flexDirection: "row", alignItems: "center", gap: 7 },
  srcQBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 7, borderWidth: 1 },
  srcQText: { fontSize: 9, fontFamily: "Cairo_700Bold" },
  srcPlayBtn: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: "rgba(109,40,217,0.88)", borderRadius: 10, paddingHorizontal: 11, paddingVertical: 6, borderWidth: 1, borderColor: "rgba(167,139,250,0.28)" },
  srcPlayText: { fontSize: 10, fontFamily: "Cairo_800ExtraBold", color: "#fff" },
  srcDlBtn: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: "rgba(34,211,238,0.10)", borderRadius: 10, paddingHorizontal: 9, paddingVertical: 6, borderWidth: 1, borderColor: "rgba(34,211,238,0.30)" },
  srcDlText: { fontSize: 10, fontFamily: "Cairo_800ExtraBold", color: "#22d3ee" },
  tvSrcDlBtn: { minHeight: 42, justifyContent: "center", paddingHorizontal: 14, paddingVertical: 9, borderRadius: 11, gap: 6 },
  tvSrcDlText: { fontSize: 14 },
  tvSrcRow: { minHeight: 74, paddingHorizontal: 16, paddingVertical: 12, gap: 14, borderRadius: 14 },
  tvSrcIcon: { width: 42, height: 42, borderRadius: 12 },
  tvSrcNum: { fontSize: 15 },
  tvSrcTag: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 9 },
  tvSrcTagText: { fontSize: 13 },
  tvSrcSubBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 },
  tvSrcSubText: { fontSize: 12 },
  tvSrcQBadge: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 10 },
  tvSrcQText: { fontSize: 14 },
  tvSrcPlayBtn: { minWidth: 116, minHeight: 42, justifyContent: "center", paddingHorizontal: 14, paddingVertical: 9, borderRadius: 11, gap: 6 },
  tvSrcPlayText: { fontSize: 14 },

  empty: { alignItems: "center", justifyContent: "center", gap: 14, paddingVertical: 60 },
  emptyTitle: { fontSize: 15, fontFamily: "Cairo_700Bold", color: "rgba(255,255,255,0.45)" },
  emptySub: { fontSize: 12, color: "rgba(255,255,255,0.22)", fontFamily: "Cairo_400Regular", textAlign: "center", lineHeight: 20, paddingHorizontal: 24 },
  retryBigBtn: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "rgba(139,92,246,0.15)", borderRadius: 14, borderWidth: 1, borderColor: "rgba(139,92,246,0.28)", paddingHorizontal: 20, paddingVertical: 11 },
  retryBigText: { fontSize: 13, fontFamily: "Cairo_700Bold", color: "#c4b5fd" },

  searchingWrap: { alignItems: "center", gap: 14, paddingVertical: 40 },
  searchingText: { fontSize: 12, color: "rgba(255,255,255,0.32)", fontFamily: "Cairo_400Regular", textAlign: "center" },

  /* Subtitle language toggle */
  subLangRow: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "rgba(14,12,28,0.80)", borderRadius: 14, borderWidth: 1, borderColor: "rgba(255,255,255,0.08)", paddingHorizontal: 14, paddingVertical: 10 },
  subLangLabel: { color: "rgba(255,255,255,0.50)", fontFamily: "Cairo_700Bold", fontSize: 12, marginEnd: 4, flex: 1 },
  subLangBtn: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 20, backgroundColor: "rgba(255,255,255,0.06)", borderWidth: 1, borderColor: "rgba(255,255,255,0.10)" },
  subLangBtnActive: { backgroundColor: "rgba(139,92,246,0.25)", borderColor: "rgba(139,92,246,0.60)" },
  subLangText: { color: "rgba(255,255,255,0.45)", fontFamily: "Cairo_700Bold", fontSize: 12 },
  subLangTextActive: { color: "#c4b5fd" },

  /* EZV Player */
  ezvBtn:       { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, marginHorizontal: 16, marginTop: 4, marginBottom: 4, paddingVertical: 14, borderRadius: 14, backgroundColor: "rgba(124,58,237,0.15)", borderWidth: 1, borderColor: "rgba(139,92,246,0.32)" },
  ezvBtnText:   { fontSize: 14, fontFamily: "Cairo_700Bold", color: "#c4b5fd" },
  ezvBadge:     { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 8, backgroundColor: "rgba(139,92,246,0.22)", borderWidth: 1, borderColor: "rgba(139,92,246,0.38)" },
  ezvBadgeText: { fontSize: 9, fontFamily: "Cairo_700Bold", color: "rgba(196,181,253,0.85)" },
});
