export const LAROZA_BASES: readonly string[];
export const LAROZA_MOBILE_UA: string;
export const LAROZA_ANIME_SLUGS: Set<string>;
export const LAROZA_NOVA_FILM_SECTIONS: Record<
  string,
  { label: string; group: string; mediaType: "movie" | "tv" }
>;
export const LAROZA_ANIMATION_SECTIONS: readonly string[];

export interface LarozaCatalogItem {
  vid: string;
  syntheticId: number;
  title: string;
  displayTitle: string;
  seriesTitle: string;
  seriesKey: string;
  section: string;
  url: string;
  poster: string | null;
  duration: string | null;
  episodeNumber: number | null;
  year: number | null;
  isDubbed: boolean;
  isSubbed: boolean;
  isMovie: boolean;
  episodeCount?: number;
  groupedVids?: string[];
  latestEpisodeNumber?: number;
}

export interface LarozaRelatedItem {
  vid: string;
  title: string;
  seriesKey: string;
  url: string;
  episodeNumber: number | null;
}

export interface LarozaVideoDetail {
  vid: string;
  redirectVid: string | null;
  title: string;
  cleanTitle: string;
  seriesKey: string;
  description: string;
  poster: string | null;
  embedUrl: string;
  url: string;
  episodeNumber: number | null;
  year: number | null;
  related: LarozaRelatedItem[];
}

export interface LarozaClassifiedServer {
  code: string;
  site: string;
  label: string;
  host: string;
  origin: string;
  embedUrl: string;
  mode: "packer_hls" | "direct_mp4" | "mixdrop_mp4" | "byse" | "voe" | "okru" | "vk";
  priority: number;
}

export interface LarozaExtractedStream {
  url: string;
  type: "hls" | "mp4";
  headers: Record<string, string>;
}

export function toAsciiDigits(str: string): string;
export function decodeHtmlEntities(input: string): string;
export function normalizeArabicTitle(raw: string): string;
export function isAnimeExcludedSlug(slug?: string): boolean;
export function extractLarozaYear(title: string): number | null;
export function extractEpisodeNumber(title: string): number | null;
export function buildLarozaSeriesKey(title: string): string;
export function cleanLarozaCardTitle(rawTitle: string, stripEpisode?: boolean): string;
export function larozaVidToSyntheticId(vid: string): number;
export function isSectionSeriesDefault(sectionSlug?: string): boolean;
export function parseLarozaCategoryItems(
  html: string,
  baseUrl?: string,
  sectionSlug?: string,
): LarozaCatalogItem[];
export function groupLarozaEpisodesToShows(
  items: LarozaCatalogItem[],
  sectionSlug?: string,
): LarozaCatalogItem[];
export function parseLarozaMetaRefreshVid(html: string): string | null;
export function parseLarozaVideoDetail(
  html: string,
  vid: string,
  baseUrl?: string,
): LarozaVideoDetail | null;
export function classifyLarozaHost(embedUrl: string): LarozaClassifiedServer | null;
export function parseLarozaPlayServers(
  html: string,
  baseUrl?: string,
): LarozaClassifiedServer[];
export function buildPlayerUrlCandidates(url: string): string[];
export function unpackDeanEdwardsPacker(html: string): string;
export function extractMediaStreamsFromHostHtml(
  html: string,
  playerUrl: string,
): LarozaExtractedStream[];
export function matchLarozaSearchCandidate(
  candidates: LarozaCatalogItem[],
  target: {
    tmdbType?: "movie" | "tv" | string;
    mediaType?: "movie" | "series" | string;
    titleAr?: string;
    titleEn?: string;
    title?: string;
    year?: number | string | null;
    episode?: number | null;
  },
): LarozaCatalogItem | null;
