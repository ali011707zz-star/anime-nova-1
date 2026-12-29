/**
 * admDownloadLogic.mjs — Pure, strict, zero-VPS-load rules for ADM (Advanced Download Manager).
 *
 * Security & Bandwidth Guarantee:
 * - ONLY external direct MP4 URLs are ever allowed into ADM.
 * - NEVER allows VPS-hosted streams (NOVA VIP / Telegram / video-proxy / hls-proxy / download-mp4 / dubbed/stream).
 * - NEVER allows HLS (.m3u8), DASH (.mpd), HTML embed pages, IP-bound URLs, or custom-UA/Referer-locked hosts.
 * - Hidden completely on Android TV, iOS, and Web.
 */

export const DOWNLOAD_METHOD_STORAGE_KEY = "nova-download-method-v1";
export const ADM_PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=com.dv.adm";
export const ADM_MARKET_URL = "market://details?id=com.dv.adm";
export const ADM_PACKAGES = ["com.dv.adm", "com.dv.adm.pay"];
export const ONEDM_PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=idm.internet.download.manager";
export const ONEDM_MARKET_URL = "market://details?id=idm.internet.download.manager";
export const ONEDM_PACKAGES = [
  "idm.internet.download.manager",
  "idm.internet.download.manager.plus",
  "idm.internet.download.manager.adm.lite",
];

/** @typedef {"ask" | "internal" | "adm" | "1dm"} DownloadMethodPref */

const VALID_PREFS = new Set(["ask", "internal", "adm", "1dm"]);

export function normalizeDownloadMethodPref(value) {
  const s = String(value || "").trim().toLowerCase();
  return VALID_PREFS.has(s) ? s : "ask";
}

/**
 * External downloaders (ADM / 1DM) are disabled in favor of Nova Turbo internal
 * multi-connection downloader so zero links ever leave the app.
 */
export const EXTERNAL_DOWNLOADERS_ENABLED = false;

/**
 * External downloaders are disabled when EXTERNAL_DOWNLOADERS_ENABLED is false
 * (unless allowDisabled is explicitly set in tests), and strictly Android phone/tablet only.
 */
export function isAdmAvailableOnDevice({ platformOs, tvMode, allowDisabled = false }) {
  if (!EXTERNAL_DOWNLOADERS_ENABLED && !allowDisabled) return false;
  return String(platformOs || "").toLowerCase() === "android" && !tvMode;
}

const ADM_BLOCKED_SITE_EXACT = new Set([
  "nova_tg",
  "nova_tg_dub",
  "nova_vip",
  "kawaii",
  "megaplay",
  "megaplay_dub",
  "reflix",
  "reflix_dub",
  "reanime",
  "vidfast",
  "sanime",
  "carateen",
  "sp",
  "arabic-toons",
  "arabictoons",
  "animerift_bbz",
  "donghua_ax",
  "donghua_ak",
  "donghua_ds",
]);

const ADM_BLOCKED_SITE_PREFIXES = [
  "nova_tg",
  "nova_vip",
  "anivexa_",
  "dubbed_sp_",
  "dubbed_carateen_",
  "dubbed_direct_",
];

/**
 * Fast static check on site/provider BEFORE fetching stream URLs.
 * Returns false if this site is known to ALWAYS be VPS-hosted, HLS-only, IP-bound, or custom-UA-locked.
 */
export function isSiteStaticallyEligibleForAdm(site, provider) {
  const s = String(site || "").trim().toLowerCase();
  const p = String(provider || "").trim().toLowerCase();

  if (p === "sp" || p === "carateen" || p === "arabic-toons" || p === "arabictoons") {
    return false;
  }
  if (!s) return true;
  if (ADM_BLOCKED_SITE_EXACT.has(s)) return false;
  for (const prefix of ADM_BLOCKED_SITE_PREFIXES) {
    if (s.startsWith(prefix)) return false;
  }
  return true;
}

const BLOCKED_HOST_SUFFIXES = [
  "streamtape.com",
  "streamtape.to",
  "streamtape.net",
  "streamta.pe",
  "tapecontent.net",
  "dood.to",
  "dood.la",
  "dood.ws",
  "dood.so",
  "dood.wf",
  "dood.li",
  "doodstream.com",
  "d000d.com",
  "filemoon.sx",
  "filemoon.to",
  "filemoon.in",
  "voe.sx",
  "mixdrop.co",
  "mixdrop.to",
  "mixdrop.ag",
  "vidmoly.to",
  "vidmoly.me",
  "sendvid.com",
  "sendvid.net",
  "megamax.me",
  "share4max.com",
  "mega.nz",
  "mega.co.nz",
  "krakenfiles.com",
  "gofile.io",
  "1fichier.com",
  "anime-nova.top",
  "anime-nova.top",
  "foupix.com",
  "pegasus.5387692.xyz",
  "kawaii-anime.com",
  "momentoai.dev",
  "mewstream.buzz",
  "krussdomi.com",
  "imgnex.top",
  "watching.onl",
  "kryntal.top",
  "nexabloom.top",
  "ok.ru",
  "okcdn.ru",
  "stardima.com.im",
  "hyperwatching.com",
  "hyperwatching.net",
  "hyperwatching.xyz",
  "sanime.net",
  "carateen.tv",
  "arabic-toons.com",
  "starcima.com",
  "vidking.net",
  "videasy.to",
];

const REFERER_LOCKED_DOMAINS = [
  "sanime.net",
  "carateen.tv",
  "kawaiianime",
  "megaplay.buzz",
  "stardima.com.im",
  "hyperwatching",
  "arabic-toons.com",
  "foupix.com",
  "starcima.com",
  "vidking.net",
  "videasy.to",
  "ok.ru",
];

