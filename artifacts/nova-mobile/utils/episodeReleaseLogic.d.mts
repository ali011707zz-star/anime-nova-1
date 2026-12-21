export function catalogTotalFromEpisodeTitles(
  status: string | null | undefined,
  payload: {
    releasedTotal?: number | null;
    latestEpisode?: number | null;
    anilistAiredEpisode?: number | null;
    total?: number | null;
  } | null | undefined,
): number;

export function releasedEpisodeTotal(params?: {
  status?: string | null;
  nextAiringEpisode?: number | null;
  episodeCatalogTotal?: number | null;
  listedEpisodes?: number | null;
}): number;
