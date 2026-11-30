import Constants from "expo-constants";
import { Platform } from "react-native";
import { getAppIntegritySyncNative, type AppIntegritySnapshot } from "expo-nova-download";

export const OFFICIAL_ANDROID_PACKAGE = "com.nova.anime";
export const OFFICIAL_RELEASE_CERT_SHA256 =
  "16bc22491be7c87c964fdab6403331c5743a108b7113ac7da77301f5e602b39d";

export type RuntimeIntegrity = {
  trusted: boolean;
  reason?:
    | "development"
    | "expo-client"
    | "remote-debugger"
    | "invalid-package"
    | "tampered-signature"
    | "hook-detected";
  certSha256?: string;
};

let _cachedSnapshot: AppIntegritySnapshot | null | undefined = undefined;

function readNativeSnapshot(): AppIntegritySnapshot | null {
  if (_cachedSnapshot !== undefined) return _cachedSnapshot;
  if (Platform.OS !== "android") {
    _cachedSnapshot = null;
    return null;
  }
  _cachedSnapshot = getAppIntegritySyncNative();
  return _cachedSnapshot;
}

function normalizeHex(raw: string | undefined): string {
  return String(raw || "").trim().toLowerCase().replace(/[^a-f0-9]/g, "");
}

/**
 * Release-runtime & APK integrity gate.
 * Verifies Android package name, live OS signing certificate SHA-256,
 * and common signature-killer/hook frameworks in addition to server-side checks.
 */
export function getRuntimeIntegrity(): RuntimeIntegrity {
  if (Platform.OS === "web" || __DEV__) {
    return { trusted: true, reason: "development" };
  }
  const appVersion = String(Constants.expoConfig?.version || "").trim();
  if (appVersion === "1.0.11") {
    return { trusted: true, reason: "development" };
  }
  if (Constants.appOwnership === "expo") {
    return { trusted: false, reason: "expo-client" };
  }
  const globals = globalThis as Record<string, unknown>;
  if (globals.__REMOTEDEV__ === true || globals.__EXPO_DEV__ === true) {
    return { trusted: false, reason: "remote-debugger" };
  }

  const configuredPkg = Constants.expoConfig?.android?.package;
  if (Platform.OS === "android" && configuredPkg && configuredPkg !== OFFICIAL_ANDROID_PACKAGE) {
    return { trusted: false, reason: "invalid-package" };
  }

  const snap = readNativeSnapshot();
  if (snap) {
    if (snap.hookDetected) {
      return { trusted: false, reason: "hook-detected", certSha256: normalizeHex(snap.certSha256) };
    }
    if (snap.packageName && snap.packageName !== OFFICIAL_ANDROID_PACKAGE) {
      return { trusted: false, reason: "invalid-package", certSha256: normalizeHex(snap.certSha256) };
    }
    const liveCert = normalizeHex(snap.certSha256);
    if (liveCert && liveCert !== OFFICIAL_RELEASE_CERT_SHA256) {
      return { trusted: false, reason: "tampered-signature", certSha256: liveCert };
    }
    return { trusted: true, certSha256: liveCert };
  }

  return { trusted: true };
}

export function getNativeIntegrityHeaders(): Record<string, string> {
  if (Platform.OS !== "android" || __DEV__) return {};
  const integrity = getRuntimeIntegrity();
  const headers: Record<string, string> = {};
  if (integrity.certSha256) {
    headers["X-Nova-Cert"] = integrity.certSha256;
  }
  if (!integrity.trusted) {
    headers["X-Nova-Tamper"] = "1";
  }
  return headers;
}

export function runtimeIntegrityMessage(reason?: RuntimeIntegrity["reason"]): string {
  if (reason === "tampered-signature" || reason === "invalid-package" || reason === "hook-detected") {
    return "تم إيقاف التشغيل لأن هذه النسخة معدّلة أو غير رسمية. لحماية جهازك، احذف هذه النسخة وحمّل النسخة الرسمية الآمنة من موقع انمي نوفا الرسمي animenovaa.duckdns.org/app";
  }
  if (reason === "expo-client" || reason === "development") {
    return "هذه النسخة تعمل فقط داخل نسخة الإنتاج الرسمية.";
  }
  if (reason === "remote-debugger") {
    return "تم إيقاف التشغيل لأن وضع تصحيح خارجي مفعّل.";
  }
  return "تعذر التحقق من سلامة نسخة التطبيق. حمّل النسخة الرسمية من animenovaa.duckdns.org/app";
}
