// Pure logic for Public User Profiles & Top-5 Shelf preferences.
// Kept dependency-free so it can be unit-tested directly with node:test.

export const NOVA_META_DELIMITER = "#novameta=";
export const MAX_TOP5_ITEMS = 5;
export const MAX_PUBLIC_FAVORITES = 24;
export const MAX_PUBLIC_WATCHED = 24;

export const DEFAULT_BANNER_PRESET = "astral-shrine";
export const ALLOWED_BANNER_PRESETS = [
  "eclipse",
  "tokyo-rain",
  "sakura-moon",
  "astral-shrine",
  "auto",
  "custom",
];

const FILM_RANK_LADDER = [
  { minTotal: 80, title: "أسطورة نوفا فيلم", icon: "crown" },
  { minTotal: 45, title: "حكيم السينما", icon: "star" },
  { minTotal: 25, title: "ناقد محترف", icon: "flame" },
  { minTotal: 10, title: "متابع شغوف", icon: "sparkles" },
  { minTotal: 3, title: "مستكشف واعد", icon: "compass" },
  { minTotal: 0, title: "بداية الرحلة", icon: "leaf" },
];

const RANK_LADDER = [
  { minTotal: 80, title: "أسطورة نوفا", icon: "crown" },
  { minTotal: 45, title: "حكيم الأنمي", icon: "star" },
  { minTotal: 25, title: "مغامر محترف", icon: "flame" },
  { minTotal: 10, title: "متابع شغوف", icon: "sparkles" },
  { minTotal: 3, title: "مستكشف واعد", icon: "compass" },
  { minTotal: 0, title: "بداية الرحلة", icon: "leaf" },
];

function cleanStr(value, maxLen = 140) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, maxLen);
}

function cleanBio(value, maxLen = 180) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, " ")
    .replace(/\r/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxLen);
}

function cleanUrl(value) {
  const s = cleanStr(value, 500);
  if (!s) return "";
  if (s.startsWith("https://") || s.startsWith("http://") || s.startsWith("/")) return s;
  return "";
}

export function extractPackedMeta(rawCover) {
  const raw = typeof rawCover === "string" ? rawCover : "";
  const idx = raw.indexOf(NOVA_META_DELIMITER);
  if (idx === -1) return { cleanCover: raw, meta: {} };
  let meta = {};
  try {
    meta = JSON.parse(decodeURIComponent(raw.slice(idx + NOVA_META_DELIMITER.length))) || {};
  } catch {
    meta = {};
  }
  return { cleanCover: raw.slice(0, idx), meta };
}

