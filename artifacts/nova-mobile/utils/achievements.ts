import AsyncStorage from "@react-native-async-storage/async-storage";
import { computeAchievements, resolveActiveBadgeTitle, type AchievementSummary } from "./achievementsLogic";
import { getBaseUrl } from "./api";
import { getUserAuthToken, secureFetch } from "./secureApi";

export * from "./achievementsLogic";

const EQUIPPED_BADGE_KEY = "nova-equipped-badge-v1";
const ANIME_WORKS_WATCHED_KEY = "nova-anime-works-watched-set-v1";
const MANGA_WORKS_READ_KEY = "nova-manga-works-read-set-v1";
const LEGACY_MANGA_CH_KEY = "nova-manga-chapters-read-set-v1";
const MANGA_CHAPTERS_LOG_V2 = "nova-manga-chapters-read-v2";

type StoredMangaChapterRead = { m: string; c: string; t: number };
export interface MangaReadProgress {
  readSlugs: string[];
  lastChapterSlug: string | null;
  count: number;
}

let _lastBatchSyncAt = 0;
let _chapterWriteQueue: Promise<unknown> = Promise.resolve();

function enqueueChapterStorageOp<T>(task: () => Promise<T>): Promise<T> {
  const next = _chapterWriteQueue.then(task, task);
  _chapterWriteQueue = next.catch(() => {});
  return next;
}

function normalizeId(raw: unknown): string {
  const str = String(raw || "").trim();
  if (!str) return "";
  try {
    return decodeURIComponent(str).trim();
  } catch {
    return str;
  }
}

function buildAliasSet(primaryId: string, aliases: string[] = []): Set<string> {
  const set = new Set<string>();
  const add = (val: unknown) => {
    const raw = String(val || "").trim();
    if (!raw) return;
    set.add(raw);
    const norm = normalizeId(raw);
    if (norm) set.add(norm);
  };
  add(primaryId);
  for (const a of aliases) add(a);
  return set;
}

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
  return enqueueChapterStorageOp(async () => {
    try {
      const clean = normalizeId(mangaId);
      if (!clean) return 0;
      const raw = await AsyncStorage.getItem(MANGA_WORKS_READ_KEY);
      const arr: string[] = raw ? JSON.parse(raw) : [];
      const set = new Set(Array.isArray(arr) ? arr.map((x) => normalizeId(x)).filter(Boolean) : []);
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
  });
}

async function persistChapterLocally(mangaId: string, chapterKey: string): Promise<{ added: boolean; total: number }> {
  return enqueueChapterStorageOp(async () => {
    try {
      const raw = await AsyncStorage.getItem(MANGA_CHAPTERS_LOG_V2);
      const list: StoredMangaChapterRead[] = raw ? JSON.parse(raw) : [];
      const arr = Array.isArray(list) ? list.filter((x) => x && x.m && x.c) : [];
      const now = Date.now();
      const idx = arr.findIndex((x) => normalizeId(x.m) === mangaId && String(x.c).trim() === chapterKey);
      let added = false;
      if (idx >= 0) {
        arr.splice(idx, 1);
      } else {
        added = true;
      }
      arr.push({ m: mangaId, c: chapterKey, t: now });
      const trimmed = arr.slice(-5000);
      await AsyncStorage.setItem(MANGA_CHAPTERS_LOG_V2, JSON.stringify(trimmed));
      return { added, total: trimmed.length };
    } catch {
      return { added: false, total: 0 };
    }
  });
}

