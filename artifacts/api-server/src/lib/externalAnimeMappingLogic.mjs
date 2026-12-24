/**
 * Pure logic for resolving a source-owned anime ID (MAL / Kitsu) to the
 * canonical AniList entry.
 *
 * Why this exists: when AniList is down, search falls back to Jikan/Kitsu and
 * the list carries MAL/Kitsu IDs (`idSource: "mal" | "kitsu"`). The detail
 * screen resolves those through /anime/meta-by-id. Returning the external
 * entry as-is leaves the client holding an ID from the wrong namespace, and
 * every AniList-keyed lookup downstream (episode sources, subtitles) then
 * queries a different — usually nonexistent — AniList entry and finds zero
 * servers (e.g. Kitsu 44218 "Mazica Party" vs AniList 130512).
 *
 * Resolution order (implemented by the route, decided here):
 *   1. Authoritative mapping: MAL -> AniList Media(idMal:), Kitsu ->
 *      its `mappings` relationship (anilist / myanimelist external IDs).
 *   2. Exact-title AniList search, guarded by year/format/episode checks so
 *      same-title collisions (Hunter x Hunter 1999 vs 2011) never substitute
 *      the wrong season.
 * Anything ambiguous or unverified returns null and the caller serves the
 * external entry unchanged.
 */
import { normalizeAniListTitle } from "./aniListTitleMatch.mjs";

/** Successful ID mappings are stable; keep them for a month in memory. */
export const EXTERNAL_MAPPING_SUCCESS_TTL_MS = 30 * 24 * 60 * 60_000;
/** Failures (AniList down, no match yet) retry after a few minutes. */
export const EXTERNAL_MAPPING_FAILURE_TTL_MS = 5 * 60_000;

export function externalMappingCacheTtlMs(success) {
  return success ? EXTERNAL_MAPPING_SUCCESS_TTL_MS : EXTERNAL_MAPPING_FAILURE_TTL_MS;
}

function positiveInt(value) {
  const n = Math.floor(Number(value) || 0);
  return n > 0 ? n : 0;
}

/**
 * Extract AniList/MAL IDs from a Kitsu JSON:API payload fetched with
 * `include=mappings`. Mapping resources carry
 * `attributes: { externalSite: "anilist/anime" | "myanimelist/anime", externalId }`.
 * Tolerates site spellings without the "/anime" suffix.
 */
export function parseKitsuMappings(payload) {
  const result = { anilistId: 0, malId: 0 };
  const included = Array.isArray(payload?.included) ? payload.included : [];
  for (const item of included) {
    if (item?.type !== "mappings") continue;
    const site = String(item?.attributes?.externalSite || "").trim().toLowerCase();
    const externalId = positiveInt(item?.attributes?.externalId);
    if (!externalId) continue;
    if (site === "anilist" || site.startsWith("anilist/")) {
      if (!result.anilistId) result.anilistId = externalId;
    } else if (site === "myanimelist" || site.startsWith("myanimelist/")) {
      if (!result.malId) result.malId = externalId;
    }
  }
  return result;
}

/** Normalize provider format spellings to AniList's enum-ish values. */
export function normalizeExternalFormat(value) {
  const raw = String(value || "").trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (!raw) return "";
  if (raw === "MOVIE" || raw === "FILM") return "MOVIE";
  if (raw === "TV" || raw === "TV_SHORT" || raw === "OVA" || raw === "ONA"
    || raw === "SPECIAL" || raw === "MUSIC") return raw;
  return raw;
}

function mediaYear(media) {
  return positiveInt(media?.seasonYear) || positiveInt(media?.startDate?.year);
}

function formatsCompatible(externalFormat, candidateFormat) {
  if (!externalFormat || !candidateFormat) return true;
  if (externalFormat === candidateFormat) return true;
  // Kitsu/Jikan call short-form TV plain "TV"; AniList splits out TV_SHORT.
  const tvFamily = new Set(["TV", "TV_SHORT"]);
  return tvFamily.has(externalFormat) && tvFamily.has(candidateFormat);
}

/**
 * Hard compatibility gate for a title-search candidate. Year may differ by
 * one (Dec/Jan premiere dating across providers) but no more — that is what
 * separates same-title remakes. Format must agree when both sides know it.
 * Episode count is deliberately NOT a hard gate here: providers disagree on
 * split-cour/special counting, so it only breaks ties between several
 * otherwise-compatible exact matches (see selectCanonicalByTitle).
 */
export function isCompatibleExternalCandidate(external, candidate) {
  if (!external || !candidate || !positiveInt(candidate.id)) return false;
  const externalYear = mediaYear(external);
  const candidateYear = mediaYear(candidate);
  if (externalYear && candidateYear && Math.abs(externalYear - candidateYear) > 1) {
    return false;
  }
  return formatsCompatible(
    normalizeExternalFormat(external.format),
    normalizeExternalFormat(candidate.format),
  );
}

function titleValues(media) {
  const values = [
    media?.title?.romaji,
    media?.title?.english,
    media?.title?.native,
    media?.title?.userPreferred,
    ...(Array.isArray(media?.synonyms) ? media.synonyms : []),
  ];
  return values.filter((v) => typeof v === "string" && v.trim());
}