export function sanitizeTop5Works(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const id = cleanStr(String(item.id ?? ""), 80);
    const title = cleanStr(item.title || item.titleAr || "", 140);
    if (!id || !title) continue;
    const mediaTypeRaw = cleanStr(String(item.mediaType || "anime").toLowerCase(), 24);
    const mediaType = ["anime", "manga", "manhwa", "dubbed", "film", "drama", "animation", "movie", "series"].includes(mediaTypeRaw)
      ? mediaTypeRaw
      : "anime";
    const routeRaw = cleanStr(String(item.route || ""), 300);
    const route = /^\/(film|animation|stardima-title|stardima-servers|anime|dubbed|aw-dubbed)(\/|\?|$)/.test(routeRaw)
      ? routeRaw
      : undefined;
    const dedupeKey = `${mediaType}:${id}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const scoreNum = Number(item.score);
    out.push({
      id,
      mediaType,
      title,
      titleAr: cleanStr(item.titleAr || "", 140) || undefined,
      cover: cleanUrl(item.cover || ""),
      score: Number.isFinite(scoreNum) && scoreNum > 0 ? Math.min(100, Math.round(scoreNum)) : null,
      ...(route ? { route } : {}),
    });
    if (out.length >= MAX_TOP5_ITEMS) break;
  }
  return out;
}

export function sanitizeTop5Characters(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const id = cleanStr(String(item.id ?? ""), 60);
    const name = cleanStr(item.name || "", 120);
    if (!id || !name) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      image: cleanUrl(item.image || ""),
      mediaTitle: cleanStr(item.mediaTitle || "", 120) || undefined,
    });
    if (out.length >= MAX_TOP5_ITEMS) break;
  }
  return out;
}

export function sanitizePublicPrefs(raw) {
  const obj = raw && typeof raw === "object" ? raw : {};
  const isPublic = obj.isPublic === undefined ? true : Boolean(obj.isPublic);
  const showBirthDate = obj.showBirthDate === undefined ? true : Boolean(obj.showBirthDate);
  const showFavorites = obj.showFavorites === undefined ? true : Boolean(obj.showFavorites);
  const showWatched = obj.showWatched === undefined ? true : Boolean(obj.showWatched);
  const showComments = obj.showComments === undefined ? true : Boolean(obj.showComments);
  const bannerUrl = cleanUrl(obj.bannerUrl || "");
  const rawPreset = cleanStr(String(obj.bannerPreset || ""), 32).toLowerCase();
  let bannerPreset = ALLOWED_BANNER_PRESETS.includes(rawPreset) ? rawPreset : DEFAULT_BANNER_PRESET;
  if (bannerPreset === "custom" && !bannerUrl) {
    bannerPreset = DEFAULT_BANNER_PRESET;
  } else if (!rawPreset && bannerUrl) {
    bannerPreset = "custom";
  }

  return {
    isPublic,
    bio: cleanBio(obj.bio || "", 180),
    country: cleanStr(obj.country || "", 48),
    birthDate: cleanStr(obj.birthDate || "", 24),
    showBirthDate,
    showFavorites,
    showWatched,
    showComments,
    bannerPreset,
    bannerUrl,
    top5Works: sanitizeTop5Works(obj.top5Works),
    top5Characters: sanitizeTop5Characters(obj.top5Characters),
    updatedAt: Date.now(),
  };
}

export function mergePublicPrefs(existing, incoming) {
  const base = sanitizePublicPrefs(existing);
  if (!incoming || typeof incoming !== "object") return base;
  const merged = { ...base };
  if (incoming.isPublic !== undefined) merged.isPublic = Boolean(incoming.isPublic);
  if (incoming.bio !== undefined) merged.bio = incoming.bio;
  if (incoming.country !== undefined) merged.country = incoming.country;
  if (incoming.birthDate !== undefined) merged.birthDate = incoming.birthDate;
  if (incoming.showBirthDate !== undefined) merged.showBirthDate = Boolean(incoming.showBirthDate);
  if (incoming.showFavorites !== undefined) merged.showFavorites = Boolean(incoming.showFavorites);
  if (incoming.showWatched !== undefined) merged.showWatched = Boolean(incoming.showWatched);
  if (incoming.showComments !== undefined) merged.showComments = Boolean(incoming.showComments);
  if (incoming.bannerUrl !== undefined) merged.bannerUrl = incoming.bannerUrl;
  if (incoming.bannerPreset !== undefined) merged.bannerPreset = incoming.bannerPreset;
  if (incoming.top5Works !== undefined) merged.top5Works = incoming.top5Works;
  if (incoming.top5Characters !== undefined) merged.top5Characters = incoming.top5Characters;
  return sanitizePublicPrefs(merged);
}

export function computePublicRankBadge(animeCount, mangaCount, scope = "anime") {
  const total = Math.max(0, Number(animeCount) || 0) + Math.max(0, Number(mangaCount) || 0);
  const ladder = scope === "film" ? FILM_RANK_LADDER : RANK_LADDER;
  for (const tier of ladder) {
    if (total >= tier.minTotal) return tier;
  }
  return ladder[ladder.length - 1];
}

export function decomposeWatchMinutes(totalMinutes) {
  const mins = Math.max(0, Math.floor(Number(totalMinutes) || 0));
  const totalHours = Math.floor(mins / 60);
  const hoursPerMonth = 24 * 30;
  const months = Math.floor(totalHours / hoursPerMonth);
  const remAfterMonths = totalHours % hoursPerMonth;
  const days = Math.floor(remAfterMonths / 24);
  const hours = remAfterMonths % 24;
  return { months, days, hours, totalHours };
}

export function parseMangaReadsValue(rawValue) {
  const chapterKeys = new Set();
  const workIds = new Set();
  if (!rawValue) return { chapterKeys, workIds, chaptersRead: 0, worksCount: 0 };
  try {
    const parsed = typeof rawValue === "string" ? JSON.parse(rawValue) : rawValue;
    const chaptersObj = parsed && typeof parsed === "object" && parsed.chapters && typeof parsed.chapters === "object"
      ? parsed.chapters
      : null;
    if (chaptersObj) {
      for (const compKey of Object.keys(chaptersObj)) {
        const clean = String(compKey || "").trim();
        if (!clean) continue;
        chapterKeys.add(clean);
        const sep = clean.indexOf("::");
        const mangaId = (sep >= 0 ? clean.slice(0, sep) : clean).trim();
        if (mangaId) workIds.add(mangaId);
      }
    }
  } catch {}
  return {
    chapterKeys,
    workIds,
    chaptersRead: chapterKeys.size,
    worksCount: workIds.size,
  };
}

export function computeServerProfileStats({
  historyRows = [],
  favoritesRows = [],
  mangaReadsValue = null,
  scope = "anime",
} = {}) {
  const isFilmScope = scope === "film";
  const seenEpisodes = new Set();
  const uniqueAnimeMap = new Map();
  const movieIdSet = new Set();
  const animationIdSet = new Set();
  const seriesIdSet = new Set();
  let episodesWatched = 0;
  let totalMinutes = 0;

  for (const row of Array.isArray(historyRows) ? historyRows : []) {
    if (!row || typeof row !== "object") continue;
    const animeId = String(row.anime_id ?? "").trim();
    if (!animeId) continue;
    const ep = Number(row.episode_number) || 1;
    const season = Number(row.season_number) || 1;
    const { cleanCover, meta } = extractPackedMeta(row.anime_cover);
    const resolvedType = cleanStr(meta.animeType || row.anime_type || "anime", 40).toLowerCase() || "anime";
    if (resolvedType === "manga" || resolvedType.startsWith("manga:")) continue;

    const totalEps = Number.isFinite(Number(meta.totalEps)) ? Number(meta.totalEps) : null;
    const durSec = Number(row.duration_seconds ?? row.duration ?? 0);
    const posSec = Number(row.position_seconds ?? row.progress_seconds ?? row.position ?? 0);

    const isMovie =
      resolvedType === "film" ||
      resolvedType === "movie" ||
      /^(film|animation):movie(%3a|:)/.test(resolvedType) ||
      (resolvedType.startsWith("stardima:") && totalEps === 1) ||
      (totalEps === 1 && durSec >= 2700);
    if (isMovie) {
      movieIdSet.add(animeId);
    } else {
      seriesIdSet.add(animeId);
    }
    if (resolvedType.startsWith("animation:")) {
      animationIdSet.add(animeId);
    }

    const epKey = `${animeId}:${season}:${ep}`;
    if (!seenEpisodes.has(epKey)) {
      seenEpisodes.add(epKey);
      episodesWatched += 1;
      if (posSec >= 120) {
        const clampedSec = durSec > 0 ? Math.min(posSec, durSec) : posSec;
        totalMinutes += Math.min(240, Math.round(clampedSec / 60));
      } else if (durSec >= 180) {
        totalMinutes += Math.min(240, Math.round(durSec / 60));
      } else {
        totalMinutes += isMovie ? 90 : 24;
      }
    }

    const existing = uniqueAnimeMap.get(animeId);
    const watchedAt = row.watched_at || row.updated_at || null;
    if (!existing) {
      uniqueAnimeMap.set(animeId, {
        id: animeId,
        title: cleanStr(meta.english || row.anime_title || (isFilmScope ? "عمل سينمائي" : "عمل أنمي"), 140) || (isFilmScope ? "عمل سينمائي" : "عمل أنمي"),
        titleAr: cleanStr(meta.titleAr || row.title_ar || "", 140) || undefined,
        cover: cleanUrl(cleanCover),
        mediaType: resolvedType.startsWith("animation:")
          ? "animation"
          : resolvedType.startsWith("film:")
            ? (isMovie ? "movie" : "series")
            : resolvedType.startsWith("stardima:")
              ? (isMovie ? "movie" : "drama")
              : resolvedType.includes("dub") ? "dubbed" : "anime",
        lastEpisode: ep,
        totalEps,
        watchedAt,
      });
    } else if (ep > existing.lastEpisode) {
      existing.lastEpisode = ep;
    }
  }

  const mangaReads = parseMangaReadsValue(mangaReadsValue);
  const mangaWorksSet = new Set(mangaReads.workIds);

  const favorites = [];
  let completedCount = 0;
  const seenFavs = new Set();
  for (const row of Array.isArray(favoritesRows) ? favoritesRows : []) {
    if (!row || typeof row !== "object") continue;
    const rawId = String(row.anime_id ?? "").trim();
    if (!rawId || seenFavs.has(rawId)) continue;
    seenFavs.add(rawId);

    const { cleanCover, meta } = extractPackedMeta(row.anime_cover);
    const rawType = String(meta.animeType || row.anime_type || "anime").toLowerCase();
    const isManga = rawType.startsWith("manga") || rawType.includes("manhwa");
    const mangaSlug = isManga && rawType.includes(":") ? rawType.slice(rawType.indexOf(":") + 1) : "";
    if (isManga) {
      mangaWorksSet.add(String(mangaSlug || rawId).trim());
    }
    const watchStatus = cleanStr(meta.watchStatus || row.watch_status || "", 32);
    if (watchStatus === "completed") completedCount += 1;

    if (favorites.length < MAX_PUBLIC_FAVORITES) {
      favorites.push({
        id: mangaSlug || rawId,
        numericId: rawId,
        title: cleanStr(meta.english || row.anime_title || "عمل مفضل", 140) || "عمل مفضل",
        titleAr: cleanStr(meta.titleAr || row.title_ar || "", 140) || undefined,
        cover: cleanUrl(cleanCover),
        mediaType: isManga
          ? "manga"
          : rawType.startsWith("animation:")
            ? "animation"
            : rawType.startsWith("film:")
              ? (/^(film|animation):movie(%3a|:)/.test(rawType) ? "movie" : "series")
              : rawType.includes("dub") ? "dubbed" : "anime",
        score: Number.isFinite(Number(meta.score ?? row.score)) ? Number(meta.score ?? row.score) : null,
        watchStatus: watchStatus || undefined,
        year: Number.isFinite(Number(meta.year ?? meta.seasonYear ?? row.year)) && Number(meta.year ?? meta.seasonYear ?? row.year) > 1950
          ? Number(meta.year ?? meta.seasonYear ?? row.year)
          : null,
      });
    }
  }

  const watched = Array.from(uniqueAnimeMap.values()).slice(0, MAX_PUBLIC_WATCHED);
  const animeCount = uniqueAnimeMap.size;
  const mangaCount = mangaWorksSet.size;
  const mangaChaptersRead = mangaReads.chaptersRead;
  const watchTime = decomposeWatchMinutes(totalMinutes);

  return {
    stats: {
      animeCount,
      worksCount: animeCount,
      seriesCount: seriesIdSet.size,
      animationCount: animationIdSet.size,
      episodesWatched,
      moviesWatched: movieIdSet.size,
      favoritesCount: seenFavs.size,
      mangaCount,
      mangaChaptersRead,
      completedCount,
      watchTime,
    },
    favorites,
    watched,
  };
}

export function buildPublicProfilePayload({ user, prefs, favoritesRows = [], historyRows = [], mangaReadsValue = null, commentsCount = 0, scope = "anime" }) {
  const safePrefs = sanitizePublicPrefs(prefs);
  const displayName =
    cleanStr(user?.display_name || user?.displayName || user?.username || "مستخدم نوفا", 80) || "مستخدم نوفا";
  const username = cleanStr(user?.username || "", 60) || null;
  const avatarUrl = cleanUrl(user?.profile_image_custom || user?.avatar_url || user?.avatarUrl || "") || null;
  const id = cleanStr(String(user?.id ?? ""), 80);

  if (!safePrefs.isPublic) {
    return {
      id,
      displayName,
      username,
      avatarUrl,
      bannerPreset: safePrefs.bannerPreset,
      bannerUrl: safePrefs.bannerUrl || null,
      joinedAt: user?.created_at || null,
      isPublic: false,
      showFavorites: false,
      showWatched: false,
      showComments: false,
      commentsCount: 0,
    };
  }

  const computed = computeServerProfileStats({
    historyRows,
    favoritesRows,
    mangaReadsValue,
    scope,
  });
  const rankBadge = computePublicRankBadge(
    scope === "film" ? computed.stats.worksCount : computed.stats.animeCount,
    scope === "film" ? 0 : computed.stats.mangaCount,
    scope,
  );

  return {
    id,
    displayName,
    username,
    avatarUrl,
    isPublic: true,
    bio: safePrefs.bio,
    country: safePrefs.country,
    birthDate: safePrefs.showBirthDate ? safePrefs.birthDate : "",
    showBirthDate: safePrefs.showBirthDate,
    showFavorites: safePrefs.showFavorites,
    showWatched: safePrefs.showWatched,
    showComments: safePrefs.showComments,
    joinedAt: user?.created_at || null,
    commentsCount: safePrefs.showComments ? Math.max(0, Number(commentsCount) || 0) : 0,
    bannerPreset: safePrefs.bannerPreset,
    bannerUrl: safePrefs.bannerUrl || null,
    rankBadge,
    stats: computed.stats,
    top5Works: safePrefs.top5Works,
    top5Characters: safePrefs.top5Characters,
    favorites: safePrefs.showFavorites ? computed.favorites : [],
    watched: safePrefs.showWatched ? computed.watched : [],
  };
}

export function computeSharedFavorites(targetFavorites = [], viewerFavoritesRows = []) {
  if (!Array.isArray(targetFavorites) || !targetFavorites.length) return { sharedCount: 0, sharedFavorites: [] };
  if (!Array.isArray(viewerFavoritesRows) || !viewerFavoritesRows.length) return { sharedCount: 0, sharedFavorites: [] };
  const viewerIds = new Set();
  for (const row of viewerFavoritesRows) {
    const rawId = String(row?.anime_id ?? row?.id ?? "").trim();
    if (rawId) viewerIds.add(rawId);
  }
  const shared = [];
  const seen = new Set();
  for (const item of targetFavorites) {
    const k1 = String(item?.numericId ?? "").trim();
    const k2 = String(item?.id ?? "").trim();
    const matched = (k1 && viewerIds.has(k1)) || (k2 && viewerIds.has(k2));
    if (!matched) continue;
    const dedupe = k2 || k1;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    shared.push(item);
  }
  return { sharedCount: shared.length, sharedFavorites: shared.slice(0, 12) };
}
