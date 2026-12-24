export const EPISODE_TITLES_FULL_TTL_MS: number;
export const EPISODE_TITLES_SHORT_TTL_MS: number;
export const EPISODE_TITLES_ONGOING_TTL_MS: number;
export const EPISODE_TITLES_MERGE_WINDOW_MS: number;

export function isEmptyEpisodeTitlesPayload(payload: any): boolean;

export function isIncompleteEpisodeTitlesPayload(payload: any, page?: number): boolean;

export function episodeTitlesCacheTtlMs(payload: any, page?: number): number;

export function mergeEpisodeTitlesPayload(
  previous: any,
  next: any,
  options?: { page?: number; previousAgeMs?: number },
): any;
