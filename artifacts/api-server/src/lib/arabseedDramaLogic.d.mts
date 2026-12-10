export function decodeArabSeedTitle(raw: string): string;
export function normalizeTitleWords(raw: string): string[];
export function parseArabSeedSeasonEp(rawTitle: string): { season: number | null; ep: number | null };
export function matchArabSeedPost(
  rawTitle: string,
  queries: string[],
  season: number,
  ep: number,
  type: "movie" | "tv",
): boolean;
