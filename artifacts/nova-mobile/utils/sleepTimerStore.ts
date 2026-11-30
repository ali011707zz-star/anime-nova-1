/**
 * Shared in-memory store for Smart Episode Sleep Timer.
 * Persists across RiftPlayer unmount/remount between consecutive episodes.
 */

export interface SleepEpisodeTransition {
  nextRemaining: number;
  shouldSleepNow: boolean;
  shouldAdvanceToNext: boolean;
}

export function consumeEpisodeSleepTimer(currentRemaining: number): SleepEpisodeTransition {
  if (!Number.isFinite(currentRemaining) || currentRemaining <= 0) {
    return { nextRemaining: 0, shouldSleepNow: false, shouldAdvanceToNext: false };
  }
  const nextRemaining = Math.max(0, Math.floor(currentRemaining) - 1);
  if (nextRemaining === 0) {
    return { nextRemaining: 0, shouldSleepNow: true, shouldAdvanceToNext: false };
  }
  return { nextRemaining, shouldSleepNow: false, shouldAdvanceToNext: true };
}

let activeSeriesKey: string | null = null;
let episodesRemaining = 0;

export function getSmartSleepEpisodes(seriesKey?: string | null): number {
  if (seriesKey && activeSeriesKey && activeSeriesKey !== seriesKey) {
    return 0;
  }
  return episodesRemaining;
}

export function setSmartSleepEpisodes(count: number, seriesKey?: string | null): number {
  const safe = Number.isFinite(count) ? Math.max(0, Math.min(10, Math.floor(count))) : 0;
  episodesRemaining = safe;
  activeSeriesKey = safe > 0 ? (seriesKey || "__any__") : null;
  return episodesRemaining;
}

export function clearSmartSleepEpisodes(): void {
  episodesRemaining = 0;
  activeSeriesKey = null;
}

export function formatSleepMinutesLabel(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
