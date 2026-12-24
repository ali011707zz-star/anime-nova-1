/**
 * Pure identity resolution for anime entries that may arrive with an
 * external catalog id (MAL / Kitsu) instead of an AniList id.
 *
 * The server links some external entries to AniList: meta-by-id then returns
 * the canonical AniList id in `id` with no `idSource` (e.g. Kitsu 44218 ->
 * AniList 130512). Unlinked entries keep the external id in `id` and carry
 * `idSource: "mal" | "kitsu"`. Watch / comments / watched state must key on
 * the canonical id when linked; when still external, the source must travel
 * with the id so the server guard never treats it as an AniList id that
 * belongs to a different work.
 */

export function normalizeExternalIdSource(value) {
  const source = String(value || "").trim().toLowerCase();
  return source === "mal" || source === "kitsu" ? source : "";
}

function positiveIdString(value) {
  const id = String(value ?? "").trim();
  return /^\d+$/.test(id) && Number(id) > 0 ? id : "";
}

/**
 * @param routeId   id from the route params (may be external)
 * @param routeSource src route param ("mal" | "kitsu" | "")
 * @param media     resolved media object (selectedAnime / anime), if loaded
 * @param mediaIsRouteEntry false when media is a related season entry, whose
 *                          id is always an AniList id
 * @returns {{ id: string, source: string, isCanonical: boolean }}
 *   source is "" for canonical AniList ids, else "mal" | "kitsu".
 */
export function resolveCanonicalAnimeIdentity({
  routeId,
  routeSource,
  media,
  mediaIsRouteEntry = true,
} = {}) {
  const route = positiveIdString(routeId) || String(routeId ?? "").trim();
  const externalRouteSource = normalizeExternalIdSource(routeSource);
  const mediaId = positiveIdString(media?.id);
  const mediaSource = normalizeExternalIdSource(media?.idSource);

  if (mediaId && mediaSource) {
    // Server explicitly says this id is still external (unlinked).
    return { id: mediaId, source: mediaSource, isCanonical: false };
  }

  if (mediaId && !mediaSource) {
    /* A synthetic fallback card built from route params reuses the external
       route id with no idSource; that must not be mistaken for a canonical
       link. A real link returns a different id, and when the numbers happen
       to match, keeping the source lets the server resolve it safely. */
    const looksLikeRouteFallback =
      mediaIsRouteEntry && externalRouteSource && mediaId === route;
    if (!looksLikeRouteFallback) {
      return { id: mediaId, source: "", isCanonical: true };
    }
    return { id: mediaId, source: externalRouteSource, isCanonical: false };
  }

  // Media not loaded yet (or unusable): trust the route as-is.
  if (route) {
    return {
      id: route,
      source: externalRouteSource,
      isCanonical: !externalRouteSource && Boolean(positiveIdString(route)),
    };
  }
  return { id: "", source: "", isCanonical: false };
}
