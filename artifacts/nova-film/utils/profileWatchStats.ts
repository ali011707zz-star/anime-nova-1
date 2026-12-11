import type { FavoriteAnime, WatchProgress } from "@/context/AppContext";
import {
  loadAllFilmPlaybackProgress,
  loadFavoriteFilms,
  loadWatchedMap,
  type FilmPlaybackRecord,
  type FilmSummary,
} from "@/utils/filmCatalog";

// NOVA FILM profile statistics: aggregates ONLY film-scope sources —
// filmCatalog playback/favorites/watched map, AppContext history
// (StarDima drama + recorded film/animation), and the animation
// watch-history key written by the animation player.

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
  /** Unique works watched (films + series + drama + animation). */
  worksCount: number;
  seriesCount: number;
  animationCount: number;
  favoritesCount: number;
  completedCount: number;
}

export interface ServerProfileStatsInput {
  worksCount?: number;
  animeCount?: number;
  episodesWatched?: number;
  moviesWatched?: number;
  favoritesCount?: number;
  completedCount?: number;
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

interface EpisodeEntry {
  workKey: string;
  epKey: string;
  isMovie: boolean;
  isAnimation: boolean;
  minutes: number;
}

function minutesFor(posSec: number, durSec: number, isMovie: boolean): number {
  if (posSec >= 120) {
    const clamped = durSec > 0 ? Math.min(posSec, durSec) : posSec;
    return Math.min(240, Math.round(clamped / 60));
  }
  if (durSec >= 180) return Math.min(240, Math.round(durSec / 60));
  return isMovie ? 90 : 42;
}

export function computeFilmProfileStats(input: {
  watchHistory?: WatchProgress[];
  favorites?: FavoriteAnime[];
  filmFavorites?: FilmSummary[];
  playbackRecords?: FilmPlaybackRecord[];
  watchedMap?: Record<string, boolean>;
  animationHistory?: Array<{ id?: string; type?: string; ep?: number; season?: number }>;
}): ProfileWatchStats {
  const episodes = new Map<string, EpisodeEntry>();

  const add = (entry: EpisodeEntry) => {
    const existing = episodes.get(entry.epKey);
    if (!existing || entry.minutes > existing.minutes) episodes.set(entry.epKey, entry);
  };

  // 1) Film / drama / animation playback records (filmCatalog).
  for (const rec of input.playbackRecords || []) {
    if (!rec) continue;
    const isMovie = rec.kind === "movie" || rec.tmdbType === "movie";
    const workKey = `film:${rec.tmdbType}:${rec.titleId || rec.filmId}`;
    add({
      workKey,
      epKey: `${workKey}:${rec.seasonNumber || 1}:${rec.episodeNumber || 1}`,
      isMovie,
      isAnimation: rec.kind === "animation",
      minutes: minutesFor(Number(rec.positionSec) || 0, Number(rec.durationSec) || 0, isMovie),
    });
  }

  // 2) Watched-episode map (episodes marked watched even without progress).
  for (const [key, watched] of Object.entries(input.watchedMap || {})) {
    if (!watched) continue;
    // makeEpisodeKey format is owned by filmCatalog; treat the whole key as
    // the episode identity and derive the work from its prefix segments.
    // Key format: `${tmdbType}:${titleId}:s${season}:e${episode}` — unify
    // with the playback-record identity so one episode is never counted twice.
    const m = /^(movie|tv):([^:]+):s(\d+):e(\d+)$/.exec(key);
    if (m) {
      const workKey = `film:${m[1]}:${m[2]}`;
      add({
        workKey,
        epKey: `${workKey}:${Number(m[3]) || 1}:${Number(m[4]) || 1}`,
        isMovie: m[1] === "movie",
        isAnimation: false,
        minutes: m[1] === "movie" ? 90 : 42,
      });
    } else {
      add({
        workKey: `watched:${key}`,
        epKey: `watched:${key}`,
        isMovie: /movie/i.test(key),
        isAnimation: false,
        minutes: 42,
      });
    }
  }

  // 3) AppContext history (StarDima drama + recorded film/animation rows).
  for (const item of input.watchHistory || []) {
    if (!item) continue;
    const kind = String(item.contentKind || "anime").toLowerCase();
    if (kind === "manga") continue;
    const isMovie =
      item.catalogMediaType === "movie" ||
      kind === "film" && String(item.contentKey || "").startsWith("movie:");
    const workKey = `${kind}:${item.contentKey || item.animeId}`;
    add({
      workKey,
      epKey: `${workKey}:${item.season || 1}:${item.ep || 1}`,
      isMovie: Boolean(isMovie),
      isAnimation: kind === "animation",
      minutes: minutesFor(Number(item.position) || 0, Number(item.duration) || 0, Boolean(isMovie)),
    });
  }

  // 4) Animation player local history.
  for (const item of input.animationHistory || []) {
    if (!item?.id) continue;
    const isMovie = item.type === "movie";
    const workKey = `animation:${item.type || "tv"}:${item.id}`;
    add({
      workKey,
      epKey: `${workKey}:${item.season || 1}:${item.ep || 1}`,
      isMovie,
      isAnimation: true,
      minutes: isMovie ? 90 : 24,
    });
  }

  const works = new Set<string>();
  const movieWorks = new Set<string>();
  const animationWorks = new Set<string>();
  let totalMinutes = 0;
  for (const entry of episodes.values()) {
    works.add(entry.workKey);
    if (entry.isMovie) movieWorks.add(entry.workKey);
    if (entry.isAnimation) animationWorks.add(entry.workKey);
    totalMinutes += entry.minutes;
  }

  const filmFavs = input.filmFavorites || [];
  const completedCount = filmFavs.filter((f) => f.watchStatus === "completed").length;
  const favoritesCount = filmFavs.length + (input.favorites?.length || 0);

  return {
    watchTime: decomposeWatchMinutes(totalMinutes),
    episodesWatched: episodes.size,
    moviesWatched: movieWorks.size,
    worksCount: works.size,
    seriesCount: Math.max(0, works.size - movieWorks.size),
    animationCount: animationWorks.size,
    favoritesCount,
    completedCount,
  };
}

/** Load every film-scope local source and compute the profile stats. */
export async function loadFilmProfileStats(input?: {
  watchHistory?: WatchProgress[];
  favorites?: FavoriteAnime[];
}): Promise<ProfileWatchStats> {
  const [playbackRecords, watchedMap, filmFavorites, animationHistory] = await Promise.all([
    loadAllFilmPlaybackProgress().catch(() => [] as FilmPlaybackRecord[]),
    loadWatchedMap().catch(() => ({} as Record<string, boolean>)),
    loadFavoriteFilms().catch(() => [] as FilmSummary[]),
    (async () => {
      try {
        const AsyncStorage = (await import("@react-native-async-storage/async-storage")).default;
        const raw = await AsyncStorage.getItem("anim-watch-history");
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    })(),
  ]);
  return computeFilmProfileStats({
    watchHistory: input?.watchHistory,
    favorites: input?.favorites,
    filmFavorites,
    playbackRecords,
    watchedMap,
    animationHistory,
  });
}

export function mergeProfileStats(
  local: ProfileWatchStats,
  server?: ServerProfileStatsInput | null,
): ProfileWatchStats {
  if (!server || typeof server !== "object") return local;
  const sHours = Math.max(0, Math.floor(Number(server.watchTime?.totalHours) || 0));
  const useServerWatchTime = Boolean(server.watchTime) && sHours >= local.watchTime.totalHours;
  const watchTime: WatchTimeBreakdown = useServerWatchTime
    ? {
        months: Math.max(0, Math.floor(Number(server.watchTime?.months) || 0)),
        days: Math.max(0, Math.floor(Number(server.watchTime?.days) || 0)),
        hours: Math.max(0, Math.floor(Number(server.watchTime?.hours) || 0)),
        totalHours: sHours,
      }
    : local.watchTime;

  return {
    ...local,
    watchTime,
    episodesWatched: Math.max(local.episodesWatched, Math.floor(Number(server.episodesWatched) || 0)),
    moviesWatched: Math.max(local.moviesWatched, Math.floor(Number(server.moviesWatched) || 0)),
    worksCount: Math.max(
      local.worksCount,
      Math.floor(Number(server.worksCount ?? server.animeCount) || 0),
    ),
    favoritesCount: Math.max(local.favoritesCount, Math.floor(Number(server.favoritesCount) || 0)),
    completedCount: Math.max(local.completedCount, Math.floor(Number(server.completedCount) || 0)),
  };
}
