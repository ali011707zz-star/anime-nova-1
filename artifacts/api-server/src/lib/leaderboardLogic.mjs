const NOVA_META_DELIMITER = "#__nova_meta__=";

export const LEADERBOARD_RANKS = [
  { id: "novice",  minEpisodes: 0,    title: "مبتدئ NOVA",     shortTitle: "مبتدئ",       icon: "🌱", color: "#94A3B8" },
  { id: "active",  minEpisodes: 20,   title: "متابع نشط",      shortTitle: "متابع نشط",   icon: "⚡", color: "#38BDF8" },
  { id: "otaku",   minEpisodes: 75,   title: "أوتاكو صاعد",    shortTitle: "أوتاكو صاعد", icon: "🔥", color: "#FB923C" },
  { id: "pro",     minEpisodes: 200,  title: "محترف المشاهدة", shortTitle: "محترف",       icon: "🚀", color: "#A855F7" },
  { id: "veteran", minEpisodes: 500,  title: "مخضرم الأنمي",   shortTitle: "مخضرم",       icon: "⚔️", color: "#EC4899" },
  { id: "king",    minEpisodes: 1000, title: "ملك المشاهدة",   shortTitle: "ملك المشاهدة", icon: "👑", color: "#F59E0B" },
  { id: "legend",  minEpisodes: 2500, title: "أسطورة NOVA",    shortTitle: "أسطورة",      icon: "💎", color: "#22D3EE" },
];

export const FILM_LEADERBOARD_RANKS = [
  { id: "f_novice",  minEpisodes: 0,    title: "مبتدئ NOVA FILM", shortTitle: "مبتدئ",       icon: "🌱", color: "#94A3B8" },
  { id: "f_active",  minEpisodes: 20,   title: "متابع نشط",       shortTitle: "متابع نشط",   icon: "⚡", color: "#38BDF8" },
  { id: "f_cinephile", minEpisodes: 75, title: "عاشق سينما",      shortTitle: "عاشق سينما",  icon: "🎬", color: "#FB923C" },
  { id: "f_pro",     minEpisodes: 200,  title: "محترف المشاهدة",  shortTitle: "محترف",       icon: "🚀", color: "#A855F7" },
  { id: "f_veteran", minEpisodes: 500,  title: "مخضرم الشاشة",    shortTitle: "مخضرم",       icon: "🍿", color: "#EC4899" },
  { id: "f_king",    minEpisodes: 1000, title: "ملك المشاهدة",    shortTitle: "ملك المشاهدة", icon: "👑", color: "#F59E0B" },
  { id: "f_legend",  minEpisodes: 2500, title: "أسطورة NOVA FILM", shortTitle: "أسطورة",     icon: "💎", color: "#22D3EE" },
];

export const MANGA_LEADERBOARD_RANKS = [
  { id: "m_novice",  minEpisodes: 0,    title: "قارئ جديد",      shortTitle: "قارئ جديد",   icon: "🌱", color: "#94A3B8" },
  { id: "m_active",  minEpisodes: 15,   title: "قارئ نشط",       shortTitle: "قارئ نشط",    icon: "📖", color: "#38BDF8" },
  { id: "m_fan",     minEpisodes: 60,   title: "متابع مانجا",    shortTitle: "متابع مانجا", icon: "⚡", color: "#FB923C" },
  { id: "m_manhwa",  minEpisodes: 150,  title: "عاشق المانهوا",  shortTitle: "عاشق مانهوا", icon: "🔥", color: "#A855F7" },
  { id: "m_expert",  minEpisodes: 400,  title: "خبير الفصول",    shortTitle: "خبير فصول",   icon: "⚔️", color: "#EC4899" },
  { id: "m_king",    minEpisodes: 1000, title: "ملك المانجا",    shortTitle: "ملك المانجا", icon: "👑", color: "#F59E0B" },
  { id: "m_legend",  minEpisodes: 2500, title: "أسطورة القراءة", shortTitle: "أسطورة",      icon: "💎", color: "#22D3EE" },
];

