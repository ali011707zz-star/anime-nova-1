import AsyncStorage from "@react-native-async-storage/async-storage";
import { computeAchievements, resolveActiveBadgeTitle, type AchievementSummary } from "./achievementsLogic";
export * from "./achievementsLogic";

const EQUIPPED_BADGE_KEY = "nova-equipped-badge-v1";
const ANIME_WORKS_WATCHED_KEY = "nova-anime-works-watched-set-v1";
const MANGA_WORKS_READ_KEY = "nova-manga-works-read-set-v1";
const LEGACY_MANGA_CH_KEY = "nova-manga-chapters-read-set-v1";

export async function getEquippedBadgePreference(): Promise<string | null> {
  try {
    const raw = await AsyncStorage.getItem(EQUIPPED_BADGE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export async function setEquippedBadgeTitle(title: string | null): Promise<void> {
  try {
    if (title === null) {
      // Null explicitly means auto-evolve (remove manual override)
      await AsyncStorage.removeItem(EQUIPPED_BADGE_KEY);
    } else {
      await AsyncStorage.setItem(EQUIPPED_BADGE_KEY, title.trim());
    }
  } catch {
    /* ignore */
  }
}

export async function recordAnimeWatchedForBadges(animeKey: string | number): Promise<number> {
  try {
    const clean = String(animeKey || "").trim();
    if (!clean) return 0;
    const raw = await AsyncStorage.getItem(ANIME_WORKS_WATCHED_KEY);
    const arr: string[] = raw ? JSON.parse(raw) : [];
    const set = new Set(Array.isArray(arr) ? arr : []);
    if (!set.has(clean)) {
      set.add(clean);
      const next = Array.from(set).slice(-2000);
      await AsyncStorage.setItem(ANIME_WORKS_WATCHED_KEY, JSON.stringify(next));
      return next.length;
    }
    return set.size;
  } catch {
    return 0;
  }
}

export async function recordMangaReadForBadges(mangaId: string): Promise<number> {
  try {
    const clean = String(mangaId || "").trim();
    if (!clean) return 0;
    const raw = await AsyncStorage.getItem(MANGA_WORKS_READ_KEY);
    const arr: string[] = raw ? JSON.parse(raw) : [];
    const set = new Set(Array.isArray(arr) ? arr : []);
    if (!set.has(clean)) {
      set.add(clean);
      const next = Array.from(set).slice(-1000);
      await AsyncStorage.setItem(MANGA_WORKS_READ_KEY, JSON.stringify(next));
      return next.length;
    }
    return set.size;
  } catch {
    return 0;
  }
}

// Keep backward-compatible signature if anything imports recordMangaChapterReadForBadges
export async function recordMangaChapterReadForBadges(mangaId: string, _chapterSlug?: string): Promise<number> {
  return recordMangaReadForBadges(mangaId);
}

export async function loadAutoAchievementState(
  watchHistory: any[] = [],
  favorites: any[] = []
): Promise<{ summary: AchievementSummary; activeBadgeTitle: string | null; manualOverride: string | null }> {
  try {
    const [rawAnimeSet, rawMangaSet, rawLegacyCh, pref] = await Promise.all([
      AsyncStorage.getItem(ANIME_WORKS_WATCHED_KEY),
      AsyncStorage.getItem(MANGA_WORKS_READ_KEY),
      AsyncStorage.getItem(LEGACY_MANGA_CH_KEY),
      getEquippedBadgePreference(),
    ]);

    const animeIds = new Set<string>(Array.isArray(rawAnimeSet ? JSON.parse(rawAnimeSet) : []) ? JSON.parse(rawAnimeSet || "[]") : []);
    for (const h of Array.isArray(watchHistory) ? watchHistory : []) {
      const k = h?.animeId ? String(h.animeId) : h?.contentKey ? String(h.contentKey) : "";
      if (k && k !== "0") animeIds.add(k);
    }
    for (const f of Array.isArray(favorites) ? favorites : []) {
      if (f?.contentKind !== "manga" && (f?.status === "completed" || f?.status === "watching")) {
        const k = f?.id ? String(f.id) : "";
        if (k && k !== "0") animeIds.add(k);
      }
    }

    const mangaIds = new Set<string>(Array.isArray(rawMangaSet ? JSON.parse(rawMangaSet) : []) ? JSON.parse(rawMangaSet || "[]") : []);
    const legacyArr: string[] = rawLegacyCh ? JSON.parse(rawLegacyCh) : [];
    if (Array.isArray(legacyArr)) {
      for (const entry of legacyArr) {
        const mId = String(entry || "").split("::")[0]?.trim();
        if (mId) mangaIds.add(mId);
      }
    }
    for (const f of Array.isArray(favorites) ? favorites : []) {
      if (f?.contentKind === "manga" && (f?.status === "completed" || f?.status === "watching")) {
        const k = f?.slug || f?.contentKey || (f?.id ? String(f.id) : "");
        if (k) mangaIds.add(String(k));
      }
    }

    const summary = computeAchievements({
      animeCount: animeIds.size,
      mangaCount: mangaIds.size,
    });
    const activeBadgeTitle = resolveActiveBadgeTitle(summary, pref);
    return { summary, activeBadgeTitle, manualOverride: pref };
  } catch {
    const summary = computeAchievements({ animeCount: 0, mangaCount: 0 });
    return { summary, activeBadgeTitle: null, manualOverride: null };
  }
}
