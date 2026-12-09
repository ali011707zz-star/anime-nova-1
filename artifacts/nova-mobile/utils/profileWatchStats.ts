import type { FavoriteAnime, WatchProgress } from "@/context/AppContext";

export interface WatchTimeBreakdown {
  months: number;
  days: number;
  hours: number;
  totalHours: number;
}

export interface ProfileWatchStats {
  watchTime: WatchTimeBreakdown;
  episodesWatched: number;
  moviesWatched: number;
  animeCount: number;
  mangaCount: number;
  mangaChaptersRead: number;
  favoritesCount: number;
}

export interface ServerProfileStatsInput {
  animeCount?: number;
  episodesWatched?: number;
  moviesWatched?: number;
  favoritesCount?: number;
  mangaCount?: number;
  mangaChaptersRead?: number;
  watchTime?: Partial<WatchTimeBreakdown>;
}

export function decomposeWatchMinutes(totalMinutes: number): WatchTimeBreakdown {
  const mins = Math.max(0, Math.floor(Number(totalMinutes) || 0));
  const totalHours = Math.floor(mins / 60);
  const hoursPerMonth = 24 * 30;
  const months = Math.floor(totalHours / hoursPerMonth);
  const remAfterMonths = totalHours % hoursPerMonth;
  const days = Math.floor(remAfterMonths / 24);
  const hours = remAfterMonths % 24;
  return { months, days, hours, totalHours };
}

export function extractLocalMangaReadSummary(input: {
  worksReadRaw?: unknown[];
  legacyChaptersRaw?: unknown[];
  v2ChaptersRaw?: Array<{ m?: unknown; c?: unknown }>;
  favorites?: FavoriteAnime[];
}): { mangaWorksCount: number; mangaChaptersRead: number } {
  const workIds = new Set<string>();
  const chapterKeys = new Set<string>();

  for (const w of Array.isArray(input.worksReadRaw) ? input.worksReadRaw : []) {
    const clean = String(w || "").trim();
    if (clean) workIds.add(clean);
  }
  for (const entry of Array.isArray(input.legacyChaptersRaw) ? input.legacyChaptersRaw : []) {
    const raw = String(entry || "").trim();
    if (!raw) continue;
    const sep = raw.indexOf("::");
    const m = (sep >= 0 ? raw.slice(0, sep) : raw).trim();
    const c = (sep >= 0 ? raw.slice(sep + 2) : "").trim();
    if (m) workIds.add(m);
    if (m && c) chapterKeys.add(`${m}::${c}`);
  }
  for (const item of Array.isArray(input.v2ChaptersRaw) ? input.v2ChaptersRaw : []) {
    if (!item || typeof item !== "object") continue;
    const m = String(item.m || "").trim();
    const c = String(item.c || "").trim();
    if (m) workIds.add(m);
    if (m && c) chapterKeys.add(`${m}::${c}`);
  }
  for (const fav of Array.isArray(input.favorites) ? input.favorites : []) {
    if (!fav) continue;
    if (fav.contentKind === "manga" || fav.mangaId) {
      const m = String(fav.mangaId || fav.contentKey || fav.id || "").trim();
      if (m) workIds.add(m);
    }
  }
  return {
    mangaWorksCount: workIds.size,
    mangaChaptersRead: chapterKeys.size,
  };
}

export function computeLocalProfileWatchStats(input: {
  watchHistory: WatchProgress[];
  favorites: FavoriteAnime[];
  mangaWorksReadIds?: string[];
  mangaChaptersReadCount?: number;
}): ProfileWatchStats {
  const seenEpisodes = new Set<string>();
  const uniqueAnimeIds = new Set<string>();
  const movieIdSet = new Set<string>();
  const mangaIdSet = new Set<string>((input.mangaWorksReadIds || []).map((x) => String(x || "").trim()).filter(Boolean));
  let episodesWatched = 0;
  let totalMinutes = 0;

  for (const item of Array.isArray(input.watchHistory) ? input.watchHistory : []) {
    if (!item) continue;
    const animeId = String(item.animeId ?? "").trim();
    if (!animeId) continue;

    const ep = Number(item.ep) || 1;
    const season = Number(item.season) || 1;
    const durSec = Number(item.duration || 0);
    const posSec = Number(item.position || 0);
    const totalEps = Number(item.totalEps || 0);
    const kind = String(item.contentKind || item.catalogMediaType || "anime").toLowerCase();
    if (kind === "manga") continue;

    const isMovie =
      kind === "film" ||
      kind === "movie" ||
      (totalEps === 1 && durSec >= 2700);
    if (isMovie) {
      movieIdSet.add(animeId);
    }
    uniqueAnimeIds.add(animeId);

    const epKey = `${animeId}:${season}:${ep}`;
    if (!seenEpisodes.has(epKey)) {
      seenEpisodes.add(epKey);
      episodesWatched += 1;
      if (posSec >= 120) {
        const clampedSec = durSec > 0 ? Math.min(posSec, durSec) : posSec;
        totalMinutes += Math.min(240, Math.round(clampedSec / 60));
      } else if (durSec >= 180) {
        totalMinutes += Math.min(240, Math.round(durSec / 60));
      } else {
        totalMinutes += isMovie ? 90 : 24;
      }
    }
  }

  for (const fav of Array.isArray(input.favorites) ? input.favorites : []) {
    if (!fav) continue;
    if (fav.contentKind === "manga" || fav.mangaId) {
      const m = String(fav.mangaId || fav.contentKey || fav.id || "").trim();
      if (m) mangaIdSet.add(m);
    }
  }

  return {
    watchTime: decomposeWatchMinutes(totalMinutes),
    episodesWatched,
    moviesWatched: movieIdSet.size,
    animeCount: uniqueAnimeIds.size,
    mangaCount: mangaIdSet.size,
    mangaChaptersRead: Math.max(0, Math.floor(Number(input.mangaChaptersReadCount) || 0)),
    favoritesCount: Array.isArray(input.favorites) ? input.favorites.length : 0,
  };
}

export function mergeProfileStats(
  local: ProfileWatchStats,
  server?: ServerProfileStatsInput | null,
): ProfileWatchStats {
  if (!server || typeof server !== "object") return local;
  const sHours = Math.max(0, Math.floor(Number(server.watchTime?.totalHours) || 0));
  const useServerWatchTime = sHours >= local.watchTime.totalHours && server.watchTime;
  const watchTime: WatchTimeBreakdown = useServerWatchTime
    ? {
        months: Math.max(0, Math.floor(Number(server.watchTime?.months) || 0)),
        days: Math.max(0, Math.floor(Number(server.watchTime?.days) || 0)),
        hours: Math.max(0, Math.floor(Number(server.watchTime?.hours) || 0)),
        totalHours: sHours,
      }
    : local.watchTime;

  return {
    watchTime,
    episodesWatched: Math.max(local.episodesWatched, Math.floor(Number(server.episodesWatched) || 0)),
    moviesWatched: Math.max(local.moviesWatched, Math.floor(Number(server.moviesWatched) || 0)),
    animeCount: Math.max(local.animeCount, Math.floor(Number(server.animeCount) || 0)),
    mangaCount: Math.max(local.mangaCount, Math.floor(Number(server.mangaCount) || 0)),
    mangaChaptersRead: Math.max(local.mangaChaptersRead, Math.floor(Number(server.mangaChaptersRead) || 0)),
    favoritesCount: Math.max(local.favoritesCount, Math.floor(Number(server.favoritesCount) || 0)),
  };
}
