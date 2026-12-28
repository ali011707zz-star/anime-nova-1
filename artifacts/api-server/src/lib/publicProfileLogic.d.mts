export declare const NOVA_META_DELIMITER: string;
export declare const MAX_TOP5_ITEMS: number;
export declare const MAX_PUBLIC_FAVORITES: number;
export declare const MAX_PUBLIC_WATCHED: number;
export declare const DEFAULT_BANNER_PRESET: string;
export declare const ALLOWED_BANNER_PRESETS: string[];
export declare function extractPackedMeta(rawCover: any): { cleanCover: string; meta: Record<string, any> };
export declare function sanitizeTop5Works(raw: any): any[];
export declare function sanitizeTop5Characters(raw: any): any[];
export declare function sanitizePublicPrefs(raw: any): {
  isPublic: boolean;
  bio: string;
  country: string;
  birthDate: string;
  showBirthDate: boolean;
  showFavorites: boolean;
  showWatched: boolean;
  showComments: boolean;
  bannerPreset: string;
  bannerUrl: string;
  top5Works: any[];
  top5Characters: any[];
  updatedAt: number;
};
export declare function mergePublicPrefs(existing: any, incoming: any): ReturnType<typeof sanitizePublicPrefs>;
export declare function computePublicRankBadge(animeCount: number, mangaCount: number, scope?: string): { minTotal: number; title: string; icon: string };
export declare function decomposeWatchMinutes(totalMinutes: number): {
  months: number;
  days: number;
  hours: number;
  totalHours: number;
};
export declare function parseMangaReadsValue(rawValue: any): {
  chapterKeys: Set<string>;
  workIds: Set<string>;
  chaptersRead: number;
  worksCount: number;
};
export declare function computeServerProfileStats(input: {
  historyRows?: any[];
  favoritesRows?: any[];
  mangaReadsValue?: any;
  scope?: string;
}): {
  stats: {
    animeCount: number;
    worksCount: number;
    seriesCount: number;
    animationCount: number;
    episodesWatched: number;
    moviesWatched: number;
    favoritesCount: number;
    mangaCount: number;
    mangaChaptersRead: number;
    completedCount: number;
    watchTime: {
      months: number;
      days: number;
      hours: number;
      totalHours: number;
    };
  };
  favorites: any[];
  watched: any[];
};
export declare function buildPublicProfilePayload(input: {
  user: any;
  prefs: any;
  favoritesRows?: any[];
  historyRows?: any[];
  mangaReadsValue?: any;
  commentsCount?: number;
  scope?: string;
}): any;
export declare function computeSharedFavorites(
  targetFavorites?: any[],
  viewerFavoritesRows?: any[],
): { sharedCount: number; sharedFavorites: any[] };
