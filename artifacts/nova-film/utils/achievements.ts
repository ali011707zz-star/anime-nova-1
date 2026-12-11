import AsyncStorage from "@react-native-async-storage/async-storage";
import type { FavoriteAnime, WatchProgress } from "@/context/AppContext";
import {
  computeAchievements,
  resolveActiveBadgeTitle,
  TIER_COLORS,
  type AchievementSummary,
  type TrackStatus,
} from "./achievementsLogic";
import { loadFilmProfileStats, type ProfileWatchStats } from "./profileWatchStats";

export { TIER_COLORS, type AchievementSummary, type TrackStatus };

// NOVA FILM scope only.
const EQUIPPED_BADGE_KEY = "film_equipped_badge_title_v1";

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
  } catch {}
}

export interface AutoAchievementState {
  summary: AchievementSummary;
  stats: ProfileWatchStats;
  activeBadgeTitle: string | null;
  manualOverride: string | null;
}

/**
 * Film achievements are computed from real film-scope activity
 * (filmCatalog playback/watched/favorites + StarDima/animation history).
 * No Anime NOVA data is read and nothing is synced to the anime leaderboard;
 * the film leaderboard is fed by film_watch_history on the server.
 */
export async function loadAutoAchievementState(
  watchHistory: WatchProgress[] = [],
  favorites: FavoriteAnime[] = [],
): Promise<AutoAchievementState> {
  const [stats, manualOverride] = await Promise.all([
    loadFilmProfileStats({ watchHistory, favorites }),
    getEquippedBadgeTitle(),
  ]);
  const summary = computeAchievements({
    worksCount: stats.worksCount,
    episodesWatched: stats.episodesWatched,
  });
  return {
    summary,
    stats,
    activeBadgeTitle: resolveActiveBadgeTitle(summary, manualOverride),
    manualOverride,
  };
}
