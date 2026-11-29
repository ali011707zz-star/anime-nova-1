import fs from "node:fs";
import {
  EGYWATCH_API_CODE,
  EGYWATCH_BASES,
  EGYWATCH_BROWSER_UA,
  EGYWATCH_HEADERS,
  EGYWATCH_SCRAPER_BASE,
  buildConsistentEgyWatchHeaders,
  classifyEgyWatchServer,
  detectQualityFromM3u8,
  parseExtractedMediaLinks,
  pickBestEgyWatchMatch,
  selectEgyWatchServers,
  type ClassifiedEgyWatchServer,
  type EgyWatchServerCode,
} from "./egyWatchLogic.mjs";
import {
  TMDB_IMG_BACKDROP,
  TMDB_IMG_POSTER,
  buildTmdbDiscoverSpec,
  encodeSyntheticTmdbId,
  hasUntranslatedCjkTitle,
  mapTmdbItemToFilmSummary,
} from "./filmCatalogHelpers.mjs";
import type { ExternalFilmSummary } from "./filmExternalSources.js";

const TMDB_KEY = process.env.TMDB_API_KEY || "4ef0d7355d9ffb5151e987764708ce96";
const TMDB_BASE = "https://api.themoviedb.org/3";
const CACHE_FILE = "/tmp/nova-egywatch-catalog-v5.json";
const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

export type EgyWatchVerifiedCategory =
  | "dubbed_series"
  | "arabic_series"
  | "arabic_movies"
  | "turkish_series"
  | "turkish_movies"
  | "indian_movies"
  | "indian_series"
  | "asian_movies"
  | "asian_series";

export type VerifiedFilmItem = ExternalFilmSummary & {
  egyWatchId: number;
  egyWatchType: "movie" | "serie" | "anime";
  realTmdbId?: number | null;
};

interface CatalogStore {
  updatedAt: number;
  categories: Record<EgyWatchVerifiedCategory, VerifiedFilmItem[]>;
}

const EMPTY_CATEGORIES: Record<EgyWatchVerifiedCategory, VerifiedFilmItem[]> = {
  dubbed_series: [],
  arabic_series: [],
  arabic_movies: [],
  turkish_series: [],
  turkish_movies: [],
  indian_movies: [],
  indian_series: [],
  asian_movies: [],
  asian_series: [],
};

let _store: CatalogStore = {
  updatedAt: 0,
  categories: { ...EMPTY_CATEGORIES },
};

const _itemById = new Map<number, VerifiedFilmItem>();
let _refreshRunning = false;
let _schedulerStarted = false;
const _readyListeners: Array<() => void> = [];
export function onEgyWatchCatalogReady(cb: () => void): void {
  _readyListeners.push(cb);
}

const _diagnostics = {
  running: false,
  stage: "idle",
  startedAt: 0,
  finishedAt: 0,
  durationMs: 0,
  ewFetchOk: 0,
  ewFetchFail: 0,
  tmdbFetchOk: 0,
  tmdbFetchFail: 0,
  stageErrors: [] as string[],
};

export function getEgyWatchCatalogStatus() {
  return {
    ..._diagnostics,
    updatedAt: _store.updatedAt,
    counts: {
      dubbed_series: _store.categories.dubbed_series.length,
      arabic_movies: _store.categories.arabic_movies.length,
      arabic_series: _store.categories.arabic_series.length,
      turkish_series: _store.categories.turkish_series.length,
      turkish_movies: _store.categories.turkish_movies.length,
      indian_movies: _store.categories.indian_movies.length,
      indian_series: _store.categories.indian_series.length,
      asian_movies: _store.categories.asian_movies.length,
      asian_series: _store.categories.asian_series.length,
    },
  };
}

let _ewInFlight = 0;
const _ewWaiters: Array<() => void> = [];
async function withEwSlot<T>(fn: () => Promise<T>): Promise<T> {
  while (_ewInFlight >= 8) {
    await new Promise<void>((resolve) => _ewWaiters.push(resolve));
  }
  _ewInFlight++;
  try {
    return await fn();
  } finally {
    _ewInFlight--;
    const next = _ewWaiters.shift();
    if (next) next();
  }
}

function rebuildLookupIndex() {
  _itemById.clear();
  for (const list of Object.values(_store.categories)) {
    for (const item of list) {
      if (item?.id) _itemById.set(Number(item.id), item);
    }
  }
}

function loadDiskCache() {
  try {
    if (!fs.existsSync(CACHE_FILE)) return;
    const raw = fs.readFileSync(CACHE_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<CatalogStore>;
    if (parsed && parsed.categories && typeof parsed.categories === "object") {
      const merged: Record<EgyWatchVerifiedCategory, VerifiedFilmItem[]> = {
        ...EMPTY_CATEGORIES,
      };
      for (const k of Object.keys(EMPTY_CATEGORIES) as EgyWatchVerifiedCategory[]) {
        const arr = (parsed.categories as any)[k];
        if (Array.isArray(arr)) merged[k] = arr;
      }
      _store = {
        updatedAt: Number(parsed.updatedAt || 0),
        categories: merged,
      };
      rebuildLookupIndex();
    }
  } catch {
    // Ignore corrupt disk cache
  }
}

function saveDiskCache() {
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(_store), "utf8");
  } catch {
    // Ignore write failures
  }
}

loadDiskCache();

const EW_MATCH_TTL_MS = 20 * 60_000;
const EW_DETAIL_TTL_MS = 15 * 60_000;
const EW_STREAMS_TTL_MS = 3 * 60_000;

const _ewMatchCache = new Map<string, { ts: number; id: number; ewType: "movie" | "serie" | "anime" }>();
const _ewMovieVideosCache = new Map<number, { ts: number; videos: any[] }>();
const _ewShowDetCache = new Map<string, { ts: number; det: any }>();
const _ewSeasonEpsCache = new Map<string, { ts: number; episodes: any[] }>();
const _ewStreamsCache = new Map<string, { ts: number; items: ServerEgyWatchSource[] }>();

