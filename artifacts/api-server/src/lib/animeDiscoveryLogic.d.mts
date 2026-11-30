export declare const CUSTOM_LIST_ICONS: readonly string[];
export declare const CUSTOM_LIST_COLORS: readonly string[];
export declare const MAX_CUSTOM_LISTS: number;
export declare const MAX_ITEMS_PER_LIST: number;
export declare const CURATED_WATCH_ORDERS: readonly { franchise: string; ids: { id: number; note: string }[] }[];
export declare const CURATED_ANIME_MANGA_BRIDGES: Record<number, {
  startChapter: number;
  seasonEndChapter: number;
  episodes: number;
  mediaKind: "manhwa" | "manga";
  mangaTitles: string[];
  note: string;
}>;
export declare function stripHtml(raw: unknown): string;
export declare function normalizeTitleForMatch(raw: unknown): string;
export declare function buildWatchAndReadOrder(currentId: number, nodesById: Map<number, any>): {
  currentId: number;
  curated: boolean;
  franchiseTitle: string;
  steps: any[];
  extras: any[];
  readOrder: any[];
};
export declare function matchCatalogMangaByTitles(candidateTitles: string[], catalogItems: any[]): any | null;
export declare function resolveMangaChapterBridge(args: {
  animeId: number;
  episode?: number;
  totalEpisodes?: number;
  animeTitles?: string[];
  adaptationTitles?: string[];
  catalogItems: any[];
}): {
  found: boolean;
  exact: boolean;
  mediaKind?: string;
  manga: { id: string; title: string; cover: string; type: string } | null;
  targetChapter: number | null;
  seasonEndChapter: number | null;
  chapterNote: string;
};
export declare function buildSpoilerFreeRecap(prequelNodesChronological: any[]): {
  hasRecap: boolean;
  seasons: any[];
  characters: any[];
};
export declare function sanitizeCustomListInput(raw: any): { ok: true; name: string; icon: string; color: string } | { ok: false; error: string };
export declare function normalizeCustomListItem(raw: any): { ok: true; item: any } | { ok: false; error: string };
