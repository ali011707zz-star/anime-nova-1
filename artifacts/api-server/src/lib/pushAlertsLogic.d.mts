export declare const DEFAULT_LEGACY_CHANNEL_ID: string;
export declare const UPGRADED_ALERT_CHANNEL_ID: string;
export declare const LIGHT_VIBRATION_TIMINGS: readonly string[];
export declare const DEFAULT_NOTIFICATION_POSTER_URL: string;
export declare const PUSH_CATEGORIES: readonly ["anime", "donghua", "dubbed", "manga", "news"];

export type PushCategory = "anime" | "donghua" | "dubbed" | "manga" | "news" | "film" | "drama" | "animation";
export declare const FILM_PUSH_CATEGORIES: readonly ["film", "drama", "animation"];
export declare function pushCategoriesForScope(scope?: string): readonly string[];

export declare function sanitizeChannelId(raw: unknown): string | null;
export declare function resolveDeviceChannelId(deviceChannelId: unknown, fallback?: string): string;
export declare function normalizePushCategory(raw: unknown, scope?: string): PushCategory | null;
export declare function sanitizeMutedCategories(raw: unknown, scope?: string): PushCategory[];
export declare function isTokenMutedForCategory(mutedCategories: unknown, category: unknown, scope?: string): boolean;
export declare function resolvePublicNotificationPosterUrl(rawUrl: unknown, publicBase?: string): string | undefined;

export declare function parseCartoonAlertKey(
  contentKey: unknown,
): { provider: "sp" | "carateen"; showId: string } | { provider: "sd2"; slug: string } | null;

export declare function detectNewEpisodesByWatermark(
  prevState: { knownIds?: string[]; maxNumber?: number; count?: number } | null | undefined,
  episodes: Array<{ epId?: string; id?: string; number?: number; title?: string; thumbnail?: string }>,
): {
  isSeed: boolean;
  newEpisodes: Array<{ key: string; epId: string | null; number: number; title: string; thumbnail: string }>;
  nextState: { knownIds: string[]; maxNumber: number; count: number };
};

export declare function buildFcmAndroidConfig(payload: {
  channelId?: string;
  sound?: string;
  tag?: string;
  richContent?: { image?: string };
}): {
  priority: "HIGH";
  ttl: string;
  direct_boot_ok: boolean;
  notification: {
    channel_id: string;
    sound?: string;
    default_sound?: boolean;
    default_vibrate_timings: boolean;
    vibrate_timings: string[];
    default_light_settings: boolean;
    notification_priority: string;
    visibility: string;
    tag?: string;
    image?: string;
  };
};

export declare function buildAnimeOrDonghuaPushPayload(input: {
  animeId: number;
  title: string;
  romaji?: string;
  english?: string;
  episode: number;
  posterUrl?: string;
  isDonghua?: boolean;
  eventKey?: string;
}): {
  title: string;
  body: string;
  posterUrl: string | undefined;
  category: "anime" | "donghua";
  eventKey: string;
  data: Record<string, string | number | boolean>;
};

export declare function buildMangaPushPayload(input: {
  mangaId?: string;
  id?: string;
  title?: string;
  titleAr?: string;
  typeLabel?: string;
  source?: string;
  chapter?: number;
  chapterSlug?: string;
  chapterLabel?: string;
  posterUrl?: string;
  eventKey?: string;
}): {
  title: string;
  body: string;
  posterUrl: string | undefined;
  category: "manga";
  eventKey: string;
  data: Record<string, string | number | boolean>;
};

export declare function buildDubbedPushPayload(input: {
  contentKind?: string;
  dubbedKind?: string;
  source?: string;
  contentKey?: string;
  title?: string;
  titleAr?: string;
  episode?: number;
  isMovie?: boolean;
  sectionLabel?: string;
  posterUrl?: string;
  slug?: string;
  dubbedSlug?: string;
  awKey?: string;
  awSeries?: string;
  sd2Slug?: string;
  provider?: string;
  showId?: string;
  epId?: string;
  providerTitleId?: string;
  eventKey?: string;
}): {
  title: string;
  body: string;
  posterUrl: string | undefined;
  category: "dubbed";
  eventKey: string;
  data: Record<string, string | number | boolean>;
};

export declare function buildNewsPushPayload(input: {
  id?: string;
  title?: string;
  description?: string;
  source?: string;
  url?: string;
  posterUrl?: string;
  eventKey?: string;
}): {
  title: string;
  body: string;
  posterUrl: string | undefined;
  category: "news";
  eventKey: string;
  data: Record<string, string | number | boolean>;
};
