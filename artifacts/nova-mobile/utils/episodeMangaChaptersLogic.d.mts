export function extractExplicitMangaChapters(...titles: Array<string | null | undefined>): number[];
export function formatMangaChapterLabel(chapters: number[] | null | undefined): string;
export function arcChapterRangeForEpisode(arcs: number[][] | null | undefined, cumulativeEpisode: number): number[] | null;
export function formatMangaArcChapterLabel(range: number[] | null | undefined): string;
