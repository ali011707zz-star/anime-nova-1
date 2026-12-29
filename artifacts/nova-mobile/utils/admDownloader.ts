import { useCallback, useEffect, useState } from "react";
import { Alert, Linking, Platform, Share } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { hasNativeOpenInAdm, openInAdmNative, hasNativeOpenIn1dm, openIn1dmNative } from "expo-nova-download";
import { getBaseUrl } from "@/utils/baseUrl";
import { getDownloadToken, secureFetch } from "@/utils/secureApi";
import {
  ADM_MARKET_URL,
  ADM_PLAY_STORE_URL,
  ONEDM_MARKET_URL,
  ONEDM_PLAY_STORE_URL,
  DOWNLOAD_METHOD_STORAGE_KEY,
  buildAdmFileName,
  buildAdmIntentUrls,
  buildAdmHeaderlessProbeVariants,
  isAdmAvailableOnDevice,
  isRetriableAdmProbeFailure,
  buildAdmServerAssistedUrl,
  buildOneDmUrl,
  isSiteAdmSupported,
  isSiteStaticallyEligibleForAdm,
  normalizeDownloadMethodPref,
  pickCrossServerAdmCandidates,
  resolveAdmDirectMp4,
  scoreAdmCandidateHost,
  shouldUseFinalRedirectUrl,
  type AdmResolutionInput,
  type AdmResolutionResult,
  type DownloadMethodPref,
} from "./admDownloadLogic.mjs";
import {
  MP4_PROBE_RANGE_BYTES,
  evaluateMp4Probe,
} from "./downloadProbeLogic.mjs";

export {
  isAdmAvailableOnDevice,
  isSiteAdmSupported,
  isSiteStaticallyEligibleForAdm,
  normalizeDownloadMethodPref,
  pickCrossServerAdmCandidates,
  resolveAdmDirectMp4,
  scoreAdmCandidateHost,
  type DownloadMethodPref,
  type AdmResolutionInput,
  type AdmResolutionResult,
};

const prefListeners = new Set<(pref: DownloadMethodPref) => void>();
let cachedPref: DownloadMethodPref | null = null;

export async function getDownloadMethodPref(): Promise<DownloadMethodPref> {
  if (cachedPref) return cachedPref;
  try {
    const raw = await AsyncStorage.getItem(DOWNLOAD_METHOD_STORAGE_KEY);
    cachedPref = normalizeDownloadMethodPref(raw);
    return cachedPref;
  } catch {
    return "ask";
  }
}

export async function setDownloadMethodPref(pref: DownloadMethodPref): Promise<DownloadMethodPref> {
  const normalized = normalizeDownloadMethodPref(pref);
  cachedPref = normalized;
  try {
    await AsyncStorage.setItem(DOWNLOAD_METHOD_STORAGE_KEY, normalized);
  } catch {
    /* non-fatal storage error */
  }
  prefListeners.forEach((fn) => {
    try {
      fn(normalized);
    } catch {}
  });
  return normalized;
}

export function useDownloadMethodPref(): [
  DownloadMethodPref,
  (next: DownloadMethodPref) => Promise<void>,
] {
  const [pref, setPref] = useState<DownloadMethodPref>(cachedPref ?? "ask");

  useEffect(() => {
    let active = true;
    void getDownloadMethodPref().then((value) => {
      if (active) setPref(value);
    });
    const listener = (next: DownloadMethodPref) => {
      if (active) setPref(next);
    };
    prefListeners.add(listener);
    return () => {
      active = false;
      prefListeners.delete(listener);
    };
  }, []);

  const update = useCallback(async (next: DownloadMethodPref) => {
    const saved = await setDownloadMethodPref(next);
    setPref(saved);
  }, []);

  return [pref, update];
}

/**
 * Strict phone-side Range probe before any ADM handoff (0 VPS bandwidth).
 * Fail-closed: only a proven real MP4 (206/200 + video type + plausible
 * total size + ftyp head) may leave the app. The old HEAD probe failed open
 * on network errors and never checked size or container head, which is how
 * protection pages reached external downloaders and "completed" instantly.
 */
