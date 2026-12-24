/**
 * Pure reliability logic for /anime/episode-titles payloads.
 *
 * The first request for a just-aired episode can momentarily come back
 * short (AniList schedule lag, ani.zip/Jikan not yet listing the episode,
 * a probe that has not corroborated it yet). Caching that short payload for
 * the full TTL makes the episode screen show e.g. 2 episodes instead of 3
 * for ten minutes, and a later refresh must never move the counts backwards
 * either. So:
 *   - incomplete/empty payloads get a short TTL (or none), never the full one;
 *   - a fresh payload is monotonically merged with the previous (possibly
 *     expired) cache entry: releasedTotal / total / latestEpisode /
 *     anilistAiredEpisode only ever move up, and episode rows are unioned.
 * The merge window is bounded by the age of the last complete payload the
 * caller reports, so a genuinely corrected count is not pinned forever.
 */

export const EPISODE_TITLES_FULL_TTL_MS = 10 * 60_000;
export const EPISODE_TITLES_SHORT_TTL_MS = 45_000;
export const EPISODE_TITLES_ONGOING_TTL_MS = 90_000;
/** How long an expired entry may still floor a fresh payload's counts. */
export const EPISODE_TITLES_MERGE_WINDOW_MS = 6 * 60 * 60_000;

function count(value) {
  const n = Math.floor(Number(value) || 0);
  return n > 0 ? n : 0;
}

function episodeNumber(row) {
  return count(row?.episode || row?.mal_id || row?.episode_id);
}

export function isEmptyEpisodeTitlesPayload(payload) {
  if (!payload || typeof payload !== "object") return true;
  const episodes = Array.isArray(payload.episodes) ? payload.episodes : [];
  return episodes.length === 0
    && count(payload.total) === 0
    && count(payload.releasedTotal) === 0;
}

/**
 * A payload is incomplete when it contradicts itself or is still growing:
 * no rows despite a known total, a released count behind the AniList/latest
 * signals, or a released episode missing from this page's rows.
 */
export function isIncompleteEpisodeTitlesPayload(payload, page = 1) {
  if (isEmptyEpisodeTitlesPayload(payload)) return true;
  const episodes = Array.isArray(payload.episodes) ? payload.episodes : [];
  const total = count(payload.total);
  const released = count(payload.releasedTotal);
  if (episodes.length === 0 && total > 0) return true;
  if (released < count(payload.anilistAiredEpisode)) return true;
  if (released < count(payload.latestEpisode)) return true;
  const pageNum = Math.max(1, Math.floor(Number(page) || 1));
  const expectedMaxOnPage = Math.min(released, pageNum * 100);
  const pageStart = (pageNum - 1) * 100 + 1;
  if (expectedMaxOnPage >= pageStart && episodes.length > 0) {
    const maxOnPage = episodes.reduce((max, row) => Math.max(max, episodeNumber(row)), 0);
    if (maxOnPage < expectedMaxOnPage) return true;
  }
  return false;
}

/**
 * Cache lifetime for a payload. Empty payloads are never cached; incomplete
 * ones only briefly so the next open re-checks upstream; a still-airing show
 * (released behind the planned/listed total) refreshes sooner than a
 * finished one, whose full TTL keeps upstream load unchanged.
 */
export function episodeTitlesCacheTtlMs(payload, page = 1) {
  if (isEmptyEpisodeTitlesPayload(payload)) return 0;
  if (isIncompleteEpisodeTitlesPayload(payload, page)) {
    return EPISODE_TITLES_SHORT_TTL_MS;
  }
  if (count(payload.releasedTotal) < count(payload.total)) {
    return EPISODE_TITLES_ONGOING_TTL_MS;
  }
  return EPISODE_TITLES_FULL_TTL_MS;
}

/**
 * Merge a fresh payload over the previous cache entry without ever moving
 * counts backwards. Fresh rows win per episode (fresher titles/badges);
 * rows only the previous entry had are kept. An empty/failed fresh payload
 * falls back to the previous entry whole. `previousAgeMs` is the age of the
 * last complete payload behind `previous`; beyond the merge window the
 * previous entry is ignored so corrected counts can settle.
 */
export function mergeEpisodeTitlesPayload(previous, next, options = {}) {
  const page = Math.max(1, Math.floor(Number(options.page ?? next?.page ?? previous?.page) || 1));
  const previousAgeMs = Number(options.previousAgeMs);
  const usablePrevious = previous
    && !isEmptyEpisodeTitlesPayload(previous)
    && (!Number.isFinite(previousAgeMs) || previousAgeMs <= EPISODE_TITLES_MERGE_WINDOW_MS)
    ? previous
    : null;

  if (isEmptyEpisodeTitlesPayload(next)) {
    return usablePrevious
      ? { ...usablePrevious, episodes: [...(usablePrevious.episodes || [])], page }
      : (next || null);
  }
  if (!usablePrevious) return { ...next, page };

  const releasedTotal = Math.max(
    count(next.releasedTotal),
    count(usablePrevious.releasedTotal),
    count(next.latestEpisode),
    count(usablePrevious.latestEpisode),
    count(next.anilistAiredEpisode),
    count(usablePrevious.anilistAiredEpisode),
  );
  const latestEpisode = Math.max(count(next.latestEpisode), count(usablePrevious.latestEpisode));
  const anilistAiredEpisode = Math.max(
    count(next.anilistAiredEpisode),
    count(usablePrevious.anilistAiredEpisode),
  );
  const total = Math.max(count(next.total), count(usablePrevious.total), releasedTotal);

  const pageStart = (page - 1) * 100 + 1;
  const pageEnd = page * 100;
  const rowsByEpisode = new Map();
  for (const row of usablePrevious.episodes || []) {
    const ep = episodeNumber(row);
    if (ep >= pageStart && ep <= pageEnd) rowsByEpisode.set(ep, row);
  }
  for (const row of next.episodes || []) {
    const ep = episodeNumber(row);
    if (ep >= pageStart && ep <= pageEnd) rowsByEpisode.set(ep, row);
    else if (!ep) rowsByEpisode.set(`row-${rowsByEpisode.size}`, row);
  }
  const episodes = [...rowsByEpisode.values()].sort(
    (a, b) => episodeNumber(a) - episodeNumber(b),
  );

  return {
    ...next,
    episodes,
    total,
    releasedTotal,
    latestEpisode,
    anilistAiredEpisode,
    page,
  };
}
