/**
 * Pure logic for episodes that are already watchable with Arabic subtitles
 * before AniList's airing schedule admits them (e.g. a donghua whose source
 * platform releases one episode ahead of the AniList boundary).
 *
 * The schedule stays the floor, never the ceiling: callers probe the next
 * episodes sequentially and only extend the released total while each probed
 * episode is corroborated by real source signals. The first missing episode
 * stops the extension, so no phantom episode is ever listed.
 */

export const EPISODE_PROBE_MAX_AHEAD = 2;

/**
 * Episodes already aired according to AniList metadata alone.
 * NOT_YET_RELEASED means zero aired (the listed total is the planned count,
 * not a released count); RELEASING is bounded by nextAiringEpisode - 1.
 */
export function airedFromAniListMeta({ status, nextEpisode, listedEpisodes } = {}) {
  const st = String(status || "").trim().toUpperCase();
  const next = Number(nextEpisode) || 0;
  const listed = Number(listedEpisodes) || 0;
  if (st === "NOT_YET_RELEASED" || st === "CANCELLED") return 0;
  if (st === "RELEASING") {
    if (next > 0) return Math.max(0, next - 1);
    return listed > 0 ? listed : 0;
  }
  return listed > 0 ? listed : 0;
}

/**
 * Whether probing beyond the schedule makes sense for this entry.
 * Only a releasing (or not-yet-released per AniList) series can be ahead of
 * its schedule; a finished series already lists every episode.
 */
export function shouldProbeBeyondSchedule({ status, nextEpisode } = {}) {
  const st = String(status || "").trim().toUpperCase();
  if (st === "RELEASING") return Number(nextEpisode) > 0;
  if (st === "NOT_YET_RELEASED") return true;
  return false;
}

/**
 * The sequential episode numbers to probe after the known released total.
 * Bounded by maxAhead and by the planned episode count when AniList knows it.
 */
export function planProbeEpisodes({ baseReleased, listedEpisodes, maxAhead = EPISODE_PROBE_MAX_AHEAD } = {}) {
  const base = Math.max(0, Math.floor(Number(baseReleased) || 0));
  const listed = Math.floor(Number(listedEpisodes) || 0);
  const ahead = Math.max(0, Math.floor(Number(maxAhead) || 0));
  const cap = listed > 0 ? Math.min(base + ahead, listed) : base + ahead;
  const plan = [];
  for (let ep = base + 1; ep <= cap; ep += 1) plan.push(ep);
  return plan;
}

/**
 * A probed episode counts as really released only with corroboration:
 * an Arabic subtitle track for that exact episode, or availability rows
 * from at least two distinct source sites (one fuzzy provider match alone
 * is not enough to list an episode AniList still calls upcoming).
 */
export function evaluateProbeSignals({ arabicSubtitle, sourceSites } = {}) {
  if (arabicSubtitle) return true;
  const sites = new Set(
    (Array.isArray(sourceSites) ? sourceSites : [])
      .map((site) => String(site || "").trim().toLowerCase())
      .filter(Boolean),
  );
  return sites.size >= 2;
}

/**
 * Fold sequential probe results into the released total. Results must be in
 * episode order; extension stops at the first uncorroborated episode even if
 * a later one reported signals (no gaps, no phantom episodes).
 */
export function foldProbeResults(baseReleased, results) {
  let released = Math.max(0, Math.floor(Number(baseReleased) || 0));
  for (const result of Array.isArray(results) ? results : []) {
    const ep = Math.floor(Number(result?.episode) || 0);
    if (ep !== released + 1) break;
    if (!result?.confirmed) break;
    released = ep;
  }
  return released;
}