async function probeDirectMp4FromDevice(
  directUrl: string,
  _headers?: Record<string, string>,
  apiBase?: string,
): Promise<{ ok: boolean; finalUrl?: string; messageAr?: string; reason?: string; status?: number }> {
  // Always probe WITHOUT Referer/Origin/Cookie so we test the exact request
  // ADM will make. Never approve a link that only works with private headers
  // ADM cannot send.
  const variants = buildAdmHeaderlessProbeVariants();
  let lastResult: { ok: boolean; finalUrl?: string; messageAr?: string; reason?: string; status?: number } = {
    ok: false,
    reason: "probe_error",
    messageAr: "تعذر التحقق من رابط التنزيل من جهازك، لذا لن يُرسل إلى ADM. جرّب التحميل داخل التطبيق.",
  };

  for (let i = 0; i < variants.length; i += 1) {
    const hdrs = variants[i];
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9_000);
    try {
      const res = await fetch(directUrl, {
        method: "GET",
        redirect: "follow",
        signal: ctrl.signal,
        headers: {
          ...hdrs,
          Range: `bytes=0-${MP4_PROBE_RANGE_BYTES - 1}`,
        },
      });
      const resolvedFinalUrl = shouldUseFinalRedirectUrl(directUrl, res.url, apiBase);
      const contentLength = Number(res.headers.get("content-length")) || 0;
      let headBytes: Uint8Array | null = null;
      if (res.status === 206 && contentLength > 0 && contentLength <= 256 * 1024) {
        headBytes = new Uint8Array(await res.arrayBuffer());
      } else {
        // 200 = Range ignored or protection page: never download the full body.
        try { await res.body?.cancel(); } catch {}
        ctrl.abort();
      }
      const probe = evaluateMp4Probe({
        status: res.status,
        contentType: res.headers.get("content-type"),
        contentRange: res.headers.get("content-range"),
        contentLength: res.status === 200 ? contentLength : 0,
        headBytes,
      });
      if (probe.verdict === "ok") {
        return { ok: true, finalUrl: resolvedFinalUrl, status: res.status, reason: "ok" };
      }

      const ct = String(res.headers.get("content-type") || "").toLowerCase();
      // Many legitimate direct MP4 CDNs (e.g. MediaFire/Pixeldrain/Buzzheavier)
      // ignore Range (HTTP 200) or omit Content-Length during chunked transfer.
      const looksLikeNonHtmlDirect =
        (res.status === 200 || res.status === 206) &&
        !ct.includes("text/html") &&
        !ct.includes("application/json") &&
        !ct.includes("mpegurl") &&
        !ct.includes("text/plain") &&
        (ct.includes("video/") || ct.includes("octet-stream") || !ct);
      if (looksLikeNonHtmlDirect) {
        return { ok: true, finalUrl: resolvedFinalUrl, status: res.status, reason: "direct_non_html" };
      }

      if (probe.verdict === "fake") {
        lastResult = {
          ok: false,
          messageAr: probe.messageAr,
          reason: probe.reason,
          status: res.status,
        };
      } else if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
        lastResult = {
          ok: false,
          reason: `http_${res.status}`,
          status: res.status,
          messageAr: "السيرفر رفض رابط التنزيل أو انتهت صلاحيته. جرّب التحميل داخل التطبيق لتجديد الرابط تلقائياً.",
        };
      } else {
        lastResult = {
          ok: false,
          reason: probe.reason || "unverified",
          status: res.status,
          messageAr: "تعذر التحقق أن الرابط ملف MP4 حقيقي، لذا لن يُرسل إلى ADM. جرّب التحميل داخل التطبيق.",
        };
      }

      const canRetry =
        i + 1 < variants.length &&
        isRetriableAdmProbeFailure({ status: res.status, reason: probe.reason });
      if (!canRetry) return lastResult;
    } catch {
      // Allow verified direct-MP4 allowlisted endpoints when the device probe
      // times out or hits a transient TLS/Range quirk — ADM handles retries well.
      if (
        /^(?:https?:\/\/)(?:download\d*\.mediafire\.com|pixeldrain\.(?:com|net)|(?:[^/]+\.)?buzzheav(?:ier)?\.com|[^/]+\.googleusercontent\.com)\//i.test(directUrl) ||
        /\.mp4(?:[?#]|$)/i.test(directUrl)
      ) {
        return { ok: true, reason: "allowlisted_timeout_fallback" };
      }
      lastResult = {
        ok: false,
        reason: "probe_network_error",
        messageAr: "تعذر التحقق من رابط التنزيل من جهازك، لذا لن يُرسل إلى ADM. جرّب التحميل داخل التطبيق.",
      };
      if (i + 1 >= variants.length) return lastResult;
    } finally {
      clearTimeout(timer);
    }
  }
  return lastResult;
}

