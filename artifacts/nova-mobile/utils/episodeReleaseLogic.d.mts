export function catalogTotalFromEpisodeTitles(
  status: string | null | undefined,
  payload: {
    releasedTotal?: number | null;
    latestEpisode?: number | null;
    anilistAiredEpisode?: number | null;
    total?: number | null;
  } | null | undefined,
): number;

export const EPISODE_PAGE_RETRY_DELAYS_MS: number[];

export function episodePageRetryDelayMs(attempt: number): number | null;

export function episodeCatalogFloorTotal(params?: {
  status?: string | null;
  nextAiringEpisode?: number | null;
  listedEpisodes?: number | null;
}): number;

type EpisodeTitlesPayload = {
  episodes?: unknown[] | null;
  releasedTotal?: number | null;
  latestEpisode?: number | null;
  anilistAiredEpisode?: number | null;
  total?: number | null;
} | null | undefined;

export function isEpisodePageResultAcceptable(params?: {
  page?: number | null;
  payload?: EpisodeTitlesPayload;
  status?: string | null;
  floorTotal?: number | null;
}): boolean;

export function episodePageRetryDelayForResult(params?: {
  page?: number | null;
  attempt?: number | null;
  payload?: EpisodeTitlesPayload;
  status?: string | null;
  floorTotal?: number | null;
}): number | null;

export function releasedEpisodeTotal(params?: {
  status?: string | null;
  nextAiringEpisode?: number | null;
  episodeCatalogTotal?: number | null;
  listedEpisodes?: number | null;
}): number;
