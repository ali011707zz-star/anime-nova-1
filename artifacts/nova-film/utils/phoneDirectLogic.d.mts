export function unescapeHtml(s: string): string;
export function toLatinDigits(s: string): string;
export function normArabic(s: string): string;
export function titleKey(s: string): string;
export function encodeNonAsciiUrl(s: string): string;
export function pathOfUrl(u: string): string;
export function absUrl(src: string, pageUrl?: string): string;
export function safeDecodeUri(s: string): string;
export function pathKey(p: string): string;
export function parseHtml(html: string): any;
export function extractSeasonNumber(name: string): number;
export function extractEpisodeNumber(name: string, path?: string): number | null;
export function cleanMatchTitle(t: string): string;
export function scoreTitleMatch(candidateTitle: string, wantedTitles: string[]): number;
export function parseAkwamCards(html: string | any): Array<{ title: string; path: string; type: "movie" | "series" }>;
export function parseAkwamPageYear(root: any): number | null;
export function collectAkwamSeasons(root: any, pagePath: string): Array<{ name: string; path: string; num: number }>;
export function parseAkwamEpisodes(root: any): Array<{ path: string; name: string; n: number | null; id: number }>;
export function extractAkwamWatchPaths(root: any): string[];
export function extractAkwamVideoSources(
  html: string,
  pageUrl: string,
  forceHttp?: boolean,
): Array<{ url: string; quality: string; qn: number }>;
export function matchAkwamSeasons(
  seasons: Array<{ name: string; path: string; num: number }>,
  s: number,
): Array<{ name: string; path: string; num: number }>;
export function pickAkwamEpisode(
  eps: Array<{ path: string; name: string; n: number | null; id: number }>,
  e: number,
  cumBefore?: number,
): { path: string; name: string; n: number | null; id: number } | null;
export function pickAflaamSearchResult(
  html: string,
  pageUrl: string,
  wantedTitles: string[],
  mediaType?: "movie" | "tv",
): string | null;
export function findAflaamEpisodeUrl(
  html: string,
  baseUrl: string,
  season: number,
  episode: number,
): string | null;
export function isAflaamJunkMediaUrl(url: string): boolean;
export function extractAflaamMediaFromHtml(
  htmlRaw: string,
  pageUrl: string,
  baseUrl: string,
): Array<{ url: string; quality: string; qn: number; isHls: boolean; referer: string }>;
export function extractCastleCipher(text: string): string;
export function extractCastleDataBlock(obj: any): any;
export function pickCastleMovieId(searchJson: any, title: string, year?: number | string | null): string | null;
export function parseCastleVideoStreams(videoJson: any): Array<{
  url: string;
  quality: string;
  qn: number;
  isHls: boolean;
  arSubtitleUrl?: string;
}>;
export function parseVidlinkQuality(raw: string): { quality: string; qn: number };
export function pickArabicSubtitleUrl(rawSubtitles: any): string | undefined;
export function processVidlinkPayload(data: any): {
  streams: Array<{ url: string; quality: string; qn: number; isHls: boolean; arSubtitleUrl?: string }>;
  playlists: string[];
  arSubtitleUrl?: string;
};
export function parseVidlinkM3U8(
  content: string,
  baseUrl: string,
  arSubtitleUrl?: string,
): Array<{ url: string; quality: string; qn: number; isHls: boolean; arSubtitleUrl?: string }>;

export function extractHostname(url: string): string;
export function expandSearchQueries(titles: string[]): string[];
export function pickVidlinkPlaybackHeaders(
  url: string,
  isHls: boolean,
  apiHeaders?: Record<string, string>,
): Record<string, string>;

export function parseAflaamPageYear(html: string): number | null;
