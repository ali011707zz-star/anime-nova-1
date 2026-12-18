export function normalizeSourceSeason(title: string, sourceSeason: number): number;
export function isExactSeasonEpisode<T extends { seasonNumber: number; episodeNumber: number }>(episode: T | null | undefined, season: number, ep: number): boolean;
export function findExactSeasonEpisode<T extends { seasonNumber: number; episodeNumber: number }>(episodes: T[] | null | undefined, season: number, ep: number): T | undefined;
export function pickStrictSeasonEpisodes<T extends { seasonNumber: number; episodeNumber: number }>(episodes: T[] | null | undefined, targetSeason?: number | null): T[];
export function onlyExactSeasonEpisodes<T extends { seasonNumber: number; episodeNumber: number }>(episodes: T[] | null | undefined, season: number): T[];