/**
 * Pick the canonical AniList entry for an external (MAL/Kitsu-shaped) media
 * object from AniList search results. Only an exact normalized-title match
 * (any external title/synonym vs any candidate title/synonym) that also
 * passes the year/format gate counts. When several candidates survive, the
 * exact premiere year and then the exact episode count must narrow it to
 * one; otherwise the match is ambiguous and null is returned rather than
 * guessing a season.
 */
export function selectCanonicalByTitle(external, candidates) {
  if (!external || !Array.isArray(candidates)) return null;
  const externalTitles = new Set(
    titleValues(external).map(normalizeAniListTitle).filter(Boolean),
  );
  if (!externalTitles.size) return null;

  let matches = candidates.filter((candidate) => {
    if (!isCompatibleExternalCandidate(external, candidate)) return false;
    return titleValues(candidate)
      .map(normalizeAniListTitle)
      .some((title) => title && externalTitles.has(title));
  });
  if (!matches.length) return null;
  if (matches.length === 1) return matches[0];

  const externalYear = mediaYear(external);
  if (externalYear) {
    const exactYear = matches.filter((c) => mediaYear(c) === externalYear);
    if (exactYear.length === 1) return exactYear[0];
    if (exactYear.length > 1) matches = exactYear;
  }

  const externalEpisodes = positiveInt(external.episodes);
  if (externalEpisodes) {
    const exactEpisodes = matches.filter(
      (c) => positiveInt(c.episodes) === externalEpisodes,
    );
    if (exactEpisodes.length === 1) return exactEpisodes[0];
  }

  return null;
}

/**
 * Verify a candidate fetched through an authoritative mapping really is the
 * mapped entry (guards against upstream returning a different Media).
 * `expected` is `{ anilistId }` for a Kitsu->AniList mapping or `{ malId }`
 * for Media(idMal:) lookups.
 */
export function verifyMappedCandidate(candidate, expected) {
  if (!candidate || !positiveInt(candidate.id)) return false;
  const anilistId = positiveInt(expected?.anilistId);
  const malId = positiveInt(expected?.malId);
  if (anilistId && positiveInt(candidate.id) !== anilistId) return false;
  if (malId && positiveInt(candidate.idMal) !== malId) return false;
  return Boolean(anilistId || malId);
}

/**
 * Shape an AniList Media into the canonical detail payload the client
 * expects, with every field present (null/empty defaults) so the client
 * never has to guess. `idSource: null` marks the ID as a real AniList ID;
 * the originating external ID is kept only as documentation fields.
 */
export function buildCanonicalMedia(candidate, externalSource, externalId) {
  if (!candidate || !positiveInt(candidate.id)) return null;
  const cover = candidate.coverImage || {};
  const start = candidate.startDate || {};
  const end = candidate.endDate || {};
  return {
    id: positiveInt(candidate.id),
    idMal: positiveInt(candidate.idMal) || null,
    idSource: null,
    externalId: positiveInt(externalId) || null,
    externalSource: externalSource || null,
    type: candidate.type || "ANIME",
    title: {
      romaji: candidate.title?.romaji || null,
      english: candidate.title?.english || null,
      native: candidate.title?.native || null,
      userPreferred: candidate.title?.userPreferred || null,
    },
    synonyms: Array.isArray(candidate.synonyms) ? candidate.synonyms : [],
    coverImage: {
      extraLarge: cover.extraLarge || cover.large || null,
      large: cover.large || cover.extraLarge || null,
      medium: cover.medium || null,
      color: cover.color || null,
    },
    bannerImage: candidate.bannerImage || null,
    bannerImageInitialized: Boolean(candidate.bannerImage),
    description: candidate.description || null,
    episodes: positiveInt(candidate.episodes) || null,
    duration: positiveInt(candidate.duration) || null,
    status: candidate.status || null,
    format: candidate.format || null,
    season: candidate.season || null,
    seasonYear: positiveInt(candidate.seasonYear) || null,
    startDate: {
      year: positiveInt(start.year) || null,
      month: positiveInt(start.month) || null,
      day: positiveInt(start.day) || null,
    },
    endDate: {
      year: positiveInt(end.year) || null,
      month: positiveInt(end.month) || null,
      day: positiveInt(end.day) || null,
    },
    nextAiringEpisode: candidate.nextAiringEpisode
      ? {
          episode: positiveInt(candidate.nextAiringEpisode.episode) || null,
          airingAt: positiveInt(candidate.nextAiringEpisode.airingAt) || null,
          timeUntilAiring: Number.isFinite(Number(candidate.nextAiringEpisode.timeUntilAiring))
            ? Number(candidate.nextAiringEpisode.timeUntilAiring)
            : null,
        }
      : null,
    genres: Array.isArray(candidate.genres) ? candidate.genres : [],
    averageScore: positiveInt(candidate.averageScore) || null,
    meanScore: positiveInt(candidate.meanScore) || null,
    popularity: positiveInt(candidate.popularity) || null,
    countryOfOrigin: candidate.countryOfOrigin || null,
    isAdult: candidate.isAdult === true,
    source: candidate.source || null,
    relations: candidate.relations && Array.isArray(candidate.relations.edges)
      ? candidate.relations
      : { edges: [] },
  };
}
