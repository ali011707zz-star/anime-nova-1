export declare const DEFAULT_PUBLIC_SITE_ORIGIN: string;

export interface TelegramEpisodeWatchMeta {
  romaji?: string;
  english?: string;
  anslayerId?: number;
  site?: string;
  cover?: string;
  hasRealAniListId?: boolean;
  isDonghua?: boolean;
  secondaryId?: number | string;
  titles?: string[];
}

export interface AndroidAssetLinkEntry {
  relation: string[];
  target: {
    namespace: "android_app";
    package_name: string;
    sha256_cert_fingerprints: string[];
  };
}

export declare function getPublicSiteOrigin(env?: Record<string, string | undefined>): string;
export declare function getPublicApkUrl(env?: Record<string, string | undefined>): string;
export declare function formatAssetLinksCertSha256(rawHex: string): string;
export declare function buildAndroidAssetLinks(options?: {
  packageNames?: string[];
  sha256CertFingerprints?: string[];
}): AndroidAssetLinkEntry[];
export declare function buildTelegramEpisodeWatchUrl(
  anilistId: number,
  ep: number,
  meta?: TelegramEpisodeWatchMeta,
  env?: Record<string, string | undefined>,
): string;
export declare function buildTelegramDubbedWatchUrl(
  item: Record<string, unknown> | null | undefined,
  env?: Record<string, string | undefined>,
): string;
export declare function buildTelegramMangaWatchUrl(
  item: Record<string, unknown> | null | undefined,
  env?: Record<string, string | undefined>,
): string;