const VPS_OWN_PATHS = [
  "/api/tg-media/",
  "/api/anime/hls-proxy",
  "/api/anime/seg-proxy",
  "/api/anime/download-mp4",
  "/api/dubbed/stream",
  "/api/animation/hls-proxy",
];

const NON_MP4_EXT_RE = /\.(?:m3u8|mpd|ts|m4s|vtt|srt|ass|ssa|html|htm|php|aspx|jsp|txt|xml|json|jpg|jpeg|png|webp|gif|zip|rar|7z)(?:[?#]|$)/i;
const HLS_PATH_RE = /\/(?:hls|playlist|manifest)(?:\/|[?#]|$)/i;
const EMBED_PAGE_PATH_RE = /\/(?:e|v|d|f|embed|iframe|embed-\d+|watch|player|file\/d)\//i;
const MP4_EXT_RE = /\.mp4(?:[?#]|$)/i;

function hostMatchesSuffix(hostname, suffix) {
  const h = String(hostname || "").toLowerCase();
  const s = String(suffix || "").toLowerCase();
  return h === s || h.endsWith("." + s);
}

function isPrivateOrLocalHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h === "::1" || h === "0.0.0.0") return true;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(h)) return true;
  if (/^127\./.test(h)) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (h.endsWith(".local") || h.endsWith(".internal")) return true;
  return false;
}

function isKnownDirectMp4Endpoint(parsed) {
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;

  // 1. Explicit .mp4 file path (never a webpage)
  if (MP4_EXT_RE.test(path)) return true;

  // 2. Pixeldrain direct file API: https://pixeldrain.com/api/file/<id>
  if ((host === "pixeldrain.com" || host === "pixeldrain.net" || host.endsWith(".pixeldrain.com")) &&
      /^\/api\/file\/[a-zA-Z0-9_-]+$/i.test(path)) {
    return true;
  }

  // 3. Direct MediaFire CDN download host (downloadXXXX.mediafire.com/...)
  if (/^download\d*\.mediafire\.com$/i.test(host) && path.length > 8 && !NON_MP4_EXT_RE.test(path)) {
    return true;
  }

  // 4. Buzzheavier direct download endpoint
  if ((host === "dl.buzzheavier.com" || host.endsWith(".buzzheavier.com") || host.endsWith(".buzzheav.com")) &&
      path.length > 4 && !NON_MP4_EXT_RE.test(path) && !EMBED_PAGE_PATH_RE.test(path)) {
    return true;
  }

  // 5. Google Drive / Googleusercontent direct download URLs
  if (host === "drive.google.com" && (parsed.searchParams.get("export") === "download" || path.includes("/uc"))) {
    return true;
  }
  if (host.endsWith(".googleusercontent.com") && path.length > 4 && !NON_MP4_EXT_RE.test(path)) {
    return true;
  }

  return false;
}

function fail(reason, messageAr) {
  return {
    eligible: false,
    directUrl: null,
    needsMfResolve: false,
    mfLink: null,
    reason,
    messageAr,
  };
}

/**
 * Ultra-strict validator that decides if a stream/download source can be safely
 * sent directly to ADM with ZERO bandwidth load on our VPS.
 */
export function resolveAdmDirectMp4(input = {}) {
  const {
    url = "",
    rawUrl = "",
    directUrl = "",
    directType = "",
    mediaType = "",
    site = "",
    provider = "",
    isEmbed = false,
    headers = null,
    apiBase = "https://anime-nova.top",
  } = input;

  if (!isSiteStaticallyEligibleForAdm(site, provider)) {
    return fail(
      "site_not_eligible",
      "هذا السيرفر محمي أو يعمل عبر خادم التطبيق فقط — لا يدعم ADM.",
    );
  }

  if (isEmbed) {
    return fail("embed_not_supported", "هذا المصدر صفحة عرض وليس رابط MP4 مباشر.");
  }

  const dt = String(directType || "").trim().toLowerCase();
  const mt = String(mediaType || "").trim().toLowerCase();
  if (dt === "hls" || dt === "m3u8" || dt === "dash" || mt === "hls" || mt === "m3u8" || mt === "dash") {
    return fail("hls_not_supported", "بث HLS غير مدعوم عبر ADM — يدعم ADM ملفات MP4 المباشرة فقط.");
  }

  // Reject if explicit headers require a custom User-Agent (ADM won't send it)
  if (headers && typeof headers === "object") {
    const ua = String(headers["User-Agent"] || headers["user-agent"] || "").trim();
    if (ua && !/^Mozilla\/5\.0/i.test(ua)) {
      return fail("requires_custom_ua", "هذا السيرفر يتطلب ترويسة خاصة لا يدعمها ADM.");
    }
    const ref = String(headers.Referer || headers.referer || "").trim().toLowerCase();
    if (ref && REFERER_LOCKED_DOMAINS.some((d) => ref.includes(d))) {
      return fail("requires_referer", "هذا السيرفر يتطلب مرجع حماية خاص ولا يعمل مباشرة عبر ADM.");
    }
  }

  let ownHost = "anime-nova.top";
  try {
    ownHost = new URL(apiBase).hostname.toLowerCase();
  } catch {}

  const candidates = [rawUrl, directUrl, url]
    .map((v) => String(v || "").trim())
    .filter(Boolean);

  if (!candidates.length) {
    return fail("empty_url", "لم يتوفر رابط تحميل مباشر لهذا السيرفر.");
  }

  // First check if ANY candidate is a VPS-only route or MediaFire resolver route
  for (const cand of candidates) {
    const lower = cand.toLowerCase();
    for (const blockedPath of VPS_OWN_PATHS) {
      if (lower.includes(blockedPath)) {
        return fail("vps_only_stream", "هذا السيرفر يمر عبر خادم التطبيق فقط — التحميل متاح داخل التطبيق.");
      }
    }
  }

  // Check if candidate is /api/aw-dubbed/mf-stream?link=...
  for (const cand of candidates) {
    if (cand.includes("/api/aw-dubbed/mf-stream")) {
      try {
        const parsed = new URL(cand, apiBase);
        const mfLink = String(parsed.searchParams.get("link") || "").trim();
        if (/^https?:\/\/(?:www\.)?mediafire\.com\//i.test(mfLink)) {
          return {
            eligible: false,
            directUrl: null,
            needsMfResolve: true,
            mfLink,
            reason: "needs_mf_resolve",
            messageAr: "جاري استخراج رابط MediaFire المباشر...",
          };
        }
      } catch {}
    }
  }

  let lastReason = "not_verified_direct_mp4";
  let lastMessage = "هذا السيرفر لا يوفر رابط MP4 خارجي مباشر صالح لـ ADM.";

  for (const cand of candidates) {
    let working = cand;

    // Unwrap /api/anime/video-proxy?url=<plain_external_url>&ref=...&ua=...
    if (working.includes("/api/anime/video-proxy")) {
      try {
        const parsedProxy = new URL(working, apiBase);
        const customUa = String(parsedProxy.searchParams.get("ua") || "").trim();
        if (customUa) {
          lastReason = "requires_custom_ua";
          lastMessage = "هذا السيرفر يتطلب ترويسة خاصة لا يدعمها ADM.";
          continue;
        }
        const proxyRef = String(parsedProxy.searchParams.get("ref") || "").trim().toLowerCase();
        if (proxyRef && REFERER_LOCKED_DOMAINS.some((d) => proxyRef.includes(d))) {
          lastReason = "requires_referer";
          lastMessage = "هذا السيرفر محمي بمرجع خاص ولا يعمل مباشرة عبر ADM.";
          continue;
        }
        const inner = String(parsedProxy.searchParams.get("url") || "").trim();
        if (!/^https?:\/\//i.test(inner)) {
          lastReason = "opaque_proxy_url";
          lastMessage = "رابط هذا السيرفر مشفّر للتحميل الداخلي فقط.";
          continue;
        }
        working = inner;
      } catch {
        continue;
      }
    }

    if (!/^https?:\/\//i.test(working)) {
      continue;
    }

    let parsed;
    try {
      parsed = new URL(working);
    } catch {
      continue;
    }

    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      continue;
    }

    const host = parsed.hostname.toLowerCase();

    // Never allow our own VPS or private/local networks
    if (host === ownHost || isPrivateOrLocalHost(host)) {
      lastReason = "vps_host_blocked";
      lastMessage = "الرابط تابع لخادم التطبيق — التحميل متاح داخل التطبيق فقط.";
      continue;
    }

    // Never allow IP-bound or Referer-locked domains
    if (BLOCKED_HOST_SUFFIXES.some((s) => hostMatchesSuffix(host, s))) {
      lastReason = "blocked_host";
      lastMessage = "هذا المصدر مقيد بحماية السيرفر ولا يعمل مباشرة عبر ADM.";
      continue;
    }

    // Reject server IP-bound query tokens (e.g. ?ips=<ipv4>)
    const ipsParam = (parsed.searchParams.get("ips") || parsed.searchParams.get("ip") || "").trim();
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ipsParam)) {
      lastReason = "ip_bound_url";
      lastMessage = "الرابط مربوط بعنوان الخادم ولن يعمل خارج التطبيق.";
      continue;
    }

    // Reject HLS/DASH/non-MP4/webpages
    if (NON_MP4_EXT_RE.test(parsed.pathname) || HLS_PATH_RE.test(parsed.pathname) || parsed.href.toLowerCase().includes(".m3u8")) {
      lastReason = "hls_not_supported";
      lastMessage = "بث HLS غير مدعوم عبر ADM — يدعم ADM ملفات MP4 المباشرة فقط.";
      continue;
    }

    // Reject raw MediaFire HTML landing pages (must be downloadXXXX.mediafire.com)
    if (host === "mediafire.com" || host === "www.mediafire.com") {
      lastReason = "html_landing_page";
      lastMessage = "الرابط صفحة ويب وليس ملف MP4 مباشر.";
      continue;
    }

    if (EMBED_PAGE_PATH_RE.test(parsed.pathname)) {
      lastReason = "embed_not_supported";
      lastMessage = "هذا الرابط مشغّل ويب وليس ملف MP4 مباشر.";
      continue;
    }

    // Allow known direct MP4 endpoints OR explicit provider-declared direct MP4
    // URLs (e.g. AnimeRift CR2 / CR2 DUB signed CDNs without a literal .mp4 suffix);
    // the device-side Range probe strictly verifies real MP4 bytes before ADM handoff.
    const isExplicitDirectMp4 = dt === "mp4" || dt === "progressive" || mt === "mp4" || mt === "progressive";
    if (!isKnownDirectMp4Endpoint(parsed) && !isExplicitDirectMp4) {
      lastReason = "not_verified_direct_mp4";
      lastMessage = "لم يتم التحقق أن الرابط ملف MP4 مباشر صالح لـ ADM.";
      continue;
    }

    return {
      eligible: true,
      directUrl: parsed.toString(),
      needsMfResolve: false,
      mfLink: null,
      reason: "direct_mp4",
      messageAr: "",
    };
  }

  return fail(lastReason, lastMessage);
}

