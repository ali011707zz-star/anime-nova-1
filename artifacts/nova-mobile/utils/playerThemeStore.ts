import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";

export type PlayerStyleMode = "crimson" | "classic";
export type PlayerContentFit = "contain" | "cover" | "fill";

const PLAYER_STYLE_KEY = "nova-player-style-v1";
const PLAYER_FIT_KEY = "nova-player-content-fit-v1";

let cachedStyle: PlayerStyleMode = "crimson";
let styleHydrated = false;
const styleListeners = new Set<(m: PlayerStyleMode) => void>();

let cachedFit: PlayerContentFit = "contain";
let fitHydrated = false;
const fitListeners = new Set<(f: PlayerContentFit) => void>();

function isValidFit(raw: string | null): raw is PlayerContentFit {
  return raw === "contain" || raw === "cover" || raw === "fill";
}

export function getCachedPlayerStyle(): PlayerStyleMode {
  return cachedStyle;
}

export async function hydratePlayerStyle(): Promise<PlayerStyleMode> {
  if (styleHydrated) return cachedStyle;
  try {
    const raw = await AsyncStorage.getItem(PLAYER_STYLE_KEY);
    if (raw === "classic" || raw === "crimson") {
      cachedStyle = raw;
    }
  } catch {}
  styleHydrated = true;
  styleListeners.forEach((fn) => {
    try { fn(cachedStyle); } catch {}
  });
  return cachedStyle;
}

export async function setPlayerStyleMode(mode: PlayerStyleMode): Promise<void> {
  cachedStyle = mode;
  styleHydrated = true;
  styleListeners.forEach((fn) => {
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
    styleListeners.add(listener);
    if (!styleHydrated) {
      void hydratePlayerStyle();
    } else if (mode !== cachedStyle) {
      setMode(cachedStyle);
    }
    return () => {
      styleListeners.delete(listener);
    };
  }, []);
  const update = (next: PlayerStyleMode) => {
    void setPlayerStyleMode(next);
  };
  return [mode, update];
}

export function getCachedPlayerContentFit(): PlayerContentFit {
  return cachedFit;
}

export async function hydratePlayerContentFit(): Promise<PlayerContentFit> {
  if (fitHydrated) return cachedFit;
  try {
    const raw = await AsyncStorage.getItem(PLAYER_FIT_KEY);
    if (isValidFit(raw)) {
      cachedFit = raw;
    }
  } catch {}
  fitHydrated = true;
  fitListeners.forEach((fn) => {
    try { fn(cachedFit); } catch {}
  });
  return cachedFit;
}

export async function setPlayerContentFitMode(fit: PlayerContentFit): Promise<void> {
  cachedFit = fit;
  fitHydrated = true;
  fitListeners.forEach((fn) => {
    try { fn(fit); } catch {}
  });
  try {
    await AsyncStorage.setItem(PLAYER_FIT_KEY, fit);
  } catch {}
}

export function usePlayerContentFit(): [PlayerContentFit, (fit: PlayerContentFit) => void] {
  const [fit, setFit] = useState<PlayerContentFit>(cachedFit);
  useEffect(() => {
    const listener = (next: PlayerContentFit) => setFit(next);
    fitListeners.add(listener);
    if (!fitHydrated) {
      void hydratePlayerContentFit();
    } else if (fit !== cachedFit) {
      setFit(cachedFit);
    }
    return () => {
      fitListeners.delete(listener);
    };
  }, []);
  const update = (next: PlayerContentFit) => {
    void setPlayerContentFitMode(next);
  };
  return [fit, update];
}
