import { rankStremioSubtitles, cleanSubtitleTextToVtt, filmArabicTrackPriority } from "../lib/filmSubtitleLogic.mjs";
import zlib from "node:zlib";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { Router, type Request, type Response } from "express";
import {
  DEFAULT_MIN_NOVA_FILM_VERSION,
  LATEST_NOVA_FILM_VERSION,
} from "../lib/security.js";
import { validateAnonToken, validateDownloadToken, fetchExternalSafely, isSafeExternalUrlResolved } from "../lib/security.js";
import { getTelegramFilmSources } from "../lib/telegramStorage.js";
import { resolveCastleFilmStreams } from "../lib/castleFilmProvider.js";
import {
  MOVIEBOX_WEB_API,
  buildMovieBoxCdnHeaders,
  buildMovieBoxWebHeaders,
  normalizeMovieBoxCaptions,
  normalizeMovieBoxStreams,
} from "../lib/movieboxWebLogic.mjs";
import { pool } from "../lib/db.js";
import {
  deduplicateFilmSummaries,
  fetchExternalCategory,
  fetchExternalHomeCatalog,
  getExternalFilmDetail,
  getExternalSeasonEpisodes,
  isExternalFilmId,
  resolveAkwamFilmStreams,
  resolveAlooyFilmStreams,
  resolveAsia2TvFilmStreams,
  resolveArabSeedFilmStreams,
  resolveEseekFilmStreams,
  resolveExternalFilmStreams,
  searchExternalCatalog,
  type ExternalFilmSummary,
} from "../lib/filmExternalSources.js";
import { unwrapThirdPartyProxyUrl } from "../lib/dramaExtraLogic.mjs";
import {
  buildTmdbDiscoverSpec,
  decodeSyntheticTmdbId,
  filterDisplayableFilmSummaries,
  formatMergedSeriesDuration,
  isOfficialAnimationCategory,
  mapTmdbItemToFilmSummary,
  mergeSeasonEpisodes,
  mergeTvSeasons,
  normalizeArabicSearchVariants,
  sanitizeFilmSummaryTitles,
} from "../lib/filmCatalogHelpers.mjs";
import {
  getEgyWatchCatalogStatus,
  getEgyWatchSeriesSeasons,
  getVerifiedEgyWatchCategory,
  lookupVerifiedEgyWatchItem,
  onEgyWatchCatalogReady,
  prewarmEgyWatchMovie,
  resolveEgyWatchStreams,
  startEgyWatchCatalogScheduler,
} from "../lib/egyWatchCatalog.js";
import { isAsianSeriesSummary, resolveEffectiveRealTmdbId } from "../lib/egyWatchLogic.mjs";
import {
  availabilityStats,
  filterByAvailability,
  filterEpisodesByAvailability,
  recordAvailability,
  seedConfirmed,
  startAvailabilityRevalidation,
} from "../lib/filmAvailability.js";

const router = Router();

const TMDB_KEY = process.env.TMDB_API_KEY || "4ef0d7355d9ffb5151e987764708ce96";
const TMDB_BASE = "https://api.themoviedb.org/3";
const TMDB_IMG_POSTER = "https://image.tmdb.org/t/p/w342";
const TMDB_IMG_BACKDROP = "https://image.tmdb.org/t/p/w780";
startEgyWatchCatalogScheduler();
// Availability map: hide only confirmed-empty titles (see filmAvailability.ts).
startAvailabilityRevalidation((_type, id) => Boolean(lookupVerifiedEgyWatchItem(id)));
function filterHomePayloadByAvailability(payload: any): any {
  if (!payload || typeof payload !== "object") return payload;
  const out: any = { ...payload };
  for (const key of Object.keys(out)) {
    if (Array.isArray(out[key])) out[key] = filterByAvailability(out[key], `home:${key}`).items;
  }
  return out;
}
const TMDB_IMG_PROFILE = "https://image.tmdb.org/t/p/w185";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

type TmdbCacheEntry = { data: any; ts: number };
const _tmdbCache = new Map<string, TmdbCacheEntry>();
const _sourceResolveCache = new Map<string, { items: ResolvedSource[]; tracks: SubTrack[]; titleEn: string; tmdbId: number | null; ts: number }>();

type SubTrack = { id: string; lang: string; label: string; url: string };
type ResolvedSource = {
  site: string;
  label: string;
  tier: string;
  url: string;
  directUrl: string;
  proxyUrl?: string;
  isEmbed: boolean;
  subtitleUrl?: string;
  hardsubbed?: boolean;
  type?: "hls" | "mp4";
  headers?: Record<string, string>;
};

const PROXY_POSTER_HOSTS = [
  "egydead.here",
  "laroza1.xyz",
  "laroza.now",
  "topcinemaa.tv",
  "topcinemaa.one",
  "topcinemaa.top",
  "topcinema.fan",
  "moviztime.top",
  "aoneroom.com",
  "elcinema.com",
];

const ALLOWED_POSTER_PROXY_HOSTS = [
  ...PROXY_POSTER_HOSTS,
  "image.tmdb.org",
  "tmdb.org",
];

function maybeProxyBlockedPoster(url: string): string {
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (PROXY_POSTER_HOSTS.some((d) => h === d || h.endsWith("." + d))) {
      return `/api/film/poster?u=${encodeURIComponent(url)}`;
    }
  } catch {}
  return url;
}

function encodeMediaUrl(raw?: string | null): string | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.startsWith("/api/film/poster?")) return s;
  if (!s.startsWith("http")) return null;
  if (s.includes("/uploads/images.jpg")) return null;
  let normalized = s;
  try {
    normalized = new URL(s).toString();
  } catch {
    try {
      normalized = encodeURI(s);
    } catch {
      normalized = s;
    }
  }
  return maybeProxyBlockedPoster(normalized);
}

function safeJsonArray<T = any>(raw: any): T[] {
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(String(raw || "[]"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function formatDurationOrSeasons(row: any): string {
  if (row.tmdb_type === "tv" || row.media_type === "series") {
    const seasons = Math.max(1, Number(row.season_count || 1));
    const eps = Math.max(1, Number(row.playable_episode_count || row.episode_count || 1));
    return seasons > 1 ? `${seasons} مواسم · ${eps} حلقة` : `الموسم 1 · ${eps} حلقة`;
  }
  return "فيلم كامل";
}

function rowToFilmSummary(row: any) {
  const posterUrl = encodeMediaUrl(row.poster_url);
  const backdropUrl = encodeMediaUrl(row.backdrop_url) || posterUrl;
  const genres = safeJsonArray<string>(row.genres_json);
  const imdbRating = Number(Number(row.imdb_rating || 0).toFixed(1));
  return {
    id: Number(row.id),
    tmdbType: row.tmdb_type === "tv" ? "tv" : "movie",
    mediaType:
      row.media_type === "animation"
        ? "animation"
        : row.media_type === "series" || row.tmdb_type === "tv"
          ? "series"
          : "movie",
    titleAr: String(row.title_ar || row.title_en || "عمل عالمي").trim(),
    titleEn: String(row.title_en || row.title_ar || "").trim(),
    overviewAr: String(row.synopsis || "").trim(),
    posterUrl,
    backdropUrl,
    year: Number(row.year || new Date().getFullYear()),
    imdbRating,
    voteCount: Number(row.playable_episode_count || 1),
    popularity: Number(row.year || 2020) * 10 + imdbRating,
    qualityBadge: String(row.quality_badge || "1080p FHD"),
    audioLabel: String(row.audio_label || "مترجم"),
    categoryLabel: String(row.category_label || "أفلام أجنبية"),
    genres: genres.length > 0 ? genres : ["دراما"],
    durationOrSeasons: formatDurationOrSeasons(row),
  };
}

async function tmdbFetchOptional(path: string, lang = "ar"): Promise<any | null> {
  if (!TMDB_KEY) return null;
  const sep = path.includes("?") ? "&" : "?";
  const url = `${TMDB_BASE}${path}${sep}api_key=${TMDB_KEY}&language=${lang}`;
  const hit = _tmdbCache.get(url);
  if (hit && Date.now() - hit.ts < 30 * 60_000) return hit.data;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!r.ok) return null;
    const data = await r.json();
    _tmdbCache.set(url, { data, ts: Date.now() });
    return data;
  } catch {
    return null;
  }
}

async function enrichDetailFromTmdb(row: any): Promise<{
  tmdbId: number | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  overviewAr: string;
  runtimeMin: number;
  ageRating: string;
  director: string;
  productionCompany: string;
  imdbId: string | null;
  trailerYoutubeKey: string | null;
  cast: any[];
  seasons: any[];
}> {
  const type: "movie" | "tv" = row.tmdb_type === "tv" ? "tv" : "movie";
  const cleanEn = String(row.title_en || "").trim();
  const year = Number(row.year || 0);
  let tmdbId = row.tmdb_id ? Number(row.tmdb_id) : null;

  if (!tmdbId && cleanEn && /[A-Za-z]{2,}/.test(cleanEn)) {
    const yearParam = year >= 1930 ? (type === "tv" ? `&first_air_date_year=${year}` : `&year=${year}`) : "";
    const searchData = await tmdbFetchOptional(
      `/search/${type}?query=${encodeURIComponent(cleanEn)}${yearParam}&include_adult=false`,
      "en-US",
    );
    const first = Array.isArray(searchData?.results) ? searchData.results[0] : null;
    if (first?.id) {
      tmdbId = Number(first.id);
    }
  }

  if (!tmdbId) {
    return {
      tmdbId: null,
      posterUrl: null,
      backdropUrl: null,
      overviewAr: String(row.synopsis || "").trim(),
      runtimeMin: type === "tv" ? 45 : 112,
      ageRating: "PG-13",
      director: "سينما عالمية",
      productionCompany: "NOVA FILM",
      imdbId: null,
      trailerYoutubeKey: null,
      cast: [],
      seasons: [],
    };
  }

  const append =
    type === "tv"
      ? "aggregate_credits,credits,videos,content_ratings,external_ids"
      : "credits,videos,release_dates,external_ids";
  const [arData, enData] = await Promise.all([
    tmdbFetchOptional(`/${type}/${tmdbId}?append_to_response=${append}`, "ar"),
    tmdbFetchOptional(`/${type}/${tmdbId}?append_to_response=videos`, "en-US"),
  ]);

  const data = arData || enData;
  if (!data) {
    return {
      tmdbId,
      posterUrl: null,
      backdropUrl: null,
      overviewAr: String(row.synopsis || "").trim(),
      runtimeMin: type === "tv" ? 45 : 112,
      ageRating: "PG-13",
      director: "سينما عالمية",
      productionCompany: "NOVA FILM",
      imdbId: null,
      trailerYoutubeKey: null,
      cast: [],
      seasons: [],
    };
  }

  const posterUrl = data.poster_path ? `${TMDB_IMG_POSTER}${data.poster_path}` : null;
  const backdropUrl = data.backdrop_path ? `${TMDB_IMG_BACKDROP}${data.backdrop_path}` : null;
  const curPoster = String(row.poster_url || "");
  const curBackdrop = String(row.backdrop_url || "");
  const needsPosterUpgrade = Boolean(posterUrl && (!curPoster.includes("image.tmdb.org/t/p/") || curPoster.includes("moviztime")));
  const needsBackdropUpgrade = Boolean(backdropUrl && (!curBackdrop.includes("image.tmdb.org") || curBackdrop === curPoster));
  if (!row.tmdb_id || needsPosterUpgrade || needsBackdropUpgrade) {
    pool
      .query(
        `UPDATE film_vault_titles
         SET tmdb_id = COALESCE($1, tmdb_id),
             poster_url = COALESCE($2, poster_url),
             backdrop_url = COALESCE($3, backdrop_url)
         WHERE id = $4`,
        [
          tmdbId,
          needsPosterUpgrade ? posterUrl : null,
          needsBackdropUpgrade ? backdropUrl : null,
          row.id,
        ],
      )
      .catch(() => {});
  }

  const allVideos: any[] = [...(enData?.videos?.results || []), ...(arData?.videos?.results || [])];
  const trailer =
    allVideos.find((v) => v.site === "YouTube" && v.type === "Trailer" && v.official !== false) ||
    allVideos.find((v) => v.site === "YouTube" && v.type === "Trailer") ||
    allVideos.find((v) => v.site === "YouTube" && v.type === "Teaser" && v.official !== false) ||
    allVideos.find((v) => v.site === "YouTube" && v.type === "Teaser") ||
    allVideos.find((v) => v.site === "YouTube");

  const crew: any[] = data?.credits?.crew || [];
  const directorObj =
    crew.find((c) => c.job === "Director") ||
    (Array.isArray(data?.created_by) ? data.created_by[0] : null);
  const rawCast: any[] =
    data?.credits?.cast?.length > 0 ? data.credits.cast : data?.aggregate_credits?.cast || [];
  const cast = rawCast.slice(0, 14).map((c: any) => ({
    id: Number(c.id),
    name: String(c.name || c.original_name || ""),
    character: String(c.character || (Array.isArray(c.roles) ? c.roles[0]?.character : "") || "ممثل"),
    profileUrl: c.profile_path ? `${TMDB_IMG_PROFILE}${c.profile_path}` : null,
  }));

  let ageRating = "PG-13";
  if (type === "tv") {
    const usR = (data?.content_ratings?.results || []).find((r: any) => r.iso_3166_1 === "US");
    if (usR?.rating) ageRating = usR.rating;
  } else {
    const usR = (data?.release_dates?.results || []).find((r: any) => r.iso_3166_1 === "US");
    const cert = usR?.release_dates?.find((d: any) => d.certification)?.certification;
    if (cert) ageRating = cert;
  }

  return {
    tmdbId,
    posterUrl,
    backdropUrl,
    overviewAr: String(row.synopsis || "").trim() || String(arData?.overview || enData?.overview || "").trim(),
    runtimeMin: Number(data?.runtime || (Array.isArray(data?.episode_run_time) ? data.episode_run_time[0] : 0) || (type === "tv" ? 45 : 112)),
    ageRating,
    director: directorObj?.name || (type === "tv" ? "إنتاج تلفزيوني" : "سينما عالمية"),
    productionCompany: data?.production_companies?.[0]?.name || "NOVA FILM",
    imdbId: data?.external_ids?.imdb_id || null,
    trailerYoutubeKey: trailer?.key || null,
    cast,
    seasons:
      type === "tv" && Array.isArray(data?.seasons)
        ? data.seasons.filter((s: any) => Number(s?.season_number) >= 1 && Number(s?.episode_count) > 0)
        : [],
  };
}

async function fetchTmdbDiscoverCategory(
  category: string,
  opts: { genre?: string; sort?: string; year?: number; page?: number } = {},
  limit = 24,
): Promise<{ items: ExternalFilmSummary[]; totalPages: number; totalResults: number }> {
  const spec = buildTmdbDiscoverSpec(category, opts);
  if (!spec) return { items: [], totalPages: 1, totalResults: 0 };
  // Regional/drama catalogs also fetch the en-US page in parallel so titleEn
  // is the real English title (Squid Game), not the Korean/Turkish original
  // that source matching can never find on Arabic sites. TMDB responses are
  // cached 30min, so this is one extra cached request per category page.
  const wantEnglishTitles = [
    "kdrama", "asian_series", "asian_movies",
    "turkish_series", "turkish_movies", "arabic_series", "arabic_movies",
  ].includes(category);
  const [data, enData] = await Promise.all([
    tmdbFetchOptional(spec.path, "ar"),
    wantEnglishTitles ? tmdbFetchOptional(spec.path, "en-US") : Promise.resolve(null),
  ]);
  if (!data || !Array.isArray(data.results)) {
    return { items: [], totalPages: 1, totalResults: 0 };
  }
  const enTitleById = new Map<number, string>();
  if (Array.isArray(enData?.results)) {
    for (const r of enData.results) {
      const t = String(r?.title || r?.name || "").trim();
      if (r?.id && t) enTitleById.set(Number(r.id), t);
    }
  }
  const items: ExternalFilmSummary[] = filterDisplayableFilmSummaries(
    data.results
      .map((raw: any) => mapTmdbItemToFilmSummary(raw, spec, enTitleById.get(Number(raw?.id))))
      .filter((x: ExternalFilmSummary | null): x is ExternalFilmSummary => Boolean(x)),
  ).slice(0, limit);
  return {
    items,
    totalPages: Math.min(500, Math.max(1, Number(data.total_pages || 1))),
    totalResults: Math.max(items.length, Number(data.total_results || items.length)),
  };
}

async function searchTmdbCatalog(
  rawQuery: string,
  typeFilter: "multi" | "movie" | "tv" = "multi",
  page = 1,
  opts: { animationOnly?: boolean } = {},
): Promise<ExternalFilmSummary[]> {
  const variants = normalizeArabicSearchVariants(rawQuery).slice(0, 5);
  if (variants.length === 0) return [];
  const endpoint = typeFilter === "movie" ? "/search/movie" : typeFilter === "tv" ? "/search/tv" : "/search/multi";
  const reqs: Promise<any>[] = [];
  for (const v of variants) {
    reqs.push(tmdbFetchOptional(`${endpoint}?query=${encodeURIComponent(v)}&page=${page}&include_adult=false`, "ar"));
  }
  if (/[A-Za-z]{2,}/.test(variants[0])) {
    reqs.push(tmdbFetchOptional(`${endpoint}?query=${encodeURIComponent(variants[0])}&page=${page}&include_adult=false`, "en-US"));
  }
  const settled = await Promise.all(reqs);
  const hasAnyHit = settled.some((d) => Array.isArray(d?.results) && d.results.length > 0);
  if (!hasAnyHit && page === 1) {
    // Fuzzy multi-word fallback for Arabic spelling/transliteration variations (e.g. "البيكي بيلاندرز")
    const baseClean = variants[variants.length - 1] || variants[0];
    const tokens = baseClean
      .split(/\s+/)
      .map((t) => t.replace(/^ال(?=[\u0600-\u06FF]{3,})/, "").trim())
      .filter((t) => t.length >= 3);
    if (tokens.length >= 2) {
      const fbReqs = tokens
        .slice(0, 2)
        .map((tok) =>
          tmdbFetchOptional(`${endpoint}?query=${encodeURIComponent(tok)}&page=1&include_adult=false`, "ar"),
        );
      const fbSettled = await Promise.all(fbReqs);
      settled.push(...fbSettled);
    }
  }
  const mapped: ExternalFilmSummary[] = [];
  for (const data of settled) {
    if (!data || !Array.isArray(data.results)) continue;
    for (const raw of data.results) {
      const mType = typeFilter === "multi" ? raw?.media_type : typeFilter;
      if (mType !== "movie" && mType !== "tv") continue;
      const item = mapTmdbItemToFilmSummary(raw, { tmdbType: mType });
      if (!item) continue;
      if (opts.animationOnly && item.mediaType !== "animation") continue;
      mapped.push(item);
    }
  }
  return deduplicateFilmSummaries([mapped], undefined, 32);
}

async function resolveTmdbTvByTitle(title: string, year?: number): Promise<{ tmdbId: number; seasons: any[]; posterUrl: string | null; backdropUrl: string | null } | null> {
  const variants = normalizeArabicSearchVariants(title).slice(0, 2);
  for (const q of variants) {
    const yearParam = year && year >= 1950 ? `&first_air_date_year=${year}` : "";
    const lang = /[A-Za-z]{2,}/.test(q) ? "en-US" : "ar";
    const sData = await tmdbFetchOptional(`/search/tv?query=${encodeURIComponent(q)}${yearParam}&include_adult=false`, lang);
    const hit = Array.isArray(sData?.results) ? sData.results[0] : null;
    if (hit?.id) {
      const full = await tmdbFetchOptional(`/tv/${hit.id}`, "ar");
      const seasons = Array.isArray(full?.seasons)
        ? full.seasons.filter((s: any) => Number(s?.season_number) >= 1 && Number(s?.episode_count) > 0)
        : [];
      return {
        tmdbId: Number(hit.id),
        seasons,
        posterUrl: full?.poster_path ? `${TMDB_IMG_POSTER}${full.poster_path}` : null,
        backdropUrl: full?.backdrop_path ? `${TMDB_IMG_BACKDROP}${full.backdrop_path}` : null,
      };
    }
  }
  return null;
}

async function resolveTmdbTitleEn(tmdbId: number, type: "movie" | "tv"): Promise<string> {
  if (!tmdbId || tmdbId <= 0) return "";
  const en = await tmdbFetchOptional(`/${type}/${tmdbId}`, "en-US");
  return String(en?.title || en?.name || en?.original_title || en?.original_name || "").trim();
}

async function fetchLiveTmdbSeason(realTmdbId: number, seasonNumber: number, parentId: number) {
  if (!realTmdbId || realTmdbId <= 0) return null;
  const [arS, enS] = await Promise.all([
    tmdbFetchOptional(`/tv/${realTmdbId}/season/${seasonNumber}`, "ar"),
    tmdbFetchOptional(`/tv/${realTmdbId}/season/${seasonNumber}`, "en-US"),
  ]);
  const sData = arS || enS;
  if (!sData || !Array.isArray(sData.episodes)) return null;
  const enEps: any[] = Array.isArray(enS?.episodes) ? enS.episodes : [];
  return {
    seasonNumber,
    name: String(sData.name || `الموسم ${seasonNumber}`),
    episodes: sData.episodes.map((ep: any, idx: number) => {
      const epNum = Number(ep.episode_number || idx + 1);
      const enMatch = enEps.find((x: any) => Number(x.episode_number) === epNum);
      return {
        id: `${parentId}-s${seasonNumber}-e${epNum}`,
        seasonNumber,
        episodeNumber: epNum,
        titleAr: String(ep.name || `الحلقة ${epNum}`).trim(),
        titleEn: String(enMatch?.name || `Episode ${epNum}`).trim(),
        overview: String(ep.overview || enMatch?.overview || "").trim(),
        runtimeMin: Number(ep.runtime || enMatch?.runtime || 45),
        airDate: String(ep.air_date || ""),
        stillUrl: ep.still_path ? `${TMDB_IMG_BACKDROP}${ep.still_path}` : null,
      };
    }),
  };
}

async function buildLiveTmdbFilmDetail(publicId: number, realTmdbId: number, type: "movie" | "tv") {
  if (!realTmdbId || realTmdbId <= 0) return null;
  const append =
    type === "tv"
      ? "aggregate_credits,credits,videos,content_ratings,external_ids,recommendations"
      : "credits,videos,release_dates,external_ids,recommendations";
  const [arData, enData] = await Promise.all([
    tmdbFetchOptional(`/${type}/${realTmdbId}?append_to_response=${append}`, "ar"),
    tmdbFetchOptional(`/${type}/${realTmdbId}?append_to_response=videos`, "en-US"),
  ]);
  const data = arData || enData;
  if (!data || !data.id) return null;

  const isTv = type === "tv";
  const titleAr = String(arData?.title || arData?.name || enData?.title || enData?.name || "عمل عالمي").trim();
  const titleEn = String(enData?.title || enData?.name || data.original_title || data.original_name || titleAr).trim();
  const posterUrl = data.poster_path ? `${TMDB_IMG_POSTER}${data.poster_path}` : null;
  const backdropUrl = data.backdrop_path ? `${TMDB_IMG_BACKDROP}${data.backdrop_path}` : posterUrl;
  const releaseStr = String(data.release_date || data.first_air_date || "");
  const year = Number(releaseStr.slice(0, 4)) || new Date().getFullYear();
  const genres = Array.isArray(data.genres) && data.genres.length > 0
    ? data.genres.map((g: any) => String(g.name || "")).filter(Boolean).slice(0, 4)
    : ["دراما"];
  const isAnim = genres.some((g: string) => /animation|رسوم|أنميشن|كرتون/i.test(g)) ||
    (Array.isArray(data.genres) && data.genres.some((g: any) => Number(g.id) === 16));

  const allVideos: any[] = [...(enData?.videos?.results || []), ...(arData?.videos?.results || [])];
  const trailer =
    allVideos.find((v) => v.site === "YouTube" && v.type === "Trailer" && v.official !== false) ||
    allVideos.find((v) => v.site === "YouTube" && v.type === "Trailer") ||
    allVideos.find((v) => v.site === "YouTube");

  const crew: any[] = data?.credits?.crew || [];
  const directorObj =
    crew.find((c) => c.job === "Director") ||
    (Array.isArray(data?.created_by) ? data.created_by[0] : null);
  const rawCast: any[] =
    data?.credits?.cast?.length > 0 ? data.credits.cast : data?.aggregate_credits?.cast || [];
  const cast = rawCast.slice(0, 14).map((c: any) => ({
    id: Number(c.id),
    name: String(c.name || c.original_name || ""),
    character: String(c.character || (Array.isArray(c.roles) ? c.roles[0]?.character : "") || "ممثل"),
    profileUrl: c.profile_path ? `${TMDB_IMG_PROFILE}${c.profile_path}` : null,
  }));

  let ageRating = "PG-13";
  if (isTv) {
    const usR = (data?.content_ratings?.results || []).find((r: any) => r.iso_3166_1 === "US");
    if (usR?.rating) ageRating = usR.rating;
  } else {
    const usR = (data?.release_dates?.results || []).find((r: any) => r.iso_3166_1 === "US");
    const cert = usR?.release_dates?.find((d: any) => d.certification)?.certification;
    if (cert) ageRating = cert;
  }

  const runtimeMin = Number(
    data?.runtime ||
      (Array.isArray(data?.episode_run_time) ? data.episode_run_time[0] : 0) ||
      (isTv ? 45 : 112),
  );

  const seasonsRaw: any[] = isTv && Array.isArray(data.seasons)
    ? data.seasons.filter((s: any) => Number(s.season_number) >= 1)
    : [];
  const seasons = seasonsRaw.map((s: any) => ({
    seasonNumber: Number(s.season_number),
    name: String(s.name || `الموسم ${s.season_number}`),
    episodeCount: Number(s.episode_count || 1),
    posterUrl: s.poster_path ? `${TMDB_IMG_POSTER}${s.poster_path}` : posterUrl,
    airDate: String(s.air_date || ""),
  }));

  let episodes: any[] = [];
  if (!isTv) {
    episodes = [
      {
        id: `${publicId}-m-1`,
        seasonNumber: 1,
        episodeNumber: 1,
        titleAr,
        titleEn,
        overview: String(arData?.overview || enData?.overview || "لا يوجد ملخص متوفر حالياً.").trim(),
        runtimeMin,
        airDate: releaseStr,
        stillUrl: backdropUrl || posterUrl,
      },
    ];
  } else {
    const firstSeasonNum = seasons[0]?.seasonNumber || 1;
    const sRes = await fetchLiveTmdbSeason(realTmdbId, firstSeasonNum, publicId);
    episodes = sRes?.episodes || [];
  }

  const recOffset = isTv ? 1_800_000_000 : 1_500_000_000;
  const recsRaw: any[] = Array.isArray(data?.recommendations?.results) ? data.recommendations.results.slice(0, 10) : [];
  const recs = filterDisplayableFilmSummaries(recsRaw.map((r: any) => ({
    id: recOffset + Number(r.id),
    tmdbType: type,
    mediaType: isAnim ? "animation" : isTv ? "series" : "movie",
    titleAr: String(r.title || r.name || r.original_title || r.original_name || "").trim(),
    titleEn: String(r.original_title || r.original_name || r.title || r.name || "").trim(),
    overviewAr: String(r.overview || "").trim(),
    posterUrl: r.poster_path ? `${TMDB_IMG_POSTER}${r.poster_path}` : null,
    backdropUrl: r.backdrop_path ? `${TMDB_IMG_BACKDROP}${r.backdrop_path}` : null,
    year: Number(String(r.release_date || r.first_air_date || "").slice(0, 4)) || year,
    imdbRating: Number(Number(r.vote_average || 7.0).toFixed(1)),
    voteCount: Number(r.vote_count || 100),
    popularity: Number(r.popularity || 50),
    qualityBadge: "1080p FHD",
    audioLabel: "مترجم",
    categoryLabel: isAnim ? "أنميشن" : isTv ? "مسلسلات أجنبية" : "أفلام أجنبية",
    genres,
    durationOrSeasons: isTv ? `${seasons.length || 1} مواسم` : "فيلم كامل",
  })));

  return sanitizeFilmSummaryTitles({
    id: publicId,
    realTmdbId,
    tmdbType: type,
    mediaType: isAnim ? "animation" : isTv ? "series" : "movie",
    titleAr,
    titleEn,
    overviewAr: String(arData?.overview || enData?.overview || "لا يوجد ملخص متوفر حالياً.").trim(),
    posterUrl,
    backdropUrl,
    year,
    imdbRating: Number(Number(data.vote_average || 7.0).toFixed(1)),
    voteCount: Number(data.vote_count || 100),
    popularity: Number(data.popularity || 50),
    qualityBadge: "1080p FHD",
    audioLabel: "مترجم",
    categoryLabel: isAnim ? "أنميشن" : isTv ? "مسلسلات أجنبية" : "أفلام أجنبية",
    genres,
    runtimeMin,
    durationOrSeasons: isTv
      ? seasons.length > 1
        ? `${seasons.length} مواسم`
        : `${episodes.length || 1} حلقة`
      : "فيلم كامل",
    statusLabel: isTv ? (seasons.length > 1 ? "مكتمل" : "متوفر") : "فيلم كامل",
    ageRating,
    director: directorObj?.name || (isTv ? "إنتاج تلفزيوني" : "سينما عالمية"),
    productionCompany: data?.production_companies?.[0]?.name || "NOVA FILM",
    imdbId: data?.external_ids?.imdb_id || null,
    trailerYoutubeKey: trailer?.key || null,
    cast,
    seasons,
    episodes,
    relations: recs.slice(0, 6),
    recommendations: recs,
  });
}

// ── FirePlayer (vidhls.com / embed.hamml.com) real HLS extractor ────────────
function extractFirePlayerConfig(html: string): any | null {
  const fpIdx = html.search(/FirePlayer\s*\(/);
  if (fpIdx === -1) return null;
  const objStart = html.indexOf("{", fpIdx);
  if (objStart === -1) return null;
  let depth = 0;
  let configEnd = -1;
  let inStr = false;
  let escNext = false;
  for (let i = objStart; i < html.length; i++) {
    const ch = html[i];
    if (escNext) {
      escNext = false;
      continue;
    }
    if (ch === "\\" && inStr) {
      escNext = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      continue;
    }
    if (inStr) continue;
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        configEnd = i;
        break;
      }
    }
  }
  if (configEnd === -1) return null;
  try {
    return JSON.parse(html.slice(objStart, configEnd + 1));
  } catch {
    return null;
  }
}


