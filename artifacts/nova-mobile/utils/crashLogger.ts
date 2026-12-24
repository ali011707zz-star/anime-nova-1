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
import * as Updates from "expo-updates";

const STORAGE_KEY = "nova-crash-log";
const MAX_ENTRIES = 100;
/** Sent with every report so Anime Nova and Nova Film stay distinguishable. */
export const CRASH_APP_ID = "anime-nova";

export interface CrashEntry {
  ts: number;
  app?: string;
  type: "js" | "promise" | "render" | "player" | "network" | "telemetry";
  message: string;
  stack?: string;
  context?: string;   // معلومات إضافية: اسم الشاشة / المصدر / URL
  isFatal?: boolean;
  appVersion?: string;
  deviceModel?: string;
  platform?: string;
  otaUpdateId?: string;
}

/** OTA update id running right now (short form is enough to identify it). */
export function currentOtaUpdateId(): string {
  try {
    return Updates.updateId || "";
  } catch {
    return "";
  }
}

/* ─── الشاشة الحالية (سياق لتقارير الأعطال) ───
   يُحدَّث من _layout عند كل تنقّل. المسار فقط بلا query، والمعرّفات
   الرقمية/الطويلة تُستبدل بـ [id] — لا بيانات شخصية إضافية. */
let _currentScreen = "";
export function setCurrentCrashScreen(pathname: string | null | undefined): void {
  try {
    const clean = String(pathname || "")
      .split("?")[0]
      .split("#")[0]
      .split("/")
      .map((seg) => (/^\d+$/.test(seg) || /^[0-9a-f]{24,}$/i.test(seg) ? "[id]" : seg))
      .join("/")
      .slice(0, 120);
    _currentScreen = clean;
    if (clean) {
      try { Sentry.setTag("screen", clean); } catch {}
    }
  } catch {}
}

/**
 * Expo fetch stream bridge closes the JS ReadableStream after a cancel/abort
 * already errored it; the polyfill throws this exact TypeError globally.
 * It is benign (playback/subtitles already moved on) but was ~87% of all
 * crash reports and rate-limited real ones away, so never report it.
 */
export function isBenignStreamCloseError(message: unknown): boolean {
  return String(message ?? "").includes("The stream is not in a state that permits close");
}

/* ─── حفظ محلي ─── */
export async function logCrash(entry: Omit<CrashEntry, "ts">): Promise<void> {
  if (!entry.isFatal && isBenignStreamCloseError(entry.message)) return;
  const screenContext = _currentScreen ? `screen:${_currentScreen}` : "";
  const context = entry.context
    ? screenContext && !entry.context.includes(screenContext)
      ? `${entry.context} | ${screenContext}`
      : entry.context
    : screenContext || undefined;
  const otaUpdateId = entry.otaUpdateId || currentOtaUpdateId() || undefined;
  const full: CrashEntry = { ...entry, app: CRASH_APP_ID, context, otaUpdateId, ts: Date.now() };
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    const existing: CrashEntry[] = raw ? JSON.parse(raw) : [];
    const updated = [full, ...existing].slice(0, MAX_ENTRIES);
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  } catch {}

  // رفع للسيرفر في الخلفية (لا نُعيق التطبيق)
  uploadCrash(full).catch(() => {});
}

/* ─── معلومات الجهاز (تُقرأ مرة واحدة فقط) ─── */
let _deviceInfo: { appVersion: string; deviceModel: string } | null = null;
function getDeviceInfo() {
  if (!_deviceInfo) {
    const nativeVer = Constants.expoConfig?.version ?? (Constants.manifest as { version?: string } | null)?.version ?? "unknown";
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
        app: CRASH_APP_ID,
        platform: Platform.OS,
        version: Platform.Version,
        appVersion,
        deviceModel,
        otaUpdateId: entry.otaUpdateId || currentOtaUpdateId() || undefined,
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
    const entries: CrashEntry[] = raw ? JSON.parse(raw) : [];
    // Sampled playback telemetry is not a crash; keep it out of the log UI.
    return entries.filter((entry) => entry.type !== "telemetry");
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
  try {
    const otaId = currentOtaUpdateId();
    if (otaId) Sentry.setTag("ota_update_id", otaId.slice(0, 8));
  } catch {}
  // ── JS exceptions ──
  try {
    const ErrorUtils = (globalThis as any).ErrorUtils;
    if (ErrorUtils?.setGlobalHandler) {
      const prev = ErrorUtils.getGlobalHandler?.();
      ErrorUtils.setGlobalHandler((error: Error, isFatal?: boolean) => {
        if (!isFatal && isBenignStreamCloseError(error?.message ?? String(error))) {
          if (prev) prev(error, isFatal);
          return;
        }
        logCrash({
          type: "js",
          isFatal: !!isFatal,
          message: `[${isFatal ? "FATAL" : "NON-FATAL"}] ${error?.message ?? String(error)}`,
          stack: error?.stack?.slice(0, 1000),
        }).catch(() => {});
        try { Sentry.captureException(error); } catch {}
        if (prev) prev(error, isFatal);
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
        if (isBenignStreamCloseError(reason?.message ?? String(reason))) return;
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
export function logPlayerError(opts: {
  message: string;
  url?: string;
  site?: string;
  isFatal?: boolean;
}): void {
  logCrash({
    type: "player",
    message: opts.message,
    context: [opts.site, opts.url?.slice(0, 120)].filter(Boolean).join(" | "),
    isFatal: opts.isFatal,
  }).catch(() => {});
  /* Breadcrumb: لو حصل كراش أصلي (native) بعد ثوانٍ من هذا الخطأ، سيظهر هذا
     السطر في تقرير Sentry كآخر حدث قبل الكراش — مهم لأن الكراش نفسه لا يترك
     أثراً JS يمكن التقاطه مباشرة. */
  try {
    Sentry.addBreadcrumb({
      category: "player",
      message: opts.message,
      data: { url: opts.url?.slice(0, 200), site: opts.site },
      level: opts.isFatal ? "error" : "warning",
    });
  } catch {}
}
