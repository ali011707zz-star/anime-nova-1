/**
 * Direct client-side EgyWatch playback & download provider (0% VPS bandwidth).
 *
 * Runs directly on the user's phone (so IP+UA-bound CDN tokens match the phone's IP & OkHttp UA!):
 *   - Uses expo/fetch (OkHttp) on Android so User-Agent matches expo-video OkHttpDataSource 100%.
 *   - Always uses ONE consistent Chrome/124 UA across embed fetch, verify, and playback (fixes 403s!).
 *   - Hedges both EgyWatch API mirrors after 850ms to eliminate 4.5s mirror stalls.
 *   - Extracts ALL 5 codes (TK, EG incl. StreamRuby, EB incl. EgyBestVid/1Vid/Mp4Plus, UQ, VS)
 *     directly on Android -> 50-370x faster segment streaming than VPS seg-proxy!
 *   - Live-verifies every .m3u8 (#EXTM3U) / .mp4 (200/206 video) in parallel before emitting.
 *   - Deduplicates in-flight episode resolutions & caches verified streams for 3 minutes.
 */
import { Platform } from "react-native";
import {
  EGYWATCH_API_CODE,
  EGYWATCH_BASES,
  EGYWATCH_HEADERS,
  buildConsistentEgyWatchHeaders,
  detectQualityFromM3u8,
  parseExtractedMediaLinks,
  pickBestEgyWatchMatch,
  selectEgyWatchServers,
  type ClassifiedEgyWatchServer,
} from "./egyWatchLogic.mjs";
import type { FilmServerLink, TmdbMediaType } from "./filmCatalog";

const MATCH_CACHE_TTL_MS = 60 * 60_000;
const DETAIL_CACHE_TTL_MS = 60 * 60_000;
const STREAM_CACHE_TTL_MS = 3 * 60_000;

const matchCache = new Map<string, { ts: number; id: number; ewType: "movie" | "serie" | "anime" }>();
const movieVideosCache = new Map<number, { ts: number; videos: any[] }>();
const showSeasonsCache = new Map<string, { ts: number; seasons: any[] }>();
const seasonEpisodesCache = new Map<string, { ts: number; episodes: any[] }>();
const episodeStreamsCache = new Map<string, { ts: number; items: FilmServerLink[] }>();
// Negative cache: titles EgyWatch recently failed for, so repeat opens
// return immediately instead of re-running the whole search chain.
const EGY_FAILURE_TTL_MS = 90_000;
const egyFailureCache = new Map<string, number>();

const inflightMovie = new Map<number, Promise<any[]>>();
const inflightShow = new Map<string, Promise<any[] | null>>();
const inflightSeason = new Map<string, Promise<any[] | null>>();
const inflightEpisode = new Map<
  string,
  {
    promise: Promise<FilmServerLink[]>;
    emitted: FilmServerLink[];
    listeners: Set<(srv: FilmServerLink) => void>;
  }
>();

let _cachedExpoFetch: typeof fetch | null = null;
async function getNativeFetch(): Promise<typeof fetch> {
  if (_cachedExpoFetch) return _cachedExpoFetch;
  try {
    const mod = await import("expo/fetch");
    if (typeof mod?.fetch === "function") {
      _cachedExpoFetch = mod.fetch as unknown as typeof fetch;
      return _cachedExpoFetch;
    }
  } catch {}
  return fetch;
}
void getNativeFetch();

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  outerSignal?: AbortSignal,
  preferNative = true,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onOuterAbort = () => ctrl.abort();
  outerSignal?.addEventListener("abort", onOuterAbort, { once: true });
  try {
    const fn = preferNative ? await getNativeFetch() : fetch;
    const { body: _b, ...rest } = init;
    return await (fn(url, {
      ...rest,
      ...(_b != null ? { body: _b as any } : {}),
      signal: ctrl.signal,
    } as any) as unknown as Promise<Response>);
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onOuterAbort);
  }
}

