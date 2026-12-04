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

export declare function pickAutoNextDubbedSlot<
  T extends { site?: string; quality?: string; label?: string; shortName?: string; state?: string },
>(
  slots: T[],
  preferred?: { autoSite?: string; autoQuality?: string; autoLabel?: string },
): T | null;

export declare function pickAutoNextStardimaServer<
  T extends { id?: string | number; page_url?: string | null; server_name?: string | null; source_host?: string | null; quality?: string | null },
>(
  servers: T[],
  preferred?: { autoServerName?: string; autoQuality?: string },
): T | null;
