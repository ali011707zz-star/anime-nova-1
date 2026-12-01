export type DetailSourceKind = "" | "mal" | "kitsu" | "anslayer";

export interface NormalizedDetailParams {
  rawId: string;
  numericId: number | null;
  isNumericId: boolean;
  validId: boolean;
  source: DetailSourceKind;
  sourceTitle: string;
  sourceCover: string;
  sourceEpisode: number;
}

export type DetailFetchStep =
  | { kind: "meta-by-id"; id: string; source: "mal" | "kitsu"; timeoutMs: number }
  | { kind: "proxy-id"; numericId: number; timeoutMs: number }
  | { kind: "direct-id"; numericId: number; timeoutMs: number }
  | { kind: "proxy-search"; search: string; timeoutMs: number }
  | { kind: "direct-search"; search: string; timeoutMs: number };

export interface DetailFetchRunners {
  fetchMetaById: (id: string, source: "mal" | "kitsu", signal: AbortSignal) => Promise<any>;
  fetchProxyById: (numericId: number, signal: AbortSignal) => Promise<any>;
  fetchDirectById: (numericId: number, signal: AbortSignal) => Promise<any>;
  fetchProxyBySearch: (search: string, signal: AbortSignal) => Promise<any>;
  fetchDirectBySearch: (search: string, signal: AbortSignal) => Promise<any>;
}

export function normalizeDetailParams(input?: {
  id?: string | string[];
  src?: string | string[];
  title?: string | string[];
  english?: string | string[];
  cover?: string | string[];
  ep?: string | string[];
}): NormalizedDetailParams;

export function buildDetailFetchPlan(params: NormalizedDetailParams): DetailFetchStep[];

export function buildAnimeDetailRoute(anime: {
  id?: number | string | null;
  idSource?: string | null;
  title?: { romaji?: string | null; english?: string | null } | null;
  coverImage?: { large?: string | null; extraLarge?: string | null } | null;
} | null | undefined): string | null;

export function withHardTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  parentSignal?: AbortSignal,
): Promise<T>;

export function isValidAnimeMedia(media: any): boolean;

export function executeDetailFetchPlan(
  plan: DetailFetchStep[],
  runners: DetailFetchRunners,
  parentSignal?: AbortSignal,
): Promise<any | null>;