const _ewInflightMovie = new Map<number, Promise<any[]>>();
const _ewInflightShow = new Map<string, Promise<any | null>>();
const _ewInflightSeason = new Map<string, Promise<any[]>>();

function putBounded<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.size >= maxSize) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
  map.set(key, value);
}

async function fetchOneEgyMirror(base: string, path: string, timeoutMs: number, outerSignal?: AbortSignal): Promise<any | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  outerSignal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(`${base}${path}`, {
      headers: EGYWATCH_HEADERS,
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text || text === '{"message":""}') return null;
    const json = JSON.parse(text);
    if (json && Object.keys(json).length === 1 && json.message === "") return null;
    return json;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onAbort);
  }
}

export async function egyWatchApiFetch(path: string, timeoutMs = 8000, maxAttempts = 2): Promise<any | null> {
  return withEwSlot(async () => {
    const bases = EGYWATCH_BASES.slice(0, Math.max(1, Math.min(maxAttempts, EGYWATCH_BASES.length)));
    if (bases.length === 1) {
      const single = await fetchOneEgyMirror(bases[0], path, timeoutMs);
      if (single) {
        _diagnostics.ewFetchOk++;
        return single;
      }
      _diagnostics.ewFetchFail++;
      return null;
    }

    // Hedged mirror fetch: start fastest mirror immediately, race secondary after 850ms
    const winnerCtrl = new AbortController();
    let hedgeTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const result = await new Promise<any | null>((resolve) => {
        let settled = false;
        let finishedCount = 0;
        const finish = (val: any | null) => {
          if (settled) return;
          if (val) {
            settled = true;
            if (hedgeTimer) clearTimeout(hedgeTimer);
            winnerCtrl.abort();
            resolve(val);
            return;
          }
          finishedCount++;
          if (finishedCount === 1 && bases.length > 1 && !hedgeStarted) {
            // Primary failed fast — immediately fire secondary without waiting for hedge delay
            if (hedgeTimer) clearTimeout(hedgeTimer);
            startSecondary();
            return;
          }
          if (finishedCount >= bases.length) {
            settled = true;
            resolve(null);
          }
        };

        let hedgeStarted = false;
        const startSecondary = () => {
          if (hedgeStarted || settled) return;
          hedgeStarted = true;
          void fetchOneEgyMirror(bases[1], path, timeoutMs, winnerCtrl.signal).then(finish);
        };

        void fetchOneEgyMirror(bases[0], path, timeoutMs, winnerCtrl.signal).then(finish);
        hedgeTimer = setTimeout(startSecondary, 850);
      });

      if (result) {
        _diagnostics.ewFetchOk++;
        return result;
      }
      _diagnostics.ewFetchFail++;
      return null;
    } finally {
      if (hedgeTimer) clearTimeout(hedgeTimer);
      winnerCtrl.abort();
    }
  });
}

async function getCachedMovieVideos(ewId: number): Promise<any[]> {
  const hit = _ewMovieVideosCache.get(ewId);
  if (hit && Date.now() - hit.ts < EW_DETAIL_TTL_MS) return hit.videos;
  const inflight = _ewInflightMovie.get(ewId);
  if (inflight) return inflight;
  const job = (async () => {
    const det = await egyWatchApiFetch(`media/detail/${ewId}/${EGYWATCH_API_CODE}`, 4200);
    const vids: any[] = Array.isArray(det?.videos) ? det.videos : [];
    if (vids.length > 0) {
      putBounded(_ewMovieVideosCache, ewId, { ts: Date.now(), videos: vids }, 500);
    }
    return vids;
  })().finally(() => {
    _ewInflightMovie.delete(ewId);
  });
  _ewInflightMovie.set(ewId, job);
  return job;
}

async function getCachedShowDet(ewType: "serie" | "anime", ewId: number): Promise<any | null> {
  const key = `${ewType}:${ewId}`;
  const hit = _ewShowDetCache.get(key);
  if (hit && Date.now() - hit.ts < EW_DETAIL_TTL_MS) return hit.det;
  const inflight = _ewInflightShow.get(key);
  if (inflight) return inflight;
  const job = (async () => {
    const showPath = ewType === "anime" ? `animes/show/${ewId}` : `series/show/${ewId}`;
    const det = await egyWatchApiFetch(`${showPath}/${EGYWATCH_API_CODE}`, 4200);
    if (det && Array.isArray(det?.seasons)) {
      putBounded(_ewShowDetCache, key, { ts: Date.now(), det }, 500);
      return det;
    }
    return null;
  })().finally(() => {
    _ewInflightShow.delete(key);
  });
  _ewInflightShow.set(key, job);
  return job;
}

async function getCachedSeasonEpisodes(ewType: "serie" | "anime", seasonId: number): Promise<any[]> {
  const key = `${ewType}:s:${seasonId}`;
  const hit = _ewSeasonEpsCache.get(key);
  if (hit && Date.now() - hit.ts < EW_DETAIL_TTL_MS) return hit.episodes;
  const inflight = _ewInflightSeason.get(key);
  if (inflight) return inflight;
  const job = (async () => {
    const seasonPath = ewType === "anime" ? "animes/season" : "series/season";
    const sData = await egyWatchApiFetch(`${seasonPath}/${seasonId}/${EGYWATCH_API_CODE}`, 4200);
    const eps: any[] = Array.isArray(sData?.episodes) ? sData.episodes : [];
    if (eps.length > 0) {
      putBounded(_ewSeasonEpsCache, key, { ts: Date.now(), episodes: eps }, 800);
    }
    return eps;
  })().finally(() => {
    _ewInflightSeason.delete(key);
  });
  _ewInflightSeason.set(key, job);
  return job;
}

