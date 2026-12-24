export interface SearchAliasEntry {
  canonical: string;
  sections: string[];
  terms: Record<string, string | string[]>;
  aliases: string[];
}
export const SEARCH_ALIASES: SearchAliasEntry[];
export function normalizeSearchText(value: unknown): string;
export function parseMovieIntent(value: unknown): {
  wantsMovie: boolean;
  movieNumber: number | null;
};
export function stripGenericSearchWords(value: unknown): string;
export function searchQueryTokens(value: unknown): string[];
export function matchesSearchQuery(query: unknown, ...titleFields: unknown[]): boolean;
export function scoreSearchMatch(
  query: unknown,
  entry: SearchAliasEntry | null,
  ...titleFields: unknown[]
): number;
export function mergeSearchResults<T extends { key?: string; title?: string; titleAr?: string; badge?: string; section?: string }>(
  sourceLists: T[][],
  options?: { limit?: number; query?: string; entry?: SearchAliasEntry | null },
): T[];
export function resolveSearchAlias(query: unknown): SearchAliasEntry | null;
export function isRelevantSearchResult(
  query: unknown,
  entry: SearchAliasEntry | null,
  ...titleFields: unknown[]
): boolean;
