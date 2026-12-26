/**
 * Pure business logic for the dedicated Dubbed World ("عالم المدبلج")
 * workspace mode inside ANIME NOVA.
 */

export const DUBBED_WORLD_TABS = Object.freeze([
  "home",
  "anime",
  "cartoon",
  "spacetoon",
]);

export const CARTOON_SUB_TABS = Object.freeze([
  "cartoon2",
  "animation",
  "riyo_animation",
  "cartoon",
  "cartoon3",
]);

const DUBBED_HISTORY_KINDS = new Set(["dubbed", "aw-dubbed", "stardima"]);

/**
 * Resolves an optional ?tab=... route param into the 4-tab Dubbed World
 * destination while preserving 100% compatibility with all legacy deep links.
 */
export function resolveDubbedWorldTarget(routeTab) {
  const raw = Array.isArray(routeTab) ? routeTab[0] : routeTab;
  const key = String(raw || "").trim().toLowerCase();

  if (!key || key === "home") {
    return { worldTab: "home", cartoonSubTab: "cartoon2" };
  }
  if (key === "anime" || key === "dubbed-anime" || key === "animezid") {
    return { worldTab: "anime", cartoonSubTab: "cartoon2" };
  }
  if (key === "spacetoon" || key === "carateen") {
    return { worldTab: "spacetoon", cartoonSubTab: "cartoon2" };
  }
  if (key === "animation" || key === "aw-dubbed") {
    return { worldTab: "cartoon", cartoonSubTab: "animation" };
  }
  if (key === "riyo_animation") {
    return { worldTab: "cartoon", cartoonSubTab: "riyo_animation" };
  }
  if (key === "cartoon3") {
    return { worldTab: "cartoon", cartoonSubTab: "cartoon3" };
  }
  if (key === "cartoon") {
    return { worldTab: "cartoon", cartoonSubTab: "cartoon" };
  }
  if (key === "cartoon2" || key === "stardima" || key === "sd2") {
    return { worldTab: "cartoon", cartoonSubTab: "cartoon2" };
  }
  return { worldTab: "home", cartoonSubTab: "cartoon2" };
}

/**
 * Upgrades and proxies dubbed poster URLs for razor-sharp quality on phones/tablets:
 * - Hero (phone/tablet): TMDB w780, AniList cover/large, MAL large (l.jpg)
 * - Cards (phone/tablet): TMDB w500, AniList cover/large, MAL standard
 * - Android TV: lightweight w500 (hero) / w342 (cards) to preserve smooth TV memory
 */
