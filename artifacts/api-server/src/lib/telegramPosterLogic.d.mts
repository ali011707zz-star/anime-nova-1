export function normalizePosterSearchKey(raw: string): string;
export function stripSeasonAndNoiseForPoster(raw: string): string;
export function buildPosterSearchQueries(title: string, titleEn?: string | null): string[];
export function scorePosterTitleMatch(query: string, candidateTitle: string): number;
export function extractBestPosterFromHtml(html: string, baseUrl?: string): string | null;
export function extractParentShowUrlFromHtml(html: string, baseUrl?: string): string | null;
export function normalizeResolvedPosterUrl(rawUrl: string, publicBase?: string): string | null;