const MOVIEBOX_DEFAULT_DOMAINS = [
  MOVIEBOX_WEB_API,
  "https://fmoviesunblocked.net",
  "https://h5.aoneroom.com",
  "https://moviebox.ph",
];

function getMovieBoxDomains(): string[] {
  const fromEnv = String(process.env.MOVIEBOX_DOMAINS || process.env.MOVIEBOX_DOMAIN || "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter((s) => s.startsWith("http"));
  return fromEnv.length > 0 ? [...new Set([...fromEnv, ...MOVIEBOX_DEFAULT_DOMAINS])] : MOVIEBOX_DEFAULT_DOMAINS;
}

function stripArabicDiacritics(s: string): string {
  return String(s || "").replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, "");
}

function isArabicCaption(lan?: string, lanName?: string): boolean {
  const l = String(lan || "").trim().toLowerCase();
  if (l === "ar" || l.startsWith("ar-") || l.startsWith("ar_")) return true;
  const cleanName = stripArabicDiacritics(String(lanName || "")).toLowerCase();
  return cleanName.includes("arab") || cleanName.includes("عرب");
}

function tierFromResolution(resNum: number): string {
  if (resNum >= 2160) return "4K UHD";
  if (resNum >= 1080) return "1080p FHD";
  if (resNum >= 720) return "720p HD";
  return "480p SD";
}

