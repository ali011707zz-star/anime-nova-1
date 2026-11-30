import AsyncStorage from "@react-native-async-storage/async-storage";
export * from "./achievementsLogic";

const EQUIPPED_BADGE_KEY = "nova-equipped-badge-v1";
const MANGA_CHAPTERS_READ_COUNT_KEY = "nova-manga-chapters-read-set-v1";

export async function getEquippedBadgeTitle(): Promise<string | null> {
  try {
    const raw = await AsyncStorage.getItem(EQUIPPED_BADGE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export async function setEquippedBadgeTitle(title: string | null): Promise<void> {
  try {
    if (!title) {
      await AsyncStorage.removeItem(EQUIPPED_BADGE_KEY);
    } else {
      await AsyncStorage.setItem(EQUIPPED_BADGE_KEY, title.trim());
    }
  } catch {
    /* ignore */
  }
}

export async function recordMangaChapterReadForBadges(mangaId: string, chapterSlug: string): Promise<number> {
  try {
    const raw = await AsyncStorage.getItem(MANGA_CHAPTERS_READ_COUNT_KEY);
    const arr: string[] = raw ? JSON.parse(raw) : [];
    const set = new Set(Array.isArray(arr) ? arr : []);
    const key = `${mangaId}::${chapterSlug}`;
    if (!set.has(key)) {
      set.add(key);
      const next = Array.from(set).slice(-500);
      await AsyncStorage.setItem(MANGA_CHAPTERS_READ_COUNT_KEY, JSON.stringify(next));
      return next.length;
    }
    return set.size;
  } catch {
    return 0;
  }
}

export async function getMangaChaptersReadCount(): Promise<number> {
  try {
    const raw = await AsyncStorage.getItem(MANGA_CHAPTERS_READ_COUNT_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.length : 0;
  } catch {
    return 0;
  }
}
