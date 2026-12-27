import { useEffect, useState, useCallback } from "react";
import {
  WEB_PREFS_EVENT,
  WEB_THEME_STORAGE_KEY,
  WEB_POSTER_SIZE_KEY,
  applyWebTheme,
  getSavedPosterSize,
  getSavedWebTheme,
  setSavedPosterSize,
  type WebPosterSize,
  type WebThemeId,
} from "@/lib/webTheme.mjs";

export function useWebPrefs() {
  const [theme, setThemeState] = useState<WebThemeId>(() => getSavedWebTheme());
  const [posterSize, setPosterSizeState] = useState<WebPosterSize>(() => getSavedPosterSize());

  useEffect(() => {
    const sync = () => {
      setThemeState(getSavedWebTheme());
      setPosterSizeState(getSavedPosterSize());
    };
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === WEB_THEME_STORAGE_KEY || e.key === WEB_POSTER_SIZE_KEY) {
        sync();
      }
    };
    window.addEventListener(WEB_PREFS_EVENT, sync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(WEB_PREFS_EVENT, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const setTheme = useCallback((next: WebThemeId) => {
    const applied = applyWebTheme(next);
    setThemeState(applied);
  }, []);

  const setPosterSize = useCallback((next: WebPosterSize) => {
    const saved = setSavedPosterSize(next);
    setPosterSizeState(saved);
  }, []);

  const togglePosterSize = useCallback(() => {
    setPosterSize(posterSize === "large" ? "normal" : "large");
  }, [posterSize, setPosterSize]);

  return { theme, setTheme, posterSize, setPosterSize, togglePosterSize };
}
