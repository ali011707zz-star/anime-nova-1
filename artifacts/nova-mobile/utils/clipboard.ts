import { NativeModules, Platform, Share } from "react-native";

/**
 * Safely copies text to system clipboard across Android, iOS, and Web
 * without requiring any extra native Expo modules (OTA-safe).
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  const clean = String(text || "").trim();
  if (!clean) return false;

  try {
    if (Platform.OS === "web") {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(clean);
        return true;
      }
      return false;
    }

    // React Native core built-in Clipboard module (present in RN 0.81 Android/iOS APKs)
    const rnClipboard = (NativeModules as any)?.Clipboard || (NativeModules as any)?.RNCClipboard;
    if (rnClipboard && typeof rnClipboard.setString === "function") {
      rnClipboard.setString(clean);
      return true;
    }

    // Secondary attempt via dynamic require of react-native legacy export
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const rn = require("react-native");
      if (rn?.Clipboard && typeof rn.Clipboard.setString === "function") {
        rn.Clipboard.setString(clean);
        return true;
      }
    } catch {}

    // Final graceful fallback so the user still gets the text
    await Share.share({ message: clean });
    return true;
  } catch {
    return false;
  }
}
