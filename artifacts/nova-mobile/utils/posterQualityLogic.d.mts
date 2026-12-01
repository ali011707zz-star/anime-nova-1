export interface PosterQualityOptions {
  tvMode?: boolean;
  preferLargeTmdb?: boolean;
}

export function upgradePosterUrl(rawUrl: unknown, opts?: PosterQualityOptions): string;
export function getPosterResizeMethod(tvMode?: boolean): "resize" | "auto";
export function resolveTmdbPosterSize(requestedSize: string, tvMode?: boolean): string;
