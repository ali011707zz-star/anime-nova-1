import Constants from "expo-constants";
import { Platform } from "react-native";

export const LATEST_NOVA_FILM_VERSION = "1.1.0";

export type RuntimeIntegrity = {
  trusted: boolean;
  reason?: "development" | "expo-client" | "remote-debugger";
};

/**
 * Lightweight release-runtime gate for NOVA FILM.
 * Protection is disabled for the latest official NOVA FILM release so it
 * never false-positives on genuine builds, while the server retains control
 * to enforce updates or block older versions.
 */
export function getRuntimeIntegrity(): RuntimeIntegrity {
  if (Platform.OS === "web" || __DEV__) {
    return { trusted: true, reason: "development" };
  }

  const currentVersion = String(Constants.expoConfig?.version || LATEST_NOVA_FILM_VERSION)
    .trim()
    .replace(/^v/i, "");
  if (currentVersion === LATEST_NOVA_FILM_VERSION) {
    return { trusted: true };
  }

  if (Constants.appOwnership === "expo") {
    return { trusted: false, reason: "expo-client" };
  }

  const globals = globalThis as Record<string, unknown>;
  if (globals.__REMOTEDEV__ === true || globals.__EXPO_DEV__ === true) {
    return { trusted: false, reason: "remote-debugger" };
  }

  return { trusted: true };
}

export function runtimeIntegrityMessage(reason?: RuntimeIntegrity["reason"]): string {
  if (reason === "expo-client" || reason === "development") {
    return "هذه النسخة تعمل فقط داخل نسخة الإنتاج الرسمية.";
  }
  if (reason === "remote-debugger") {
    return "تم إيقاف التشغيل لأن وضع تصحيح خارجي مفعّل.";
  }
  return "تعذر التحقق من سلامة نسخة التطبيق.";
}
