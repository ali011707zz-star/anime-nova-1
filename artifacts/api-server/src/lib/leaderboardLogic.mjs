const NOVA_META_DELIMITER = "#__nova_meta__=";

export const LEADERBOARD_RANKS = [
  { id: "novice",     minEpisodes: 0,    title: "مبتدئ NOVA",     icon: "🌱", color: "#94A3B8" },
  { id: "active",     minEpisodes: 20,   title: "متابع نشط",      icon: "⚡", color: "#38BDF8" },
  { id: "otaku",      minEpisodes: 75,   title: "أوتاكو صاعد",    icon: "🔥", color: "#FB923C" },
  { id: "pro",        minEpisodes: 200,  title: "محترف المشاهدة", icon: "🚀", color: "#A855F7" },
  { id: "veteran",    minEpisodes: 500,  title: "مخضرم الأنمي",   icon: "⚔️", color: "#EC4899" },
  { id: "king",       minEpisodes: 1000, title: "ملك المشاهدة",   icon: "👑", color: "#F59E0B" },
  { id: "legend",     minEpisodes: 2500, title: "أسطورة NOVA",    icon: "💎", color: "#22D3EE" },
];

export const WEEKLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_UNIQUE_EPS_PER_HOUR = 80;

export function getRankForEpisodes(episodesCount) {
  const count = Math.max(0, Math.floor(Number(episodesCount) || 0));
  let current = LEADERBOARD_RANKS[0];
  let next = null;
  for (let i = 0; i < LEADERBOARD_RANKS.length; i++) {
    if (count >= LEADERBOARD_RANKS[i].minEpisodes) {
      current = LEADERBOARD_RANKS[i];
      next = LEADERBOARD_RANKS[i + 1] || null;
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
 * Anti-cheat watch validity check:
 * - If both position & duration are stored and duration > 60s, require >= 30% watched OR >= 180s watched.
 * - Legacy rows without duration metadata are trusted so longtime users keep their real watch history.
 */
export function isGenuineWatchRow(row) {
  if (!row || !row.user_id || row.anime_id == null || row.episode_number == null) return false;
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

/**
 * Computes deduplicated & anti-cheat-filtered all-time and weekly leaderboards.
 */
export function computeLeaderboard({
  historyRows = [],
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

  // Per-user deduped unique episode maps & hourly burst guard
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

    const epKey = `${row.anime_id}:${Number(row.season_number) || 1}:${Number(row.episode_number)}`;
    let allSet = allTimeByUser.get(uid);
    if (!allSet) {
      allSet = new Set();
      allTimeByUser.set(uid, allSet);
    }
    if (allSet.has(epKey)) continue;

    // Anti-cheat hourly burst limiter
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

  function buildRankedList(countsMap) {
    const scored = [];
    for (const [uid, epSet] of countsMap.entries()) {
      const episodesCount = epSet.size;
      if (episodesCount <= 0) continue;
      const u = userMap.get(uid);
      if (!u) continue;
      const displayName = (u.display_name || u.username || "مستخدم NOVA").trim();
      const avatarUrl = u.profile_image_custom || u.profile_image_url || u.avatar_url || null;
      const allTimeCount = allTimeByUser.get(uid)?.size || episodesCount;
      const rankInfo = getRankForEpisodes(allTimeCount);
      scored.push({
        userId: uid,
        displayName,
        username: u.username || null,
        avatarUrl,
        avatarColor: typeof u.avatar_color === "number" ? u.avatar_color : 0,
        episodesCount,
        allTimeEpisodes: allTimeCount,
        rankId: rankInfo.id,
        rankTitle: rankInfo.title,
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

  return {
    allTime: buildRankedList(allTimeByUser),
    weekly: buildRankedList(weeklyByUser),
  };
}

export function buildSelfRankPayload({ userId, userRecord, rankedBundle, allTimeBundle }) {
  if (!userId) return null;
  const uid = String(userId);
  const found = rankedBundle.fullRanked.find((e) => e.userId === uid);
  const allFound = allTimeBundle.fullRanked.find((e) => e.userId === uid);
  const totalEps = allFound ? allFound.episodesCount : 0;
  const periodEps = found ? found.episodesCount : 0;
  const rankInfo = getRankForEpisodes(totalEps);
  return {
    userId: uid,
    position: found ? found.position : null,
    totalParticipants: rankedBundle.fullRanked.length,
    episodesCount: periodEps,
    allTimeEpisodes: totalEps,
    displayName: (found?.displayName || userRecord?.display_name || userRecord?.username || "أنت").trim(),
    avatarUrl: found?.avatarUrl || userRecord?.profile_image_custom || userRecord?.profile_image_url || userRecord?.avatar_url || null,
    avatarColor: typeof userRecord?.avatar_color === "number" ? userRecord.avatar_color : 0,
    rankId: rankInfo.id,
    rankTitle: rankInfo.title,
    rankIcon: rankInfo.icon,
    rankColor: rankInfo.color,
    nextRank: rankInfo.nextRank,
    remainingToNext: rankInfo.remainingToNext,
    progress: rankInfo.progress,
  };
}
