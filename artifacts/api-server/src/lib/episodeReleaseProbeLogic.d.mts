export const EPISODE_PROBE_MAX_AHEAD: number;

export function airedFromAniListMeta(params?: {
  status?: string | null;
  nextEpisode?: number | null;
  listedEpisodes?: number | null;
}): number;

export function shouldProbeBeyondSchedule(params?: {
  status?: string | null;
  nextEpisode?: number | null;
}): boolean;

export function planProbeEpisodes(params?: {
  baseReleased?: number | null;
  listedEpisodes?: number | null;
  maxAhead?: number | null;
}): number[];

export function evaluateProbeSignals(params?: {
  arabicSubtitle?: boolean;
  sourceSites?: string[];
}): boolean;

export function foldProbeResults(
  baseReleased: number,
  results: Array<{ episode: number; confirmed: boolean }>,
): number;