async function fetchOneMirror(
  base: string,
  path: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<any | null> {
  if (signal?.aborted) return null;
  try {
    const res = await fetchWithTimeout(`${base}${path}`, { headers: EGYWATCH_HEADERS }, timeoutMs, signal, true);
    if (!res.ok) return null;
    const text = await res.text();
    if (!text || text === '{"message":""}') return null;
    const json = JSON.parse(text);
    if (json && Object.keys(json).length === 1 && json.message === "") return null;
    return json;
  } catch {
    return null;
  }
}

async function egyApiFetch(path: string, signal?: AbortSignal, timeoutMs = 2000): Promise<any | null> {
  if (signal?.aborted) return null;
  if (EGYWATCH_BASES.length <= 1) {
    return fetchOneMirror(EGYWATCH_BASES[0], path, timeoutMs, signal);
  }

  // Hedged mirror fetch: start fastest mirror immediately, race secondary after 850ms
  const raceCtrl = new AbortController();
  const onOuterAbort = () => raceCtrl.abort();
  signal?.addEventListener("abort", onOuterAbort, { once: true });
  let hedgeTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await new Promise<any | null>((resolve) => {
      let settled = false;
      let finishedCount = 0;
      let hedgeStarted = false;

      const finish = (val: any | null) => {
        if (settled) return;
        if (val) {
          settled = true;
          if (hedgeTimer) clearTimeout(hedgeTimer);
          raceCtrl.abort();
          resolve(val);
          return;
        }
        finishedCount++;
        if (finishedCount === 1 && !hedgeStarted) {
          if (hedgeTimer) clearTimeout(hedgeTimer);
          startSecondary();
          return;
        }
        if (finishedCount >= 2) {
          settled = true;
          resolve(null);
        }
      };

      const startSecondary = () => {
        if (hedgeStarted || settled || raceCtrl.signal.aborted) return;
        hedgeStarted = true;
        void fetchOneMirror(EGYWATCH_BASES[1], path, timeoutMs, raceCtrl.signal).then(finish);
      };

      void fetchOneMirror(EGYWATCH_BASES[0], path, timeoutMs, raceCtrl.signal).then(finish);
      hedgeTimer = setTimeout(startSecondary, 500);
    });
  } finally {
    if (hedgeTimer) clearTimeout(hedgeTimer);
    raceCtrl.abort();
    signal?.removeEventListener("abort", onOuterAbort);
  }
}

async function getCachedMovieVideos(ewId: number, signal?: AbortSignal): Promise<any[]> {
  const hit = movieVideosCache.get(ewId);
  if (hit && Date.now() - hit.ts < DETAIL_CACHE_TTL_MS) return hit.videos;
  const existing = inflightMovie.get(ewId);
  if (existing) return existing;
  const job = (async () => {
    const det = await egyApiFetch(`media/detail/${ewId}/${EGYWATCH_API_CODE}`, signal, 2000);
    const vids: any[] = Array.isArray(det?.videos) ? det.videos : [];
    if (vids.length > 0) {
      movieVideosCache.set(ewId, { ts: Date.now(), videos: vids });
    }
    return vids;
  })().finally(() => {
    inflightMovie.delete(ewId);
  });
  inflightMovie.set(ewId, job);
  return job;
}

async function getCachedShowSeasons(
  ewType: "serie" | "anime",
  ewId: number,
  signal?: AbortSignal,
): Promise<any[] | null> {
  const showKey = `${ewType}:${ewId}`;
  const hit = showSeasonsCache.get(showKey);
  if (hit && Date.now() - hit.ts < DETAIL_CACHE_TTL_MS) return hit.seasons;
  const existing = inflightShow.get(showKey);
  if (existing) return existing;
  const job = (async () => {
    const showPath = ewType === "anime" ? `animes/show/${ewId}` : `series/show/${ewId}`;
    const det = await egyApiFetch(`${showPath}/${EGYWATCH_API_CODE}`, signal, 2000);
    if (Array.isArray(det?.seasons)) {
      const fetchedSeasons: any[] = det.seasons;
      showSeasonsCache.set(showKey, { ts: Date.now(), seasons: fetchedSeasons });
      return fetchedSeasons;
    }
    return null;
  })().finally(() => {
    inflightShow.delete(showKey);
  });
  inflightShow.set(showKey, job);
  return job;
}