export function prewarmEgyWatchMovie(ewId: number): void {
  if (!ewId || ewId <= 0) return;
  void getCachedMovieVideos(ewId).catch(() => {});
}

function upgradeToFastPoster(url: string | null | undefined, isBackdrop = false): string | null {
  if (!url || typeof url !== "string") return null;
  let clean = url.trim().replace(/^http:\/\//i, "https://");
  if (!clean.startsWith("https://")) return null;
  if (clean.includes("image.tmdb.org/t/p/")) {
    clean = clean.replace(
      /\/t\/p\/(?:original|w1280|w780|w500)\//i,
      isBackdrop ? "/t/p/w780/" : "/t/p/w342/",
    );
  }
  return clean;
}

async function fetchTmdbDiscoverRaw(category: string, page: number): Promise<any[]> {
  const spec = buildTmdbDiscoverSpec(category, { page });
  if (!spec) return [];
  const sep = spec.path.includes("?") ? "&" : "?";
  const url = `${TMDB_BASE}${spec.path}${sep}api_key=${TMDB_KEY}&language=ar`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const data = await res.json();
        _diagnostics.tmdbFetchOk++;
        return Array.isArray(data?.results) ? data.results : [];
      }
      if (res.status === 429 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
    } catch {
      if (attempt === 0) await new Promise((r) => setTimeout(r, 250));
    }
  }
  _diagnostics.tmdbFetchFail++;
  return [];
}

async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      try {
        results[idx] = await worker(items[idx]);
      } catch {
        results[idx] = undefined as unknown as R;
      }
    }
  });
  await Promise.all(runners);
  return results;
}

async function hasPlayableEgyWatchVideos(
  ewId: number,
  ewType: "movie" | "serie" | "anime",
): Promise<{ ok: boolean; seasonsCount?: number }> {
  if (ewType === "movie") {
    const det = await egyWatchApiFetch(`media/detail/${ewId}/${EGYWATCH_API_CODE}`, 4500);
    const vids = Array.isArray(det?.videos) ? det.videos : [];
    const usable = vids.some((v: any) => Boolean(classifyEgyWatchServer(v)));
    return { ok: usable };
  }
  const showPath = ewType === "anime" ? `animes/show/${ewId}` : `series/show/${ewId}`;
  const seasonPath = ewType === "anime" ? "animes/season" : "series/season";
  const det = await egyWatchApiFetch(`${showPath}/${EGYWATCH_API_CODE}`, 4500);
  const seasons = Array.isArray(det?.seasons) ? det.seasons : [];
  if (seasons.length === 0) return { ok: false };
  const sData = await egyWatchApiFetch(`${seasonPath}/${seasons[0].id}/${EGYWATCH_API_CODE}`, 4500);
  const eps = Array.isArray(sData?.episodes) ? sData.episodes : [];
  const sampleEps = eps.slice(0, 2);
  const usable = sampleEps.some(
    (ep: any) => Array.isArray(ep?.videos) && ep.videos.some((v: any) => Boolean(classifyEgyWatchServer(v))),
  );
  return { ok: usable, seasonsCount: seasons.length };
}

function makeFallbackSyntheticId(ewType: "movie" | "serie" | "anime", ewId: number): number {
  if (ewType === "movie") return 1_690_000_000 + ewId;
  if (ewType === "anime") return 1_960_000_000 + ewId;
  return 1_930_000_000 + ewId;
}

async function indexDubbedSeriesFromEgyWatch(): Promise<VerifiedFilmItem[]> {
  const rawItems: any[] = [];
  const seenEw = new Set<number>();

  // Pull pages 1..8 from genres/animes/all (most recent dubbed) & pages 1..4 animes/byrating
  const pages = await Promise.all([
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((p) => egyWatchApiFetch(`genres/animes/all/${EGYWATCH_API_CODE}?page=${p}`, 8000)),
    ...[1, 2, 3, 4].map((p) => egyWatchApiFetch(`animes/byrating/${EGYWATCH_API_CODE}?page=${p}`, 8000)),
  ]);
  for (const p of pages) {
    const list = Array.isArray(p?.data) ? p.data : [];
    for (const item of list) {
      const id = Number(item?.id || 0);
      if (!id || seenEw.has(id)) continue;
      seenEw.add(id);
      rawItems.push(item);
    }
  }

  const verified = await runPool(rawItems.slice(0, 96), 8, async (item): Promise<VerifiedFilmItem | null> => {
    const ewId = Number(item.id);
    const det = await egyWatchApiFetch(`animes/show/${ewId}/${EGYWATCH_API_CODE}`, 4500);
    const seasons = Array.isArray(det?.seasons) ? det.seasons : [];
    if (seasons.length === 0) return null;
    const sData = await egyWatchApiFetch(`animes/season/${seasons[0].id}/${EGYWATCH_API_CODE}`, 4500);
    const eps = Array.isArray(sData?.episodes) ? sData.episodes : [];
    const playable = eps.slice(0, 2).some(
      (ep: any) => Array.isArray(ep?.videos) && ep.videos.some((v: any) => Boolean(classifyEgyWatchServer(v))),
    );
    if (!playable) return null;

    const titleAr = String(det?.name || item?.name || item?.title || "").trim();
    const posterUrl = upgradeToFastPoster(det?.poster_path || item?.poster_path);
    const backdropUrl = upgradeToFastPoster(det?.backdrop_path || item?.backdrop_path, true) || posterUrl;
    if (!titleAr || !posterUrl) return null;

    const realTmdbId = Number(det?.tmdb_id || 0) || null;
    // Always use dedicated dubbed synthetic ID so dubbed titles NEVER overwrite subbed Turkish/Korean titles sharing the same TMDB ID!
    const id = makeFallbackSyntheticId("anime", ewId);
    const dateStr = String(det?.first_air_date || det?.release_date || "");
    const year = Number(dateStr.slice(0, 4)) || new Date().getFullYear();
    const genres = Array.isArray(det?.genreslist) && det.genreslist.length > 0 ? det.genreslist.slice(0, 4) : ["دراما", "مدبلج"];

    return {
      id,
      tmdbType: "tv",
      mediaType: "series",
      titleAr,
      titleEn: titleAr,
      overviewAr: String(det?.overview || "").trim(),
      posterUrl,
      backdropUrl,
      year,
      imdbRating: Number(Number(det?.vote_average || item?.vote_average || 7.6).toFixed(1)) || 7.6,
      voteCount: Number(det?.vote_count || 120),
      popularity: Number(det?.popularity || 100) + 50,
      qualityBadge: "1080p FHD",
      audioLabel: "مدبلج عربي",
      categoryLabel: "مسلسلات مدبلجة",
      genres,
      durationOrSeasons: seasons.length > 1 ? `${seasons.length} مواسم` : `الموسم 1 · ${eps.length} حلقة`,
      egyWatchId: ewId,
      egyWatchType: "anime",
      realTmdbId,
    };
  });

  return verified.filter((x): x is VerifiedFilmItem => Boolean(x));
}

