export const MOVIEBOX_WEB_API: string;
export const MOVIEBOX_WEB_ORIGIN: string;
export const MOVIEBOX_WEB_REFERER: string;

export interface MovieBoxStreamItem {
  id: string;
  url: string;
  resolution: number;
}

export interface MovieBoxCaptionItem {
  lan: "ar" | "en";
  lanName: string;
  url: string;
  isAr: boolean;
}

export function isArabicMovieBoxCaption(lan?: string, lanName?: string): boolean;
export function createMovieBoxWebClientToken(nowMs?: number): string;
export function isMovieBoxCdnUrl(rawUrl: string): boolean;
export function isMovieBoxPlaceholderUrl(rawUrl: string): boolean;
export function buildMovieBoxWebHeaders(userAgent: string, nowMs?: number): Record<string, string>;
export function buildMovieBoxCdnHeaders(userAgent: string): Record<string, string>;
export function normalizeMovieBoxStreams(rawStreams: unknown): MovieBoxStreamItem[];
export function normalizeMovieBoxCaptions(rawCaptions: unknown): MovieBoxCaptionItem[];