export async function getMangaReadProgress(mangaId: string, aliasIds: string[] = []): Promise<MangaReadProgress> {
  return enqueueChapterStorageOp(async () => {
    const idSet = buildAliasSet(mangaId, aliasIds);
    if (idSet.size === 0) return { readSlugs: [], lastChapterSlug: null, count: 0 };
    try {
      const [rawV2, rawLegacy] = await Promise.all([
        AsyncStorage.getItem(MANGA_CHAPTERS_LOG_V2),
        AsyncStorage.getItem(LEGACY_MANGA_CH_KEY),
      ]);
      const readSet = new Set<string>();
      let lastChapterSlug: string | null = null;
      let latestTs = -1;

      if (rawLegacy) {
        try {
          const legacyArr = JSON.parse(rawLegacy);
          if (Array.isArray(legacyArr)) {
            for (const entry of legacyArr) {
              const parts = String(entry || "").split("::");
              const m = normalizeId(parts[0]);
              const c = parts.slice(1).join("::").trim();
              if (m && c && idSet.has(m)) {
                readSet.add(c);
              }
            }
          }
        } catch {}
      }

      if (rawV2) {
        try {
          const list: StoredMangaChapterRead[] = JSON.parse(rawV2);
          if (Array.isArray(list)) {
            for (const item of list) {
              if (!item?.m || !item?.c) continue;
              const m = normalizeId(item.m);
              const c = String(item.c).trim();
              if (c && idSet.has(m)) {
                readSet.add(c);
                const ts = Number(item.t) || 0;
                if (ts >= latestTs) {
                  latestTs = ts;
                  lastChapterSlug = c;
                }
              }
            }
          }
        } catch {}
      }

      const readSlugs = Array.from(readSet);
      return {
        readSlugs,
        lastChapterSlug: lastChapterSlug || (readSlugs.length > 0 ? readSlugs[readSlugs.length - 1] : null),
        count: readSlugs.length,
      };
    } catch {
      return { readSlugs: [], lastChapterSlug: null, count: 0 };
    }
  });
}

export async function getTotalMangaChaptersReadCount(): Promise<number> {
  return enqueueChapterStorageOp(async () => {
    try {
      const [rawV2, rawLegacy] = await Promise.all([
        AsyncStorage.getItem(MANGA_CHAPTERS_LOG_V2),
        AsyncStorage.getItem(LEGACY_MANGA_CH_KEY),
      ]);
      const keys = new Set<string>();
      if (rawV2) {
        const list = JSON.parse(rawV2);
        if (Array.isArray(list)) {
          for (const item of list) {
            if (item?.m && item?.c) keys.add(`${normalizeId(item.m)}:${String(item.c).trim()}`);
          }
        }
      }
      if (rawLegacy) {
        const arr = JSON.parse(rawLegacy);
        if (Array.isArray(arr)) {
          for (const entry of arr) {
            const parts = String(entry || "").split("::");
            const m = normalizeId(parts[0]);
            const c = parts.slice(1).join("::").trim();
            if (m && c) keys.add(`${m}:${c}`);
          }
        }
      }
      return keys.size;
    } catch {
      return 0;
    }
  });
}

export async function markMangaChaptersReadBatch(mangaId: string, chapterSlugs: string[]): Promise<number> {
  const cleanManga = normalizeId(mangaId);
  const uniqueSlugs = Array.from(new Set(chapterSlugs.map((s) => String(s || "").trim()).filter(Boolean)));
  if (!cleanManga || uniqueSlugs.length === 0) return 0;
  await recordMangaReadForBadges(cleanManga);
  await enqueueChapterStorageOp(async () => {
    try {
      const raw = await AsyncStorage.getItem(MANGA_CHAPTERS_LOG_V2);
      const list: StoredMangaChapterRead[] = raw ? JSON.parse(raw) : [];
      const arr = Array.isArray(list) ? list.filter((x) => x && x.m && x.c) : [];
      const slugSet = new Set(uniqueSlugs);
      const filtered = arr.filter((x) => !(normalizeId(x.m) === cleanManga && slugSet.has(String(x.c).trim())));
      const baseTs = Date.now() - uniqueSlugs.length;
      for (let i = 0; i < uniqueSlugs.length; i++) {
        filtered.push({ m: cleanManga, c: uniqueSlugs[i], t: baseTs + i + 1 });
      }
      await AsyncStorage.setItem(MANGA_CHAPTERS_LOG_V2, JSON.stringify(filtered.slice(-5000)));
    } catch {}
  });
  void syncLocalMangaReadsToLeaderboard(true);
  return uniqueSlugs.length;
}

