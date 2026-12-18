import { getBaseUrl } from "./baseUrl";
import { upgradePosterUrl, resolveTmdbPosterSize } from "./posterQualityLogic.mjs";

export type MediaWithImages = {
  poster?: unknown;
  image?: unknown;
  cover?: unknown;
  thumbnail?: unknown;
  coverImage?: { large?: unknown; extraLarge?: unknown };
  images?: { jpg?: { large_image_url?: unknown; image_url?: unknown } };
};

export function proxyPosterUrl(
  raw: unknown,
  opts?: { tvMode?: boolean; surface?: "card" | "hero" },
): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const tvMode = Boolean(opts?.tvMode);
  const surface = opts?.surface === "hero" ? "hero" : "card";
  const base = getBaseUrl().replace(/\/+$/, "");
  if (trimmed.startsWith("/api/")) {
    return upgradePosterUrl(`${base}${trimmed}`, { tvMode, surface });
  }
  if (!/^https?:\/\//i.test(trimmed)) return "";

  const tmdbMatch = trimmed.match(
    /^https?:\/\/image\.tmdb\.org\/t\/p\/(w\d+|original)\/([A-Za-z0-9_-]+\.(?:jpe?g|png|webp))(?:\?[^#]*)?(?:#.*)?$/i,
  );
  if (tmdbMatch) {
    const size = resolveTmdbPosterSize(tmdbMatch[1], tvMode, surface);
    return `${base}/api/source-catalog/tmdb-poster/${size}/${tmdbMatch[2]}?v=2`;
  }
  if (/^https?:\/\/watch-\d+\.stardima\.com\.im\/storage\//i.test(trimmed)) {
    return `${base}/api/dubbed/sd2/poster?url=${encodeURIComponent(trimmed)}&v=2`;
  }
  if (/^https?:\/\/(?:(?:www\.)?carateen\.tv|cdn\.spacetoongo\.com)\//i.test(trimmed)) {
    return `${base}/api/dubbed/carateen/poster?url=${encodeURIComponent(trimmed)}&v=2`;
  }
  if (/^https?:\/\/(?:[a-z0-9-]+\.)*animezid\.org\//i.test(trimmed)) {
    return `${base}/api/dubbed/animezid/poster?url=${encodeURIComponent(trimmed)}&v=2`;
  }
  if (/^https?:\/\/(?:[a-z0-9-]+\.)*(?:laroza(?:1|-tv)?|larooza)\.(?:cyou|now|asia|live|net)\//i.test(trimmed)) {
    return `${base}/api/dubbed/laroza/poster?url=${encodeURIComponent(trimmed)}&v=2`;
  }
  return upgradePosterUrl(trimmed, { tvMode, surface });
}

/** Balanced, smooth card poster selection across Anime, Manga, Manhwa, and Dubbed rails/grids. */
export function getPosterUri(item: MediaWithImages | null | undefined, fallback?: string): string {
  const candidates = [
    item?.poster,
    item?.image,
    item?.cover,
    item?.thumbnail,
    item?.coverImage?.large,
    item?.images?.jpg?.image_url,
    item?.images?.jpg?.large_image_url,
    item?.coverImage?.extraLarge,
    fallback,
  ];
  return candidates.map((v) => proxyPosterUrl(v, { tvMode: false, surface: "card" })).find(Boolean) || "";
}

/** Balanced poster selection on Android TV to keep RAM low and scrolling smooth. */
export function getTvPosterUri(item: MediaWithImages | null | undefined, fallback?: string): string {
  const candidates = [
    item?.poster,
    item?.image,
    item?.cover,
    item?.thumbnail,
    item?.coverImage?.large,
    item?.images?.jpg?.image_url,
    item?.images?.jpg?.large_image_url,
    item?.coverImage?.extraLarge,
    fallback,
  ];
  return candidates.map((v) => proxyPosterUrl(v, { tvMode: true })).find(Boolean) || "";
}
