import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";

export type PlayerStyleMode = "crimson" | "classic";

const PLAYER_STYLE_KEY = "nova-player-style-v1";

let cachedStyle: PlayerStyleMode = "crimson";
let hydrated = false;
const listeners = new Set<(m: PlayerStyleMode) => void>();

export function getCachedPlayerStyle(): PlayerStyleMode {
  return cachedStyle;
}

export async function hydratePlayerStyle(): Promise<PlayerStyleMode> {
  if (hydrated) return cachedStyle;
  try {
    const raw = await AsyncStorage.getItem(PLAYER_STYLE_KEY);
    if (raw === "classic" || raw === "crimson") {
      cachedStyle = raw;
    }
  } catch {}
  hydrated = true;
  listeners.forEach((fn) => {
    try { fn(cachedStyle); } catch {}
  });
  return cachedStyle;
}

export async function setPlayerStyleMode(mode: PlayerStyleMode): Promise<void> {
  cachedStyle = mode;
  hydrated = true;
  listeners.forEach((fn) => {
    try { fn(mode); } catch {}
  });
  try {
    await AsyncStorage.setItem(PLAYER_STYLE_KEY, mode);
  } catch {}
}

export function usePlayerStyle(): [PlayerStyleMode, (mode: PlayerStyleMode) => void] {
  const [mode, setMode] = useState<PlayerStyleMode>(cachedStyle);

  useEffect(() => {
    const listener = (next: PlayerStyleMode) => setMode(next);
    listeners.add(listener);
    if (!hydrated) {
      void hydratePlayerStyle();
    } else if (mode !== cachedStyle) {
      setMode(cachedStyle);
    }
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const update = (next: PlayerStyleMode) => {
    void setPlayerStyleMode(next);
  };

  return [mode, update];
}
