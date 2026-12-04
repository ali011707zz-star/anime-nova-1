export function canAdvanceToNextEpisode(opts: {
  onNextEpisode?: (() => void) | null;
  episode?: number | null;
  totalEps?: number | null;
}): boolean;

export function sortDubbedEpisodesAscending<T extends { number?: number }>(items: T[]): T[];

export function resolveDubbedAdjacentEpisodes<
  T extends { number: number; url: string; seasonLabel?: string; epId?: string; watchUrl?: string }
>(
  episodeList: T[],
  ctx?: {
    episodeId?: string;
    watchUrl?: string;
    epUrl?: string;
    season?: string;
    episodeNumber?: number;
    totalEpsParam?: string;
  },
): {
  currentEpIndex: number;
  matchedEpRef: T | null;
  prevEpRef: T | null;
  nextEpRef: T | null;
  playerTotalEps: number;
};