async function indexRamadanArabicSeries(): Promise<VerifiedFilmItem[]> {
  const pages = await Promise.all(
    [1, 2, 3, 4, 5].map((p) => egyWatchApiFetch(`networks/media/show/8618/${EGYWATCH_API_CODE}?page=${p}`, 8000)),
  );
  const rawItems: any[] = [];
  const seen = new Set<number>();
  for (const p of pages) {
    const list = Array.isArray(p?.data) ? p.data : [];
    for (const it of list) {
      const id = Number(it?.id || 0);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      rawItems.push(it);
    }
  }

  const verified = await runPool(rawItems.slice(0, 48), 8, async (item): Promise<VerifiedFilmItem | null> => {
    const ewId = Number(item.id);
    const det = await egyWatchApiFetch(`series/show/${ewId}/${EGYWATCH_API_CODE}`, 4500);
    const seasons = Array.isArray(det?.seasons) ? det.seasons : [];
    if (seasons.length === 0) return null;
    const sData = await egyWatchApiFetch(`series/season/${seasons[0].id}/${EGYWATCH_API_CODE}`, 4500);
    const eps = Array.isArray(sData?.episodes) ? sData.episodes : [];
    const playable = eps.slice(0, 2).some(
      (ep: any) => Array.isArray(ep?.videos) && ep.videos.some((v: any) => Boolean(classifyEgyWatchServer(v))),
    );
    if (!playable) return null;

    const titleAr = String(det?.name || item?.name || item?.title || "").trim();
    const posterUrl = upgradeToFastPoster(det?.poster_path || item?.poster_path);
    const backdropUrl = upgradeToFastPoster(det?.backdrop_path || item?.backdrop_path, true) || posterUrl;
    if (!titleAr || !posterUrl) return null;

    const realTmdbId = Number(det?.tmdb_id || 0) || null;
    const id = realTmdbId ? encodeSyntheticTmdbId("tv", realTmdbId) : makeFallbackSyntheticId("serie", ewId);
    const dateStr = String(det?.first_air_date || det?.release_date || "");
    const year = Number(dateStr.slice(0, 4)) || 2026;

    return {
      id,
      tmdbType: "tv",
      mediaType: "series",
      titleAr,
      titleEn: titleAr,
      overviewAr: String(det?.overview || "").trim(),
      posterUrl,
      backdropUrl,
      year,
      imdbRating: Number(Number(det?.vote_average || item?.vote_average || 7.8).toFixed(1)) || 7.8,
      voteCount: Number(det?.vote_count || 150),
      popularity: Number(det?.popularity || 180) + 100,
      qualityBadge: "1080p FHD",
      audioLabel: "عربي",
      categoryLabel: "مسلسلات عربية",
      genres: Array.isArray(det?.genreslist) && det.genreslist.length > 0 ? det.genreslist.slice(0, 4) : ["دراما عربية"],
      durationOrSeasons: seasons.length > 1 ? `${seasons.length} مواسم` : `الموسم 1 · ${eps.length} حلقة`,
      egyWatchId: ewId,
      egyWatchType: "serie",
      realTmdbId,
    };
  });

  return verified.filter((x): x is VerifiedFilmItem => Boolean(x));
}

async function fetchTmdbEnglishTitle(tmdbType: "movie" | "tv", realTmdbId: number): Promise<string> {
  try {
    const r = await fetch(`${TMDB_BASE}/${tmdbType}/${realTmdbId}?api_key=${TMDB_KEY}&language=en-US`, {
      signal: AbortSignal.timeout(4500),
    });
    if (!r.ok) return "";
    const d = await r.json();
    return String(d?.title || d?.name || "").trim();
  } catch {
    return "";
  }
}