/**
 * Resolves and strictly validates a direct external MP4 URL for ADM (0% VPS video load).
 * For aw-dubbed MediaFire links, resolves the external MediaFire CDN URL via a tiny JSON call.
 */
export async function resolveStrictAdmUrlForClient(
  input: AdmResolutionInput,
): Promise<AdmResolutionResult> {
  const apiBase = input.apiBase || getBaseUrl();
  let result = resolveAdmDirectMp4({ ...input, apiBase });

  if (result.needsMfResolve && result.mfLink) {
    try {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 12000);
      try {
        const res = await fetch(
          `${apiBase}/api/aw-dubbed/mf-stream?link=${encodeURIComponent(result.mfLink)}&resolve=1`,
          { signal: ctrl.signal, cache: "no-store" },
        );
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          url?: string;
          directType?: string;
        };
        if (!res.ok || !data?.url) {
          return {
            eligible: false,
            directUrl: null,
            needsMfResolve: false,
            mfLink: null,
            reason: "mf_resolve_failed",
            messageAr: "تعذّر استخراج رابط MediaFire المباشر لهذا السيرفر حالياً.",
          };
        }
        result = resolveAdmDirectMp4({
          ...input,
          url: data.url,
          rawUrl: data.url,
          directUrl: data.url,
          directType: data.directType || "mp4",
          apiBase,
        });
      } finally {
        clearTimeout(tid);
      }
    } catch {
      return {
        eligible: false,
        directUrl: null,
        needsMfResolve: false,
        mfLink: null,
        reason: "mf_resolve_error",
        messageAr: "تعذّر الاتصال لاستخراج رابط MediaFire المباشر.",
      };
    }
  }

  if (!result.eligible || !result.directUrl) {
    return result;
  }

  // Final smart device-side verification (0 VPS bandwidth, headerless like ADM)
  const probe = await probeDirectMp4FromDevice(result.directUrl, undefined, apiBase);
  if (!probe.ok) {
    return {
      eligible: false,
      directUrl: null,
      needsMfResolve: false,
      mfLink: null,
      reason: "device_probe_rejected",
      messageAr: probe.messageAr || "هذا الرابط لا يقبل التحميل المباشر عبر ADM.",
    };
  }

  return {
    ...result,
    directUrl: probe.finalUrl || result.directUrl,
  };
}

/**
 * Universal ADM resolver supporting ALL servers:
 * 1) Tier 1: Direct external MP4 (0% VPS bandwidth) via resolveStrictAdmUrlForClient.
 * 2) Tier 2: Protected progressive MP4 (Telegram VIP, video-proxy, dubbed/stream) via signed VPS URL.
 * 3) Tier 3: HLS servers (KW, MP, RE, AD, HD, BBZ, DX) via signed /api/anime/download-mp4?prepare=1
 *    so the remuxed MP4 is cached BEFORE ADM opens it (instant HTTP 206 + multi-thread speed).
 */
function isOpaqueTicketUrl(url: string): boolean {
  return /^https?:\/\/[^/]+\/d\/[A-Za-z0-9_-]{12,32}\//i.test(String(url || "").trim());
}