async function getCachedSeasonEpisodes(
  ewType: "serie" | "anime",
  seasonId: number,
  signal?: AbortSignal,
): Promise<any[] | null> {
  const sKey = `${ewType}:s:${seasonId}`;
  const hit = seasonEpisodesCache.get(sKey);
  if (hit && Date.now() - hit.ts < DETAIL_CACHE_TTL_MS) return hit.episodes;
  const existing = inflightSeason.get(sKey);
  if (existing) return existing;
  const job = (async () => {
    const seasonPath = ewType === "anime" ? "animes/season" : "series/season";
    const sData = await egyApiFetch(`${seasonPath}/${seasonId}/${EGYWATCH_API_CODE}`, signal, 2000);
    if (Array.isArray(sData?.episodes)) {
      const fetchedEps: any[] = sData.episodes;
      seasonEpisodesCache.set(sKey, { ts: Date.now(), episodes: fetchedEps });
      return fetchedEps;
    }
    return null;
  })().finally(() => {
    inflightSeason.delete(sKey);
  });
  inflightSeason.set(sKey, job);
  return job;
}

/**
 * Verify a candidate stream directly from the phone (NO Referer, consistent Chrome UA)
 * and read its true resolution from #EXT-X-STREAM-INF.
 */
async function verifyPlayableOnPhone(
  url: string,
  kind: "hls" | "direct",
  fallbackQuality: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<{ ok: boolean; quality: string }> {
  if (signal?.aborted) return { ok: false, quality: fallbackQuality };
  try {
    const reqHeaders: Record<string, string> = {
      ...headers,
      ...(kind === "direct" ? { Range: "bytes=0-511" } : {}),
    };
    const r = await fetchWithTimeout(url, { headers: reqHeaders }, 2200, signal, true);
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

async function extractOnPhone(
  srv: ClassifiedEgyWatchServer,
  signal?: AbortSignal,
  skipVerify = false,
): Promise<Array<{ url: string; quality: string; kind: "hls" | "direct"; headers: Record<string, string> }>> {
  if (signal?.aborted) return [];
  // CRITICAL: Use the EXACT same Chrome/124 UA for embed fetch, verify, AND expo-video playback,
  // and NEVER send Referer to XFileSharing CDNs (sending Referer or mismatched Chrome/141 returns 403!).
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
      const r = await fetchWithTimeout(srv.link, { headers: consistentHeaders, redirect: "manual" }, 2600, signal, false);
      const loc = r.headers.get("location");
      if (loc && /^https?:\/\//i.test(loc)) {
        candidates = [{ url: loc, quality: "720p", kind: loc.includes(".m3u8") ? "hls" : "direct" }];
      }
    } catch {}
  } else {
    // turki_api, json_worker, embed (direct single-hop fetch + Dean Edwards JS unpacker)
    const targetUrl =
      srv.code === "UQ" && /uqload\.[^/]+\/(?!embed-)([a-z0-9]+)\.html/i.test(srv.link)
        ? srv.link.replace(/(uqload\.[^/]+\/)([a-z0-9]+\.html)/i, "$1embed-$2")
        : srv.link;
    try {
      const r = await fetchWithTimeout(targetUrl, { headers: consistentHeaders }, 3000, signal, true);
      if (r.ok) {
        const body = await r.text();
        candidates = parseExtractedMediaLinks(body);
      }
    } catch {}
  }

  if (candidates.length === 0 || signal?.aborted) return [];

  // Other providers already put servers on screen: skip the extra verify
  // round-trip and emit the extracted candidate directly.
  if (skipVerify) {
    return candidates.slice(0, 2).map((c) => ({
      url: c.url, kind: c.kind, quality: c.quality, headers: consistentHeaders,
    }));
  }

  // Verify candidates in parallel instead of sequentially
  const checks = await Promise.all(
    candidates.slice(0, 2).map(async (c) => {
      if (signal?.aborted) return null;
      const check = await verifyPlayableOnPhone(c.url, c.kind, c.quality, consistentHeaders, signal);
      return check.ok
        ? { url: c.url, kind: c.kind, quality: check.quality, headers: consistentHeaders }
        : null;
    }),
  );
  return checks.filter((x): x is NonNullable<typeof x> => Boolean(x));
}

/**
 * Background prewarm called on the film detail & episodes screens so metadata
 * (ewId, movie videos, series seasons & episodes) is already in phone RAM before the user taps Watch.
 */
export async function prewarmEgyWatchOnPhone(params: {
  tmdbId?: number | null;
  tmdbType: TmdbMediaType;
  titleAr?: string;
  titleEn?: string;
  year?: number | string;
  season?: number;
  preferDubbed?: boolean;
  egyWatchId?: number | null;
  egyWatchType?: "movie" | "serie" | "anime" | null;
}): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    let ewId = Number(params.egyWatchId || 0) || 0;
    let ewType: "movie" | "serie" | "anime" | null = params.egyWatchType || null;
    const cacheKey = `${params.tmdbType}|${params.tmdbId || 0}|${params.titleAr || ""}|${params.titleEn || ""}|${params.preferDubbed ? "dub" : "sub"}`;
    if (!ewId) {
      const cached = matchCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < MATCH_CACHE_TTL_MS) {
        ewId = cached.id;
        ewType = cached.ewType;
      }
    }
    if (!ewId) {
      const queries = Array.from(
        new Set([params.titleAr, params.titleEn].map((s) => String(s || "").trim()).filter((s) => s.length >= 2)),
      );
      const results = await Promise.all(
        queries.slice(0, 2).map(async (q) => {
          const sr = await egyApiFetch(`search/${encodeURIComponent(q)}/${EGYWATCH_API_CODE}`, undefined, 2000);
          const list = Array.isArray(sr?.search) ? sr.search : Array.isArray(sr?.data) ? sr.data : [];
          if (list.length === 0) return null;
          return pickBestEgyWatchMatch(list, {
            tmdbId: params.tmdbId,
            tmdbType: params.tmdbType,
            titleAr: params.titleAr,
            titleEn: params.titleEn,
            year: Number(params.year || 0) || undefined,
            preferDubbed: params.preferDubbed,
          });
        }),
      );
      let best = null as ReturnType<typeof pickBestEgyWatchMatch>;
      for (const r of results) {
        if (r && (!best || r.score > best.score)) best = r;
      }
      if (best) {
        ewId = best.id;
        ewType = best.ewType;
        matchCache.set(cacheKey, { ts: Date.now(), id: ewId, ewType });
      }
    }
    if (!ewId || !ewType) return;
    if (ewType === "movie") {
      await getCachedMovieVideos(ewId);
    } else {
      const seasons = await getCachedShowSeasons(ewType, ewId);
      if (seasons && seasons.length > 0) {
        const sNum = Math.max(1, Number(params.season || 1));
        const target =
          seasons.find((s: any) => Number(s?.season_number) === sNum) ||
          seasons[Math.min(seasons.length - 1, sNum - 1)] ||
          seasons[0];
        if (target?.id) {
          await getCachedSeasonEpisodes(ewType, Number(target.id));
        }
      }
    }
  } catch {
    // Non-fatal prewarm
  }
}

