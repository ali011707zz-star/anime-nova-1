export function computeTvRailScrollPlan(params: {
  index: number;
  prevIndex: number;
  viewableIndices: Set<number> | number[];
  minViewable: number;
  maxViewable: number;
  defaultViewPosition?: number;
}): { shouldScroll: boolean; viewPosition: number };

export function getLatestEpisodeSeriesKey(item: Record<string, any> | null | undefined): string;
export function dedupeLatestEpisodeItems<T extends Record<string, any>>(items: T[]): T[];