export async function unmarkMangaChapterRead(mangaId: string, chapterSlug: string, aliasIds: string[] = []): Promise<boolean> {
  const cleanChapter = String(chapterSlug || "").trim();
  const idSet = buildAliasSet(mangaId, aliasIds);
  if (!cleanChapter || idSet.size === 0) return false;
  await enqueueChapterStorageOp(async () => {
    try {
      const rawV2 = await AsyncStorage.getItem(MANGA_CHAPTERS_LOG_V2);
      if (rawV2) {
        const list = JSON.parse(rawV2);
        if (Array.isArray(list)) {
          const filtered = list.filter((it: any) => !(idSet.has(normalizeId(it?.m)) && String(it?.c || "").trim() === cleanChapter));
          await AsyncStorage.setItem(MANGA_CHAPTERS_LOG_V2, JSON.stringify(filtered));
        }
      }
    } catch {}
    try {
      const rawLegacy = await AsyncStorage.getItem(LEGACY_MANGA_CH_KEY);
      if (rawLegacy) {
        const list = JSON.parse(rawLegacy);
        if (Array.isArray(list)) {
          const filtered = list.filter((e: any) => {
            const parts = String(e || "").split("::");
            const m = normalizeId(parts[0]);
            const c = parts.slice(1).join("::").trim();
            return !(idSet.has(m) && c === cleanChapter);
          });
          await AsyncStorage.setItem(LEGACY_MANGA_CH_KEY, JSON.stringify(filtered));
        }
      }
    } catch {}
  });
  try {
    const userToken = await getUserAuthToken();
    if (userToken) {
      const cleanManga = normalizeId(mangaId);
      const key = `${cleanManga}::${cleanChapter}`;
      void secureFetch(
        `${getBaseUrl()}/api/leaderboard/manga-reads?key=${encodeURIComponent(key)}`,
        { method: "DELETE", headers: { "Content-Type": "application/json" } },
      ).catch(() => {});
    }
  } catch {}
  return true;
}

