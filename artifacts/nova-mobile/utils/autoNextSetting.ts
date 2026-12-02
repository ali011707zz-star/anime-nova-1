import AsyncStorage from "@react-native-async-storage/async-storage";

const STORAGE_KEY = "nova-auto-next-same-server";

let cachedValue: boolean | null = null;
const listeners = new Set<(enabled: boolean) => void>();

export async function getAutoNextSameServer(): Promise<boolean> {
  if (cachedValue !== null) return cachedValue;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    cachedValue = raw === null ? true : raw === "1";
    return cachedValue;
  } catch {
    return true;
  }
}

export function getAutoNextSameServerSync(): boolean {
  return cachedValue === null ? true : cachedValue;
}

export async function setAutoNextSameServer(enabled: boolean): Promise<void> {
  cachedValue = Boolean(enabled);
  try {
    await AsyncStorage.setItem(STORAGE_KEY, cachedValue ? "1" : "0");
  } catch {}
  listeners.forEach((fn) => {
    try { fn(cachedValue as boolean); } catch {}
  });
}

export function subscribeAutoNextSameServer(listener: (enabled: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