async function indexRegionalCategoryViaTmdbAndEgyWatch(
  category: Exclude<EgyWatchVerifiedCategory, "dubbed_series">,
  pagesToScan = 3,
): Promise<VerifiedFilmItem[]> {
  const spec = buildTmdbDiscoverSpec(category, { page: 1 });
  if (!spec) return [];

  const rawPages = await Promise.all(
    Array.from({ length: pagesToScan }, (_, i) => fetchTmdbDiscoverRaw(category, i + 1)),
  );
  const candidates: Array<{ summary: ExternalFilmSummary; realTmdbId: number }> = [];
  const seenTmdb = new Set<number>();

  for (const pageItems of rawPages) {
    for (const raw of pageItems) {
      const realTmdbId = Number(raw?.id || 0);
      if (!realTmdbId || seenTmdb.has(realTmdbId)) continue;
      const summary = mapTmdbItemToFilmSummary(raw, spec);
      if (!summary) continue;
      seenTmdb.add(realTmdbId);
      candidates.push({ summary, realTmdbId });
    }
  }

  const maxCandidates = Math.min(72, Math.max(48, pagesToScan * 14));
  const verified = await runPool(candidates.slice(0, maxCandidates), 6, async ({ summary, realTmdbId }): Promise<VerifiedFilmItem | null> => {
    let cleanTitleAr = summary.titleAr;
    let cleanTitleEn = summary.titleEn;
    if (hasUntranslatedCjkTitle(cleanTitleAr)) {
      const enTitle = await fetchTmdbEnglishTitle(summary.tmdbType, realTmdbId);
      if (enTitle && !hasUntranslatedCjkTitle(enTitle)) {
        cleanTitleAr = enTitle;
        cleanTitleEn = enTitle;
      }
    }
    const queries = Array.from(
      new Set([cleanTitleAr, cleanTitleEn].map((s) => String(s || "").trim()).filter((s) => s.length >= 2)),
    ).slice(0, 2);
    let match = null;
    for (const q of queries) {
      const sr = await egyWatchApiFetch(`search/${encodeURIComponent(q)}/${EGYWATCH_API_CODE}`, 4500);
      const list = Array.isArray(sr?.search) ? sr.search : Array.isArray(sr?.data) ? sr.data : [];
      if (list.length === 0) continue;
      const pick = pickBestEgyWatchMatch(list, {
        tmdbId: realTmdbId,
        tmdbType: summary.tmdbType,
        titleAr: cleanTitleAr,
        titleEn: cleanTitleEn,
        year: summary.year,
        preferDubbed: false,
      });
      if (pick) {
        match = pick;
        if (pick.score >= 900) break;
      }
    }
    if (!match) return null;

    const check = await hasPlayableEgyWatchVideos(match.id, match.ewType);
    if (!check.ok) return null;

    return {
      ...summary,
      titleAr: cleanTitleAr,
      titleEn: cleanTitleEn,
      posterUrl: upgradeToFastPoster(summary.posterUrl),
      backdropUrl: upgradeToFastPoster(summary.backdropUrl, true),
      durationOrSeasons:
        summary.tmdbType === "tv" && check.seasonsCount && check.seasonsCount > 1
          ? `${check.seasonsCount} مواسم`
          : summary.durationOrSeasons,
      egyWatchId: match.id,
      egyWatchType: match.ewType,
      realTmdbId,
    };
  });

  return verified.filter((x): x is VerifiedFilmItem => Boolean(x));
}

export async function refreshEgyWatchCatalog(force = false): Promise<void> {
  if (_refreshRunning) return;
  const age = Date.now() - _store.updatedAt;
  const hasAll =
    _store.categories.dubbed_series.length >= 6 &&
    _store.categories.arabic_movies.length >= 6 &&
    _store.categories.arabic_series.length >= 6 &&
    _store.categories.turkish_series.length >= 6 &&
    _store.categories.indian_movies.length >= 6 &&
    _store.categories.asian_movies.length >= 6;
  if (!force && hasAll && age < REFRESH_INTERVAL_MS) return;

  _refreshRunning = true;
  _diagnostics.running = true;
  _diagnostics.stage = "stage_a";
  _diagnostics.startedAt = Date.now();
  _diagnostics.finishedAt = 0;
  _diagnostics.stageErrors = [];

  const runCat = async <T,>(label: string, fn: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await fn();
    } catch (err: any) {
      _diagnostics.stageErrors.push(`${label}: ${String(err?.message || err)}`);
      return [];
    }
  };

  const persistProgress = () => {
    _store.updatedAt = Date.now();
    rebuildLookupIndex();
    saveDiskCache();
    for (const cb of _readyListeners) {
      try { cb(); } catch {}
    }
  };

  try {
    // Stage A: Dubbed + Ramadan Arabic (pair 1), then Arabic Movies + Turkish Series (pair 2)
    const [dubbed, ramadan] = await Promise.all([
      runCat("dubbed_series", () => indexDubbedSeriesFromEgyWatch()),
      runCat("ramadan_arabic", () => indexRamadanArabicSeries()),
    ]);
    if (dubbed.length > 0) _store.categories.dubbed_series = dubbed;
    if (ramadan.length > 0) _store.categories.arabic_series = ramadan;
    persistProgress();

    const [arabicMovies, turkishSeries] = await Promise.all([
      runCat("arabic_movies", () => indexRegionalCategoryViaTmdbAndEgyWatch("arabic_movies", 6)),
      runCat("turkish_series", () => indexRegionalCategoryViaTmdbAndEgyWatch("turkish_series", 6)),
    ]);
    if (arabicMovies.length > 0) _store.categories.arabic_movies = arabicMovies;
    if (turkishSeries.length > 0) _store.categories.turkish_series = turkishSeries;
    persistProgress();

    // Stage B: Regional Movies (indian_movies, turkish_movies, asian_movies)
    _diagnostics.stage = "stage_b";
    await new Promise((r) => setTimeout(r, 350));
    const [indianMovies, turkishMovies] = await Promise.all([
      runCat("indian_movies", () => indexRegionalCategoryViaTmdbAndEgyWatch("indian_movies", 5)),
      runCat("turkish_movies", () => indexRegionalCategoryViaTmdbAndEgyWatch("turkish_movies", 5)),
    ]);
    if (indianMovies.length > 0) _store.categories.indian_movies = indianMovies;
    if (turkishMovies.length > 0) _store.categories.turkish_movies = turkishMovies;
    const asianMovies = await runCat("asian_movies", () => indexRegionalCategoryViaTmdbAndEgyWatch("asian_movies", 5));
    if (asianMovies.length > 0) _store.categories.asian_movies = asianMovies;
    persistProgress();

    // Stage C: Regional Series (arabic_series classic merge, asian_series, indian_series)
    _diagnostics.stage = "stage_c";
    await new Promise((r) => setTimeout(r, 350));
    const [arabicSeriesTmdb, asianSeries, indianSeries] = await Promise.all([
      runCat("arabic_series_tmdb", () => indexRegionalCategoryViaTmdbAndEgyWatch("arabic_series", 4)),
      runCat("asian_series", () => indexRegionalCategoryViaTmdbAndEgyWatch("asian_series", 5)),
      runCat("indian_series", () => indexRegionalCategoryViaTmdbAndEgyWatch("indian_series", 4)),
    ]);
    const seenArS = new Set<number>();
    const mergedArabicSeries: VerifiedFilmItem[] = [];
    for (const item of [...ramadan, ...arabicSeriesTmdb]) {
      if (seenArS.has(item.id)) continue;
      seenArS.add(item.id);
      mergedArabicSeries.push(item);
    }
    if (mergedArabicSeries.length > 0) _store.categories.arabic_series = mergedArabicSeries;
    if (asianSeries.length > 0) _store.categories.asian_series = asianSeries;
    if (indianSeries.length > 0) _store.categories.indian_series = indianSeries;
    persistProgress();

    _diagnostics.stage = "done";
    _diagnostics.finishedAt = Date.now();
    _diagnostics.durationMs = _diagnostics.finishedAt - _diagnostics.startedAt;
    console.info(
      `[egywatch-catalog] Ready in ${(_diagnostics.durationMs / 1000).toFixed(1)}s: dubbed=${_store.categories.dubbed_series.length}, arM=${_store.categories.arabic_movies.length}, arS=${_store.categories.arabic_series.length}, trS=${_store.categories.turkish_series.length}, trM=${_store.categories.turkish_movies.length}, inM=${_store.categories.indian_movies.length}, inS=${_store.categories.indian_series.length}, asM=${_store.categories.asian_movies.length}, asS=${_store.categories.asian_series.length}`,
    );
  } catch (err) {
    _diagnostics.stage = "error";
    _diagnostics.stageErrors.push(String((err as Error)?.message || err));
    console.warn("[egywatch-catalog] refresh failed:", (err as Error)?.message);
  } finally {
    _refreshRunning = false;
    _diagnostics.running = false;
  }
}

