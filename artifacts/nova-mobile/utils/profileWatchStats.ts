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
  favoritesCount: number;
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

export function computeLocalProfileWatchStats(input: {
  watchHistory: WatchProgress[];
  favorites: FavoriteAnime[];
  mangaWorksReadIds?: string[];
}): ProfileWatchStats {
  const seenEpisodes = new Set<string>();
  const uniqueAnimeIds = new Set<string>();
  const movieIdSet = new Set<string>();
  const mangaIdSet = new Set<string>((input.mangaWorksReadIds || []).map(String));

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
      mangaIdSet.add(String(fav.mangaId || fav.id));
    }
  }

  return {
    watchTime: decomposeWatchMinutes(totalMinutes),
    episodesWatched,
    moviesWatched: movieIdSet.size,
    animeCount: uniqueAnimeIds.size,
    mangaCount: mangaIdSet.size,
    favoritesCount: Array.isArray(input.favorites) ? input.favorites.length : 0,
  };
}
