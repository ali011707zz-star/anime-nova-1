// Pure logic for Public User Profiles & Top-5 Shelf preferences.
// Kept dependency-free so it can be unit-tested directly with node:test.

export const NOVA_META_DELIMITER = "#novameta=";
export const MAX_TOP5_ITEMS = 5;
export const MAX_PUBLIC_FAVORITES = 16;
export const MAX_PUBLIC_WATCHED = 16;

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
    const mediaType = ["anime", "manga", "manhwa", "dubbed"].includes(mediaTypeRaw)
      ? mediaTypeRaw
      : "anime";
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
  return {
    isPublic,
    top5Works: sanitizeTop5Works(obj.top5Works),
    top5Characters: sanitizeTop5Characters(obj.top5Characters),
    updatedAt: Date.now(),
  };
}

export function computePublicRankBadge(animeCount, mangaCount) {
  const total = Math.max(0, Number(animeCount) || 0) + Math.max(0, Number(mangaCount) || 0);
  for (const tier of RANK_LADDER) {
    if (total >= tier.minTotal) return tier;
  }
  return RANK_LADDER[RANK_LADDER.length - 1];
}

export function buildPublicProfilePayload({ user, prefs, favoritesRows = [], historyRows = [] }) {
  const safePrefs = sanitizePublicPrefs(prefs);
  const displayName =
    cleanStr(user?.display_name || user?.displayName || user?.username || "مستخدم نوفا", 80) || "مستخدم نوفا";
  const username = cleanStr(user?.username || "", 60) || null;
  const avatarUrl = cleanUrl(user?.profile_image_custom || user?.avatar_url || user?.avatarUrl || "") || null;
  const id = cleanStr(String(user?.id ?? ""), 80);

  // Strictly never include email, password hashes, OAuth IDs, or private tokens.
  if (!safePrefs.isPublic) {
    return {
      id,
      displayName,
      username,
      avatarUrl,
      isPublic: false,
    };
  }

  // Deduplicate watch history by (anime_id, season_number, episode_number)
  const seenEpisodes = new Set();
  const uniqueAnimeMap = new Map();
  let episodesWatched = 0;

  for (const row of Array.isArray(historyRows) ? historyRows : []) {
    if (!row || typeof row !== "object") continue;
    const animeId = String(row.anime_id ?? "").trim();
    if (!animeId) continue;
    const ep = Number(row.episode_number) || 1;
    const season = Number(row.season_number) || 1;
    const epKey = `${animeId}:${season}:${ep}`;
    if (!seenEpisodes.has(epKey)) {
      seenEpisodes.add(epKey);
      episodesWatched += 1;
    }

    const { cleanCover, meta } = extractPackedMeta(row.anime_cover);
    const resolvedType = cleanStr(meta.animeType || row.anime_type || "anime", 40) || "anime";
    const existing = uniqueAnimeMap.get(animeId);
    const watchedAt = row.watched_at || row.updated_at || null;
    if (!existing) {
      uniqueAnimeMap.set(animeId, {
        id: animeId,
        title: cleanStr(meta.english || row.anime_title || "عمل أنمي", 140) || "عمل أنمي",
        titleAr: cleanStr(meta.titleAr || row.title_ar || "", 140) || undefined,
        cover: cleanUrl(cleanCover),
        mediaType: resolvedType.startsWith("manga") ? "manga" : resolvedType.includes("dub") ? "dubbed" : "anime",
        lastEpisode: ep,
        totalEps: Number.isFinite(Number(meta.totalEps)) ? Number(meta.totalEps) : null,
        watchedAt,
      });
    } else if (ep > existing.lastEpisode) {
      existing.lastEpisode = ep;
    }
  }

  // Unpack favorites cleanly
  const favorites = [];
  let mangaCount = 0;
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
    if (isManga) mangaCount += 1;

    const watchStatus = cleanStr(meta.watchStatus || row.watch_status || "", 32);
    if (watchStatus === "completed") completedCount += 1;

    // If anime_type has packed manga slug like "manga:solo-leveling", extract slug
    const mangaSlug = isManga && rawType.includes(":") ? rawType.slice(rawType.indexOf(":") + 1) : "";

    if (favorites.length < MAX_PUBLIC_FAVORITES) {
      favorites.push({
        id: mangaSlug || rawId,
        numericId: rawId,
        title: cleanStr(meta.english || row.anime_title || "عمل مفضل", 140) || "عمل مفضل",
        titleAr: cleanStr(meta.titleAr || row.title_ar || "", 140) || undefined,
        cover: cleanUrl(cleanCover),
        mediaType: isManga ? "manga" : rawType.includes("dub") ? "dubbed" : "anime",
        score: Number.isFinite(Number(meta.score ?? row.score)) ? Number(meta.score ?? row.score) : null,
        watchStatus: watchStatus || undefined,
      });
    }
  }

  const watched = Array.from(uniqueAnimeMap.values()).slice(0, MAX_PUBLIC_WATCHED);
  const animeCount = uniqueAnimeMap.size;
  const rankBadge = computePublicRankBadge(animeCount, mangaCount);

  return {
    id,
    displayName,
    username,
    avatarUrl,
    isPublic: true,
    rankBadge,
    stats: {
      animeCount,
      episodesWatched,
      favoritesCount: seenFavs.size,
      mangaCount,
      completedCount,
    },
    top5Works: safePrefs.top5Works,
    top5Characters: safePrefs.top5Characters,
    favorites,
    watched,
  };
}
