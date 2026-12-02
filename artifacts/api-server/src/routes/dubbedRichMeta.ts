import { Router, type Request, type Response } from "express";
import { checkRateLimit, getClientIp } from "../lib/security.js";
import {
  cleanTitleForLookup,
  hasArabicText,
  translateGenresToArabic,
  translateStatusToArabic,
  pickBestYoutubeTrailer,
  normalizeCharactersList,
} from "../lib/dubbedRichMetaLogic.mjs";

const router = Router();

const TMDB_KEY = process.env.TMDB_API_KEY || "8265bd1679663a7ea12ac168da84d2e8";
const TMDB_BASE = "https://api.themoviedb.org/3";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 1200;

interface RichMeta {
  titleAr: string | null;
  titleEn: string | null;
  overviewAr: string | null;
  backdropUrl: string | null;
  posterUrl: string | null;
  year: number | null;
  rating: number | null;
  genresAr: string[];
  statusAr: string | null;
  studio: string | null;
  episodeRuntime: number | null;
  trailerYoutubeId: string | null;
  characters: Array<{ id: string; name: string; role: string; image: string | null }>;
}

const metaCache = new Map<string, { value: RichMeta; expiresAt: number }>();

function cacheGet(key: string): RichMeta | null {
  const hit = metaCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    metaCache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key: string, value: RichMeta) {
  if (metaCache.size >= MAX_CACHE_ENTRIES) {
    const first = metaCache.keys().next().value;
    if (first !== undefined) metaCache.delete(first);
  }
  metaCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

async function translateToArabic(text: string): Promise<string | null> {
  const clean = String(text || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 1400);
  if (!clean) return null;
  if (hasArabicText(clean)) return clean;
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ar&dt=t&q=${encodeURIComponent(clean)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return null;
    const data: any = await res.json();
    if (!Array.isArray(data?.[0])) return null;
    const joined = data[0].map((seg: any) => (Array.isArray(seg) ? String(seg[0] || "") : "")).join("").trim();
    return hasArabicText(joined) ? joined : null;
  } catch {
    return null;
  }
}

async function searchTmdbBestMatch(queries: string[], preferredMediaType?: string): Promise<{ id: number; mediaType: "tv" | "movie" } | null> {
  for (const rawQ of queries) {
    const q = rawQ.trim();
    if (q.length < 2) continue;
    for (const lang of ["ar-SA", "en-US"]) {
      try {
        const res = await fetch(
          `${TMDB_BASE}/search/multi?api_key=${TMDB_KEY}&query=${encodeURIComponent(q)}&language=${lang}&include_adult=false&page=1`,
          { signal: AbortSignal.timeout(4500) },
        );
        if (!res.ok) continue;
        const json: any = await res.json();
        const results = (json?.results || []).filter(
          (r: any) => r && (r.media_type === "tv" || r.media_type === "movie") && !r.adult,
        );
        if (results.length === 0) continue;

        const scored = results.map((r: any) => {
          let score = Number(r.popularity || 0) * 0.25 + Number(r.vote_count || 0) * 0.01;
          const genres = Array.isArray(r.genre_ids) ? r.genre_ids : [];
          if (genres.includes(16)) score += 120;
          if (genres.includes(10762) || genres.includes(10751)) score += 25;
          if (preferredMediaType && r.media_type === preferredMediaType) score += 40;
          return { r, score };
        });
        scored.sort((a: any, b: any) => b.score - a.score);
        const top = scored[0]?.r;
        if (top?.id) {
          return { id: Number(top.id), mediaType: top.media_type === "movie" ? "movie" : "tv" };
        }
      } catch {}
    }
  }
  return null;
}

async function fetchAnilistFallback(query: string): Promise<{
  trailerYoutubeId: string | null;
  characters: Array<{ id: number; name: string; role: string; image: string | null }>;
  descriptionEn: string | null;
  genres: string[];
  year: number | null;
  rating: number | null;
  studio: string | null;
} | null> {
  const q = query.trim();
  if (q.length < 2) return null;
  const gql = `
    query ($search: String) {
      Media(search: $search, type: ANIME, isAdult: false, genre_not_in: ["Hentai"]) {
        id
        description(asHtml: false)
        seasonYear
        averageScore
        genres
        trailer { id site }
        studios(isMain: true) { nodes { name } }
        characters(sort: [ROLE, RELEVANCE], perPage: 12) {
          edges {
            role
            node { id name { full } image { large medium } }
          }
        }
      }
    }
  `;
  try {
    const res = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query: gql, variables: { search: q } }),
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const json: any = await res.json();
    const m = json?.data?.Media;
    if (!m) return null;
    const chars = (m.characters?.edges || []).map((e: any) => ({
      id: Number(e?.node?.id || 0),
      name: String(e?.node?.name?.full || "").trim(),
      role: String(e?.role || "SUPPORTING"),
      image: e?.node?.image?.large || e?.node?.image?.medium || null,
    })).filter((c: any) => c.name);

    return {
      trailerYoutubeId: String(m.trailer?.site || "").toLowerCase() === "youtube" ? (m.trailer?.id || null) : null,
      characters: chars,
      descriptionEn: typeof m.description === "string" ? m.description : null,
      genres: Array.isArray(m.genres) ? m.genres : [],
      year: typeof m.seasonYear === "number" ? m.seasonYear : null,
      rating: typeof m.averageScore === "number" ? Math.round((m.averageScore / 10) * 10) / 10 : null,
      studio: m.studios?.nodes?.[0]?.name || null,
    };
  } catch {
    return null;
  }
}