export const WEEKLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_UNIQUE_EPS_PER_HOUR = 80;
export const MAX_UNIQUE_CHAPTERS_PER_HOUR = 150;

export function getRankForCount(countRaw, ranksList = LEADERBOARD_RANKS) {
  const count = Math.max(0, Math.floor(Number(countRaw) || 0));
  let current = ranksList[0];
  let next = null;
  for (let i = 0; i < ranksList.length; i++) {
    if (count >= ranksList[i].minEpisodes) {
      current = ranksList[i];
      next = ranksList[i + 1] || null;
    } else {
      break;
    }
  }
  const remainingToNext = next ? Math.max(0, next.minEpisodes - count) : 0;
  const span = next ? Math.max(1, next.minEpisodes - current.minEpisodes) : 1;
  const progress = next ? Math.min(1, Math.max(0, (count - current.minEpisodes) / span)) : 1;
  return {
    ...current,
    nextRank: next,
    remainingToNext,
    progress,
  };
}

export function getRankForEpisodes(episodesCount) {
  return getRankForCount(episodesCount, LEADERBOARD_RANKS);
}

export function getRankForChapters(chaptersCount) {
  return getRankForCount(chaptersCount, MANGA_LEADERBOARD_RANKS);
}

export function extractPackedProgress(animeCover) {
  if (typeof animeCover !== "string" || !animeCover.includes(NOVA_META_DELIMITER)) {
    return null;
  }
  const idx = animeCover.indexOf(NOVA_META_DELIMITER);
  const raw = animeCover.slice(idx + NOVA_META_DELIMITER.length);
  try {
    const parsed = JSON.parse(decodeURIComponent(raw));
    if (parsed && typeof parsed === "object") {
      return {
        position: typeof parsed.position === "number" ? parsed.position : null,
        duration: typeof parsed.duration === "number" ? parsed.duration : null,
      };
    }
  } catch {}
  return null;
}

/**
 * Anti-cheat watch validity check across ALL video sections
 * (anime, dubbed, dubbed-anime, aw-dubbed, stardima, animation):
 * - Excludes any manga-only rows if present.
 * - If both position & duration are stored and duration > 60s, require >= 30% watched OR >= 180s watched.
 * - Legacy rows without duration metadata are trusted so longtime users keep their real watch history.
 */
export function isGenuineWatchRow(row) {
  if (!row || !row.user_id || row.anime_id == null || row.episode_number == null) return false;
  const rawType = String(row.anime_type || "").toLowerCase();
  if (rawType === "manga" || rawType.startsWith("manga:")) return false;
  const ep = Number(row.episode_number);
  if (!Number.isFinite(ep) || ep < 1) return false;
  const meta = extractPackedProgress(row.anime_cover);
  if (meta && meta.duration != null && meta.duration > 60 && meta.position != null) {
    const ratio = meta.position / meta.duration;
    if (ratio < 0.30 && meta.position < 180) {
      return false;
    }
  }
  return true;
}

function buildRankedBundle({ countsMap, allTimeByUser, userMap, ranksList, limit }) {
  const scored = [];
  for (const [uid, itemSet] of countsMap.entries()) {
    const count = itemSet.size;
    if (count <= 0) continue;
    const u = userMap.get(uid);
    if (!u) continue;
    const displayName = (u.display_name || u.username || "مستخدم NOVA").trim();
    const avatarUrl = u.profile_image_custom || u.profile_image_url || u.avatar_url || null;
    const allTimeCount = allTimeByUser.get(uid)?.size || count;
    const rankInfo = getRankForCount(allTimeCount, ranksList);
    scored.push({
      userId: uid,
      displayName,
      username: u.username || null,
      avatarUrl,
      avatarColor: typeof u.avatar_color === "number" ? u.avatar_color : 0,
      episodesCount: count,
      allTimeEpisodes: allTimeCount,
      rankId: rankInfo.id,
      rankTitle: rankInfo.title,
      rankShortTitle: rankInfo.shortTitle || rankInfo.title,
      rankIcon: rankInfo.icon,
      rankColor: rankInfo.color,
    });
  }
  scored.sort((a, b) => {
    if (b.episodesCount !== a.episodesCount) return b.episodesCount - a.episodesCount;
    if (b.allTimeEpisodes !== a.allTimeEpisodes) return b.allTimeEpisodes - a.allTimeEpisodes;
    return a.displayName.localeCompare(b.displayName);
  });
  const ranked = scored.map((item, idx) => ({
    position: idx + 1,
    ...item,
  }));
  return {
    entries: ranked.slice(0, Math.max(1, limit)),
    fullRanked: ranked,
  };
}