export function startEgyWatchCatalogScheduler(): void {
  if (_schedulerStarted) return;
  _schedulerStarted = true;
  setTimeout(() => {
    void refreshEgyWatchCatalog(false);
  }, 5000);
  setInterval(() => {
    void refreshEgyWatchCatalog(true);
  }, REFRESH_INTERVAL_MS);
}

export function getVerifiedEgyWatchCategory(category: string): VerifiedFilmItem[] {
  const c = String(category || "").trim().toLowerCase();
  if (c === "dubbed" || c === "dubbed_series") return _store.categories.dubbed_series;
  if (c === "arabic_movies") return _store.categories.arabic_movies;
  if (c === "arabic_series") return _store.categories.arabic_series;
  if (c === "arabic") return [..._store.categories.arabic_movies, ..._store.categories.arabic_series];
  if (c === "turkish_series" || c === "turkish") return _store.categories.turkish_series;
  if (c === "turkish_movies") return _store.categories.turkish_movies;
  if (c === "indian_movies" || c === "indian") return _store.categories.indian_movies;
  if (c === "indian_series") return _store.categories.indian_series;
  if (c === "asian_movies") return _store.categories.asian_movies;
  if (c === "asian_series") return _store.categories.asian_series;
  if (c === "asian") return [..._store.categories.asian_movies, ..._store.categories.asian_series];
  return [];
}

export function lookupVerifiedEgyWatchItem(id: number): VerifiedFilmItem | null {
  return _itemById.get(Number(id)) || null;
}

/**
 * Resolve seasons & episodes for an EgyWatch-backed series/dubbed title (used by /detail & /season).
 */
export async function getEgyWatchSeriesSeasons(
  ewId: number,
  ewType: "serie" | "anime",
  parentId: number,
  seasonNumber = 1,
): Promise<{ seasons: any[]; episodes: any[] } | null> {
  const det = await getCachedShowDet(ewType, ewId);
  const rawSeasons = Array.isArray(det?.seasons) ? det.seasons : [];
  if (rawSeasons.length === 0) return null;

  const fallbackPoster = upgradeToFastPoster(det?.poster_path);
  const seasons = rawSeasons.map((s: any, idx: number) => ({
    seasonNumber: Number(s?.season_number || idx + 1) || idx + 1,
    name: String(s?.name || `الموسم ${idx + 1}`),
    episodeCount: Number(s?.episodes_count || 0) || 1,
    posterUrl: upgradeToFastPoster(s?.poster_path) || fallbackPoster,
    airDate: String(s?.air_date || ""),
    _ewSeasonId: s?.id,
  }));

  const targetSeason =
    seasons.find((s: any) => s.seasonNumber === seasonNumber) ||
    seasons[Math.max(0, Math.min(seasons.length - 1, seasonNumber - 1))] ||
    seasons[0];

  const rawEps = targetSeason?._ewSeasonId
    ? await getCachedSeasonEpisodes(ewType, Number(targetSeason._ewSeasonId))
    : [];

  if (rawEps.length > 0 && targetSeason) {
    targetSeason.episodeCount = Math.max(targetSeason.episodeCount, rawEps.length);
  }

  const episodes = rawEps.map((ep: any, idx: number) => {
    const epNum = Number(ep?.episode_number || idx + 1) || idx + 1;
    return {
      id: `${parentId}-s${targetSeason.seasonNumber}-e${epNum}`,
      seasonNumber: targetSeason.seasonNumber,
      episodeNumber: epNum,
      titleAr: String(ep?.name || `الحلقة ${epNum}`).trim(),
      titleEn: `Episode ${epNum}`,
      overview: String(ep?.overview || "").trim(),
      runtimeMin: 45,
      airDate: String(ep?.air_date || ""),
      stillUrl: upgradeToFastPoster(ep?.still_path, true) || fallbackPoster,
    };
  });

  return {
    seasons: seasons.map(({ _ewSeasonId, ...rest }: any) => rest),
    episodes,
  };
}

