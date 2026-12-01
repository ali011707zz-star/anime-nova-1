export type AnifoxQualityKey = "1080p" | "720p" | "480p" | "360p";
export type AnifoxHostType = "direct_mp4" | "mp4upload" | "archive" | "mediafire" | "uqload";

export interface AnifoxCatalogTitleRow {
  provider_title_id: string;
  title?: string | null;
  title_en?: string | null;
  title_native?: string | null;
  media_type?: string | number | null;
  release_year?: string | number | null;
}

export interface AnifoxCatalogServerRow {
  page_url?: string | null;
  url?: string | null;
  quality?: string | null;
  server_name?: string | null;
  availability_status?: string | null;
}

export interface RankedAnifoxServer {
  url: string;
  hostType: AnifoxHostType;
  quality: AnifoxQualityKey;
  priority: number;
  serverName: string;
}

export const ANIFOX_SITE_KEY: "anifox";
export function normalizeAnifoxTitle(raw: unknown): string;
export function extractSeasonMarker(raw: unknown): number | null;
export function isMovieOrSpecialTitle(raw: unknown): boolean;
export function buildAnifoxSearchQueries(params: {
  title: string;
  english?: string;
  titles?: string[];
}): string[];
export function pickBestAnifoxCatalogTitle(
  candidates: AnifoxCatalogTitleRow[],
  params: {
    title: string;
    english?: string;
    titles?: string[];
    format?: string;
    year?: string | number;
  },
): { row: AnifoxCatalogTitleRow; score: number } | null;
export function normalizeAnifoxQuality(raw: unknown): AnifoxQualityKey;
export function classifyAnifoxHost(pageUrl: unknown): AnifoxHostType | null;
export function extractAvailableAnifoxQualities(
  servers: AnifoxCatalogServerRow[],
): Partial<Record<AnifoxQualityKey, number>>;
export function rankAnifoxServersForQuality(
  servers: AnifoxCatalogServerRow[],
  preferredQuality?: AnifoxQualityKey,
): RankedAnifoxServer[];
export function parseMp4UploadDirectUrl(html: string): string | null;
export function parseMediafireKey(pageUrl: string): string | null;
export function parseMediafireDirectUrl(html: string): string | null;
export function parseUqloadDirectUrl(html: string): string | null;