router.get("/dubbed/rich-meta", async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`dubbed_rich_meta:${ip}`, 60, 60_000)) {
    res.status(429).json({ ok: false, error: "طلبات كثيرة جداً" });
    return;
  }

  const rawTitle = String(req.query.title || "").trim().slice(0, 180);
  const rawTitleEn = String(req.query.titleEn || "").trim().slice(0, 180);
  const mediaTypeParam = String(req.query.mediaType || "").trim().toLowerCase();
  const preferredType = mediaTypeParam === "movie" ? "movie" : mediaTypeParam === "tv" || mediaTypeParam === "series" ? "tv" : undefined;

  if (!rawTitle && !rawTitleEn) {
    res.status(400).json({ ok: false, error: "title مطلوب" });
    return;
  }

  const cleanedEn = cleanTitleForLookup(rawTitleEn);
  const cleanedAr = cleanTitleForLookup(rawTitle);
  const cacheKey = `${(cleanedEn || cleanedAr).toLowerCase()}|${preferredType || "any"}`;
  const cached = cacheGet(cacheKey);
  if (cached) {
    res.json({ ok: true, cached: true, meta: cached });
    return;
  }

  try {
    const queries = Array.from(new Set([cleanedEn, cleanedAr, rawTitleEn, rawTitle].filter((x) => x.length >= 2)));
    const match = await searchTmdbBestMatch(queries, preferredType);

    let titleAr: string | null = null;
    let titleEn: string | null = cleanedEn || null;
    let overviewAr: string | null = null;
    let overviewFallbackEn: string | null = null;
    let backdropUrl: string | null = null;
    let posterUrl: string | null = null;
    let year: number | null = null;
    let rating: number | null = null;
    let genresAr: string[] = [];
    let statusAr: string | null = null;
    let studio: string | null = null;
    let episodeRuntime: number | null = null;
    let trailerYoutubeId: string | null = null;
    let tmdbCast: any[] = [];
    let isJapaneseOrigin = false;

    if (match) {
      const append = match.mediaType === "tv" ? "videos,credits,aggregate_credits" : "videos,credits";
      const [arDetail, enDetail] = await Promise.all([
        fetch(`${TMDB_BASE}/${match.mediaType}/${match.id}?api_key=${TMDB_KEY}&language=ar-SA&append_to_response=${append}`, { signal: AbortSignal.timeout(5000) })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
        fetch(`${TMDB_BASE}/${match.mediaType}/${match.id}?api_key=${TMDB_KEY}&language=en-US&append_to_response=videos`, { signal: AbortSignal.timeout(5000) })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);

      const d: any = arDetail || enDetail;
      if (d) {
        titleAr = (arDetail?.name || arDetail?.title || null) as string | null;
        titleEn = (enDetail?.name || enDetail?.title || d.original_name || d.original_title || titleEn) as string | null;
        if (arDetail?.overview && hasArabicText(arDetail.overview)) {
          overviewAr = String(arDetail.overview).trim();
        } else if (enDetail?.overview) {
          overviewFallbackEn = String(enDetail.overview).trim();
        }
        backdropUrl = d.backdrop_path ? `https://image.tmdb.org/t/p/w780${d.backdrop_path}` : null;
        posterUrl = d.poster_path ? `https://image.tmdb.org/t/p/w500${d.poster_path}` : null;
        const rawDate = String(d.first_air_date || d.release_date || "");
        const parsedYear = parseInt(rawDate.slice(0, 4), 10);
        if (Number.isFinite(parsedYear) && parsedYear > 1940) year = parsedYear;
        if (typeof d.vote_average === "number" && d.vote_average > 0) {
          rating = Math.round(d.vote_average * 10) / 10;
        }
        genresAr = translateGenresToArabic(d.genres || []);
        statusAr = translateStatusToArabic(d.status || "");
        studio =
          d.networks?.[0]?.name ||
          d.production_companies?.[0]?.name ||
          null;
        const rt = Array.isArray(d.episode_run_time) && d.episode_run_time.length > 0
          ? Number(d.episode_run_time[0])
          : Number(d.runtime || 0);
        if (Number.isFinite(rt) && rt > 0) episodeRuntime = rt;

        const allVideos = [
          ...(arDetail?.videos?.results || []),
          ...(enDetail?.videos?.results || []),
        ];
        trailerYoutubeId = pickBestYoutubeTrailer(allVideos);
        tmdbCast = (d.credits?.cast?.length ? d.credits.cast : d.aggregate_credits?.cast) || [];
        const originCountries: string[] = Array.isArray(d.origin_country) ? d.origin_country : [];
        isJapaneseOrigin = originCountries.includes("JP") || String(d.original_language || "").toLowerCase() === "ja";
      }
    }

    let anilistChars: any[] = [];
    const shouldQueryAnilist = isJapaneseOrigin || !match || (!trailerYoutubeId && tmdbCast.length === 0);
    if (shouldQueryAnilist && (titleEn || cleanedEn)) {
      const al = await fetchAnilistFallback(titleEn || cleanedEn);
      if (al) {
        if (al.characters.length > 0 && (isJapaneseOrigin || tmdbCast.length === 0)) {
          anilistChars = al.characters;
        }
        if (!trailerYoutubeId && al.trailerYoutubeId) trailerYoutubeId = al.trailerYoutubeId;
        if (!overviewAr && !overviewFallbackEn && al.descriptionEn) overviewFallbackEn = al.descriptionEn;
        if (genresAr.length === 0 && al.genres.length > 0) genresAr = translateGenresToArabic(al.genres);
        if (!year && al.year) year = al.year;
        if (!rating && al.rating) rating = al.rating;
        if (!studio && al.studio) studio = al.studio;
      }
    }

    if (!overviewAr && overviewFallbackEn) {
      overviewAr = await translateToArabic(overviewFallbackEn);
    }

    const characters = normalizeCharactersList({
      tmdbCast,
      anilistCharacters: anilistChars,
    });

    const meta: RichMeta = {
      titleAr,
      titleEn,
      overviewAr: overviewAr && hasArabicText(overviewAr) ? overviewAr : null,
      backdropUrl,
      posterUrl,
      year,
      rating,
      genresAr,
      statusAr,
      studio,
      episodeRuntime,
      trailerYoutubeId,
      characters,
    };

    cacheSet(cacheKey, meta);
    res.json({ ok: true, cached: false, meta });
  } catch (err: any) {
    console.warn("[dubbedRichMeta] error:", err?.message || err);
    res.json({
      ok: true,
      meta: {
        titleAr: null,
        titleEn: null,
        overviewAr: null,
        backdropUrl: null,
        posterUrl: null,
        year: null,
        rating: null,
        genresAr: [],
        statusAr: null,
        studio: null,
        episodeRuntime: null,
        trailerYoutubeId: null,
        characters: [],
      },
    });
  }
});

export default router;