/**
 * Verify a candidate direct HLS/MP4 URL is genuinely playable right now (HTTP 200/206, valid #EXTM3U or video bytes)
 * and read its true resolution from the master manifest.
 */
async function verifyAndDetectQuality(
  url: string,
  kind: "hls" | "direct",
  fallbackQuality: string,
  headers: Record<string, string>,
): Promise<{ ok: boolean; quality: string }> {
  try {
    const reqHeaders: Record<string, string> = {
      ...headers,
      ...(kind === "direct" ? { Range: "bytes=0-511" } : {}),
    };
    const r = await fetch(url, { headers: reqHeaders, signal: AbortSignal.timeout(2600) });
    if (!r.ok && r.status !== 206) return { ok: false, quality: fallbackQuality };
    const ct = String(r.headers.get("content-type") || "").toLowerCase();
    if (kind === "hls") {
      const txt = await r.text();
      if (!txt.includes("#EXTM3U")) return { ok: false, quality: fallbackQuality };
      return { ok: true, quality: detectQualityFromM3u8(txt, fallbackQuality) };
    }
    if (ct.includes("text/html") || ct.includes("application/json")) {
      return { ok: false, quality: fallbackQuality };
    }
    return { ok: true, quality: fallbackQuality };
  } catch {
    return { ok: false, quality: fallbackQuality };
  }
}

/**
 * Extract direct playable HLS/MP4 URLs for a single classified EgyWatch server.
 * Uses direct embed unpacking (no slow third-party PHP scrapers), omits Referer on playback
 * (XFileSharing CDNs return HTTP 403 when Referer is sent), and live-verifies each stream.
 */
async function extractSingleClassifiedServer(
  srv: ClassifiedEgyWatchServer,
): Promise<Array<{ url: string; quality: string; kind: "hls" | "direct"; headers: Record<string, string> }>> {
  // CRITICAL: Use the exact same Chrome UA for embed fetch, verification, AND playback
  // so XFileSharing token hashes (IP + UA) never mismatch (fixes Chrome/141 vs Chrome/124 403s!).
  const consistentHeaders = buildConsistentEgyWatchHeaders();

  let candidates: Array<{ url: string; quality: string; kind: "hls" | "direct" }> = [];

  if (srv.mode === "direct") {
    candidates = [
      {
        url: srv.link,
        quality: /\b1080/i.test(srv.serverRaw + srv.link) ? "1080p" : /\b480/i.test(srv.serverRaw) ? "480p" : "720p",
        kind: srv.link.includes(".m3u8") ? "hls" : "direct",
      },
    ];
  } else if (srv.mode === "redirect_worker") {
    try {
      const r = await fetch(srv.link, {
        headers: consistentHeaders,
        redirect: "manual",
        signal: AbortSignal.timeout(3200),
      });
      const loc = r.headers.get("location");
      if (loc && /^https?:\/\//i.test(loc)) {
        candidates = [{ url: loc, quality: "720p", kind: loc.includes(".m3u8") ? "hls" : "direct" }];
      }
    } catch {}
  } else {
    // turki_api, json_worker, embed (direct fetch + built-in Dean Edwards JS unpacker)
    const targetUrl =
      srv.code === "UQ" && /uqload\.[^/]+\/(?!embed-)([a-z0-9]+)\.html/i.test(srv.link)
        ? srv.link.replace(/(uqload\.[^/]+\/)([a-z0-9]+\.html)/i, "$1embed-$2")
        : srv.link;
    try {
      const r = await fetch(targetUrl, { headers: consistentHeaders, signal: AbortSignal.timeout(3600) });
      if (r.ok) {
        const body = await r.text();
        candidates = parseExtractedMediaLinks(body);
      }
    } catch {}
  }

  if (candidates.length === 0) return [];

  // Verify candidates in parallel instead of sequentially
  const checks = await Promise.all(
    candidates.slice(0, 2).map(async (c) => {
      const check = await verifyAndDetectQuality(c.url, c.kind, c.quality, consistentHeaders);
      return check.ok
        ? { url: c.url, kind: c.kind, quality: check.quality, headers: consistentHeaders }
        : null;
    }),
  );
  return checks.filter((x): x is NonNullable<typeof x> => Boolean(x));
}

export interface ServerEgyWatchSource {
  id: string;
  site: string;
  serverCode: EgyWatchServerCode;
  name: string;
  label: string;
  url: string;
  directUrl: string;
  kind: "hls" | "direct";
  type: "hls" | "direct";
  quality: string;
  tier: string;
  headers: Record<string, string>;
  isArabic: boolean;
  hardsubbed: boolean;
  downloadableOnPhone: boolean;
}

/**
 * Resolve playable direct HLS/MP4 sources from EgyWatch for any movie/series/dubbed title,
 * streaming each resolved server immediately via `onSource`.
 */