/**
 * Computes deduplicated & anti-cheat-filtered all-time and weekly WATCH leaderboards
 * combining ALL video sections (anime, dubbed anime, cartoons 1 & 2, animation, spacetoon/stardima).
 */
export function computeLeaderboard({
  historyRows = [],
  users = [],
  hiddenUserIds = new Set(),
  nowMs = Date.now(),
  limit = 50,
  ranksList = LEADERBOARD_RANKS,
}) {
  const weekCutoff = nowMs - WEEKLY_WINDOW_MS;
  const userMap = new Map();
  for (const u of users) {
    if (!u || !u.id) continue;
    userMap.set(String(u.id), u);
  }

  /** @type {Map<string, Set<string>>} */
  const allTimeByUser = new Map();
  /** @type {Map<string, Set<string>>} */
  const weeklyByUser = new Map();
  /** @type {Map<string, Map<number, number>>} */
  const hourlyCounts = new Map();

  for (const row of historyRows) {
    if (!isGenuineWatchRow(row)) continue;
    const uid = String(row.user_id);
    if (!userMap.has(uid)) continue;
    if (hiddenUserIds.has(uid)) continue;

    // Include section prefix only if anime_id is small/shared; surrogate IDs are already unique per section,
    // and season_number differentiates multi-season shows cleanly across all sections.
    const epKey = `${row.anime_id}:${Number(row.season_number) || 1}:${Number(row.episode_number)}`;

    let allSet = allTimeByUser.get(uid);
    if (!allSet) {
      allSet = new Set();
      allTimeByUser.set(uid, allSet);
    }
    if (allSet.has(epKey)) continue;

    const ts = row.watched_at ? Date.parse(row.watched_at) : NaN;
    if (Number.isFinite(ts)) {
      const hourBucket = Math.floor(ts / 3_600_000);
      let userHours = hourlyCounts.get(uid);
      if (!userHours) {
        userHours = new Map();
        hourlyCounts.set(uid, userHours);
      }
      const prevHourCount = userHours.get(hourBucket) || 0;
      if (prevHourCount >= MAX_UNIQUE_EPS_PER_HOUR) {
        continue;
      }
      userHours.set(hourBucket, prevHourCount + 1);
    }

    allSet.add(epKey);

    if (Number.isFinite(ts) && ts >= weekCutoff) {
      let wSet = weeklyByUser.get(uid);
      if (!wSet) {
        wSet = new Set();
        weeklyByUser.set(uid, wSet);
      }
      wSet.add(epKey);
    }
  }

  return {
    allTime: buildRankedBundle({
      countsMap: allTimeByUser,
      allTimeByUser,
      userMap,
      ranksList,
      limit,
    }),
    weekly: buildRankedBundle({
      countsMap: weeklyByUser,
      allTimeByUser,
      userMap,
      ranksList,
      limit,
    }),
  };
}

/**
 * Computes deduplicated & anti-cheat-filtered all-time and weekly MANGA/MANHWA leaderboards
 * from app_config rows with key = "user_manga_reads:<userId>".
 */