async function resolveMovieBoxServer(
  srv: { name?: string; url: string; host?: string },
  idx: number,
): Promise<{ sources: ResolvedSource[]; tracks: SubTrack[] }> {
  const outSources: ResolvedSource[] = [];
  const outTracks: SubTrack[] = [];
  const raw = String(srv.url || "").trim();
  const match = raw.match(/^moviebox:\/\/([^/?#]+)\/(\d+)\/(\d+)(?:\?(.*))?$/i);
  if (!match) return { sources: outSources, tracks: outTracks };

  const subjectId = match[1];
  const se = Number.parseInt(match[2], 10) || 0;
  const ep = Number.parseInt(match[3], 10) || 0;
  const qs = new URLSearchParams(match[4] || "");
  const detailPath = qs.get("path") || subjectId;
  const domains = getMovieBoxDomains();

  for (const domain of domains) {
    try {
      const isPublicWebApi = domain === MOVIEBOX_WEB_API;
      const refPage = `${domain}/spa/videoPlayPage/movies/${encodeURIComponent(detailPath)}?id=${encodeURIComponent(subjectId)}&type=/movie/detail`;
      const reqHeaders = isPublicWebApi
        ? buildMovieBoxWebHeaders(BROWSER_UA)
        : {
            "User-Agent": BROWSER_UA,
            Accept: "application/json, text/plain, */*",
            "Accept-Encoding": "identity",
            Referer: refPage,
            Origin: domain,
          };

      let streams: Array<{ id: string; url: string; resolution: number }> = [];
      let captions: Array<{ lan?: string; lanName?: string; url?: string }> = [];

      if (isPublicWebApi) {
        // AnyFilm-verified public web contract (full-length MP4s + captions, avoids 23s trap URL).
        const webPlayUrl = `${domain}/wefeed-h5api-bff/subject/play?subjectId=${encodeURIComponent(subjectId)}&se=${se}&ep=${ep}&detailPath=${encodeURIComponent(detailPath)}`;
        const wpResp = await fetch(webPlayUrl, { headers: reqHeaders, signal: AbortSignal.timeout(4_500) });
        if (wpResp.ok) {
          const wpJson: any = await wpResp.json().catch(() => null);
          streams = normalizeMovieBoxStreams(wpJson?.data?.streams);
          if (Array.isArray(wpJson?.data?.captions)) captions = wpJson.data.captions;
        }
        if (streams.length > 0 && captions.length === 0 && streams[0].id) {
          const capUrl = `${domain}/wefeed-h5api-bff/subject/caption?subjectId=${encodeURIComponent(subjectId)}&id=${encodeURIComponent(streams[0].id)}`;
          const cResp = await fetch(capUrl, { headers: reqHeaders, signal: AbortSignal.timeout(4_500) });
          if (cResp.ok) {
            const cJson: any = await cResp.json().catch(() => null);
            if (Array.isArray(cJson?.data?.captions)) captions = cJson.data.captions;
          }
        }
      } else {
        const dlUrl = `${domain}/wefeed-h5-bff/web/subject/download?subjectId=${encodeURIComponent(subjectId)}&se=${se}&ep=${ep}&detail_path=${encodeURIComponent(detailPath)}`;
        const dlResp = await fetch(dlUrl, { headers: reqHeaders, signal: AbortSignal.timeout(4_500) });
        if (dlResp.ok) {
          const dlJson: any = await dlResp.json().catch(() => null);
          streams = normalizeMovieBoxStreams(dlJson?.data?.downloads);
          if (Array.isArray(dlJson?.data?.captions)) captions = dlJson.data.captions;
        }

        if (streams.length === 0) {
          const playUrl = `${domain}/wefeed-h5-bff/web/subject/play?subjectId=${encodeURIComponent(subjectId)}&se=${se}&ep=${ep}&detail_path=${encodeURIComponent(detailPath)}`;
          const pResp = await fetch(playUrl, { headers: reqHeaders, signal: AbortSignal.timeout(4_500) });
          if (pResp.ok) {
            const pJson: any = await pResp.json().catch(() => null);
            streams = normalizeMovieBoxStreams(pJson?.data?.streams);
          }
          if (streams.length > 0 && captions.length === 0 && streams[0].id) {
            const capUrl = `${domain}/wefeed-h5-bff/web/subject/caption?format=MP4&id=${encodeURIComponent(streams[0].id)}&subjectId=${encodeURIComponent(subjectId)}`;
            const cResp = await fetch(capUrl, { headers: reqHeaders, signal: AbortSignal.timeout(4_500) });
            if (cResp.ok) {
              const cJson: any = await cResp.json().catch(() => null);
              if (Array.isArray(cJson?.data?.captions)) captions = cJson.data.captions;
            }
          }
        }
      }

      if (streams.length === 0) continue;

      const sortedCaps = normalizeMovieBoxCaptions(captions);
      for (let ci = 0; ci < sortedCaps.length; ci++) {
        const cap = sortedCaps[ci];
        outTracks.push({
          id: `mb-sub-${idx}-${ci}`,
          lang: cap.lan,
          label: cap.lanName,
          url: cap.url,
        });
      }

      const arSubUrl = outTracks.find((t) => t.lang === "ar")?.url || outTracks[0]?.url;
      const pickedStreams: typeof streams = [];
      const seenTiers = new Set<string>();
      for (const st of streams) {
        const tier = tierFromResolution(st.resolution);
        if (seenTiers.has(tier)) continue;
        seenTiers.add(tier);
        pickedStreams.push(st);
        if (pickedStreams.length >= 2) break;
      }

      const cdnHeaders = buildMovieBoxCdnHeaders(BROWSER_UA);

      for (let si = 0; si < pickedStreams.length; si++) {
        const st = pickedStreams[si];
        const tier = tierFromResolution(st.resolution);
        outSources.push({
          site: si === 0 ? "moviebox" : "moviebox-alt",
          label: `سيرفر ${idx + si + 1}  · ${st.resolution ? st.resolution + "p" : tier} مباشر`,
          tier,
          url: st.url,
          directUrl: st.url,
          isEmbed: false,
          type: "mp4",
          subtitleUrl: arSubUrl,
          hardsubbed: false,
          headers: cdnHeaders,
        });
      }
      return { sources: outSources, tracks: outTracks };
    } catch {
      // try next domain
    }
  }
  return { sources: outSources, tracks: outTracks };
}

async function resolveDivHardServer(
  srv: { name?: string; url: string; host?: string },
  idx: number,
  isHardsubbed = true,
): Promise<{ sources: ResolvedSource[]; tracks: SubTrack[] }> {
  const outSources: ResolvedSource[] = [];
  const outTracks: SubTrack[] = [];
  const embedUrl = String(srv.url || "").trim();
  const tokMatch = embedUrl.match(/ex\.divhard\.com\/play\/([a-f0-9]+)/i);
  if (!tokMatch) return { sources: outSources, tracks: outTracks };

  const token = tokMatch[1];
  const srvLabel = String(srv.name || `السيرفر ${idx + 1}`).trim();
  try {
    const apiResp = await fetch(`https://ex.divhard.com/api/source.php?t=${encodeURIComponent(token)}`, {
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: embedUrl,
        Origin: "https://ex.divhard.com",
        Accept: "application/json, */*",
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!apiResp.ok) return { sources: outSources, tracks: outTracks };
    const data: any = await apiResp.json().catch(() => null);
    if (!data?.ok || !Array.isArray(data.sources) || data.sources.length === 0) {
      return { sources: outSources, tracks: outTracks };
    }

    const firstSrc = data.sources.find((s: any) => typeof s?.url === "string" && s.url.trim().length > 0);
    if (!firstSrc) return { sources: outSources, tracks: outTracks };

    const rawMediaUrl = String(firstSrc.url).trim();
    const absMediaUrl = rawMediaUrl.startsWith("http")
      ? rawMediaUrl
      : `https://ex.divhard.com${rawMediaUrl.startsWith("/") ? "" : "/"}${rawMediaUrl}`;
    const refForHls = "https://ex.divhard.com/";

    const mResp = await fetch(absMediaUrl, {
      headers: { "User-Agent": BROWSER_UA, Referer: refForHls, Accept: "*/*" },
      signal: AbortSignal.timeout(4_500),
    });
    if (!mResp.ok) return { sources: outSources, tracks: outTracks };
    const mText = await mResp.text();
    if (!mText.includes("#EXTM3U")) return { sources: outSources, tracks: outTracks };

    const streamInf = mText
      .split(/\r?\n/)
      .filter((l) => l.startsWith("#EXT-X-STREAM-INF"))
      .join("\n");
    const titleHint = String(data.title || "");
    let tier = "1080p FHD";
    if (/3840x2160|2160p/i.test(streamInf)) tier = "4K UHD";
    else if (/1920x1080|1080p/i.test(streamInf) || /1080/.test(titleHint)) tier = "1080p FHD";
    else if (/1280x720|720p/i.test(streamInf) || /720/.test(titleHint)) tier = "720p HD";
    else if (/854x480|640x360|480p/i.test(streamInf)) tier = "480p SD";

    const divHeaders = { "User-Agent": BROWSER_UA, Referer: refForHls };
    outSources.push({
      site: "nv",
      label: tier,
      tier,
      url: absMediaUrl,
      directUrl: absMediaUrl,
      isEmbed: false,
      type: "hls",
      headers: divHeaders,
      hardsubbed: isHardsubbed,
    });

    // If master playlist contains a lighter 720p/480p variant, emit it as a fast-start HD option too!
    const mLines = mText.split(/\r?\n/).map((l) => l.trim());
    let pickedFastUrl = "";
    let pickedFastTier = "";
    for (let li = 0; li < mLines.length - 1; li++) {
      const infLine = mLines[li];
      if (!infLine.startsWith("#EXT-X-STREAM-INF")) continue;
      const nextUrl = mLines[li + 1];
      if (!nextUrl || nextUrl.startsWith("#")) continue;
      const resM = infLine.match(/RESOLUTION=(\d+)x(\d+)/i);
      const height = resM ? Number.parseInt(resM[2], 10) : 0;
      const absVar = nextUrl.startsWith("http") ? nextUrl : new URL(nextUrl, absMediaUrl).toString();
      if (height >= 540 && height <= 800 && tier !== "720p HD") {
        pickedFastUrl = absVar;
        pickedFastTier = "720p HD";
        break;
      }
      if (!pickedFastUrl && height >= 360 && height < 540 && tier !== "480p SD") {
        pickedFastUrl = absVar;
        pickedFastTier = "480p SD";
      }
    }
    if (pickedFastUrl && pickedFastUrl !== absMediaUrl) {
      outSources.push({
        site: "vx",
        label: pickedFastTier,
        tier: pickedFastTier,
        url: pickedFastUrl,
        directUrl: pickedFastUrl,
        isEmbed: false,
        type: "hls",
        headers: divHeaders,
        hardsubbed: isHardsubbed,
      });
    }
  } catch {
    // failed to resolve divhard source
  }
  return { sources: outSources, tracks: outTracks };
}

async function resolveMoviztimeServer(
  srv: { name?: string; url: string; host?: string },
  idx: number,
  isHardsubbed = true,
): Promise<{ sources: ResolvedSource[]; tracks: SubTrack[] }> {
  const outSources: ResolvedSource[] = [];
  const outTracks: SubTrack[] = [];
  const embedUrl = String(srv.url || "").trim();
  if (embedUrl.toLowerCase().startsWith("moviebox://")) {
    return resolveMovieBoxServer(srv, idx);
  }
  if (!embedUrl.startsWith("http")) return { sources: outSources, tracks: outTracks };
  if (embedUrl.toLowerCase().includes("ex.divhard.com/play/")) {
    return resolveDivHardServer(srv, idx, isHardsubbed);
  }

  const lower = embedUrl.toLowerCase();
  const srvLabel = String(srv.name || `السيرفر ${idx + 1}`).trim();

  if (lower.includes("vidhls.com") || lower.includes("embed.hamml.com")) {
    try {
      const resp = await fetch(embedUrl, {
        headers: {
          "User-Agent": BROWSER_UA,
          Referer: "https://moviztime.top/",
          Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        },
        signal: AbortSignal.timeout(4500),
      });
      if (resp.ok) {
        const html = await resp.text();
        const cfg = extractFirePlayerConfig(html);
        if (cfg && cfg.videoUrl) {
          const cleanPath = String(cfg.videoUrl).replace(/\\\//g, "/");
          const srvParam = String(cfg.videoServer ?? "1");
          const masterUrl = `https://vidhls.com${cleanPath.startsWith("/") ? "" : "/"}${cleanPath}?s=${encodeURIComponent(srvParam)}`;
          const refForHls = lower.includes("vidhls.com") ? embedUrl : "https://vidhls.com/";

          // Extract inline subtitle tracks if available
          if (Array.isArray(cfg.tracks)) {
            for (let ti = 0; ti < cfg.tracks.length; ti++) {
              const tr = cfg.tracks[ti];
              const trFile = String(tr?.file || "").trim();
              if (!trFile) continue;
              const absSub = trFile.startsWith("http")
                ? trFile
                : `https://vidhls.com${trFile.startsWith("/") ? "" : "/"}${trFile}`;
              const label = String(tr?.label || "ترجمة");
              const lang = /arab|عرب|\bar\b/i.test(label) ? "ar" : "en";
              outTracks.push({
                id: `vh-sub-${idx}-${ti}`,
                lang,
                label,
                url: absSub,
              });
            }
          }

          // Verify real #EXTM3U stream before emitting as playable HLS
          const mResp = await fetch(masterUrl, {
            headers: {
              "User-Agent": BROWSER_UA,
              Referer: refForHls,
              Accept: "*/*",
            },
            signal: AbortSignal.timeout(4_500),
          });
          if (mResp.ok) {
            const mText = await mResp.text();
            if (mText.includes("#EXTM3U")) {
              const streamInf = mText
                .split(/\r?\n/)
                .filter((l) => l.startsWith("#EXT-X-STREAM-INF"))
                .join("\n");
              const titleHint = String(cfg.title || "");
              let tier = "1080p FHD";
              if (/3840x2160|2160p/i.test(streamInf)) tier = "4K UHD";
              else if (/1920x1080|1080p/i.test(streamInf) || /1080/.test(titleHint)) tier = "1080p FHD";
              else if (/1280x720|720p/i.test(streamInf) || /\[720\]/.test(titleHint)) tier = "720p HD";
              else if (/854x480|640x360|480p/i.test(streamInf)) tier = "480p SD";

              const subUrl = isHardsubbed ? undefined : outTracks.find((t) => t.lang === "ar")?.url;
              const directHeaders = { "User-Agent": BROWSER_UA, Referer: refForHls };
              outSources.push({
                site: "nv",
                label: tier,
                tier,
                url: masterUrl,
                directUrl: masterUrl,
                isEmbed: false,
                type: "hls",
                headers: directHeaders,
                subtitleUrl: subUrl,
                hardsubbed: isHardsubbed,
              });

              const childLine = mText
                .split(/\r?\n/)
                .map((l) => l.trim())
                .find((l) => l.startsWith("http"));
              if (childLine) {
                const altTier = tier === "1080p FHD" ? "720p HD" : "1080p FHD";
                outSources.push({
                  site: "vx",
                  label: altTier,
                  tier: altTier,
                  url: childLine,
                  directUrl: childLine,
                  isEmbed: false,
                  type: "hls",
                  headers: directHeaders,
                  subtitleUrl: subUrl,
                  hardsubbed: isHardsubbed,
                });
              }
              return { sources: outSources, tracks: outTracks };
            }
          }
        }
      }
    } catch {
      // direct extraction failed; do not emit broken embed fallback
    }
  }
  return { sources: outSources, tracks: outTracks };
}

async function resolveEpisodeFromVault(
  titleId: number,
  tmdbType: "movie" | "tv",
  season: number,
  episode: number,
): Promise<{ sources: ResolvedSource[]; tracks: SubTrack[]; titleEn: string; tmdbId: number | null; vaultId: number | null }> {
  const cacheKey = `${tmdbType}:${titleId}:s${season}:e${episode}`;
  const cached = _sourceResolveCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 20 * 60_000 && cached.items.length > 0) {
    return { sources: cached.items, tracks: cached.tracks, titleEn: cached.titleEn, tmdbId: cached.tmdbId, vaultId: null };
  }

  const decoded = decodeSyntheticTmdbId(titleId);
  const effectiveType: "movie" | "tv" = decoded?.tmdbType || tmdbType;

  let titleRes = !decoded
    ? await pool.query(
        `SELECT id, title_ar, title_en, tmdb_id, tmdb_type, audio_label FROM film_vault_titles WHERE id = $1 AND tmdb_type = $2 AND is_archived = FALSE LIMIT 1`,
        [titleId, effectiveType],
      )
    : { rows: [] as any[] };
  if (titleRes.rows.length === 0) {
    const lookupTmdbId = decoded ? decoded.realTmdbId : titleId;
    if (lookupTmdbId > 0) {
      titleRes = await pool.query(
        `SELECT id, title_ar, title_en, tmdb_id, tmdb_type, audio_label
         FROM film_vault_titles
         WHERE tmdb_id = $1 AND tmdb_type = $2 AND is_archived = FALSE
         ORDER BY has_live_server DESC, id DESC LIMIT 1`,
        [lookupTmdbId, effectiveType],
      );
    }
  }
  const titleRow = titleRes.rows[0];
  const vaultId = titleRow?.id ? Number(titleRow.id) : null;
  const isHardsubbed = !titleRow?.audio_label || /مترجم|hardsub/i.test(String(titleRow.audio_label));

  let epRow: any = null;
  if (vaultId) {
    if (effectiveType === "movie") {
      const epRes = await pool.query(
        `SELECT servers_json, source_url FROM film_vault_episodes WHERE title_id = $1 AND is_archived = FALSE ORDER BY has_live_server DESC, season_number ASC, episode_number ASC LIMIT 1`,
        [vaultId],
      );
      epRow = epRes.rows[0];
    } else {
      const epRes = await pool.query(
        `SELECT servers_json, source_url FROM film_vault_episodes WHERE title_id = $1 AND season_number = $2 AND episode_number = $3 AND is_archived = FALSE LIMIT 1`,
        [vaultId, season, episode],
      );
      epRow = epRes.rows[0];
    }
  }

  const servers = safeJsonArray<{ name?: string; url: string; host?: string; live?: boolean }>(
    epRow?.servers_json,
  );
  const orderedServers = [...servers].sort((a, b) => Number(Boolean(b.live)) - Number(Boolean(a.live)));

  const resolvedAll: ResolvedSource[] = [];
  const tracksAll: SubTrack[] = [];

  if (orderedServers.length > 0) {
    const results = await Promise.all(orderedServers.slice(0, 4).map((srv, idx) => resolveMoviztimeServer(srv, idx, isHardsubbed)));
    for (const r of results) {
      resolvedAll.push(...r.sources);
      tracksAll.push(...r.tracks);
    }
  }

  const resolvedTmdbId = titleRow?.tmdb_id
    ? Number(titleRow.tmdb_id)
    : (decoded?.realTmdbId ?? null);
  let resolvedTitleEn = String(titleRow?.title_en || "").trim();
  if (!resolvedTitleEn && resolvedTmdbId) {
    resolvedTitleEn = await resolveTmdbTitleEn(resolvedTmdbId, effectiveType);
  }

  if (resolvedAll.some((s) => !s.isEmbed)) {
    const directOnly = resolvedAll.filter((s) => !s.isEmbed);
    _sourceResolveCache.set(cacheKey, { items: directOnly, tracks: tracksAll, titleEn: resolvedTitleEn, tmdbId: resolvedTmdbId, ts: Date.now() });
    return {
      sources: directOnly,
      tracks: tracksAll,
      titleEn: resolvedTitleEn,
      tmdbId: resolvedTmdbId,
      vaultId,
    };
  }

  if (resolvedAll.length > 0) {
    _sourceResolveCache.set(cacheKey, { items: resolvedAll, tracks: tracksAll, titleEn: resolvedTitleEn, tmdbId: resolvedTmdbId, ts: Date.now() });
  }
  return {
    sources: resolvedAll,
    tracks: tracksAll,
    titleEn: resolvedTitleEn,
    tmdbId: resolvedTmdbId,
    vaultId,
  };
}

// ── 1. Clean NOVA FILM remote config ─────────────────────────────────────────
// Lightweight 7-day-cached poster proxy ONLY for ISP/hotlink-blocked poster hosts (zero video traffic!)
router.get("/poster", async (req: Request, res: Response) => {
  try {
    const raw = String(req.query.u || req.query.url || "").trim();
    if (!raw || !raw.startsWith("http")) {
      res.status(400).end();
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      res.status(400).end();
      return;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      res.status(400).end();
      return;
    }
    const host = parsed.hostname.toLowerCase();
    const allowed = ALLOWED_POSTER_PROXY_HOSTS.some((d) => host === d || host.endsWith("." + d)) || /^laroza\d*\./i.test(host);
    if (!allowed) {
      res.status(403).end();
      return;
    }
    const up = await fetchExternalSafely(parsed.toString(), {
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: `${parsed.origin}/`,
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(4_500),
    });
    if (!up.ok) {
      res.status(up.status === 404 ? 404 : 502).end();
      return;
    }
    const ct = (up.headers.get("content-type") || "image/jpeg").toLowerCase();
    if (!ct.startsWith("image/")) {
      res.status(415).end();
      return;
    }
    const buf = Buffer.from(await up.arrayBuffer());
    if (buf.length === 0 || buf.length > 4 * 1024 * 1024) {
      res.status(502).end();
      return;
    }
    res.setHeader("Content-Type", ct);
    res.setHeader("Cache-Control", "public, max-age=604800, immutable");
    res.setHeader("Content-Length", String(buf.length));
    res.end(buf);
  } catch {
    if (!res.headersSent) res.status(502).end();
  }
});

router.get("/config", (_req: Request, res: Response) => {
  const latestVersion =
    process.env.NOVA_FILM_LATEST_VERSION?.trim() || LATEST_NOVA_FILM_VERSION;
  const minVersion =
    process.env.NOVA_FILM_MIN_VERSION?.trim() || DEFAULT_MIN_NOVA_FILM_VERSION;
  res.json({
    app: "nova-film",
    version: latestVersion,
    latestVersion,
    latestVersionCode: 14,
    minVersion,
    versionName: `NOVA FILM v${latestVersion}`,
    apkUrl: `https://anime-nova.top/nova-film.apk?v=${latestVersion}`,
    forceUpdate: false,
    maintenanceMode: false,
    catalogSource: "moviztime-vault",
    announcements: [],
    features: {
      comments: true,
      watchHistory: true,
      subscriptions: true,
      downloads: true,
      animationSection: true,
      subtitles: true,
    },
    sources: {
      moviztime: true,
      vidhls: true,
      divhard: true,
      moviebox: true,
      hamml: true,
    },
    limits: { downloadLimit: 6, watchAccessMinutes: 120 },
  });
});

// ── 2. Home batched real vault + live EgyDead & TopCinema feeds (deduped) ──
let _filmHomeCache: { ts: number; payload: any } | null = null;
let _filmHomeRefreshing = false;

async function buildFreshFilmHomePayload() {
  const [
    heroRes,
    trendingRes,
    latestRes,
    asianRes,
    seriesRes,
    topRatedRes,
    tmdbForeignM,
    tmdbLatestM,
    tmdbForeignM2,
    tmdbTopRated,
    tmdbForeignS,
    tmdbLatestS,
    tmdbArabicM,
    tmdbTurkishM,
    tmdbIndianM,
    tmdbAsianM,
    tmdbArabicS,
    tmdbTurkishS,
    tmdbIndianS,
    tmdbKdrama,
    tmdbAsianS,
    tmdbAnimM,
    tmdbAnimS,
  ] = await Promise.all([
    pool.query(
      `SELECT * FROM film_vault_titles
       WHERE is_archived = FALSE AND has_live_server = TRUE
         AND media_type != 'animation'
         AND poster_url IS NOT NULL AND poster_url != '' AND poster_url NOT LIKE '%images.jpg%'
         AND backdrop_url IS NOT NULL AND backdrop_url != ''
       ORDER BY COALESCE(year, 2020) DESC, COALESCE(imdb_rating, 7.0) DESC, id DESC
       LIMIT 10`,
    ),
    pool.query(
      `SELECT * FROM film_vault_titles
       WHERE is_archived = FALSE AND has_live_server = TRUE AND media_type = 'movie'
         AND poster_url IS NOT NULL AND poster_url != '' AND poster_url NOT LIKE '%images.jpg%'
       ORDER BY COALESCE(year, 2020) DESC, COALESCE(imdb_rating, 6.8) DESC, id DESC
       LIMIT 16`,
    ),
    pool.query(
      `SELECT * FROM film_vault_titles
       WHERE is_archived = FALSE AND has_live_server = TRUE AND media_type = 'movie'
         AND poster_url IS NOT NULL AND poster_url != '' AND poster_url NOT LIKE '%images.jpg%'
       ORDER BY updated_at DESC, id DESC
       LIMIT 16`,
    ),
    pool.query(
      `SELECT * FROM film_vault_titles
       WHERE is_archived = FALSE AND has_live_server = TRUE AND media_type = 'movie'
         AND category_label IN ('أفلام آسيوية', 'أفلام أوروبية')
       ORDER BY COALESCE(year, 2020) DESC, id DESC
       LIMIT 16`,
    ),
    pool.query(
      `SELECT * FROM film_vault_titles
       WHERE is_archived = FALSE AND has_live_server = TRUE AND media_type = 'series'
         AND COALESCE(category_label, '') NOT IN ('مسلسلات آسيوية', 'دراما آسيوية', 'دراما كورية', 'دراما صينية', 'مسلسلات أنمي')
         AND poster_url IS NOT NULL AND poster_url != '' AND poster_url NOT LIKE '%images.jpg%'
       ORDER BY COALESCE(year, 2020) DESC, playable_episode_count DESC, updated_at DESC
       LIMIT 24`,
    ),
    pool.query(
      `SELECT * FROM film_vault_titles
       WHERE is_archived = FALSE AND has_live_server = TRUE AND media_type = 'movie'
         AND imdb_rating IS NOT NULL
       ORDER BY imdb_rating DESC, COALESCE(year, 2020) DESC, id DESC
       LIMIT 16`,
    ),
    fetchTmdbDiscoverCategory("foreign_movies", { page: 1, sort: "popularity" }, 18).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("foreign_movies", { page: 1, sort: "year" }, 16).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("foreign_movies", { page: 2, sort: "popularity" }, 16).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("top_rated", { page: 1, sort: "rating" }, 16).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("foreign_series", { page: 1, sort: "popularity" }, 16).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("foreign_series", { page: 1, sort: "year" }, 16).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("arabic_movies", { page: 1 }, 12).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("turkish_movies", { page: 1 }, 12).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("indian_movies", { page: 1 }, 12).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("asian_movies", { page: 1 }, 12).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("arabic_series", { page: 1 }, 12).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("turkish_series", { page: 1 }, 12).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("indian_series", { page: 1 }, 12).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("kdrama", { page: 1 }, 12).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("asian_series", { page: 1 }, 12).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("animation_movies", { page: 1 }, 12).catch(() => ({ items: [] })),
    fetchTmdbDiscoverCategory("animation_series", { page: 1 }, 12).catch(() => ({ items: [] })),
  ]);

  const fastCard = (x: any) => {
    if (!x) return x;
    const p = typeof x.posterUrl === "string" ? x.posterUrl.replace(/\/t\/p\/(?:original|w1280|w780|w500)\//i, "/t/p/w342/") : x.posterUrl;
    const b = typeof x.backdropUrl === "string" ? x.backdropUrl.replace(/\/t\/p\/(?:original|w1280)\//i, "/t/p/w780/") : x.backdropUrl;
    return { ...x, posterUrl: p, backdropUrl: b };
  };

  const vHero = filterDisplayableFilmSummaries(heroRes.rows.map(rowToFilmSummary)).map(fastCard);
  const vTrending = filterDisplayableFilmSummaries(trendingRes.rows.map(rowToFilmSummary)).map(fastCard);
  const vLatest = filterDisplayableFilmSummaries(latestRes.rows.map(rowToFilmSummary)).map(fastCard);
  const vAsian = filterDisplayableFilmSummaries(asianRes.rows.map(rowToFilmSummary)).map(fastCard);
  const vSeries = filterDisplayableFilmSummaries(seriesRes.rows.map(rowToFilmSummary).filter((x) => !isAsianSeriesSummary(x))).map(fastCard);
  const vTopRated = filterDisplayableFilmSummaries(topRatedRes.rows.map(rowToFilmSummary)).map(fastCard);

  // Verified EgyWatch regional & dubbed lists (100% playable servers!)
  const ewArabicM = filterDisplayableFilmSummaries(getVerifiedEgyWatchCategory("arabic_movies"));
  const ewArabicS = filterDisplayableFilmSummaries(getVerifiedEgyWatchCategory("arabic_series"));
  const ewTurkishM = filterDisplayableFilmSummaries(getVerifiedEgyWatchCategory("turkish_movies"));
  const ewTurkishS = filterDisplayableFilmSummaries(getVerifiedEgyWatchCategory("turkish_series"));
  const ewIndianM = filterDisplayableFilmSummaries(getVerifiedEgyWatchCategory("indian_movies"));
  const ewIndianS = filterDisplayableFilmSummaries(getVerifiedEgyWatchCategory("indian_series"));
  const ewAsianM = filterDisplayableFilmSummaries(getVerifiedEgyWatchCategory("asian_movies"));
  const ewAsianS = filterDisplayableFilmSummaries(getVerifiedEgyWatchCategory("asian_series"));
  const ewDubbedS = filterDisplayableFilmSummaries(getVerifiedEgyWatchCategory("dubbed_series"));

  // Slim non-hero cards to reduce /api/film/home JSON payload by ~55% for instant first-open rendering
  const slimHero = (x: any) => {
    const c = fastCard(x);
    if (!c) return c;
    const ov = String(c.overviewAr || "").trim();
    return { ...c, overviewAr: ov.length > 180 ? ov.slice(0, 177) + "..." : ov };
  };
  const slimCard = (x: any) => {
    const c = fastCard(x);
    if (!c) return c;
    return { ...c, overviewAr: "" };
  };

  // Distinct lead items per Home row so Hero, Trending, Latest, and Foreign Movies never repeat the same movies!
  const hero = deduplicateFilmSummaries(
    [tmdbLatestM.items.slice(0, 2), tmdbForeignM.items.slice(0, 2), tmdbForeignS.items.slice(0, 2), vHero.slice(0, 2)],
    undefined,
    5,
  ).map(slimHero);
  const heroIds = new Set(hero.map((x: any) => x.id));
  const trendingMovies = deduplicateFilmSummaries(
    [tmdbForeignM.items.filter((x: any) => !heroIds.has(x.id)), vTrending],
    undefined,
    12,
  ).map(slimCard);
  const latestMovies = deduplicateFilmSummaries(
    [tmdbLatestM.items.filter((x: any) => !heroIds.has(x.id)), vLatest],
    undefined,
    12,
  ).map(slimCard);
  const foreignMovies = deduplicateFilmSummaries(
    [tmdbForeignM2.items, vTrending, vLatest],
    undefined,
    12,
  ).map(slimCard);
  const arabicMovies = deduplicateFilmSummaries(ewArabicM.length >= 4 ? [ewArabicM] : [ewArabicM, tmdbArabicM.items], undefined, 12).map(slimCard);
  const turkishMovies = deduplicateFilmSummaries(ewTurkishM.length >= 4 ? [ewTurkishM] : [ewTurkishM, tmdbTurkishM.items], undefined, 12).map(slimCard);
  const indianMovies = deduplicateFilmSummaries(ewIndianM.length >= 4 ? [ewIndianM] : [ewIndianM, tmdbIndianM.items], undefined, 12).map(slimCard);
  const asianMovies = deduplicateFilmSummaries(ewAsianM.length >= 4 ? [ewAsianM] : [ewAsianM, vAsian, tmdbAsianM.items], undefined, 12).map(slimCard);
  const popularSeries = deduplicateFilmSummaries([tmdbForeignS.items, vSeries], undefined, 12).map(slimCard);
  const popSeriesIds = new Set(popularSeries.slice(0, 4).map((x: any) => x.id));
  const latestSeries = deduplicateFilmSummaries(
    [tmdbLatestS.items.filter((x: any) => !popSeriesIds.has(x.id)), vSeries],
    undefined,
    12,
  ).map(slimCard);
  const arabicSeries = deduplicateFilmSummaries([ewArabicS.slice(0, 6), tmdbArabicS.items, ewArabicS], undefined, 12).map(slimCard);
  const turkishSeries = deduplicateFilmSummaries([ewTurkishS.slice(0, 6), tmdbTurkishS.items, ewTurkishS], undefined, 12).map(slimCard);
  const ewKdrama = ewAsianS.filter((x: any) => String(x?.originalLanguage || "").toLowerCase() === "ko");
  const asianSeries = deduplicateFilmSummaries([ewKdrama.slice(0, 6), tmdbKdrama.items, tmdbAsianS.items, ewAsianS], undefined, 12).map(slimCard);
  const dubbedSeries = deduplicateFilmSummaries(ewDubbedS.length > 0 ? [ewDubbedS] : [ewTurkishS], undefined, 12).map(slimCard);
  const indianSeries = deduplicateFilmSummaries(ewIndianS.length >= 4 ? [ewIndianS] : [ewIndianS, tmdbIndianS.items], undefined, 12).map(slimCard);
  const topRated = deduplicateFilmSummaries([tmdbTopRated.items, vTopRated], undefined, 12).map(slimCard);
  const animationMovies = deduplicateFilmSummaries([tmdbAnimM.items], undefined, 12).map(slimCard);
  const animationSeries = deduplicateFilmSummaries([tmdbAnimS.items], undefined, 12).map(slimCard);
  const animations = deduplicateFilmSummaries([tmdbAnimM.items.slice(0, 6), tmdbAnimS.items.slice(0, 6)], undefined, 12).map(slimCard);

  return {
    hero,
    trendingMovies,
    latestMovies,
    foreignMovies,
    arabicMovies,
    turkishMovies,
    indianMovies,
    asianMovies,
    popularSeries,
    latestSeries,
    arabicSeries,
    turkishSeries,
    asianSeries,
    dubbedSeries,
    indianSeries,
    topRated,
    animations,
    animationMovies,
    animationSeries,
  };
}

// Pre-warm /home immediately on boot so the very first user request responds in <15ms
setTimeout(() => {
  void buildFreshFilmHomePayload()
    .then((payload) => {
      _filmHomeCache = { ts: Date.now(), payload };
    })
    .catch(() => {});
}, 800);

// Immediately refresh /home cache whenever EgyWatch catalog finishes Stage A/B indexing!
onEgyWatchCatalogReady(() => {
  void buildFreshFilmHomePayload()
    .then((payload) => {
      _filmHomeCache = { ts: Date.now(), payload };
    })
    .catch(() => {});
});

router.get("/catalog-status", (_req: Request, res: Response) => {
  res.json({ ok: true, ...getEgyWatchCatalogStatus() });
});

router.get("/home", async (_req: Request, res: Response) => {
  try {
    const now = Date.now();
    if (_filmHomeCache) {
      const age = now - _filmHomeCache.ts;
      // Always respond instantly from cache (SWR) so first-open posters never wait!
      res.setHeader("Cache-Control", "public, max-age=120");
      res.json(filterHomePayloadByAvailability(_filmHomeCache.payload));
      if (age >= 5 * 60_000 && !_filmHomeRefreshing) {
        _filmHomeRefreshing = true;
        void buildFreshFilmHomePayload()
          .then((payload) => {
            _filmHomeCache = { ts: Date.now(), payload };
          })
          .catch(() => {})
          .finally(() => {
            _filmHomeRefreshing = false;
          });
      }
      return;
    }
    const payload = await buildFreshFilmHomePayload();
    _filmHomeCache = { ts: Date.now(), payload };
    res.setHeader("Cache-Control", "public, max-age=120");
    res.json(filterHomePayloadByAvailability(payload));
  } catch (err: any) {
    res.status(500).json({ error: String(err?.message || err) });
  }
});

// ── 3. Browse / Discover (Vault + Live EgyDead & TopCinema, zero dupes) ────
router.get("/browse", async (req: Request, res: Response) => {
  try {
    const category = String(req.query.category || "all").trim();
    const genre = String(req.query.genre || "الكل").trim();
    const sortRaw = String(req.query.sort || "popular").trim();
    const yearParam = Number.parseInt(String(req.query.year || ""), 10);
    const q = String(req.query.q || "").trim();
    const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
    const limit = 24;
    const offset = (page - 1) * limit;

    // Official Animation Movies & Animation Series DB ONLY (never serve wrong saved vault or scraped anime posters)
    if (isOfficialAnimationCategory(category)) {
      if (q) {
        const tf = category === "animation_series" ? "tv" : category === "animation_movies" ? "movie" : "multi";
        const results = await searchTmdbCatalog(q, tf, page, { animationOnly: true });
        res.json({
          results: filterByAvailability(results.slice(0, limit), category).items,
          page,
          totalPages: results.length >= 16 ? page + 1 : page,
          totalResults: results.length,
        });
        return;
      }
      if (category === "animation") {
        const [mRes, sRes] = await Promise.all([
          fetchTmdbDiscoverCategory("animation_movies", { genre, sort: sortRaw, year: yearParam, page }, 16),
          fetchTmdbDiscoverCategory("animation_series", { genre, sort: sortRaw, year: yearParam, page }, 12),
        ]);
        const mergedAnim = deduplicateFilmSummaries([mRes.items, sRes.items], undefined, limit);
        res.json({
          results: filterByAvailability(mergedAnim, category).items,
          page,
          totalPages: Math.max(mRes.totalPages, sRes.totalPages),
          totalResults: mRes.totalResults + sRes.totalResults,
        });
        return;
      }
      const animRes = await fetchTmdbDiscoverCategory(category, { genre, sort: sortRaw, year: yearParam, page }, limit);
      res.json({
        results: filterByAvailability(animRes.items, category).items,
        page,
        totalPages: animRes.totalPages,
        totalResults: animRes.totalResults,
      });
      return;
    }

    const extCatKeys: Record<string, string[]> = {
      all: ["foreign_movies", "foreign_series", "arabic_movies", "arabic_series"],
      movie: ["foreign_movies"],
      foreign_movies: ["foreign_movies"],
      western_movies: ["foreign_movies"],
      series: ["foreign_series"],
      foreign_series: ["foreign_series"],
      western_series: ["foreign_series"],
      arabic_movies: ["arabic_movies"],
      arabic_series: ["arabic_series"],
      arabic: ["arabic_movies", "arabic_series"],
      turkish_movies: ["turkish_movies"],
      turkish_series: ["turkish_series"],
      turkish: ["turkish_series", "turkish_movies"],
      indian_movies: ["indian_movies"],
      indian_series: ["indian_series"],
      indian: ["indian_movies", "indian_series"],
      asian_movies: ["asian_movies"],
      asian_series: ["asian_series"],
      kdrama: ["kdrama", "asian_series"],
      asian: ["asian_movies", "asian_series"],
      dubbed: ["dubbed_series"],
      dubbed_series: ["dubbed_series"],
      trending: ["foreign_movies"],
      latest: ["foreign_movies"],
      foreign: ["foreign_movies"],
      action: ["foreign_movies"],
      top_rated: ["foreign_movies"],
    };

    const tmdbCatKeys: Record<string, string[]> = {
      all: ["foreign_movies", "foreign_series"],
      movie: ["foreign_movies"],
      foreign_movies: ["foreign_movies"],
      western_movies: ["western_movies"],
      series: ["foreign_series"],
      foreign_series: ["foreign_series"],
      western_series: ["western_series"],
      arabic_movies: ["arabic_movies"],
      arabic_series: ["arabic_series"],
      arabic: ["arabic_movies", "arabic_series"],
      turkish_movies: ["turkish_movies"],
      turkish_series: ["turkish_series"],
      turkish: ["turkish_series", "turkish_movies"],
      indian_movies: ["indian_movies"],
      indian_series: ["indian_series"],
      indian: ["indian_movies", "indian_series"],
      asian_movies: ["asian_movies"],
      asian_series: ["asian_series"],
      kdrama: ["kdrama"],
      asian: ["asian_movies", "asian_series"],
      dubbed: ["dubbed_series"],
      dubbed_series: ["dubbed_series"],
      trending: ["trending"],
      latest: ["latest"],
      foreign: ["foreign"],
      action: ["action"],
      top_rated: ["top_rated"],
    };

    const isPureRegionalCat = [
      "arabic_movies",
      "arabic_series",
      "arabic",
      "turkish_movies",
      "turkish_series",
      "turkish",
      "indian_movies",
      "indian_series",
      "indian",
      "asian_movies",
      "asian_series",
      "kdrama",
      "asian",
      "dubbed",
      "dubbed_series",
    ].includes(category);

    // 1) Vault query (skip saved vault animation posters & skip when pure regional category without search)
    const vaultPromise = (async () => {
      if (isPureRegionalCat && !q) return { rows: [] as any[], total: 0 };
      const conditions: string[] = [
        "is_archived = FALSE",
        "has_live_server = TRUE",
        "media_type != 'animation'",
        "poster_url IS NOT NULL",
        "poster_url != ''",
        "poster_url NOT LIKE '%images.jpg%'",
      ];
      const params: any[] = [];

      if (category === "asian" || category === "asian_movies") {
        conditions.push(`media_type = 'movie' AND category_label IN ('أفلام آسيوية', 'أفلام أوروبية')`);
      } else if (category === "movie" || category === "foreign_movies" || category === "western_movies" || category === "top_rated") {
        conditions.push(`media_type = 'movie'`);
      } else if (category === "series" || category === "foreign_series" || category === "western_series") {
        conditions.push(`media_type = 'series' AND COALESCE(category_label, '') NOT IN ('مسلسلات آسيوية', 'دراما آسيوية', 'دراما كورية', 'دراما صينية', 'مسلسلات أنمي')`);
      }

      if (Number.isFinite(yearParam) && yearParam >= 1950 && yearParam <= 2035) {
        params.push(yearParam);
        conditions.push(`year = $${params.length}`);
      }

      if (genre && genre !== "الكل") {
        params.push(`%${genre}%`);
        conditions.push(`genres_json ILIKE $${params.length}`);
      }

      if (q) {
        const variants = normalizeArabicSearchVariants(q);
        const orParts: string[] = [];
        for (const v of variants) {
          params.push(`%${v}%`);
          orParts.push(`title_ar ILIKE $${params.length} OR title_en ILIKE $${params.length}`);
        }
        if (orParts.length > 0) conditions.push(`(${orParts.join(" OR ")})`);
      }

      const whereSql = `WHERE ${conditions.join(" AND ")}`;
      let orderSql =
        "ORDER BY (COALESCE(year, 2020) * 1.5 + COALESCE(imdb_rating, 6.8) * 10 + LEAST(playable_episode_count, 20) * 0.3) DESC, id DESC";
      if (sortRaw === "rating" || category === "top_rated") {
        orderSql = "ORDER BY COALESCE(imdb_rating, 0) DESC, COALESCE(year, 2020) DESC, id DESC";
      } else if (sortRaw === "year") {
        orderSql = "ORDER BY COALESCE(year, 2020) DESC, updated_at DESC, id DESC";
      }

      const [countRes, rowsRes] = await Promise.all([
        pool.query(`SELECT COUNT(*)::int AS total FROM film_vault_titles ${whereSql}`, params),
        pool.query(
          `SELECT * FROM film_vault_titles ${whereSql} ${orderSql} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, offset],
        ),
      ]);
      return {
        rows: rowsRes.rows.map(rowToFilmSummary),
        total: Number(countRes.rows[0]?.total || 0),
      };
    })();

    // 2) Live External query (TopCinema + EgyDead)
    const extPromise = (async () => {
      try {
        if (q) {
          if (page > 1) return [];
          const typeFilter =
            category === "movie" || category.endsWith("_movies")
              ? "movie"
              : category === "series" || category === "kdrama" || category.endsWith("_series") || category === "dubbed"
                ? "tv"
                : "multi";
          return await searchExternalCatalog(q, typeFilter, 28);
        }
        const keys = extCatKeys[category] || ["foreign_movies"];
        const perKey = Math.max(12, Math.ceil(36 / keys.length));
        const batches = await Promise.all(keys.map((k) => fetchExternalCategory(k, page, perKey)));
        let list = deduplicateFilmSummaries(batches, undefined, 40);
        if (Number.isFinite(yearParam) && yearParam >= 1950 && yearParam <= 2035) {
          list = list.filter((x) => x.year === yearParam);
        }
        if (genre && genre !== "الكل") {
          const gLow = genre.toLowerCase();
          const filtered = list.filter(
            (x) =>
              x.genres.some((g) => g.toLowerCase().includes(gLow)) ||
              x.categoryLabel.toLowerCase().includes(gLow),
          );
          if (filtered.length > 0) list = filtered;
        }
        return list;
      } catch {
        return [];
      }
    })();

    // 3) Official TMDB Discover / Search query (guarantees zero empty categories & full Arabic+English search!)
    const tmdbPromise = (async () => {
      try {
        if (q) {
          const typeFilter: "multi" | "movie" | "tv" =
            category === "movie" || category.endsWith("_movies")
              ? "movie"
              : category === "series" || category.endsWith("_series") || category === "dubbed"
                ? "tv"
                : "multi";
          const items = await searchTmdbCatalog(q, typeFilter, page);
          return { items, totalPages: items.length >= 16 ? page + 1 : page, totalResults: items.length };
        }
        const keys = tmdbCatKeys[category] || ["foreign_movies"];
        const perKey = Math.max(12, Math.ceil(limit / keys.length));
        const batches = await Promise.all(
          keys.map((k) => fetchTmdbDiscoverCategory(k, { genre, sort: sortRaw, year: yearParam, page }, perKey)),
        );
        const items = deduplicateFilmSummaries(batches.map((b) => b.items), undefined, 32);
        const totalPages = batches.reduce((m, b) => Math.max(m, b.totalPages), 1);
        const totalResults = batches.reduce((sum, b) => sum + b.totalResults, 0);
        return { items, totalPages, totalResults };
      } catch {
        return { items: [] as ExternalFilmSummary[], totalPages: 1, totalResults: 0 };
      }
    })();

    const [vaultData, extItems, tmdbData] = await Promise.all([vaultPromise, extPromise, tmdbPromise]);

    // Filter out any Asian/CJK dramas leaking into Western/Foreign series
    const isWesternSeriesCat = category === "series" || category === "foreign_series" || category === "western_series";
    const cleanVaultRows = isWesternSeriesCat
      ? vaultData.rows.filter((x) => !isAsianSeriesSummary(x))
      : vaultData.rows;

    // Verified EgyWatch items for regional & dubbed categories (100% playable servers!)
    const rawVerifiedEw = !q
      ? getVerifiedEgyWatchCategory(category === "kdrama" ? "asian_series" : category)
      : [];
    const verifiedEwAll =
      category === "kdrama"
        ? rawVerifiedEw.filter((x: any) => String(x?.originalLanguage || "").toLowerCase() === "ko")
        : rawVerifiedEw;
    const verifiedEwFiltered = verifiedEwAll.filter((x) => {
      if (Number.isFinite(yearParam) && yearParam >= 1950 && yearParam <= 2035 && x.year !== yearParam) return false;
      if (genre && genre !== "الكل") {
        const gLow = genre.toLowerCase();
        if (!x.genres.some((g) => g.toLowerCase().includes(gLow)) && !x.categoryLabel.toLowerCase().includes(gLow)) return false;
      }
      return true;
    });
    const verifiedEwSorted =
      sortRaw === "rating"
        ? [...verifiedEwFiltered].sort((a, b) => (b.imdbRating || 0) - (a.imdbRating || 0))
        : sortRaw === "year"
          ? [...verifiedEwFiltered].sort((a, b) => (b.year || 0) - (a.year || 0))
          : verifiedEwFiltered;
    const ewPageSlice = verifiedEwSorted.slice((page - 1) * limit, page * limit);

    const isDubbedCat = category === "dubbed" || category === "dubbed_series";
    const useStrictVerifiedEw = !q && isDubbedCat;
    const orderedLists = q
      ? [cleanVaultRows, tmdbData.items, extItems]
      : useStrictVerifiedEw
        ? [ewPageSlice]
        : isPureRegionalCat
          ? [ewPageSlice.slice(0, 10), tmdbData.items, extItems, ewPageSlice]
          : [tmdbData.items, cleanVaultRows, extItems];
    const displayLists = q
      ? orderedLists.map((list) => list.map((x: any) => sanitizeFilmSummaryTitles(x)))
      : orderedLists.map((list) => filterDisplayableFilmSummaries(list));
    seedConfirmed(verifiedEwFiltered, "egyWatch-index");
    seedConfirmed(cleanVaultRows, "vault-live");
    seedConfirmed(extItems, "external-catalog");
    const mergedAll = deduplicateFilmSummaries(displayLists, undefined, limit).map((x) => ({
      ...x,
      posterUrl: typeof x.posterUrl === "string" ? x.posterUrl.replace(/\/t\/p\/(?:original|w1280|w780|w500)\//i, "/t/p/w342/") : x.posterUrl,
      backdropUrl: typeof x.backdropUrl === "string" ? x.backdropUrl.replace(/\/t\/p\/(?:original|w1280)\//i, "/t/p/w780/") : x.backdropUrl,
    }));
    const hasRichPages = !q && (extItems.length >= 6 || tmdbData.items.length >= 6);
    const estTotalPages = useStrictVerifiedEw
      ? Math.max(1, Math.ceil(verifiedEwSorted.length / limit))
      : Math.max(
          1,
          Math.ceil(vaultData.total / limit),
          tmdbData.totalPages,
          hasRichPages ? Math.max(page + 1, 25) : page,
        );

    const availFiltered = filterByAvailability(mergedAll, category);
    const merged = availFiltered.items;
    res.json({
      results: merged,
      availabilityHidden: availFiltered.hidden,
      page,
      totalPages: estTotalPages,
      totalResults: useStrictVerifiedEw
        ? verifiedEwSorted.length
        : Math.max(merged.length, vaultData.total + tmdbData.totalResults),
    });
  } catch (err: any) {
    res.status(500).json({ error: String(err?.message || err) });
  }
});

// ── 4. Search (Unified Vault + TopCinema + EgyDead, strictly deduped) ───────
router.get("/search", async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q || "").trim();
    const type = String(req.query.type || "multi");
    const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
    const limit = 24;
    const offset = (page - 1) * limit;

    if (!q) {
      res.json({ results: [], page: 1, totalPages: 1 });
      return;
    }

    const variants = normalizeArabicSearchVariants(q);
    const conditions: string[] = [
      "is_archived = FALSE",
      "has_live_server = TRUE",
      "media_type != 'animation'",
      "poster_url IS NOT NULL",
      "poster_url != ''",
      "poster_url NOT LIKE '%images.jpg%'",
    ];
    const params: any[] = [];

    if (type === "movie") {
      conditions.push(`tmdb_type = 'movie'`);
    } else if (type === "tv") {
      conditions.push(`tmdb_type = 'tv'`);
    }

    const orParts: string[] = [];
    for (const v of variants) {
      params.push(`%${v}%`);
      orParts.push(`title_ar ILIKE $${params.length} OR title_en ILIKE $${params.length}`);
    }
    if (orParts.length > 0) conditions.push(`(${orParts.join(" OR ")})`);
    const whereSql = `WHERE ${conditions.join(" AND ")}`;

    const typeFilter: "multi" | "movie" | "tv" = type === "movie" ? "movie" : type === "tv" ? "tv" : "multi";
    const [countRes, rowsRes, tmdbResults, extResults] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total FROM film_vault_titles ${whereSql}`, params),
      pool.query(
        `SELECT * FROM film_vault_titles ${whereSql}
         ORDER BY COALESCE(year, 2020) DESC, COALESCE(imdb_rating, 6.5) DESC, id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      ),
      searchTmdbCatalog(q, typeFilter, page).catch(() => []),
      page === 1 ? searchExternalCatalog(q, typeFilter, 24).catch(() => []) : Promise.resolve([]),
    ]);

    seedConfirmed(rowsRes.rows.map(rowToFilmSummary), "vault-live");
    seedConfirmed(extResults, "external-catalog");
    const merged = filterByAvailability(
      deduplicateFilmSummaries(
        [rowsRes.rows.map(rowToFilmSummary), tmdbResults, extResults].map((list) =>
          list.map((x: any) => sanitizeFilmSummaryTitles(x)),
        ),
        undefined,
        limit,
      ),
      "search",
    ).items;
    const total = Math.max(merged.length, Number(countRes.rows[0]?.total || 0) + tmdbResults.length);
    res.json({
      results: merged,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err: any) {
    res.status(500).json({ error: String(err?.message || err) });
  }
});

// ── 5. Full Detail (vault episodes + optional TMDB cast/trailer enrichment) ──
router.get("/detail", async (req: Request, res: Response) => {
  try {
    const rawId = Number.parseInt(String(req.query.id || "0"), 10);
    if (!rawId) {
      res.status(400).json({ error: "id is required" });
      return;
    }

    if (isExternalFilmId(rawId)) {
      const extDetail = await getExternalFilmDetail(rawId);
      if (!extDetail) {
        res.status(404).json({ error: "External title not found" });
        return;
      }
      if (extDetail.tmdbType === "tv") {
        try {
          const tmdbMatch = await resolveTmdbTvByTitle(extDetail.titleEn || extDetail.titleAr, extDetail.year);
          if (tmdbMatch) {
            extDetail.realTmdbId = tmdbMatch.tmdbId;
            if (tmdbMatch.posterUrl) extDetail.posterUrl = tmdbMatch.posterUrl;
            if (tmdbMatch.backdropUrl) extDetail.backdropUrl = tmdbMatch.backdropUrl;
            const mergedSeasons = mergeTvSeasons(extDetail.seasons || [], tmdbMatch.seasons, extDetail.posterUrl);
            if (mergedSeasons.length > 0) {
              extDetail.seasons = mergedSeasons;
              extDetail.durationOrSeasons = formatMergedSeriesDuration(mergedSeasons);
              const firstNum = mergedSeasons[0].seasonNumber || 1;
              const liveFirst = await fetchLiveTmdbSeason(tmdbMatch.tmdbId, firstNum, rawId);
              if (liveFirst?.episodes?.length) {
                extDetail.episodes = mergeSeasonEpisodes(
                  extDetail.episodes || [],
                  liveFirst.episodes,
                  rawId,
                  firstNum,
                  extDetail.backdropUrl || extDetail.posterUrl,
                );
              }
            }
          }
        } catch {}
      }
      // Attach real similar recommendations from cached home/category catalog
      try {
        const homeCat = await fetchExternalHomeCatalog();
        const poolList =
          extDetail.tmdbType === "tv"
            ? [...homeCat.foreignSeries, ...homeCat.arabicSeries, ...homeCat.turkishSeries]
            : [...homeCat.foreignMovies, ...homeCat.arabicMovies, ...homeCat.asianMovies];
        const recs = filterDisplayableFilmSummaries(poolList.filter((x) => x.id !== rawId)).slice(0, 10);
        extDetail.relations = recs.slice(0, 6);
        extDetail.recommendations = recs;
      } catch {}
      res.json(extDetail);
      return;
    }

    const verifiedEwItem = lookupVerifiedEgyWatchItem(rawId);
    if (verifiedEwItem && !decodeSyntheticTmdbId(rawId)) {
      if (verifiedEwItem.tmdbType === "movie" && verifiedEwItem.egyWatchId) {
        prewarmEgyWatchMovie(verifiedEwItem.egyWatchId);
      }
      const ewSeasonData =
        verifiedEwItem.tmdbType === "tv"
          ? await getEgyWatchSeriesSeasons(
              verifiedEwItem.egyWatchId,
              verifiedEwItem.egyWatchType === "anime" ? "anime" : "serie",
              rawId,
              1,
            ).catch(() => null)
          : null;
      res.json({
        ...verifiedEwItem,
        realTmdbId: verifiedEwItem.realTmdbId || null,
        runtimeMin: verifiedEwItem.tmdbType === "tv" ? 45 : 110,
        statusLabel: "متاح للمشاهدة",
        ageRating: "PG-13",
        director: "",
        productionCompany: "",
        imdbId: null,
        trailerYoutubeKey: null,
        cast: [],
        seasons: ewSeasonData?.seasons || [],
        episodes: ewSeasonData?.episodes || [],
        relations: [],
        recommendations: filterDisplayableFilmSummaries(
          getVerifiedEgyWatchCategory(
            verifiedEwItem.egyWatchType === "anime" ? "dubbed_series" : "arabic_series",
          ).filter((x) => x.id !== rawId),
        ).slice(0, 10),
      });
      return;
    }

        const decoded = decodeSyntheticTmdbId(rawId);
    const reqType: "movie" | "tv" = decoded?.tmdbType || (String(req.query.type || "movie") === "tv" ? "tv" : "movie");
    let titleRes = !decoded
      ? await pool.query(
          `SELECT * FROM film_vault_titles WHERE id = $1 AND tmdb_type = $2 AND is_archived = FALSE LIMIT 1`,
          [rawId, reqType],
        )
      : { rows: [] as any[] };
    if (titleRes.rows.length === 0) {
      const lookupTmdbId = decoded ? decoded.realTmdbId : rawId;
      titleRes = await pool.query(
        `SELECT * FROM film_vault_titles WHERE tmdb_id = $1 AND tmdb_type = $2 AND is_archived = FALSE ORDER BY has_live_server DESC, id DESC LIMIT 1`,
        [lookupTmdbId, reqType],
      );
    }

    const row = titleRes.rows[0];
    if (!row) {
      const liveDetail = await buildLiveTmdbFilmDetail(rawId, decoded ? decoded.realTmdbId : rawId, reqType);
      if (liveDetail) {
        res.json(liveDetail);
        return;
      }
      res.status(404).json({ error: "Title not found in vault" });
      return;
    }

    const summary = rowToFilmSummary(row);
    const isTv = summary.tmdbType === "tv";

    const [seasonsRes, tmdbExtra, recsRes] = await Promise.all([
      pool.query(
        `SELECT season_number, COUNT(*)::int AS ep_count
         FROM film_vault_episodes
         WHERE title_id = $1 AND is_archived = FALSE AND has_live_server = TRUE
         GROUP BY season_number
         ORDER BY season_number ASC`,
        [row.id],
      ),
      enrichDetailFromTmdb(row),
      pool.query(
        `SELECT * FROM film_vault_titles
         WHERE id != $1 AND is_archived = FALSE AND has_live_server = TRUE AND media_type = $2
         ORDER BY COALESCE(imdb_rating, 6.5) DESC, COALESCE(year, 2020) DESC
         LIMIT 10`,
        [row.id, row.media_type],
      ),
    ]);

    const effectiveRealTmdbId = tmdbExtra.tmdbId || (row.tmdb_id ? Number(row.tmdb_id) : null);
    const effectivePosterUrl = tmdbExtra.posterUrl || summary.posterUrl;
    const effectiveBackdropUrl = tmdbExtra.backdropUrl || summary.backdropUrl;

    const seasons = isTv
      ? mergeTvSeasons(seasonsRes.rows, tmdbExtra.seasons, effectivePosterUrl)
      : [];

    const firstSeasonNum = seasons[0]?.seasonNumber || 1;
    let episodes: any[] = [];

    if (!isTv) {
      episodes = [
        {
          id: `${row.id}-m-1`,
          seasonNumber: 1,
          episodeNumber: 1,
          titleAr: summary.titleAr,
          titleEn: summary.titleEn,
          overview: tmdbExtra.overviewAr || summary.overviewAr || "لا يوجد ملخص متوفر حالياً.",
          runtimeMin: tmdbExtra.runtimeMin,
          airDate: String(row.year || ""),
          stillUrl: effectiveBackdropUrl || effectivePosterUrl,
        },
      ];
    } else {
      const [epsRes, liveFirstSeason] = await Promise.all([
        pool.query(
          `SELECT id, season_number, episode_number, raw_title
           FROM film_vault_episodes
           WHERE title_id = $1 AND season_number = $2 AND is_archived = FALSE AND has_live_server = TRUE
           ORDER BY episode_number ASC`,
          [row.id, firstSeasonNum],
        ),
        effectiveRealTmdbId
          ? fetchLiveTmdbSeason(effectiveRealTmdbId, firstSeasonNum, row.id).catch(() => null)
          : Promise.resolve(null),
      ]);
      const vaultFirstEps = epsRes.rows.map((ep: any) => ({
        id: `${row.id}-s${ep.season_number}-e${ep.episode_number}`,
        seasonNumber: Number(ep.season_number),
        episodeNumber: Number(ep.episode_number),
        titleAr: `الحلقة ${ep.episode_number}`,
        titleEn: `Episode ${ep.episode_number}`,
        overview: "",
        runtimeMin: tmdbExtra.runtimeMin || 45,
        airDate: String(row.year || ""),
        stillUrl: effectiveBackdropUrl || effectivePosterUrl,
      }));
      episodes = mergeSeasonEpisodes(
        vaultFirstEps,
        liveFirstSeason?.episodes || [],
        row.id,
        firstSeasonNum,
        effectiveBackdropUrl || effectivePosterUrl,
      );
    }

    res.json({
      ...summary,
      ...(verifiedEwItem ? { egyWatchId: verifiedEwItem.egyWatchId, egyWatchType: verifiedEwItem.egyWatchType } : {}),
      realTmdbId: effectiveRealTmdbId,
      posterUrl: effectivePosterUrl,
      backdropUrl: effectiveBackdropUrl,
      overviewAr: tmdbExtra.overviewAr || summary.overviewAr || "لا يوجد ملخص متوفر حالياً.",
      runtimeMin: tmdbExtra.runtimeMin,
      durationOrSeasons: isTv ? formatMergedSeriesDuration(seasons) : formatDurationOrSeasons(row),
      statusLabel: isTv ? (seasons.length > 1 ? "مكتمل" : "متوفر") : "فيلم كامل",
      ageRating: tmdbExtra.ageRating,
      director: tmdbExtra.director,
      productionCompany: tmdbExtra.productionCompany,
      imdbId: tmdbExtra.imdbId,
      trailerYoutubeKey: tmdbExtra.trailerYoutubeKey,
      cast: tmdbExtra.cast,
      seasons,
      episodes: filterEpisodesByAvailability(episodes, isTv ? "tv" : "movie", rawId, 1).items,
      relations: filterDisplayableFilmSummaries(recsRes.rows.map(rowToFilmSummary)).slice(0, 6),
      recommendations: filterDisplayableFilmSummaries(recsRes.rows.map(rowToFilmSummary)),
    });
  } catch (err: any) {
    res.status(500).json({ error: String(err?.message || err) });
  }
});

// ── 6. Season Episodes ───────────────────────────────────────────────────────
router.get("/season", async (req: Request, res: Response) => {
  try {
    const id = Number.parseInt(String(req.query.id || "0"), 10);
    const season = Math.max(1, Number.parseInt(String(req.query.season || "1"), 10) || 1);
    if (!id) {
      res.status(400).json({ error: "id is required" });
      return;
    }

    if (isExternalFilmId(id)) {
      const extSeason = await getExternalSeasonEpisodes(id, season).catch(() => null);
      const extDetail = await getExternalFilmDetail(id).catch(() => null);
      let liveSeason: any = null;
      if (extDetail?.titleEn || extDetail?.titleAr) {
        const tmdbMatch = await resolveTmdbTvByTitle(extDetail.titleEn || extDetail.titleAr, extDetail.year).catch(() => null);
        if (tmdbMatch?.tmdbId) {
          liveSeason = await fetchLiveTmdbSeason(tmdbMatch.tmdbId, season, id).catch(() => null);
        }
      }
      const mergedEps = mergeSeasonEpisodes(
        extSeason?.episodes || [],
        liveSeason?.episodes || [],
        id,
        season,
        extDetail?.backdropUrl || extDetail?.posterUrl || null,
      );
      if (mergedEps.length === 0) {
        res.status(404).json({ error: "Season not found" });
        return;
      }
      res.json({
        seasonNumber: season,
        name: liveSeason?.name || extSeason?.name || `الموسم ${season}`,
        episodes: filterEpisodesByAvailability(mergedEps, "tv", id, season).items,
      });
      return;
    }

    const verifiedEwSeasonItem = lookupVerifiedEgyWatchItem(id);
    if (verifiedEwSeasonItem && !decodeSyntheticTmdbId(id)) {
      const ewSeasonData = await getEgyWatchSeriesSeasons(
        verifiedEwSeasonItem.egyWatchId,
        verifiedEwSeasonItem.egyWatchType === "anime" ? "anime" : "serie",
        id,
        season,
      ).catch(() => null);
      if (ewSeasonData && ewSeasonData.episodes.length > 0) {
        res.json({
          seasonNumber: season,
          name: `الموسم ${season}`,
          episodes: filterEpisodesByAvailability(ewSeasonData.episodes, "tv", id, season).items,
        });
        return;
      }
    }

    const decoded = decodeSyntheticTmdbId(id);
    let titleRes = !decoded
      ? await pool.query(
          `SELECT id, tmdb_id, title_en, title_ar, poster_url, backdrop_url, year FROM film_vault_titles WHERE id = $1 AND tmdb_type = 'tv' LIMIT 1`,
          [id],
        )
      : { rows: [] as any[] };
    if (titleRes.rows.length === 0) {
      const lookupTmdbId = decoded ? decoded.realTmdbId : id;
      titleRes = await pool.query(
        `SELECT id, tmdb_id, title_en, title_ar, poster_url, backdrop_url, year FROM film_vault_titles WHERE tmdb_id = $1 AND tmdb_type = 'tv' ORDER BY has_live_server DESC, id DESC LIMIT 1`,
        [lookupTmdbId],
      );
    }
    const tRow = titleRes.rows[0];
    const vaultTitleId = tRow?.id ? Number(tRow.id) : id;

    let realTmdbId: number | null = tRow?.tmdb_id
      ? Number(tRow.tmdb_id)
      : decoded
        ? decoded.realTmdbId
        : !tRow
          ? id
          : null;

    if (!realTmdbId && tRow && (tRow.title_en || tRow.title_ar)) {
      const matched = await resolveTmdbTvByTitle(String(tRow.title_en || tRow.title_ar), Number(tRow.year || 0)).catch(() => null);
      if (matched?.tmdbId) realTmdbId = matched.tmdbId;
    }

    const [epsRes, liveSeason] = await Promise.all([
      pool.query(
        `SELECT id, season_number, episode_number, raw_title
         FROM film_vault_episodes
         WHERE title_id = $1 AND season_number = $2 AND is_archived = FALSE AND has_live_server = TRUE
         ORDER BY episode_number ASC`,
        [vaultTitleId, season],
      ),
      realTmdbId ? fetchLiveTmdbSeason(realTmdbId, season, id).catch(() => null) : Promise.resolve(null),
    ]);

    const stillUrl = encodeMediaUrl(tRow?.backdrop_url) || encodeMediaUrl(tRow?.poster_url);
    const vaultEps = epsRes.rows.map((ep: any) => ({
      id: `${id}-s${ep.season_number}-e${ep.episode_number}`,
      seasonNumber: Number(ep.season_number),
      episodeNumber: Number(ep.episode_number),
      titleAr: `الحلقة ${ep.episode_number}`,
      titleEn: `Episode ${ep.episode_number}`,
      overview: "",
      runtimeMin: 45,
      airDate: String(tRow?.year || ""),
      stillUrl,
    }));

    const mergedEpisodes = mergeSeasonEpisodes(
      vaultEps,
      liveSeason?.episodes || [],
      id,
      season,
      stillUrl,
    );

    res.json({
      seasonNumber: season,
      name: liveSeason?.name || `الموسم ${season}`,
      episodes: filterEpisodesByAvailability(mergedEpisodes, "tv", id, season).items,
    });
  } catch (err: any) {
    res.status(500).json({ error: String(err?.message || err) });
  }
});

// ── 7. Schedule (recent real playable releases distributed across week days) ─
router.get("/schedule", async (_req: Request, res: Response) => {
  try {
    const [seriesRes, moviesRes] = await Promise.all([
      pool.query(
        `SELECT * FROM film_vault_titles
         WHERE is_archived = FALSE AND has_live_server = TRUE AND media_type = 'series'
         ORDER BY COALESCE(year, 2020) DESC, updated_at DESC
         LIMIT 14`,
      ),
      pool.query(
        `SELECT * FROM film_vault_titles
         WHERE is_archived = FALSE AND has_live_server = TRUE AND media_type IN ('movie', 'animation')
         ORDER BY COALESCE(year, 2020) DESC, updated_at DESC
         LIMIT 10`,
      ),
    ]);

    const seriesItems = seriesRes.rows.map((r: any, idx: number) => ({
      ...rowToFilmSummary(r),
      releaseDayIndex: idx % 7,
      scheduleNote: `${r.playable_episode_count || r.episode_count || 1} حلقة متاحة للمشاهدة`,
    }));

    const movieItems = moviesRes.rows.map((r: any, idx: number) => ({
      ...rowToFilmSummary(r),
      releaseDayIndex: (idx + 3) % 7,
      scheduleNote: r.year ? `إصدار ${r.year} · جاهز للبث` : "متاح للمشاهدة الآن",
    }));

    res.json({ items: filterDisplayableFilmSummaries([...seriesItems, ...movieItems]) });
  } catch (err: any) {
    res.status(500).json({ error: String(err?.message || err) });
  }
});

// ── 8. Real Moviztime/VidHLS Streaming Sources (SSE) & Resolve & Subtitles ───
router.get("/sources-stream", async (req: Request, res: Response) => {
  const tmdbId = Number.parseInt(String(req.query.tmdbId || "0"), 10);
  const type: "movie" | "tv" = String(req.query.type || "movie") === "tv" ? "tv" : "movie";
  const season = Math.max(1, Number.parseInt(String(req.query.season || "1"), 10) || 1);
  const ep = Math.max(1, Number.parseInt(String(req.query.ep || "1"), 10) || 1);

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const SERVER_CODES = ["NV", "VX", "HD", "NX", "PX", "SX", "FX", "LX", "MX", "RX", "DX", "ZX"];
  let _srvCodeSeq = 0;
  const sendEvent = (event: string, data: any) => {
    if (res.writableEnded) return;
    let payload = data;
    if (event === "source" && data && typeof data === "object") {
      const presetCode = typeof data.serverCode === "string" && /^[A-Z]{2}$/.test(data.serverCode) ? data.serverCode : null;
      const code = presetCode || SERVER_CODES[_srvCodeSeq % SERVER_CODES.length] || `S${_srvCodeSeq + 1}`;
      if (!presetCode) _srvCodeSeq++;
      const tier = String(data.tier || (/2160|4k|uhd/i.test(String(data.label || "")) ? "4K UHD" : /1080|fhd/i.test(String(data.label || "")) ? "1080p FHD" : "720p HD"));
      payload = {
        ...data,
        site: presetCode ? String(data.site || code.toLowerCase()) : code.toLowerCase(),
        label: `السيرفر ${code}`,
        tier,
      };
    }
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    sendEvent("status", { msg: "جاري تجهيز سيرفرات المشاهدة المباشرة..." });
    if (!tmdbId) {
      sendEvent("done", { ok: false, count: 0 });
      res.end();
      return;
    }

    const titleParam = String(req.query.title || "").trim();
    const clientExtract = String(req.query.clientExtract || "") === "1";

    // Unwrap any VPS proxy URL (/api/anime/hls-proxy or video-proxy) into a raw direct CDN URL + headers
    const toDirectOnlySource = (sObj: any): any | null => {
      if (!sObj || typeof sObj !== "object") return null;
      if (sObj.clientExtract?.embedUrl) return sObj;
      let rawUrl = String(sObj.url || sObj.directUrl || sObj.proxyUrl || "").trim();
      let refHeader = sObj.headers?.Referer || sObj.headers?.referer || "";
      const maybeProxy = String(sObj.proxyUrl || sObj.directUrl || rawUrl || "").trim();
      if (maybeProxy.includes("/api/anime/hls-proxy") || maybeProxy.includes("/api/anime/video-proxy") || maybeProxy.includes("/proxy/hls")) {
        try {
          const parsed = new URL(maybeProxy.startsWith("http") ? maybeProxy : `https://local.invalid${maybeProxy}`);
          const inner = parsed.searchParams.get("url");
          const innerRef = parsed.searchParams.get("ref") || parsed.searchParams.get("referer");
          if (inner && inner.startsWith("http")) rawUrl = inner;
          if (innerRef && !refHeader) refHeader = innerRef;
        } catch {}
      }
      rawUrl = unwrapThirdPartyProxyUrl(rawUrl);
      if (!rawUrl.startsWith("http") || rawUrl.includes("/api/anime/hls-proxy") || rawUrl.includes("/api/anime/seg-proxy") || rawUrl.includes("/api/anime/video-proxy")) {
        return null;
      }
      const nextHeaders: Record<string, string> = {
        ...(sObj.headers && typeof sObj.headers === "object" ? sObj.headers : {}),
      };
      if (!nextHeaders["User-Agent"]) nextHeaders["User-Agent"] = BROWSER_UA;
      if (refHeader && !nextHeaders.Referer) nextHeaders.Referer = refHeader;
      const tier = /2160|4k/i.test(String(sObj.tier || sObj.label || ""))
        ? "4K UHD"
        : /1080|fhd/i.test(String(sObj.tier || sObj.label || ""))
          ? "1080p FHD"
          : "720p HD";
      const isHls = sObj.type === "hls" || rawUrl.includes(".m3u8") || rawUrl.includes("/hls/");
      let decodedRaw = rawUrl;
      try { decodedRaw = decodeURIComponent(rawUrl); } catch { /* keep raw */ }
      const isMkv = sObj.directType === "mkv" || sObj.type === "mkv" || /\.mkv(?:[?#&]|$)/i.test(decodedRaw);
      const cleaned: any = {
        ...sObj,
        label: tier,
        tier,
        url: rawUrl,
        directUrl: rawUrl,
        isEmbed: false,
        type: isHls ? "hls" : isMkv ? "mkv" : sObj.type || "mp4",
        directType: isHls ? "hls" : isMkv ? "mkv" : sObj.directType || sObj.type || "mp4",
        headers: nextHeaders,
      };
      delete cleaned.proxyUrl;
      return cleaned;
    };

    if (isExternalFilmId(tmdbId)) {
      sendEvent("status", { msg: "جاري تجهيز سيرفرات المشاهدة المباشرة..." });
      let emittedExt = 0;
      await resolveExternalFilmStreams({
        id: tmdbId,
        type,
        season,
        ep,
        titleHint: titleParam,
        clientExtract,
        onSource: (sObj) => {
          const direct = toDirectOnlySource(sObj);
          if (!direct) return;
          sendEvent("source", direct);
          emittedExt++;
        },
      });
      if (emittedExt > 0) recordAvailability({ type, id: tmdbId, season, episode: ep, hasServers: true, count: emittedExt, source: "server-stream" });
      sendEvent("done", { ok: emittedExt > 0, count: emittedExt });
      res.end();
      return;
    }

    // Resolve EgyWatch & TMDB metadata synchronously FIRST so `meta` emits in <5ms
    // and EgyWatch never waits behind Vault DB / Moviztime / TMDB / Telegram!
    const decodedId = decodeSyntheticTmdbId(tmdbId);
    const verifiedEw = lookupVerifiedEgyWatchItem(tmdbId);
    const skipServerEw = String(req.query.skipServerEw || "") === "1";
    const ewDirectAll = String(req.query.ewDirectAll || "") === "1";
    const ewIdParam = Number.parseInt(String(req.query.ewId || "0"), 10) || verifiedEw?.egyWatchId || 0;
    const ewTypeParam = (String(req.query.ewType || "").trim() || verifiedEw?.egyWatchType || "") as "movie" | "serie" | "anime" | "";
    const preferDubbed = String(req.query.preferDubbed || "") === "1" || ewTypeParam === "anime" || verifiedEw?.audioLabel === "مدبلج عربي";
    const titleArParam = String(req.query.titleAr || verifiedEw?.titleAr || titleParam || "").trim();
    const origLangParam = String(req.query.origLang || verifiedEw?.originalLanguage || "").trim().toLowerCase();
    const isRegionalEwOnly =
      preferDubbed ||
      ewTypeParam === "anime" ||
      ["ar", "tr", "hi", "ta", "te", "ml"].includes(origLangParam) ||
      Boolean(
        verifiedEw &&
          !["en", "fr", "es", "de", "it", "pt"].includes(String(verifiedEw.originalLanguage || "").toLowerCase()),
      );

    let effectiveRealTmdbId = resolveEffectiveRealTmdbId(
      tmdbId,
      decodedId?.realTmdbId,
      null,
      verifiedEw?.realTmdbId,
      false,
    );
    let effectiveTitleEn = verifiedEw?.titleEn || titleParam;

    if (effectiveRealTmdbId || verifiedEw || ewIdParam) {
      sendEvent("meta", {
        realTmdbId: effectiveRealTmdbId,
        titleEn: effectiveTitleEn,
        egyWatchId: ewIdParam || verifiedEw?.egyWatchId || null,
        egyWatchType: ewTypeParam || verifiedEw?.egyWatchType || null,
        preferDubbed,
      });
    }

    let emitted = 0;
    const emittedKeys = new Set<string>();
    const emitSourceOnce = (sObj: any) => {
      const key = String(sObj?.clientExtract?.embedUrl || sObj?.directUrl || sObj?.url || "");
      if (key && emittedKeys.has(key)) return false;
      if (key) emittedKeys.add(key);
      sendEvent("source", sObj);
      emitted++;
      return true;
    };
    const parallelTasks: Array<Promise<unknown>> = [];

    // 1) Telegram cached film sources (fast DB lookup — runs in parallel)
    parallelTasks.push(
      getTelegramFilmSources({
        tmdbId: effectiveRealTmdbId || tmdbId,
        title: effectiveTitleEn,
        season,
        ep,
      })
        .then((tgFilmSources) => {
          for (const s of tgFilmSources) {
            if (!res.writableEnded) {
              sendEvent("source", s);
              emitted++;
            }
          }
        })
        .catch(() => {}),
    );

    // 2) VPS EgyWatch extraction:
    // - New Android OTA sends ewDirectAll=1: phone extracts ALL 5 codes (TK, EG, EB, UQ, VS) directly
    //   with matching Chrome/124 UA (0% VPS bandwidth, 50-370x faster segments!), so VPS skips duplicate work.
    // - Older clients / iOS send skipServerEw=1 without ewDirectAll: VPS extracts only uaBound hosts.
    // - Fallback / web sends skipServerEw=0: VPS extracts all EgyWatch servers.
    if (!ewDirectAll) {
      parallelTasks.push(
        Promise.race([
          resolveEgyWatchStreams({
            tmdbId: effectiveRealTmdbId,
            tmdbType: type,
            titleAr: titleArParam,
            titleEn: effectiveTitleEn,
            year: Number.parseInt(String(req.query.year || "0"), 10) || verifiedEw?.year || 0,
            season,
            ep,
            preferDubbed,
            egyWatchId: ewIdParam || null,
            egyWatchType: ewTypeParam || null,
            uaBoundOnly: skipServerEw,
            onSource: (ewSrc) => {
              if (!res.writableEnded) {
                sendEvent("source", ewSrc);
                emitted++;
              }
            },
          }).catch(() => 0),
          new Promise((r) => setTimeout(r, 4800)),
        ]),
      );
    }

    // 2b) Drama/regional/asian: external sources (TopCinema/EgyDead/Laroza)
    // and ArabSeed run IN PARALLEL from the start, not in the tail after
    // every other provider settles. ArabSeed covers kdrama/Turkish/Arabic
    // where EgyWatch stock is thin; it only emits phone-extraction
    // descriptors (no VPS video traffic). Matching uses the real English
    // TMDB title when the client sent the original/Arabic title instead.
    const isDramaRegional =
      isRegionalEwOnly || ["ko", "ja", "zh", "th"].includes(origLangParam);
    let dramaExternalStarted = false;
    if (isDramaRegional) {
      dramaExternalStarted = true;
      parallelTasks.push(
        (async () => {
          let titleEnReal = effectiveTitleEn;
          if (
            effectiveRealTmdbId &&
            (["ko", "tr", "ja", "zh", "th"].includes(origLangParam) ||
              !/[A-Za-z]{2,}/.test(titleEnReal || ""))
          ) {
            const en = await resolveTmdbTitleEn(effectiveRealTmdbId, type).catch(() => "");
            if (en) titleEnReal = en;
          }
          const hints: string[] = [];
          for (const h of [titleEnReal, titleParam, titleArParam]) {
            const cleanH = String(h || "").trim();
            if (cleanH && !hints.some((x) => x.toLowerCase() === cleanH.toLowerCase())) hints.push(cleanH);
          }
          // ArabSeed posts often carry the English title even for Arabic
          // works ("The Voice Kids الموسم الثالث"), so always include the
          // English variant, stripped of a parenthetical subtitle
          // ("The Voice Kids (Ahla Sawt)" -> "The Voice Kids").
          const titleEnBare = String(titleEnReal || "")
            .replace(/\s*\([^)]*\)\s*/g, " ")
            .replace(/\s{2,}/g, " ")
            .trim();
          const arabSeedQueries = origLangParam === "ar" || origLangParam === "tr"
            ? [titleArParam, titleEnBare, titleEnReal, titleParam]
            : [titleEnBare, titleEnReal, titleArParam, titleParam];
          const emitExtra = (sObj: any) => {
            const direct = toDirectOnlySource(sObj);
            if (direct && !res.writableEnded) emitSourceOnce(direct);
          };
          const extraQueries = [titleArParam, titleEnBare, titleEnReal, titleParam].filter(Boolean);
          const enableDramaExtras =
            type === "tv" &&
            (origLangParam === "tr" || origLangParam === "ar" || ["ko", "ja", "zh", "th"].includes(origLangParam));
          // Run ALL drama providers in parallel from t=0 (no 3-stage waterfall),
          // streaming each server via SSE as soon as it resolves.
          await Promise.allSettled([
            Promise.race([
              resolveArabSeedFilmStreams({
                queries: arabSeedQueries,
                type,
                season,
                ep,
                clientExtract,
                onSource: emitExtra,
              }).catch(() => []),
              new Promise((r) => setTimeout(r, 7000)),
            ]),
            ...hints.slice(0, 2).map((hint) =>
              Promise.race([
                resolveExternalFilmStreams({
                  id: 0,
                  type,
                  season,
                  ep,
                  titleHint: hint,
                  clientExtract,
                  onSource: emitExtra,
                }).catch(() => []),
                new Promise((r) => setTimeout(r, 9000)),
              ]),
            ),
            ...(enableDramaExtras && origLangParam === "tr"
              ? [Promise.race([
                  resolveEseekFilmStreams({ queries: extraQueries, season, ep, clientExtract, onSource: emitExtra }).catch(() => []),
                  new Promise((r) => setTimeout(r, 8500)),
                ])]
              : []),
            ...(enableDramaExtras && ["ko", "ja", "zh", "th"].includes(origLangParam)
              ? [Promise.race([
                  resolveAsia2TvFilmStreams({ queries: extraQueries, season, ep, clientExtract, onSource: emitExtra }).catch(() => []),
                  new Promise((r) => setTimeout(r, 10000)),
                ])]
              : enableDramaExtras
                ? [Promise.race([
                    resolveAlooyFilmStreams({ queries: extraQueries, season, ep, clientExtract, onSource: emitExtra }).catch(() => []),
                    new Promise((r) => setTimeout(r, 8500)),
                  ])]
                : []),
            ...(enableDramaExtras
              ? [Promise.race([
                  resolveAkwamFilmStreams({ queries: extraQueries, season, ep, clientExtract, onSource: emitExtra }).catch(() => []),
                  new Promise((r) => setTimeout(r, 10000)),
                ])]
              : []),
          ]);
        })(),
      );
    }

    // 2c) Castle direct CDN server (CS) — original audio + external Arabic subs (fast parallel, never delays done)
    const canUseCastle = !preferDubbed && origLangParam !== "ar" && origLangParam !== "tr";
    let castleRan = false;
    const runCastle = async (titleForCastle: string) => {
      if (!canUseCastle || castleRan || res.writableEnded) return;
      if (!titleForCastle || !/[A-Za-z0-9]{2,}/.test(titleForCastle)) return;
      castleRan = true;
      await Promise.race([
        resolveCastleFilmStreams({
          title: titleForCastle,
          type,
          season,
          ep,
          year: verifiedEw?.year,
          origLang: origLangParam,
          onSource: (cSrc) => {
            if (!res.writableEnded) emitSourceOnce(cSrc);
          },
        }).catch(() => []),
        new Promise((r) => setTimeout(r, 6500)),
      ]);
    };
    if (canUseCastle && effectiveTitleEn && /[A-Za-z0-9]{2,}/.test(effectiveTitleEn)) {
      parallelTasks.push(runCastle(effectiveTitleEn));
    }

    // 3) Western/Foreign titles ONLY: run Vault + TMDB title resolution + Multi-CDN in parallel
    // (Skipped completely on Arabic/Turkish/Dubbed/Indian titles!)
    if (!isRegionalEwOnly) {
      const runMultiCdn = async (titleForCdn: string, realIdForCdn: number | null) => {
        if (!titleForCdn || res.writableEnded) return;
        // Partial acceptance: Multi-CDN providers can take well over the old
        // 3.5s whole-stream cap, which discarded everything that had not
        // arrived yet. Allow up to 9s overall, but once at least one source
        // has been emitted, stop after 2.5s of silence and keep the partial
        // result instead of holding the done event hostage.
        const controller = new AbortController();
        const overallTimer = setTimeout(() => controller.abort(), 3_500);
        let idleTimer: ReturnType<typeof setTimeout> | null = null;
        let multiEmitted = 0;
        const armIdle = () => {
          if (idleTimer) clearTimeout(idleTimer);
          if (multiEmitted > 0) idleTimer = setTimeout(() => controller.abort(), 1_500);
        };
        try {
          const port = Number(process.env.PORT || 5000);
          const qs = new URLSearchParams({
            tmdbId: String(realIdForCdn || ""),
            type,
            season: String(season),
            ep: String(ep),
            title: titleForCdn,
            mobile: "1",
          });
          const up = await fetch(`http://127.0.0.1:${port}/api/animation/sources-stream?${qs.toString()}`, {
            // Internal server-to-server call: x-internal only (trusted from
            // localhost). Client identity headers made the version gate
            // reject this as an old Anime app (1.0.10 < 1.0.12) with a
            // silent 403, so Multi-CDN never contributed any server.
            headers: { "x-internal": "1" },
            signal: controller.signal,
          });
          if (up.ok && up.body) {
            const reader = up.body.getReader();
            const dec = new TextDecoder();
            let buf = "";
            while (true) {
              armIdle();
              const { done, value } = await reader.read();
              if (done) break;
              buf += dec.decode(value, { stream: true });
              const blocks = buf.split("\n\n");
              buf = blocks.pop() || "";
              for (const blk of blocks) {
                const evMatch = blk.match(/^event:\s*(\S+)/m);
                const dtMatch = blk.match(/^data:\s*(.+)$/m);
                if (evMatch?.[1] === "source" && dtMatch?.[1]) {
                  try {
                    const sObj = JSON.parse(dtMatch[1]);
                    if (sObj && (sObj.url || sObj.directUrl || sObj.proxyUrl) && !/dahmer/i.test(String(sObj.label || sObj.site || ""))) {
                      const direct = toDirectOnlySource(sObj);
                      if (direct && !res.writableEnded) {
                        sendEvent("source", direct);
                        emitted++;
                        multiEmitted++;
                        if (multiEmitted >= 12) controller.abort();
                      }
                    }
                  } catch {}
                }
              }
            }
          } else {
            console.warn(`[film] Multi-CDN upstream not ok: status=${up.status} title="${titleForCdn}" tmdbId=${realIdForCdn ?? ""}`);
          }
        } catch (err) {
          if (multiEmitted > 0) {
            console.log(`[film] Multi-CDN partial accepted: ${multiEmitted} sources title="${titleForCdn}" tmdbId=${realIdForCdn ?? ""}`);
          } else {
            console.warn(`[film] Multi-CDN failed: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)} title="${titleForCdn}" tmdbId=${realIdForCdn ?? ""}`);
          }
        } finally {
          clearTimeout(overallTimer);
          if (idleTimer) clearTimeout(idleTimer);
        }
      };

      const hasLatinTitleNow = Boolean(effectiveTitleEn && /[A-Za-z]{2,}/.test(effectiveTitleEn));
      if (hasLatinTitleNow) {
        parallelTasks.push(runMultiCdn(effectiveTitleEn, effectiveRealTmdbId));
      }

      parallelTasks.push(
        (async () => {
          try {
            const resolved = await Promise.race([
              resolveEpisodeFromVault(tmdbId, type, season, ep).catch(() => ({ sources: [], tracks: [], tmdbId: null, titleEn: "" })),
              new Promise<{ sources: any[]; tracks: any[]; tmdbId: null; titleEn: string }>((r) =>
                setTimeout(() => r({ sources: [], tracks: [], tmdbId: null, titleEn: "" }), 4500),
              ),
            ]);
            const nextRealId = resolveEffectiveRealTmdbId(
              tmdbId,
              decodedId?.realTmdbId,
              resolved.tmdbId,
              verifiedEw?.realTmdbId,
              false,
            );
            let nextTitleEn = resolved.titleEn || effectiveTitleEn;
            if (nextRealId && (!nextTitleEn || !/[A-Za-z]{2,}/.test(nextTitleEn))) {
              const tmdbEn = await resolveTmdbTitleEn(nextRealId, type).catch(() => "");
              if (tmdbEn) nextTitleEn = tmdbEn;
            }
            if (nextRealId && nextRealId !== effectiveRealTmdbId) {
              effectiveRealTmdbId = nextRealId;
              sendEvent("meta", {
                realTmdbId: effectiveRealTmdbId,
                titleEn: nextTitleEn,
                egyWatchId: ewIdParam || verifiedEw?.egyWatchId || null,
                egyWatchType: ewTypeParam || verifiedEw?.egyWatchType || null,
                preferDubbed,
              });
            }
            if (nextTitleEn) effectiveTitleEn = nextTitleEn;
            for (const src of resolved.sources) {
              if (!res.writableEnded) {
                sendEvent("source", src);
                emitted++;
              }
            }
            if (!hasLatinTitleNow && nextTitleEn && /[A-Za-z]{2,}/.test(nextTitleEn)) {
              await Promise.allSettled([
                runMultiCdn(nextTitleEn, effectiveRealTmdbId),
                runCastle(nextTitleEn),
              ]);
            }
          } catch {}
        })(),
      );
    }

    if (parallelTasks.length > 0) {
      await Promise.allSettled(parallelTasks);
    }

    // Bonus live streams from TopCinema, EgyDead & Laroza (including Korean/Turkish/Arabic titles!) if fewer than 4 servers
    const streamHints: string[] = [];
    for (const h of [effectiveTitleEn, titleParam, titleArParam]) {
      const cleanH = String(h || "").trim();
      if (cleanH && !streamHints.some((x) => x.toLowerCase() === cleanH.toLowerCase())) {
        streamHints.push(cleanH);
      }
    }
    if (!dramaExternalStarted && emitted < 4 && streamHints.length > 0) {
      // Cap the bonus tail so a slow provider cannot hold the done event
      // (and the scanning indicator) hostage after servers already showed.
      await Promise.race([
        Promise.allSettled(
        streamHints.slice(0, 2).map((hint) =>
          resolveExternalFilmStreams({
            id: 0,
            type,
            season,
            ep,
            titleHint: hint,
            clientExtract,
            onSource: (sObj) => {
              const direct = toDirectOnlySource(sObj);
              if (direct && emitted < 8) emitSourceOnce(direct);
            },
          }).catch(() => []),
        )),
        new Promise((r) => setTimeout(r, 3500)),
      ]);
    }
    if (emitted > 0) recordAvailability({ type, id: tmdbId, season, episode: ep, hasServers: true, count: emitted, source: "server-stream" });
    sendEvent("done", { ok: true, count: emitted });
    res.end();
  } catch (err: any) {
    sendEvent("status", { msg: `تعذر جلب السيرفرات: ${err?.message || "خطأ غير متوقع"}` });
    sendEvent("done", { ok: false, count: 0 });
    if (!res.writableEnded) res.end();
  }
});

// Client scan outcome report: the app knows the final merged server count
// after phone extraction settles. Two separated empty reports hide a title.
router.post("/availability/report", async (req: Request, res: Response) => {
  try {
    const id = Number.parseInt(String(req.body?.id || "0"), 10);
    const type = String(req.body?.type || "movie") === "tv" ? "tv" : "movie";
    const season = Math.max(1, Number.parseInt(String(req.body?.season || "1"), 10) || 1);
    const episode = Math.max(1, Number.parseInt(String(req.body?.episode || "1"), 10) || 1);
    const count = Math.max(0, Number.parseInt(String(req.body?.count || "0"), 10) || 0);
    if (!id) {
      res.status(400).json({ error: "id is required" });
      return;
    }
    recordAvailability({ type, id, season, episode, hasServers: count > 0, count, source: "client" });
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: String(err?.message || err) });
  }
});

router.get("/availability-stats", (_req: Request, res: Response) => {
  res.json(availabilityStats());
});

router.post("/source-resolve", async (req: Request, res: Response) => {
  try {
    const tmdbId = Number.parseInt(String(req.body?.tmdbId || "0"), 10);
    const type: "movie" | "tv" = String(req.body?.type || "movie") === "tv" ? "tv" : "movie";
    const season = Math.max(1, Number.parseInt(String(req.body?.season || "1"), 10) || 1);
    const ep = Math.max(1, Number.parseInt(String(req.body?.ep || "1"), 10) || 1);

    if (!tmdbId) {
      res.status(400).json({ error: "tmdbId is required" });
      return;
    }

    if (isExternalFilmId(tmdbId)) {
      const extSources = await resolveExternalFilmStreams({
        id: tmdbId,
        type,
        season,
        ep,
        titleHint: String(req.body?.title || "").trim(),
      });
      if (!extSources.length) {
        res.status(404).json({ error: "No playable source found" });
        return;
      }
      res.json(extSources[0]);
      return;
    }

    const resolved = await resolveEpisodeFromVault(tmdbId, type, season, ep);
    if (resolved.sources.length > 0) {
      res.json(resolved.sources[0]);
      return;
    }
    if (resolved.titleEn) {
      const extFallback = await resolveExternalFilmStreams({
        id: 0,
        type,
        season,
        ep,
        titleHint: resolved.titleEn,
      });
      if (extFallback.length > 0) {
        res.json(extFallback[0]);
        return;
      }
    }
    res.status(404).json({ error: "No playable source found" });
  } catch (err: any) {
    res.status(502).json({ error: String(err?.message || err) });
  }
});

const SUB_PROXY_ALLOWED_HOSTS = [
  "opensubtitles.org",
  "opensubtitles.com",
  "subdl.com",
  "subtitlecat.com",
  "bhcxy.com",
  "hwnou.com",
  "aoneroom.com",
  "movieboxhd.net",
  "hakunaymatata.com",
  "wyzie.io",
  "jsdelivr.net",
  "strem.io",
  "subsource.net",
];

const _subVttCache = new Map<string, { vtt: string; ts: number }>();
const SUB_VTT_CACHE_TTL_MS = 30 * 60_000;

function isAllowedSubtitleProxyUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const host = u.hostname.toLowerCase();
    return SUB_PROXY_ALLOWED_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

function decodeSubtitleBytes(buf: Buffer): string {
  let raw = buf;
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    try {
      raw = zlib.gunzipSync(raw);
    } catch {
      // keep original bytes
    }
  }
  // Strip UTF-8 BOM if present
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    raw = raw.subarray(3);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    try {
      return new TextDecoder("windows-1256").decode(raw);
    } catch {
      return raw.toString("utf8");
    }
  }
}

function srtOrVttToCleanVtt(text: string): string {
  return cleanSubtitleTextToVtt(text);
}

function wrapSubtitleUrlForProxy(rawUrl: string): string {
  const u = String(rawUrl || "").trim();
  if (!u || u.startsWith("/api/")) return u;
  if (isAllowedSubtitleProxyUrl(u)) {
    return `/api/film/sub-vtt?u=${encodeURIComponent(u)}`;
  }
  return u;
}

router.get("/sub-vtt", async (req: Request, res: Response) => {
  try {
    const rawUrl = String(req.query.u || "").trim();
    if (!rawUrl || !isAllowedSubtitleProxyUrl(rawUrl)) {
      res.status(400).type("text/plain").send("Invalid subtitle source");
      return;
    }
    const cached = _subVttCache.get(rawUrl);
    if (cached && Date.now() - cached.ts < SUB_VTT_CACHE_TTL_MS) {
      res.setHeader("Cache-Control", "public, max-age=1800");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.type("text/vtt; charset=utf-8").send(cached.vtt);
      return;
    }
    const up = await fetch(rawUrl, {
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "text/vtt, text/plain, */*",
      },
      signal: AbortSignal.timeout(7000),
    });
    if (!up.ok) {
      res.status(502).type("text/plain").send("Subtitle upstream error");
      return;
    }
    const arr = await up.arrayBuffer();
    if (arr.byteLength > 2 * 1024 * 1024) {
      res.status(413).type("text/plain").send("Subtitle too large");
      return;
    }
    const decoded = decodeSubtitleBytes(Buffer.from(arr));
    const vtt = srtOrVttToCleanVtt(decoded);
    if (!vtt || !vtt.includes("-->")) {
      res.status(422).type("text/plain").send("Empty subtitle");
      return;
    }
    _subVttCache.set(rawUrl, { vtt, ts: Date.now() });
    if (_subVttCache.size > 200) {
      const oldest = _subVttCache.keys().next().value;
      if (oldest) _subVttCache.delete(oldest);
    }
    res.setHeader("Cache-Control", "public, max-age=1800");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.type("text/vtt; charset=utf-8").send(vtt);
  } catch {
    res.status(504).type("text/plain").send("Subtitle timeout");
  }
});

const _imdbIdCache = new Map<string, { imdbId: string | null; ts: number }>();
const IMDB_CACHE_TTL_MS = 24 * 3_600_000;

async function resolveImdbIdFromTmdb(tmdbId: number, type: "movie" | "tv"): Promise<string | null> {
  if (!tmdbId || tmdbId <= 0) return null;
  const key = `${type}:${tmdbId}`;
  const cached = _imdbIdCache.get(key);
  if (cached && Date.now() - cached.ts < IMDB_CACHE_TTL_MS) return cached.imdbId;
  try {
    const data = await tmdbFetchOptional(`/${type}/${tmdbId}/external_ids`, "en");
    const imdbId = typeof data?.imdb_id === "string" && /^tt\d+$/.test(data.imdb_id.trim())
      ? data.imdb_id.trim()
      : null;
    _imdbIdCache.set(key, { imdbId, ts: Date.now() });
    if (_imdbIdCache.size > 2000) {
      const oldest = _imdbIdCache.keys().next().value;
      if (oldest) _imdbIdCache.delete(oldest);
    }
    return imdbId;
  } catch {
    return null;
  }
}

async function fetchStremioOpenSubtitles(
  tmdbId: number,
  type: "movie" | "tv",
  season: number,
  ep: number,
): Promise<SubTrack[]> {
  try {
    const imdbId = await resolveImdbIdFromTmdb(tmdbId, type);
    if (!imdbId) return [];
    const stremioType = type === "tv" ? "series" : "movie";
    const idSpec = type === "tv" ? `${imdbId}:${season}:${ep}` : imdbId;
    const url = `https://opensubtitles-v3.strem.io/subtitles/${stremioType}/${encodeURIComponent(idSpec)}.json`;
    const r = await fetch(url, {
      headers: { "User-Agent": BROWSER_UA, Accept: "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) return [];
    const j = (await r.json()) as {
      subtitles?: Array<{
        url?: string;
        lang?: string;
        subtitleFileName?: string;
        movieReleaseName?: string;
        releaseGroup?: string;
        releaseOther?: string;
        fpsMilli?: number;
      }>;
    };
    const rows = Array.isArray(j?.subtitles) ? j.subtitles : [];
    const out: SubTrack[] = [];
    const arRanked = rankStremioSubtitles(
      rows.filter((s) => s?.url && /^(ara|ar)$/i.test(String(s.lang || ""))),
    ).slice(0, 5);
    const enRanked = rankStremioSubtitles(
      rows.filter((s) => s?.url && /^(eng|en)$/i.test(String(s.lang || ""))),
    ).slice(0, 2);
    arRanked.forEach((entry, i) => {
      const tag = entry.tier === "web" ? "WEB-DL" : entry.tier === "cam" ? "نسخة بديلة" : "متزامن";
      out.push({
        id: `ar-stremio-${entry.tier}-${i}`,
        lang: "ar",
        label: `عربي · ${tag} ${i + 1}`,
        url: String(entry.row.url),
      });
    });
    enRanked.forEach((entry, i) => {
      out.push({
        id: `en-stremio-${entry.tier}-${i}`,
        lang: "en",
        label: i === 0 ? "إنجليزي · متزامن" : `إنجليزي · متزامن ${i + 1}`,
        url: String(entry.row.url),
      });
    });
    return out;
  } catch {
    return [];
  }
}

router.get("/subtitle-tracks", async (req: Request, res: Response) => {
  try {
    const tmdbId = Number.parseInt(String(req.query.tmdbId || "0"), 10);
    const type: "movie" | "tv" = String(req.query.type || "movie") === "tv" ? "tv" : "movie";
    const season = Math.max(1, Number.parseInt(String(req.query.season || "1"), 10) || 1);
    const ep = Math.max(1, Number.parseInt(String(req.query.ep || "1"), 10) || 1);
    const titleParam = String(req.query.title || "").trim();

    const decoded = tmdbId > 0 ? decodeSyntheticTmdbId(tmdbId) : null;
    const verifiedEw = tmdbId > 0 ? lookupVerifiedEgyWatchItem(tmdbId) : null;
    const preRealTmdbId = decoded?.realTmdbId ?? verifiedEw?.realTmdbId ?? null;
    const effectiveType: "movie" | "tv" = decoded?.tmdbType || type;

    let tracks: SubTrack[] = [];
    let lookupTitle = verifiedEw?.titleEn || titleParam;
    let realTmdbId: number | null = preRealTmdbId;

    const vaultPromise = tmdbId > 0
      ? Promise.race([
          resolveEpisodeFromVault(tmdbId, type, season, ep).catch(() => null),
          new Promise<null>((r) => setTimeout(() => r(null), 3000)),
        ])
      : Promise.resolve(null);

    const resolved = await vaultPromise;
    if (resolved) {
      tracks.push(...resolved.tracks);
      if (resolved.titleEn) lookupTitle = resolved.titleEn;
      if (resolved.tmdbId) realTmdbId = resolved.tmdbId;
    }
    if (!realTmdbId && tmdbId > 0 && !decoded && !isExternalFilmId(tmdbId) && !resolved?.vaultId) {
      realTmdbId = tmdbId;
    }

    if (realTmdbId || lookupTitle) {
      const port = Number(process.env.PORT || 5000);
      const qs = new URLSearchParams({
        tmdbId: String(realTmdbId || ""),
        type: effectiveType,
        season: String(season),
        ep: String(ep),
        title: lookupTitle,
      });
      const [stremioTracks, animTracks] = await Promise.all([
        realTmdbId ? fetchStremioOpenSubtitles(realTmdbId, effectiveType, season, ep) : Promise.resolve([] as SubTrack[]),
        fetch(`http://127.0.0.1:${port}/api/animation/subtitle-tracks?${qs.toString()}`, {
          headers: { "x-internal": "1" },
          signal: AbortSignal.timeout(4500),
        })
          .then(async (subRes) => {
            if (!subRes.ok) return [] as SubTrack[];
            const data = (await subRes.json()) as { tracks?: SubTrack[] };
            return Array.isArray(data?.tracks) ? data.tracks : [];
          })
          .catch(() => [] as SubTrack[]),
      ]);
      tracks.push(...stremioTracks, ...animTracks);
    }

    const seenUrls = new Set<string>();
    const deduped = tracks
      .filter((t) => {
        const id = String(t?.id || "");
        if (id === "ar-kitsunekko" || id === "ar-animeday-gh") return false;
        const u = String(t?.url || "").trim();
        if (!u || seenUrls.has(u)) return false;
        seenUrls.add(u);
        return true;
      })
      .map((t) => ({
        ...t,
        url: wrapSubtitleUrlForProxy(t.url),
      }));

    const arPriority = (t: SubTrack): number => filmArabicTrackPriority(t);
    deduped.sort((a, b) => {
      const aAr = a.lang === "ar";
      const bAr = b.lang === "ar";
      if (aAr && bAr) return arPriority(a) - arPriority(b);
      if (aAr !== bAr) return aAr ? -1 : 1;
      return 0;
    });

    res.json({ tracks: deduped });
  } catch (err: any) {
    res.json({ tracks: [], error: String(err?.message || err) });
  }
});

// ── 9. Real HLS -> MP4 Download Converter (with Range + Single-Flight Cache) ─
const FILM_DL_CACHE_DIR = "/tmp/nova-film-dl-cache";
const _filmDlInFlight = new Map<string, Promise<string>>();

function cleanupFilmDlCache() {
  try {
    if (!fs.existsSync(FILM_DL_CACHE_DIR)) return;
    const now = Date.now();
    for (const name of fs.readdirSync(FILM_DL_CACHE_DIR)) {
      const fp = path.join(FILM_DL_CACHE_DIR, name);
      try {
        const st = fs.statSync(fp);
        if (now - st.mtimeMs > 60 * 60_000) fs.rmSync(fp, { force: true });
      } catch {}
    }
  } catch {}
}

function buildLocalProxyUrl(rawUrl: string): string | null {
  const s = String(rawUrl || "").trim();
  if (!s) return null;
  const port = Number(process.env.PORT || 5000);
  if (s.startsWith("/api/anime/hls-proxy") || s.startsWith("/api/anime/video-proxy")) {
    return `http://127.0.0.1:${port}${s}`;
  }
  try {
    const u = new URL(s);
    if (u.pathname === "/api/anime/hls-proxy" || u.pathname === "/api/anime/video-proxy") {
      return `http://127.0.0.1:${port}${u.pathname}${u.search}`;
    }
    if (u.protocol === "http:" || u.protocol === "https:") {
      return u.toString();
    }
  } catch {}
  return null;
}

function runFfmpegToMp4(inputUrl: string, outputPath: string, referer?: string): Promise<void> {
  const spawnOnce = (extraArgs: string[]) =>
    new Promise<void>((resolve, reject) => {
      const headerArg = referer
        ? ["-headers", `Referer: ${referer}\r\nUser-Agent: ${BROWSER_UA}\r\n`]
        : ["-headers", `User-Agent: ${BROWSER_UA}\r\n`];
      const args = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-rw_timeout",
        "120000000",
        "-protocol_whitelist",
        "file,http,https,tcp,tls,crypto",
        "-allowed_extensions",
        "ALL",
        ...headerArg,
        "-i",
        inputUrl,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        ...extraArgs,
        outputPath,
      ];
      const child = spawn("/usr/bin/ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-3000);
      });
      child.once("error", reject);
      child.once("close", (code) => {
        if (code === 0 && fs.existsSync(outputPath) && fs.statSync(outputPath).size > 32 * 1024) {
          resolve();
        } else {
          reject(new Error(`ffmpeg exited ${code}: ${stderr}`));
        }
      });
    });

  return spawnOnce(["-c", "copy", "-bsf:a", "aac_adtstoasc", "-movflags", "+faststart"])
    .catch(() => {
      fs.rmSync(outputPath, { force: true });
      return spawnOnce(["-c", "copy", "-movflags", "+faststart"]);
    })
    .catch(() => {
      fs.rmSync(outputPath, { force: true });
      return spawnOnce([
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
      ]);
    });
}

function streamFfmpegFragMp4(
  inputUrl: string,
  tmpMp4: string,
  cachedMp4: string,
  referer: string | undefined,
  req: Request,
  res: Response,
): Promise<void> {
  const headerArg = referer
    ? ["-headers", `Referer: ${referer}\r\nUser-Agent: ${BROWSER_UA}\r\n`]
    : ["-headers", `User-Agent: ${BROWSER_UA}\r\n`];

  const attempt = (codecArgs: string[]) =>
    new Promise<void>((resolve, reject) => {
      const args = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-rw_timeout",
        "120000000",
        "-protocol_whitelist",
        "file,http,https,tcp,tls,crypto",
        "-allowed_extensions",
        "ALL",
        ...headerArg,
        "-i",
        inputUrl,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        ...codecArgs,
        "-f",
        "mp4",
        "-movflags",
        "frag_keyframe+empty_moov+default_base_moof",
        "pipe:1",
      ];

      const child = spawn("/usr/bin/ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";
      let headersSent = false;
      let totalBytes = 0;
      let clientClosed = false;
      let fileStream: fs.WriteStream | null = null;

      const cleanupTmp = () => {
        try { fileStream?.destroy(); } catch {}
        try { fs.rmSync(tmpMp4, { force: true }); } catch {}
      };

      const onClientClose = () => {
        if (!res.writableFinished) {
          clientClosed = true;
          if (!child.killed) child.kill("SIGTERM");
          cleanupTmp();
          resolve();
        }
      };
      req.once("close", onClientClose);
      res.once("close", onClientClose);

      child.stderr.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-3000);
      });

      child.stdout.on("data", (chunk: Buffer) => {
        if (clientClosed || res.destroyed) return;
        if (!headersSent) {
          headersSent = true;
          res.status(200);
          res.setHeader("Content-Type", "video/mp4");
          res.setHeader("Content-Disposition", 'attachment; filename="nova-film.mp4"');
          res.setHeader("Cache-Control", "no-store");
          fileStream = fs.createWriteStream(tmpMp4);
          fileStream.on("error", () => {});
        }
        totalBytes += chunk.length;
        try {
          fileStream?.write(chunk);
        } catch {}
        const ok = res.write(chunk);
        if (!ok) {
          child.stdout.pause();
          res.once("drain", () => {
            if (!clientClosed && !res.destroyed) child.stdout.resume();
          });
        }
      });

      child.once("error", (err) => {
        req.removeListener("close", onClientClose);
        res.removeListener("close", onClientClose);
        cleanupTmp();
        reject(err);
      });

      child.once("close", (code) => {
        req.removeListener("close", onClientClose);
        res.removeListener("close", onClientClose);
        if (clientClosed) return;
        if (code === 0 && headersSent && totalBytes > 64 * 1024) {
          const finalize = () => {
            try {
              if (fs.existsSync(tmpMp4) && fs.statSync(tmpMp4).size > 64 * 1024) {
                fs.renameSync(tmpMp4, cachedMp4);
              }
            } catch {
              cleanupTmp();
            }
            if (!res.writableEnded) res.end();
            resolve();
          };
          if (fileStream) fileStream.end(finalize);
          else finalize();
        } else {
          cleanupTmp();
          if (headersSent) {
            if (!res.writableEnded) res.destroy();
            resolve();
          } else {
            reject(new Error(`ffmpeg exited ${code}: ${stderr}`));
          }
        }
      });
    });

  return attempt(["-c", "copy", "-bsf:a", "aac_adtstoasc"])
    .catch((err) => {
      if (res.headersSent) throw err;
      return attempt(["-c", "copy"]);
    })
    .catch((err) => {
      if (res.headersSent) throw err;
      return attempt([
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k",
      ]);
    });
}

router.get("/download-mp4", async (req: Request, res: Response) => {
  try {
    const token = String((req.headers["x-app-token"] as string) || (req.query._tok as string) || "").trim();
    const dlToken = String((req.headers["x-download-token"] as string) || (req.query.dlToken as string) || (req.query.downloadToken as string) || "").trim();
    if (!validateAnonToken(token, "film") && !validateDownloadToken(dlToken, "film")) {
      res.status(403).json({ error: "Access denied", code: "INVALID_TOKEN" });
      return;
    }
    const rawUrl = String(req.query.url || "").trim();
    const refParamRaw = String(req.query.ref || "").trim() || undefined;
    const refParam = refParamRaw && (await isSafeExternalUrlResolved(refParamRaw)) ? refParamRaw : undefined;
    const sourceUrl = buildLocalProxyUrl(rawUrl);
    if (!sourceUrl) {
      res.status(400).send("invalid media url");
      return;
    }
    // Direct external input goes to ffmpeg: require a publicly-resolving
    // target first. Local-proxy input is validated by the proxy itself.
    if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(sourceUrl) && !(await isSafeExternalUrlResolved(sourceUrl))) {
      res.status(400).send("invalid media url");
      return;
    }

    fs.mkdirSync(FILM_DL_CACHE_DIR, { recursive: true });
    cleanupFilmDlCache();

    const hash = crypto.createHash("sha1").update(sourceUrl).digest("hex");
    const cachedMp4 = path.join(FILM_DL_CACHE_DIR, `${hash}.mp4`);
    const tmpMp4 = path.join(FILM_DL_CACHE_DIR, `${hash}.${Date.now()}.tmp.mp4`);
    const hasValidCache = fs.existsSync(cachedMp4) && fs.statSync(cachedMp4).size > 64 * 1024;
    const range = String(req.headers.range || "").trim();

    if (!hasValidCache) {
      if (!range) {
        await streamFfmpegFragMp4(sourceUrl, tmpMp4, cachedMp4, refParam, req, res);
        return;
      }
      let pending = _filmDlInFlight.get(hash);
      if (!pending) {
        pending = (async () => {
          try {
            await runFfmpegToMp4(sourceUrl, tmpMp4, refParam);
            fs.renameSync(tmpMp4, cachedMp4);
            return cachedMp4;
          } catch (err) {
            fs.rmSync(tmpMp4, { force: true });
            throw err;
          } finally {
            _filmDlInFlight.delete(hash);
          }
        })();
        _filmDlInFlight.set(hash, pending);
      }
      await pending;
    }

    const finalPath = cachedMp4;
    try { const nowDate = new Date(); fs.utimesSync(finalPath, nowDate, nowDate); } catch {}
    const size = fs.statSync(finalPath).size;
    if (size <= 0) {
      res.status(502).send("empty converted video");
      return;
    }
    let streamStart = 0;
    let streamEnd = size - 1;
    let statusCode = 200;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
      if (!match || (!match[1] && !match[2])) {
        res.status(416).setHeader("Content-Range", `bytes */${size}`).end();
        return;
      }
      if (match[1]) {
        streamStart = Number(match[1]);
        streamEnd = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      } else {
        const suffixLength = Number(match[2]);
        streamStart = Math.max(0, size - suffixLength);
        streamEnd = size - 1;
      }
      if (!Number.isSafeInteger(streamStart) || !Number.isSafeInteger(streamEnd) || streamStart < 0 || streamStart >= size || streamStart > streamEnd) {
        res.status(416).setHeader("Content-Range", `bytes */${size}`).end();
        return;
      }
      statusCode = 206;
    }

    res.status(statusCode);
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Length", String(streamEnd - streamStart + 1));
    if (statusCode === 206) {
      res.setHeader("Content-Range", `bytes ${streamStart}-${streamEnd}/${size}`);
    }
    res.setHeader("Content-Disposition", 'attachment; filename="nova-film.mp4"');
    await pipeline(fs.createReadStream(finalPath, { start: streamStart, end: streamEnd }), res);
  } catch (err: any) {
    if (!res.headersSent && !res.destroyed) {
      res.status(502).send(`film conversion failed: ${err?.message || "unknown error"}`);
    }
  }
});

export default router;