export function upgradeDubbedPosterUrl(rawUrl, options = {}) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  let uri = rawUrl.trim();
  if (!uri) return null;

  const surface = options.surface === "hero" ? "hero" : "card";
  const tvMode = Boolean(options.tvMode);
  const base = String(options.baseUrl || "").replace(/\/+$/, "");

  const targetTmdbSize = tvMode
    ? (surface === "hero" ? "w500" : "w342")
    : (surface === "hero" ? "w780" : "w500");

  if (uri.startsWith("/api/") && base) {
    uri = `${base}${uri}`;
  }

  const directTmdb = uri.match(
    /^https?:\/\/image\.tmdb\.org\/t\/p\/(w\d+|original)\/([A-Za-z0-9_-]+\.(?:jpe?g|png|webp))(?:\?[^#]*)?(?:#.*)?$/i,
  );
  if (directTmdb) {
    return base
      ? `${base}/api/source-catalog/tmdb-poster/${targetTmdbSize}/${directTmdb[2]}?v=2`
      : `https://image.tmdb.org/t/p/${targetTmdbSize}/${directTmdb[2]}`;
  }

  if (/\/api\/source-catalog\/tmdb-poster\/(?:w\d+|original)\//i.test(uri)) {
    return uri.replace(
      /(\/api\/source-catalog\/tmdb-poster\/)(?:w\d+|original)(\/)/i,
      `$1${targetTmdbSize}$2`,
    );
  }

  if (base) {
    if (/^https?:\/\/watch-\d+\.stardima\.com\.im\/storage\//i.test(uri)) {
      return `${base}/api/dubbed/sd2/poster?url=${encodeURIComponent(uri)}&v=2`;
    }
    if (/^https?:\/\/(?:(?:www\.)?carateen\.tv|cdn\.spacetoongo\.com)\//i.test(uri)) {
      return `${base}/api/dubbed/carateen/poster?url=${encodeURIComponent(uri)}&v=2`;
    }
    if (/^https?:\/\/(?:www\.)?animezid\.org\/uploads\//i.test(uri)) {
      return `${base}/api/dubbed/animezid/poster?url=${encodeURIComponent(uri)}&v=2`;
    }
    if (/^https?:\/\/(?:[a-z0-9-]+\.)*(?:laroza(?:1|-tv)?|larooza)\.(?:cyou|now|asia|live|net|xyz|monster)\//i.test(uri)) {
      return `${base}/api/dubbed/laroza/poster?url=${encodeURIComponent(uri)}&v=2`;
    }
    if (/^https?:\/\/(?:www\.)?arabic-toons\.com\/images\/anime\//i.test(uri)) {
      const file = uri.split(/[?#]/)[0].split("/").pop();
      if (file) return `${base}/api/dubbed/img?f=${encodeURIComponent(file)}`;
    }
  }

  if (!tvMode && /anilistcdn\/media\/(?:anime|manga)\/cover\/(?:small|medium)\//i.test(uri)) {
    uri = uri.replace(
      /(anilistcdn\/media\/(?:anime|manga)\/cover\/)(?:small|medium)(\/)/i,
      "$1large$2",
    );
  }

  if (/^https?:\/\/cdn\.myanimelist\.net\/images\/(?:anime|manga)\/\d+\/\d+t\.(?:jpe?g|webp)(?:\?.*)?$/i.test(uri)) {
    uri = uri.replace(
      /(\/images\/(?:anime|manga)\/\d+\/\d+)t(\.(?:jpe?g|webp))(\?.*)?$/i,
      surface === "hero" && !tvMode ? "$1l$2$3" : "$1$2$3",
    );
  } else if (surface === "hero" && !tvMode && /^https?:\/\/cdn\.myanimelist\.net\/images\/(?:anime|manga)\/\d+\/\d+\.(?:jpe?g|webp)(?:\?.*)?$/i.test(uri)) {
    uri = uri.replace(
      /(\/images\/(?:anime|manga)\/\d+\/\d+)(\.(?:jpe?g|webp))(\?.*)?$/i,
      "$1l$2$3",
    );
  }

  if (!uri.includes("/api/")) {
    uri = uri.replace(/-\d{2,4}x\d{2,4}(?=\.(?:jpe?g|png|webp)(?:[?#]|$))/i, "");
  }

  return uri;
}

/**
 * Scores poster clarity for full-bleed Hero slides so crisp modern HD posters
 * appear first in the Dubbed World carousel.
 */
export function scoreDubbedHeroPoster(poster) {
  const url = String(poster || "").trim().toLowerCase();
  if (!url) return 0;
  if (url.includes("/tmdb-poster/") || url.includes("image.tmdb.org")) return 100;
  if (url.includes("anilistcdn") || url.includes("img.anili.st")) return 92;
  if (url.includes("/animezid/poster") || url.includes("animezid.org")) return 86;
  if (url.includes("/sd2/poster") || url.includes("stardima")) return 82;
  if (url.includes("/carateen/poster") || url.includes("spacetoongo")) return 74;
  if (url.includes("/tg-media/poster/")) return 55;
  if (url.includes("arabic-toons") || url.includes("/api/dubbed/img")) return 40;
  return 65;
}

export function filterDubbedContinueWatching(history, limit = 12) {
  if (!Array.isArray(history) || history.length === 0) return [];
  const sorted = [...history]
    .filter((item) => item && DUBBED_HISTORY_KINDS.has(String(item.contentKind || "")))
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));

  const seen = new Set();
  const out = [];
  for (const item of sorted) {
    const key = `${item.contentKind}:${item.contentKey || item.animeId || item.title || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const pos = Math.max(0, Number(item.position) || 0);
    const dur = Math.max(0, Number(item.duration) || 0);
    const pct = dur > 0 ? Math.min(100, Math.max(4, Math.round((pos / dur) * 100))) : 0;
    out.push({ item, progressPercent: pct });
    if (out.length >= limit) break;
  }
  return out;
}

function normTitle(t) {
  return String(t || "")
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .trim();
}

export function buildDubbedHeroSlides(buckets, maxSlides = 7) {
  const rankBucket = (arr) =>
    (Array.isArray(arr) ? arr : [])
      .filter((s) => s && s.poster && String(s.poster).trim().length > 4)
      .map((s, idx) => ({ s, score: scoreDubbedHeroPoster(s.poster), idx }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .map((x) => x.s);

  const lists = [
    rankBucket(buckets?.cartoon2),
    rankBucket(buckets?.animezid),
    rankBucket(buckets?.animation),
    rankBucket(buckets?.spacetoon),
  ];

  const out = [];
  const seen = new Set();
  let round = 0;

  while (out.length < maxSlides && round < 10) {
    let added = false;
    for (const list of lists) {
      if (out.length >= maxSlides) break;
      const slide = list[round];
      if (!slide) continue;
      const key = normTitle(slide.title) || String(slide.uid || "");
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(slide);
      added = true;
    }
    if (!added) break;
    round += 1;
  }

  return out;
}

export function resolveDubbedWorldBackAction({ drawerOpen, searchOpen, worldTab }) {
  if (drawerOpen) return "close-drawer";
  if (searchOpen) return "close-search";
  if (worldTab && worldTab !== "home") return "go-dubbed-home";
  return "exit-world";
}
