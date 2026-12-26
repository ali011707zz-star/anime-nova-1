import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  View, Text, Image, ScrollView, StyleSheet,
  Platform, Dimensions, Animated, Easing, ActivityIndicator, Alert, I18nManager, InteractionManager,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { ServerSkeletonList, SmoothServerGroup, SmoothServerRow, useSmoothServerListLayout } from "@/components/SmoothServerReveal";
import { LinearGradient } from "expo-linear-gradient";
import { HiddenResolverWebView, ResolvedStream } from "@/components/HiddenResolverWebView";
import { RiftPlayer, PlayerSource } from "@/components/RiftPlayer";
import AnimHlsPlayer, { AnimHlsSource } from "@/components/AnimHlsPlayer";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getBaseUrl } from "@/utils/api";
import { getWatchContentId, useApp } from "@/context/AppContext";
import { isTvDevice, tvFocusStyle, TvPressable as Pressable, useTvMetrics } from "@/utils/tv";
import { secureFetch, secureStreamFetch } from "@/utils/secureApi";
import { startMobileWatchAnalytics } from "@/utils/analytics";
import { ensureWatchAccess } from "@/utils/adPolicy";
import { RewardedAdPrompt } from "@/components/RewardedAdPrompt";
import { useWatchPlayerOrientation } from "@/utils/watchOrientation";
import { buildHybridPlayerSource, buildVpsProxyFallbackUrl, isOwnVpsProxyUrl } from "@/utils/hybridStreamLogic.mjs";
import { currentQualityCapHeight } from "@/utils/qualityPolicy";
import { reportPlaybackTelemetry } from "@/utils/playbackTelemetry";
import { parseQualityHeight, pickDefaultHeight } from "@/utils/qualityPolicyLogic.mjs";

const { width: W, height: H } = Dimensions.get("window");

/* ── Types ── */
type Quality = "1080p FHD" | "720p HD" | "360p SD";
type Screen = "picker" | "native" | "external" | "embed" | "webplayer";

interface AnimSrc {
  url?: string;
  directUrl?: string;
  proxyUrl?: string;
  label?: string;
  subtitleUrl?: string;
  status?: string;
  tier?: string;
  isEmbed?: boolean;
  site?: string;
  directType?: string;  // "hls" | "mp4" — used to filter on web
  /** Referer/Origin headers مطلوبة للـ CDN — مُعادة من الخادم مباشرةً */
  headers?: Record<string, string>;
}

/* ── مواقع محمية بـ Cloudflare يفشل الخادم (VPS) باستخراج فيديوها ثابتاً —
   نحاول أولاً حلّها عبر WebView مخفي (JS ينفَّذ فعلياً + IP الجهاز) قبل عرض
   بطاقة "يحتاج تطبيق أصلي" ── */
const WEBVIEW_RESOLVE_SITES = new Set(["faselhd_db", "mycima", "anime3rb", "starcima_ar"]);
function needsHiddenResolve(s: AnimSrc): boolean {
  return !!s.isEmbed && !!s.site && WEBVIEW_RESOLVE_SITES.has(s.site) && Platform.OS !== "web";
}

const QUALITY_STYLE: Record<Quality, { dot: string; badge: string; border: string; text: string; label: string }> = {
  "1080p FHD": { dot: "#D4AF37", badge: "rgba(212,175,55,0.10)", border: "rgba(212,175,55,0.26)", text: "#E6C76B", label: "جودة عالية جداً · FHD 1080" },
  "720p HD":   { dot: "#E4E6EB", badge: "rgba(255,255,255,0.07)", border: "rgba(255,255,255,0.16)", text: "#E4E6EB", label: "جودة عالية · HD 720" },
  "360p SD":   { dot: "#94a3b8", badge: "rgba(148,163,184,0.07)", border: "rgba(148,163,184,0.16)", text: "rgba(148,163,184,0.70)", label: "جودة متوسطة · SD 360" },
};
const Q_SHORT: Record<Quality, string> = { "1080p FHD": "FHD", "720p HD": "HD", "360p SD": "SD" };
const TIER_RANK: Record<Quality, number> = { "1080p FHD": 3, "720p HD": 2, "360p SD": 1 };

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

