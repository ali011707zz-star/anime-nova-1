export function normalizeSeriesToken(value: unknown): string;
export function getDubbedSeriesKey(item: Record<string, any> | null | undefined): string;
export function dedupeDubbedLatestItems<T extends Record<string, any>>(items: T[]): T[];
export function hasPlayableEpisodesPayload(detail: Record<string, any> | null | undefined): boolean;
export function extractStardimaV2WatchUrlFromHtml(html: string): string;
