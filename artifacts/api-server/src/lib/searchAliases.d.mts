export interface SearchAliasEntry {
  canonical: string;
  sections: string[];
  terms: Record<string, string | string[]>;
  aliases: string[];
}
export const SEARCH_ALIASES: SearchAliasEntry[];
export function normalizeSearchText(value: unknown): string;
export function stripGenericSearchWords(value: unknown): string;
export function resolveSearchAlias(query: unknown): SearchAliasEntry | null;
export function isRelevantSearchResult(
  query: unknown,
  entry: SearchAliasEntry | null,
  ...titleFields: unknown[]
): boolean;