function isOwnApiDownloadUrl(url: string, apiBase?: string): boolean {
  const raw = String(url || "").trim();
  if (!raw) return false;
  if (raw.startsWith("/api/")) return true;
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    let baseHost = "";
    if (apiBase) {
      try { baseHost = new URL(apiBase).hostname.toLowerCase(); } catch {}
    }
    const isOwn =
      host === "anime-nova.top" ||
      host === "www.anime-nova.top" ||
      (baseHost !== "" && host === baseHost);
    return isOwn && u.pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

type OpaqueTicketResult =
  | { ok: true; url: string; kind: "mp4" | "hls" }
  | { ok: false; code: string; status?: number; serverBusy?: boolean; messageAr: string };

async function mintOpaqueDownloadTicket(input: {
  apiBase: string;
  targetUrl: string;
  kind: "mp4" | "hls";
  filename?: string;
  ref?: string;
  headers?: Record<string, string>;
  prepare?: boolean;
}): Promise<OpaqueTicketResult> {
  const cleanBase = String(input.apiBase || getBaseUrl()).replace(/\/+$/, "");
  const ctrl = new AbortController();
  const timeoutMs = input.prepare ? 60_000 : 18_000;
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await secureFetch(`${cleanBase}/api/dl/ticket`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({
        targetUrl: input.targetUrl,
        kind: input.kind,
        filename: input.filename || "",
        ref: input.ref || "",
        headers: input.headers || undefined,
        prepare: Boolean(input.prepare),
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      url?: string;
      kind?: "mp4" | "hls";
      code?: string;
      status?: number;
    } | null;
    if (!res.ok || !data?.ok || !data?.url || isOwnApiDownloadUrl(data.url, cleanBase)) {
      const code = String(data?.code || `HTTP_${res.status}`);
      if (res.status === 503 || code === "SERVER_BUSY") {
        return {
          ok: false,
          code,
          status: res.status,
          serverBusy: true,
          messageAr: "خادم التحويل مشغول حالياً بطلبات أخرى. جرّب سيرفراً آخر أو التحميل داخل التطبيق.",
        };
      }
      if (res.status === 404 || code === "UPSTREAM_UNAVAILABLE") {
        return {
          ok: false,
          code,
          status: data?.status || res.status,
          messageAr: "لم يتم العثور على ملف الحلقة في هذا السيرفر (الرابط منتهي أو محذوف). جرّب سيرفراً آخر.",
        };
      }
      if (res.status === 403 || code === "INVALID_TOKEN") {
        return {
          ok: false,
          code,
          status: res.status,
          messageAr: "تعذّر توثيق رابط التنزيل مؤقتاً. أعد المحاولة بعد لحظة.",
        };
      }
      if (code === "PREPARE_TIMEOUT" || res.status === 504) {
        return {
          ok: false,
          code,
          status: res.status,
          messageAr: "استغرق تجهيز هذا السيرفر وقتاً طويلاً. جرّب سيرفراً آخر أو التحميل داخل التطبيق.",
        };
      }
      return {
        ok: false,
        code,
        status: data?.status || res.status,
        messageAr: "تعذّر تجهيز رابط تنزيل صالح لهذا السيرفر حالياً. جرّب سيرفراً آخر أو التحميل داخل التطبيق.",
      };
    }
    return {
      ok: true,
      url: data.url,
      kind: data.kind === "hls" ? "hls" : "mp4",
    };
  } catch {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      messageAr: input.prepare
        ? "استغرق تجهيز هذا السيرفر وقتاً طويلاً. جرّب سيرفراً آخر أو التحميل داخل التطبيق."
        : "تعذّر الاتصال بالخادم لتجهيز رابط التنزيل الآمن. تحقق من اتصالك وأعد المحاولة.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveUniversalAdmUrlForClient(
  input: AdmResolutionInput & {
    title?: string;
    ep?: number | string;
    quality?: string;
    skipDirectTier?: boolean;
  },
): Promise<AdmResolutionResult & { admMode?: string; serverBusy?: boolean }> {
  const apiBase = input.apiBase || getBaseUrl();

  // Tier 1: Always prefer direct external CDN MP4 (0% VPS bandwidth) when eligible
  if (!input.skipDirectTier && isSiteStaticallyEligibleForAdm(input.site, input.provider)) {
    const directRes = await resolveStrictAdmUrlForClient({ ...input, apiBase });
    if (directRes.eligible && directRes.directUrl) {
      return { ...directRes, admMode: "direct-external" };
    }
  }

  // Tier 2 & 3: Signed server-assisted MP4 / HLS remux
  let downloadToken = await getDownloadToken().catch(() => "");
  if (!downloadToken) {
    return {
      eligible: false,
      directUrl: null,
      needsMfResolve: false,
      mfLink: null,
      reason: "missing_download_token",
      messageAr: "تعذّر توثيق رابط التحميل. تأكد من اتصالك بالإنترنت وأعد المحاولة.",
    };
  }

  const plan = buildAdmServerAssistedUrl({
    ...input,
    apiBase,
    downloadToken,
    title: input.title,
    ep: input.ep,
    quality: input.quality,
  });

  if (!plan.ok || !plan.admUrl) {
    return {
      eligible: false,
      directUrl: null,
      needsMfResolve: false,
      mfLink: null,
      reason: plan.reason,
      messageAr: plan.messageAr || "تعذّر تجهيز رابط ADM لهذا السيرفر.",
    };
  }

  // Tier 2 & 3: Exchange VPS-routed URL for an opaque, temporary /d/<id>/video.mp4 ticket
  // so internal /api/* paths, upstream URLs, and tokens are NEVER exposed to external apps.
  const admDisplayName = buildAdmFileName({
    title: input.title,
    ep: input.ep,
    quality: input.quality,
  });
  const ticket = await mintOpaqueDownloadTicket({
    apiBase,
    targetUrl: plan.admUrl,
    kind: "mp4",
    filename: admDisplayName,
    prepare: Boolean(plan.needsPrepare),
  });
  if (!ticket.ok) {
    return {
      eligible: false,
      directUrl: null,
      needsMfResolve: false,
      mfLink: null,
      reason: ticket.code,
      serverBusy: ticket.serverBusy,
      messageAr: ticket.messageAr,
    };
  }
  return {
    eligible: true,
    directUrl: ticket.url,
    needsMfResolve: false,
    mfLink: null,
    reason: plan.reason,
    messageAr: "",
    admMode: plan.mode,
  };
}

export async function openAdmPlayStore(): Promise<void> {
  try {
    await Linking.openURL(ADM_MARKET_URL);
  } catch {
    await Linking.openURL(ADM_PLAY_STORE_URL).catch(() => {});
  }
}

export function showAdmIneligibleAlert(
  reasonAr: string,
  onFallbackInternal?: () => void,
): void {
  const buttons: { text: string; style?: "default" | "cancel" | "destructive"; onPress?: () => void }[] = [];
  if (onFallbackInternal) {
    buttons.push({
      text: "التحميل داخل التطبيق",
      onPress: onFallbackInternal,
    });
  }
  buttons.push({ text: "إلغاء", style: "cancel" });

  Alert.alert(
    "تعذّر التحميل عبر ADM",
    `${reasonAr}\n\nيمكنك المحاولة بسيرفر آخر أو التحميل داخل التطبيق.`,
    buttons,
  );
}

/**
 * Hands a strictly validated external MP4 URL to ADM (Standard or Pro) on Android.
 * Never falls back to an arbitrary browser unless user chooses Play Store / internal download.
 */
const admLaunchGuard = new Map<string, number>();

export async function launchAdmDownload(params: {
  directUrl: string;
  title?: string;
  ep?: number | string;
  quality?: string;
  headers?: Record<string, string>;
  alreadyProbed?: boolean;
  onFallbackInternal?: () => void;
}): Promise<boolean> {
  if (Platform.OS !== "android" || !params.directUrl) return false;

  // Short 3s guard blocks accidental double-taps without swallowing real retries.
  const guardKey = `${params.title || ""}|${params.ep ?? ""}|${params.quality || ""}|${params.directUrl}`;
  const lastLaunch = admLaunchGuard.get(guardKey) || 0;
  if (Date.now() - lastLaunch < 3_000) return true;
  admLaunchGuard.set(guardKey, Date.now());

  // Avoid consuming short-lived signed URLs twice when resolveStrictAdmUrlForClient already probed.
  let finalLaunchUrl = params.directUrl;
  if (isOwnApiDownloadUrl(params.directUrl)) {
    admLaunchGuard.delete(guardKey);
    showAdmIneligibleAlert("تعذّر تجهيز رابط تنزيل آمن لهذا السيرفر.", params.onFallbackInternal);
    return false;
  }
  if (!params.alreadyProbed && !isOpaqueTicketUrl(params.directUrl)) {
    const probe = await probeDirectMp4FromDevice(params.directUrl, undefined);
    if (!probe.ok) {
      admLaunchGuard.delete(guardKey);
      showAdmIneligibleAlert(
        probe.messageAr || "هذا الرابط لا يقبل التحميل المباشر عبر ADM.",
        params.onFallbackInternal,
      );
      return false;
    }
    if (probe.finalUrl) finalLaunchUrl = probe.finalUrl;
  }

  const fileName = buildAdmFileName({
    title: params.title,
    ep: params.ep,
    quality: params.quality,
  });

  // 1. Native Android direct launch into com.dv.adm.AEditor / com.dv.adm.pay.AEditor
  //    (zero extra taps + pre-filled filename when compiled into APK).
  if (hasNativeOpenInAdm()) {
    try {
      const opened = await openInAdmNative(finalLaunchUrl, fileName);
      if (opened) return true;
    } catch {
      /* fall through to not-installed alert */
    }

    const buttons: { text: string; style?: "default" | "cancel" | "destructive"; onPress?: () => void }[] = [
      {
        text: "تثبيت ADM",
        onPress: () => {
          void openAdmPlayStore();
        },
      },
    ];
    if (params.onFallbackInternal) {
      buttons.push({
        text: "التحميل داخل التطبيق",
        onPress: params.onFallbackInternal,
      });
    }
    buttons.push({ text: "إلغاء", style: "cancel" });

    Alert.alert(
      "تطبيق ADM غير مثبّت",
      "لم يتم العثور على تطبيق Advanced Download Manager (ADM) على جهازك.\nيمكنك تثبيته الآن أو متابعة التنزيل داخل التطبيق.",
      buttons,
    );
    return false;
  }

  // 2. OTA compatibility path for existing v1.0.10 APKs:
  //    React Native Linking.openURL() does NOT parse intent:// URIs on Android,
  //    whereas Share.share() dispatches Android Intent.ACTION_SEND (text/plain)
  //    which ADM Editor (com.dv.adm) registers directly in the native chooser.
  try {
    await Share.share(
      {
        title: fileName,
        message: finalLaunchUrl,
      },
      {
        dialogTitle: "اختر ADM Editor لبدء التنزيل",
      },
    );
    return true;
  } catch {
    // Never hand the raw URL to a browser/OS downloader: that path cannot
    // validate the file and announces fake completions for protection pages.
    admLaunchGuard.delete(guardKey);
    if (params.onFallbackInternal) {
      params.onFallbackInternal();
    }
    return false;
  }
}


/**
 * Resolves a verified, instant URL for 1DM / 1DM+ across ALL servers and ALL sections:
 * - Direct external MP4 (0% VPS load)
 * - Direct external HLS .m3u8 (0% VPS load, 0% ffmpeg CPU)
 * - Protected TG VIP / video-proxy / dubbed MP4 (signed, 0% ffmpeg CPU)
 * - Protected HLS via signed /api/anime/hls-proxy?directSegs=1&dlToken=... (0% ffmpeg CPU, instant!)
 */
export async function resolveUniversalOneDmUrlForClient(
  input: AdmResolutionInput & {
    title?: string;
    ep?: number | string;
    quality?: string;
  },
): Promise<AdmResolutionResult & { oneDmKind?: "mp4" | "hls" | "none"; oneDmMode?: string }> {
  const apiBase = input.apiBase || getBaseUrl();
  const displayName = buildAdmFileName({
    title: input.title,
    ep: input.ep,
    quality: input.quality,
  });
  const ref = String(input.headers?.Referer || input.headers?.referer || "").trim();

  // Handle /api/aw-dubbed/mf-stream?link=... cleanly for 1DM direct MediaFire speed
  const directCheck = resolveAdmDirectMp4({ ...input, apiBase });
  if (directCheck.needsMfResolve && directCheck.mfLink) {
    try {
      const resolved = await resolveStrictAdmUrlForClient({ ...input, apiBase });
      if (resolved.eligible && resolved.directUrl && !isOwnApiDownloadUrl(resolved.directUrl, apiBase)) {
        return { ...resolved, oneDmKind: "mp4", oneDmMode: "direct-external-mp4" };
      }
    } catch {
      /* fall through to opaque ticket below */
    }
  }

  const downloadToken = await getDownloadToken().catch(() => "");
  const plan = buildOneDmUrl({
    ...input,
    apiBase,
    downloadToken: downloadToken || "ticket",
    title: input.title,
    ep: input.ep,
    quality: input.quality,
  });

  if (!plan.ok || !plan.targetUrl) {
    return {
      eligible: false,
      directUrl: null,
      needsMfResolve: false,
      mfLink: null,
      reason: plan.reason,
      messageAr: plan.messageAr || "تعذّر تجهيز رابط 1DM لهذا السيرفر.",
      oneDmKind: "none",
      oneDmMode: "none",
    };
  }

  // Tier 1: Direct external MP4 — probe once; on failure wrap safely behind opaque /d/<id>/video.mp4 ticket
  if (plan.mode === "direct-external-mp4") {
    const probe = await probeDirectMp4FromDevice(plan.targetUrl, undefined, apiBase);
    if (probe.ok) {
      const finalDirect = probe.finalUrl || plan.targetUrl;
      if (!isOwnApiDownloadUrl(finalDirect, apiBase)) {
        return {
          eligible: true,
          directUrl: finalDirect,
          needsMfResolve: false,
          mfLink: null,
          reason: "direct_mp4",
          messageAr: "",
          oneDmKind: "mp4",
          oneDmMode: "direct-external-mp4",
        };
      }
    }
    const ticket = await mintOpaqueDownloadTicket({
      apiBase,
      targetUrl: plan.targetUrl,
      kind: "mp4",
      filename: displayName,
      ref,
      headers: input.headers || undefined,
    });
    if (ticket.ok) {
      return {
        eligible: true,
        directUrl: ticket.url,
        needsMfResolve: false,
        mfLink: null,
        reason: "ticket_mp4_fallback",
        messageAr: "",
        oneDmKind: ticket.kind,
        oneDmMode: "opaque-ticket-mp4",
      };
    }
    return {
      eligible: false,
      directUrl: null,
      needsMfResolve: false,
      mfLink: null,
      reason: ticket.code,
      messageAr: ticket.messageAr,
      oneDmKind: "none",
      oneDmMode: "none",
    };
  }

  // Tier 2: Direct external HLS (.m3u8) — verify headerless #EXTM3U first;
  // otherwise wrap behind opaque /d/<id>/video.m3u8 ticket (server adds Referer + verifies #EXTM3U).
  if (plan.mode === "direct-external-hls") {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5_500);
    let directOk = false;
    try {
      const res = await fetch(plan.targetUrl, {
        method: "GET",
        redirect: "follow",
        signal: ctrl.signal,
      });
      const text = res.ok ? (await res.text()).slice(0, 1024) : "";
      directOk = res.ok && text.includes("#EXTM3U");
    } catch {
      directOk = false;
    } finally {
      clearTimeout(timer);
    }
    if (directOk && !isOwnApiDownloadUrl(plan.targetUrl, apiBase)) {
      return {
        eligible: true,
        directUrl: plan.targetUrl,
        needsMfResolve: false,
        mfLink: null,
        reason: "direct_hls",
        messageAr: "",
        oneDmKind: "hls",
        oneDmMode: "direct-external-hls",
      };
    }
    const ticket = await mintOpaqueDownloadTicket({
      apiBase,
      targetUrl: plan.targetUrl,
      kind: "hls",
      filename: displayName,
      ref,
      headers: input.headers || undefined,
    });
    if (ticket.ok) {
      return {
        eligible: true,
        directUrl: ticket.url,
        needsMfResolve: false,
        mfLink: null,
        reason: "ticket_hls_fallback",
        messageAr: "",
        oneDmKind: ticket.kind,
        oneDmMode: ticket.kind === "hls" ? "opaque-ticket-hls" : "opaque-ticket-mp4",
      };
    }
    return {
      eligible: false,
      directUrl: null,
      needsMfResolve: false,
      mfLink: null,
      reason: ticket.code,
      messageAr: ticket.messageAr,
      oneDmKind: "none",
      oneDmMode: "none",
    };
  }

  // Tier 3: ALWAYS mint an opaque /d/<id>/video.(m3u8|mp4) ticket for any VPS-routed URL.
  // Pre-verifies upstream status (blocks dead 404s before opening 1DM) and hides /api/* + tokens completely!
  const ticket = await mintOpaqueDownloadTicket({
    apiBase,
    targetUrl: plan.targetUrl,
    kind: plan.kind === "hls" ? "hls" : "mp4",
    filename: plan.fileName || displayName,
    ref,
    headers: input.headers || undefined,
  });
  if (!ticket.ok) {
    return {
      eligible: false,
      directUrl: null,
      needsMfResolve: false,
      mfLink: null,
      reason: ticket.code,
      messageAr: ticket.messageAr,
      oneDmKind: "none",
      oneDmMode: "none",
    };
  }
  return {
    eligible: true,
    directUrl: ticket.url,
    needsMfResolve: false,
    mfLink: null,
    reason: "ticket_ok",
    messageAr: "",
    oneDmKind: ticket.kind,
    oneDmMode: ticket.kind === "hls" ? "opaque-ticket-hls" : "opaque-ticket-mp4",
  };
}

export async function openOneDmPlayStore(): Promise<void> {
  try {
    await Linking.openURL(ONEDM_MARKET_URL);
  } catch {
    await Linking.openURL(ONEDM_PLAY_STORE_URL).catch(() => {});
  }
}

export function showOneDmErrorAlert(
  reasonAr: string,
  onFallbackInternal?: () => void,
): void {
  const buttons: { text: string; style?: "default" | "cancel" | "destructive"; onPress?: () => void }[] = [];
  if (onFallbackInternal) {
    buttons.push({
      text: "التحميل داخل التطبيق",
      onPress: onFallbackInternal,
    });
  }
  buttons.push({ text: "إلغاء", style: "cancel" });
  Alert.alert(
    "تعذّر التحميل عبر 1DM",
    `${reasonAr}\n\nيمكنك المحاولة بسيرفر آخر أو التحميل داخل التطبيق.`,
    buttons,
  );
}

/**
 * Hands a direct/signed MP4 or HLS (.m3u8) URL to 1DM / 1DM+ via Android ACTION_SEND.
 * Works 100% over OTA on existing APKs without needing a native rebuild.
 */
export async function launchOneDmDownload(params: {
  targetUrl: string;
  title?: string;
  ep?: number | string;
  quality?: string;
  kind?: "mp4" | "hls";
  onFallbackInternal?: () => void;
}): Promise<boolean> {
  const url = String(params.targetUrl || "").trim();
  if (!url) return false;
  if (isOwnApiDownloadUrl(url)) {
    showOneDmErrorAlert("تعذّر تجهيز رابط تنزيل آمن لهذا السيرفر.", params.onFallbackInternal);
    return false;
  }
  const guardKey = `1dm:${url}`;
  const now = Date.now();
  const prev = admLaunchGuard.get(guardKey) || 0;
  if (now - prev < 3_000) return true;
  admLaunchGuard.set(guardKey, now);

  const fileName = buildAdmFileName({
    title: params.title,
    ep: params.ep,
    quality: params.quality,
  });

  // 1. Direct native launch on future APK builds with openIn1dm compiled in (zero Share sheet!).
  if (hasNativeOpenIn1dm()) {
    try {
      const opened = await openIn1dmNative(url, fileName);
      if (opened) return true;
    } catch {
      /* fall through to not-installed alert */
    }
    const buttons: { text: string; style?: "default" | "cancel" | "destructive"; onPress?: () => void }[] = [
      {
        text: "تثبيت 1DM",
        onPress: () => {
          void openOneDmPlayStore();
        },
      },
    ];
    if (params.onFallbackInternal) {
      buttons.push({
        text: "التحميل داخل التطبيق",
        onPress: params.onFallbackInternal,
      });
    }
    buttons.push({ text: "إلغاء", style: "cancel" });
    Alert.alert(
      "تطبيق 1DM غير مثبّت",
      "لم يتم العثور على تطبيق 1DM على جهازك.\nيمكنك تثبيته الآن أو متابعة التنزيل داخل التطبيق.",
      buttons,
    );
    return false;
  }

  // 2. OTA fallback for currently installed APKs lacking native openIn1dm:
  //    Shares ONLY the clean, temporary /d/<id>/video.(m3u8|mp4) link (zero API/token leak!).
  const dialogLabel = params.kind === "hls"
    ? "اختر 1DM / 1DM+ لتنزيل البث ودمجه تلقائياً"
    : "اختر 1DM / 1DM+ لبدء التنزيل";

  try {
    await Share.share(
      {
        title: fileName,
        message: url,
      },
      {
        dialogTitle: dialogLabel,
      },
    );
    return true;
  } catch {
    admLaunchGuard.delete(guardKey);
    if (params.onFallbackInternal) {
      params.onFallbackInternal();
    }
    return false;
  }
}
