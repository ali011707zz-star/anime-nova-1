// filmSeasonLogic.mjs — strict season identity for Nova Film external
// providers. A requested season must never silently fall back to another
// season: wrong-season servers are worse than zero servers.

/**
 * Some Arabic program sources number a season by franchise/upload order
 * instead of the work's real season. Laroza labels the 2026 Arabic
 * "The Voice Kids" run as "The Voice Kids 7" (12 episodes), while TMDB,
 * ArabSeed and Akwam all identify that same run as season 4. Normalize
 * only this proven alias; every other source season is left untouched.
 */
export function normalizeSourceSeason(title, sourceSeason) {
  const season = Number(sourceSeason) || 1;
  const t = String(title || "").toLowerCase();
  const isVoiceKids = /the\s+voice\s+kids|ذا\s+فويس\s+كيدز/.test(t);
  if (isVoiceKids && season === 7) return 4;
  return season;
}

export function isExactSeasonEpisode(episode, season, ep) {
  return Number(episode?.seasonNumber) === Number(season)
    && Number(episode?.episodeNumber) === Number(ep);
}

export function findExactSeasonEpisode(episodes, season, ep) {
  return (episodes || []).find((episode) => isExactSeasonEpisode(episode, season, ep));
}

/**
 * Episodes for one season only. When targetSeason is omitted (detail
 * pages), return the first available season; when it is explicit and
 * absent, return [] instead of relabelling another season.
 */
export function pickStrictSeasonEpisodes(episodes, targetSeason) {
  const all = [...(episodes || [])].sort(
    (a, b) => Number(a.seasonNumber) - Number(b.seasonNumber)
      || Number(a.episodeNumber) - Number(b.episodeNumber),
  );
  if (all.length === 0) return [];
  const wanted = targetSeason === undefined || targetSeason === null
    ? Number(all[0].seasonNumber)
    : Number(targetSeason);
  return all.filter((episode) => Number(episode.seasonNumber) === wanted);
}

export function onlyExactSeasonEpisodes(episodes, season) {
  return (episodes || []).filter(
    (episode) => Number(episode?.seasonNumber) === Number(season),
  );
}
