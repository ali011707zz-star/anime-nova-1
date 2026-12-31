export interface DownloadGroupLike<T = any> {
  key: string;
  legacyKeys: string[];
  animeId: number;
  title: string;
  cover: string;
  items: T[];
  totalSize: number;
  lastDownloadedAt: number;
}

export declare function normalizeDownloadTitleKey(raw: string): string;
export declare function buildDownloadGroups<T extends {
  animeId: number;
  ep: number;
  title: string;
  cover: string;
  fileSize?: number;
  downloadedAt: number;
}>(downloads: T[]): DownloadGroupLike<T>[];
export declare function matchRecoveredTitleToExisting<T extends {
  animeId: number;
  title: string;
  cover: string;
}>(existingDownloads: T[], cleanTitle: string): T | null;