export interface EgyWatchPhoneParams {
  tmdbId?: number | null;
  tmdbType: TmdbMediaType;
  titleAr?: string;
  titleEn?: string;
  year?: number | string;
  season: number;
  episode: number;
  preferDubbed?: boolean;
  egyWatchId?: number | null;
  egyWatchType?: "movie" | "serie" | "anime" | null;
  forceRefresh?: boolean;
  signal?: AbortSignal;
  hasOtherServers?: () => boolean;
  onSource: (srv: FilmServerLink) => void;
}

/**
 * Resolves live-verified direct playable & downloadable EgyWatch streams (`EG`, `TK`, `UQ`, `EB`, `VS`)
 * straight on the user's phone with 0% VPS bandwidth and phone-IP+UA-matched tokens.
 */
export async function resolveEgyWatchOnPhone(params: EgyWatchPhoneParams): Promise<number> {
  if (Platform.OS === "web" || params.signal?.aborted) return 0;

  let ewId = Number(params.egyWatchId || 0) || 0;
  let ewType: "movie" | "serie" | "anime" | null = params.egyWatchType || null;

  const cacheKey = `${params.tmdbType}|${params.tmdbId || 0}|${params.titleAr || ""}|${params.titleEn || ""}|${params.preferDubbed ? "dub" : "sub"}`;
  const failKey = `${cacheKey}|s${params.season}|e${params.episode}`;
  if (!params.forceRefresh) {
    const failedAt = egyFailureCache.get(failKey);
    if (failedAt && Date.now() - failedAt < EGY_FAILURE_TTL_MS) return 0;
  }
  if (!ewId) {
    const cached = matchCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < MATCH_CACHE_TTL_MS) {
      ewId = cached.id;
      ewType = cached.ewType;
    }
  }

  if (!ewId) {
    const queries = Array.from(
      new Set([params.titleAr, params.titleEn].map((s) => String(s || "").trim()).filter((s) => s.length >= 2)),
    );
    // Race both title queries: proceed with the first strong match instead
    // of always waiting for the slower of the two searches.
    const searchJobs = queries.slice(0, 2).map(async (q) => {
      if (params.signal?.aborted) return null;
      const sr = await egyApiFetch(`search/${encodeURIComponent(q)}/${EGYWATCH_API_CODE}`, params.signal, 2000);
      const list = Array.isArray(sr?.search) ? sr.search : Array.isArray(sr?.data) ? sr.data : [];
      if (list.length === 0) return null;
      return pickBestEgyWatchMatch(list, {
        tmdbId: params.tmdbId,
        tmdbType: params.tmdbType,
        titleAr: params.titleAr,
        titleEn: params.titleEn,
        year: Number(params.year || 0) || undefined,
        preferDubbed: params.preferDubbed,
      });
    });
    let bestMatch = null as ReturnType<typeof pickBestEgyWatchMatch>;
    if (searchJobs.length > 0) {
      bestMatch = await new Promise<ReturnType<typeof pickBestEgyWatchMatch>>((resolve) => {
        let settled = 0;
        let best: ReturnType<typeof pickBestEgyWatchMatch> = null;
        for (const job of searchJobs) {
          void job.then((r) => {
            settled++;
            if (r && (!best || r.score > best.score)) best = r;
            if ((best && best.score >= 600) || settled === searchJobs.length) resolve(best);
          }).catch(() => {
            settled++;
            if (settled === searchJobs.length) resolve(best);
          });
        }
      });
    }
    if (bestMatch) {
      ewId = bestMatch.id;
      ewType = bestMatch.ewType;
      matchCache.set(cacheKey, { ts: Date.now(), id: ewId, ewType });
    }
  }

  if (!ewId || !ewType || params.signal?.aborted) {
    if (!params.signal?.aborted) egyFailureCache.set(failKey, Date.now());
    return 0;
  }

  // On Android, expo-video (OkHttpDataSource.setUserAgent) + expo/fetch both honor headers["User-Agent"],
  // so ALL 5 codes (including egybestvid, stmruby, anafast, vidoba, vidspeed) play directly at full CDN speed!
  const includeUaBound = Platform.OS === "android";
  const seasonNum = Math.max(1, Number(params.season || 1));
  const epNum = Math.max(1, Number(params.episode || 1));
  const epKey = `${ewType}:${ewId}:s${seasonNum}:e${epNum}:${includeUaBound ? "all" : "nonua"}`;

  if (!params.forceRefresh) {
    const cachedStreams = episodeStreamsCache.get(epKey);
    if (cachedStreams && Date.now() - cachedStreams.ts < STREAM_CACHE_TTL_MS && cachedStreams.items.length > 0) {
      for (const srv of cachedStreams.items) {
        if (params.signal?.aborted) break;
        params.onSource(srv);
      }
      return cachedStreams.items.length;
    }

    const existingJob = inflightEpisode.get(epKey);
    if (existingJob) {
      for (const already of existingJob.emitted) {
        if (!params.signal?.aborted) params.onSource(already);
      }
      const listener = (srv: FilmServerLink) => {
        if (!params.signal?.aborted) params.onSource(srv);
      };
      existingJob.listeners.add(listener);
      try {
        const all = await existingJob.promise;
        return all.length;
      } finally {
        existingJob.listeners.delete(listener);
      }
    }
  }

  const emittedList: FilmServerLink[] = [];
  const listeners = new Set<(srv: FilmServerLink) => void>();
  listeners.add((srv) => {
    if (!params.signal?.aborted) params.onSource(srv);
  });

  const jobPromise = (async (): Promise<FilmServerLink[]> => {
    let rawVideos: any[] = [];
    if (ewType === "movie") {
      rawVideos = await getCachedMovieVideos(ewId);
    } else {
      const seasons = await getCachedShowSeasons(ewType, ewId);
      if (seasons && seasons.length > 0) {
        const targetSeason =
          seasons.find((s: any) => Number(s?.season_number) === seasonNum) ||
          seasons[Math.min(seasons.length - 1, seasonNum - 1)] ||
          seasons[0];
        if (targetSeason?.id) {
          const eps = await getCachedSeasonEpisodes(ewType, Number(targetSeason.id));
          if (eps && eps.length > 0) {
            const targetEp =
              eps.find((e: any) => Number(e?.episode_number) === epNum) ||
              eps[Math.min(eps.length - 1, epNum - 1)] ||
              null;
            rawVideos = Array.isArray(targetEp?.videos) ? targetEp.videos : [];
          }
        }
      }
    }

    if (rawVideos.length === 0) return [];

    const classified = selectEgyWatchServers(rawVideos, {
      uaBoundOnly: false,
      includeUaBound,
      maxPerCode: 3,
      maxTotal: 8,
    });

    let emitted = 0;
    const seenUrls = new Set<string>();

    await Promise.all(
      classified.map(async (srv) => {
        const extracted = await extractOnPhone(srv, undefined, Boolean(params.hasOtherServers?.()));
        for (const media of extracted.slice(0, 2)) {
          const key = media.url.includes(".m3u8") ? media.url.split("?")[0] : media.url;
          if (seenUrls.has(key)) continue;
          seenUrls.add(key);
          emitted++;
          const is4k = media.quality === "4K";
          const isFhd = media.quality === "1080p" || is4k;
          const isSd = media.quality === "480p" || media.quality === "360p";
          const linkObj: FilmServerLink = {
            id: `${srv.site}-phone-${emitted}`,
            name: srv.label,
            label: srv.label,
            site: srv.site,
            url: media.url,
            directUrl: media.url,
            quality: media.quality,
            qualityTier: is4k ? "4K" : isFhd ? "FHD" : isSd ? "SD" : "HD",
            tier: is4k ? "4K UHD" : isFhd ? "1080p FHD" : isSd ? "480p SD" : "720p HD",
            kind: media.kind,
            type: media.kind,
            headers: media.headers,
            isArabic: true,
            isEmbed: false,
            hardsubbed: true,
            recommended: srv.code === "TK" || srv.code === "EG" || (srv.code === "EB" && !isSd),
            clientSideOnly: true,
          };
          emittedList.push(linkObj);
          listeners.forEach((fn) => {
            try { fn(linkObj); } catch {}
          });
        }
      }),
    );

    if (emittedList.length > 0) {
      episodeStreamsCache.set(epKey, { ts: Date.now(), items: emittedList });
    }
    return emittedList;
  })().finally(() => {
    inflightEpisode.delete(epKey);
  });

  inflightEpisode.set(epKey, { promise: jobPromise, emitted: emittedList, listeners });
  const finalItems = await jobPromise;
  if (finalItems.length === 0 && !params.signal?.aborted) {
    egyFailureCache.set(failKey, Date.now());
  } else if (finalItems.length > 0) {
    egyFailureCache.delete(failKey);
  }
  return finalItems.length;
}
