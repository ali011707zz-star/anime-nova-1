/**
 * Upgrades poster & cover image URLs to high resolution on phones/tablets while
 * keeping TV mode balanced to preserve RAM and smooth 60fps scrolling on TV boxes.
 *
 * All upgrades for AniList, MyAnimeList, MangaDex, and direct TMDB hit external
 * CDNs directly (zero additional load on the Anime NOVA VPS). For VPS-cached
 * TMDB proxy URLs, phones use cached `w500` while TV stays at `w342`.
 */
export function upgradePosterUrl(rawUrl, opts = {}) {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";

  const tvMode = Boolean(opts.tvMode);
  const preferLargeTmdb = Boolean(opts.preferLargeTmdb);

  // TV mode stays balanced: keep medium/w342 sizes to avoid OOM on low-RAM TV boxes.
  if (tvMode) {
    return trimmed
      .replace(
        /(\/api\/source-catalog\/tmdb-poster\/)(?:w500|w780|original)(\/)/i,
        "$1w342$2",
      )
      .replace(
        /(https?:\/\/image\.tmdb\.org\/t\/p\/)(?:w500|w780|original)(\/)/i,
        "$1w342$2",
      );
  }

  let upgraded = trimmed;

  // 1) AniList CDN (Anime, Manga, Manhwa, Donghua): /cover/medium/ or /cover/small/ -> /cover/large/
  if (/anilistcdn\/media\/(?:anime|manga)\/cover\/(?:medium|small)\//i.test(upgraded)) {
    upgraded = upgraded.replace(
      /(anilistcdn\/media\/(?:anime|manga)\/cover\/)(?:medium|small)(\/)/i,
      "$1large$2",
    );
  }

  // 2) MyAnimeList / Jikan CDN (Anime & Manga): /images/{anime|manga}/N/12345.jpg or 12345t.jpg -> 12345l.jpg
  if (/^https?:\/\/cdn\.myanimelist\.net\/images\/(?:anime|manga)\/\d+\/\d+t?\.(?:jpe?g|webp)(?:\?.*)?$/i.test(upgraded)) {
    upgraded = upgraded.replace(
      /(\/images\/(?:anime|manga)\/\d+\/\d+)t?(\.(?:jpe?g|webp))(\?.*)?$/i,
      "$1l$2$3",
    );
  }

  // 3) MangaDex CDN (Manga & Manhwa): *.256.jpg -> *.512.jpg
  if (/^https?:\/\/uploads\.mangadex\.org\/covers\/[^?]+\.256\.jpg(?:\?.*)?$/i.test(upgraded)) {
    upgraded = upgraded.replace(/\.256\.jpg(\?.*)?$/i, ".512.jpg$1");
  }

  // 4) Direct TMDB CDN (Animations / Cartoons): w92/w154/w185/w300/w342 -> w500 (or w780 for heroes)
  const targetDirectTmdb = preferLargeTmdb ? "w780" : "w500";
  if (/^https?:\/\/image\.tmdb\.org\/t\/p\/w(?:92|154|185|300|342)\//i.test(upgraded)) {
    upgraded = upgraded.replace(
      /(\/t\/p\/)w(?:92|154|185|300|342)(\/)/i,
      `$1${targetDirectTmdb}$2`,
    );
  }

  // 5) VPS disk-cached TMDB proxy (Dubbed / Spacetoon / Catalog): w185/w300/w342 -> w500 on phones
  if (/\/api\/source-catalog\/tmdb-poster\/w(?:185|300|342)\//i.test(upgraded)) {
    upgraded = upgraded.replace(
      /(\/api\/source-catalog\/tmdb-poster\/)w(?:185|300|342)(\/)/i,
      "$1w500$2",
    );
  }

  return upgraded;
}

/**
 * On Android, `resizeMethod="resize"` downscales bitmaps before rendering — ideal
 * for TV memory conservation, whereas `"auto"` keeps posters razor-sharp on phones.
 */
export function getPosterResizeMethod(tvMode) {
  return tvMode ? "resize" : "auto";
}

/**
 * Picks the optimal TMDB poster size token for phones vs TV.
 */
export function resolveTmdbPosterSize(requestedSize, tvMode) {
  const clean = String(requestedSize || "").trim().toLowerCase();
  if (tvMode) {
    if (clean === "w500" || clean === "w780" || clean === "w300" || clean === "original") {
      return "w342";
    }
    return clean || "w342";
  }
  if (!clean || clean === "w300" || clean === "w342" || clean === "w185") {
    return "w500";
  }
  return clean;
}
