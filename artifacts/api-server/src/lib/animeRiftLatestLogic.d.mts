export const ANIME_RIFT_GATEWAYS: string[];
export const ANIME_RIFT_CLIENT_UA: string;
export const ANIME_RIFT_APP_VERSION: string;

export interface ParsedRiftHomeItem {
  riftId: string;
  title: string;
  alternativeTitle: string;
  episode: number;
  cover: string;
  year: string;
  format: string;
  updatedAt: string | null;
  anilistHintId?: number;
}

export interface ParsedRiftArabicSubResult {
  hasArabicSub: boolean;
  sites: string[];
  qualities: string[];
}

export function formatRiftDeviceTimezone(date?: Date): string;
export function extractAniListIdFromImageUrl(url: unknown): number | undefined;
export function normalizeRiftTitleForDedup(value: unknown): string;
export function buildRiftAniListSearchCandidates(title: unknown, alternativeTitle?: unknown): string[];
export function pickBestAniListMatchForRift(
  mediaList: any[],
  queries: string[],
  targetYear?: number | string | null,
  targetFormat?: string | null,
): any | undefined;
export function parseRiftHomeContentLatest(homeContentJson: any): ParsedRiftHomeItem[];
export function parseRiftArabicSubSources(sourcesPayload: any): ParsedRiftArabicSubResult;
export function parseEpisodeUpdatedTimestampMs(value: unknown): number | null;
export function isEpisodeDateStaleForNotification(rawUpdatedAt: unknown, nowMs?: number, maxAgeMs?: number): boolean;
export function mergeLatestEpisodesWithAnimeRift(baseItems: any[], riftItems: any[], nowMs?: number): any[];
export function shouldSilentlySeedOnStartup(
  item: any,
  idx: number,
  options?: { hasPriorHistory?: boolean; nowMs?: number; recentWindowMs?: number },
): boolean;
export function isEligibleForRiftBackfillRecovery(
  item: any,
  idx: number,
  nowMs?: number,
  maxAgeMs?: number,
): boolean;
