/**
 * qualityPolicy.ts — data-saver setting + current quality cap.
 *
 * No native network module is added (that would break OTA): the automatic
 * cap only fires on a proven metered signal from navigator.connection
 * where the platform exposes it (web/WebView). On native phones that
 * signal is absent, so nothing is guessed — the 720p default plus this
 * manual toggle (480p cap) are the conservative fallback.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { capHeightForConnection } from "./qualityPolicyLogic.mjs";

const STORAGE_KEY = "nova-data-saver-cap";

let cachedValue: boolean | null = null;
const listeners = new Set<(enabled: boolean) => void>();

export async function getDataSaverCap(): Promise<boolean> {
  if (cachedValue !== null) return cachedValue;
  try {
    cachedValue = (await AsyncStorage.getItem(STORAGE_KEY)) === "1";
  } catch {
    cachedValue = false;
  }
  return cachedValue;
}

export function getDataSaverCapSync(): boolean {
  return cachedValue === true;
}

export async function setDataSaverCap(enabled: boolean): Promise<void> {
  cachedValue = Boolean(enabled);
  try {
    await AsyncStorage.setItem(STORAGE_KEY, cachedValue ? "1" : "0");
  } catch {}
  listeners.forEach((fn) => {
    try { fn(cachedValue as boolean); } catch {}
  });
}

export function subscribeDataSaverCap(listener: (enabled: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Warm the cache at import so watch screens can read the cap synchronously.
void getDataSaverCap().catch(() => {});

/** Current cap height (480/360) or null when uncapped. */
export function currentQualityCapHeight(): number | null {
  let connection: { saveData?: boolean; type?: string; effectiveType?: string } | null = null;
  try {
    connection = (globalThis as any).navigator?.connection ?? null;
  } catch {}
  return capHeightForConnection(connection, { dataSaver: getDataSaverCapSync() });
}
