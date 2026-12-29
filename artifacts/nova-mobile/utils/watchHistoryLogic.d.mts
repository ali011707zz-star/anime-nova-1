export declare function historyEpisodeKey<T extends {
  animeId?: number;
  ep?: number;
  season?: number;
  contentKind?: string;
  contentKey?: string;
}>(item: T): string;
export declare function historyWorkKey<T extends {
  animeId?: number;
  season?: number;
  contentKind?: string;
  contentKey?: string;
}>(item: T): string;
export declare function latestHistoryByWork<T extends {
  animeId?: number;
  ep?: number;
  season?: number;
  contentKind?: string;
  contentKey?: string;
  updatedAt?: number;
}>(items: T[], limit?: number): T[];
export declare function mergeHistorySnapshots<T extends {
  animeId?: number;
  ep?: number;
  season?: number;
  contentKind?: string;
  contentKey?: string;
  updatedAt?: number;
}>(syncedItems: T[], currentItems: T[], pendingKeys?: Set<string>): T[];
export declare function prependHistoryItem<T extends {
  animeId?: number;
  ep?: number;
  season?: number;
  contentKind?: string;
  contentKey?: string;
  updatedAt?: number;
}>(items: T[], item: T, limit?: number): T[];

export declare function parseWatchedSeasonNumber(seasonLabel?: string | null): number;

export declare function appendUniqueWatchedValue<T extends number | string>(
  existing: unknown,
  value: T,
): { list: Array<number | string>; changed: boolean };
export declare function filterDeletedHistory<T extends {
  animeId?: number;
}>(items: T[], deletedIds: Set<number> | number[], clearPending?: boolean): T[];
