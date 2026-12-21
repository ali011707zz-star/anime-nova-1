/**
 * AniList media ids are small sequential integers (well under 1,000,000).
 * Some catalogs hand the client a synthetic hash id (e.g. 1827668886) that
 * is NOT an AniList id. Forwarding it to AniList-keyed providers
 * (Kawaii/MegaPlay/Reflix/...) makes them answer 502 "not found", which
 * used to trip a global provider cooldown for every user. Treat any
 * implausible id as unresolved: resolve by title instead, or skip the
 * AniList-keyed providers entirely. Never send it upstream.
 */
export const MAX_PLAUSIBLE_ANILIST_ID = 1_000_000;

export function plausibleAniListId(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n <= MAX_PLAUSIBLE_ANILIST_ID
    ? n
    : undefined;
}

export function isPlausibleAniListId(value) {
  return plausibleAniListId(value) !== undefined;
}
