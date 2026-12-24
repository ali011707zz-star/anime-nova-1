/**
 * Pure logic for how many episodes the episode list may show.
 *
 * AniList's airing schedule is a floor, not a ceiling: some series (notably
 * donghua released ahead on their source platform) already have the next
 * episode watchable with Arabic subtitles while AniList still calls it
 * upcoming. The server probes those episodes against real sources and
 * reports the corroborated count as releasedTotal; the list must honour it
 * instead of hiding the episode behind the schedule. The planned total of
 * a not-yet-released series is never a released count.
 */

export function catalogTotalFromEpisodeTitles(status, payload) {
  const st = String(status || "").trim().toUpperCase();
  if (st === "RELEASING" || st === "NOT_YET_RELEASED") {
    return Math.max(
      Number(payload?.releasedTotal || 0),
      Number(payload?.latestEpisode || 0),
      Number(payload?.anilistAiredEpisode || 0),
    );
  }
  return Number(payload?.total || 0);
}

/**
 * Bounded retry policy for episode-titles page 1.
 *
 * A transient empty/short first page used to be marked fetched, so the list
 * stayed short (or empty) for the whole screen session with no recovery.
 * Page 1 may retry at most twice (after 1.5s, then 4s) when the payload is
 * missing/empty or its catalog total is still below the schedule floor.
 * Later pages are never retried here: an empty later page just means the
 * end of the catalog.
 */
export const EPISODE_PAGE_RETRY_DELAYS_MS = [1500, 4000];

export function episodePageRetryDelayMs(attempt) {
  const index = Number(attempt);
  if (!Number.isInteger(index) || index < 0) return null;
  return index < EPISODE_PAGE_RETRY_DELAYS_MS.length
    ? EPISODE_PAGE_RETRY_DELAYS_MS[index]
    : null;
}

/** Episodes the schedule alone guarantees, before any catalog probe. */
export function episodeCatalogFloorTotal({
  status,
  nextAiringEpisode,
  listedEpisodes,
} = {}) {
  return releasedEpisodeTotal({
    status,
    nextAiringEpisode,
    episodeCatalogTotal: 0,
    listedEpisodes,
  });
}

export function isEpisodePageResultAcceptable({
  page,
  payload,
  status,
  floorTotal,
} = {}) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.episodes)) {
    return false;
  }
  if (Number(page) !== 1) return true;
  if (payload.episodes.length === 0) return false;
  const floor = Math.max(0, Number(floorTotal) || 0);
  if (floor <= 0) return true;
  return catalogTotalFromEpisodeTitles(status, payload) >= floor;
}

/**
 * Delay before the next retry, or null when the result is acceptable, the
 * page is not page 1, or the bounded attempts are exhausted. `attempt` is
 * the 0-based index of the attempt that just finished.
 */
export function episodePageRetryDelayForResult({
  page,
  attempt,
  payload,
  status,
  floorTotal,
} = {}) {
  if (Number(page) !== 1) return null;
  if (isEpisodePageResultAcceptable({ page, payload, status, floorTotal })) {
    return null;
  }
  return episodePageRetryDelayMs(attempt);
}

export function releasedEpisodeTotal({
  status,
  nextAiringEpisode,
  episodeCatalogTotal,
  listedEpisodes,
} = {}) {
  const st = String(status || "").trim().toUpperCase();
  const catalog = Math.max(0, Number(episodeCatalogTotal) || 0);
  const next = Number(nextAiringEpisode) || 0;
  const airedBySchedule = next > 0 ? Math.max(0, next - 1) : 0;
  if (st === "NOT_YET_RELEASED") {
    // Only server-corroborated episodes may show before the AniList date.
    return catalog;
  }
  if (st === "RELEASING") {
    return Math.max(catalog, airedBySchedule);
  }
  return Math.max(0, Number(listedEpisodes) || 0, catalog);
}
