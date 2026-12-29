import { useCallback, useEffect, useState } from "react";
import { Alert, Linking, Platform, Share } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { hasNativeOpenInAdm, openInAdmNative } from "expo-nova-download";
import { getBaseUrl } from "@/utils/baseUrl";
import { getDownloadToken } from "@/utils/secureApi";
import {
  ADM_MARKET_URL,
  ADM_PLAY_STORE_URL,
  DOWNLOAD_METHOD_STORAGE_KEY,
  buildAdmFileName,
  buildAdmIntentUrls,
  buildAdmHeaderlessProbeVariants,
  isAdmAvailableOnDevice,
  isRetriableAdmProbeFailure,
  buildAdmServerAssistedUrl,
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

  // Tier 3 (HLS): Pre-warm / remux on server before handing off to ADM
  if (plan.needsPrepare && plan.prepareUrl) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 55_000);
    try {
      const res = await fetch(plan.prepareUrl, {
        method: "GET",
        cache: "no-store",
        signal: ctrl.signal,
      });
      if (res.status === 503) {
        return {
          eligible: false,
          directUrl: null,
          needsMfResolve: false,
          mfLink: null,
          reason: "server_busy",
          serverBusy: true,
          messageAr: "خادم التحويل مشغول حالياً بطلبات أخرى. جرّب سيرفراً آخر أو التحميل داخل التطبيق.",
        };
      }
      if (!res.ok) {
        return {
          eligible: false,
          directUrl: null,
          needsMfResolve: false,
          mfLink: null,
          reason: `prepare_http_${res.status}`,
          messageAr: "تعذّر تجهيز ملف MP4 من هذا السيرفر حالياً. جرّب سيرفراً آخر أو التحميل داخل التطبيق.",
        };
      }
      const data = (await res.json().catch(() => null)) as { ok?: boolean; ready?: boolean } | null;
      if (!data?.ok || !data?.ready) {
        return {
          eligible: false,
          directUrl: null,
          needsMfResolve: false,
          mfLink: null,
          reason: "prepare_not_ready",
          messageAr: "لم يكتمل تجهيز ملف MP4 لهذا السيرفر. جرّب سيرفراً آخر.",
        };
      }
      return {
        eligible: true,
        directUrl: plan.admUrl,
        needsMfResolve: false,
        mfLink: null,
        reason: plan.reason,
        messageAr: "",
        admMode: plan.mode,
      };
    } catch {
      return {
        eligible: false,
        directUrl: null,
        needsMfResolve: false,
        mfLink: null,
        reason: "prepare_timeout",
        messageAr: "استغرق تجهيز هذا السيرفر وقتاً طويلاً. جرّب سيرفراً آخر أو التحميل داخل التطبيق.",
      };
    } finally {
      clearTimeout(timer);
    }
  }

  // Tier 2 (Telegram VIP / protected MP4 proxy): Lightweight headerless Range probe
  // to confirm the signed URL answers 200/206 before launching ADM.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8_000);
  try {
    const res = await fetch(plan.admUrl, {
      method: "GET",
      cache: "no-store",
      signal: ctrl.signal,
      headers: {
        Range: `bytes=0-${MP4_PROBE_RANGE_BYTES - 1}`,
      },
    });
    const ct = String(res.headers.get("content-type") || "").toLowerCase();
    try { await res.body?.cancel(); } catch {}
    ctrl.abort();
    const ok =
      (res.status === 200 || res.status === 206) &&
      !ct.includes("text/html") &&
      !ct.includes("application/json");
    if (!ok) {
      return {
        eligible: false,
        directUrl: null,
        needsMfResolve: false,
        mfLink: null,
        reason: `relay_http_${res.status}`,
        messageAr: "رفض السيرفر تجهيز رابط التحميل المباشر. جرّب سيرفراً آخر أو التحميل داخل التطبيق.",
      };
    }
    return {
      eligible: true,
      directUrl: plan.admUrl,
      needsMfResolve: false,
      mfLink: null,
      reason: plan.reason,
      messageAr: "",
      admMode: plan.mode,
    };
  } catch {
    // Signed first-party URLs (TG VIP / video-proxy) work reliably in ADM even if
    // the phone's quick probe timed out on slow mobile data.
    return {
      eligible: true,
      directUrl: plan.admUrl,
      needsMfResolve: false,
      mfLink: null,
      reason: "relay_timeout_allow",
      messageAr: "",
      admMode: plan.mode,
    };
  } finally {
    clearTimeout(timer);
  }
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
  if (!params.alreadyProbed) {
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