export async function resolveEgyWatchStreams(params: {
  tmdbId?: number | null;
  tmdbType: "movie" | "tv";
  titleAr?: string;
  titleEn?: string;
  year?: number;
  season?: number;
  ep?: number;
  preferDubbed?: boolean;
  egyWatchId?: number | null;
  egyWatchType?: "movie" | "serie" | "anime" | null;
  uaBoundOnly?: boolean;
  onSource: (src: ServerEgyWatchSource) => void;
}): Promise<number> {
  let ewId = Number(params.egyWatchId || 0) || 0;
  let ewType: "movie" | "serie" | "anime" | null = params.egyWatchType || null;

  const matchKey = `${params.tmdbType}|${params.tmdbId || 0}|${params.titleAr || ""}|${params.titleEn || ""}|${params.preferDubbed ? "dub" : "sub"}`;
  if (!ewId) {
    const cachedMatch = _ewMatchCache.get(matchKey);
    if (cachedMatch && Date.now() - cachedMatch.ts < EW_MATCH_TTL_MS) {
      ewId = cachedMatch.id;
      ewType = cachedMatch.ewType;
    }
  }

  if (!ewId) {
    const queries = Array.from(
      new Set([params.titleAr, params.titleEn].map((q) => String(q || "").trim()).filter((q) => q.length >= 2)),
    );
    // Run Arabic & English searches in parallel instead of serially
    const results = await Promise.all(
      queries.slice(0, 2).map(async (q) => {
        const sr = await egyWatchApiFetch(`search/${encodeURIComponent(q)}/${EGYWATCH_API_CODE}`, 4000);
        const list = Array.isArray(sr?.search) ? sr.search : Array.isArray(sr?.data) ? sr.data : [];
        if (list.length === 0) return null;
        return pickBestEgyWatchMatch(list, {
          tmdbId: params.tmdbId,
          tmdbType: params.tmdbType,
          titleAr: params.titleAr,
          titleEn: params.titleEn,
          year: params.year,
          preferDubbed: params.preferDubbed,
        });
      }),
    );
    let bestMatch = null as ReturnType<typeof pickBestEgyWatchMatch>;
    for (const r of results) {
      if (r && (!bestMatch || r.score > bestMatch.score)) bestMatch = r;
    }
    if (bestMatch) {
      ewId = bestMatch.id;
      ewType = bestMatch.ewType;
      putBounded(_ewMatchCache, matchKey, { ts: Date.now(), id: ewId, ewType }, 500);
    }
  }

  if (!ewId || !ewType) return 0;

  const seasonNum = Math.max(1, Number(params.season || 1));
  const epNum = Math.max(1, Number(params.ep || 1));
  const streamCacheKey = `${ewType}:${ewId}:s${seasonNum}:e${epNum}:${params.uaBoundOnly ? "ua" : "all"}`;
  const cachedStreams = _ewStreamsCache.get(streamCacheKey);
  if (cachedStreams && Date.now() - cachedStreams.ts < EW_STREAMS_TTL_MS && cachedStreams.items.length > 0) {
    for (const item of cachedStreams.items) {
      params.onSource(item);
    }
    return cachedStreams.items.length;
  }

  let rawVideos: any[] = [];
  if (ewType === "movie") {
    rawVideos = await getCachedMovieVideos(ewId);
  } else {
    const det = await getCachedShowDet(ewType, ewId);
    const seasons = Array.isArray(det?.seasons) ? det.seasons : [];
    const targetSeason =
      seasons.find((s: any) => Number(s?.season_number) === seasonNum) ||
      seasons[Math.min(seasons.length - 1, seasonNum - 1)] ||
      seasons[0];
    if (targetSeason?.id) {
      const eps = await getCachedSeasonEpisodes(ewType, Number(targetSeason.id));
      const targetEp =
        eps.find((e: any) => Number(e?.episode_number) === epNum) ||
        eps[Math.min(eps.length - 1, epNum - 1)] ||
        null;
      rawVideos = Array.isArray(targetEp?.videos) ? targetEp.videos : [];
    }
  }

  if (rawVideos.length === 0) return 0;

  const classified = selectEgyWatchServers(rawVideos, {
    uaBoundOnly: Boolean(params.uaBoundOnly),
    includeUaBound: true,
    maxPerCode: 2,
    maxTotal: 7,
  });

  let emitted = 0;
  const seenResolved = new Set<string>();
  const collectedForCache: ServerEgyWatchSource[] = [];

  await Promise.all(
    classified.map(async (srv) => {
      const extracted = await extractSingleClassifiedServer(srv);
      for (const media of extracted.slice(0, 2)) {
        const key = media.url.includes(".m3u8") ? media.url.split("?")[0] : media.url;
        if (seenResolved.has(key)) continue;
        seenResolved.add(key);
        emitted++;
        const playUrl = srv.uaBound
          ? media.kind === "hls"
            ? `/api/anime/hls-proxy?url=${encodeURIComponent(media.url)}&noref=1`
            : `/api/anime/video-proxy?url=${encodeURIComponent(media.url)}&noref=1`
          : media.url;
        const outSrc: ServerEgyWatchSource = {
          id: `${srv.site}-${emitted}`,
          site: srv.site,
          serverCode: srv.code,
          name: srv.label,
          label: srv.label,
          url: playUrl,
          directUrl: playUrl,
          kind: media.kind,
          type: media.kind,
          quality: media.quality,
          tier: media.quality === "4K" ? "4K UHD" : media.quality === "1080p" ? "1080p FHD" : media.quality === "480p" || media.quality === "360p" ? "480p SD" : "720p HD",
          headers: srv.uaBound ? {} : media.headers,
          isArabic: true,
          hardsubbed: true,
          downloadableOnPhone: true,
        };
        collectedForCache.push(outSrc);
        params.onSource(outSrc);
      }
    }),
  );

  if (collectedForCache.length > 0) {
    putBounded(_ewStreamsCache, streamCacheKey, { ts: Date.now(), items: collectedForCache }, 300);
  }

  return emitted;
}