function getSrcQuality(src: AnimSrc): Quality {
  const tierStr = (src.tier || "").toLowerCase();
  const lbl = (src.label || "").toLowerCase();
  const url = (src.proxyUrl || src.directUrl || src.url || "").toLowerCase();

  if (tierStr.includes("1080") || tierStr.includes("fhd")) return "1080p FHD";
  if (tierStr.includes("720") || tierStr.includes("hd")) return "720p HD";
  if (tierStr.includes("360") || tierStr.includes("sd")) return "360p SD";

  if (lbl.includes("1080") || lbl.includes("fhd") || lbl.includes("4k")) return "1080p FHD";
  if (lbl.startsWith("vyla") || lbl.startsWith("starcima") || lbl.startsWith("videasy") ||
      lbl.startsWith("vidlink") || lbl.startsWith("aflaam") || lbl.startsWith("arabseed") ||
      lbl.startsWith("seepanel") || lbl.startsWith("lordflix") || lbl.startsWith("topcinem") ||
      lbl.startsWith("stardima") || lbl.startsWith("nflixmovies") || lbl.startsWith("vidbolt")) return "1080p FHD";

  if (url.includes("hls-proxy")) return "720p HD";
  if (url.includes(".mp4") || url.includes("video-proxy")) return "720p HD";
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
        <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: "rgba(255,255,255,0.12)", alignItems: "center", justifyContent: "center" }}>
          <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: "rgba(255,255,255,0.28)" }} />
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
      <View style={[StyleSheet.absoluteFill, { borderRadius: 18, borderWidth: 2, borderColor: "rgba(255,255,255,0.10)" }]} />
      <Animated.View style={[StyleSheet.absoluteFill, { borderRadius: 18, borderWidth: 2, borderColor: "transparent", borderTopColor: "#F4F5F8", borderRightColor: "rgba(255,255,255,0.28)", transform: [{ rotate }] }]} />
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
function getAnimSrcKey(s: AnimSrc): string {
  return s.proxyUrl || s.directUrl || s.url || s.site || "";
}

function SrcRow({ src, idx, isBusy, onPlay }: { src: AnimSrc; idx: number; isBusy?: boolean; onPlay: (s: AnimSrc) => void }) {
  const q = getSrcQuality(src);
  const qs = QUALITY_STYLE[q];
  const { tv: tvMode } = useTvMetrics();
  const label = src.label || `مصدر ${idx + 1}`;
  const isEmbed = isEmbedSrc(src);
  const tag = getAnimTag(label);
  const hasSub = !!src.subtitleUrl;
  const isFailed = src.status === "fail";

  return (
    <Pressable onPress={() => onPlay(src)} disabled={isBusy} focusable={tvMode}
      style={({ focused }) => [w.srcRow, tvMode && w.tvSrcRow, isFailed && { opacity: 0.6 }, tvMode && tvFocusStyle(focused)]}
      accessibilityRole="button"
      accessibilityLabel={`تشغيل سيرفر ${idx + 1} بجودة ${Q_SHORT[q]}`}>
      <View style={[w.srcIcon, tvMode && w.tvSrcIcon, { backgroundColor: qs.badge, borderColor: qs.border }]}>
        <Ionicons name={isEmbed ? "tv" : "play-circle"} size={tvMode ? 24 : 14} color={qs.text} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Text style={[w.srcNum, tvMode && w.tvSrcNum, isFailed && { color: "#f87171" }]}>سيرفر {idx + 1}</Text>
          <View style={[w.srcTag, tvMode && w.tvSrcTag]}><Text style={[w.srcTagText, tvMode && w.tvSrcTagText]}>{tag}</Text></View>
          {hasSub && <View style={[w.srcSubBadge, tvMode && w.tvSrcSubBadge]}><Text style={[w.srcSubText, tvMode && w.tvSrcSubText]}>ترجمة</Text></View>}
        </View>
      </View>
      <View style={w.srcRight}>
        <View style={[w.srcQBadge, tvMode && w.tvSrcQBadge, { backgroundColor: qs.badge, borderColor: qs.border }]}>
          <Text style={[w.srcQText, tvMode && w.tvSrcQText, { color: qs.text }]}>{Q_SHORT[q]}</Text>
        </View>
        <View style={[w.srcPlayBtn, tvMode && w.tvSrcPlayBtn]}>
          {isBusy ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <>
              <Ionicons name="play" size={tvMode ? 18 : 10} color="#fff" />
              <Text style={[w.srcPlayText, tvMode && w.tvSrcPlayText]}>{isFailed ? "أعد المحاولة" : "تشغيل"}</Text>
            </>
          )}
        </View>
      </View>
    </Pressable>
  );
}

