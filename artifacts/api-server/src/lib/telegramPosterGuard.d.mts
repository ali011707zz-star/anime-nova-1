export const MIN_REAL_POSTER_BYTES: number;
export const MIN_REAL_POSTER_WIDTH: number;
export const MIN_REAL_POSTER_HEIGHT: number;

export function isPlaceholderPosterUrl(rawUrl: string | null | undefined): boolean;
export function isTrustedHighResPosterUrl(rawUrl: string | null | undefined): boolean;
export function isValidRealPosterBuffer(input?: {
  buffer?: { length: number } | null;
  width?: number;
  height?: number;
  url?: string;
  contentType?: string;
}): boolean;
export function pickBestKitsuPoster(
  payload: any,
  query: string,
  scoreFn: (query: string, candidateTitle: string) => number,
  minScore?: number,
): string | null;
export function shouldAllowTelegramUrlFallback(input?: {
  fallbackUrl?: string | null;
  downloadedValid?: boolean;
}): boolean;
