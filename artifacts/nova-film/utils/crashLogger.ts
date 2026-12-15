/**
 * crashLogger.ts — نظام تسجيل الأعطال (Server-First مثل Firebase Crashlytics)
 *
 * يحفظ الأخطاء محلياً في AsyncStorage ويرفعها للسيرفر فور حدوثها.
 * الهدف: رؤية الأعطال في الوقت الفعلي دون الحاجة لـ ADB أو الوصول للجهاز.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getBaseUrl } from "@/utils/api";
import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Sentry from "@sentry/react-native";

const STORAGE_KEY = "nova-crash-log";
const MAX_ENTRIES = 100;

export interface CrashEntry {
  ts: number;
  app: "nova-film";
  type: "js" | "promise" | "render" | "player" | "network";
  message: string;
  stack?: string;
  context?: string;   // معلومات إضافية: اسم الشاشة / المصدر / URL
  isFatal?: boolean;
  appVersion?: string;
  deviceModel?: string;
  platform?: string;
}

/* ─── حفظ محلي ─── */
export async function logCrash(entry: Omit<CrashEntry, "ts" | "app">): Promise<void> {
  // Always tag the app: Nova Film and Anime Nova share the crash endpoint,
  // and untagged reports were indistinguishable in the admin panel.
  const full: CrashEntry = { ...entry, app: "nova-film", ts: Date.now() };
  uploadCrash(full).catch(() => {});
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    const existing: CrashEntry[] = raw ? JSON.parse(raw) : [];
    const updated = [full, ...existing].slice(0, MAX_ENTRIES);
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  } catch {}
}

/* ─── معلومات الجهاز (تُقرأ مرة واحدة فقط) ─── */
let _deviceInfo: { appVersion: string; deviceModel: string } | null = null;
function getDeviceInfo() {
  if (!_deviceInfo) {
    const nativeVer = Constants.expoConfig?.version ?? (Constants.manifest as any)?.version ?? "unknown";
    // Platform.constants يحتوي على معلومات الجهاز في RN
    const pc = (Platform.constants as any);
    const model = pc?.Model ?? pc?.systemName ?? Platform.OS;
    _deviceInfo = {
      appVersion: String(nativeVer),
      deviceModel: String(model),
    };
  }
  return _deviceInfo;
}

/* ─── رفع للسيرفر ─── */
async function uploadCrash(entry: CrashEntry): Promise<void> {
  try {
    const base = getBaseUrl();
    const { appVersion, deviceModel } = getDeviceInfo();
    await fetch(`${base}/api/crash-report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...entry,
        app: "nova-film",
        platform: Platform.OS,
        version: Platform.Version,
        appVersion,
        deviceModel,
      }),
      // timeout قصير حتى لا يُعيق التطبيق
      signal: AbortSignal.timeout?.(5000),
    });
  } catch {
    // صامت — الحفظ المحلي كافٍ كبديل
  }
}

/* ─── قراءة السجل المحلي ─── */
export async function getCrashLog(): Promise<CrashEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

/* ─── مسح السجل ─── */
export async function clearCrashLog(): Promise<void> {
  try {
    await AsyncStorage.removeItem(STORAGE_KEY);
  } catch {}
}

/* ─── تثبيت المعالجات العالمية — يُستدعى مرة واحدة في _layout.tsx ─── */
export function installGlobalCrashHandlers(): void {
  // ── JS exceptions ──
  try {
    const ErrorUtils = (globalThis as any).ErrorUtils;
    if (ErrorUtils?.setGlobalHandler) {
      const prev = ErrorUtils.getGlobalHandler?.();
      ErrorUtils.setGlobalHandler((error: Error, isFatal?: boolean) => {
        logCrash({
          type: "js",
          isFatal: !!isFatal,
          message: `[${isFatal ? "FATAL" : "NON-FATAL"}] ${error?.message ?? String(error)}`,
          stack: error?.stack?.slice(0, 1000),
        }).catch(() => {});
        try { Sentry.captureException(error); } catch {}
        if (prev && __DEV__) prev(error, false);
      });
    }
  } catch {}

  // ── Unhandled Promise rejections ──
  try {
    const win = globalThis as any;
    if (typeof win.addEventListener === "function") {
      win.addEventListener("unhandledrejection", (event: any) => {
        const reason = event?.reason;
        // تجاهل AbortError — هذه طبيعية عند إلغاء الطلبات
        if (reason?.name === "AbortError" || reason?.message?.includes("aborted")) return;
        logCrash({
          type: "promise",
          message: reason?.message ?? String(reason),
          stack: reason?.stack?.slice(0, 600),
        }).catch(() => {});
      });
    }
  } catch {}
}

/* ─── تسجيل أخطاء المشغّل (يُستدعى من RiftPlayer) ─── */
// Rate limit: a failing source can fire statusChange(error) repeatedly
// while auto-cycling; one report per message+site per minute, max 10/min.
const playerErrorSeen = new Map<string, number>();
let playerErrorWindowStart = 0;
let playerErrorWindowCount = 0;

function sanitizePlayerUrl(url?: string): string {
  if (!url) return "";
  try {
    const u = new URL(url);
    // Host + path only: signed query tokens never leave the device.
    return `${u.hostname}${u.pathname}`.slice(0, 160);
  } catch {
    return url.split("?")[0].slice(0, 160);
  }
}

export function logPlayerError(opts: {
  message: string;
  url?: string;
  site?: string;
  isFatal?: boolean;
}): void {
  const now = Date.now();
  if (now - playerErrorWindowStart > 60_000) {
    playerErrorWindowStart = now;
    playerErrorWindowCount = 0;
  }
  const dedupeKey = `${opts.site || ""}|${opts.message}`;
  const last = playerErrorSeen.get(dedupeKey) || 0;
  if (now - last < 60_000 || playerErrorWindowCount >= 10) return;
  playerErrorSeen.set(dedupeKey, now);
  if (playerErrorSeen.size > 50) {
    for (const [k, ts] of playerErrorSeen) {
      if (now - ts > 60_000) playerErrorSeen.delete(k);
    }
  }
  playerErrorWindowCount += 1;
  const safeUrl = sanitizePlayerUrl(opts.url);
  logCrash({
    type: "player",
    message: opts.message,
    context: [opts.site, safeUrl].filter(Boolean).join(" | "),
    isFatal: opts.isFatal,
  }).catch(() => {});
  /* Breadcrumb: لو حصل كراش أصلي (native) بعد ثوانٍ من هذا الخطأ، سيظهر هذا
     السطر في تقرير Sentry كآخر حدث قبل الكراش — مهم لأن الكراش نفسه لا يترك
     أثراً JS يمكن التقاطه مباشرة. */
  try {
    Sentry.addBreadcrumb({
      category: "player",
      message: opts.message,
      data: { app: "nova-film", url: safeUrl, site: opts.site },
      level: opts.isFatal ? "error" : "warning",
    });
  } catch {}
}
