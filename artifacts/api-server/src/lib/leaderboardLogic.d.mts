export declare const LEADERBOARD_RANKS: any[];
export declare const FILM_LEADERBOARD_RANKS: any[];
export declare const MANGA_LEADERBOARD_RANKS: any[];
export declare const WEEKLY_WINDOW_MS: number;
export declare const MAX_UNIQUE_EPS_PER_HOUR: number;
export declare const MAX_UNIQUE_CHAPTERS_PER_HOUR: number;
export declare function getRankForCount(countRaw: unknown, ranksList?: any[]): any;
export declare function getRankForEpisodes(episodesCount: unknown): any;
export declare function getRankForChapters(chaptersCount: unknown): any;
export declare function extractPackedProgress(animeCover: unknown): any;
export declare function isGenuineWatchRow(row: any): boolean;
export declare function computeLeaderboard(input: {
  historyRows?: any[];
  users?: any[];
  hiddenUserIds?: Set<string>;
  nowMs?: number;
  limit?: number;
  ranksList?: any[];
}): { allTime: { entries: any[]; fullRanked: any[] }; weekly: { entries: any[]; fullRanked: any[] } };
export declare function computeMangaLeaderboard(input: {
  mangaConfigRows?: any[];
  users?: any[];
  hiddenUserIds?: Set<string>;
  nowMs?: number;
  limit?: number;
}): { allTime: { entries: any[]; fullRanked: any[] }; weekly: { entries: any[]; fullRanked: any[] } };
export declare function buildSelfRankPayload(input: {
  userId: unknown;
  userRecord?: any;
  rankedBundle: { entries: any[]; fullRanked: any[] };
  allTimeBundle: { entries: any[]; fullRanked: any[] };
  ranksList?: any[];
}): any;
