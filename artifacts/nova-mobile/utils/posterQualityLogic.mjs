/**
 * Balanced poster & cover image quality rules:
 * - Cards / Rails / Grids (`surface: "card"`): stay lightweight (`large`, `w342`,
 *   `resizeMethod="resize"`) so Home & catalog scrolling stays silky-smooth (60fps)
 *   on phones, tablets/iPads, and TVs — while gently upgrading only blurry low-res
 *   thumbnails (AniList `small` -> `medium`/`large`, MAL `t.jpg` -> `.jpg`, TMDB
 *   `w92..w300` -> `w342`).
 * - Featured Hero Banner & Detail Main Cover (`surface: "hero"`): use crisp HD
 *   (`extraLarge`, `w500`, MAL `l.jpg`, MangaDex `.512.jpg`, `resizeMethod="auto"`)
 *   on phones/tablets since only 1–2 showcase images are on screen at once, while
 *   keeping TV mode balanced to conserve RAM.
 */

export function upgradePosterUrl(rawUrl, opts = {}) {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";

  // Poster proxies once served WebP bytes labelled image/jpeg; phones cached
  // those URLs immutably and rendered black cards. Version the proxy URL so
  // devices refetch now that the server sends the true content type.
  const versioned = /\/api\/(?:source-catalog\/tmdb-poster|dubbed\/(?:sd2|carateen|animezid)\/poster)\b/.test(trimmed) && !/[?&]v=/.test(trimmed)
    ? trimmed + (trimmed.includes("?") ? "&v=2" : "?v=2")
    : trimmed;
  const tvMode = Boolean(opts.tvMode);
  const surface = opts.surface === "hero" || opts.preferHighRes ? "hero" : "card";

  // TV mode always stays balanced (w342 / no upscaling) to protect low-RAM TV boxes.
  if (tvMode) {
    return versioned
      .replace(
        /(\/api\/source-catalog\/tmdb-poster\/)(?:w500|w780|original)(\/)/i,
        "$1w342$2",
      )
      .replace(
        /(https?:\/\/image\.tmdb\.org\/t\/p\/)(?:w500|w780|original)(\/)/i,
        "$1w342$2",
      );
  }

  let upgraded = versioned;

  if (surface === "hero") {
    // Showcase Hero Banner & Detail Main Cover (1 image at a time -> crisp HD, zero list lag)
    if (/anilistcdn\/media\/(?:anime|manga)\/cover\/(?:medium|small)\//i.test(upgraded)) {
      upgraded = upgraded.replace(
        /(anilistcdn\/media\/(?:anime|manga)\/cover\/)(?:medium|small)(\/)/i,
        "$1large$2",
      );
    }
    if (/^https?:\/\/cdn\.myanimelist\.net\/images\/(?:anime|manga)\/\d+\/\d+t?\.(?:jpe?g|webp)(?:\?.*)?$/i.test(upgraded)) {
      upgraded = upgraded.replace(
        /(\/images\/(?:anime|manga)\/\d+\/\d+)t?(\.(?:jpe?g|webp))(\?.*)?$/i,
        "$1l$2$3",
      );
    }
    if (/^https?:\/\/uploads\.mangadex\.org\/covers\/[^?]+\.256\.jpg(?:\?.*)?$/i.test(upgraded)) {
      upgraded = upgraded.replace(/\.256\.jpg(\?.*)?$/i, ".512.jpg$1");
    }
    if (/^https?:\/\/image\.tmdb\.org\/t\/p\/w(?:92|154|185|300|342)\//i.test(upgraded)) {
      upgraded = upgraded.replace(
        /(\/t\/p\/)w(?:92|154|185|300|342)(\/)/i,
        "$1w500$2",
      );
    }
    if (/\/api\/source-catalog\/tmdb-poster\/w(?:92|154|185|300|342)\//i.test(upgraded)) {
      upgraded = upgraded.replace(
        /(\/api\/source-catalog\/tmdb-poster\/)w(?:92|154|185|300|342)(\/)/i,
        "$1w500$2",
      );
    }
    return upgraded;
  }

  // Card / Rail / Grid mode (lightweight & fast — gently fixes only blurry thumbnails):
  // 1) AniList CDN: ONLY upgrade blurry /cover/small/ (~100px) -> /cover/medium/ (GraphQL `large`, ~230px).
  if (/anilistcdn\/media\/(?:anime|manga)\/cover\/small\//i.test(upgraded)) {
    upgraded = upgraded.replace(
      /(anilistcdn\/media\/(?:anime|manga)\/cover\/)small(\/)/i,
      "$1medium$2",
    );
  }

  // 2) MyAnimeList / Jikan CDN: ONLY upgrade tiny 12345t.jpg (~50px) -> 12345.jpg (~225px).
  if (/^https?:\/\/cdn\.myanimelist\.net\/images\/(?:anime|manga)\/\d+\/\d+t\.(?:jpe?g|webp)(?:\?.*)?$/i.test(upgraded)) {
    upgraded = upgraded.replace(
      /(\/images\/(?:anime|manga)\/\d+\/\d+)t(\.(?:jpe?g|webp))(\?.*)?$/i,
      "$1$2$3",
    );
  }

  // 3) Direct TMDB CDN on cards: normalize blurry w92..w300 or oversized w500+ to crisp, light w342.
  if (/^https?:\/\/image\.tmdb\.org\/t\/p\/(?:w(?:92|154|185|300|500|780)|original)\//i.test(upgraded)) {
    upgraded = upgraded.replace(
      /(\/t\/p\/)(?:w(?:92|154|185|300|500|780)|original)(\/)/i,
      "$1w342$2",
    );
  }

  // 4) VPS disk-cached TMDB proxy on cards: keep fast cached w342.
  if (/\/api\/source-catalog\/tmdb-poster\/(?:w(?:92|154|185|300|500|780)|original)\//i.test(upgraded)) {
    upgraded = upgraded.replace(
      /(\/api\/source-catalog\/tmdb-poster\/)(?:w(?:92|154|185|300|500|780)|original)(\/)/i,
      "$1w342$2",
    );
  }

  return upgraded;
}

/**
 * Use `"resize"` on all card/rail/grid images (Phone, Tablet, TV) to keep memory
 * low and scrolling smooth. Only single featured Hero/Detail showcase posters use
 * `"auto"` on phones/tablets for extra sharpness without any list jank.
 */
export function getPosterResizeMethod(tvMode, surface = "card") {
  if (tvMode) return "resize";
  return surface === "hero" ? "auto" : "resize";
}

/**
 * Picks the optimal TMDB poster size token:
 * - Cards & TV: lightweight cached `w342`
 * - Phone/Tablet Hero & Detail showcase: crisp `w500`
 */
export function resolveTmdbPosterSize(requestedSize, tvMode, surface = "card") {
  const clean = String(requestedSize || "").trim().toLowerCase();
  if (tvMode || surface !== "hero") {
    if (!clean || clean === "w92" || clean === "w154" || clean === "w185" || clean === "w300" || clean === "w500" || clean === "w780" || clean === "original") {
      return "w342";
    }
    return clean;
  }
  if (!clean || clean === "w92" || clean === "w154" || clean === "w185" || clean === "w300" || clean === "w342") {
    return "w500";
  }
  return clean;
}