export async function recordMangaChapterReadForBadges(mangaId: string, chapterSlug?: string): Promise<number> {
  const cleanManga = normalizeId(mangaId);
  const cleanChapter = String(chapterSlug || "").trim();
  const count = await recordMangaReadForBadges(cleanManga);
  if (cleanManga && cleanChapter) {
    await persistChapterLocally(cleanManga, cleanChapter);
    getUserAuthToken()
      .then((userToken) => {
        if (!userToken) return;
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

export async function syncLocalMangaReadsToLeaderboard(force = false): Promise<number> {
  try {
    const now = Date.now();
    if (!force && now - _lastBatchSyncAt < 60_000) return 0;
    const userToken = await getUserAuthToken();
    if (!userToken) return 0;

    const dedup = await enqueueChapterStorageOp(async () => {
      const [rawV2, rawLegacy] = await Promise.all([
        AsyncStorage.getItem(MANGA_CHAPTERS_LOG_V2),
        AsyncStorage.getItem(LEGACY_MANGA_CH_KEY),
      ]);
      const map = new Map<string, { mangaId: string; chapterKey: string; readAt?: number }>();
      if (rawV2) {
        try {
          const list = JSON.parse(rawV2);
          if (Array.isArray(list)) {
            for (const item of list) {
              if (item?.m && item?.c) {
                const m = normalizeId(item.m);
                const c = String(item.c).trim();
                if (m && c) {
                  map.set(`${m}:${c}`, {
                    mangaId: m,
                    chapterKey: c,
                    readAt: Number(item.t) || undefined,
                  });
                }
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
              const m = normalizeId(parts[0]);
              const c = parts.slice(1).join("::").trim();
              if (m && c && !map.has(`${m}:${c}`)) {
                map.set(`${m}:${c}`, { mangaId: m, chapterKey: c });
              }
            }
          }
        } catch {}
      }
      return map;
    });

    const chapters = Array.from(dedup.values()).slice(-2000);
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
    const [rawAnimeSet, rawMangaSet, rawLegacyCh, rawV2Ch, pref] = await Promise.all([
      AsyncStorage.getItem(ANIME_WORKS_WATCHED_KEY),
      AsyncStorage.getItem(MANGA_WORKS_READ_KEY),
      AsyncStorage.getItem(LEGACY_MANGA_CH_KEY),
      AsyncStorage.getItem(MANGA_CHAPTERS_LOG_V2),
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
      Array.isArray(rawMangaSet ? JSON.parse(rawMangaSet) : [])
        ? JSON.parse(rawMangaSet || "[]").map((x: unknown) => normalizeId(x)).filter(Boolean)
        : [],
    );
    const legacyArr: string[] = rawLegacyCh ? JSON.parse(rawLegacyCh) : [];
    if (Array.isArray(legacyArr)) {
      for (const entry of legacyArr) {
        const mId = normalizeId(String(entry || "").split("::")[0]);
        if (mId) mangaIds.add(mId);
      }
    }
    const v2Arr: StoredMangaChapterRead[] = rawV2Ch ? JSON.parse(rawV2Ch) : [];
    if (Array.isArray(v2Arr)) {
      for (const item of v2Arr) {
        const mId = normalizeId(item?.m);
        if (mId) mangaIds.add(mId);
      }
    }
    for (const f of Array.isArray(favorites) ? favorites : []) {
      if (f?.contentKind === "manga" && (f?.status === "completed" || f?.status === "watching")) {
        const k = f?.slug || f?.contentKey || (f?.id ? String(f.id) : "");
        if (k) mangaIds.add(normalizeId(k));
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

export interface ServerMangaReadEntry {
  key: string;
  mangaId: string;
  chapterKey: string;
  readAt: number;
}

export async function fetchMyMangaReads(): Promise<{ ok: boolean; count: number; chapters: ServerMangaReadEntry[]; loggedIn: boolean }> {
  try {
    const userToken = await getUserAuthToken();
    if (!userToken) {
      return { ok: false, count: 0, chapters: [], loggedIn: false };
    }
    const res = await secureFetch(`${getBaseUrl()}/api/leaderboard/manga-reads`, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
    });
    if (!res.ok) return { ok: false, count: 0, chapters: [], loggedIn: true };
    const data = await res.json().catch(() => null);
    const chapters: ServerMangaReadEntry[] = Array.isArray(data?.chapters) ? data.chapters : [];
    return {
      ok: Boolean(data?.ok),
      count: Number(data?.count ?? chapters.length) || 0,
      chapters,
      loggedIn: true,
    };
  } catch {
    return { ok: false, count: 0, chapters: [], loggedIn: true };
  }
}

export async function deleteMyMangaRead(entryKey: string): Promise<{ ok: boolean; totalChapters: number }> {
  const cleanKey = String(entryKey || "").trim();
  if (!cleanKey) return { ok: false, totalChapters: 0 };
  // Also purge matching entry from local logs so sync doesn't re-upload it.
  await enqueueChapterStorageOp(async () => {
    const sepIdx = cleanKey.indexOf("::");
    const mId = normalizeId(sepIdx >= 0 ? cleanKey.slice(0, sepIdx) : cleanKey);
    const chKey = sepIdx >= 0 ? cleanKey.slice(sepIdx + 2) : "";
    try {
      const rawV2 = await AsyncStorage.getItem(MANGA_CHAPTERS_LOG_V2);
      if (rawV2) {
        const list = JSON.parse(rawV2);
        if (Array.isArray(list)) {
          const filtered = list.filter((it: any) => !(normalizeId(it?.m) === mId && String(it?.c || "").trim() === chKey));
          await AsyncStorage.setItem(MANGA_CHAPTERS_LOG_V2, JSON.stringify(filtered));
        }
      }
    } catch {}
    try {
      const rawLegacy = await AsyncStorage.getItem(LEGACY_MANGA_CH_KEY);
      if (rawLegacy) {
        const list = JSON.parse(rawLegacy);
        if (Array.isArray(list)) {
          const filtered = list.filter((e: any) => String(e || "") !== cleanKey);
          await AsyncStorage.setItem(LEGACY_MANGA_CH_KEY, JSON.stringify(filtered));
        }
      }
    } catch {}
  });
  try {
    const userToken = await getUserAuthToken();
    if (!userToken) return { ok: true, totalChapters: 0 };
    const res = await secureFetch(
      `${getBaseUrl()}/api/leaderboard/manga-reads?key=${encodeURIComponent(cleanKey)}`,
      { method: "DELETE", headers: { "Content-Type": "application/json" } },
    );
    const data = await res.json().catch(() => null);
    return { ok: Boolean(res.ok && data?.ok), totalChapters: Number(data?.totalChapters || 0) };
  } catch {
    return { ok: false, totalChapters: 0 };
  }
}

export async function clearMyMangaReads(): Promise<boolean> {
  await enqueueChapterStorageOp(async () => {
    await AsyncStorage.multiRemove([
      MANGA_CHAPTERS_LOG_V2,
      LEGACY_MANGA_CH_KEY,
      MANGA_WORKS_READ_KEY,
    ]).catch(() => {});
  });
  try {
    const userToken = await getUserAuthToken();
    if (!userToken) return true;
    const res = await secureFetch(`${getBaseUrl()}/api/leaderboard/manga-reads`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
    });
    const data = await res.json().catch(() => null);
    return Boolean(res.ok && data?.ok);
  } catch {
    return false;
  }
}