/**
 * Clean, filesystem-safe MP4 filename for ADM.
 */
export function buildAdmFileName({ title, ep, quality }) {
  const cleanTitle = String(title || "Anime_NOVA")
    .replace(/[\\/:*?"<>|#%&{}$!'@+=`~[\]()]+/g, " ")
    .replace(/\s+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64) || "Anime_NOVA";

  const epNum = Number(ep);
  const epPart = Number.isFinite(epNum) && epNum > 0 ? `_EP${Math.floor(epNum)}` : "";

  const cleanQ = String(quality || "")
    .replace(/[^a-zA-Z0-9]+/g, "")
    .toUpperCase()
    .slice(0, 12);
  const qPart = cleanQ ? `_${cleanQ}` : "";

  return `${cleanTitle}${epPart}${qPart}.mp4`;
}

/**
 * Builds Android Intent URIs targeting ADM Standard (com.dv.adm) and ADM Pro (com.dv.adm.pay).
 */

export const ADM_PROBE_CHROME_UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36";
export const ADM_PROBE_ALT_UA = "Dart/3.10 (dart:io)";

/**
 * Builds ordered, honest header variants for the phone-side ADM Range probe.
 * Prevents false "protection page" rejections caused by OkHttp's default UA
 * or a mismatched Referer, while keeping validation strictly fail-closed.
 */
export function buildAdmProbeHeaderVariants(baseHeaders) {
  const clean = {};
  if (baseHeaders && typeof baseHeaders === "object") {
    for (const [k, v] of Object.entries(baseHeaders)) {
      if (typeof v === "string" && v.trim()) {
        clean[k] = v.trim();
      }
    }
  }
  const uaKey = Object.keys(clean).find((k) => k.toLowerCase() === "user-agent");
  const currentUa = uaKey ? clean[uaKey] : "";
  const hasReferer = Object.keys(clean).some((k) => k.toLowerCase() === "referer" || k.toLowerCase() === "origin");
  const acceptKey = Object.keys(clean).find((k) => k.toLowerCase() === "accept");

  const withDefaults = { ...clean };
  if (!uaKey) withDefaults["User-Agent"] = ADM_PROBE_CHROME_UA;
  if (!acceptKey) withDefaults.Accept = "*/*";

  const variants = [withDefaults];

  // Variant 2: alternate User-Agent (Chrome <-> Dart/3.10)
  const altUa = /dart\//i.test(currentUa || withDefaults["User-Agent"])
    ? ADM_PROBE_CHROME_UA
    : ADM_PROBE_ALT_UA;
  const v2 = { ...withDefaults };
  if (uaKey && uaKey !== "User-Agent") delete v2[uaKey];
  v2["User-Agent"] = altUa;
  variants.push(v2);

  // Variant 3: strip Referer/Origin if present (some CDNs reject mismatched hotlink headers)
  if (hasReferer) {
    const v3 = {};
    for (const [k, v] of Object.entries(withDefaults)) {
      const low = k.toLowerCase();
      if (low === "referer" || low === "origin") continue;
      v3[k] = v;
    }
    if (uaKey && uaKey !== "User-Agent") delete v3[uaKey];
    v3["User-Agent"] = ADM_PROBE_CHROME_UA;
    variants.push(v3);
  }

  // Deduplicate identical header sets
  const seen = new Set();
  return variants.filter((hdrs) => {
    const key = JSON.stringify(
      Object.entries(hdrs)
        .map(([k, v]) => [k.toLowerCase(), v])
        .sort(([a], [b]) => a.localeCompare(b)),
    );
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * True when an ADM Range probe failure might be caused by UA/Referer bot filtering
 * rather than a genuinely dead or non-video link (so trying the next honest header
 * variant is worthwhile before failing closed).
 */
export function isRetriableAdmProbeFailure({ status, reason } = {}) {
  const st = Number(status) || 0;
  if (st === 403) return true;
  return reason === "protection_page" || reason === "text_payload";
}

/**
 * Scores a source candidate so watch screens try known direct MP4 external hosts
 * (Pixeldrain, MediaFire, Buzzheavier, Googleusercontent) before unverified/blocked hosts.
 */
export function scoreAdmCandidateHost(candidate = {}) {
  const urls = [candidate.rawUrl, candidate.directUrl, candidate.url]
    .map((v) => String(v || "").trim().toLowerCase())
    .filter(Boolean);
  if (!urls.length) return -1;
  const joined = urls.join(" ");
  if (joined.includes(".m3u8") || String(candidate.directType || "").toLowerCase() === "hls") {
    return -10;
  }
  if (joined.includes("krakenfiles.com") || joined.includes("streamtape.") || joined.includes("dood") || joined.includes("filemoon.")) {
    return 0;
  }
  if (joined.includes("pixeldrain.") || joined.includes("mediafire.com") || joined.includes("buzzheav") || joined.includes("googleusercontent.com")) {
    return 30;
  }
  if (/\.mp4(?:[?#&]|$)/i.test(joined)) {
    return 20;
  }
  if (String(candidate.directType || "").toLowerCase() === "mp4") {
    return 10;
  }
  return 1;
}

export function buildAdmIntentUrls(directUrl, fileName) {
  let parsed;
  try {
    parsed = new URL(directUrl);
  } catch {
    return [];
  }
  const scheme = parsed.protocol.replace(":", "");
  if (scheme !== "https" && scheme !== "http") return [];

  const target = `${parsed.host}${parsed.pathname}${parsed.search}`;
  const safeName = fileName ? encodeURIComponent(fileName) : "";
  const extraFilename = safeName ? `S.com.android.extra.filename=${safeName};` : "";

  return ADM_PACKAGES.map(
    (pkg) =>
      `intent://${target}` +
      `#Intent;scheme=${scheme};` +
      "action=android.intent.action.VIEW;" +
      "type=video/mp4;" +
      `package=${pkg};` +
      extraFilename +
      "end",
  );
}

/**
 * Builds header variants that match what ADM actually sends on Android
 * (NO Referer, NO Origin, NO Cookie). Using Referer-free probing prevents
 * false positives where the phone succeeds with Referer/Dart UA but ADM
 * later fails with 403 or downloads a 10KB protection HTML page.
 */
export function buildAdmHeaderlessProbeVariants() {
  return [
    {
      "User-Agent": ADM_PROBE_CHROME_UA,
      Accept: "*/*",
    },
    {
      "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
      Accept: "*/*",
    },
  ];
}

/**
 * Resolves whether the final post-redirect URL returned by fetch() should be
 * handed to ADM directly instead of the original redirect gateway URL.
 * Handing ADM the resolved CDN edge URL avoids multi-thread redirect loops
 * and expired/re-signed gateway tokens.
 */
export function shouldUseFinalRedirectUrl(originalUrl, finalUrl, apiBase = "https://anime-nova.top") {
  const orig = String(originalUrl || "").trim();
  const fin = String(finalUrl || "").trim();
  if (!fin || fin === orig) return orig;
  let parsed;
  try {
    parsed = new URL(fin);
  } catch {
    return orig;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return orig;
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLocalHost(host)) return orig;
  try {
    const ownHost = new URL(apiBase || "https://anime-nova.top").hostname.toLowerCase();
    if (host === ownHost) return orig;
  } catch {}
  if (BLOCKED_HOST_SUFFIXES.some((s) => hostMatchesSuffix(host, s))) return orig;
  if (NON_MP4_EXT_RE.test(parsed.pathname) || HLS_PATH_RE.test(parsed.pathname) || parsed.href.toLowerCase().includes(".m3u8")) {
    return orig;
  }
  if (EMBED_PAGE_PATH_RE.test(parsed.pathname)) return orig;
  return fin;
}

/**
 * Picks and ranks cross-server ADM MP4 candidates from already-loaded sources
 * across other servers of the same episode, preferring direct external hosts
 * (Pixeldrain / MediaFire / Buzzheavier / direct .mp4) and matching quality.
 */
export function pickCrossServerAdmCandidates(allSources, { excludeSite = "", wantedQuality = "" } = {}) {
  const excluded = String(excludeSite || "").trim().toLowerCase();
  const wanted = String(wantedQuality || "").trim().toLowerCase();
  const seen = new Set();
  const pool = [];

  for (const src of Array.isArray(allSources) ? allSources : []) {
    if (!src || src.isEmbed) continue;
    const site = String(src.site || "").trim().toLowerCase();
    if (excluded && site === excluded) continue;
    if (site && !isSiteStaticallyEligibleForAdm(site)) continue;
    const url = String(src.directUrl || src.rawUrl || src.url || "").trim();
    if (!url || seen.has(url)) continue;
    if (String(src.directType || "").toLowerCase() === "hls" || url.toLowerCase().includes(".m3u8")) {
      continue;
    }
    const hostScore = scoreAdmCandidateHost({
      url: src.url,
      rawUrl: src.rawUrl,
      directUrl: src.directUrl,
      directType: src.directType,
    });
    if (hostScore <= 0) continue;
    seen.add(url);
    const q = String(src.quality || "").trim().toLowerCase();
    const qualityBonus = wanted && q === wanted ? 40 : 0;
    pool.push({ src, score: hostScore + qualityBonus });
  }

  pool.sort((a, b) => b.score - a.score);
  return pool.map((p) => p.src);
}


/**
 * Every downloadable server can now work with ADM:
 * - Tier 1: Direct external MP4 (0% VPS bandwidth via resolveAdmDirectMp4)
 * - Tier 2: Protected progressive MP4 via signed VPS relay (TG VIP / video-proxy / dubbed)
 * - Tier 3: HLS servers via signed VPS remux (/api/anime/download-mp4?prepare=1 -> instant Range MP4)
 */
export function isSiteAdmSupported(site) {
  const s = String(site || "").trim().toLowerCase();
  return Boolean(s);
}

/**
 * Builds a signed, ADM-ready URL on our API server for servers that cannot be
 * sent directly from an external CDN (Telegram VIP, Referer/UA-locked MP4s,
 * or HLS playlists). Always attaches `dlToken` and clean `filename`.
 */
export function buildAdmServerAssistedUrl(input = {}) {
  const {
    url = "",
    rawUrl = "",
    directUrl = "",
    directType = "",
    mediaType = "",
    site = "",
    headers = null,
    apiBase = "https://anime-nova.top",
    downloadToken = "",
    title = "",
    ep = "",
    quality = "",
  } = input;

  const cleanToken = String(downloadToken || "").trim();
  const cleanBase = String(apiBase || "https://anime-nova.top").replace(/\/+$/, "");
  if (!cleanToken) {
    return {
      ok: false,
      admUrl: null,
      prepareUrl: null,
      needsPrepare: false,
      mode: "none",
      reason: "missing_download_token",
      messageAr: "تعذّر توثيق رابط التنزيل مؤقتاً. أعد المحاولة بعد لحظة.",
    };
  }

  const fileName = buildAdmFileName({ title, ep, quality });
  const normalizedSite = String(site || "").trim().toLowerCase() || "animewitcher";
  const candidates = [url, directUrl, rawUrl]
    .map((v) => String(v || "").trim())
    .filter(Boolean);
  if (!candidates.length) {
    return {
      ok: false,
      admUrl: null,
      prepareUrl: null,
      needsPrepare: false,
      mode: "none",
      reason: "empty_url",
      messageAr: "لم يتوفر رابط تحميل صالح لهذا السيرفر.",
    };
  }

  const dt = String(directType || "").trim().toLowerCase();
  const mt = String(mediaType || "").trim().toLowerCase();
  const primary = candidates[0];

  const resolveAgainstBase = (raw) => {
    try {
      return new URL(raw, cleanBase);
    } catch {
      return null;
    }
  };

  // Case A: First-party Telegram VIP MP4 (/api/tg-media/stream/:id)
  for (const cand of candidates) {
    if (cand.includes("/api/tg-media/stream/")) {
      const u = resolveAgainstBase(cand);
      if (u) {
        u.searchParams.set("dl", "1");
        u.searchParams.set("dlToken", cleanToken);
        u.searchParams.set("filename", fileName);
        return {
          ok: true,
          admUrl: u.toString(),
          prepareUrl: null,
          needsPrepare: false,
          mode: "tg-direct",
          reason: "tg_signed",
          messageAr: "",
        };
      }
    }
  }

  // Case B: Dubbed / AW MediaFire streams (/api/dubbed/stream, /api/aw-dubbed/mf-stream)
  for (const cand of candidates) {
    if (cand.includes("/api/dubbed/stream") || cand.includes("/api/aw-dubbed/mf-stream")) {
      const u = resolveAgainstBase(cand);
      if (u) {
        u.searchParams.set("dl", "1");
        u.searchParams.set("dlToken", cleanToken);
        u.searchParams.set("filename", fileName);
        return {
          ok: true,
          admUrl: u.toString(),
          prepareUrl: null,
          needsPrepare: false,
          mode: "vps-mp4-relay",
          reason: "dubbed_stream_signed",
          messageAr: "",
        };
      }
    }
  }

  // Case C: Already a /api/anime/download-mp4 URL
  for (const cand of candidates) {
    if (cand.includes("/api/anime/download-mp4")) {
      const u = resolveAgainstBase(cand);
      if (u) {
        if (!u.searchParams.get("site")) u.searchParams.set("site", normalizedSite);
        u.searchParams.set("dlToken", cleanToken);
        u.searchParams.set("filename", fileName);
        const inner = String(u.searchParams.get("url") || "");
        const isInstant = inner.includes("/api/tg-media/stream/") || inner.includes("/api/anime/video-proxy") || inner.includes("/api/animation/video-proxy");
        const admUrl = u.toString();
        let prepareUrl = null;
        if (!isInstant) {
          const prep = new URL(admUrl);
          prep.searchParams.set("prepare", "1");
          prepareUrl = prep.toString();
        }
        return {
          ok: true,
          admUrl,
          prepareUrl,
          needsPrepare: !isInstant,
          mode: isInstant ? "vps-mp4-relay" : "vps-hls-remux",
          reason: isInstant ? "download_mp4_instant" : "download_mp4_remux",
          messageAr: "",
        };
      }
    }
  }

  // Case D: Progressive MP4 via /api/anime/video-proxy or /api/animation/video-proxy
  for (const cand of candidates) {
    if (cand.includes("/api/anime/video-proxy") || cand.includes("/api/animation/video-proxy")) {
      const u = resolveAgainstBase(cand);
      if (u) {
        u.searchParams.set("dl", "1");
        u.searchParams.set("dlToken", cleanToken);
        u.searchParams.set("filename", fileName);
        return {
          ok: true,
          admUrl: u.toString(),
          prepareUrl: null,
          needsPrepare: false,
          mode: "vps-mp4-relay",
          reason: "video_proxy_signed",
          messageAr: "",
        };
      }
    }
  }

  // Determine whether the source is HLS
  const looksHls =
    dt === "hls" ||
    dt === "m3u8" ||
    mt === "hls" ||
    mt === "m3u8" ||
    candidates.some((c) => {
      const l = c.toLowerCase();
      return l.includes(".m3u8") || l.includes("/hls-proxy") || HLS_PATH_RE.test(l);
    });

  const ref = String(headers?.Referer || headers?.referer || "").trim();
  const customUa = String(headers?.["User-Agent"] || headers?.["user-agent"] || "").trim();

  // Case E: HLS stream -> wrap in hls-proxy if raw external, then route through /api/anime/download-mp4
  if (looksHls) {
    const hlsCand =
      candidates.find((c) => c.includes("/api/anime/hls-proxy") || c.includes("/api/animation/hls-proxy")) ||
      candidates.find((c) => c.toLowerCase().includes(".m3u8")) ||
      primary;
    let proxyInput = hlsCand;
    if (proxyInput.startsWith("/")) {
      proxyInput = `${cleanBase}${proxyInput}`;
    } else if (!proxyInput.includes("/api/anime/hls-proxy") && !proxyInput.includes("/api/animation/hls-proxy")) {
      const hp = new URL(`${cleanBase}/api/anime/hls-proxy`);
      hp.searchParams.set("url", proxyInput);
      if (ref) hp.searchParams.set("ref", ref);
      proxyInput = hp.toString();
    }
    const dl = new URL(`${cleanBase}/api/anime/download-mp4`);
    dl.searchParams.set("site", normalizedSite);
    dl.searchParams.set("url", proxyInput);
    dl.searchParams.set("dlToken", cleanToken);
    dl.searchParams.set("filename", fileName);
    const admUrl = dl.toString();
    const prep = new URL(admUrl);
    prep.searchParams.set("prepare", "1");
    return {
      ok: true,
      admUrl,
      prepareUrl: prep.toString(),
      needsPrepare: true,
      mode: "vps-hls-remux",
      reason: "hls_remux_signed",
      messageAr: "",
    };
  }

  // Case F: Protected/Referer-locked external MP4 -> wrap in signed /api/anime/video-proxy
  if (/^https?:\/\//i.test(primary)) {
    const vp = new URL(`${cleanBase}/api/anime/video-proxy`);
    vp.searchParams.set("url", primary);
    if (ref) vp.searchParams.set("ref", ref);
    if (customUa === "IBRAHIMSEVEN") vp.searchParams.set("ua", "IBRAHIMSEVEN");
    vp.searchParams.set("dl", "1");
    vp.searchParams.set("dlToken", cleanToken);
    vp.searchParams.set("filename", fileName);
    return {
      ok: true,
      admUrl: vp.toString(),
      prepareUrl: null,
      needsPrepare: false,
      mode: "vps-mp4-relay",
      reason: "external_mp4_relayed",
      messageAr: "",
    };
  }

  return {
    ok: false,
    admUrl: null,
    prepareUrl: null,
    needsPrepare: false,
    mode: "none",
    reason: "unsupported_url",
    messageAr: "تعذّر تجهيز رابط ADM صالح لهذا السيرفر.",
  };
}


/**
 * Pure helper to determine whether a raw external HLS URL is safe to hand
 * directly to 1DM (0% VPS bandwidth, 0% ffmpeg CPU).
 */
export function isDirectExternalHlsEligibleForOneDm({ url, headers = null, apiBase = "https://anime-nova.top" } = {}) {
  const raw = String(url || "").trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return false;
  let parsed;
  try { parsed = new URL(raw); } catch { return false; }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  let ownHost = "anime-nova.top";
  try { ownHost = new URL(apiBase).hostname.toLowerCase(); } catch {}
  const host = parsed.hostname.toLowerCase();
  if (host === ownHost || isPrivateOrLocalHost(host)) return false;
  if (BLOCKED_HOST_SUFFIXES.some((s) => hostMatchesSuffix(host, s))) return false;
  const ipsParam = (parsed.searchParams.get("ips") || parsed.searchParams.get("ip") || "").trim();
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ipsParam)) return false;
  if (headers && typeof headers === "object") {
    const ua = String(headers["User-Agent"] || headers["user-agent"] || "").trim();
    if (ua && !/^Mozilla\/5\.0/i.test(ua)) return false;
    const ref = String(headers.Referer || headers.referer || "").trim().toLowerCase();
    if (ref && REFERER_LOCKED_DOMAINS.some((d) => ref.includes(d))) return false;
  }
  const lower = parsed.href.toLowerCase();
  return lower.includes(".m3u8") || HLS_PATH_RE.test(parsed.pathname);
}

/**
 * Builds an Android Intent URI targeting 1DM / 1DM+ / 1DM Lite.
 */
export function buildOneDmIntentUrls(targetUrl, fileName) {
  const url = String(targetUrl || "").trim();
  if (!url) return [];
  const encodedName = fileName ? encodeURIComponent(fileName) : "";
  const extraTitle = encodedName ? `;S.android.intent.extra.TITLE=${encodedName}` : "";
  const extraFilename = encodedName ? `;S.extra_filename=${encodedName}` : "";
  const withoutScheme = url.replace(/^https?:\/\//i, "");
  const scheme = /^http:///i.test(url) ? "http" : "https";
  return ONEDM_PACKAGES.map(
    (pkg) => `intent://${withoutScheme}#Intent;scheme=${scheme};action=android.intent.action.VIEW;package=${pkg}${extraTitle}${extraFilename};end`,
  );
}

/**
 * Universal 1DM URL builder supporting ALL servers and ALL sections with
 * ZERO ffmpeg CPU load on VPS (1DM natively downloads & muxes HLS .m3u8 on phone!).
 *
 * Priority:
 * 1) Direct external MP4 (0% VPS bandwidth)
 * 2) Direct external HLS .m3u8 (0% VPS bandwidth, 0% ffmpeg CPU)
 * 3) Signed VPS Telegram MP4 / video-proxy / dubbed stream (0% ffmpeg CPU)
 * 4) Signed VPS hls-proxy?directSegs=1&dlToken=... (0% ffmpeg CPU, instant launch!)
 */
export function buildOneDmUrl(input = {}) {
  const {
    url = "",
    rawUrl = "",
    directUrl = "",
    directType = "",
    mediaType = "",
    site = "",
    headers = null,
    apiBase = "https://anime-nova.top",
    downloadToken = "",
    title = "",
    ep = "",
    quality = "",
  } = input;

  const cleanBase = String(apiBase || "https://anime-nova.top").replace(/\/+$/, "");
  const cleanToken = String(downloadToken || "").trim();
  const fileName = buildAdmFileName({ title, ep, quality });
  const candidates = [url, directUrl, rawUrl]
    .map((v) => String(v || "").trim())
    .filter(Boolean);

  if (!candidates.length) {
    return {
      ok: false,
      targetUrl: null,
      kind: "none",
      mode: "none",
      needsProbe: false,
      fileName,
      reason: "empty_url",
      messageAr: "لم يتوفر رابط تحميل صالح لهذا السيرفر.",
    };
  }

  // Tier 1: Direct external MP4 (0% VPS bandwidth)
  const directMp4 = resolveAdmDirectMp4({ ...input, apiBase: cleanBase });
  if (directMp4.eligible && directMp4.directUrl) {
    return {
      ok: true,
      targetUrl: directMp4.directUrl,
      kind: "mp4",
      mode: "direct-external-mp4",
      needsProbe: true,
      fileName,
      reason: "direct_mp4",
      messageAr: "",
    };
  }

  const dt = String(directType || "").trim().toLowerCase();
  const mt = String(mediaType || "").trim().toLowerCase();
  const looksHls =
    dt === "hls" ||
    dt === "m3u8" ||
    mt === "hls" ||
    mt === "m3u8" ||
    candidates.some((c) => {
      const l = c.toLowerCase();
      return l.includes(".m3u8") || l.includes("/hls-proxy") || HLS_PATH_RE.test(l);
    });

  // Tier 2: Direct external HLS .m3u8 without private Referer/UA (0% VPS bandwidth, 0% CPU)
  if (looksHls) {
    for (const cand of candidates) {
      if (isDirectExternalHlsEligibleForOneDm({ url: cand, headers, apiBase: cleanBase })) {
        return {
          ok: true,
          targetUrl: cand,
          kind: "hls",
          mode: "direct-external-hls",
          needsProbe: true,
          fileName,
          reason: "direct_hls",
          messageAr: "",
        };
      }
    }
  }

  // Tier 3 needs signed download token for VPS proxy/HLS routes
  if (!cleanToken) {
    return {
      ok: false,
      targetUrl: null,
      kind: "none",
      mode: "none",
      needsProbe: false,
      fileName,
      reason: "missing_download_token",
      messageAr: "تعذّر توثيق رابط التنزيل مؤقتاً. أعد المحاولة بعد لحظة.",
    };
  }

  const resolveAgainstBase = (raw) => {
    try { return new URL(raw, cleanBase); } catch { return null; }
  };

  // Tier 3A: Unwrap /api/anime/download-mp4?url=... back into fast HLS proxy for 1DM!
  for (const cand of candidates) {
    if (cand.includes("/api/anime/download-mp4")) {
      const u = resolveAgainstBase(cand);
      const inner = u ? String(u.searchParams.get("url") || "").trim() : "";
      if (inner) {
        const innerUrl = resolveAgainstBase(inner);
        if (innerUrl && (innerUrl.pathname.includes("/hls-proxy") || innerUrl.pathname.includes(".m3u8"))) {
          innerUrl.searchParams.set("directSegs", "1");
          innerUrl.searchParams.set("dlToken", cleanToken);
          return {
            ok: true,
            targetUrl: innerUrl.toString(),
            kind: "hls",
            mode: "vps-hls-proxy",
            needsProbe: false,
            fileName,
            reason: "hls_proxy_signed",
            messageAr: "",
          };
        }
        if (innerUrl && innerUrl.pathname.includes("/tg-media/stream/")) {
          innerUrl.searchParams.set("dl", "1");
          innerUrl.searchParams.set("dlToken", cleanToken);
          innerUrl.searchParams.set("filename", fileName);
          return {
            ok: true,
            targetUrl: innerUrl.toString(),
            kind: "mp4",
            mode: "tg-direct",
            needsProbe: false,
            fileName,
            reason: "tg_signed",
            messageAr: "",
          };
        }
        if (innerUrl && innerUrl.pathname.includes("/video-proxy")) {
          innerUrl.searchParams.set("dl", "1");
          innerUrl.searchParams.set("dlToken", cleanToken);
          innerUrl.searchParams.set("filename", fileName);
          return {
            ok: true,
            targetUrl: innerUrl.toString(),
            kind: "mp4",
            mode: "vps-mp4-relay",
            needsProbe: false,
            fileName,
            reason: "video_proxy_signed",
            messageAr: "",
          };
        }
      }
    }
  }

  // Tier 3B: Existing /api/anime/hls-proxy or /api/animation/hls-proxy
  for (const cand of candidates) {
    if (cand.includes("/api/anime/hls-proxy") || cand.includes("/api/animation/hls-proxy")) {
      const u = resolveAgainstBase(cand);
      if (u) {
        u.searchParams.set("directSegs", "1");
        u.searchParams.set("dlToken", cleanToken);
        return {
          ok: true,
          targetUrl: u.toString(),
          kind: "hls",
          mode: "vps-hls-proxy",
          needsProbe: false,
          fileName,
          reason: "hls_proxy_signed",
          messageAr: "",
        };
      }
    }
  }

  // Tier 3C: Protected external HLS -> wrap in signed /api/anime/hls-proxy?directSegs=1 (0% ffmpeg!)
  const ref = String(headers?.Referer || headers?.referer || "").trim();
  const customUa = String(headers?.["User-Agent"] || headers?.["user-agent"] || "").trim();
  if (looksHls) {
    const rawHls = candidates.find((c) => /^https?:\/\//i.test(c)) || candidates[0];
    if (/^https?:\/\//i.test(rawHls)) {
      const hp = new URL(`${cleanBase}/api/anime/hls-proxy`);
      hp.searchParams.set("url", rawHls);
      if (ref) hp.searchParams.set("ref", ref);
      hp.searchParams.set("directSegs", "1");
      hp.searchParams.set("dlToken", cleanToken);
      return {
        ok: true,
        targetUrl: hp.toString(),
        kind: "hls",
        mode: "vps-hls-proxy",
        needsProbe: false,
        fileName,
        reason: "hls_proxy_wrapped",
        messageAr: "",
      };
    }
  }

  // Tier 3D: Telegram VIP / dubbed / video-proxy / protected external MP4 -> delegate to buildAdmServerAssistedUrl
  const mp4Plan = buildAdmServerAssistedUrl({
    ...input,
    apiBase: cleanBase,
    downloadToken: cleanToken,
    site,
  });
  if (mp4Plan.ok && mp4Plan.admUrl && !mp4Plan.needsPrepare) {
    return {
      ok: true,
      targetUrl: mp4Plan.admUrl,
      kind: "mp4",
      mode: mp4Plan.mode,
      needsProbe: false,
      fileName,
      reason: mp4Plan.reason,
      messageAr: "",
    };
  }

  return {
    ok: false,
    targetUrl: null,
    kind: "none",
    mode: "none",
    needsProbe: false,
    fileName,
    reason: "unsupported_url",
    messageAr: "تعذّر تجهيز رابط 1DM صالح لهذا السيرفر.",
  };
}
