export type PosterSurface = "card" | "hero";

export interface PosterQualityOptions {
  tvMode?: boolean;
  surface?: PosterSurface;
  preferHighRes?: boolean;
}

export function upgradePosterUrl(rawUrl: unknown, opts?: PosterQualityOptions): string;
export function getPosterResizeMethod(tvMode?: boolean, surface?: PosterSurface): "resize" | "auto";
export function resolveTmdbPosterSize(requestedSize: string, tvMode?: boolean, surface?: PosterSurface): string;
