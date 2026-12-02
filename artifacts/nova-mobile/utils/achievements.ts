import AsyncStorage from "@react-native-async-storage/async-storage";
import { computeAchievements, resolveActiveBadgeTitle, type AchievementSummary } from "./achievementsLogic";
import { getBaseUrl } from "./api";
import { getAuthToken, secureFetch } from "./secureApi";
export * from "./achievementsLogic";

const EQUIPPED_BADGE_KEY = "nova-equipped-badge-v1";
const ANIME_WORKS_WATCHED_KEY = "nova-anime-works-watched-set-v1";
const MANGA_WORKS_READ_KEY = "nova-manga-works-read-set-v1";
const LEGACY_MANGA_CH_KEY = "nova-manga-chapters-read-set-v1";
const MANGA_CHAPTERS_LOG_V2 = "nova-manga-chapters-read-v2";

type StoredMangaChapterRead = { m: string; c: string; t: number };

let _lastBatchSyncAt = 0;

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

async function persistChapterLocally(mangaId: string, chapterKey: string): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(MANGA_CHAPTERS_LOG_V2);
    const list: StoredMangaChapterRead[] = raw ? JSON.parse(raw) : [];
    const arr = Array.isArray(list) ? list : [];
    const exists = arr.some((x) => x && x.m === mangaId && x.c === chapterKey);
    if (!exists) {
      arr.push({ m: mangaId, c: chapterKey, t: Date.now() });
      await AsyncStorage.setItem(MANGA_CHAPTERS_LOG_V2, JSON.stringify(arr.slice(-5000)));
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Records a read manga/manhwa chapter both locally (for badges & offline persistence)
 * and on the server (`/api/leaderboard/manga-read`) so it counts in the Manga Leaderboard.
 */
export async function recordMangaChapterReadForBadges(mangaId: string, chapterSlug?: string): Promise<number> {
  const cleanManga = String(mangaId || "").trim();
  const cleanChapter = String(chapterSlug || "").trim();
  const count = await recordMangaReadForBadges(cleanManga);
  if (cleanManga && cleanChapter) {
    void persistChapterLocally(cleanManga, cleanChapter);
    // Fire-and-forget cloud sync when authenticated
    getAuthToken()
      .then((token) => {
        if (!token) return;
        return secureFetch(`${getBaseUrl()}/api/leaderboard/manga-read`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mangaId: cleanManga, chapterKey: cleanChapter }),
        });
      })
      .catch(() => {});
  }
  return count;
}

/**
 * Batch-syncs locally tracked read chapters (including legacy v1 records) to the
 * Manga & Manhwa Leaderboard so existing readers see their real chapter count immediately.
 */
export async function syncLocalMangaReadsToLeaderboard(force = false): Promise<number> {
  try {
    const now = Date.now();
    if (!force && now - _lastBatchSyncAt < 60_000) return 0;
    const token = await getAuthToken();
    if (!token) return 0;

    const [rawV2, rawLegacy] = await Promise.all([
      AsyncStorage.getItem(MANGA_CHAPTERS_LOG_V2),
      AsyncStorage.getItem(LEGACY_MANGA_CH_KEY),
    ]);

    const dedup = new Map<string, { mangaId: string; chapterKey: string; readAt?: number }>();
    if (rawV2) {
      try {
        const list = JSON.parse(rawV2);
        if (Array.isArray(list)) {
          for (const item of list) {
            if (item?.m && item?.c) {
              dedup.set(`${item.m}:${item.c}`, {
                mangaId: String(item.m),
                chapterKey: String(item.c),
                readAt: Number(item.t) || undefined,
              });
            }
          }
        }
      } catch {}
    }
    if (rawLegacy) {
      try {
        const list = JSON.parse(rawLegacy);
        if (Array.isArray(list)) {
          for (const entry of list) {
            const parts = String(entry || "").split("::");
            const m = parts[0]?.trim();
            const c = parts.slice(1).join("::").trim();
            if (m && c && !dedup.has(`${m}:${c}`)) {
              dedup.set(`${m}:${c}`, { mangaId: m, chapterKey: c });
            }
          }
        }
      } catch {}
    }

    const chapters = Array.from(dedup.values()).slice(-500);
    if (chapters.length === 0) return 0;

    _lastBatchSyncAt = now;
    const res = await secureFetch(`${getBaseUrl()}/api/leaderboard/manga-read`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chapters }),
    });
    const data = await res.json().catch(() => null);
    return Number(data?.added || 0);
  } catch {
    return 0;
  }
}

export async function loadAutoAchievementState(
  watchHistory: any[] = [],
  favorites: any[] = [],
): Promise<{ summary: AchievementSummary; activeBadgeTitle: string | null; manualOverride: string | null }> {
  try {
    const [rawAnimeSet, rawMangaSet, rawLegacyCh, pref] = await Promise.all([
      AsyncStorage.getItem(ANIME_WORKS_WATCHED_KEY),
      AsyncStorage.getItem(MANGA_WORKS_READ_KEY),
      AsyncStorage.getItem(LEGACY_MANGA_CH_KEY),
      getEquippedBadgePreference(),
    ]);

    const animeIds = new Set<string>(
      Array.isArray(rawAnimeSet ? JSON.parse(rawAnimeSet) : []) ? JSON.parse(rawAnimeSet || "[]") : [],
    );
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

    const mangaIds = new Set<string>(
      Array.isArray(rawMangaSet ? JSON.parse(rawMangaSet) : []) ? JSON.parse(rawMangaSet || "[]") : [],
    );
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