export function computeMangaLeaderboard({
  mangaConfigRows = [],
  users = [],
  hiddenUserIds = new Set(),
  nowMs = Date.now(),
  limit = 50,
}) {
  const weekCutoff = nowMs - WEEKLY_WINDOW_MS;
  const userMap = new Map();
  for (const u of users) {
    if (!u || !u.id) continue;
    userMap.set(String(u.id), u);
  }

  /** @type {Map<string, Set<string>>} */
  const allTimeByUser = new Map();
  /** @type {Map<string, Set<string>>} */
  const weeklyByUser = new Map();

  for (const row of mangaConfigRows) {
    const key = String(row?.key || "");
    if (!key.startsWith("user_manga_reads:")) continue;
    const uid = key.slice("user_manga_reads:".length).trim();
    if (!uid || !userMap.has(uid) || hiddenUserIds.has(uid)) continue;

    let parsed = null;
    try {
      parsed = typeof row.value === "string" ? JSON.parse(row.value) : row.value;
    } catch {
      parsed = null;
    }
    const chaptersObj = parsed && typeof parsed === "object" && parsed.chapters && typeof parsed.chapters === "object"
      ? parsed.chapters
      : null;
    if (!chaptersObj) continue;

    const allSet = new Set();
    const wSet = new Set();
    const hourlyCounts = new Map();

    for (const [chKeyRaw, tsRaw] of Object.entries(chaptersObj)) {
      const chKey = String(chKeyRaw || "").trim();
      if (!chKey) continue;
      const ts = Number(tsRaw);
      if (Number.isFinite(ts) && ts > 0) {
        const hourBucket = Math.floor(ts / 3_600_000);
        const prev = hourlyCounts.get(hourBucket) || 0;
        if (prev >= MAX_UNIQUE_CHAPTERS_PER_HOUR) continue;
        hourlyCounts.set(hourBucket, prev + 1);
      }
      allSet.add(chKey);
      if (Number.isFinite(ts) && ts >= weekCutoff) {
        wSet.add(chKey);
      }
    }

    if (allSet.size > 0) allTimeByUser.set(uid, allSet);
    if (wSet.size > 0) weeklyByUser.set(uid, wSet);
  }

  return {
    allTime: buildRankedBundle({
      countsMap: allTimeByUser,
      allTimeByUser,
      userMap,
      ranksList: MANGA_LEADERBOARD_RANKS,
      limit,
    }),
    weekly: buildRankedBundle({
      countsMap: weeklyByUser,
      allTimeByUser,
      userMap,
      ranksList: MANGA_LEADERBOARD_RANKS,
      limit,
    }),
  };
}

export function buildSelfRankPayload({
  userId,
  userRecord,
  rankedBundle,
  allTimeBundle,
  ranksList = LEADERBOARD_RANKS,
}) {
  if (!userId) return null;
  const uid = String(userId);
  const found = rankedBundle.fullRanked.find((e) => e.userId === uid);
  const allFound = allTimeBundle.fullRanked.find((e) => e.userId === uid);
  const totalCount = allFound ? allFound.episodesCount : 0;
  const periodCount = found ? found.episodesCount : 0;
  const rankInfo = getRankForCount(totalCount, ranksList);
  return {
    userId: uid,
    position: found ? found.position : null,
    totalParticipants: rankedBundle.fullRanked.length,
    episodesCount: periodCount,
    allTimeEpisodes: totalCount,
    displayName: (found?.displayName || userRecord?.display_name || userRecord?.username || "أنت").trim(),
    avatarUrl: found?.avatarUrl || userRecord?.profile_image_custom || userRecord?.profile_image_url || userRecord?.avatar_url || null,
    avatarColor: typeof userRecord?.avatar_color === "number" ? userRecord.avatar_color : 0,
    rankId: rankInfo.id,
    rankTitle: rankInfo.title,
    rankShortTitle: rankInfo.shortTitle || rankInfo.title,
    rankIcon: rankInfo.icon,
    rankColor: rankInfo.color,
    nextRank: rankInfo.nextRank,
    remainingToNext: rankInfo.remainingToNext,
    progress: rankInfo.progress,
  };
}