/* ══════════════════════════════════════════════════════════════ */
export default function AnimationWatchScreen() {
  const params = useLocalSearchParams<{
    id: string; type: string; ep: string; season: string; title: string; poster: string; etitle?: string; autoplay?: string; totalEps?: string; autoSite?: string; autoQuality?: string;
  }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { tv: tvMode } = useTvMetrics();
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
  const autoPlayRequested = params.autoplay === "1";
  const autoSite = params.autoSite ? decodeURIComponent(params.autoSite) : "";
  const autoQuality = params.autoQuality ? decodeURIComponent(params.autoQuality) : "";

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
  const [resolvingSrc, setResolvingSrc] = useState<AnimSrc | null>(null);
  const [busySrcKey, setBusySrcKey] = useState<string | null>(null);
  const [resumeTime, setResumeTime] = useState(0);
  const [globalArSubUrl, setGlobalArSubUrl] = useState<string | undefined>();
  const [globalEnSubUrl, setGlobalEnSubUrl] = useState<string | undefined>();
  const [subLang, setSubLang] = useState<"ar" | "en" | "off">("ar");
  /* مصادر مجمَّدة: تُجمَّد لحظة دخول التشغيل — تمنع SSE الجديدة من تغيير ترتيب المصادر أثناء التشغيل */
  const [frozenSources, setFrozenSources] = useState<PlayerSource[]>([]);
  /* تُقرأ من الإعدادات عند التهيئة */
  const subPrefLoadedRef = useRef(false);

  const abortRef         = useRef<AbortController | null>(null);
  const { addToHistory } = useApp();
  const lastSaveTs       = useRef(0);
  const lastCloudSaveTs  = useRef(0);
  const startedHistoryKeyRef = useRef<string>("");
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
    const isFirstPlayback = t > 0 && startedHistoryKeyRef.current !== progressKey;
    if (isFirstPlayback) startedHistoryKeyRef.current = progressKey;
    if (!isFirstPlayback && now - lastSaveTs.current < 5000) return;
    lastSaveTs.current = now;
    if (t > 3) AsyncStorage.setItem(progressKey, String(Math.floor(t))).catch(() => {});
    if ((isFirstPlayback || t > 3) && tmdbId && (isFirstPlayback || now - lastCloudSaveTs.current >= 15000)) {
      lastCloudSaveTs.current = now;
      const animKey = `${type === "movie" ? "movie" : "tv"}:${tmdbId}`;
      void addToHistory({
        animeId: getWatchContentId("animation", animKey),
        ep: Math.max(1, Number(ep) || 1),
        season: Math.max(1, Number(season) || 1),
        totalEps: totalEps > 0 ? totalEps : undefined,
        contentKind: "animation",
        contentKey: animKey,
        seasonLabel: type === "movie" ? "الفيلم" : `الموسم ${season}`,
        title: titleStr || "أنيميشن مدبلج",
        english: titleStr || "Animation",
        thumbnail: posterUrl || "",
        position: Math.max(1, Math.floor(t)),
        updatedAt: now,
      }).catch(() => {});
    }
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
    }
  }, [progressKey, tmdbId, type, ep, season, totalEps, titleStr, posterUrl, addToHistory]);

  /* ── SSE fetch ── */
  const fetchSources = useCallback(async () => {
    if (!tmdbId) return;
    autoPlayFiredRef.current = false;
    setLoading(true);
    setSources([]);
    seenKeys.current.clear();
    setResolvingSrc(null);
    setBusySrcKey(null);
    setScreen("picker");

    abortRef.current?.abort();
    abortRef.current = new AbortController();
    const myAbort = abortRef.current;
    /* شبكة صمّاء (انقطاع اتصال بدون خطأ/بدون "done") تُبقي الشاشة عالقة للأبد —
       مهلة أمان من طرف العميل مستقلة عن الـ 30s الخاصة بالسيرفر */
    const clientTimeout = setTimeout(() => myAbort.abort(), 40_000);

    const base = getBaseUrl();
    const url = `${base}/api/animation/sources-stream?title=${encodeURIComponent(titleStr)}&type=${type}&id=${tmdbId}&ep=${ep}&season=${season}`;
    const freshSrcs: AnimSrc[] = []; // تتبع المصادر الجديدة من SSE لحفظها

    try {
      const response = await secureStreamFetch(url, {
        signal: abortRef.current.signal as any,
      });
      if (!response.ok) {
        setLoading(false);
        setScreen("picker");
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
              freshSrcs.push(src);

              /* حد أقصى 20 مصدر — يمنع تراكم مئات المصادر من SSE stream */
              setSources(prev => prev.length >= 20 ? prev : [...prev, src]);

              /* عرض المصدر فقط؛ التشغيل يبدأ بعد ضغط المستخدم على البطاقة */

            } else if (isDone) {
              setLoading(false);
              setSources(prev => {
                
                if (animSrcCacheKey && freshSrcs.length > 0) {
                  AsyncStorage.setItem(animSrcCacheKey, JSON.stringify({ sources: freshSrcs, ts: Date.now() })).catch(() => {});
                }
                return prev;
              });
            }
          } catch {}
        }
      }
    } catch (e: any) {
      if (e?.name !== "AbortError") {
        setLoading(false);
        setScreen("picker");
      } else {
        /* AbortError من مهلة الأمان (40s) — لا تترك الشاشة عالقة، انتقل لـ picker */
        setLoading(false);
        setScreen("picker");
      }
    } finally {
      clearTimeout(clientTimeout);
      setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tmdbId, type, ep, season, titleStr, animSrcCacheKey]);

  /* تشغيل تلقائي: كشط المصادر فور فتح الشاشة */
  useEffect(() => {
    fetchSources();
    return () => abortRef.current?.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tmdbId, type, ep, season]);

  const pickerOpenedAtRef = useRef(Date.now());
  useEffect(() => {
    if (screen === "picker") {
      pickerOpenedAtRef.current = Date.now();
    }
  }, [screen, tmdbId, ep, season]);

  /* ── Resolve and play only the selected source ── */
  const playSrc = useCallback(async (src: AnimSrc) => {
    const playStartedAt = Date.now();
    if (tvMode && Date.now() - pickerOpenedAtRef.current < 750) return;
    const key = getAnimSrcKey(src);
    setResolvingSrc(null);
    setBusySrcKey(key);
    if (!(await ensureWatchAccess())) {
      setBusySrcKey(null);
      return;
    }
    let next = src;
    if (src.site && !src.isEmbed) {
      try {
        const response = await secureFetch(`${getBaseUrl()}/api/animation/source-resolve`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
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
        setSources(prev => prev.map(item => item.site === src.site ? { ...item, ...next } : item));
      } catch {
        reportPlaybackTelemetry({ event: "fail", section: "animation", site: src.site, quality: getSrcQuality(src), ms: Date.now() - playStartedAt, outcome: "resolve-fail" });
        setBusySrcKey(null);
        setSources(prev => prev.map(item => item.site === src.site ? { ...item, status: "fail" } : item));
        setScreen("picker");
        return;
      }
    }
    setPlayingSrc(next);
    reportPlaybackTelemetry({ event: "start", section: "animation", site: next.site, quality: getSrcQuality(next), ms: Date.now() - playStartedAt, outcome: "resolved" });
    if (isDirectPlayable(next)) {
      setBusySrcKey(null);
      /* WebView+hls.js: الجهاز يجلب segments مباشرةً بـ IP سكني → لا حجب CDN */
      setScreen("webplayer");
      return;
    }
    if (needsHiddenResolve(next)) {
      /* استخراج صامت عبر WebView مخفي داخل المنتقي دون شاشات تحميل منبثقة */
      setResolvingSrc(next);
      return;
    }
    setBusySrcKey(null);
    if (Platform.OS === "web") {
      setScreen("embed");
      return;
    }
    setSources(prev => prev.map(item => getAnimSrcKey(item) === key ? { ...item, status: "fail" } : item));
    setPlayingSrc(null);
    setScreen("picker");
  }, [titleStr, type, tmdbId, season, ep, tvMode]);

  /* اختيار من لوحة الحلقات: انتقال مباشر مع تفضيل نفس موقع/جودة السيرفر. */
  const selectAnimationEpisode = useCallback((targetEp: number) => {
    if (type === "movie" || targetEp < 1 || (totalEps > 0 && targetEp > totalEps)) return;
    const t = encodeURIComponent(titleStr);
    const p = encodeURIComponent(posterUrl);
    const site = playingSrc?.site ? `&autoSite=${encodeURIComponent(playingSrc.site)}` : "";
    const quality = playingSrc ? `&autoQuality=${encodeURIComponent(getSrcQuality(playingSrc))}` : "";
    router.replace(
      `/animation/watch?id=${tmdbId}&type=${type}&ep=${targetEp}&season=${season}&totalEps=${totalEps}&title=${t}&poster=${p}&autoplay=1${site}${quality}` as any,
    );
  }, [type, totalEps, titleStr, posterUrl, playingSrc, tmdbId, season, router]);

  const autoPlayWaitStartedRef = useRef(0);
  useEffect(() => {
    if (!autoPlayRequested || autoPlayFiredRef.current || screen !== "picker" || sources.length === 0) return;
    // Previous server first: sources stream in arrival order, so firing on
    // the first arrival used to play a random server instead of the one the
    // user was watching. Wait briefly for autoSite, then fall back.
    if (autoSite && !sources.some((src) => src.site === autoSite) && loading) {
      if (!autoPlayWaitStartedRef.current) autoPlayWaitStartedRef.current = Date.now();
      if (Date.now() - autoPlayWaitStartedRef.current < 6000) {
        const retry = setTimeout(() => setSources((prev) => [...prev]), 700);
        return () => clearTimeout(retry);
      }
    }
    const direct = sources.filter((src) => isDirectPlayable(src));
    const defaultHeight = pickDefaultHeight(
      direct.map((src) => parseQualityHeight(getSrcQuality(src)) || 0),
      currentQualityCapHeight(),
    );
    const matched =
      sources.find((src) => autoSite && src.site === autoSite && (!autoQuality || getSrcQuality(src) === autoQuality)) ||
      sources.find((src) => autoSite && src.site === autoSite) ||
      direct.find((src) => parseQualityHeight(getSrcQuality(src)) === defaultHeight) ||
      direct[0] ||
      sources[0];
    if (!matched) return;
    const timer = setTimeout(() => {
      if (autoPlayFiredRef.current) return;
      autoPlayFiredRef.current = true;
      void playSrc(matched);
    }, tvMode ? 850 : 60);
    return () => clearTimeout(timer);
  }, [autoPlayRequested, autoSite, autoQuality, screen, sources, playSrc, tvMode, loading]);

  /* ── نتيجة استخراج WebView المخفي ── */
  const handleHiddenResolved = useCallback((stream: ResolvedStream) => {
    const baseSrc = resolvingSrc || playingSrc;
    setResolvingSrc(null);
    setBusySrcKey(null);
    if (!baseSrc) return;
    const base = getBaseUrl();
    const preservedProxy = buildVpsProxyFallbackUrl({
      directUrl: stream.url,
      existingProxyUrl: resolveUrl(baseSrc.proxyUrl || baseSrc.url, base),
      referer: stream.headers?.Referer || stream.headers?.referer || baseSrc.headers?.Referer,
      baseUrl: base,
      contentType: stream.type,
    }) || undefined;
    const updated: AnimSrc = {
      ...baseSrc,
      directUrl: stream.url,
      url: stream.url,
      proxyUrl: preservedProxy,
      isEmbed: false,
      headers: stream.headers || baseSrc.headers,
      directType: stream.type,
      status: "ok",
    };
    const key = getAnimSrcKey(baseSrc);
    setSources(prev => {
      const idx = prev.findIndex(item => getAnimSrcKey(item) === key);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = updated;
        return copy;
      }
      return [updated, ...prev];
    });
    setPlayingSrc(updated);
    setScreen("native");
  }, [playingSrc, resolvingSrc]);

  const handleHiddenFailed = useCallback(() => {
    const failedTarget = resolvingSrc || playingSrc;
    setResolvingSrc(null);
    setBusySrcKey(null);
    if (Platform.OS === "web") {
      setScreen("embed");
      return;
    }
    if (failedTarget) {
      const key = getAnimSrcKey(failedTarget);
      setSources(prev => prev.map(item => getAnimSrcKey(item) === key ? { ...item, status: "fail" } : item));
    }
    setPlayingSrc(null);
    setScreen("picker");
  }, [playingSrc, resolvingSrc]);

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
    "1080p FHD": directSrcs.filter(s => getSrcQuality(s) === "1080p FHD"),
    "720p HD":   directSrcs.filter(s => getSrcQuality(s) === "720p HD"),
    "360p SD":   directSrcs.filter(s => getSrcQuality(s) === "360p SD"),
  }), [directSrcs]);

  /* ── AnimHlsPlayer sources (WebView+hls.js) ──
     الجهاز يجلب الـ segments مباشرةً بـ IP سكني → CDN يسمح بدل حجب VPS datacenter.
     نُفضّل directUrl (CDN خام) على proxyUrl (VPS) — unwrapProxyUrl يستخرج الرابط الخام. ── */
  const animHlsSourcesForWebPlayer = useMemo((): AnimHlsSource[] => {
    const base = getBaseUrl();
    const activeSubUrl = subLang === "ar" ? globalArSubUrl : subLang === "en" ? globalEnSubUrl : undefined;
    return directSrcs.map(s => {
      /* نفضّل directUrl (CDN خام) — proxyUrl مشفَّر ولا يمكن فك تشفيره على الموبايل.
         إذا لم يوجد directUrl نستخدم url الذي قد يكون proxyUrl — سيفشل من VPS IP
         لكن قد ينجح من IP الجهاز (residential). */
      const rawUrl = resolveUrl(s.directUrl || s.url || "", base);
      const dormantProxy = buildVpsProxyFallbackUrl({
        directUrl: rawUrl,
        existingProxyUrl: resolveUrl(s.proxyUrl || s.url, base),
        referer: s.headers?.Referer || s.headers?.referer,
        baseUrl: base,
        contentType: s.directType,
        site: s.site,
      }) || undefined;
      const resolvedSubUrl = s.subtitleUrl ? resolveUrl(s.subtitleUrl, base) : activeSubUrl;
      return {
        url: rawUrl,
        ...(dormantProxy && dormantProxy !== rawUrl ? { proxyUrl: dormantProxy } : {}),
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
      const proxyCandidate = resolveUrl(s.proxyUrl || s.url || "", base);
      const rawDirect = s.directUrl && !isOwnVpsProxyUrl(s.directUrl) ? resolveUrl(s.directUrl, base) : null;
      const primaryUrl = rawDirect || proxyCandidate;
      const cdnHeaders = s.headers && Object.keys(s.headers).length > 0 ? s.headers : undefined;
      return buildHybridPlayerSource({
        url: primaryUrl,
        existingProxyUrl: proxyCandidate && proxyCandidate !== primaryUrl ? proxyCandidate : undefined,
        headers: isOwnVpsProxyUrl(primaryUrl) ? undefined : cdnHeaders,
        referer: cdnHeaders?.Referer || cdnHeaders?.referer,
        baseUrl: base,
        contentType: s.directType === "mp4" ? "progressive" : (s.directType === "hls" ? "hls" : undefined),
        site: s.site,
        label: lbl || "مصدر",
        quality: getSrcQuality(s) as PlayerSource["quality"],
        subtitleUrl: resolvedSubUrl,
      });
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

  const hasReturnedFromPlayerRef = useRef(false);
  /* ── Handle back ── */
  const handleBack = useCallback(() => {
    if (screen === "native" || screen === "embed" || screen === "webplayer") {
      hasReturnedFromPlayerRef.current = true;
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
      router.replace("/(tabs)/animations" as any);
    }
  }, [screen, tmdbId, type, season, router, progressKey]);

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
        totalEps={type !== "movie" ? totalEps || undefined : undefined}
        posterUrl={posterUrl || undefined}
        onEpisodeSelect={type !== "movie" ? selectAnimationEpisode : undefined}
        episodeTitle={epTitle}
        initialPosition={resumeTime}
        onBack={() => {
          hasReturnedFromPlayerRef.current = true;
          const cur = lastTimeRef.current;
          setScreen("picker");
          InteractionManager.runAfterInteractions(() => {
            if (cur > 3) {
              setResumeTime(Math.floor(cur));
              AsyncStorage.setItem(progressKey, String(Math.floor(cur))).catch(() => {});
            }
            handleTimeUpdate(cur);
          });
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
        onNextEpisode={canGoNextEpisode ? () => {
          const t = encodeURIComponent(titleStr);
          const p = encodeURIComponent(posterUrl);
          const site = playingSrc?.site ? `&autoSite=${encodeURIComponent(playingSrc.site)}` : "";
          const quality = playingSrc ? `&autoQuality=${encodeURIComponent(getSrcQuality(playingSrc))}` : "";
          router.replace(`/animation/watch?id=${tmdbId}&type=${type}&ep=${ep + 1}&season=${season}&totalEps=${totalEps}&title=${t}&poster=${p}${tvMode ? "" : "&autoplay=1"}${site}${quality}` as any);
        } : undefined}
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
      ? (playingSrc.proxyUrl || playingSrc.directUrl || playingSrc.url || "")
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
         totalEps={type !== "movie" ? totalEps || undefined : undefined}
        posterUrl={posterUrl || undefined}
        onEpisodeSelect={type !== "movie" ? selectAnimationEpisode : undefined}
        initialPosition={resumeTime}
        onToggleOrientation={onToggleOrientation}
        onBack={() => {
          hasReturnedFromPlayerRef.current = true;
          const cur = lastTimeRef.current;
          setScreen("picker");
          InteractionManager.runAfterInteractions(() => {
            if (cur > 3) {
              setResumeTime(Math.floor(cur));
              AsyncStorage.setItem(progressKey, String(Math.floor(cur))).catch(() => {});
            }
            handleTimeUpdate(cur);
          });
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
        onNextEpisode={canGoNextEpisode ? () => {
          const t = encodeURIComponent(titleStr);
          const p = encodeURIComponent(posterUrl);
          const site = playingSrc?.site ? `&autoSite=${encodeURIComponent(playingSrc.site)}` : "";
          const quality = playingSrc ? `&autoQuality=${encodeURIComponent(getSrcQuality(playingSrc))}` : "";
          router.replace(`/animation/watch?id=${tmdbId}&type=${type}&ep=${ep + 1}&season=${season}&totalEps=${totalEps}&title=${t}&poster=${p}&autoplay=1${site}${quality}`);
        } : undefined}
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
        <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: "rgba(255,255,255,0.10)", alignItems: "center", justifyContent: "center" }}>
          <Ionicons name="play-circle-outline" size={42} color="rgba(244,245,248,0.86)" />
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

  /* ═══════════════════ EMBED / WebView ═══════════════════ */
  if (screen === "embed" && playingSrc && Platform.OS === "web") {
    return (
      <View style={[w.container, { alignItems: "center", justifyContent: "center", gap: 16 }]}>
        <Pressable onPress={() => setScreen("picker")} style={[w.videoBackBtn, { position: "absolute", top: topPad + 4, right: 12 }]}>
          <Ionicons name="arrow-back" size={18} color="#fff" style={{ transform: [{ scaleX: -1 }] }} />
        </Pressable>
        <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: "rgba(255,255,255,0.10)", alignItems: "center", justifyContent: "center" }}>
          <Ionicons name="tv-outline" size={36} color="rgba(244,245,248,0.80)" />
        </View>
        <Text style={{ color: "#fff", fontFamily: "Cairo_700Bold", fontSize: 16, textAlign: "center" }}>
          {playingSrc?.directType === "hls" ? "بث HLS يحتاج التطبيق الأصلي" : "هذا المصدر يحتاج التطبيق الأصلي"}
        </Text>
        <Pressable onPress={() => setScreen("picker")} style={{ marginTop: 4 }}>
          <Text style={{ color: "rgba(255,255,255,0.35)", fontFamily: "Cairo_400Regular", fontSize: 13 }}>العودة للمصادر</Text>
        </Pressable>
      </View>
    );
  }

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
                onPress={() => {
                  if (!canGoNextEpisode) return;
                  const t = encodeURIComponent(titleStr);
                  const p = encodeURIComponent(posterUrl);
                  router.replace(`/animation/watch?id=${tmdbId}&type=${type}&ep=${ep + 1}&season=${season}&totalEps=${totalEps}&title=${t}&poster=${p}`);
                }}
                style={[w.epNavBtn, w.epNavBtnNext, !canGoNextEpisode && { opacity: 0.22 }]}
              >
                <Text style={[w.epNavText, { color: "#F4F4F6" }]}>التالية</Text>
                <Ionicons name="chevron-back" size={12} color="#F4F4F6" />
              </Pressable>
            </>
          )}
          {loading
            ? <ActivityIndicator color="#F4F5F8" size="small" />
            : <Pressable onPress={fetchSources} style={w.retryBtn}>
                <Ionicons name="refresh" size={13} color="#F4F5F8" />
              </Pressable>
          }
        </View>
      </View>

      <ScrollView
        focusable={false}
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
              <Ionicons name="film" size={26} color="rgba(244,245,248,0.55)" />
            </View>
          )}
          <View style={w.infoMeta}>
            <Text style={w.infoTitle} numberOfLines={2}>{titleStr || "—"}</Text>
            <View style={w.infoEpRow}>
              <View style={w.infoEpBadge}>
                <Ionicons name={type === "movie" ? "film" : "tv"} size={10} color="#E4E6EB" />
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
                <ActivityIndicator color="#F4F5F8" size="small" style={{ transform: [{ scale: 0.75 }] }} />
                <Text style={w.loadingBarText}>جاري جلب المصادر…</Text>
              </View>
            )}
          </View>
        </View>

        {/* Comments button */}
        <Pressable onPress={() => router.push(`/comments?tmdbId=${tmdbId}&ep=${type !== "movie" ? ep : undefined}&title=${encodeURIComponent(titleStr || "")}` as any)} style={w.commentsBtn}>
          <Ionicons name="chatbubble-ellipses" size={15} color="rgba(244,245,248,0.92)" />
          <Text style={w.commentsBtnText}>التعليقات</Text>
          <Ionicons name="chevron-forward" size={13} color="rgba(244,245,248,0.65)" />
        </Pressable>


        {loading && totalDirect === 0 && embedSrcs.length === 0 && (
          <ServerSkeletonList rows={3} label="جارٍ تجهيز السيرفرات المتاحة…" />
        )}

        {/* Sources — grouped by quality */}
        {(["1080p FHD", "720p HD", "360p SD"] as Quality[]).map((tier, tIdx) => {
          const srcs = grouped[tier];
          if (!srcs.length) return null;
          const qs = QUALITY_STYLE[tier];
          return (
            <SmoothServerGroup key={tier} index={tIdx} tvMode={tvMode} animate={!hasReturnedFromPlayerRef.current} style={w.tierSection}>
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
                  return (
                    <SmoothServerRow key={idx} index={i} tvMode={tvMode} animate={!hasReturnedFromPlayerRef.current}>
                      <SrcRow src={src} idx={idx} isBusy={busySrcKey === getAnimSrcKey(src)} onPlay={playSrc} />
                    </SmoothServerRow>
                  );
                })}
              </View>
            </SmoothServerGroup>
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
                return <SrcRow key={idx} src={src} idx={idx} isBusy={busySrcKey === getAnimSrcKey(src)} onPlay={playSrc} />;
              })}
            </View>
          </View>
        )}

        {/* EZV Player button removed */}

        {/* Empty state */}
        {!loading && totalDirect === 0 && totalEmbed === 0 && (
          <View style={w.empty}>
            <Ionicons name="search" size={48} color="rgba(255,255,255,0.45)" />
            <Text style={w.emptyTitle}>لا توجد مصادر متاحة</Text>
            <Text style={w.emptySub}>
              {type === "tv"
                ? "قد لا يتوفر هذا المسلسل في مصادرنا حالياً."
                : "قد لا يتوفر هذا الفيلم في مصادرنا حالياً."}
            </Text>
            <Pressable onPress={fetchSources} style={w.retryBigBtn}>
              <Ionicons name="refresh" size={16} color="#F4F4F6" />
              <Text style={w.retryBigText}>إعادة المحاولة</Text>
            </Pressable>
          </View>
        )}

        {/* "Still searching..." message while loading */}
        {loading && totalDirect === 0 && (
          <View style={w.searchingWrap}>
            <Ionicons name="hourglass" size={32} color="rgba(244,245,248,0.55)" />
            <Text style={w.searchingText}>لا تزال المصادر تُجمَع، انتظر قليلاً…</Text>
          </View>
        )}
      </ScrollView>
      {resolvingSrc && getPlayUrl(resolvingSrc) ? (
        <View style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}>
          <HiddenResolverWebView
            pageUrl={getPlayUrl(resolvingSrc)}
            refererOverride={resolvingSrc.headers?.Referer}
            onResolved={handleHiddenResolved}
            onFailed={handleHiddenFailed}
          />
        </View>
      ) : null}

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
  loadEpBadge: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "rgba(255,255,255,0.10)", borderRadius: 10, borderWidth: 1, borderColor: "rgba(255,255,255,0.22)", paddingHorizontal: 14, paddingVertical: 6 },
  loadEpBadgeText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: "#F4F4F6" },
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
  epNavBtnNext: { backgroundColor: "rgba(255,255,255,0.10)", borderColor: "rgba(255,255,255,0.24)" },
  epNavText: { fontSize: 10, fontFamily: "Cairo_700Bold", color: "rgba(255,255,255,0.75)" },
  retryBtn: { width: 32, height: 32, borderRadius: 10, backgroundColor: "rgba(255,255,255,0.09)", borderWidth: 1, borderColor: "rgba(255,255,255,0.20)", alignItems: "center", justifyContent: "center" },
  commentsBtn: { alignSelf: "flex-end", flexDirection: I18nManager.isRTL ? "row" : "row-reverse", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: "rgba(255,255,255,0.08)", borderWidth: 1, borderColor: "rgba(255,255,255,0.18)" },
  commentsBtnText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: "rgba(196,181,253,0.92)" },

  pickerContent: { padding: 14, paddingBottom: 100, gap: 12 },
  tvPickerContent: { paddingHorizontal: 56, paddingTop: 24, gap: 20 },

  /* ── Info card ── */
  infoCard: { flexDirection: I18nManager.isRTL ? "row" : "row-reverse", alignItems: "flex-start", gap: 14, backgroundColor: "rgba(15,12,28,0.80)", borderRadius: 18, borderWidth: 1, borderColor: "rgba(255,255,255,0.10)", padding: 14 },
  infoPosterWrap: { width: 72, height: 102, position: "relative", alignItems: "center", justifyContent: "center" },
  infoPosterGlow: { position: "absolute", width: 80, height: 110, borderRadius: 20, backgroundColor: "rgba(109,40,217,0.28)" },
  infoPoster: { width: 72, height: 102, borderRadius: 12, borderWidth: 1, borderColor: "rgba(255,255,255,0.22)" },
  infoPosterPlaceholder: { backgroundColor: "rgba(255,255,255,0.06)", alignItems: "center", justifyContent: "center" },
  infoMeta: { flex: 1, gap: 8, paddingTop: 2 },
  infoTitle: { fontSize: 15, fontFamily: "Cairo_800ExtraBold", color: "#fff", textAlign: "right", lineHeight: 22 },
  infoEpRow: { flexDirection: I18nManager.isRTL ? "row" : "row-reverse", gap: 8, flexWrap: "wrap" },
  infoEpBadge: { flexDirection: I18nManager.isRTL ? "row" : "row-reverse", alignItems: "center", gap: 5, backgroundColor: "rgba(255,255,255,0.12)", borderRadius: 8, borderWidth: 1, borderColor: "rgba(255,255,255,0.22)", paddingHorizontal: 10, paddingVertical: 5 },
  infoEpText: { fontSize: 11, fontFamily: "Cairo_700Bold", color: "#F4F4F6" },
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
  retryBigBtn: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "rgba(255,255,255,0.10)", borderRadius: 14, borderWidth: 1, borderColor: "rgba(255,255,255,0.22)", paddingHorizontal: 20, paddingVertical: 11 },
  retryBigText: { fontSize: 13, fontFamily: "Cairo_700Bold", color: "#F4F4F6" },

  searchingWrap: { alignItems: "center", gap: 14, paddingVertical: 40 },
  searchingText: { fontSize: 12, color: "rgba(255,255,255,0.32)", fontFamily: "Cairo_400Regular", textAlign: "center" },

  /* Subtitle language toggle */
  subLangRow: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "rgba(14,12,28,0.80)", borderRadius: 14, borderWidth: 1, borderColor: "rgba(255,255,255,0.08)", paddingHorizontal: 14, paddingVertical: 10 },
  subLangLabel: { color: "rgba(255,255,255,0.50)", fontFamily: "Cairo_700Bold", fontSize: 12, marginEnd: 4, flex: 1 },
  subLangBtn: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 20, backgroundColor: "rgba(255,255,255,0.06)", borderWidth: 1, borderColor: "rgba(255,255,255,0.10)" },
  subLangBtnActive: { backgroundColor: "rgba(255,255,255,0.20)", borderColor: "rgba(255,255,255,0.42)" },
  subLangText: { color: "rgba(255,255,255,0.45)", fontFamily: "Cairo_700Bold", fontSize: 12 },
  subLangTextActive: { color: "#F4F4F6" },

  /* EZV Player */
  ezvBtn:       { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, marginHorizontal: 16, marginTop: 4, marginBottom: 4, paddingVertical: 14, borderRadius: 14, backgroundColor: "rgba(255,255,255,0.10)", borderWidth: 1, borderColor: "rgba(255,255,255,0.24)" },
  ezvBtnText:   { fontSize: 14, fontFamily: "Cairo_700Bold", color: "#F4F4F6" },
  ezvBadge:     { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 8, backgroundColor: "rgba(255,255,255,0.18)", borderWidth: 1, borderColor: "rgba(255,255,255,0.28)" },
  ezvBadgeText: { fontSize: 9, fontFamily: "Cairo_700Bold", color: "rgba(196,181,253,0.85)" },
});
