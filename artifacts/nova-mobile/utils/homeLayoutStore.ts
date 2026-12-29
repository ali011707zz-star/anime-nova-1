import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useState } from "react";
import {
  createDefaultHomeLayout,
  moveHomeSection,
  normalizeHomeLayout,
  toggleHomeSection,
  type HomeLayoutEntry,
  type HomeSectionId,
} from "@/utils/homeLayoutLogic.mjs";

const HOME_LAYOUT_KEY = "nova-home-layout-v1";

let cachedLayout: HomeLayoutEntry[] = createDefaultHomeLayout();
let layoutHydrated = false;
const listeners = new Set<(next: HomeLayoutEntry[]) => void>();

function emit(next: HomeLayoutEntry[]) {
  cachedLayout = next;
  listeners.forEach((fn) => {
    try {
      fn(next);
    } catch {}
  });
}

export async function hydrateHomeLayout(): Promise<HomeLayoutEntry[]> {
  if (layoutHydrated) return cachedLayout;
  try {
    const raw = await AsyncStorage.getItem(HOME_LAYOUT_KEY);
    if (raw) {
      cachedLayout = normalizeHomeLayout(JSON.parse(raw));
    }
  } catch {}
  layoutHydrated = true;
  emit(cachedLayout);
  return cachedLayout;
}

export async function saveHomeLayout(next: HomeLayoutEntry[]): Promise<void> {
  const normalized = normalizeHomeLayout(next);
  layoutHydrated = true;
  emit(normalized);
  try {
    await AsyncStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(normalized));
  } catch {}
}

export async function resetHomeLayout(): Promise<void> {
  await saveHomeLayout(createDefaultHomeLayout());
}

export function useHomeLayout() {
  const [layout, setLayoutState] = useState<HomeLayoutEntry[]>(cachedLayout);

  useEffect(() => {
    const listener = (next: HomeLayoutEntry[]) => setLayoutState(next);
    listeners.add(listener);
    if (!layoutHydrated) {
      void hydrateHomeLayout();
    } else if (layout !== cachedLayout) {
      setLayoutState(cachedLayout);
    }
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const toggleSection = useCallback((id: HomeSectionId) => {
    void saveHomeLayout(toggleHomeSection(cachedLayout, id));
  }, []);

  const moveSection = useCallback((id: HomeSectionId, direction: "up" | "down") => {
    void saveHomeLayout(moveHomeSection(cachedLayout, id, direction));
  }, []);

  const resetLayout = useCallback(() => {
    void resetHomeLayout();
  }, []);

  return {
    layout,
    toggleSection,
    moveSection,
    resetLayout,
  };
}
