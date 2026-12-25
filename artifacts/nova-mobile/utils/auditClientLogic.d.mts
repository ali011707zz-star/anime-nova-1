export function shouldCacheUnifiedSearch(input?: {
  ok?: boolean;
  degraded?: boolean;
  items?: unknown[];
}): boolean;
export function isDegradedUnifiedSearch(input?: { ok?: boolean; degraded?: boolean }): boolean;
export function mergeMangaCatalogSearch<T>(primary?: T[], secondary?: T[]): T[];
export function resolveJumpChapter<T extends { slug?: string; number?: string | number; numberStr?: string }>(
  chapters?: T[],
  rawJump?: string,
  rawSlug?: string,
): { target: T | null; unavailable: boolean; requested: number | null; latest: number | null };
export function selectOstVideo(
  item: {
    videoUrl?: string | null;
    videoUrlHd?: string | null;
    resolution?: number | null;
    resolutionHd?: number | null;
  } | null | undefined,
  opts?: { tvMode?: boolean },
): { url: string; resolution: number } | null;
export function ostBadgeLabel(item?: { type?: string; sequence?: number } | null): string;
export function isClearableSettingsKey(key: string): boolean;
export function formatStorageKb(kb: number): string;
